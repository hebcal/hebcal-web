import {empty} from './empty.js';
import {checkFreshETag} from './etag.js';
import {makeHebcalOptions, makeHebrewCalendar, getNumYears} from './calendar.js';
import {shortenUrl} from './common.js';
import {cacheControl} from './cacheControl.js';
import {cleanQuery} from './cleanQuery.js';
import {langNames, localeMap} from './lang.js';
import {
  hebcalFormDefaults,
  queryToName,
  queryLongDescr,
  queryDefaultCandleMins,
  dailyLearningConfig,
  dailyLearningOpts,
  makeCalendarSubtitleFromOpts,
  processCookieAndQuery,
  urlArgs,
  fridgeGeoUrlArgs,
  makeGeoUrlArgs,
} from './urlArgs.js';
import {possiblySetCookie} from './cookie.js';
import {
  getDefaultYear,
  getDefaultHebrewYear,
  yearIsOutsideNarrowGregRange,
  yearIsOutsideNarrowHebRange,
} from './dateUtil.js';
import {makeDownloadProps} from './makeDownloadProps.js';
import {flags, HDate, Locale, DailyLearning} from '@hebcal/core';
import '@hebcal/learning';
import {
  eventToClassicApiObject,
  locationToPlainObj,
  getCalendarTitle,
} from '@hebcal/rest-api';
import {eventsToRss2} from './rss.js';
import dayjs from 'dayjs';
import localeData from 'dayjs/plugin/localeData.js';
import './dayjs-locales.js';
import '@hebcal/locales';

dayjs.extend(localeData);

const outputTypes = new Set(['rss']);

// Output types served exclusively by hebcal-api-go
const goOutputTypes = new Set(['json', 'fc', 'e', 'e2', 'csv', 'ics']);

export function hebcalApp(ctx) {
  const cfg = ctx.request.query.cfg;
  if (goOutputTypes.has(cfg)) {
    ctx.throw(501, `Please use hebcal-api-go for /hebcal?cfg=${cfg}`);
  }
  const cookie = ctx.cookies.get('C');
  const q = (ctx.request.querystring.length === 0 && !cookie) ?
    {...hebcalFormDefaults} :
    ctx.request.query.v === '1' ? {...ctx.request.query} :
    processCookieAndQuery(cookie, hebcalFormDefaults, ctx.request.query);
  cleanQuery(q);
  ctx.status = 200;
  let error;
  let options = {};
  try {
    options = makeHebcalOptions(ctx.db, q);
  } catch (err) {
    const status = err.status || 400;
    if (outputTypes.has(q.cfg)) {
      ctx.throw(status, err);
    }
    if (q.v === '1') {
      ctx.status = status;
      q.v = '0';
      error = err;
    }
  }
  if (options.il) {
    q.i = 'on';
  }
  if (options.location && options.location.geo !== 'pos') {
    q['city-typeahead'] = options.location.getName();
  }
  const dt = new Date();
  const hd = new HDate(dt);
  const yearInfo = ctx.state.defaultYearInfo = getDefaultYear(dt, hd);
  const startEnd = typeof options.start === 'object' && typeof options.end === 'object';
  if (empty(q.year) && !startEnd) {
    const ytStr = ctx.request.query.yt;
    if (empty(ytStr)) {
      const isHebrewYear = options.isHebrewYear = yearInfo.isHebrewYear;
      q.yt = isHebrewYear ? 'H' : 'G';
      q.year = options.year = isHebrewYear ? yearInfo.hy : yearInfo.gregRange;
    } else {
      q.year = options.year = (ytStr === 'H') ? yearInfo.hy :
        dt.getMonth() === 11 ? dt.getFullYear() + 1 : dt.getFullYear();
    }
  }
  if (!options.isHebrewYear && options.year > 9999) {
    ctx.status = 400;
    q.v = '0';
    error = {message: `Gregorian year cannot be greater than 9999: ${options.year}`};
  } else if (options.isHebrewYear && options.year > 13760) {
    ctx.status = 400;
    q.v = '0';
    error = {message: `Hebrew year cannot be greater than 13760: ${options.year}`};
  }
  if (error && ctx.status === 400 && outputTypes.has(q.cfg)) {
    ctx.throw(ctx.status, error);
  }
  ctx.state.q = q;
  ctx.state.options = options;
  ctx.state.location = options.location;
  switch (q.cfg) {
    case 'rss':
      checkYearRange(ctx);
      ctx.body = renderRss(ctx);
      break;
    default:
      if (q.v === '1') {
        return renderHtml(ctx);
      } else {
        return renderForm(ctx, error);
      }
  }
}

