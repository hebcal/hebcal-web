# Feature notes

Non-obvious behavior per feature. Login has its own doc ([login.md](login.md)),
as do download links ([download-links.md](download-links.md)) and daily learning
([daily-learning.md](daily-learning.md)).

## `/hebcal` form page (`v=0`)

A scraper drives ~46% of `/hebcal` hits as `v=0` (the form, no calendar).
`renderForm` sets `public, max-age=6h` for anonymous requests and `private`
whenever a `C` cookie is present. That guard is load-bearing: the www VCL does
not unset the request cookie for `/hebcal?v=0` and `vcl_hash` omits it, so a
cookie-tailored form would otherwise be shared-cached and leak one visitor's
saved prefs. Gregorian `year` > 9999 or Hebrew > 13760 is a 400.

## Yahrzeit (`yahrzeit.js`, `yahrzeit-email.js`, `yahrzeitCommon.js`)

The "Include anniversary numbers" option (`an`) is **on unless explicitly
`off`** -- always test it via `includeAnniversaryNumber()`, never
`an === 'on'`. Why: ~13k saved calendars predate it and have no `an` key, legacy
`/v2/y/` URLs have no DB row, and `POST /yahrzeit` API clients never send it.
Only the HTML form can turn it off: an unchecked box submits nothing, so the
form also sends a hidden `anf=1`, and `makeQuery()` reads "`anf=1` without
`an=on`" as off. `compactJsonToSave()` stores only `an: 'off'` (drops `on`) so
re-saved legacy rows compare equal. hebcal-shabbat-email's
`src/anniversary.ts` mirrors the same rule.

Edit-page detection in `makeQuery()` keys on `query.id` / the `/edit/` path, so
links back to a saved calendar must be `/yahrzeit/edit/<ulid>`, never
`/yahrzeit?ulid=…` (a `?ulid=` GET silently fails to load it).

**Mid-air collisions.** Each save replaces the whole list, so two people
editing one calendar could silently overwrite each other. `contents.seq` is a
version number: the form's hidden `seq` is one more than the DB row it was built
from (`ctx.state.seq`, kept in step after every POST, including "no change").
In `saveDataToDb()`, a submitted `seq` <= the DB's means the form is stale.
A stale form that still contains every DB entry (`countLostEntries() === 0`)
saves anyway, keeping the DB's `em`. Otherwise nothing is written: the response
is **409** with the form filled with `mergeYahrzeitContents()` (DB entries, then
submitted entries not already there) and a "Not saved yet" alert, so one click
of Update saves the union. The duplicate check runs before "no change". The
UPDATE is a compare-and-swap on `JSON_EXTRACT(contents,'$.seq')`, retried on
loss. A POST without `seq` (API clients) skips the check but still advances
`seq`. Anything else that rewrites `contents` (e.g. `yahrzeit-email.js` adding
`em`) must bump `seq` too.

## Shabbat browse (`shabbat-browse.js`, `/shabbat/browse/<country>[.xml]`)

`init()` runs one `GROUP BY country, admin1` count at startup, which decides
which countries/admin1s get pages and prebuilds the admin1 link list for
countries over `MAX_CITIES_ON_COUNTRY_PAGE` (299), so those pages run no city
query. Per-city hrefs use `geonameIdDefaultCandleMins()`, never
`queryDefaultCandleMins()`: the latter calls `ctx.db.lookupGeoname()`, and
thousands of those per request cost ~80 ms on MX/FR/US and flush GeoDb's
750-entry LRU for every other route. The city queries rely on the
`geoname(country, admin1)` index (geo-sqlite 5.14.2+).

## Torah portions (`sedrot.js`, `parshaYear.js`, `parshaCommon.js`)

Each parsha's Sefaria prose summary lives in hebcal-locales' `en.po` and
`he.po` as the translation of `MEMO:<parsha>` (the `@hebcal/core` name, e.g.
`MEMO:Lech-Lecha`), scraped from sefaria.org / sefaria.org.il. `drash.json`
keeps only `sefaria.target` for the topic link. `makeSummaryHtml()` reads them
with `Locale.lookupTranslation()` (joining the halves of a doubled parsha); www
renders only English, the Hebrew is for hebcal-api-go's Hebrew RSS/iCalendar.
`parshaCommon.js` imports `@hebcal/locales` itself so callers outside the app
see them.

