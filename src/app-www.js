import {randomBytes} from 'node:crypto';
import bodyParser from 'koa-bodyparser';
import {rejectMethodsOnGetOnlyPaths} from './postRoutes.js';
import error from 'koa-error';
import {useRender} from './render.js';
import serve from 'koa-static';
import {setupGeoIp} from './geoip.js';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import os from 'node:os';
import {wwwRouter} from './router.js';
import {DOCUMENT_ROOT, httpRedirect, jsonForScript} from './common.js';
import {makeDlUrlsForScript} from './makeDownloadProps.js';
import {pkg} from './pkg.js';
import {empty} from './empty.js';
import {createBaseApp, useBackendHostname, useObservability, useTimeout,
  useCompression, useResponseLength, startServer,
  stopIfTimedOut} from './app-common.js';
import {aiChatbotLogger} from './logger.js';
import {loadSession} from './session.js';
import {markdownErrors} from './agentDiscovery.js';
import {rateLimitHeaders} from './rateLimit.js';
import {noCacheOnServerError} from './cacheControl.js';
import {isGoogleLoginConfigured, prefetchGoogleConfig} from './oauthGoogle.js';
import {isAppleLoginConfigured, prefetchAppleConfig} from './oauthApple.js';
import {isMicrosoftLoginConfigured, prefetchMicrosoftConfig} from './oauthMicrosoft.js';
import '@hebcal/locales';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = createBaseApp();

setupGeoIp(app);

useBackendHostname(app);

// Measured on production (w45, Nov 2026): nearly every www response finishes
// under 50ms. 15ms splits the 10-20ms bucket, where /holidays has its mode;
// 25ms splits 20-30ms, which holds 40% of the HTML /hebcal results. 75ms and
// 150ms cover the 50-250ms band that holds P99 for the main routes. 500ms is
// for /shabbat/browse and /login, whose P99 lands between 250ms and 1s even
// though under 0.03% of all requests do. 1s and 10s are kept so a stall still
// lands in a finite bucket and P99 stays computable.
//
// "login/google", "login/apple" and "login/microsoft" split each provider's
// start and callback (which wait on a round trip to the provider, typically
// 150-250ms) from
// the /login page itself, which renders in a couple of ms. The outbound
// requests alone are in oauth_provider_request_duration_seconds.
useObservability(app, {
  routeSegments: new Set([
    '/', 'converter', 'shabbat', 'shabbat/browse', 'hebcal', 'holidays',
    'sedrot', 'omer', 'yahrzeit', 'ical', 'learning', 'login',
    'login/google', 'login/apple', 'login/microsoft', 'email',
  ]),
  latencyBuckets: [0.001, 0.0025, 0.005, 0.01, 0.015, 0.02, 0.025,
    0.03, 0.05, 0.075, 0.1, 0.15, 0.25, 0.5, 1, 2.5, 10],
});

app.use(aiChatbotLogger);

useTimeout(app);

const HOSTNAME = os.hostname();
const spriteHref = '/i/' + pkg.config.sprite;
const cspriteHref = '/i/' + pkg.config.csprite;
const holidayFcAppHref = '/i/' + pkg.config.holidayFcApp;
const dailyLearningAppHref = '/i/' + pkg.config.dailyLearningApp;
const mainCssHref = '/i/' + pkg.config.mainCss;
// Attributes that ask third-party password managers to ignore a field so
// they don't offer an autofill widget on inputs like names, dates or years.
// Pair with autocomplete="off" in the template. See EJS partials for usage.
const pmIgnore = 'data-1p-ignore data-bwignore data-lpignore="true" ' +
  'data-protonpass-ignore="true" data-form-type="other"';

// The footer prints today's date on every page. Constructing the formatter
// inline in the template cost ~26.8us per render, roughly 30% of the whole
// footer partial; reusing one costs ~1.3us for identical output. Intl
// formatters are stateless, so a single shared instance is safe.
const footerDateFmt = new Intl.DateTimeFormat('en-US',
    {year: 'numeric', month: 'long', day: 'numeric'});

app.use(async function fixup0(ctx, next) {
  ctx.state.rpath = ctx.request.path; // used by some ejs templates
  ctx.state.lang = 'en'; // used by some ejs templates
  Object.assign(ctx.state, {
    spriteHref,
    cspriteHref,
    holidayFcAppHref,
    dailyLearningAppHref,
    mainCssHref,
    pmIgnore,
    footerDateFmt,
    // templates embed JSON inside <script> blocks; see common.js for why a
    // bare JSON.stringify() is not safe there
    jsonForScript,
    makeDlUrlsForScript,
  });
  ctx.state.hostname = HOSTNAME; // used by some ejs templates
  // don't allow compress middleware to assume that a missing
  // accept-encoding header implies 'accept-encoding: *'
  if (ctx.get('accept-encoding') === undefined) {
    ctx.request.header['accept-encoding'] = 'identity';
  }
  // Fix up querystring so we can later use ctx.request.query
  const qs = ctx.request.querystring;
  if (qs?.length) {
    const semi = qs.indexOf(';');
    if (semi !== -1) {
      ctx.request.querystring = qs.replaceAll(';', '&');
    }
    // We've seen weird qs that have ?back=foo appended
    const qs2 = ctx.request.querystring;
    const back = qs2.indexOf('?back=');
    if (back !== -1) {
      ctx.request.querystring = qs2.substring(0, back);
    }
  }
  // Collapse to the first value associated to a given query parameter
  const query = {...ctx.request.query};
  let needsRewrite = false;
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) {
      query[key] = value[0];
      needsRewrite = true;
    }
  }
  if (needsRewrite) {
    ctx.request.query = query;
  }
  await next();
});

