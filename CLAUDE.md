# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**hebcal-web** is a Node.js web server for Hebcal.com — a Hebrew calendar and Jewish holiday service. It runs one Koa HTTP server for `www.hebcal.com`: Hebrew date converter, Yahrzeit (memorial dates), Shabbat times, holiday info, Torah portions, daily learning, etc.

`download.hebcal.com` (iCalendar/CSV/PDF export, the zmanim feeds, and the
static `/ical/` feeds) used to be a second Koa app in this repo
(`app-download.js`). It is now served entirely by
[hebcal-api-go](https://github.com/hebcal/hebcal-api-go), and that app and every
module only it reached (`hebcal-download.js`, `yahrzeitDownload.js`,
`zmanimDownload.js`, `zmanimCommon.js`, `deserializeDownload.js`,
`staticCalendars.js`, `makeStaticCalendars.js`, `kindness.js`,
`gen-static-ical.sh`) were deleted. www still *links* to download.hebcal.com,
so `makeDownloadProps.js` (which encodes the `/v4/` protobuf tokens),
`download.proto`/`download_pb.cjs`, `dailyLearningConfig.json` and
`staticCalendars.json` all stay.

All source files use ES modules (`"type": "module"` in package.json). Requires Node.js >= 24.

## Setup

```bash
npm install
node_modules/@hebcal/geo-sqlite/bin/download-and-make-dbs  # download geonames.sqlite3, zips.sqlite3
touch hebcal-dot-com.ini                                     # local config (can be empty for dev)
npm run build                                                # compile PO translations, SCSS, rollup bundles
```

### Bumping `@hebcal/*` dependencies

When `npm install` fails with `ETARGET` / "No matching version found for
`@hebcal/<pkg>@^x.y.z`" shortly after that version was published, the cause is
stale cached registry metadata (npm reuses its on-disk packument without
re-checking the registry until it ages past the freshness window), not a real
missing version. Fix: `npm install --prefer-online` (forces ETag revalidation of
metadata — lightweight, preferred). Heavier fallback: `npm cache clean --force`
then `npm install`. Confirm the registry actually has it first with
`npm view @hebcal/<pkg>@<ver> version --prefer-online`.

## Commands

```bash
npm test                   # run all Vitest unit tests
npm run test:coverage      # with v8 coverage report
npm run test:watch         # watch mode

npm run dev                # start www.hebcal.com server

npm run build              # full build: css-compile + css-rename + rollup
npm run css-compile        # compile SCSS → CSS (Sass + PostCSS + PurgeCSS)
```

## Running a single test file

```bash
npx vitest run test/converter.test.js
```

## Architecture

### Server
- `src/app-www.js` — Koa app for www.hebcal.com, mounts all routes via `src/router.js`

### Key shared modules
- `src/db.js` — MySQL connection pool (credentials from `hebcal-dot-com.ini`)
- `src/common.js` — shared HTTP utilities (redirects, error handling, response helpers)
- `src/logger.js` — Pino structured logging

### Feature modules (`src/`)
Each feature is typically one or a few files handling routing, business logic, and EJS template rendering:
- **Date conversion**: `converter.js`, `dateUtil.js`. The `?cfg=xml` and
  `?cfg=json` API variants were removed from this app; `/converter?cfg=xml`
  and `?cfg=json` now return 501 and are served exclusively by
  [hebcal-api-go](https://github.com/hebcal/hebcal-api-go) (the removed
  `converter-xml.ejs` template went with them). Date-range batch conversion
  (`start`/`end` and `h2g&ndays`, the old cfg=json batch mode) also moved to
  hebcal-api-go, so `converter.js` returns 501 for those inputs — the
  `convertDateRange()` function and `dateUtil.js`'s `getStartAndEnd()` (with its
  `isoToDayjs`/`MAX_DAYS` helpers) were deleted. `/converter` still renders the
  HTML single-date page here. `/converter/csv` (`dateConverterCsv`) is also kept:
  in production Varnish routes those requests to the hebcal-api-go backend, not
  to this one, but the handler stays here so the CSV export can be exercised in
  local testing.
- **Holidays**: `holidayApp.js`, `getHolidayMeta.js`
- **Shabbat/Zmanim**: `shabbat.js`. Zmanim (`src/zmanim.js`) was removed from
  www.hebcal.com — `/zmanim` and `/geo` on **app-www** now return 501 (see
  `router.js`) and are served by hebcal-api-go, as are the zmanim iCalendar
  feeds on download.hebcal.com (`/zmanim`, `/zmanim2`, `/sunrs`). Their
  `TITLE:`/`MEMO:` strings and Hebrew translations live in hebcal-locales'
  `po/` (see "Localization") and reach hebcal-api-go through the Go module
  github.com/hebcal/locales (v1.1.4+).
- **Shabbat browse** (`shabbat-browse.js`, `/shabbat/browse/<country>[.xml]`):
  `init()` runs one `GROUP BY country, admin1` count at startup, which
  decides which countries/admin1s get pages and prebuilds the admin1 link
  list for countries over `MAX_CITIES_ON_COUNTRY_PAGE` (299), so those HTML
  pages run no city query. Per-city hrefs use `geonameIdDefaultCandleMins()`,
  never `queryDefaultCandleMins()`: the latter calls `ctx.db.lookupGeoname()`,
  and thousands of those per request cost ~80 ms on MX/FR/US and flush
  GeoDb's 750-entry LRU for every other route. The city queries rely on
  geo-sqlite 5.14.2+'s `geoname(country, admin1)` index.
- **Yahrzeit**: `yahrzeit.js`, `yahrzeit-email.js`, `yahrzeitCommon.js`.
  The "Include anniversary numbers" option (`an`) is **on unless explicitly
  `off`** — always test it via `includeAnniversaryNumber()`, never
  `an === 'on'`. ~13k saved calendars predate it and have no `an` key, legacy
  `/v2/y/` URLs have no DB row at all, and `POST /yahrzeit` API clients never
  send it. Only the HTML form can turn it off: an unchecked box submits
  nothing, so the form also sends a hidden `anf=1`, and `makeQuery()` reads
  "`anf=1` without `an=on`" as off. `compactJsonToSave()` stores only
  `an: 'off'` (drops `on`) so re-saved legacy rows compare equal.
  hebcal-shabbat-email's `src/anniversary.ts` mirrors the same rule.
