import {HDate, greg2abs} from '@hebcal/hdate';
import {getDownloadFilename, makeAnchor} from '@hebcal/rest-api';
import {basename} from 'node:path';
import createError from 'http-errors';
import {empty, off} from './empty.js';
import {
  urlArgsObj,
  dailyLearningConfig,
  protocNameToMethodSuffix,
  getFastTimeOpts,
} from './urlArgs.js';
import {isoDateStringToDate} from './dateUtil.js';
import DownloadProtoBuf from './download_pb.cjs';

// Protocol Buffer int32 fields (year, geonameid, month, etc.) assert their
// argument fits in a signed 32-bit integer; anything larger throws deep inside
// the serializer. Reject out-of-range values up front as a 400 instead.
const INT32_MAX = 2147483647;
const INT32_MIN = -2147483648;

// Every download.hebcal.com URL (.ics, .csv, .pdf, /v3/ and /v4/) is served by
// hebcal-api-go. In dev, point them at a local hebcal-api-go on port 8082.
export const downloadPrefix = process.env.NODE_ENV === 'production' ?
  'https://download.hebcal.com' : 'http://127.0.0.1:8082';

/**
 * @param {string} str
 * @return {number}
 */
function getInt(str) {
  const n = Number.parseInt(str, 10);
  if (Number.isNaN(n)) {
    return null;
  }
  if (n < INT32_MIN || n > INT32_MAX) {
    throw createError(400, `Numeric value out of range: ${str}`);
  }
  return n;
}

/**
 * @private
 * @param {string} str
 * @return {boolean}
 */
function on(str) {
  return str === 'on' || str === '1';
}

/**
 * Converts a YYYY-MM-DD string to an R.D. day number for a uint32 field.
 * @param {string} str
 * @return {number}
 */
function isoDateToRD(str) {
  const abs = greg2abs(isoDateStringToDate(str));
  if (abs < 1 || abs > INT32_MAX) {
    throw createError(400, `Date out of range: ${str}`);
  }
  return abs;
}

/**
 * @param {Object.<string,string>} query
 * @param {string} filename
 * @param {Object.<string,string>} override
 * @return {string}
 */
