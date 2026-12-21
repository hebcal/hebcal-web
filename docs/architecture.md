# Architecture

## Request path

Production: client -> Varnish (cache, rate limiting, 410 guards, routing) ->
either this app (`app-www.js`, one Node process per `w` host) or hebcal-api-go.
TLS ends at Varnish/Caddy, so Koa sees plain http. Several w hosts sit behind
Varnish, which is why sessions live in MySQL rather than process memory.

`src/app-www.js` builds the app. Middleware order, top to bottom (order is
load-bearing; read the comments in the file before moving anything):

1. `createBaseApp()` (`app-common.js`): reads the INI (`HEBCAL_INI_PATH` or
   `./hebcal-dot-com.ini` relative to cwd -- the process exits if missing), puts
   `logger`, `iniConfig`, `db` (GeoDb) and `mysql` on `app.context`.
2. GeoIP client, backend hostname header, Prometheus metrics
   (`useObservability`, route labels), AI-chatbot logger, `useTimeout()` (8s,
   I/O only).
3. `fixup0`: template globals on `ctx.state` (`spriteHref`, `mainCssHref`,
   `jsonForScript`, `makeDlUrlsForScript`, ...), query-string cleanup (`;` -> `&`,
   first value wins for repeated keys).
4. Compression (gzip/br/zstd), response length, `useRender()`.
5. `noSniff`, error-page CSP, `rateLimitHeaders()` -- all **outside**
   `koa-error`, which discards headers set on error responses.
6. `koa-error` (renders `views/error.ejs`), then `markdownErrors`.
7. HTTP method check (GET/POST/HEAD/OPTIONS), `rejectMethodsOnGetOnlyPaths`
   (405 before the body is read; table in `postRoutes.js`), body parser,
   `stopIfTimedOut()`, CORS for `cfg=` requests, strict nonce CSP, session
   load (`ctx.state.user`, login-provider flags).
8. `wwwRouter()` (`router.js`), then static 404 redirects for old versioned
   asset names, then `koa-static` from `DOCUMENT_ROOT`.

`app-www.js` exports `{app}` and only listens when run directly, so tests and
`tools/perf/server.js` import it.

## Route map

`router.js` is a single `if/else` chain on the path. Main handlers:

| Path | Module |
|---|---|
| `/` | `homepage.js` (Markdown on `Accept: text/markdown`) |
| `/converter` | `converter.js` (HTML single date); `/converter/csv` answers 501 (Varnish sends it to hebcal-api-go) |
| `/hebcal` | `hebcal.js` (form `v=0`, results via `hebcalResults.js`; events from `calendar.js`) |
| `/shabbat` | `shabbat.js`; `/shabbat/browse/*` -> `shabbat-browse.js` |
| `/holidays/*` | `holidayApp.js` -> `holidayIndex.js`, `holidayYearIndex.js`, `holidayDetail.js` (`holidayMeta.js`, `getHolidayMeta.js`, `holidays.json`) |
| `/sedrot/*` | `parshaIndex.js`, `parshaMultiIndex.js` (`/sedrot/grid`), `parshaYear.js`, `sedrot.js` (detail), `parsha-csv.js`; shared `parshaCommon.js`, `drash.json` |
| `/yahrzeit*` | `yahrzeit.js`, `yahrzeit-email.js`, `yahrzeitCommon.js`, `yahrzeitEvents.js` |
| `/learning` | `dailyLearning.js` (config in `dailyLearningConfig.json`) |
| `/leyning` | `leyning.js` (JSON) |
| `/omer` | `omerApp.js` |
| `/email*` | `email.js`, `emailCommon.js`, `emailOpen.js` |
| `/login*`, `/logout`, `/account` | `login.js` (+ `oauthGoogle.js`, `oauthApple.js`, `oauthMicrosoft.js`, `session.js`, `userAccount.js`, `accountSubscriptions.js`) |
| `/paypal/ipn` | `paypal-ipn.js` |
| `/link` | `shabbat-link.js` (widget builder page) |
| `/ical/` | inline in `router.js` (`views/ical.ejs`, `staticCalendars.json`) |
| `/fridge` | `fridge.js` (index page; `/shabbat/fridge.cgi` itself is hebcal-api-go) |
| `/etc/hdate-*.js` | `hdate.js` |
| `/api-docs/` | `apiDocs.js` (`static/api-docs/openapi.json`) |
| `/llms.txt`, `/sitemap.xml`, `/.well-known/*`, `/server.json` | `agentDiscovery.js`, `securityTxt.js` |
| `/ma/`, `/matomo/` | `sendGif.js`, `matomoTrack.js` |
| `/robots.txt`, `/ping` | inline in `router.js` |

