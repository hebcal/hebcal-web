import {HDate, months} from '@hebcal/hdate';
import {eventsToClassicApi} from '@hebcal/rest-api';
import dayjs from 'dayjs';
import {basename} from 'node:path';
import {empty} from './empty.js';
import {checkFreshETag} from './etag.js';
import {pkg} from './pkg.js';
import {cleanQuery} from './cleanQuery.js';
import {
  hebcalFormDefaults,
  processCookieAndQuery,
} from './urlArgs.js';
import {doesCookieNeedRefresh, setHebcalCookie} from './cookie.js';
import {getIpAddress} from './getIpAddress.js';
import {ulid} from 'ulid';
import {getMaxYahrzeitId, isNumKey, summarizeAnniversaryTypes,
  getAnniversaryTypes,
  DEFAULT_YEARS,
  getNumYears,
  compactJsonToSave,
  expandDbContents,
  mergeYahrzeitContents,
  countLostEntries,
  getCalendarNames, makeCalendarTitle,
  getYahrzeitDetailsFromDb, getYahrzeitDetailForId} from './yahrzeitCommon.js';
import {getYahrzeitSubscriptions} from './accountSubscriptions.js';
import {makeYahrzeitEvents} from './yahrzeitEvents.js';
import {makeLogInfo} from './logger.js';
import {isDeepStrictEqual} from 'node:util';
import {downloadPrefix} from './makeDownloadProps.js';

const TIMEOUT = 7000;

/**
 * @param {*} ctx
 * @return {*}
 */
async function makeQuery(ctx) {
  ctx.state.ulid = '';
  ctx.state.isEditPage = false;
  const reqBody = ctx.request.body;
  const isPost = ctx.method === 'POST' && reqBody?.v === 'yahrzeit';
  const defaults = isPost ? {} : {hebdate: 'on', yizkor: 'off', years: DEFAULT_YEARS};
  const query = {...defaults, ...reqBody, ...ctx.request.query};
  cleanQuery(query);
  if (isPost) {
    // An unchecked checkbox submits nothing, so the HTML form also sends
    // the hidden field anf=1 to say "the an checkbox was on this form".
    // Only then does a missing `an` mean the user turned anniversary
    // numbers off. Everywhere else (legacy DB rows, /v2/y/ URLs, and
    // POST /yahrzeit API clients) a missing `an` means on.
    if (query.anf === '1' && query.an !== 'on') {
      query.an = 'off';
    }
    delete query.anf;
    const id = query.ulid;
    if (isValidUlid(id)) {
      ctx.state.ulid = id;
      ctx.state.isEditPage = true;
    }
    return query;
  }
  const rpath = ctx.request.path;
  const qid = query.id;
  if (rpath.startsWith('/yahrzeit/edit/') || isValidUlid(qid)) {
    const id = qid || basename(rpath);
    const contents = await getYahrzeitDetailsFromDb(ctx, id);
    ctx.state.isEditPage = true;
    ctx.state.showDownload = true;
    return contents;
  } else {
    return query;
  }
}

/**
 * @param {import('koa').Context} ctx
 */
