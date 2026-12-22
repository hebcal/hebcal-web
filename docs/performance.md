# Performance

The harness is in `tools/perf/` (commands in `tools/perf/README.md`). It drives
`app-www.js` via `node tools/perf/server.js`. This file records why it works the
way it does and what past measurements found, so nobody re-litigates them.

## Method

Production Pino logs (one JSON object per request with `duration`, `status`,
`url`) replay directly; synthetic URLs badly misrepresent the work mix.

1. Aggregate a logfile by route family × extension × status, weighting by
   **total** `duration`, not request count (counts are dominated by 304s and
   `/ping`).
2. Sample URLs per family into flat lists.
3. Boot the app via a wrapper that imports `{app}` and drives `inspector`
   `Profiler.start`/`stop` from a second admin port, so the profile covers only
   the replay window. **Run with cwd = repo root**: `createBaseApp()` reads
   `hebcal-dot-com.ini` relative to cwd and exits if it's missing (a server that
   died silently makes a before/after comparison "pass").
4. Replay at concurrency 1 after a warm-up pass (JIT warm-up is worth ~2x).
5. Analyze **self** time by package/file/function for hot leaves, and
   **inclusive** time for named frames to attribute a phase (match the
   outermost frame per sample or nested patterns double-count).

Varnish sits in front, so the log's distinct-URL ratio is ~1.0: there's no
app-level response-caching win, only per-render cost.

**Verifying an optimization**: routes are ETag-cached, so byte-identical output
is the bar. Compare normalized bodies before/after (`tools/perf/capture-www.mjs`
strips nonces and timestamps). Capture twice against unchanged code first; that
must be 100% identical or the normalization is incomplete.

## Where the time goes (Aug 2026 baseline)

By share of total request time: `/hebcal` ~38%, `/converter` ~20%, `/shabbat`
~17%, `/holidays` ~14%. This predates moving `cfg=` outputs and RSS to
hebcal-api-go, so these routes are now mostly HTML
(`/converter` has since moved there entirely).

The profile is **not** template-bound despite appearances: the large `(vm)`
bucket is mostly idle, GC and V8 internals. The real weight was in
`@hebcal/hdate` primitives (~16%: `abs2greg`, `hebrew2abs`, `getPseudoISO`,
`fixMonth`), `@hebcal/core` `calendar()` (~7%), and dayjs (~6%, mostly `isValid`
from constructing many dayjs objects). Template execution must be measured by
wrapping the compiled function (`tools/perf/bench-ejs.js`), since compiled
templates are `new Function` bodies whose samples land in `(vm)`; it was ~23%
of server time on HTML routes before `render.js`.

**`/hebcal?v=0`** (Sep 2026, ~46% of `/hebcal` hits, from a scraper): nothing
worth trimming before `renderForm()` -- `makeHebcalOptions` + `cleanQuery` +
`processCookieAndQuery` + `getDefaultYear` ≈ 2% of CPU, geonameid lookup ≈ 0
(native SQLite, cached statements). Server work ~0.3 ms/req; the 1-8 ms seen in
production is network + compression + Pino. The template render (~47%) was the
lever, since halved by `render.js`. The page also lacked `Cache-Control`; see
[features.md](features.md) for the cookie-guarded caching now in place.

## Template rendering history

- **`render.js` replaced `@koa/ejs` (Nov 2026).** ejs 7's `include()` shallow-
  copies locals into a fresh null-prototype object twice per include
  (prototype-pollution hardening), and `locals.foo` reads on those
  dictionary-mode copies are slow. Replaying 1,500 traffic-weighted URLs:
  render 0.37 -> 0.18 ms/req (−51%), server CPU −13%, byte-identical on all
  1,469 unique URLs. A 2×2 ablation showed the two copies are the entire cost;
  ejs's per-include `fs.existsSync`, options copy and cache lookup are noise, as
  is `async` (so `await include(...)` stays).
- **`_with: false`**: removing ejs's `with (locals)` saved ~23% of template
  execution (~7% of server time). `strict: true` on top measured identical.
- **Eta 4.6 was tried and rejected**: a mechanical conversion of all of
  `views/` was byte-identical but rendered 0.119 ms vs 0.110 for `render.js`.
  Template execution is now ~0.18 ms of ~1.7 ms per request, so no engine swap
  can win much.
- **Superseded**: the Sep 2026 `existsSync` render helper (branch
  `ejs-render-helper-proto`) found ~1% because it targeted the wrong cost and
  still used ejs's copying `include()`.

## Response compression (Aug 2026)

`useCompression()` in `app-common.js` offers gzip, brotli and zstd.
koa-compress negotiates in fixed order `['zstd', 'br', 'gzip', 'deflate',
'identity']`, so **zstd wins whenever offered**; disabling it falls through to
brotli. Tools: `tools/perf/encstats.js`, `tools/perf/compress-bench.js`.
(The download.hebcal.com findings were measured when that app lived here; they
now apply to hebcal-api-go.)

- Encoding choice splits by client type, not route: browsers use zstd; calendar
  subscribers (Google ~99.6% br, Apple ~99.5% br, Exchange/scripts gzip) never
  do.
- Dropping an encoding to reduce Varnish variants didn't pay off on download:
  repeated URLs (subscription polls) and zstd URLs (one-off browser downloads)
  are disjoint; only 81 of ~7,000 repeated URLs would lose a variant, while
  responses would grow 19-24%. Weigh future proposals against that kind of
  per-URL encoding-set analysis, not raw share.
- Count only status 200 (304s have no body or `Content-Encoding`) and exclude
  `/ping`, `/metrics`.
- **zstd levels**: fast at 1-3, falls off a cliff above ~6:

  | corpus | `zstd:3` | `zstd:10` | `zstd:12` |
  |---|---|---|---|
  | `.ics` | 0.04 ms / 7.06% | 0.24 ms / 6.14% | 0.65 ms / 6.10% |
  | `.csv` | 0.15 ms / 14.08% | 1.44 ms / 11.06% | 3.62 ms / 10.60% |
  | www HTML | 0.09 ms / 26.50% | 0.62 ms / 24.30% | 1.23 ms / 24.23% |

  www runs `zstdLevel: 6` (was 12): compression had been 26.9% of total www
  request time; the retune cut 14.4% of it for +1.1% bytes. Don't raise it
  without re-running the sweep. Brotli `br:6` on www is within 0.6pp of `br:9`.
- On `.ics`, zstd:3 strictly dominates br:3 (faster and smaller).

## A slow request blocks every other request on that process

Node is single-threaded; a synchronous handler stalls the event loop. Real
case: a scanner sending `/hebcal?year=5787&yt=G` with every daily-learning
option blocked w46 for 10.2 s.

- `useTimeout()` **cannot** fire during that window -- it's a `setTimeout`
  macrotask and bounds slow I/O only (see its JSDoc in `app-common.js`).
- Varnish `first_byte_timeout` (10 s www/api, 15 s dl) served the 503s; the Node
  logs show none.
- The fix is to bound the input: `dropDailyLearningOutsideRange()` in
  `calendar.js` drops daily-learning calendars outside the supported range.
  `@hebcal/learning` later made the walk O(1), so the bound is now
  belt-and-braces.

`nodejs_eventloop_lag_max_seconds` (prom-client) surfaces this; hebcal-devops
alerts on `NodeEventLoopStalled` (>2 s) and `NodeEventLoopLagHigh` (p99 >250 ms
for 10 m).
