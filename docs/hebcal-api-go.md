# What hebcal-api-go serves (and why www answers 501)

Over 2026 every machine-readable output moved to
[hebcal-api-go](https://github.com/hebcal/hebcal-api-go). In production Varnish
sends that traffic straight to hebcal-api-go; this app answers **501 Not
Implemented** so a misrouted request fails loudly instead of rendering stale
code. Don't reimplement these here -- change hebcal-api-go.

## download.hebcal.com

Entirely hebcal-api-go: iCalendar/CSV/PDF export (`/export`, `/v2`, `/v3`,
`/v4/<protobuf token>`), Yahrzeit downloads, zmanim feeds (`/zmanim`,
`/zmanim2`, `/sunrs`), and the static multi-year `/ical/*.ics|csv` feeds, built
from its copies of `staticCalendars.json` and `dailyLearningConfig.json`. The
old `app-download.js` and everything only it reached were deleted from this
repo.

www still **links** there, so these stay here: `makeDownloadProps.js` (encodes
`/v4/` tokens), `download.proto` / `download_pb.cjs`,
`dailyLearningConfig.json`, `staticCalendars.json`. See
[download-links.md](download-links.md).

## www paths answering 501 here

| Request | Where the 501 is |
|---|---|
| `/hebcal?cfg=json\|fc\|e\|e2\|csv\|ics\|rss` | `goOutputTypes` in `hebcal.js` |
| `/converter?cfg=xml\|json` (other non-`html` `cfg` values, and date ranges `start`/`end`, `h2g&ndays` without `cfg=json`, answer 400 here) | `converter.js` |
| `/shabbat?cfg=json\|r\|i\|i2\|j` (JSON, RSS, iframe/fragment/`document.write` widgets) | `shabbat.js` |
| `/zmanim`, `/geo`, `/shabbat/fridge.cgi` | `router.js` |
| `/h/`, `/s/`, `/o/` short URLs | `router.js` |
| RSS: `/sedrot/*.xml`, `/etc/hdate-*.xml`, `/etc/dafyomi-*.xml`, `/etc/myomi-*.xml` | `router.js` |
| `/holidays/hebcal-<year>[-il].pdf` | `holidayApp.js` |

`/complete` (city autocomplete) is also served by hebcal-api-go in production,
though `complete.js` still answers it here for dev.

## Kept here on purpose

- `/converter` HTML page. (`/converter/csv` is hebcal-api-go's: Varnish routes
  it there and this app answers 501.)
- `/hebcal`: only the HTML form and results page. `client-fullcalendar.js` is
  the browser bundle; its `cfg=fc` JSON feed is hebcal-api-go's.
- `/shabbat`: HTML page only. `views/partials/shabbat-items.ejs` stays (the page
  uses it).
- `/fridge` index form (it submits to hebcal-api-go's `fridge.cgi`).
- `getLocationFromQuery()` (`location.js`) is used in-process by many routes
  even though `/geo` is gone.

## Dev consequences

- The `/link` page's live preview fetches `/shabbat?cfg=i2` by relative URL, so
  in dev it shows the 501 unless a proxy sends it to hebcal-api-go.
- In dev, download links point at a local hebcal-api-go on
  `http://127.0.0.1:8082` (`downloadPrefix` in `makeDownloadProps.js`).
- Browser tests must intercept `/complete`, `/zmanim` etc. with `page.route()`
  (see [testing.md](testing.md)).
- Zmanim `TITLE:`/`MEMO:` strings and Hebrew translations live in
  hebcal-locales and reach hebcal-api-go via the Go module
  `github.com/hebcal/locales` (v1.1.4+).
- Rate-limit headers for routes served by hebcal-api-go can only be added in
  Varnish `vcl_deliver` (see `rateLimit.js`).

## Moving another route

1. Make the handler (or `router.js`) `ctx.throw(501, 'Please use hebcal-api-go for ...')`.
2. Delete code and templates only that route reached; keep anything www
   pages still link to or render.
3. Update tests, this file, `postRoutes.js` if it accepted POST, and any
   comments in `rateLimit.js` / `app-www.js` route labels.
