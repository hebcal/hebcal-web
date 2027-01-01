import {empty} from './empty.js';
import {makeGregDate, makeHebDate} from './dateUtil.js';
import {pad4, pad2} from '@hebcal/hdate';
import {isDigit} from './isDigit.js';
import dayjs from 'dayjs';

const MIN_YEARS = 2;
const MAX_YEARS = 50;
export const DEFAULT_YEARS = 20;

/**
 * @param {string|number} str
 * @return {number}
 */
export function getNumYears(str) {
  const y = Number.parseInt(str, 10);
  if (Number.isNaN(y)) {
    return DEFAULT_YEARS;
  } else if (y < MIN_YEARS) {
    return MIN_YEARS;
  } else if (y > MAX_YEARS) {
    return MAX_YEARS;
  } else {
    return y;
  }
}

const noSaveFields = ['ulid', 'v', 'ref_url', 'ref_text', 'lastModified', 'anf'];

/**
 * Whether event titles and memos should include the anniversary number
 * (e.g. "Person1’s 3rd Yahrzeit").
 *
 * On unless explicitly turned off. A missing `an` must mean "on": every
 * calendar saved before this option existed has no `an` key in its DB
 * JSON, and legacy /v2/y/ download URLs (which have no DB row at all)
 * never carry one either, nor do POST /yahrzeit API clients. Only the
 * yahrzeit HTML form produces `an=off`, via its hidden `anf` marker
 * (see `makeQuery()` in yahrzeit.js).
 * @param {Object<string,any>} query
 * @return {boolean}
 */
export function includeAnniversaryNumber(query) {
  const an = query.an;
  return an !== 'off' && an !== '0' && an !== 0;
}

function compactJsonItem(obj, num) {
  const yk = 'y' + num;
  const mk = 'm' + num;
  const dk = 'd' + num;
  const yy = obj[yk];
  const mm = obj[mk];
  const dd = obj[dk];
  if (!empty(dd) && !empty(mm) && !empty(yy)) {
    const yy4 = yy.length === 4 ? yy : pad4(+yy);
    const mm2 = mm.length === 2 ? mm : pad2(+mm);
    const dd2 = dd.length === 2 ? dd : pad2(+dd);
    obj['x' + num] = yy4 + '-' + mm2 + '-' + dd2;
    delete obj[yk];
    delete obj[mk];
    delete obj[dk];
  }
  const typeKey = 't' + num;
  const anniversaryType = obj[typeKey];
  if (anniversaryType) {
    obj[typeKey] = anniversaryType[0].toLowerCase();
  }
  const sunsetKey = 's' + num;
  const sunset = obj[sunsetKey];
  if (sunset !== undefined) {
    obj[sunsetKey] = (sunset === 'on' || sunset == 1) ? 1 : 0;
  }
}

export function compactJsonToSave(obj) {
  const maxId = getMaxYahrzeitId(obj);
  for (let i = 1; i <= maxId; i++) {
    compactJsonItem(obj, i);
  }
  if (typeof obj.years === 'string') {
    obj.years = getNumYears(obj.years);
  }
  noSaveFields.forEach((key) => delete obj[key]);
  if (empty(obj.em)) {
    delete obj.em;
  }
  // Store only the non-default value, so a re-saved legacy calendar
  // (which has no `an` key) compares equal to its stored row.
  if (includeAnniversaryNumber(obj)) {
    delete obj.an;
  } else {
    obj.an = 'off';
  }
}

const TIMEOUT = 7000;
const shortTimeout = 3000;

/**
 * @param {import('koa').Context} ctx
 * @param {string} id
 * @return {Promise<Object<string,any>>}
 */
