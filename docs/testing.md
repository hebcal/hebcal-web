# Testing

Vitest + Supertest. Config in `vitest.config.js`; `test/setup.js` installs a
geonames mock. Helpers: `test/testServer.js` (`makeServer`),
`test/mock-mysql.js`, `test/zipsMock.js`, `test/geonamesMock.js`,
`test/conditionalEtag.js`.

## Setup

Always set up the tiny databases before verifying anything -- never skip
verification because "this checkout has no geonames database":

```bash
npm install
node_modules/.bin/make-test-dbs        # or: npx -y --package=@hebcal/geo-sqlite make-test-dbs
touch hebcal-dot-com.ini
npm run build
```

`npm test`'s `pretest` touches the INI and runs `make-test-dbs` if
`geonames.sqlite3` is missing, but does **not** run `npm run build`. Without the build
(CSS + rollup bundles in `views/partials/*.min.js`, `static/i/*`) route tests
fail with 500s that look unrelated to your change.

## Browser checks

Start `PORT=8080 node src/app-www.js` and drive it with the pre-installed
Playwright (`require('playwright')`, `chromium.launch()`). `/complete`,
`/zmanim` and other hebcal-api-go routes answer 501 here, so intercept them
with `page.route()` and answer from the test DB (a `node:sqlite` database:
`new DatabaseSync(path, {readOnly: true})`).

## Harness rules

- **One listening server per file.** `makeServer(app)` does one
  `http.createServer(app.callback())` + `listen(0)` in `beforeAll` and `close()`
  in `afterAll`; tests use `request(server)`, never `request(app.callback())`.
  Bare `app.callback()` makes supertest create and close a fresh ephemeral
  server per request, and under ~20 parallel workers a connection occasionally
  landed on the wrong/closing server (a ~15-20% flake rate of wrong statuses,
  fixed July 2026). `retry: 2` covers the rare residual. Not a Node regression.
- **Pinned INI.** `vitest.config.js` sets
  `HEBCAL_INI_PATH=./test/fixtures/empty.ini`, which `createBaseApp()` honours.
  Otherwise tests inherit the developer's `./hebcal-dot-com.ini` and
  config-gated assertions pass or fail per machine (this happened with Apple
  login credentials on a dev box while CI stayed green). `pretest` only
  `touch`es the INI, which doesn't truncate it. A test needing a feature sets
  keys on `app.context.iniConfig` itself. `.gitignore`'s `!test/fixtures/*.ini`
  negation must stay, or CI loses the fixture and every test dies in
  `readFileSync`.
- **Feature-off tests silence every provider**, not just the one named
  (`disableAllProviders()` in `navbar.test.js`).
- **Location tests must pass against `make-test-dbs`**, which CI uses: ~65
  cities (`node_modules/@hebcal/geo-sqlite/test/fixtures/cities5000.txt`) and a
  zips db with only 90210. A zip like Atlanta 30308 passes on a box with full
  data and fails in CI. Use **90210** via `injectZipsMock(app.context.db)`
  (teardown in `afterAll`), as `hebcal.test.js` does. For cities use one from
  the fixture list and assert the time zone, not the display name
  (`city=PA-Panama+City` is "Panama City" in the test db and "Panamá" in the
  full one). To check, move the real `*.sqlite3` aside, run `make-test-dbs`, run
  the suite, restore.
- **Don't run two full-suite runs concurrently.** `imageFormats.test.js` writes
  fixtures to a fixed path under `static/i/is/` and removes them in
  `afterAll`; parallel runs race (typically `toContain('800w')` fails). If it
  ever needs a real fix, put `process.pid` in the fixture name.
- MySQL is mocked (`mock-mysql.js`); tests never need a real database.