- **Download links**: `makeDownloadProps.js` builds the download.hebcal.com
  URLs (`/v4/<protobuf token>/…`, `/v3/…` for Yahrzeit) that every page's
  download modal shows; hebcal-api-go serves them. One host,
  `downloadPrefix`, covers all of them: `https://download.hebcal.com` in
  production and a local hebcal-api-go at `http://127.0.0.1:8082` in dev.
  `test/makeDownloadProps.test.js` decodes the tokens with a test-only copy
  of the old server-side decoder (`test/deserializeDownload.js`).
  **Download links carry no href in the HTML**, to keep non-JS crawlers off
  download.hebcal.com: the modal's links and the results page's Print/PDF
  links are rendered with only `data-hebcal-src`/`data-hebcal-attr`, and
  `download-modal-script.ejs` fills them in on load from the `#dlURLs` JSON,
  which `makeDlUrlsForScript()` builds as host-less `/v4/…`/`/v3/…` paths plus
  `host`. Do not reintroduce `href="<%= locals.url.pdf %>"` and
  friends; add `data-hebcal-src="<key>"` instead (and the key to
  `makeDlUrlsForScript()`). `myPrint()` reads `#print-pdf`'s href, which is
  set by that script.
  **Alternate .ics downloads**: next to the subscribe button each of the
  Apple / Outlook PC / Google tabs offers a one-time "Download <year> only"
  (`ics1year`) and, when the page's numYears is > 1, a "Download
  <year>-<year+n-1>" (`icsMultiYear`, e.g. `hebcal_2019_2025.ics` or
  `hebcal_5787h_5793h.ics`). Both come from the shared
  `views/partials/download-modal-alt.ejs`. `makeDownloadProps(ctx, q,
  options, numYears)` sets everything the modal reads -- `url`, `filename`,
  `numYears`/`currentYear` for the subscription blurb, `downloadAltTitle` --
  and skips the multi-year link for numYears 1, a single month, or a
  start/end range. Callers set only `url.title`, call `useStaticIcalFeed()`
  to point the subscribe links at a `/ical/` feed, and (only `/hebcal`) add
  `filename.pdf` to show the PDF tab.
- **RSS**: `rss.js` (RSS 2.0 generation), `parshaRss.js`, `dafYomiRss.js`, `rssCommon.js`
- **FullCalendar**: `fullcalendar.js` (`/hebcal?cfg=fc` server-side JSON);
  `client-fullcalendar.js` is the separate browser bundle
- **Event memos**: `torahMemo.js` (Torah & Haftarah summaries), `icalCommon.js`
  (assembles the iCalendar `DESCRIPTION`). `@hebcal/icalendar` no longer builds
  the `DESCRIPTION` itself, so routes construct their events with
  `makeIcalEvents()` / `makeIcalendar()`, which pass the memo through the
  per-event `IcalEvent` option. `createMemo()` gathers every piece itself —
  parsha summary, holiday description, Omer count, Torah reading, tracking URL
  — so callers never pre-populate anything. Prose follows `options.locale`:
  Hebrew locales get Hebrew parsha summaries and holiday descriptions
  (`localizedHolidayDescription()`), everything else English. Never write the generated memo back
  onto the event: `@hebcal/core` caches and shares holiday event instances
  across requests, so a memo set here would leak into later calendars, and the
  .csv export wants a different memo on the same event anyway. The .csv side
  follows the same rule: `eventsWithParshaToCsv()` (in `parshaCommon.js`) passes
  the special-Shabbat name to `eventToCsv()` via its per-call `memo` option, so
  every CSV route uses it in place of `eventsToCsv()` and rendering a calendar
  twice yields identical bytes.
- **Static feeds**: the multi-year .ics/.csv feeds at
  download.hebcal.com/ical/ are generated by hebcal-api-go from its copy of
  `staticCalendars.json` and `dailyLearningConfig.json`. www still reads both
  files (the `/ical` page, `/hebcal` form, `/learning`, download modal).
- **Torah/Parsha**: `sedrot.js`, `parshaYear.js`, `parshaCommon.js`.
  Each parsha's Sefaria prose summary lives in hebcal-locales' `en.po` and
  `he.po` as the translation of `MEMO:<parsha>` (the `@hebcal/core` parsha
  name, e.g. `MEMO:Lech-Lecha`), scraped from sefaria.org / sefaria.org.il;
  `drash.json` keeps only `sefaria.target` for the topic link. `makeSummaryHtml()`
  reads them with `Locale.lookupTranslation()` (joining the halves of a doubled
  parsha), and `getParshaSummary(ev, locale)` picks Hebrew or English, so the
  Hebrew RSS feeds (`/sedrot/index-he.xml`, `…-he-x-NoNikud.xml`, `lg=h`) and
  the Hebrew iCalendar downloads carry Hebrew prose instead of English.
  `parshaCommon.js` imports `@hebcal/locales` itself so callers outside the
  app still see them. `MEMO:` is also
  `@hebcal/rest-api`'s holiday-description namespace, and its
  `getHolidayDescription()` falls back to `MEMO:` + `ev.basename()` -- the bare
  parsha name for a parsha event. rest-api 7.3.3+ returns `''` for
  `PARSHA_HASHAVUA` events, which keeps the summary out of `.csv` rows and the
  classic JSON `memo`; don't drop below that version. Sefaria edits these descriptions over time
  and embeds Markdown in some of them; the `.po` holds plain text, so
  re-scraping means flattening `[text](url)` and `*emphasis*` first.
- **Daily learning**: `dailyLearning.js` (Daf Yomi, etc.). Every schedule is
  driven by one entry in `src/dailyLearningConfig.json`; see "Adding a daily
  learning calendar" below.