export async function getYahrzeitDetailsFromDb(ctx, id) {
  const db = ctx.mysql;
  const sql = 'SELECT contents, updated, downloaded FROM yahrzeit WHERE id = ?';
  const results = await db.query2(ctx, {sql, values: [id], timeout: TIMEOUT});
  const row = results?.[0];
  if (!row) {
    ctx.remove('Cache-Control');
    ctx.throw(404, `Yahrzeit/Anniversary id not found: ${id}`);
  }
  const obj = row.contents;
  if (!row.downloaded) {
    const sqlUpdate = 'UPDATE yahrzeit SET downloaded = 1, updated = NOW() WHERE id = ?';
    db.execute({sql: sqlUpdate, values: [id], timeout: shortTimeout})
        .catch((err) => {
          ctx.logger.warn(err);
        });
  }
  // Stamp the last access at most once every 20 hours: clients poll many times
  // a day, and an update that leaves ts as it was writes nothing to disk.
  const sql2 = 'INSERT INTO yahrzeit_atime (id, ts) VALUES (?, NOW())' +
    ' ON DUPLICATE KEY UPDATE ts = IF(ts < NOW() - INTERVAL 20 HOUR, NOW(), ts)';
  db.execute({sql: sql2, values: [id], timeout: shortTimeout})
      .catch((err) => {
        ctx.logger.warn(err);
      });
  expandDbContents(obj);
  obj.lastModified = row.updated;
  obj.v = 'yahrzeit';
  ctx.state.ulid = id;
  return obj;
}

/**
 * Converts compact DB JSON (as written by {@link compactJsonToSave}) back
 * into the form fields the yahrzeit form uses: `x1` -> `y1`/`m1`/`d1`,
 * `t1` 'y' -> 'Yahrzeit', `s1` 1 -> 'on'. Modifies `obj` in place.
 * @param {Object<string,any>} obj
 * @return {Object<string,any>}
 */
export function expandDbContents(obj) {
  const maxId = getMaxYahrzeitId(obj);
  for (let i = 1; i <= maxId; i++) {
    const date = obj['x' + i];
    if (typeof date === 'string' && date.length === 10) {
      const {yy, mm, dd} = getDateForId(obj, i);
      obj['y' + i] = yy;
      obj['m' + i] = mm;
      obj['d' + i] = dd;
      delete obj['x' + i];
    }
    obj['t' + i] = getAnniversaryType(obj['t' + i]);
    const sunset = obj['s' + i];
    if (typeof sunset === 'number') {
      obj['s' + i] = sunset ? 'on' : 'off';
    }
  }
  return obj;
}

/**
 * Groups the numbered fields (`n3`, `x3`, `t3`, `s3`, ...) of a compact
 * calendar by entry number, in ascending order.
 * @private
 * @param {Object<string,any>} obj
 * @return {Object<string,any>[]}
 */
function getEntries(obj) {
  const byNum = new Map();
  for (const [k, val] of Object.entries(obj)) {
    if (isNumKey(k)) {
      const num = Number.parseInt(k.substring(1), 10);
      let entry = byNum.get(num);
      if (!entry) {
        entry = {};
        byNum.set(num, entry);
      }
      entry[k[0]] = val;
    }
  }
  return [...byNum.keys()].sort((a, b) => a - b).map((num) => byNum.get(num));
}

/**
 * @private
 * @param {Object<string,any>} entry
 * @return {string}
 */
function entryKey(entry) {
  const name = typeof entry.n === 'string' ? entry.n.trim() : '';
  const type = typeof entry.t === 'string' && entry.t.length ? entry.t[0].toLowerCase() : 'y';
  const sunset = (entry.s === 'on' || entry.s == 1) ? 1 : 0;
  return [entry.x, type, sunset, name].join('\0');
}

/**
 * Counts the entries of compact calendar `current` that are missing from
 * compact calendar `submitted`: what saving `submitted` over `current`
 * would lose. Entries match on date, type, after-sunset flag and trimmed name.
 * @param {Object<string,any>} current
 * @param {Object<string,any>} submitted
 * @return {number}
 */
export function countLostEntries(current, submitted) {
  const keys = new Set(getEntries(submitted).map(entryKey));
  return getEntries(current).filter((entry) => !keys.has(entryKey(entry))).length;
}