function checkYearRange(ctx) {
  const options = ctx.state.options;
  if (typeof options.year === 'number' &&
      ((options.isHebrewYear && yearIsOutsideNarrowHebRange(options.year)) ||
      (!options.isHebrewYear && yearIsOutsideNarrowGregRange(options.year)))) {
    ctx.throw(410, `No calendar for year ${options.year}`);
  }
}

function renderRss(ctx) {
  if (isFresh(ctx)) {
    return;
  }
  const options = ctx.state.options;
  const events = makeHebrewCalendar(ctx, options);
  const q = {...ctx.state.q};
  delete q.cfg;
  options.mainUrl = 'https://www.hebcal.com/hebcal?' + urlArgs(q);
  options.selfUrl = 'https://www.hebcal.com/hebcal?' + urlArgs(ctx.state.q);
  options.utmSource = 'api';
  options.utmMedium = 'rss';
  options.evPubDate = true;
  const rss = eventsToRss2(events, options);
  ctx.response.type = 'application/rss+xml; charset=utf-8';
  return rss;
}

function renderForm(ctx, error) {
  const message = error ? error.message : undefined;
  const cookie = ctx.cookies.get('C');
  if (cookie?.length) {
    // The response may be tailored by the visitor's cookie prefs, and Varnish
    // hashes /hebcal?v=0 without the request cookie, so a shared-cached copy
    // would leak one visitor's settings to another. Keep these private.
    ctx.set('Cache-Control', 'private');
  } else if (!error) {
    // Anonymous form render is a pure function of the URL (city name, year,
    // option checkboxes); the only date-sensitive bits are the default-year
    // fallbacks in the button JS, harmless to serve a few hours stale. Let
    // Varnish hold it far longer than its 120s built-in default.
    ctx.set('Cache-Control', cacheControl(0.25));
  }
  const today = dayjs();
  const defaultYear = today.month() === 11 ? today.year() + 1 : today.year();
  const defaultYearHeb = getDefaultHebrewYear(new HDate(today.toDate()));
  const q = ctx.state.q;
  q.b = q.b || queryDefaultCandleMins(ctx, q);
  return ctx.render('hebcal-form-page', {
    message,
    langNames,
    defaultYear,
    defaultYearHeb,
    dailyLearningOpts,
    queryToName,
    queryLongDescr,
  });
}

const hebMonthAbbr0 = {
  'Adar': 'Adar',
  'Adar I': 'Adar1',
  'Adar II': 'Adar2',
  'Av': 'Av',
  'Cheshvan': 'Chesh.',
  'Elul': 'Elul',
  'Iyyar': 'Iyar',
  'Kislev': 'Kis.',
  'Nisan': 'Nis.',
  'Sh\'vat': 'Shv.',
  'Sivan': 'Siv.',
  'Tamuz': 'Tam.',
  'Tevet': 'Tev.',
  'Tishrei': 'Tish.',
};

const hebMonthAbbr = {
  ...hebMonthAbbr0,
  'Sh’vat': 'Shv.',
  'Teves': 'Tev.',
};

/**
 * Because the rendered calendar may span multiple years (both leap
 * and regular), collect all month name translations, including all
 * three variants of Adar, Adar I, and Adar II.
 */
function getHebMonthNames(lang) {
  const orig = Object.keys(hebMonthAbbr0);
  const months = {};
  for (const s of orig) {
    months[s] = Locale.gettext(s, lang);
  }
  return months;
}

