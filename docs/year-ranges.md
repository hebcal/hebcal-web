# Year ranges that return 410 Gone

Out-of-range years answer `410 Gone` so crawlers drop them. The helpers live in
`src/dateUtil.js`:

| Helper | Gone outside |
|---|---|
| `yearIsOutsideGregRange` | Gregorian 100-2999 |
| `yearIsOutsideHebRange` | Hebrew 3860-6759 |
| `yearIsOutsideNarrowGregRange` | Gregorian 1752-2499 |
| `yearIsOutsideNarrowHebRange` | Hebrew 5513-6260 |

hebcal-api-go's `model.YearIsSupported` is the same check as the two narrow
helpers.

## Routes served here

| Route | Year read from | Behavior outside range | Where |
|---|---|---|---|
| `/hebcal` (HTML form and results) | `year` | no 410; Gregorian > 9999 or Hebrew > 13760 is 400 | `hebcal.js` |
| `/holidays/<name>-<year>` and `-<YYYYMMDD>` | suffix (first 4 digits of an 8-digit date) | 410 outside Greg 100-2999 | `holidayDetail.js` |
| `/holidays/<name>?gy=` | `gy` | 410 outside Greg 100-2999 | `holidayDetail.js` |
| `/holidays/<year>`, `/holidays/<gy>-<gy+1>` | path; >= 3761 or a span is Hebrew (span = first + 3761) | 410 outside Greg 100-2999 / Heb 3860-6759; 400 outside 1-9999 | `holidayYearIndex.js` |
| `/holidays/?year=` | `year` (Hebrew) | no 410; redirects to `/holidays/?redir=year` outside 3860-6759 | `holidayIndex.js` |
| `/sedrot/<name>-<YYYYMMDD>`, `/sedrot/<name>?gy=` | date's year / `gy` | 410 outside narrow Greg 1752-2499 | `sedrot.js` |
| `/sedrot/<hyear>` | path (0 or non-numeric = this year) | 410 outside narrow Heb 5513-6260 | `parshaYear.js` |
| `/sedrot/grid?year=` | `year` (0 or missing = this year) | 410 outside narrow Heb 5513-6260 | `parshaMultiIndex.js` |
| `/omer/<hyear>`, `/omer/<hyear>/<day>` | path | no 410; redirects to the current year outside narrow Heb 5513-6260 | `omerApp.js` |

`calendar.js` also drops daily-learning options outside the narrow range
(`dropDailyLearningOutsideRange()`) -- a performance bound, not a 410.

Note: the 410 messages in `parshaYear.js` and `parshaMultiIndex.js` still say
"5513-6060" although the check is 5513-6260.

## Routes served by hebcal-api-go (www answers 501)

| Route | Behavior |
|---|---|
| `/hebcal?cfg=…` | 410 outside the narrow range for `year` (Hebrew if `yt=H`) |
| download.hebcal.com `/export`, `/v2`, `/v3`, `/v4` | 410 outside the narrow range |
| `/holidays/hebcal-<year>[-il].pdf` | same rules as the year index; 400 outside 1-32000 (`internal/service/holidaypdf`) |
| `/shabbat/fridge.cgi?year=` | 410 outside this year -4..+20 |
| `/s/<hyear>[i]/<num>[d]` | 410 outside Heb 3860-6759; 400 for year 0 (`internal/handler/shorturl.go`) |
| `/h/…`, `/o/…` | redirect to the same `/holidays/` or `/omer/` path |
| `/converter/csv?hy=` | 400 outside Hebrew 1-32000 |

## Varnish

hebcal-devops `etc/varnish/default.vcl` duplicates most of these as up-front
`synth(410)` guards so the backend never sees the traffic. Its
`/converter/csv` guard (`hy` 5512-6760; only `views/converter.ejs` links there,
always with `hy`), and its `/omer` and `/o/` guards (410 rather than a
redirect) are stricter than the backend and are Varnish-only policy.
**If you change a range here, update the VCL guard and this table.**