export async function yahrzeitApp(ctx) {
  ctx.set('Cache-Control', 'private');
  const rpath = ctx.request.path;
  if (ctx.method === 'GET' && !ctx.request.querystring &&
    !rpath.startsWith('/yahrzeit/edit/') && !rpath.startsWith('/yahrzeit/new')) {
    const yahrzeitCookie = ctx.cookies.get('Y') || '';
    const ids = yahrzeitCookie.split('|').filter(Boolean);
    // Signed-in users also see every calendar they're subscribed to (the same
    // ones listed on /account), unioned with the calendars in the Y cookie.
    const email = ctx.state.user?.email;
    if (email) {
      const subs = await getYahrzeitSubscriptions(ctx, email);
      for (const sub of subs) {
        if (!ids.includes(sub.calendarId)) {
          ids.push(sub.calendarId);
        }
      }
    }
    const calendars = ids.length ? await getCalPickerIds(ctx, ids) : [];
    return ctx.render('yahrzeit-calpicker', {calendars});
  }
  ctx.state.showDownload = false;
  let q = ctx.state.q = await makeQuery(ctx);
  const maxId = ctx.state.maxId = getMaxYahrzeitId(q);
  if (q.cfg === 'json') {
    ctx.body = renderJson(maxId, q);
    return;
  } else if (q.cfg === 'fc') {
    ctx.status = 400;
    ctx.body = {error: 'This API does not support cfg=fc'};
    return;
  } else if (q.cfg === 'xml') {
    ctx.status = 400;
    ctx.type = 'text/xml';
    ctx.body = `<?xml version="1.0" ?>\n<error message="This API does not support cfg=xml" />\n`;
    return;
  }
  if (ctx.method === 'GET') {
    if (checkFreshETag(ctx, q, {})) {
      return;
    }
  }
  const seq = +(q.seq) || 0;
  ctx.state.seq = seq + 1;
  await makeResults(ctx, seq);
  if (ctx.state.conflict) {
    // saveDataToDb() didn't save; it replaced ctx.state.q with a merge of
    // the DB copy and this submission. Rebuild the page from that.
    await makeResults(ctx, seq);
  }
  // On a conflict, ctx.state.q is now a different object (the merge).
  q = ctx.state.q;
  const count = Math.max(+q.count || 1, ctx.state.maxId);
  q.years = getNumYears(q.years);
  ctx.state.typesSet = getAnniversaryTypes(q);
  // Set after a signed-in "Save" redirects back here (see yahrzeit-email.js).
  ctx.state.savedToAccount = ctx.request.query.saved === '1';
  ctx.status = ctx.state.conflict ? 409 : 200;
  if (doesCookieNeedRefresh(ctx)) {
    const ck = processCookieAndQuery(ctx.cookies.get('C'), hebcalFormDefaults, q);
    setHebcalCookie(ctx, ck);
  }
  await ctx.render('yahrzeit', {
    count,
  });
}

/**
 * Builds the results table and download links from `ctx.state.q`, saving it
 * to the DB on POST.
 * @param {import('koa').Context} ctx
 * @param {number} seq the submitted sequence number, 0 if none
 */
async function makeResults(ctx, seq) {
  const q = ctx.state.q;
  const maxId = ctx.state.maxId = getMaxYahrzeitId(q);
  ctx.state.adarInfo = false;
  ctx.state.futureDate = false;
  ctx.state.distantPastDate = false;
  ctx.state.url = {};
  if (maxId > 0) {
    const id = getOrMakeUlid(ctx);
    q.ulid = ctx.state.ulid = id;
    const tables = ctx.state.tables = makeFormResults(ctx);
    if (tables !== null) {
      const today = dayjs();
      for (let num = 1; num <= maxId; num++) {
        const info = getYahrzeitDetailForId(q, num);
        if (!info) {
          continue;
        }
        if (info.day.isAfter(today)) {
          ctx.state.futureDate = info;
        } else if ((today.year() - info.day.year()) > 200) {
          ctx.state.distantPastDate = info;
        }
      }
      if (ctx.method === 'POST' || ctx.state.showDownload) {
        setYahrzeitCookie(ctx);
      }
      await makeDownloadProps(ctx);
    }
  } else {
    ctx.state.tables = null;
    if (seq > 0 && ctx.method === 'POST' && isValidUlid(q.ulid)) {
      ctx.state.ulid = q.ulid;
      await saveDataToDb(ctx);
    }
  }
}

/**
 * @private
 * @param {string} str
 * @return {boolean}
 */
function isValidUlid(str) {
  return typeof str === 'string' && str.length === 26 && /^\w+$/.test(str);
}