- **Email subscriptions**: `email.js`, `emailCommon.js`
- **Login / accounts** (`login.js`, `session.js`, `oauthGoogle.js`,
  `oauthApple.js`, `userAccount.js`): "Sign in with Google" and "Sign in with
  Apple" via OpenID Connect (Authorization Code, using `openid-client`; PKCE on
  Google only). This is the app's *only* notion of an
  authenticated user — everything else (Yahrzeit, email) is identified by
  unguessable capability tokens, not accounts. `session.js` holds DB-backed
  sessions (the `user_session` table) behind a signed, `httpOnly` `S` cookie;
  a store must be shared because each www host is one process and several w
  servers sit behind Varnish. `loadSession()` runs as middleware in
  `app-www.js` and sets `ctx.state.user` — it early-returns with no DB hit when
  no `S` cookie is present, so anonymous requests (the vast majority) pay
  nothing. `userAccount.js` maps a provider login to a `user` row via
  `user_identity`, merging accounts across providers **only** on a
  provider-verified email. All routes (`/login`, `/login/google`,
  `/login/google/callback`, `/login/apple`, `/login/apple/callback`, `/logout`,
  `/account`) set `Cache-Control: private, no-store`. **Config**:
  `hebcal.google.oauth.*`, `hebcal.apple.oauth.*` and `hebcal.session.secret` in
  `hebcal-dot-com.ini`; each provider self-disables (its button disappears, its
  `/login/<provider>` 404s) when its keys are absent, so dev hosts and tests
  without secrets are unaffected. A `hebcal.<provider>.oauth.disabled` flag
  (1/true/yes/on) is an explicit kill switch so a provider can ship to main but
  be turned off in production without removing the credentials;
  `isGoogleLoginConfigured()` / `isAppleLoginConfigured()` are the single gates,
  and `app-www.js` exposes them as `ctx.state.googleLoginEnabled` /
  `ctx.state.appleLoginEnabled`, plus `ctx.state.loginEnabled` (either one) for
  the surrounding chrome -- the navbar account element, a modal's "or use your
  email address" divider -- which appears as soon as *any* provider is
  available. Templates must gate a specific button on that provider's flag and
  everything around it on `loginEnabled`, or a host running only one provider
  renders an empty sign-in box. **Redirect URI**: `googleRedirectUri()` derives it from the request
  host for loopback addresses (so `localhost` and `127.0.0.1` each redirect back
  to themselves in dev -- both must be registered on the OAuth client), and uses
  the configured `redirect_uri` (or the www.hebcal.com default) otherwise. The
  chosen URI is recorded in the signed transaction cookie so the callback's
  token exchange uses the exact same value. **`/account`** lists the signed-in
  user's Shabbat and Yahrzeit+Anniversary email subscriptions
  (`accountSubscriptions.js` joins them by the account's verified email --
  `hebcal_shabbat_email.email_address` and the active `yahrzeit_email` rows);
  the Shabbat "Manage subscription" link deep-links to `/email?e=<base64 email>`
  so the form pre-fills that subscriber's saved settings. **Yahrzeit
  integration**: the yahrzeit email modal shows the Google button (anonymous
  users), and a signed-in user's toolbar "Save"/"Email reminders" button is a
  direct `POST /yahrzeit/email` (no modal) that activates the subscription and
  redirects to `/yahrzeit/edit/<ulid>?saved=1` (`yahrzeit.js` surfaces
  `savedToAccount` for the success alert). `yahrzeit-email.js` activates
  immediately for a signed-in verified email (skipping the confirmation email),
  and marking the calendar `downloaded=1` — so the hebcal-shabbat-email
  retention cron does not prune it — happens for free because that handler
  already calls `getYahrzeitDetailsFromDb()`. Sign-in `next` targets that route
  back to a calendar must use `/yahrzeit/edit/<ulid>`, never `/yahrzeit?ulid=…`:
  `makeQuery()` keys GET edit-page detection on `query.id`/the `/edit/` path,
  so a `?ulid=` GET silently fails to load the calendar. **Navbar account
  element**: `navbar.ejs` renders a "Sign in" and an "Account" (→ `/account`)
  link identically for every viewer (cache-safe) and a small inline script flips
  between them by reading a `hu=1` flag packed into the existing `C` cookie —
  NOT a server-rendered "signed in as…" (which would poison the Varnish cache).
  `setLoginHintCookie()` (in `cookie.js`) adds/removes `hu` on login/logout and
  `makeCookie()` preserves it across preference rewrites. The
  `google-signin-button.ejs` uses the 4-colour Google "G" from the color-icons
  sprite (`#google-color`); `apple-signin-button.ejs` uses the monochrome
  sprite's `#icon-appleinc` with `fill="currentColor"`. Both are plain links to
  our own `/login/<provider>`, **not** a provider JS widget, so no page needs a
  third-party script or a CSP exception. **Varnish caveat**: do not
  personalize otherwise-cacheable pages (e.g. a "signed in as…" navbar)
  server-side — a cached anonymous copy would leak to logged-in users and vice
  versa. Render login state client-side instead.
  **Apple differs from Google in four ways that shape `oauthApple.js`**, none
  optional. (1) **There is no static client secret** — Apple issues a `.p8`
  ES256 key and wants a short-lived JWT signed with it (`iss`=Team ID,
  `sub`=Services ID, `aud`=`https://appleid.apple.com`) in the `client_secret`
  field of every token request. `makeClientSecret()` mints one per request with
  `node:crypto` (no `jose` dependency); ES256 needs
  `dsaEncoding: 'ieee-p1363'`, because node's EC default is DER and Apple
  rejects that. It is passed via a **custom `ClientAuth` function**, not
  `oidc.ClientSecretPost('…')`, because the cached `Configuration` would
  otherwise freeze an expiring secret. Apple's discovery document advertises
  `client_secret_post` and nothing else. (2) **The callback is a cross-site
  POST**: Apple requires `response_mode=form_post` whenever a scope is
  requested, and the `email` scope is what makes account merging work at all.
  So `/login/apple/callback` accepts POST (it must *not* go through
  `onlyGetAndHead()`), does **not** call `rejectForgedCrossOriginPost()` — the
  real callback carries `Origin: https://appleid.apple.com`, and `state` bound
  to the browser by the transaction cookie is the CSRF guarantee — and
  synthesizes a URL from the body so `openid-client` can read the response
  where it expects to. The knock-on is the **transaction cookie**: `SameSite=Lax`
  is simply not sent on a cross-site POST, so the Apple flavour must be
  `SameSite=None; Secure`. `ctx.cookies.set()` refuses to emit `Secure` (Koa
  sees http — TLS ends at Varnish/Caddy), so `setTxnCookie()` in `login.js`
  writes the header by hand. One `OT` cookie name serves both providers and the
  payload names the provider, so an Apple transaction — which *does* ride along
  cross-site — cannot be spent in the Google callback. (3) **No PKCE**: Apple's
  discovery document lists no `code_challenge_methods_supported`, and this is a
  confidential client whose token request is already authenticated by the signed
  secret. (4) **The display name arrives exactly once**, in the `user` field of
  the first callback POST, never in an ID token and never on a later sign-in —
  `parseAppleUserField()` grabs it there or it is lost forever.
  **"Hide My Email"** gives an `@privaterelay.appleid.com` alias (flagged by the
  `is_private_email` claim). It is a real, deliverable address, but Apple's relay
  only forwards from senders registered under **Sign in with Apple → Email
  Communication**; without that, a subscriber who hid their address silently
  stops receiving the weekly Shabbat and Yahrzeit mail.
  **`/email` integration**: `email.js` pre-fills a signed-in user's email and,
  when the subscribed address equals their provider-verified `user.email`,
  activates the Shabbat subscription immediately via `subscribeVerifiedUser()`
  instead of the pending + confirm-by-email round-trip (`insertSub()` is the
  shared writer for both). The signed-in `/email` page is marked
  `Cache-Control: private`. The reusable `google-signin-button.ejs` and
  `apple-signin-button.ejs` partials are included by `login.ejs`, `email.ejs`,
  `yahrzeit.ejs`, and the (cache-safe, non-personalized)
  `email-candles-modal.ejs`. In the two modals the buttons sit inside a
  `#emc-signin` / `#ye-signin` wrapper so the signed-in client-side scripts hide
  the whole group with one `hidden` — that wrapper must not carry `d-grid`,
  whose `display:grid !important` overrides `hidden`. No account/subscription migration was needed for
  pre-existing subscribers: the old flows never created `user` rows, subscriptions
  are keyed by email address, and re-subscribing while signed in reuses the same
  email-keyed row -- so nothing is duplicated, and old subscriptions surface by an
  email join once an account page lists them.
- **PayPal IPN** (`paypal-ipn.js`, `POST /paypal/ipn`): PayPal's
  form-urlencoded donation notifications. The body is echoed back to PayPal
  **byte-for-byte** from `ctx.request.rawBody` (prefixed `cmd=_notify-validate&`)
  for a `VERIFIED`/`INVALID` answer -- never re-serialize the parsed object, and
  decode values with the message's own `charset` field (often windows-1252),
  not as UTF-8. Verify and insert *before* answering: a 503 makes PayPal retry,
  an empty 200 stops it. Only VERIFIED messages are stored, into `paypal_ipn`
  (see `hebcal.sql`; whole message in `payload` JSON, de-duplicated on
  `ipn_track_id`, datetimes UTC). Sandbox (`test_ipn=1`) is ignored unless
  `hebcal.paypal.ipn.sandbox` is on; `hebcal.paypal.ipn.receiver_email`
  optionally pins the receiving account.