function longCacheCtrl(ctx) {
  const orig = ctx.request.query;
  const yearNow = orig.year === undefined || orig.year === 'now' || orig.month === 'now';
  const options = ctx.state.options;
  const startEnd = typeof options.start === 'object' && typeof options.end === 'object';
  return (startEnd || !yearNow);
}

const LEARNING_MASK =
  flags.DAILY_LEARNING |
  flags.DAF_YOMI |
  flags.NACH_YOMI |
  flags.MISHNA_YOMI |
  flags.YERUSHALMI_YOMI;

function renderHtml(ctx) {
  const options = ctx.state.options;
  const events = makeHebrewCalendar(ctx, options);
  if (events.length === 0) {
    ctx.status = 400;
    if (options.dailyLearning) {
      for (const dlOpt of Object.keys(options.dailyLearning)) {
        const startDate = DailyLearning.getStartDate(dlOpt);
        if (startDate) {
          const cfg = dailyLearningConfig.find((cfg) => cfg.dailyLearningOptName === dlOpt);
          const d = dayjs(startDate.greg());
          const fmtDt = d.format('MMM YYYY');
          return renderForm(ctx, {message: `${cfg.settingsName} cycle began in ${startDate.getFullYear()} (${fmtDt})`});
        }
      }
    }
    return renderForm(ctx, {message: 'Please select at least one event option'});
  }
  const q = ctx.state.q;
  let didSetCookie = false;
  if (q.set !== 'off') {
    didSetCookie = possiblySetCookie(ctx, q);
  }
  if (!didSetCookie) {
    const cacheCtrlStr = longCacheCtrl(ctx) ? cacheControl(3) :
      cacheControl(0.125);
    ctx.set('Cache-Control', cacheCtrlStr);
  }
  if (isFresh(ctx)) {
    return;
  }
  const location = ctx.state.location;
  const locationName = location ? location.getName() : makeCalendarSubtitleFromOpts(options, q);
  const shortTitle = pageTitle(options, events);
  const locale = localeMap[options.locale] || 'en';
  const memos = {};
  const items = events.map((ev) => {
    const item0 = eventToClassicApiObject(ev, options, false);
    const item = {
      t0: item0.title,
      dt: item0.date,
      cat: item0.category,
    };
    if (ev.mask & LEARNING_MASK) {
      item.cat += ' learning';
    } else if (item0.subcat) {
      item.cat += ' ' + item0.subcat;
    }
    const bn = ev.basename();
    if (bn !== item0.title) {
      item.bn = bn;
    }
    if (locale === 'he' || options.appendHebrewToSubject) {
      item.h0 = item0.hebrew;
    }
    if (item0.link) {
      item.u0 = shortenUrl(ev.url());
    }
    if (item0.yomtov) {
      item.yt = true;
    }
    if (item0.memo && memos[bn] === undefined && !item0.date.includes('T')) {
      const fullStop = item0.memo.indexOf('. ');
      memos[bn] = fullStop === -1 ? item0.memo : item0.memo.substring(0, fullStop);
    }
    return item;
  });
  const today = dayjs();
  const localeData = today.locale(locale).localeData();
  makeDownloadProps(ctx, q, options, getNumYears(options));
  const url = ctx.state.url;
  // /hebcal is the only page whose download modal offers a PDF
  ctx.state.filename.pdf = url.dlFilename + '.pdf';
  url.canonical = 'https://www.hebcal.com/hebcal?' + urlArgs(q);
  const prev = makePrevNextUrl(q, options, events, false);
  const next = makePrevNextUrl(q, options, events, true);
  url.prev = prev.href;
  url.next = next.href;
  const optsTmp = {...options};
  optsTmp.subscribe = '1';
  url.title = getCalendarTitle(events, optsTmp);
  if (options.candlelighting) {
    const geoUrlArgs = makeGeoUrlArgs(q, location, options);
    // Exposed for the email-candles modal's "Update Settings" deep link (the
    // shabbat route already sets ctx.state.geoUrlArgs).
    ctx.state.geoUrlArgs = geoUrlArgs;
    const idx = Math.floor(events.length / 2);
    const hyear = options.isHebrewYear ? options.year : events[idx].getDate().getFullYear();
    url.fridge = `/shabbat/fridge.cgi?${fridgeGeoUrlArgs(geoUrlArgs)}&year=${hyear}`;
  }
  const localeConfig = {
    weekdaysShort: localeData.weekdaysShort(),
    weekdays: localeData.weekdays(),
    monthsShort: localeData.monthsShort(),
    months: localeData.months(),
    hebMonths: getHebMonthNames(options.locale || 's'),
    hebMonthAbbr: locale === 'en' ? hebMonthAbbr : undefined,
  };
  const gy = events[0].greg().getFullYear();
  if (gy >= 3762 && !options.isHebrewYear) {
    // A missing yt (with year=, or start/end) is implicitly Gregorian, so
    // gate on !isHebrewYear rather than q.yt === 'G'.
    ctx.state.futureYears = gy - today.year();
    if (!empty(q.year)) {
      // start/end has no year to convert, so only offer the Hebrew-year link
      // when there is an actual year param.
      ctx.state.sameUrlHebYear = '/hebcal?' + urlArgs(q, {yt: 'H'});
    }
  }
  const cconfig = locationToPlainObj(location);
  const defaultYear = today.month() === 11 ? today.year() + 1 : today.year();
  const defaultYearHeb = getDefaultHebrewYear(new HDate(today.toDate()));
  const opts = {...options};
  delete opts.location;
  const mm = q.mm || '0';
  opts.hebrewMonths = (mm === '1' || mm === '2');
  opts.gematriyaNumerals = (mm === '2');
  q.b = q.b || queryDefaultCandleMins(ctx, q);
  return ctx.render('hebcal-results', {
    items,
    memos,
    cconfig: {geo: q.geo || 'none', ...cconfig},
    opts,
    today,
    gy,
    lang: locale === 'he' ? 'en' : locale, // twbs5 doesn't handle <html lang="he"> well enough yet
    locale,
    localeConfig,
    prevTitle: prev.title,
    nextTitle: next.title,
    shortTitle: 'Jewish Calendar ' + shortTitle,
    locationName,
    // also covers a single month or a start/end range, e.g. "March 2019 only"
    downloadAltTitle: shortTitle + ' only',
    langNames,
    defaultYear,
    defaultYearHeb,
    dailyLearningOpts,
    queryToName,
    queryLongDescr,
  });
}