function getOrMakeUlid(ctx) {
  const q = ctx.state.q;
  const existing = q.ulid || ctx.state.ulid;
  if (existing) {
    if (!isValidUlid(existing)) {
      ctx.remove('Cache-Control');
      ctx.throw(400, 'Invalid calendar id: ' + existing);
    }
    return existing;
  }
  const id = ulid().toLowerCase();
  const logInfo = makeLogInfo(ctx);
  delete logInfo.duration;
  delete logInfo.status;
  logInfo.calendarId = id;
  logInfo.msg = `yahrzeit: created calendarId=${id}`;
  ctx.logger.info(logInfo);
  return id;
}

async function getCalPickerIds(ctx, ids) {
  const db = ctx.mysql;
  const sql = 'SELECT id, contents FROM yahrzeit WHERE id IN (' +
    new Array(ids.length).fill('?') + ') ORDER BY updated DESC';
  const results = await db.query2(ctx, {sql, values: ids, timeout: TIMEOUT});
  const nonEmpty = results.filter((row) => getMaxYahrzeitId(row.contents) !== 0);
  const calendars = nonEmpty.map((row) => {
    const names = getCalendarNames(row.contents);
    const title = makeCalendarTitle(row.contents, 100);
    return {id: row.id, title, names};
  });
  return calendars;
}

function setYahrzeitCookie(ctx) {
  if (ctx.state.yahrzeitCookieSet) {
    return false;
  }
  const cCookie = ctx.cookies.get('C');
  if (cCookie === 'opt_out') {
    return false;
  }
  const yahrzeitCookie = ctx.cookies.get('Y');
  const prevIds = yahrzeitCookie ? yahrzeitCookie.split('|') : [];
  const ids = new Set(prevIds);
  ids.add(ctx.state.ulid);
  const newCookie = Array.from(ids).join('|');
  const expires = dayjs().add(399, 'd').toDate();
  ctx.cookies.set('Y', newCookie, {
    path: '/yahrzeit',
    expires: expires,
    overwrite: true,
    httpOnly: true,
  });
  ctx.state.yahrzeitCookieSet = true;
  return true;
}

function renderJson(maxId, q) {
  delete q.ulid;
  const events = makeYahrzeitEvents(maxId, q);
  const options = {includeEvent: true};
  if (q.hdp === '1') {
    options.heDateParts = true;
  }
  const results = eventsToClassicApi(events, options, false);
  if (typeof results.version === 'string') {
    results.version += '-' + pkg.version;
  }
  for (const item of results.items) {
    delete item.hebrew;
    delete item.category;
    const ev = item.ev;
    delete item.ev;
    if (ev.name) item.name = ev.name;
    if (ev.type) {
      item.category = ev.type.toLowerCase();
    } else if (item.title.startsWith('Yizkor (')) {
      item.category = 'yizkor';
    }
    if (ev.anniversary) item.anniversary = ev.anniversary;
  }
  results.title = makeCalendarTitle(q, 255);
  delete results.location;
  return results;
}

function makeFormResults(ctx) {
  const q = ctx.state.q;
  const events = makeYahrzeitEvents(ctx.state.maxId, q);
  if (events.length === 0) {
    return null;
  }
  const items = events.map((ev) => {
    const hd = ev.getDate();
    if (hd.getMonth() >= months.ADAR_I) {
      ctx.state.adarInfo = true;
    }
    const desc = ev.render('en');
    return {
      d: dayjs(hd.greg()),
      desc,
      isHebrewName: /[\u0590-\u05FF]/.test(desc),
      year: hd.getFullYear(),
    };
  });
  if (items.length < 50 && (q.yizkor !== 'on' && q.yizkor !== '1')) {
    return new Map([['', items]]);
  }
  return items.reduce((m, val) => {
    const arr = m.get(val.year);
    if (arr) {
      arr.push(val);
    } else {
      m.set(val.year, [val]);
    }
    return m;
  }, new Map());
}