Routes answering 501 are listed in [hebcal-api-go.md](hebcal-api-go.md).

Shared helpers: `common.js` (redirects, `DOCUMENT_ROOT`, `jsonForScript`,
`rejectForgedCrossOriginPost`), `cacheControl.js`, `urlArgs.js` (query <->
options), `location.js` / `nearestCity.js` / `defaultLangTz.js` / `geoip.js`
(location), `cookie.js` (the `C` preferences cookie), `dateUtil.js`, `lang.js`,
`etag.js`, `logger.js` (Pino), `db.js` (MySQL pool).

## Data and storage

- **JSON in `src/`**: `holidays.json`, `drash.json`,
  `dailyLearningConfig.json`, `staticCalendars.json` (last two mirrored in
  hebcal-api-go).
- **MySQL** (`hebcal.sql`): Yahrzeit calendars and email subscriptions, Shabbat
  email subscriptions and bounces, email opens, `user` / `user_identity` /
  `user_session`, `paypal_ipn`.
- **SQLite** `geonames.sqlite3`, `zips.sqlite3` via `@hebcal/geo-sqlite`
  (`ctx.db`). Production data: `node_modules/@hebcal/geo-sqlite/bin/download-and-make-dbs`;
  tests: `make-test-dbs`.
- **GeoIP**: not loaded in-process. `geoipClient.js` talks to the
  [hebcal-geoip2](https://github.com/hebcal/hebcal-geoip2) service over a Unix
  socket (`/run/hebcal-geoip2/geoip2.sock`); if unreachable,
  `getLocationFromGeoIp()` returns `{geo:'none'}`.

## Configuration (`hebcal-dot-com.ini`)

Every key is optional in dev; features self-disable without theirs.

| Keys | Used by |
|---|---|
| `hebcal.mysql.{host,port,user,password,dbname}` | `db.js` |
| `hebcal.email.shabbat.{host,user,password}` | SMTP for confirmation mail |
| `hebcal.geoip.{socket,host,port}` | `geoip.js` |
| `hebcal.google.oauth.{client_id,client_secret,redirect_uri,disabled}` | `oauthGoogle.js` |
| `hebcal.apple.oauth.{client_id,team_id,key_id,private_key,private_key_file,redirect_uri,disabled}` | `oauthApple.js` |
| `hebcal.microsoft.oauth.{client_id,client_secret,tenant,redirect_uri,disabled}` | `oauthMicrosoft.js` |
| `hebcal.session.secret` | `session.js` |
| `hebcal.paypal.ipn.{sandbox,receiver_email}` | `paypal-ipn.js` |

## Translations

No `.po` files here. Every UI string translation lives in
[hebcal-locales](https://github.com/hebcal/hebcal-locales)' `po/*.po` and ships
in `@hebcal/locales`, imported by `app-www.js` for its side effect of
registering with `Locale`. To change a string: edit hebcal-locales, publish,
bump the dependency.

`en.po`, `he.po` and `ashkenazi.po` merge into what `@hebcal/hdate` /
`@hebcal/core` register. `he-x-NoNikud` is derived from `he` by
`Locale.copyLocaleNoNikud`, then `he-x-NoNikud.po` overrides words that
stripping nikud would leave ambiguous. Some zmanim strings in our `he.po`
intentionally differ from `@hebcal/core`'s (e.g. `Sunset` = `שְׁקִיעָה`); ours win
only because `@hebcal/core` is evaluated first, so keep `import '@hebcal/locales'`
after the first `@hebcal/core` import.

## Related repositories

| Repo | Relationship |
|---|---|
| hebcal-api-go | download.hebcal.com and all www APIs/feeds; embeds copies of `dailyLearningConfig.json`, `staticCalendars.json`, `download.proto` |
| hebcal-locales | All translations (`@hebcal/locales`, and the Go module `github.com/hebcal/locales`) |
| hebcal-devops | Varnish `default.vcl` (routing, rate limits, 410 guards), alerting |
| hebcal-geoip2 | GeoIP lookup microservice |
| hebcal-shabbat-email | Weekly Shabbat / Yahrzeit mailers and retention cron; mirrors some rules here (e.g. `src/anniversary.ts`) |
| `@hebcal/*` npm packages | core, hdate, learning, leyning, rest-api, triennial, geo-sqlite |

## Deploy

`deploy.sh` (`npm run deploy`, run on each host): build, refresh sprite
symlink, pre-compress versioned static assets with brotli/gzip, rsync
`static/` -> `/var/www/html`, `src/` -> `/var/www/dist`, `views/`,
`node_modules/`. Production logs go to `/var/log/hebcal`.
