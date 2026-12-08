import {GeoDb} from '@hebcal/geo-sqlite';
import fs from 'node:fs';
import ini from 'ini';
import Koa from 'koa';
import compress from 'koa-compress';
import timeout from 'koa-timeout-v2';
import xResponseTime from 'koa-better-response-time';
import zlib from 'node:zlib';
import os from 'node:os';
import {join} from 'node:path';
import {makeLogger, errorLogger, accessLogger, makeLogInfo} from './logger.js';
import {MysqlDb} from './db.js';
import promClient from 'prom-client';

// Collect Node.js default metrics (event-loop lag percentiles, the
// nodejs_gc_duration_seconds histogram, heap usage, etc.) into the default
// registry. Done once at module load: this module is cached, and each process
// (one per host in production) gets its own collector.
promClient.collectDefaultMetrics();

/**
 * Directory for log files (and the koa.pid file) in production.
 */
export const logDir = process.env.NODE_ENV === 'production' ? '/var/log/hebcal' : '.';

/**
 * Creates a Koa app and attaches the shared logger, parsed INI config,
 * GeoDb and MySQL connection pool to `app.context`.
 * @return {Koa}
 */
export function createBaseApp() {
  const app = new Koa();

  const logger = makeLogger(logDir);
  logger.info('Koa server: starting up');
  app.context.logger = logger;

  // HEBCAL_INI_PATH pins the config file. The test suite sets it (see
  // vitest.config.js), because otherwise every test inherits whatever
  // `./hebcal-dot-com.ini` the developer happens to have -- and assertions
  // about feature gates such as the login providers then pass or fail per
  // machine. `npm run pretest` only *touches* that file, so it stays empty on a
  // fresh checkout (CI) and keeps real credentials on a dev box: exactly the
  // split that makes such a failure invisible until someone else runs the
  // suite.
  const iniDir = process.env.NODE_ENV === 'production' ? '/etc' : '.';
  const iniPath = process.env.HEBCAL_INI_PATH || join(iniDir, 'hebcal-dot-com.ini');
  app.context.iniConfig = ini.parse(fs.readFileSync(iniPath, 'utf-8'));

  app.context.db = new GeoDb(logger, 'zips.sqlite3', 'geonames.sqlite3');
  app.context.mysql = new MysqlDb(logger, app.context.iniConfig);

  return app;
}

const HOSTNAME = os.hostname();

/**
 * Sets an `X-Backend` response header naming the host that served the
 * request, so a response can be traced back to a specific backend server.
 * Register this first so the header is present even on responses that
 * short-circuit later middleware (errors, redirects, /metrics).
 * @param {Koa} app
 */
export function useBackendHostname(app) {
  app.use(async function backendHostname(ctx, next) {
    ctx.set('X-Backend', HOSTNAME);
    try {
      await next();
    } catch (err) {
      // Koa's default error handler removes every response header before it
      // writes the error body, then re-applies `err.headers`. Stash the
      // hostname there so it survives on uncaught-error responses too.
      err.headers = {...err.headers, 'X-Backend': HOSTNAME};
      throw err;
    }
  });
}

/**
 * Maps a request URL to the bounded `route` label: the first two path
 * segments (e.g. "v2/h") when they are in `segments`, else the first path
 * segment (or "/" for the homepage) when it is, else "other". Limiting the
 * labels bounds the histogram's cardinality: static files and scanners
 * probing random paths all fold into "other".
 *
 * An entry of the form "hebcal?cfg=json" splits requests carrying exactly
 * that `cfg` value out of the base route, for an API variant whose latency
 * looks nothing like the HTML page's. Any other `cfg` value keeps the base
 * label, so only listed pairs ever become label values.
 * @param {string} url request path, optionally followed by a query string
 * @param {Set<string>} segments allowed labels, without the leading slash;
 *    include "/" to label the homepage, a two-segment entry such as
 *    "v2/h" to split one first segment into finer labels, and an entry such
 *    as "hebcal?cfg=json" to split out one `cfg` value
 * @return {string}
 */
