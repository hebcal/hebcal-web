# Download links and the download modal

`makeDownloadProps.js` builds the download.hebcal.com URLs (`/v4/<protobuf
token>/…`, `/v3/…` for Yahrzeit) that every page's download modal shows;
hebcal-api-go serves them. One host, `downloadPrefix`, covers all of them:
`https://download.hebcal.com` in production, `http://127.0.0.1:8082` (a local
hebcal-api-go) in dev.

The `/v4/` token is a serialized `download.proto` message
(`download_pb.cjs`). **Never renumber or reuse a proto field number** -- it
would change the meaning of every subscription URL in the wild.
`test/makeDownloadProps.test.js` decodes tokens with a test-only copy of the old
server-side decoder (`test/deserializeDownload.js`) and round-trips every
`dailyLearningConfig.json` entry.

## No hrefs in the HTML

To keep non-JS crawlers off download.hebcal.com, the modal's links and the
results page's Print/PDF links are rendered with only
`data-hebcal-src` / `data-hebcal-attr`. `download-modal-script.ejs` fills in the
hrefs on load from the `#dlURLs` JSON, which `makeDlUrlsForScript()` builds as
host-less `/v4/…` / `/v3/…` paths plus `host`.

Do not reintroduce `href="<%= locals.url.pdf %>"` and friends; add
`data-hebcal-src="<key>"` and add the key to `makeDlUrlsForScript()`.
`myPrint()` reads `#print-pdf`'s href, which that script sets.

## Alternate `.ics` downloads

Next to the subscribe button, the Apple / Outlook PC / Google tabs offer a
one-time "Download <year> only" (`ics1year`) and, when numYears > 1, a
"Download <year>-<year+n-1>" (`icsMultiYear`, e.g. `hebcal_2019_2025.ics` or
`hebcal_5787h_5793h.ics`). Both come from `views/partials/download-modal-alt.ejs`.

`makeDownloadProps(ctx, q, options, numYears)` sets everything the modal reads
-- `url`, `filename`, `numYears`/`currentYear` for the subscription blurb,
`downloadAltTitle` -- and skips the multi-year link for numYears 1, a single
month, or a start/end range. Callers set only `url.title`, call
`useStaticIcalFeed()` to point the subscribe links at a `/ical/` feed, and (only
`/hebcal`) add `filename.pdf` to show the PDF tab.