async function makeDownloadProps(ctx) {
  const q = ctx.state.q;
  removeEmptyArgs(q);
  const type = summarizeAnniversaryTypes(q);
  ctx.state.anniversaryType = type;
  ctx.state.numYears = getNumYears(q.years);
  ctx.state.currentYear = Number.parseInt(q.start, 10) || new HDate().getFullYear();
  const filename = 'personal';
  ctx.state.downloadAltTitle = `${filename}.ics`;
  q.v = 'yahrzeit';
  if (ctx.method === 'POST') {
    await saveDataToDb(ctx);
    ctx.state.showDownload = !ctx.state.conflict;
  }
  const id = ctx.state.ulid;
  const dlhref = `${downloadPrefix}/v3/${id}/${filename}`;
  const subical = dlhref + '.ics';
  const usaCSV = '_usa.csv';
  const eurCSV = '_eur.csv';
  ctx.state.filename = {
    ics: filename + '.ics',
    csv_usa: filename + usaCSV,
    csv_eur: filename + eurCSV,
  };
  ctx.state.url = {
    ics: dlhref + '.ics?dl=1',
    ics1year: dlhref + '.ics?dl=1',
    subical: subical,
    webcal: subical.replace(/^https/, 'webcal').replace(/^http/, 'webcal'),
    gcal: subical.replace(/^https/, 'http'),
    csv_usa: dlhref + usaCSV + '?dl=1',
    csv_eur: dlhref + eurCSV + '?euro=1&dl=1',
    title: makeCalendarTitle(q, 64),
    analyticsTitle: type,
  };
}

/**
 * Saves `ctx.state.q` to the DB, unless that would overwrite a change made
 * since the form was loaded (a "mid-air collision").
 *
 * The form carries `seq`, one more than the sequence number of the DB row
 * it was built from. A submitted `seq` that is not greater than the DB's
 * means someone else saved in the meantime. If saving would then drop an
 * entry that is in the DB, nothing is written: `ctx.state.conflict` is set
 * and `ctx.state.q` becomes a union of the DB entries and the submitted ones
 * (see `mergeYahrzeitContents()`) for the user to review and save.
 * A POST with no `seq` (API clients) skips the check.
 *
 * The UPDATE is a compare-and-swap on the sequence number read, so two
 * saves racing between the SELECT and the UPDATE can't both win.
 *
 * Afterwards `ctx.state.seq` is always one more than the DB's sequence number.
 * @param {import('koa').Context} ctx
 * @param {number} [attempt]
 */