export function routeLabel(url, segments) {
  const q = url.indexOf('?');
  const path = q === -1 ? url : url.substring(0, q);
  const base = routeLabelForPath(path, segments);
  if (q === -1 || base === 'other') {
    return base;
  }
  const m = /(?:^|&)cfg=([^&]*)/.exec(url.substring(q + 1));
  if (m) {
    const key = base.substring(1) + '?cfg=' + m[1];
    if (segments.has(key)) {
      return '/' + key;
    }
  }
  return base;
}

/**
 * The path-only half of {@link routeLabel}.
 * @param {string} path request path, without a query string
 * @param {Set<string>} segments
 * @return {string}
 */
function routeLabelForPath(path, segments) {
  // "/", "//", "///"... all label as the homepage. Without this, "//" slips
  // through the two-segment lookup below with seg2 === "/" and becomes "//".
  if (/^\/+$/.test(path)) {
    return segments.has('/') ? '/' : 'other';
  }
  const end = path.indexOf('/', 1);
  if (end !== -1) {
    const end2 = path.indexOf('/', end + 1);
    const seg2 = path.substring(1, end2 === -1 ? undefined : end2);
    if (segments.has(seg2)) {
      return '/' + seg2;
    }
  }
  const seg = path.substring(1, end === -1 ? undefined : end);
  return segments.has(seg) ? '/' + seg : 'other';
}

/**
 * Registers response-time tracking, access/error logging, and Prometheus
 * HTTP request metrics.
 * @param {Koa} app
 * @param {Object} opts
 * @param {number[]} opts.latencyBuckets upper bounds for the
 *    `http_request_duration_seconds` histogram, in seconds, ascending. Every
 *    bucket is a time series per route, so each server trims to its own range.
 * @param {Set<string>} opts.routeSegments first path segments that get their
 *    own `route` label; everything else is "other"
 */
export function useObservability(app, {latencyBuckets, routeSegments}) {
  const logger = app.context.logger;
  app.use(xResponseTime());
  app.use(accessLogger(logger));
  app.on('error', errorLogger(logger));

  const httpRequestsTotal = new promClient.Counter({
    name: 'http_requests_total',
    help: 'Total number of HTTP requests',
    labelNames: ['method', 'status'],
  });
  const httpRequestDuration = new promClient.Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request latency in seconds, by route',
    labelNames: ['route'],
    buckets: latencyBuckets,
  });
  app.use(async function httpMetricMiddleware(ctx, next) {
    const end = httpRequestDuration.startTimer();
    try {
      await next();
    } finally {
      // /metrics is answered by the next middleware, and Varnish probes /ping
      // every few seconds; neither should skew the latency of real routes.
      // Use originalUrl, not ctx.path: handlers (e.g. download's fixup2)
      // rewrite ctx.path, which would mislabel the route. originalUrl keeps
      // the query string, which routeLabel reads for "?cfg=" entries.
      const url = ctx.request.originalUrl;
      const q = url.indexOf('?');
      const origPath = q === -1 ? url : url.substring(0, q);
      if (origPath !== '/metrics' && origPath !== '/ping') {
        end({route: routeLabel(url, routeSegments)});
      }
    }
    httpRequestsTotal
        .labels(ctx.request.method, ctx.response.status)
        .inc();
  });
  app.use(async function metricsEndpoint(ctx, next) {
    if (ctx.path === '/metrics' && ctx.method === 'GET') {
      ctx.set('Content-Type', promClient.register.contentType);
      ctx.body = await promClient.register.metrics();
      return;
    }
    await next();
  });
}

/**
 * Registers the 8-second request timeout middleware.
 *
 * **This bounds slow I/O only. It cannot bound slow CPU.** The timeout is a
 * `setTimeout` raced against the middleware chain, so it is a macrotask: while
 * a handler is doing synchronous work the event loop never turns and the timer
 * physically cannot fire. Measured: a handler that awaits for 2000ms is cut off
 * at ~520ms and returns 503, while a handler that spins for 2000ms runs to
 * completion and returns 200.
 *
 * It is still worth having -- a hung MySQL query or geoip socket is exactly the
 * case it catches, and it costs ~0.5us per request -- but do not reach for it
 * as protection against an expensive render. JavaScript has no way to cancel
 * synchronous work, so the only real defenses are bounding the input (see
 * `dropDailyLearningOutsideRange()` in calendar.js), moving the work off-thread,
 * or Varnish's `first_byte_timeout`, which is what actually shields users today.
 *
 * Note the timeout does not stop the doomed request either: `Promise.race()`
 * abandons the result but the handler keeps running. {@link stopIfTimedOut}
 * limits the waste by refusing to enter later middleware.
 * @param {Koa} app
 */