/**
 * Union-merges two compact calendars (both already passed through
 * {@link compactJsonToSave}) after a mid-air collision: every entry in
 * `current` (what is in the DB now), followed by each entry of `submitted`
 * that isn't already in `current`. Nothing is ever dropped; the price is that
 * an edit or a deletion made on a stale copy shows up as a duplicate or a
 * resurrected entry, for the user to review before saving.
 *
 * Calendar settings (hebdate, yizkor, years, ...) come from `submitted`,
 * except `em`, which is kept from `current` when it has one.
 * @param {Object<string,any>} current
 * @param {Object<string,any>} submitted
 * @return {Object<string,any>} a new compact calendar
 */
export function mergeYahrzeitContents(current, submitted) {
  const merged = {};
  for (const [k, val] of Object.entries(submitted)) {
    if (!isNumKey(k)) {
      merged[k] = val;
    }
  }
  if (!empty(current.em)) {
    merged.em = current.em;
  }
  const entries = getEntries(current);
  const seen = new Set(entries.map(entryKey));
  for (const entry of getEntries(submitted)) {
    if (!seen.has(entryKey(entry))) {
      entries.push(entry);
    }
  }
  entries.forEach((entry, idx) => {
    for (const [prefix, val] of Object.entries(entry)) {
      merged[prefix + (idx + 1)] = val;
    }
  });
  return merged;
}

/**
 * @param {string} k
 * @return {boolean}
 */
export function isNumKey(k) {
  return isDigit(k, 1);
}

/**
 * @param {Object<string,any>} query
 * @param {boolean} [long]
 * @return {string}
 */
export function summarizeAnniversaryTypes(query, long=false) {
  const typesSet = getAnniversaryTypes(query);
  const types = Array.from(typesSet);
  const anniversaryType = types.length === 0 ? YAHRZEIT :
    types.length === 1 ? types[0] : ANNIVERSARY;
  if (long) {
    switch (anniversaryType) {
      case ANNIVERSARY:
        return types.length === 1 ? 'Hebrew Anniversary' : 'Hebrew Anniversaries';
      case BIRTHDAY:
        return types.length === 1 ? 'Hebrew Birthday' : 'Hebrew Birthdays';
      default: break;
    }
  }
  return anniversaryType;
}

/**
 * @param {Object<string,any>} query
 * @return {Set<string>}
 */
export function getAnniversaryTypes(query) {
  const types0 = Object.entries(query)
      .filter(([k, val]) => k[0] === 't' && isNumKey(k))
      .map((x) => getAnniversaryType(x[1]))
      .map((x) => x === OTHER ? ANNIVERSARY : x);
  return new Set(types0);
}

/**
 * @param {Object<string,any>} q
 * @return {number[]}
 */
export function getYahrzeitIds(q) {
  const set = new Set();
  const numKeys = Object.keys(q).filter((s) => /\d+$/.test(s));
  for (const key of numKeys) {
    const id = +(key.substring(1));
    if ((key.startsWith('x') && !empty(q[key])) ||
        (!empty(q['y' + id]) && !empty(q['m' + id]) && !empty(q['d' + id])) ||
        (!empty(q['hy' + id]) && !empty(q['hm' + id]) && !empty(q['hd' + id]))) {
      set.add(id);
    }
  }
  return Array.from(set.values());
}

/**
 * @param {Object<string,any>} query
 * @return {number}
 */
export function getMaxYahrzeitId(query) {
  const ids = getYahrzeitIds(query);
  if (ids.length === 0) {
    return 0;
  }
  return Math.max(...ids);
}

export const YAHRZEIT = 'Yahrzeit';
export const BIRTHDAY = 'Birthday';
export const ANNIVERSARY = 'Anniversary';
export const OTHER = 'Other';

/**
 * One of {@link YAHRZEIT}, {@link BIRTHDAY}, {@link ANNIVERSARY} or {@link OTHER}
 * @typedef {'Yahrzeit'|'Birthday'|'Anniversary'|'Other'} AnniversaryType
 */

/**
 * A single yahrzeit/anniversary entry parsed from a calendar's query params
 * @typedef {Object} YahrzeitDetail
 * @property {boolean} afterSunset `true` if the original event occurred after sunset
 * @property {AnniversaryType} type
 * @property {string} name name of the person or event (never empty)
 * @property {dayjs.Dayjs} day Gregorian date of the original event,
 *   already advanced by one day if `afterSunset`
 */