`MEMO:` is also `@hebcal/rest-api`'s holiday-description namespace, and its
`getHolidayDescription()` falls back to `MEMO:` + `ev.basename()`. rest-api
7.3.3+ returns `''` for `PARSHA_HASHAVUA` events, keeping the summary out of
`.csv` rows and JSON `memo`; don't drop below that version. Sefaria embeds
Markdown in some descriptions; the `.po` holds plain text, so re-scraping means
flattening `[text](url)` and `*emphasis*` first.

## Email subscriptions (`email.js`, `emailCommon.js`)

Shabbat candle-lighting email. Anonymous flow: pending row + confirm-by-email.
Signed-in users whose subscribed address equals their verified `user.email` are
activated immediately (see [login.md](login.md)). Subscriptions are keyed by
email address.

## PayPal IPN (`paypal-ipn.js`, `POST /paypal/ipn`)

PayPal's form-urlencoded donation notifications. Echo the body back to PayPal
**byte-for-byte** from `ctx.request.rawBody` (prefixed `cmd=_notify-validate&`)
for a `VERIFIED`/`INVALID` answer -- never re-serialize the parsed object -- and
decode values with the message's own `charset` field (often windows-1252), not
UTF-8. Verify and insert *before* answering: a 503 makes PayPal retry, an empty
200 stops it. Only VERIFIED messages are stored, in `paypal_ipn` (whole message
in `payload` JSON, de-duplicated on `ipn_track_id`, datetimes UTC). Sandbox
(`test_ipn=1`) is ignored unless `hebcal.paypal.ipn.sandbox` is on;
`hebcal.paypal.ipn.receiver_email` optionally pins the receiving account.

## Agent discovery (`agentDiscovery.js`)

`/llms.txt` (content in `views/llms.md`, also the body of the Markdown
homepage), `/openapi.json` (302 -> `/api-docs/openapi.json`), `/developers` and
`/docs` (302 -> `/home/developer-apis`), RFC 9727 `/.well-known/api-catalog`,
the MCP server card at `/.well-known/mcp/server-card.json` and `/server.json`
(mirrors the `io.github.hebcal/hebcal` registry entry; the `/mcp` server is
hebcal-api-go's), and the `/sitemap.xml` index. A sitemap index may not list
another index, so it names the per-country Shabbat browse sitemaps individually
and the WordPress `/home/sitemap.xml` is advertised from robots.txt instead.

**Markdown negotiation**: `Accept: text/markdown` gets Markdown on `/`
(`homepageMarkdown()`) and on every error (`markdownErrors`, mounted just inside
koa-error, which would otherwise send no body). Both set `Vary: Accept`. That
is free on `/` only because the homepage is `Cache-Control: private`; adding
Markdown to a Varnish-cached page would multiply its cache variants by every
distinct Accept string unless the VCL normalizes Accept first.

## Rate-limit headers (`rateLimit.js`)

API responses (`cfg=` requests, `/leyning`, `/learning`,
`/api-docs/openapi.json`) carry IETF `RateLimit-Policy` / `RateLimit` fields.
The numbers mirror the vsthrottle rules in hebcal-devops' `default.vcl`: 150
req/10s per client (`/converter`, served by hebcal-api-go, has its own 60
req/3s limit there); the 429 + `Retry-After: 30` is
Varnish's. This app keeps no counters, so `r` is the full quota. Keep the
constants in sync with the VCL. The middleware must stay outside koa-error.

## Geolocation (`location.js`, `nearestCity.js`, `defaultLangTz.js`, `geoip.js`)

`getLocationFromQuery()` resolves `geonameid`, `zip`, `city`, lat/long etc.
in-process for many routes. IP-based lookups go to the hebcal-geoip2 service
(see [architecture.md](architecture.md)). Default candle-lighting minutes per
city come from `candleMins.js`, shared with the browser autocomplete.