useCompression(app, {brotliQuality: 6, zstdLevel: 6});

useResponseLength(app);

useRender(app, path.join(__dirname, '..', 'views'));

app.use(async function fixup1(ctx, next) {
  // force error middleware to use proper json response type
  const cfg = ctx.request.query.cfg;
  if (cfg === 'json' || cfg === 'fc') {
    ctx.request.header['accept'] = 'application/json';
  }
  await next();
});

const CSP_HEADER_NAME = 'Content-Security-Policy';

// Several endpoints echo user input back inside an error message (see the
// `props.message = err.message` path in converter.js). Those responses are
// JSON or XML, but without this header a browser is free to sniff the body,
// decide it looks like HTML, and execute the echoed markup. The cfg= API
// responses are served with Access-Control-Allow-Origin: *, so keep this on
// every response rather than only the HTML ones.
app.use(async function noSniff(ctx, next) {
  await next();
  ctx.set('X-Content-Type-Options', 'nosniff');
});

app.use(async function errorCsp(ctx, next) {
  await next();
  if (ctx.status !== 200 && ctx.type === 'text/html' && !ctx.response.has(CSP_HEADER_NAME)) {
    ctx.set(CSP_HEADER_NAME, `default-src 'self'; style-src 'self' 'unsafe-inline'`);
  }
  if (ctx.status === 404) {
    const str = ctx.response.get('Cache-Control');
    if (str?.includes('immutable')) {
      ctx.response.remove('Cache-Control');
    }
  }
  noCacheOnServerError(ctx);
});

// Outside koa-error, which discards headers set on error responses.
app.use(rateLimitHeaders());

app.use(error({
  engine: 'ejs',
  template: path.join(__dirname, '..', 'views', 'error.ejs'),
}));

// koa-error answers only HTML, text and JSON; this renders Markdown errors
// for agents that send `Accept: text/markdown` and defers everything else.
app.use(markdownErrors);

app.use(async function checkHttpMethod(ctx, next) {
  const method = ctx.method;
  switch (method) {
    case 'GET':
    case 'POST':
    case 'HEAD':
    case 'OPTIONS':
      break; // all good!
    default:
      // koa-error() catches this before Koa's own handler can, and it never
      // strips response headers, so ctx.set() is what carries Allow here.
      ctx.set('Allow', 'GET, POST, HEAD, OPTIONS');
      ctx.throw(405, `Method ${method} not allowed`);
  }
  await next();
});

// Cheap 405 for POST to GET-only paths, before the body is read or inflated.
app.use(rejectMethodsOnGetOnlyPaths('POST'));

app.use(bodyParser({
  formLimit: '256kb',
  qs: {
    parse: function(str, opts) {
      const sp = new URLSearchParams(str);
      const obj = {};
      for (const [key, value] of sp.entries()) {
        obj[key] = value;
      }
      return obj;
    },
  },
  extendTypes: {
    json: ['text/plain'], // will parse text/plain type body as a JSON string
  },
}));

// Reading a request body from a slow client is the only genuine socket I/O
// ahead of the router, so this is the one checkpoint in this chain where the
// 8s timer can plausibly have fired while expensive work still lies ahead.
// Earlier checkpoints used to sit above; they ran within 0.1ms of the request
// starting, with nothing but synchronous string work before them, so they
// could never observe ctx.state.timeout.
app.use(stopIfTimedOut());

app.use(async function setCorsHeader(ctx, next) {
  const rpath = ctx.request.path;
  if (!empty(ctx.request.query.cfg) ||
      (typeof ctx.request.body === 'object' && !empty(ctx.request.body.cfg)) ||
      (rpath.startsWith('/etc/') &&
       (rpath.endsWith('.js') || rpath.endsWith('.xml')))) {
    ctx.set('Access-Control-Allow-Origin', '*');
    ctx.set('Cross-Origin-Resource-Policy', 'cross-origin');
    if (ctx.method === 'OPTIONS') {
      const methods = rpath.startsWith('/yahrzeit') || rpath.startsWith('/email') ? 'POST' :
        rpath.startsWith('/converter') ? 'GET, POST' :
        'GET';
      ctx.set('Access-Control-Allow-Methods', methods);
      // OPTIONS is not HTTP-cacheable; this lets browsers reuse the preflight
      // (Chromium caps it at 7200, the default is only 5 seconds).
      ctx.set('Access-Control-Max-Age', '7200');
      ctx.status = 204;
      return;
    }
  }
  await next();
});