export function downloadHref2(query, filename, override={}) {
  const q = urlArgsObj(query, override);
  const msg = new DownloadProtoBuf.Download();
  if (on(q.maj)) msg.setMajor(true);
  if (on(q.min)) msg.setMinor(true);
  if (on(q.nx)) msg.setRoshchodesh(true);
  if (on(q.mod)) msg.setModern(true);
  if (on(q.mf)) msg.setMinorfast(true);
  if (on(q.ss)) msg.setSpecialshabbat(true);
  if (on(q.i)) msg.setIsrael(true);
  if (q.yt === 'H') msg.setIshebrewyear(true);
  if (on(q.c)) msg.setCandlelighting(true);
  const geonameid = getInt(q.geonameid);
  if (geonameid !== null) msg.setGeonameid(geonameid);
  const year = getInt(q.year);
  if (year !== null) {
    msg.setYear(year);
    delete q.start;
    delete q.end;
  } else if (q.year === 'now') {
    msg.setYearnow(true);
    delete q.start;
    delete q.end;
  }
  if (!empty(q.lg)) msg.setLocale(q.lg);
  const m = getInt(q.m);
  if (m !== null) msg.setHavdalahmins(m);
  if (q.M === 'on' || m === null) msg.setHavdalahtzeit(true);
  if (!empty(q.td)) {
    const tzeit = Number.parseFloat(q.td);
    if (!Number.isNaN(tzeit) && tzeit !== 0) {
      msg.setHavdalahtzeit(true);
      if (tzeit !== 8.5) {
        msg.setTzeit(tzeit);
      }
    }
  }
  const b = getInt(q.b);
  if (b !== null) msg.setCandlelightingmins(b);
  const fast = getFastTimeOpts(q);
  if (fast.fastStartDeg) msg.setFaststartdeg(fast.fastStartDeg);
  if (fast.fastStartMins) msg.setFaststartmins(fast.fastStartMins);
  if (fast.fastEndDeg) msg.setFastenddeg(fast.fastEndDeg);
  if (fast.fastEndMins) msg.setFastendmins(fast.fastEndMins);
  if (fast.tishaBavEndDeg) msg.setTishabavenddeg(fast.tishaBavEndDeg);
  if (fast.tishaBavEndMins) msg.setTishabavendmins(fast.tishaBavEndMins);
  if (on(q.emoji) || q.emoji === true) {
    msg.setEmoji(true);
  }
  if (q.euro) msg.setEuro(true);
  if (!empty(q.h12)) {
    msg.setHour12(off(query.h12) ? 2 : 1);
  }
  if (q.subscribe) msg.setSubscribe(true);
  const ny = getInt(q.ny);
  if (ny !== null) msg.setNumyears(ny);
  if (!empty(q.zip)) msg.setZip(q.zip);

  if (on(q.o)) msg.setOmer(true);
  if (on(q.ykk)) msg.setYomkippurkatan(true);
  for (const {queryParam, protocName} of dailyLearningConfig) {
    if (on(q[queryParam])) {
      const suffix = protocNameToMethodSuffix(protocName);
      msg[`set${suffix}`](true);
    }
  }
  if (on(q.yzkr)) msg.setYizkor(true);
  if (on(q.mvch)) msg.setShabbatmevarchim(true);

  if (on(q.ue)) msg.setUseelevation(true);

  if (on(q.d)) msg.setAddaltdates(true);
  if (on(q.D)) msg.setAddaltdatesforevents(true);
  // Set monthMode enum based on mm parameter
  const mm = q.mm || '0';
  if (mm === '2') {
    msg.setMonthmode(DownloadProtoBuf.Download.MonthMode.HEBREW_HEBREW);
  } else if (mm === '1') {
    msg.setMonthmode(DownloadProtoBuf.Download.MonthMode.HEBREW_ARABIC);
  } else {
    msg.setMonthmode(DownloadProtoBuf.Download.MonthMode.GREGORIAN_ARABIC);
  }
  if (on(q.yto)) msg.setYomtovonly(true);

  if (!empty(q.month) && q.month !== 'x') {
    const month = getInt(q.month);
    if (month !== null) msg.setMonth(month);
  }

  // start/end travel as proleptic Gregorian R.D. day numbers, the most
  // compact of the three encodings download.proto accepts.
  if (!empty(q.start)) {
    msg.setStartRd(isoDateToRD(q.start));
  }
  if (!empty(q.end)) {
    msg.setEndRd(isoDateToRD(q.end));
  }

  if (q.geo === 'pos') {
    msg.setGeopos(true);
    const latitude = Number.parseFloat(q.latitude);
    if (!Number.isNaN(latitude)) msg.setLatitude(latitude);
    const longitude = Number.parseFloat(q.longitude);
    if (!Number.isNaN(longitude)) msg.setLongitude(longitude);
    if (!empty(q.tzid)) msg.setTzid(q.tzid);
    if (!empty(q['city-typeahead'])) msg.setCityname(q['city-typeahead']);
    const elev = Number.parseFloat(q.elev);
    if (elev > 0) msg.setElev(elev);
  }

  const msgBin = msg.serializeBinary();
  const encoded = Buffer.from(msgBin)
      .toString('base64')
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '');
  return `${downloadPrefix}/v4/${encoded}/${filename}`;
}

/**
 * @param {Location} location
 * @return {string}
 */
function getSubFilename(location) {
  let fileName = 'hebcal';
  if (location) {
    const name = location.zip || location.asciiname || location.getShortName();
    fileName += '_' + makeAnchor(name).replaceAll('-', '_');
  }
  return fileName;
}

/**
 * Filename (without extension) for a multi-year download, e.g.
 * `hebcal_2019_2025` or `hebcal_5787h_5793h`, plus the location suffix
 * that `getDownloadFilename()` adds.
 * @param {import('@hebcal/core').CalOptions} options
 * @param {number} year first year
 * @param {number} endYear last year (inclusive)
 * @return {string}
 */
export function getMultiYearFilename(options, year, endYear) {
  const isHebrewYear = Boolean(options.isHebrewYear);
  const h = isHebrewYear ? 'h' : '';
  return getDownloadFilename({
    ...options,
    year: `${year}${h}_${endYear}`,
    isHebrewYear,
    month: undefined,
    start: undefined,
    end: undefined,
  });
}

/**
 * Sets everything `views/partials/download-modal.ejs` reads:
 * `ctx.state.url` (download URLs), `ctx.state.filename`, `numYears` and
 * `currentYear` (for the subscription blurb), and, for a whole-year
 * calendar, `downloadAltTitle` (e.g. `2019 only`). Callers still set
 * `url.title`, and may override `downloadAltTitle` or point the subscribe
 * links at a static feed with `useStaticIcalFeed()`.
 *
 * The PDF tab is shown only if the caller adds `ctx.state.filename.pdf`;
 * `url.pdf` is always set.
 *
 * When `numYears` is greater than 1 and the calendar is for a whole year
 * (not a month or a start/end range), also adds an `icsMultiYear` URL (a
 * one-time .ics download covering `numYears` years starting from
 * `options.year`), its filename, and `ctx.state.downloadMultiYearTitle`
 * (e.g. `2019-2025`).
 * @param {import('koa').Context} ctx
 * @param {any} q
 * @param {import('@hebcal/core').CalOptions} options
 * @param {number} numYears number of years in the multi-year download
 */