/**
 * @private
 * @param {string} str
 * @return {AnniversaryType}
 */
function getAnniversaryType(str) {
  if (typeof str === 'string') {
    const s = str.toLowerCase();
    switch (s[0]) {
      case 'y': return YAHRZEIT;
      case 'b': return BIRTHDAY;
      case 'a': return ANNIVERSARY;
      case 'o': return OTHER;
    }
  }
  return YAHRZEIT;
}

/**
 * Returns undefined if any of the 3 params are missing.
 * Throws if all 3 params are defined but invalid Hebrew date.
 * @private
 * @param {Object<string,string>} query
 * @param {number} id
 * @return {import('@hebcal/hdate').HDate|undefined}
 */
function getHebDateForId(query, id) {
  const hy = query['hy' + id];
  const hm = query['hm' + id];
  const hd = query['hd' + id];
  if (!empty(hd) && !empty(hm) && !empty(hy)) {
    return makeHebDate(hy, hm, hd);
  }
  return undefined;
}

/**
 * @param {Object<string,any>} query
 * @param {number} id
 * @return {YahrzeitDetail|null} `null` if entry `id` has no date
 */
export function getYahrzeitDetailForId(query, id) {
  const type = getAnniversaryType(query['t' + id]);
  const name = getAnniversaryName(query, id, type);

  // API only: try Hebrew date first
  const hdate = getHebDateForId(query, id);
  if (hdate) {
    const day = dayjs(hdate.greg());
    return {afterSunset: false, type, name, day};
  }

  const {yy, mm, dd} = getDateForId(query, id);
  if (empty(dd) || empty(mm) || empty(yy)) {
    return null;
  }
  // TODO: try/catch for invalid dates like December 32
  const dt = makeGregDate(yy, mm, dd);
  let day = dayjs(dt);
  const sunset = query[`s${id}`];
  const afterSunset = sunset === 'on' || sunset == 1;
  if (afterSunset) {
    day = day.add(1, 'day');
  }
  return {afterSunset, type, name, day};
}

/**
 * @param {Object<string,any>} query
 * @param {number} id
 * @param {AnniversaryType} type
 * @return {string}
 */
function getAnniversaryName(query, id, type) {
  const name0 = query[`n${id}`] && query[`n${id}`].trim();
  if (name0) {
    return name0;
  }
  const prefix = type === OTHER ? 'Untitled' : 'Person';
  return prefix + id;
}

/**
 * @private
 * @param {Object<string,string>} query
 * @param {number} id
 * @return {{yy: string, mm: string, dd: string}}
 */
function getDateForId(query, id) {
  const date = query['x' + id];
  if (typeof date === 'string' && date.length === 10) {
    const yy = date.substring(0, 4);
    const gm = date.substring(5, 7);
    const mm = gm[0] === '0' ? gm[1] : gm;
    const gd = date.substring(8, 10);
    const dd = gd[0] === '0' ? gd[1] : gd;
    return {yy, mm, dd};
  }
  const yy = query['y' + id];
  const mm = query['m' + id];
  const dd = query['d' + id];
  return {yy, mm, dd};
}

/**
 * @param {Object.<string,string>} query
 * @return {string[]}
 */
export function getCalendarNames(query) {
  return Object.entries(query)
      .filter(([k, val]) => k[0] === 'n' && isNumKey(k))
      .map((x) => x[1])
      .filter((str) => str.length > 0);
}

/**
 * @param {Object.<string,string>} query
 * @param {number} maxlen
 * @return {string}
 */
export function makeCalendarTitle(query, maxlen) {
  const names = getCalendarNames(query);
  const calendarType = summarizeAnniversaryTypes(query, true);
  let title = calendarType;
  if (names.length > 0) {
    title += ': ' + names.join(', ');
  }
  if (title.length > maxlen) {
    title = title.substring(0, maxlen - 3) + '...';
  }
  return title;
}
