# CLAUDE.md

hebcal-web is the Koa server for **www.hebcal.com**: the HTML pages for the
`/hebcal` calendar form and results, Shabbat times, holidays, Torah portions,
Yahrzeit, daily learning, email subscriptions and login. ES modules throughout (`"type": "module"`), Node >= 24, one process per
host behind Varnish.

**Most machine-readable output now lives elsewhere.**
[hebcal-api-go](https://github.com/hebcal/hebcal-api-go) serves all of
download.hebcal.com (iCalendar/CSV/PDF, `/v4/` tokens, `/ical/` feeds) and every
`cfg=` API, RSS feed, `/converter` (HTML page too), `/zmanim`, `/geo`,
`/leyning`,
`/complete`, short URLs and widget on www. Varnish routes that traffic there; this app answers **501** for it. Before
adding or fixing an API/feed/export, check
[docs/hebcal-api-go.md](docs/hebcal-api-go.md): it is probably not served here.

## Commands

```bash
npm install
npm run build              # SCSS -> CSS, rollup client bundles; required before tests
npm run lint               # oxlint (CI runs it)
npm test                   # all Vitest tests (pretest creates the tiny test DBs + empty INI)
npx vitest run test/shabbat.test.js     # one file
npm run dev                # www server on :8080 (needs hebcal-dot-com.ini, may be empty)
```

Fresh checkout, or before any verification (unit test, dev server, browser
check) -- always do this rather than reporting a missing database:

```bash
npm install && node_modules/.bin/make-test-dbs && touch hebcal-dot-com.ini && npm run build
```

`make-test-dbs` makes a small `geonames.sqlite3` (~65 cities) and `zips.sqlite3`
(zip 90210 only). Route tests 500 with unrelated-looking errors if
`npm run build` hasn't run. CI (`.github/workflows/node.js.yml`) does install ->
lint -> build -> make-test-dbs -> test with no lockfile. Lint, build and tests
must pass before committing.

If `npm install` says `ETARGET` for a just-published `@hebcal/*` version, that's
stale npm metadata: `npm install --prefer-online`.

## Layout

| Path | What |
|---|---|
| `src/app-www.js` | Builds the Koa app: the middleware stack (order matters), then `wwwRouter()`, then static files |
| `src/router.js` | One `if/else` chain on `ctx.request.path` -> handler. Start here to find a route's code |
| `src/app-common.js` | `createBaseApp()` (INI, logger, GeoDb, MySQL on `app.context`), compression, timeout, metrics |
| `src/<feature>.js` | Route handlers; see the route map in [docs/architecture.md](docs/architecture.md) |
| `src/client-*.js` | Browser code, bundled by `rollup.config.cjs` into `views/partials/*.min.js` (inlined) or `static/i/` |
| `src/render.js` | Precompiling EJS renderer that installs `ctx.render()` |
| `views/`, `views/partials/` | EJS templates |
| `scss/` | Site CSS (Bootstrap 5 + PurgeCSS) -> `static/i/<config.mainCss>` |
| `static/` | Document root in dev (`/var/www/html` in production) |
| `test/` | Vitest + Supertest; helpers `testServer.js`, `mock-mysql.js`, `zipsMock.js` |
| `tools/perf/`, `tools/codemod/` | Profiling harness, EJS codemods |
| `wordpress/` | Theme for www.hebcal.com/home/ (hand-uploaded) |
| `unused/` | Old one-off scripts and SQL migrations; not loaded by anything |
| `hebcal.sql` | MySQL schema |

## Rules that apply to most changes

- **Templates use `locals.foo`, never bare `foo`**, and never assign to
  `locals.*`. `render.js` compiles with `_with: false` and passes the locals
  object through includes unchanged. Templates compile once per process:
  restart the dev server after editing one. See [docs/frontend.md](docs/frontend.md).
- **Never personalize a Varnish-cacheable page server-side** (e.g. "signed in
  as..."). Render per-user state client-side, or mark the response
  `Cache-Control: private`. Any page tailored by the `C` preferences cookie must
  be `private`.
- **Scripts**: no inline `<script>` without `nonce="<%=locals.nonce%>"` (strict
  CSP). Static inline JS goes in a `src/client-*.js` rollup entry; pass
  per-page values via a `<script type="application/json">` block.
- **Download links carry no `href` in the HTML** -- use `data-hebcal-src="<key>"`
  and add the key to `makeDlUrlsForScript()`. See
  [docs/download-links.md](docs/download-links.md).
- **POST routes are listed in `src/postRoutes.js`**; everything else gets a
  405 before the body is parsed. A new or moved POST handler in `router.js` must
  be mirrored there.
- **Headers set by middleware that must survive errors** go *outside* (before)
  `koa-error` in `app-www.js`; koa-error discards headers on error responses.
- **Slow synchronous work blocks the whole process** and `useTimeout()` can't
  interrupt it. Bound the input instead (see `dropDailyLearningOutsideRange()`).
- **Out-of-range years answer 410.** Changing a range means updating the table in
  [docs/year-ranges.md](docs/year-ranges.md) and the Varnish VCL in hebcal-devops.
- **No `.po` files here.** UI strings and translations live in
  [hebcal-locales](https://github.com/hebcal/hebcal-locales); keep
  `import '@hebcal/locales'` after the first `@hebcal/core` import.
- **Yahrzeit "anniversary numbers" (`an`) is on unless explicitly `off`**: test
  it with `includeAnniversaryNumber()`, never `an === 'on'`.
- **`dailyLearningConfig.json` and `staticCalendars.json` are copied into
  hebcal-api-go**; after changing either, that repo needs `make sync-webconfig`.
- Bumping `config.mainCss`/`config.sprite` in `package.json` also means
  updating `wordpress/hebcal-bootstrap/functions.php`.

## Database user migration

**Planned move from `mradwin_hebcal` to `hebcal_app`** (proposed December 2026):
a second, `caching_sha2_password` database user runs in parallel, and each host
opts in through `hebcal.mysql.{user,password,tls}` in its own
`/etc/hebcal-dot-com.ini`. Set `hebcal.mysql.tls=skip-verify` on a host **before** switching
its user: without TLS, mysql2 fails with `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`
whenever the server does not have the login cached. The steps and
their status are in hebcal-devops' `CLAUDE.md`, under "MySQL accounts".

## Testing rules

- Route tests use one server per file: `makeServer(app)` from
  `test/testServer.js` and `request(server)`, never `request(app.callback())`.
- Tests must pass against `make-test-dbs`, not full production DBs: use zip
  **90210** via `injectZipsMock()` and cities from the fixture list; assert time
  zones rather than exact city names.
- The suite reads `test/fixtures/empty.ini` (`HEBCAL_INI_PATH`), never your
  `hebcal-dot-com.ini`. A test needing a feature sets keys on
  `app.context.iniConfig`; a test asserting a feature is off must disable every
  login provider.
- Don't run two full-suite runs at once (`imageFormats.test.js` shares paths).

More, including browser checks with Playwright: [docs/testing.md](docs/testing.md).

## Further docs (read when the task touches the area)

| Doc | Read when |
|---|---|
| [docs/architecture.md](docs/architecture.md) | Finding code for a route; middleware order; data files; databases; INI config keys; sibling repos; deploy |
| [docs/hebcal-api-go.md](docs/hebcal-api-go.md) | Anything about APIs, `cfg=`, feeds, exports, download.hebcal.com, or a 501 |
| [docs/features.md](docs/features.md) | Yahrzeit, Shabbat browse, parsha summaries, email, PayPal IPN, agent discovery / llms.txt, rate-limit headers, geolocation |
| [docs/login.md](docs/login.md) | Sign in with Google/Apple, sessions, `/account`, signed-in email/Yahrzeit flows |
| [docs/download-links.md](docs/download-links.md) | The download modal, `makeDownloadProps.js`, `/v4/` tokens, `.ics` links |
| [docs/daily-learning.md](docs/daily-learning.md) | Adding or changing a daily learning calendar; `download.proto` |
| [docs/frontend.md](docs/frontend.md) | Templates and `render.js`, client JS, CSS build, critical CSS, SVG sprites, WordPress theme |
| [docs/year-ranges.md](docs/year-ranges.md) | 410 Gone / year validation on any route |
| [docs/testing.md](docs/testing.md) | Test harness details, flakiness history, browser checks |
| [docs/performance.md](docs/performance.md) | Profiling, compression tuning, render cost, event-loop stalls |