async function saveDataToDb(ctx, attempt = 0) {
  if (ctx.state.conflict) {
    return; // second makeResults() pass after a conflict: never save
  }
  const toSave = {...ctx.state.q};
  const submittedSeq = +(toSave.seq) || 0;
  compactJsonToSave(toSave);
  delete toSave.seq;
  const id = ctx.state.ulid;
  const logInfo = makeLogInfo(ctx);
  delete logInfo.duration;
  delete logInfo.status;
  logInfo.calendarId = id;
  const db = ctx.mysql;
  const sqlExists = 'SELECT contents FROM yahrzeit WHERE id = ?';
  const results = await db.query2(ctx, {sql: sqlExists, values: [id], timeout: TIMEOUT});
  const ip = getIpAddress(ctx);
  const row = results?.[0];
  if (!row) {
    const savedSeq = Math.max(submittedSeq, 1);
    const contents = JSON.stringify({...toSave, seq: savedSeq});
    const sql = 'REPLACE INTO yahrzeit (id, created, updated, ip, contents) VALUES (?, NOW(), NOW(), ?, ?)';
    await db.execute2(ctx, {sql, values: [id, ip, contents], timeout: TIMEOUT});
    ctx.state.seq = savedSeq + 1;
    logInfo.msg = `yahrzeit-db: created calendarId=${id}`;
    ctx.logger.info(logInfo);
    return;
  }
  const prev = row.contents;
  const prevSeqRaw = prev.seq;
  const prevSeq = +prevSeqRaw || 0;
  compactJsonToSave(prev);
  delete prev.seq;
  if (submittedSeq > 0 && prevSeq >= submittedSeq) {
    // Stale form. If it still has every entry the DB has, saving it loses
    // nothing but settings, so go ahead (keeping em, which the form may
    // predate). Otherwise stop and let the user review a merge.
    if (countLostEntries(prev, toSave) !== 0) {
      setConflict(ctx, toSave, prev, prevSeq, submittedSeq, logInfo);
      return;
    }
    if (empty(toSave.em) && !empty(prev.em)) {
      toSave.em = prev.em;
    }
  }
  if (isDeepStrictEqual(toSave, prev)) {
    // A double-click, or a resubmit of an unchanged form.
    ctx.state.seq = prevSeq + 1;
    logInfo.msg = `yahrzeit-db: no change to calendarId=${id}`;
    ctx.logger.info(logInfo);
    return;
  }
  const savedSeq = Math.max(submittedSeq, prevSeq + 1);
  const contents = JSON.stringify({...toSave, seq: savedSeq});
  // Compare-and-swap on the sequence number we just read, in case another
  // save lands between the SELECT above and this UPDATE.
  const sql = 'UPDATE yahrzeit SET updated = NOW(), contents = ?, ip = ? WHERE id = ?' +
    ` AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(contents, '$.seq')), '0') = ?`;
  const expectedSeq = prevSeqRaw === undefined ? '0' : String(prevSeqRaw);
  const result = await db.execute2(ctx, {sql, values: [contents, ip, id, expectedSeq], timeout: TIMEOUT});
  if (result?.affectedRows === 0) {
    // Lost the race: start over against the row that won.
    if (attempt >= 2) {
      ctx.throw(503, `Calendar ${id} is being changed by someone else; please try again`);
    }
    return saveDataToDb(ctx, attempt + 1);
  }
  ctx.state.seq = savedSeq + 1;
  logInfo.msg = `yahrzeit-db: updated calendarId=${id}`;
  ctx.logger.info(logInfo);
}

/**
 * @param {import('koa').Context} ctx
 * @param {Object<string,any>} toSave compact submitted calendar
 * @param {Object<string,any>} current compact calendar now in the DB
 * @param {number} currentSeq
 * @param {number} submittedSeq
 * @param {Object<string,any>} logInfo
 */
function setConflict(ctx, toSave, current, currentSeq, submittedSeq, logInfo) {
  const merged = expandDbContents(mergeYahrzeitContents(current, toSave));
  merged.v = 'yahrzeit';
  merged.ulid = ctx.state.ulid;
  ctx.state.q = merged;
  ctx.state.seq = currentSeq + 1;
  ctx.state.conflict = true;
  ctx.state.showDownload = false;
  logInfo.msg = `yahrzeit-db: conflict calendarId=${logInfo.calendarId} ` +
    `seq=${submittedSeq} db=${currentSeq}`;
  ctx.logger.warn(logInfo);
}

function removeEmptyArgs(q) {
  const maxId = getMaxYahrzeitId(q);
  const keyPrefixes = 'mdytns'.split('');
  for (let i = 1; i <= maxId; i++) {
    // ensure that month, day and year are not empty
    if (empty(q['d' + i]) || empty(q['m' + i]) || empty(q['y' + i])) {
      for (const prefix of keyPrefixes) {
        delete q[prefix + i];
      }
    } else {
      // valid date; trim whitespace from names
      const nameKey = 'n' + i;
      const name = q[nameKey] || '';
      q[nameKey] = name.trim();
    }
  }
  // remove anything larger than maxId
  for (const k of Object.keys(q)) {
    if (isNumKey(k)) {
      const id = Number.parseInt(k.substring(1), 10);
      if (id > maxId) {
        delete q[k];
      }
    }
  }
}