export function makeDownloadProps(ctx, q, options, numYears) {
  const dlFilename = getDownloadFilename(options);
  const dlhref = downloadHref2(q, dlFilename);
  const subFilename = getSubFilename(options.location);
  const emoji = typeof q.emoji === 'string' ? q.emoji : '1';
  const subical = downloadHref2(q, subFilename, {year: 'now', subscribe: '1', emoji}) + '.ics';
  // hebcal-api-go expands a whole-year .ics with no numYears to several years,
  // so "2019 only" must say ny=1. A single month has no use for numYears.
  const oneYear = options.month ? {emoji} : {ny: '1', emoji};
  const url = ctx.state.url = {
    pdf: dlhref + '.pdf',
    ics1year: downloadHref2(q, dlFilename, oneYear) + '.ics',
    subical,
    webcal: subical.replace(/^https/, 'webcal').replace(/^http/, 'webcal'),
    gcal: subical.replace(/^https/, 'http'),
    csv_usa: dlhref + '_usa.csv',
    csv_eur: downloadHref2(q, dlFilename, {euro: '1'}) + '_eur.csv',
    dlFilename,
  };
  ctx.state.filename = {
    ics: dlFilename + '.ics',
    csv_usa: basename(url.csv_usa),
    csv_eur: basename(url.csv_eur),
  };
  ctx.state.numYears = numYears;
  const today = options.isHebrewYear ? new HDate() : new Date();
  ctx.state.currentYear = today.getFullYear();
  const year = options.year;
  if (typeof year === 'number') {
    ctx.state.downloadAltTitle = `${year} only`;
  }
  if (numYears > 1 &&
      typeof year === 'number' && !options.month &&
      !options.start && !options.end) {
    const endYear = year + numYears - 1;
    const filename = getMultiYearFilename(options, year, endYear);
    url.icsMultiYear = downloadHref2(q, filename, {
      year: String(year),
      yt: options.isHebrewYear ? 'H' : 'G',
      ny: String(numYears),
      emoji,
    }) + '.ics';
    ctx.state.filename.icsMultiYear = filename + '.ics';
    ctx.state.downloadMultiYearTitle = `${year}-${endYear}`;
  }
}

/**
 * Points the download modal's subscribe links (Apple/Outlook webcal, Google,
 * the copyable iCalendar URL) at one of the static multi-year feeds that
 * hebcal-api-go publishes at download.hebcal.com/ical/.
 * Call after `makeDownloadProps()`.
 * @param {import('koa').Context} ctx
 * @param {string} slug feed file name without `.ics`, e.g. `omer`
 */
export function useStaticIcalFeed(ctx, slug) {
  const feedUrl = `://download.hebcal.com/ical/${slug}.ics`;
  const url = ctx.state.url;
  url.subical = 'https' + feedUrl;
  url.webcal = 'webcal' + feedUrl;
  url.gcal = 'http' + feedUrl;
}

/**
 * The download URLs from `ctx.state.url` that `download-modal-script.ejs`
 * fills in, with the download host stripped from each. Non-JS crawlers scrape
 * absolute URLs out of the HTML and then hammer download.hebcal.com with .pdf
 * and .ics fetches, so the links are rendered without an href and a bare
 * `/v4/...` path gives them nothing to follow. The script rebuilds each
 * absolute URL with `new URL(path, host)`. A URL on some other host (e.g. the static `/ical/`
 * feeds, which point at production even in dev) is left absolute, which
 * `new URL()` resolves unchanged.
 * @param {Object.<string,string>} url
 * @return {Object.<string,string>}
 */
export function makeDlUrlsForScript(url) {
  const prefix = downloadPrefix;
  const strip = (s) => s?.startsWith(prefix + '/') ? s.substring(prefix.length) : s;
  return {
    host: prefix,
    subical: strip(url.subical),
    ics1year: strip(url.ics1year),
    icsMultiYear: strip(url.icsMultiYear),
    csv_usa: strip(url.csv_usa),
    csv_eur: strip(url.csv_eur),
    pdf: strip(url.pdf),
    // www path (/shabbat/fridge.cgi?...), resolved against the page's own
    // origin by client-download-modal.js rather than `host`.
    fridge: url.fridge,
    title: url.title,
  };
}