// OPTIONS on a GET-only path: `cfg=` preflights were answered above.
app.use(rejectMethodsOnGetOnlyPaths('OPTIONS'));

app.use(async function strictContentSecurityPolicy(ctx, next) {
  const buf = randomBytes(9);
  const nonce = ctx.state.nonce = buf.toString('base64url');
  await next();
  const status = ctx.status;
  // Statuses a route renders as a normal page (not thrown). Any other
  // non-200 HTML gets errorCsp's locked-down policy, which blocks every
  // inline script, Bootstrap and fonts. 409: yahrzeit mid-air collision.
  if ((status === 200 || status === 404 || status === 400 || status === 409) &&
      ctx.type === 'text/html') {
    const csp = `script-src 'nonce-${nonce}' 'strict-dynamic' 'report-sample' https: 'unsafe-inline';` +
      ` style-src 'self' https: data: 'unsafe-inline';` +
      ` frame-ancestors https: data:;` +
      ` frame-src https: data: blob:;` +
      ` img-src 'self' https: data: blob:;` +
      ` font-src 'self' data: https://fonts.gstatic.com/;` +
      ` object-src 'none';` +
      ` base-uri 'none'`;
    ctx.set(CSP_HEADER_NAME, csp);
    ctx.set('X-XSS-Protection', '0');
  }
});

// Load the login session (if any) so ctx.state.user is available to routes and
// templates. Early-returns without a DB hit when no session cookie is present,
// so anonymous requests pay nothing.
app.use(async function sessionMiddleware(ctx, next) {
  await loadSession(ctx);
  // Global flags so any template can decide whether to show a "Sign in with
  // Google" / "Sign in with Apple" / "Sign in with Microsoft" button. Same for every viewer
  // (config-derived), so they do not personalize a cached page. `loginEnabled`
  // is what gates the surrounding chrome -- the navbar link, a modal's "or use
  // your email address" divider -- since that appears as soon as *any* provider
  // is available.
  ctx.state.googleLoginEnabled = isGoogleLoginConfigured(ctx.iniConfig);
  ctx.state.appleLoginEnabled = isAppleLoginConfigured(ctx.iniConfig);
  ctx.state.microsoftLoginEnabled = isMicrosoftLoginConfigured(ctx.iniConfig);
  ctx.state.loginEnabled = ctx.state.googleLoginEnabled ||
    ctx.state.appleLoginEnabled || ctx.state.microsoftLoginEnabled;
  await next();
});

// request dispatcher
app.use(wwwRouter());

// Only reached when the router declines the request, i.e. static files and
// 404s. It cannot save the router's own work, but it is the sole guard on the
// static path if the timer fired while the router was running.
app.use(stopIfTimedOut());

app.use(async function handleStatic404(ctx, next) {
  await next();
  if (ctx.status === 404) {
    ctx.remove('Cache-Control');
    const rpath = ctx.request.path;
    if (rpath.startsWith('/i/style-') && rpath.endsWith('.css')) {
      httpRedirect(ctx, mainCssHref);
    }
    if (rpath.startsWith('/i/fc-6') && rpath.endsWith('.js')) {
      httpRedirect(ctx, holidayFcAppHref);
    }
    if (rpath.startsWith('/i/dl-') && rpath.endsWith('.js')) {
      httpRedirect(ctx, dailyLearningAppHref);
    }
    if (rpath.startsWith('/i/sprite') && rpath.endsWith('.svg')) {
      httpRedirect(ctx, spriteHref);
    }
    if (rpath.startsWith('/i/color-icons') && rpath.endsWith('.svg')) {
      httpRedirect(ctx, cspriteHref);
    }
  }
});

// koa-send sets Last-Modified on static files but never compares it with the
// request's If-Modified-Since (or If-None-Match), so every conditional GET was
// answered with a full 200. Turn a fresh 2xx into a 304 here; replacing the
// body destroys the file stream koa-send opened. ctx.fresh is false for
// methods other than GET/HEAD.
app.use(async function conditionalStatic(ctx, next) {
  await next();
  if (ctx.fresh) {
    ctx.status = 304;
    ctx.body = null;
  }
});

app.use(serve(DOCUMENT_ROOT, {defer: false, maxage: 604800000}));

// Export app for testing
export {app};

// Only start server if this file is run directly (not imported)
if (import.meta.url === `file://${process.argv[1]}`) {
  startServer(app, 8080);
  // Warm the OIDC discovery caches so the first sign-in after a deploy does not
  // wait on an extra round trip to the provider. Not awaited: a failure is
  // logged and the next login retries.
  if (isGoogleLoginConfigured(app.context.iniConfig)) {
    void prefetchGoogleConfig(app.context);
  }
  if (isAppleLoginConfigured(app.context.iniConfig)) {
    void prefetchAppleConfig(app.context);
  }
  if (isMicrosoftLoginConfigured(app.context.iniConfig)) {
    void prefetchMicrosoftConfig(app.context);
  }
}