/**
 * @private
 * @param {number} year
 * @return {string}
 */
function yearTitle(year) {
  return year > 0 ? '' + year : '' + (-(year-1)) + ' B.C.E.';
}

/**
 * @private
 * @param {import('@hebcal/core').CalOptions} options
 * @param {Event[]} events
 * @return {string}
 */
function pageTitle(options, events) {
  let shortTitle = '';
  const startDt = events[0].greg();
  if (options.month) {
    shortTitle += dayjs(startDt).format('MMMM') + ' ';
  }
  if (typeof options.year === 'number') {
    return shortTitle + yearTitle(options.year);
  }
  const gy1 = startDt.getFullYear();
  const gy2 = events.at(-1).greg().getFullYear();
  if (gy1 === gy2) {
    return shortTitle + gy1;
  }
  return shortTitle + gy1 + '-' + (gy2 % 100);
}

function makePrevNextUrl(q, options, events, isNext) {
  const numYears = isNext ? 1 : -1;
  if (typeof options.year === 'number') {
    return {
      title: yearTitle(options.year + numYears),
      href: '/hebcal?' + urlArgs(q, {year: options.year + numYears}),
    };
  }
  const idx = isNext ? events.length - 1 : 0;
  const gy = events[idx].greg().getFullYear();
  const q2 = {...q};
  delete q2.start;
  delete q2.end;
  return {
    title: yearTitle(gy + numYears),
    href: '/hebcal?' + urlArgs(q2, {yt: 'G', year: gy + numYears}),
  };
}

function isFresh(ctx) {
  return checkFreshETag(ctx, ctx.state.options, ctx.state.q);
}
