import {checkFreshETag} from './etag.js';
import {CACHE_CONTROL_7DAYS} from './cacheControl.js';
import {send} from '@koa/send';

const hdateMinDir = process.env.NODE_ENV === 'production' ?
  '/var/www/views/partials' : './views/partials';

function getLocale(rpath) {
  if (rpath.startsWith('/etc/hdate-he.js')) return 'he';
  if (rpath.startsWith('/etc/hdate-en.js')) return 'en';
  if (rpath.startsWith('/etc/hdate-he-v2.js')) return 'he-x-NoNikud';
  return 'en';
}

/**
 * Serves the embeddable "today's Hebrew date" widgets documented at
 * https://www.hebcal.com/home/40/displaying-todays-hebrew-date-on-your-website
 *
 * Third-party sites include one of these with a plain `<script>` tag:
 *
 *   /etc/hdate-he.js    -> Hebrew with nikkud, e.g. "כ״ט בְּכִסְלֵו תשפ״ז"
 *   /etc/hdate-he-v2.js -> Hebrew without nikkud, e.g. "כ״ט כסלו תשפ״ז"
 *   /etc/hdate-en.js    -> English transliteration, e.g. "29th of Kislev, 5787"
 *
 * The response is a static, self-contained IIFE (no dependencies, no network
 * requests) built by rollup from src/hdate-en.js, src/hdate-he.js and
 * src/hdate-he-NoNikud.js into views/partials/hdate-*.min.js. Because the
 * date is computed in the visitor's browser, one cached copy works for every
 * day and timezone: it uses the browser's local clock, and any time from
 * 20:00 onward counts as "after sunset" and shows the next Hebrew day.
 *
 * The script does not use document.write(), so it may be loaded with `async`
 * or `defer`. It inserts the date as text immediately before its own
 * `<script>` tag, or, if the tag has `data-target="some-id"`, replaces the
 * text of the element with that id (see src/hdateEmbed.js):
 *
 *   <span id="hebdate"></span>
 *   <script src="https://www.hebcal.com/etc/hdate-en.js" data-target="hebdate"
 *     async crossorigin="anonymous"></script>
 * @param {any} ctx Koa context
 */
export function hdateJavascript(ctx) {
  const locale = getLocale(ctx.request.path);
  const fileName = `hdate-${locale}.min.js`;
  ctx.set('Cache-Control', CACHE_CONTROL_7DAYS);
  if (checkFreshETag(ctx, {}, {})) {
    return;
  }
  ctx.type = 'text/javascript';
  return send(ctx, fileName, {root: hdateMinDir});
}