export function useTimeout(app) {
  app.use(timeout(8000, {
    status: 503,
    message: 'Service Unavailable',
    callback: function(ctx) {
      const logInfo = makeLogInfo(ctx);
      logInfo.status = 503;
      ctx.logger.warn(logInfo);
    },
  }));
}

/**
 * Registers gzip/brotli/zstd response compression.
 * Avoids setting Vary: Accept-Encoding for uncompressed responses.
 * @param {Koa} app
 * @param {{brotliQuality: number, zstdLevel: number}} opts
 */
export function useCompression(app, {brotliQuality, zstdLevel}) {
  app.use(async function noVaryOnUncompressed(ctx, next) {
    await next();
    const vary = ctx.response.get('Vary');
    const enc = ctx.response.get('Content-Encoding');
    const type = ctx.response.type;
    if (vary && !enc && type === 'application/json' &&
        vary.toLowerCase().includes('accept-encoding')) {
      // Filter out 'Accept-Encoding' and rejoin the remaining headers
      const headers = vary.split(',').map((h) => h.trim())
          .filter((h) => h.toLowerCase() !== 'accept-encoding');
      if (headers.length) {
        ctx.set('Vary', headers.join(', '));
      } else {
        ctx.remove('Vary');
      }
    }
  });

  app.use(compress({
    gzip: true,
    deflate: false,
    br: {
      params: {
        [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
        [zlib.constants.BROTLI_PARAM_QUALITY]: brotliQuality,
      },
    },
    zstd: {
      params: {
        // eslint-disable-next-line n/no-unsupported-features/node-builtins
        [zlib.constants.ZSTD_c_compressionLevel]: zstdLevel,
      },
    },
  }));
}

/**
 * Records the response body length on `ctx.state.responseLength` for
 * successful (200) responses.
 * @param {Koa} app
 */
export function useResponseLength(app) {
  app.use(async function responseLength(ctx, next) {
    await next();
    const length = ctx.length;
    if (ctx.status === 200 && typeof length === 'number') {
      ctx.state.responseLength = length;
    }
  });
}

/**
 * Writes the PID file (in production), ignores SIGHUP, and starts listening.
 * Call this from inside the `import.meta.url === file://...` guard of the
 * entry-point file so the server only starts when run directly.
 * @param {Koa} app
 * @param {number} defaultPort
 */
export function startServer(app, defaultPort) {
  const logger = app.context.logger;
  if (process.env.NODE_ENV === 'production') {
    fs.writeFileSync(logDir + '/koa.pid', String(process.pid));
    process.on('SIGHUP', () => logger.info('Ignoring SIGHUP'));
  }

  const port = process.env.NODE_PORT || defaultPort;
  app.listen(port, () => {
    const msg = 'Koa server listening on port ' + port;
    logger.info(msg);
    console.log(msg);
  });
}

/**
 * Checkpoint that refuses to enter the rest of the middleware chain once
 * {@link useTimeout} has already fired.
 *
 * A timed-out request is not cancelled -- `Promise.race()` abandons the result
 * but the handler keeps running and keeps burning CPU on a response the client
 * will never see. Sprinkling these between stages caps that waste: measured
 * with a 300ms timeout, a slow lookup followed by a 400ms render runs the
 * render once without a checkpoint and zero times with one.
 *
 * This only helps where the chain can still be interrupted, which means the
 * timer must already have fired -- so it is subject to the same limitation as
 * {@link useTimeout} and does nothing about a single long synchronous handler.
 * @return {function} Koa middleware
 */
export function stopIfTimedOut() {
  return async function stopIfTimedOut0(ctx, next) {
    if (!ctx.state.timeout) {
      await next();
    }
  };
}