- **Agent discovery** (`agentDiscovery.js`): `/llms.txt` (content in
  `views/llms.md`, which is also the body of the Markdown homepage),
  `/openapi.json` (302 → `/api-docs/openapi.json`), `/developers` and `/docs`
  (302 → `/home/developer-apis`), the RFC 9727 `/.well-known/api-catalog`, the
  MCP server card at `/.well-known/mcp/server-card.json` and `/server.json`
  (mirrors the `io.github.hebcal/hebcal` registry entry; the `/mcp` server
  itself is hebcal-api-go's), and the `/sitemap.xml` index. A sitemap index may
  not list another index, so it names the per-country Shabbat browse sitemaps
  individually and the WordPress `/home/sitemap.xml` index is advertised from
  robots.txt instead. **Markdown negotiation**: `Accept: text/markdown` gets
  Markdown on `/` (`homepageMarkdown()`) and on every error (`markdownErrors`,
  mounted just inside koa-error, which would otherwise send no body at all).
  Both set `Vary: Accept`. That is free on `/` only because the homepage is
  `Cache-Control: private`; adding Markdown to a Varnish-cached page would
  multiply its cache variants by every distinct browser Accept string unless
  the VCL normalizes Accept first.
- **Rate-limit headers** (`rateLimit.js`): API responses (`cfg=` requests,
  `/leyning`, `/learning`, `/api-docs/openapi.json`) carry the IETF
  `RateLimit-Policy` / `RateLimit` fields. The numbers mirror the vsthrottle
  rules in Varnish's `default.vcl` (hebcal-devops): 150 req/10s per client, and
  60 req/3s for `/converter`; the 429 + `Retry-After: 30` is Varnish's. This app
  keeps no counters, so `r` is the full quota. Keep the constants in sync with
  the VCL. Converter/shabbat `cfg=json`, `/zmanim` and `/complete` are served by
  hebcal-api-go, so only Varnish `vcl_deliver` can cover them. The middleware
  must stay *outside* koa-error, which discards headers set on error responses.
- **Geolocation**: `location.js`, `nearestCity.js`, `defaultLangTz.js`. The
  standalone `/geo` JSON lookup route on app-www was removed (now 501 → served by
  hebcal-api-go); `getLocationFromQuery()` from `location.js` is still used
  in-process by other routes.

### Adding a daily learning calendar

The schedule itself lives in `@hebcal/learning`; bump that dependency first
(see "Bumping `@hebcal/*` dependencies"). Everything here is config-driven —
the `/hebcal` form, download modal, `/learning` page, settings names and
download-token serialization all loop over
`dailyLearningConfig.json` — so a new calendar touches only these files.
[hebcal-api-go](https://github.com/hebcal/hebcal-api-go) embeds a verbatim
copy of this file (and of `staticCalendars.json`) and derives everything from
it too, so after changing either here run `make sync-webconfig` there (step 6).

1. **`src/dailyLearningConfig.json`** — add an entry (before `parashat`):
   - `eventCategory`: must equal `ev.getCategories()[0]` of the library's
     event, or the first two categories joined with `-` for Yerushalmi
     (`yerushalmi-vilna`). It keys `cat2cfg` in `dailyLearning.js` (a
     mismatch 500s `/learning/<date>`), and hebcal-api-go orders a day's
     learning rows by it, so the Go port of the schedule in
     github.com/hebcal/learning must report the same categories.
   - `queryParam`: a new, unused short URL flag. `git grep -n '"<flag>"'` and
     check `static/api-docs/openapi.json` first; e.g. `dty` is Tanakh Yomi, so
     Tanya Yomi took `dtn`.
   - `dailyLearningOptName`: the name registered with `DailyLearning` in
     `@hebcal/learning` (the `calendar({dailyLearning: {...}})` key).
   - `protocName`: the `download.proto` field name (step 2).
   - `downloadSlug`: file name for the static feed at
     download.hebcal.com/ical/`<slug>`.ics, or `null` for none.
   - `relcalid`: optional fresh `uuidgen | tr A-Z a-z`; never change it once
     published (it identifies the subscribed calendar).
   - `group`: must be one of the keys in the `groups` object in
     `views/dailyLearning.ejs`, or the entry silently vanishes from
     `/learning`. Add a new group (with emoji) there if needed.
   - `feedLength`, `years`, `color`, `settingsName`, `shortName`, `descLong`,
     `descMedium`: copy the shape of a similar entry.
   - `caldesc`: optional; the static feed's `X-WR-CALDESC` when it should
     say more than `descMedium` (only Chofetz Chaim, whose feed pairs it
     with Shemirat HaLashon, sets it).
2. **`src/download.proto`** — append `bool <protocName> = <next number>;`.
   Never renumber or reuse a field number: it would change the meaning of
   every `/v4/` subscription URL already in the wild.
3. **`src/download_pb.cjs`** — regenerate with `npm run protoc`. Use
   **protoc-gen-js 4.0.3** (it emits `var global = globalThis;`); an older
   plugin rewrites the whole file. If the local plugin is older, download
   `protobuf-javascript-4.0.3-<os>.zip` from the protobuf-javascript GitHub
   releases and run `protoc --plugin=protoc-gen-js=<path> --proto_path=src
   --js_out=import_style=commonjs,binary:src src/download.proto && mv
   src/download_pb.js src/download_pb.cjs`. The resulting diff should be ~30
   lines for one bool field.
4. **`static/api-docs/openapi.json`** — add the `queryParam` to the
   `/hebcal` parameter list.
5. **Tests** — add the flag to the `learning` query string in
   `test/hebcal.test.js`. `test/makeDownloadProps.test.js` round-trips every
   config entry through the protobuf automatically, so a missing proto field
   fails there.
6. **hebcal-api-go** — copy the new `download.proto` into `pkg/downloadpb`
   and regenerate, `make sync-webconfig`, `make test` (this is also where the
   static `/ical/` feed is built). A series with a Go
   schedule in github.com/hebcal/learning is generated in-process; any other is
   fetched from readings-svc by its `queryParam`, which readings-svc's
   `learning.js` must know first.

`staticCalendars.json` entries are passed to `calendar()` as options by
hebcal-api-go, which refuses an option it does not implement. A new
website-only key needs adding to its `staticWebsiteOnly` list in
`internal/webconfig`.

### Data files (`src/`)
JSON files used at runtime: `holidays.json`, `drash.json`, `dailyLearningConfig.json`, `staticCalendars.json`

### Templates
EJS server-side templates live in `views/` (main pages) and `views/partials/` (reusable components).
`src/render.js` compiles them and installs `ctx.render(view, locals)` (locals
merged over `ctx.state`; `writeResp: false` returns the HTML without setting
the body). See "Traps specific to www" under Performance Profiling for why it
replaced `@koa/ejs` and the rules it depends on.

**Logic-free templates (view models).** Templates are being moved, page by
page, to a subset of EJS that maps one-to-one onto Go's `html/template`: print
a field path, `if`/`else if`/`else` on a field (optionally negated), `for
(const x of <path>)`, and `include()` with data that is only field paths and
string literals. No method calls, operators, comparisons, ternaries, `||`
defaults or declarations. Raw `<%-` output is allowed only for fields named
`...Html` or `...Json` (already escaped at their source), which is why the
shared state field is `pmIgnoreHtml`. Each converted page gets a function that
builds its plain-JSON view model (holidayDetail: `makeHolidayDetailView()` in
`holidayDetail.js`; no dayjs/HDate/Event objects, no `undefined`, and it takes
`now` explicitly rather than reading the clock). The tooling is in
`tools/viewmodel/`:
- `lint-templates.js` is the linter. `test/templateLint.test.js` requires its
  `STRICT_TEMPLATES` and every template missing from
  `template-lint-baseline.json` (so every new one) to be clean, and no other
  file may exceed its baseline count. After cleaning a template, add it to
  `STRICT_TEMPLATES` and run `node tools/viewmodel/lint-templates.js
  --update-baseline`.
- `render-snapshot.js` renders a URL list in-process with a pinned clock and
  normalized nonces, so you can `diff -r` the before/after output of a
  conversion. Byte-identical is the bar. `holiday-urls.js` is the URL list
  for the holiday pages (1,927 URLs).
- `test/holidayDetailView.test.js` snapshots the view model as JSON
  (`test/__snapshots__/holidayDetailView/*.json`, regenerate with `-u`). It
  checks that the view round-trips through JSON unchanged and that it does not
  depend on the system clock.

Shared partials (`aliyot-loop.ejs`, `israel-diaspora-note.ejs`,
`header`/`navbar`/`footer`) are not converted yet. `holidayDetail` still hands
`aliyot-loop` the raw leyning aliyah objects.

### Critical CSS
`views/partials/critical-*.css` is above-the-fold CSS inlined by `header.ejs`
for pages that set `criticalCss` (converter, holiday year index, holiday
detail, `/hebcal` results), which then load the main CSS asynchronously. These
files are checked in and generated by `extract-critical.js`, a rare manual step
that is **not** part of `npm run build`. `critical` and `playwright` are
deliberately kept **out of `package.json`** (Chromium is hundreds of MB, and
only this step needs it), so do not add them back. Run
`./extract-critical.sh`: it does `npm install --no-save critical@9
playwright` and `npx playwright install chromium`, starts a dev server on
:8080 if none is running, and runs `extract-critical.js`. It uses critical v9's `engine: 'render'`
(v9 removed `generate()` and penthouse), and it strips the page's existing
critical `<style>` before extraction so the previous output doesn't feed back
in. Two postcss passes then fix v9's output, and both are load-bearing for size:
`dropInteractionRules()` removes `:hover`/`:focus`/`:active`/`:disabled`
selectors (v9 strips pseudo-classes before its above-the-fold test, so it
keeps them all; `::placeholder` is kept on purpose because the navbar's empty
search box shows it at first paint), and `dropDuplicateBlocks()` removes the
repeated `@font-face`/`@media` blocks v9 emits (keeping the last copy). Without
them the files were 12-51% larger than the old penthouse output.

### SVG sprites
Two icon sprites in `static/i/`: the monochrome `sprite1.svg` (referenced via
`pkg.config.sprite` → `locals.spriteHref`, e.g. `#bi-...` Bootstrap icons) and
the colour `color-icons1.svg` (via `pkg.config.csprite` → `locals.cspriteHref`).
**`sprite1.svg` and `color-icons1.svg` are the real files to edit;** the
versioned names (`sprite15.svg`, `color-icons4.svg`, …) are **symlinks** to
them. To cache-bust after editing, bump `config.sprite`/`config.csprite` to a
new versioned name and create that name as a **symlink** to the real file — do
not copy the file. (Add a colour icon's own per-path `fill=` colours; don't put
a colour icon inside `class="icon"`, whose CSS forces `fill: currentColor`.)

### WordPress theme (`wordpress/hebcal-bootstrap/`)
The theme for www.hebcal.com/home/ copies `navbar.ejs`/`footer.ejs` into PHP
and loads the same main CSS and sprite by hard-coded name. **When you bump
`config.mainCss` or `config.sprite`, also update `HEBCAL_MAIN_CSS` /
`HEBCAL_SPRITE` in its `functions.php`**, and mirror navbar/footer link changes
in it. It is uploaded by hand as a zip; see `wordpress/README.md`.

### Client-side JS
`rollup.config.cjs` bundles the `src/client-*.js` entry points (plus a few others) into `views/partials/*.min.js`, which templates inline as `<script nonce>` blocks, and into `static/i/` for the one large external bundle (FullCalendar). Hand-written inline scripts with no per-request values belong there too; pass any per-include config through a `<script type="application/json">` block, as `email-modal-signin.ejs` and `download-modal-script.ejs` do.

### Localization
This repo has no `.po` files of its own. Every UI string translation (Shabbat
page headings, zmanim `TITLE:`/`MEMO:` strings, Kiddush Levana, etc.) lives in
[hebcal-locales](https://github.com/hebcal/hebcal-locales)' `po/*.po` and
ships in `@hebcal/locales`, which `app-www.js` imports for
its side effect of registering them with `Locale`. To add or change a string,
edit hebcal-locales, publish a new `@hebcal/locales`, and bump the dependency
here. (`po/`, `po2json.js` and `src/locale.js` used to do this locally.)

In hebcal-locales, `en.po`, `he.po` and `ashkenazi.po` are *merged* into the
locales `@hebcal/hdate`/`@hebcal/core` already register, and `he-x-NoNikud` is
built in two layers: `Locale.copyLocaleNoNikud` derives it from `he` by
stripping nikud, then `he-x-NoNikud.po` is applied on top as an override, used
only when stripping nikud would leave a word ambiguous (a cholam or chirik that
must be written out as a vav or yud _mater lectionis_).

Some zmanim strings in hebcal-locales' `he.po` deliberately differ from
`@hebcal/core`'s (e.g. `Sunset` is `שְׁקִיעָה`, `Sunrise` is `הַנֵץ הַחַמָּה`). Ours
win only because `@hebcal/core` is evaluated before `@hebcal/locales` in the
module graph; keep `import '@hebcal/locales'` after the first `@hebcal/core`
import.

### Databases
- **MySQL**: user accounts, yahrzeit subscriptions, email lists — requires `hebcal-dot-com.ini` config
- **SQLite** (`geonames.sqlite3`, `zips.sqlite3`): geolocation lookup via `@hebcal/geo-sqlite`
- **MaxMind GeoIP**: IP-based city detection (`GeoLite2-City.mmdb`). The database
  is **not** loaded in-process; lookups go to the standalone
  [hebcal-geoip2](https://github.com/hebcal/hebcal-geoip2) Go microservice over a
  Unix domain socket (see `src/geoipClient.js` / `src/geoip.js`). If the service
  is unreachable, `getLocationFromGeoIp()` falls back to `{geo:'none'}`.

### Year ranges that return 410 Gone

Out-of-range years are answered `410 Gone` so crawlers drop them. The year
helpers live in `src/dateUtil.js`:

| Helper | Gone outside |
|---|---|
| `yearIsOutsideGregRange` | Gregorian 100-2999 |
| `yearIsOutsideHebRange` | Hebrew 3860-6759 |
| `yearIsOutsideNarrowGregRange` | Gregorian 1752-2499 |
| `yearIsOutsideNarrowHebRange` | Hebrew 5513-6260 |

hebcal-api-go's `model.YearIsSupported` is the same check as the two narrow
helpers.

| Route | Year read from | 410 outside | Where |
|---|---|---|---|
| `/hebcal?cfg=ics\|rss\|e\|e2` | `year` (Hebrew if `yt=H`) | narrow: Greg 1752-2499 / Heb 5513-6060 | `hebcal.js` `checkYearRange` |
| `/hebcal` (HTML, `cfg=json`, `cfg=csv`, `cfg=fc`) | -- | no 410. Gregorian `year` > 9999 or Hebrew > 13760 is 400 | `hebcal.js` |
| download.hebcal.com `/export`, `/v2`, `/v3`, `/v4` | `year` / `yt` | narrow: Greg 1752-2499 / Heb 5513-6060 | **hebcal-api-go** |
| `/holidays/<name>-<year>` and `-<YYYYMMDD>` | suffix (first 4 digits of an 8-digit date) | Greg 100-2999 | `holidayDetail.js` |
| `/holidays/<name>?gy=` | `gy` | Greg 100-2999 | `holidayDetail.js` |
| `/holidays/<year>`, `/holidays/<gy>-<gy+1>` | path; >= 3761 or a span is Hebrew (span = first + 3761) | Greg 100-2999 / Heb 3860-6759; 400 outside 1-9999 | `holidayYearIndex.js` |
| `/holidays/hebcal-<year>[-il].pdf` | same rules as the year index | Greg 100-2999 / Heb 3860-6759; 400 outside 1-32000 | **hebcal-api-go** `internal/service/holidaypdf` (www answers 501) |
| `/holidays/?year=` | `year` (Hebrew) | no 410. Redirects to `/holidays/?redir=year` outside 3860-6759 | `holidayIndex.js` |
| `/sedrot/<name>-<YYYYMMDD>` | date's year | narrow: Greg 1752-2499 | `sedrot.js` |
| `/sedrot/<name>?gy=` | `gy` | narrow: Greg 1752-2499 | `sedrot.js` |
| `/sedrot/<hyear>` | path | narrow: Heb 5513-6060 (0 or non-numeric means this year) | `parshaYear.js` |
| `/sedrot/grid?year=` | `year` | Heb 3860-6759; 400 outside 2-32000 (0 means this year) | `parshaMultiIndex.js` |
| `/omer/<hyear>`, `/omer/<hyear>/<day>` | path | no 410. Redirects to the current year outside narrow Heb 5513-6060 | `omerApp.js` |
| `/shabbat/fridge.cgi?year=` | `year` (Gregorian if `yt=G`) | outside this year -4..+20 | **hebcal-api-go** (www answers 501) |
| `/s/<hyear>[i]/<num>[d]` | path | Heb 3860-6759; 400 for year 0 | **hebcal-api-go** `internal/handler/shorturl.go` (`shortUrlRedir.js` is the same check) |
| `/h/...`, `/o/...` | -- | no 410. Redirect to the same `/holidays/` or `/omer/` path | hebcal-api-go `shorturl.go` |
| `/converter/csv?hy=` | -- | no 410. 400 outside Hebrew 1-32000 | hebcal-api-go `converter.go` |
| `redirectMap` entries set to `null` | -- | always 410 | `router.js` |

hebcal-devops `etc/varnish/default.vcl` duplicates most of these as up-front
`synth(410)` guards so the backend never sees the traffic. Its
`/converter/csv` guard (`hy` 5512-6760; only `views/converter.ejs` links
there, always with `hy`, never `gy`) and its `/omer` and `/o/` guards
(410 rather than a redirect) are stricter than the backend, and are Varnish-only
policy. **If you change a range here, update the VCL guard and this table.**

## Testing Notes

Before first test run, create test SQLite databases:
```bash
node_modules/@hebcal/geo-sqlite/bin/make-test-dbs
```

You must also run the **full** build before the tests will pass. Many tests
boot the Koa app and render EJS templates, which require the SASS/CSS output
and the rollup client bundles (`views/partials/*.min.js`, `static/i/*`). Without these, route
tests fail with HTTP 500s that look unrelated to your change:
```bash
npm run build   # css-compile + css-rename + rollup
```

Tests use Vitest + Supertest. Mock helpers: `test/mock-mysql.js`, `test/zipsMock.js`. All tests must pass before committing or pushing.

### Test harness isolation

- **Route tests share one listening server per file.** `test/testServer.js`
  `makeServer(app)` does one `http.createServer(app.callback())` +
  `server.listen(0)` in `beforeAll` and `server.close()` in `afterAll`; every
  route test uses `request(server)`, never `request(app.callback())`. This was
  the fix (2026-07-15) for a ~15–20% flake rate where a route returned the
  wrong HTTP status (e.g. `PUT / → 400` instead of 405, stray `404`/`503`). Bare
  `app.callback()` makes supertest `listen(0)`+`close()` a fresh ephemeral
  server per request, and under ~20 parallel worker processes an occasional
  connection lands on a wrong/closing server. `vitest.config.js` carries
  `retry: 2` for the rare residual. It was **not** a Node version regression.
  Keep new route tests on `makeServer`.
- **Don't run the full suite concurrently with another run.**
  `test/imageFormats.test.js` writes fixture images to a fixed shared path
  (`DOCUMENT_ROOT/i/is/{16x9-768,800,640,400}/112151899.{webp,avif}`, with
  `DOCUMENT_ROOT` = `./static` outside production) in `beforeAll` and `rmSync`s
  them in `afterAll`. Two simultaneous `npx vitest run` invocations race —
  typically `expect(srcset).toContain('800w')` fails. A single run is reliable.
  If it ever needs a real fix, make the fixture name unique per run (e.g.
  `process.pid` in the stem). The rest of the harness is isolation-safe (HTTP
  servers `listen(0)`, the geoip test uses `mkdtemp`).

- **The suite reads a pinned INI, not yours.** `vitest.config.js` sets
  `HEBCAL_INI_PATH=./test/fixtures/empty.ini`, and `createBaseApp()` honours it.
  Without that pin every test inherits whatever `./hebcal-dot-com.ini` the
  developer happens to have, so any assertion about a config-gated feature
  passes or fails per machine. This is not hypothetical: adding Apple login made
  the navbar's account element depend on `loginEnabled` (Google **or** Apple),
  and `navbar.test.js` -- which disables only Google -- then failed on a dev box
  with Apple credentials in its INI while staying green in CI. `npm run pretest`
  merely `touch`es the file, which does **not** truncate an existing one, so a
  fresh checkout (CI) sees it empty and a dev box keeps real secrets: precisely
  the split that hides this class of failure from CI. A test that needs a
  feature configured sets those keys on `app.context.iniConfig` itself.
  `.gitignore` has a `!test/fixtures/*.ini` negation under its blanket `*.ini` --
  drop it and the fixture never reaches CI, where the missing file takes down
  every test in `createBaseApp()`'s `readFileSync`.
- **Location tests must pass against `make-test-dbs`, not the full
  databases.** CI builds `geonames.sqlite3`/`zips.sqlite3` with
  `@hebcal/geo-sqlite`'s `make-test-dbs`: ~65 classic Hebcal cities
  (`node_modules/@hebcal/geo-sqlite/test/fixtures/cities5000.txt`) and a dummy
  zips db with no usable zip codes. A dev box that ran
  `download-and-make-dbs` has the full production data, so a test using an
  arbitrary zip (e.g. Atlanta 30308) passes locally and fails in CI. For zips,
  use **90210 (Beverly Hills)** via `injectZipsMock(app.context.db)` from
  `test/zipsMock.js` (teardown in `afterAll`), as `hebcal.test.js` does. For
  cities, use one from that fixture list, and don't assert the display name
  exactly: the two databases can differ (`city=PA-Panama+City` is
  "Panama City" in the test db and "Panamá" in the full one), so assert on the
  time zone instead. To check, move the real `*.sqlite3` aside, run
  `make-test-dbs`, run the suite, then restore them.
- **A test asserting a feature is OFF must silence every provider**, not just
  the one it names. `disableAllProviders()` in `navbar.test.js` is that pattern.

### Testing Before Commit/Push

Always run unit tests to confirm everything works without breakage before committing or pushing code.

## Performance Profiling

The harness lives in `tools/perf/` — see `tools/perf/README.md` for the
commands. It drives `app-www.js` (`node tools/perf/server.js`).
What follows is why it works the way it does.

### Method

Production Pino logs (one JSON object per request, with `duration`, `status`,
`url`) replay directly, which is the only realistic way to profile this app —
synthetic URLs badly misrepresent the work mix. The approach that worked:

1. Aggregate a production logfile by route family × extension × status,
   weighting by **total** `duration` rather than request count. Request counts
   are dominated by 304s and `/ping`.
2. Sample URLs per family into flat lists (`.ics` and `.csv` behave nothing
   alike, so profile them separately as well as mixed).
3. Boot the app via a wrapper that imports `{app}` from `src/app-www.js`
   (it only self-starts when run directly) and drives
   `inspector` `Profiler.start`/`stop` from a second admin port, so the profile
   covers just the replay window and not module loading. **Run the wrapper with
   cwd = repo root** — `createBaseApp()` reads `hebcal-dot-com.ini` relative to
   cwd and the process exits if it is missing.
4. Replay sequentially (concurrency 1) so per-request wall time is meaningful,
   after a warm-up pass — JIT warm-up is worth ~2x on the first few hundred.
5. Analyze the `.cpuprofile` two ways: **self** time by package/file/function to
   find hot leaves, and **inclusive** time for named frames to attribute cost to
   a phase. Inclusive attribution needs care — match the outermost frame per
   sample or nested patterns double-count.

Varnish sits in front, so the log's distinct-URL ratio is ~1.0. There is no
app-level response-caching win available; only per-render cost matters.

### Response compression (Aug 2026)

`useCompression()` in `app-common.js` offers gzip, brotli and zstd. (The
download.hebcal.com findings below were measured when that app still lived
here; they now apply to hebcal-api-go.) koa-compress negotiates in the fixed order
`['zstd', 'br', 'gzip', 'deflate', 'identity']`, so **zstd wins whenever the
client offers it** and disabling it falls through to brotli. Measure with
`tools/perf/encstats.js` and `tools/perf/compress-bench.js`.

- **Who uses what is split by client type, not by route.** On download, zstd is
  23% of 200s but comes almost entirely from browsers (72% of browser
  responses, mostly `.csv`). The automated subscribers use brotli and never
  zstd at all: Google Calendar 99.6% br, Apple iOS/macOS 99.5% br, Exchange and
  script clients 99% gzip.
- **Dropping an encoding to reduce Varnish variants does not pay off on
  download, because the URLs that repeat and the URLs that use zstd are
  disjoint sets.** Of ~7,000 URLs fetched more than once, 6,076 are served as
  brotli only, and just **81 would lose a variant if zstd were removed** — the
  repeated URLs are subscription feeds polled by calendar clients, while zstd
  is browsers doing one-off downloads that never repeat. Against that, those
  responses grow ~19% (`.ics`) to ~24% (`.csv`). Weigh any future "drop an
  encoding" proposal against `encsets`-style analysis, not against the raw
  share of responses.
- **Count only status 200 when analyzing this.** A 304 has no body and no
  `Content-Encoding`, so counting 304s makes uncompressed responses look like a
  majority and invents a `br+none` variant pair that does not exist. Exclude
  `/ping` and `/metrics` too.
- **The zstd levels are the real mistuning, and both are far past the knee.**
  zstd is very fast at levels 1–3 and falls off a cliff above ~6:

  | corpus | `zstd:3` | `zstd:10` | `zstd:12` |
  |---|---|---|---|
  | `.ics` | 0.04 ms / 7.06% | 0.24 ms / 6.14% | 0.65 ms / 6.10% |
  | `.csv` | 0.15 ms / 14.08% | 1.44 ms / 11.06% | 3.62 ms / 10.60% |
  | www HTML | 0.09 ms / 26.50% | 0.62 ms / 24.30% | 1.23 ms / 24.23% |

  www now runs `zstdLevel: 6`, down from 12 (download went from 10 to 6 before it moved to hebcal-api-go).
  Level 12 cost 2x the CPU of level 10 for 0.07 percentage points of size.
  Charging every logged 200 at the level actually used, compression was 26.9%
  of total request time on www and 12.3% on download; the retune cuts 14.4% of
  total www request time for +1.1% bytes on the wire, and 2.3% of download for
  +0.8%. Do not raise these again without re-running the sweep. Brotli, by
  contrast, is tuned about right: `br:6` on www is within 0.6pp of `br:9`, and
  `br:3` on download is a reasonable speed pick.
- **On `.ics`, zstd at level 3 strictly dominates brotli at quality 3** — 0.04 ms
  vs 0.14 ms *and* 7.06% vs 7.28%. `.ics` is repetitive enough that zstd's
  cheap levels give brotli-quality ratios, which is not true of HTML.

### Where the time goes on www.hebcal.com (Aug 2026 baseline)

By share of total request time: `/hebcal` ~38%, `/converter` ~20%,
`/shabbat` ~17%, `/holidays` ~14%.

The profile is **not** template-bound, despite first appearances. A CPU
profile shows a large `(vm)` bucket that is tempting to read as compiled EJS;
it is mostly `(idle)`, GC and V8 internals. Instrumenting `ejs.compile`
directly puts template execution at ~8% of wall time. The real weight is in
`@hebcal/hdate` primitives (~16%: `abs2greg`, `hebrew2abs`, `getPseudoISO`,
`fixMonth`), `@hebcal/core` `calendar()` (~7%), and dayjs (~6%, mostly
`isValid` from constructing many dayjs objects). Those are the places worth
looking next; the template layer has already been picked over.

**The `/hebcal?v=0` form page is a special case** (Sep 2026): a scraper drives
~46% of all `/hebcal` hits as `v=0` (renders the HTML form, not a calendar).
Profiling that exact path (`bench-ejs.js` + a sampled replay through
`tools/perf/server.js www`) settled two things. (1) There is **nothing worth
trimming in `hebcalApp()` before `renderForm()`**: `makeHebcalOptions` +
`cleanQuery` + `processCookieAndQuery` + `getDefaultYear` sum to ~2% of CPU,
and the `geonameid` lookup (`getLocationFromQuery` → `@hebcal/geo-sqlite`) is
~0% — better-sqlite3 is native with cached statements. Server-side work is
~0.3 ms/req; the 1–8 ms seen in production is network + gzip + Pino around it.
The one real lever was the template render (~47% of server time), since cut
roughly in half by `src/render.js` (see below). (2) The page sent **no `Cache-Control`**,
so Varnish cached it only at its 120s built-in default; `renderForm` now sets
`public, max-age=6h` for anonymous requests and `private` whenever a `C` cookie
is present. That cookie guard is load-bearing: the www VCL does **not** unset
the request cookie for `/hebcal?v=0` and `vcl_hash` omits the cookie, so a
cookie-tailored form would otherwise be shared-cached and leak one visitor's
saved prefs to another.

Template execution is ~23% of server time on the HTML routes, measured by
wrapping the compiled function (`tools/perf/bench-ejs.js`) rather than by
reading the profile, because compiled templates are `new Function` bodies
whose samples land in that same `(vm)` bucket.

Traps specific to www:

- **Templates say `locals.foo`, not `foo`, and must keep saying it.**
  `compileTemplate()` in `src/render.js` passes `_with: false`, so ejs does not
  wrap the compiled body in `with (locals || {})`. Inside a `with`, every
  identifier resolves dynamically — V8 probes the locals object first even for
  ejs's own `__append` — which cost ~23% of template execution, ~7% of server
  time. A bare identifier now throws ReferenceError at render time instead of
  silently resolving, so the tests catch a regression immediately.
  `tools/codemod/ejs-locals.mjs` converts a batch of new templates;
  `tools/codemod/template-locals-audit.mjs` catches the case it cannot see,
  where a name is both a passed-in local and a loop variable in the same file.
- **`strict: true` buys nothing on top of that** — measured identical. It is
  still worth compiling with it once by hand as a lint: it is what found
  `logoHtml` in `navbar.ejs` being assigned without a declaration, i.e.
  leaking onto `globalThis` on every request.
- **Pages render through `src/render.js`, not `@koa/ejs` (removed Nov 2026).**
  It compiles every template once (all `.ejs` at startup, so a syntax error
  fails the boot; included `.min.js`/`.css` on first use) and makes
  `include()` a cached path lookup plus a direct call that passes the locals
  object through unchanged (`{...locals, ...data}` only when the include
  passes data). That is safe only because **no template assigns to
  `locals.*`** — keep it that way. It builds the function from
  `ejs.Template#source`, which is not documented API; `test/render.test.js`
  compares against stock `ejs.renderFile` so an ejs upgrade that changes it
  fails there. There is one ejs (7.x); koa-error → consolidate `require('ejs')`s
  the same copy for `error.ejs`. Templates are compiled once per process, so
  editing a template means restarting the server (as it did under `@koa/ejs`).
  **Why**: ejs 7's own `include()` shallow-copies the locals into a fresh
  null-prototype object *twice* per include as prototype-pollution hardening,
  and every `locals.foo` read on those dictionary-mode copies is slow too.
  Replaying 1,500 traffic-weighted w53 URLs (Nov 2026): template render 0.37 →
  0.18 ms/req (−51%), server CPU −13%, byte-identical on all 1,469 unique
  URLs. A 2×2 ablation pinned the cost: re-adding just the two copies to the
  direct renderer gives back all of it (0.39 ms), while ejs's per-include
  `fs.existsSync`, options copy and cache lookup are noise, and so is `async`
  (sync templates measured 0.004 ms faster, so `await include(...)` stays and
  no codemod was needed). The Sep 2026 attempt below targeted `existsSync`,
  which is why it found ~1%; the copies, and a wrapper that skips them, are
  what matter. **Eta 4.6 was also tried and rejected**: a mechanical
  conversion of all of `views/` (`<%-`→`<%~`, `<%#`→`<%/* */%>`, drop
  `await`, `varName: 'locals'`, `autoTrim: false`, `escapeFunction:
  ejs.escapeXML`) was byte-identical on 808 converter URLs but rendered in
  0.119 ms vs 0.110 for `src/render.js` (its `include()` spreads the locals and
  options and `JSON.stringify`s a path-cache key every call). After this change,
  template execution is ~0.18 ms of ~1.7 ms per request, so no engine swap can
  win much.
- **Superseded: the Sep 2026 `existsSync` render helper.** Built on branch
  `ejs-render-helper-proto` (absolute include paths forwarded via `root`), it
  measured ~0.012 ms/render, ~1% of HTML server time, and was abandoned. It was
  measured on ejs 3.1.10, before the October `overrides` put every page on ejs
  7, and it still went through ejs's copying `include()`.

### A slow request blocks every other request on that process

Node is single-threaded, so a synchronous handler stalls the whole event
loop. This is not theoretical here: one scanner sending
`/hebcal?year=5787&yt=G` with every daily-learning option enabled blocked
w46 for 10.2 seconds, and the matching 10206ms entry is in the access log.

Three consequences worth remembering:

- `useTimeout()` **cannot** fire during that window — it is a `setTimeout`
  macrotask. See its JSDoc in `app-common.js`; it bounds slow I/O only.
- Varnish `first_byte_timeout` (10s for www and api, 15s for dl) is what
  actually served the 503s. The node.js logs show none.
- The fix is to bound the input, not to add a timeout. Daily-learning
  calendars walk forward from a cycle epoch, so their cost grew linearly
  with distance from it; `dropDailyLearningOutsideRange()` in `calendar.js`
  drops them outside the supported year range. `@hebcal/learning` later made
  the walk O(1), which removes the cliff at the root — the bound is now
  belt-and-braces rather than load-bearing.

`prom-client`'s `nodejs_eventloop_lag_max_seconds` is the metric that
surfaces this; `hebcal-devops` has `NodeEventLoopStalled` (>2s) and
`NodeEventLoopLagHigh` (p99 >250ms for 10m) alerting on it.

### Verifying an optimization did not change output

These routes are cached by ETag, so byte-identical output is the bar. Compare
normalized response bodies before/after (strip `DTSTAMP`/`LAST-MODIFIED`, which
vary per request).
