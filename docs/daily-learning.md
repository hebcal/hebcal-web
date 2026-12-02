# Adding a daily learning calendar

The schedule itself lives in `@hebcal/learning`; bump that dependency first
(`npm install --prefer-online` if npm can't see a just-published version).
Everything here is config-driven -- the `/hebcal` form, download modal,
`/learning` page, settings names and download-token serialization all loop over
`src/dailyLearningConfig.json` -- so a new calendar touches only these files.
[hebcal-api-go](https://github.com/hebcal/hebcal-api-go) embeds a verbatim copy
of this file (and of `staticCalendars.json`) and derives everything from it
too, hence step 6.

1. **`src/dailyLearningConfig.json`** -- add an entry (before `parashat`):
   - `eventCategory`: must equal `ev.getCategories()[0]` of the library's event,
     or the first two categories joined with `-` for Yerushalmi
     (`yerushalmi-vilna`). It keys `cat2cfg` in `dailyLearning.js` (a mismatch
     500s `/learning/<date>`), and hebcal-api-go orders a day's learning rows by
     it, so the Go port in github.com/hebcal/learning must report the same
     categories.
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
   - `group`: must be a key of the `groups` object in
     `views/dailyLearning.ejs`, or the entry silently vanishes from
     `/learning`. Add a new group (with emoji) there if needed.
   - `feedLength`, `years`, `color`, `settingsName`, `shortName`, `descLong`,
     `descMedium`: copy the shape of a similar entry.
   - `caldesc`: optional; the static feed's `X-WR-CALDESC` when it should say
     more than `descMedium` (only Chofetz Chaim sets it).
2. **`src/download.proto`** -- append `bool <protocName> = <next number>;`.
   Never renumber or reuse a field number.
3. **`src/download_pb.cjs`** -- regenerate with `npm run protoc`, using
   **protoc-gen-js 4.0.3** (it emits `var global = globalThis;`); an older
   plugin rewrites the whole file. If the local plugin is older, download
   `protobuf-javascript-4.0.3-<os>.zip` from the protobuf-javascript GitHub
   releases and run `protoc --plugin=protoc-gen-js=<path> --proto_path=src
   --js_out=import_style=commonjs,binary:src src/download.proto && mv
   src/download_pb.js src/download_pb.cjs`. The diff should be ~30 lines for
   one bool field.
4. **`static/api-docs/openapi.json`** -- add the `queryParam` to the `/hebcal`
   parameter list.
5. **Tests** -- add the flag to the `learning` query string in
   `test/hebcal.test.js`. `test/makeDownloadProps.test.js` round-trips every
   config entry through the protobuf, so a missing proto field fails there.
6. **hebcal-api-go** -- copy the new `download.proto` into `pkg/downloadpb` and
   regenerate, `make sync-webconfig`, `make test` (this also builds the static
   `/ical/` feed). A series with a Go schedule in github.com/hebcal/learning is
   generated in-process; any other is fetched from readings-svc by its
   `queryParam`, which readings-svc's `learning.js` must know first.

## `staticCalendars.json`

Entries are passed to `calendar()` as options by hebcal-api-go, which refuses
an option it doesn't implement. A new website-only key needs adding to its
`staticWebsiteOnly` list in `internal/webconfig`.
