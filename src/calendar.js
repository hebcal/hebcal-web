import {calendar, flags} from '@hebcal/core';
import {HDate} from '@hebcal/hdate';
import '@hebcal/learning';
import {getEventCategories} from '@hebcal/rest-api';
import createError from 'http-errors';
import {GregorianDateEvent} from './GregorianDateEvent.js';
import {isoDateStringToDate, yearIsOutsideNarrowGregRange,
  yearIsOutsideNarrowHebRange} from './dateUtil.js';
import {empty, off} from './empty.js';
import {getLocationFromQuery} from './location.js';
import {lgToLocale} from './lang.js';
import {
  negativeOpts,
  booleanOpts,
  dailyLearningOpts,
  numberOpts,
  getFastTimeOpts,
  locationDefaultCandleMins,
  DEFAULT_CANDLE_MINS,
} from './urlArgs.js';

const optsToMask = {
  maj: flags.YOM_TOV_ENDS | flags.MAJOR_FAST |
    flags.LIGHT_CANDLES | flags.LIGHT_CANDLES_TZEIS |
    flags.MINOR_HOLIDAY | flags.EREV | flags.CHOL_HAMOED |
    flags.CHANUKAH_CANDLES,
  nx: flags.ROSH_CHODESH,
  mod: flags.MODERN_HOLIDAY,
  mf: flags.MINOR_FAST,
  ss: flags.SPECIAL_SHABBAT,
  o: flags.OMER_COUNT,
  s: flags.PARSHA_HASHAVUA,
  ykk: flags.YOM_KIPPUR_KATAN,
  molad: flags.MOLAD,
  min: flags.MINOR_HOLIDAY,
  yzkr: flags.YIZKOR,
  mvch: flags.SHABBAT_MEVARCHIM,
  bhb: flags.BEHAB,
};

/**
 * @param {Object.<string,string>} query
 * @return {number}
 */
function getMaskFromQuery(query) {
  let mask = 0;
  for (const [key, val] of Object.entries(optsToMask)) {
    const value = query[key];
    if (value === 'on' || value === '1') {
      mask |= val;
    }
  }
  return mask;
}

/**
 * Daily-learning calendars (Daf Yomi, 929, Yerushalmi, Mishna Yomi and the
 * rest) are computed by walking forward from each cycle's start date, so their
 * cost grows linearly with distance from that epoch. Requesting them for a year
 * millennia away is both meaningless -- these cycles began in the 20th and 21st
 * centuries -- and ruinously expensive: Gregorian year 9999 renders in about
 * 4ms without them and 8.7 seconds with them.
 *
 * That work is synchronous, so it blocks the event loop for its whole duration:
 * one such request stalls every other request on the process, and outlasts the
 * 8s request timeout, which cannot fire while synchronous code is running.
 *
 * Drop the learning calendars outside the supported year range rather than
 * rejecting the request, so a far-future calendar still renders -- people do
 * ask for those, just without Daf Yomi.
 * @private
 * @param {import('@hebcal/core').CalOptions} options
 */
function dropDailyLearningOutsideRange(options) {
  if (typeof options.dailyLearning !== 'object') {
    return;
  }
  const year = options.year;
  if (typeof year !== 'number') {
    return;
  }
  const outOfRange = options.isHebrewYear ?
    yearIsOutsideNarrowHebRange(year) :
    yearIsOutsideNarrowGregRange(year);
  if (outOfRange) {
    delete options.dailyLearning;
  }
}

/**
 * Read Koa request parameters and create HebcalOptions
 * @param {any} db
 * @param {Object.<string,string>} query
 * @return {import('@hebcal/core').CalOptions}
 */
export function makeHebcalOptions(db, query) {
  const options = {};
  // map very old "nh=on" to 5 new parameters
  if (query.nh === 'on') {
    Object.keys(negativeOpts).filter((x) => x !== 'nx').forEach((x) => query[x] = 'on');
    delete query.nh;
  }
  // translate lowercase &m=on to &M=on before proceessing booleanOpts
  if (query.m === 'on') {
    query.M = 'on';
    delete query.m;
  }
  for (const [key, val] of Object.entries(booleanOpts)) {
    const qkv = query[key];
    if (qkv === 'on' || qkv === '1') {
      options[val] = true;
    } else if (typeof qkv === 'string' && qkv.length) {
      const val2 = qkv.toLowerCase();
      if (val2 !== 'off' && val2 !== '0') {
        delete query[key];
      }
    }
  }
  const dailyLearning = {};
  let hasDailyLearning = false;
  for (const [key, val] of Object.entries(dailyLearningOpts)) {
    const qkv = query[key];
    if (qkv === 'on' || qkv === '1') {
      dailyLearning[val] = true;
      hasDailyLearning = true;
    } else if (typeof qkv === 'string' && qkv.length) {
      const val2 = qkv.toLowerCase();
      if (val2 !== 'off' && val2 !== '0') {
        delete query[key];
      }
    }
  }
  const yerushalmiEd = query.yye;
  if (typeof yerushalmiEd === 'string' &&
    yerushalmiEd.toLowerCase().startsWith('s')) {
    dailyLearning.yerushalmi = 2;
    hasDailyLearning = true;
  }
  if (hasDailyLearning) {
    options.dailyLearning = dailyLearning;
  }
  options.mask = getMaskFromQuery(query);
  if (!empty(query.h12)) {
    options.hour12 = !off(query.h12);
  }
  for (const [key, val] of Object.entries(negativeOpts)) {
    if (off(query[key])) {
      options[val] = true;
    }
  }
  if ((options.mask & flags.ROSH_CHODESH) &&
    (options.mask & flags.SPECIAL_SHABBAT) &&
    (options.mask & flags.PARSHA_HASHAVUA)) {
    options.mask |= flags.SHABBAT_MEVARCHIM;
  }
  // if both tzeit degrees and fixed minutes, use M=on/off to disambiguate
  if (!empty(query.td) && !empty(query.m)) {
    if (options.havdalahTzeit || empty(query.M)) {
      delete query.m;
    } else {
      delete query.td;
      query.M = 'off';
    }
  }
  // tzeit degrees overrides M=on (legacy 8.5 degrees) or m=<minutes>
  // See https://github.com/hebcal/hebcal/issues/308
  if (!empty(query.td)) {
    const deg = Number.parseFloat(query.td);
    if (deg) { // ignore NaN or 0.0
      options.havdalahDeg = deg;
      delete options.havdalahMins;
      delete options.havdalahTzeit;
      delete query.m;
      query.M = 'on';
    } else {
      delete query.td;
    }
  }
  // Before we parse numberOpts, check for legacy tzeit preference
  if (options.havdalahTzeit) {
    options.havdalahDeg = 8.5;
    query.td = '8.5';
    delete options.havdalahTzeit;
    delete query.m;
  }
  for (const [key, val] of Object.entries(numberOpts)) {
    const value = query[key];
    if (typeof value === 'string' && value.length) {
      const num = Number.parseInt(value, 10);
      if (Number.isNaN(num)) {
        delete query[key];
      } else {
        options[val] = num;
      }
    }
  }
  Object.assign(options, getFastTimeOpts(query));
  // force numYears to be >= 1 and <= 10, but only if explicitly specified
  if (typeof options.numYears === 'number') {
    options.numYears = getNumYears(options);
  }
  if (!empty(query.start)) {
    options.start = isoDateStringToDate(query.start);
  }
  if (!empty(query.end)) {
    options.end = isoDateStringToDate(query.end);
  }
  if ((options.start && !options.end) || (options.end && !options.start)) {
    throw createError(400, `If one of 'start' or 'end' is specified, both are required`);
  }
  if (options.start && options.end) {
    // end is clamped by clampDateRange() once all options are known
    delete query.year;
    delete query.month;
    delete query.yt;
  }
  if (!empty(query.yt)) {
    options.isHebrewYear = Boolean(query.yt === 'H');
  }
  if (!empty(query.year)) {
    if (query.year === 'now' || query.year === 'x') {
      if (options.isHebrewYear) {
        options.year = new HDate().getFullYear();
      } else {
        const dt = new Date();
        options.year = dt.getFullYear();
        if (query.month === 'now') {
          query.month = String(dt.getMonth() + 1);
        }
      }
      query.year = String(options.year);
    } else {
      options.year = Number.parseInt(query.year, 10);
      if (Number.isNaN(options.year)) {
        throw createError(400, `Sorry, invalid year ${query.year}`);
      } else if (options.isHebrewYear && options.year < 1) {
        throw createError(400, 'Sorry, Hebrew year must be 1 or later');
      } else if (!options.isHebrewYear && options.year < -3759) {
        throw createError(400, 'Sorry, Gregorian year must be -3759 or later');
      }
    }
  }
  dropDailyLearningOutsideRange(options);
  if (!empty(query.month)) {
    const month = Number.parseInt(query.month, 10);
    if (month >= 1 && month <= 12) {
      options.month = month;
      // A single month can't span multiple years; @hebcal/core rejects the combination
      delete options.numYears;
      delete query.ny;
    } else {
      delete query.month; // month=x is default, implies entire year
    }
  }
  if (options.ashkenazi && empty(query.lg)) {
    // map very old a=on to lg=a
    query.lg = 'a';
    delete query.a;
  }
  if (!empty(query.lg)) {
    const lg = query.lg;
    options.locale = lgToLocale[lg] || lg;
    if (lg === 'ah' || lg === 'sh') {
      options.appendHebrewToSubject = true;
    }
  }
  const location = getLocationFromQuery(db, query);
  if (location) {
    options.location = location;
    options.candlelighting = true;
    if (query.c === 'off') {
      query.c = 'on';
    }
    if (location.getIsrael()) {
      options.il = true;
      const offset = locationDefaultCandleMins(options.location);
      if (typeof options.candleLightingMins !== 'number' ||
        (offset !== DEFAULT_CANDLE_MINS && options.candleLightingMins === DEFAULT_CANDLE_MINS)) {
        options.candleLightingMins = offset;
        query.b = String(offset);
      }
    }
  } else {
    delete options.candlelighting;
  }
  if (options.candlelighting && typeof options.year === 'number' &&
    ((options.isHebrewYear && options.year < 5661) || options.year < 1900)) {
    options.candlelighting = false;
  }
  if (options.candlelighting && (options.mask & flags.ROSH_CHODESH) &&
      options.havdalahMins !== 0) {
    options.mask |= flags.KIDDUSH_LEVANA;
    options.kiddushLevanaMaharil = true;
  }
  const mm = query.mm || '0';
  options.hebrewMonths = (mm === '1' || mm === '2');
  options.gematriyaNumerals = (mm === '2');
  clampDateRange(options, query);
  return options;
}

/**
 * Upper bound on the number of events a `start`/`end` date-range request
 * (cfg=json, csv, rss, fc) should produce, which keeps the JSON body around
 * 1 MB uncompressed. Holidays, candle lighting and sedrot still fit a full
 * 10 years; a daily option such as `d=on` (365/year) plus holidays gets ~8.
 */
export const MAX_RANGE_EVENTS = 3600;
const MAX_RANGE_YEARS = 10;
const MIN_RANGE_DAYS = 365;
/** Hard backstop in case the estimate below is badly off */
const MAX_RANGE_EVENTS_HARD = Math.round(MAX_RANGE_EVENTS * 1.5);

/**
 * Rough events-per-year estimate for a set of options, calibrated by
 * running `calendar()` for one year with each option enabled on its own.
 * @param {import('@hebcal/core').CalOptions} options
 * @return {number}
 */
export function estimateEventsPerYear(options) {
  const noHolidays = Object.values(negativeOpts).every((key) => options[key]);
  let n = noHolidays ? 0 : 90;
  if (options.candlelighting) n += 130;
  if (options.sedrot) n += 50;
  if (options.omer) n += 49;
  if (options.molad) n += 12;
  if (options.yomKippurKatan) n += 10;
  if (options.yizkor) n += 10;
  if (options.addAlternateDates) {
    n += 365;
  } else if (options.addAlternateDatesForEvents) {
    // one Hebrew date per day that has any event
    n += 190;
  }
  n += 365 * Object.keys(options.dailyLearning || {}).length;
  return Math.max(n, 1);
}

/**
 * Maximum span in days allowed for a `start`/`end` request, so that the
 * expected number of events stays under {@link MAX_RANGE_EVENTS}.
 * Always at least 1 year and at most 10 years.
 * @param {import('@hebcal/core').CalOptions} options
 * @return {number}
 */
export function getMaxRangeDays(options) {
  return Math.max(MIN_RANGE_DAYS, Math.floor(maxRangeYears(options) * 365.25));
}

/**
 * @private
 * @param {import('@hebcal/core').CalOptions} options
 * @return {number} fractional years, at most 10
 */
function maxRangeYears(options) {
  return Math.min(MAX_RANGE_YEARS, MAX_RANGE_EVENTS / estimateEventsPerYear(options));
}

/**
 * Narrow `options.end` for a `start`/`end` request, or an explicit
 * `options.numYears` (`ny=`) for a `year=` request, if the range would
 * produce too many events. Only ever narrows, never widens.
 * @private
 * @param {import('@hebcal/core').CalOptions} options
 * @param {Object.<string,string>} query
 */
function clampDateRange(options, query) {
  if (!options.start || !options.end) {
    // @hebcal/core ignores numYears when start/end are given
    if (typeof options.numYears === 'number') {
      const maxYears = Math.max(1, Math.floor(maxRangeYears(options)));
      if (options.numYears > maxYears) {
        options.numYears = maxYears;
        query.ny = String(maxYears);
      }
    }
    return;
  }
  const maxEnd = new Date(options.start);
  maxEnd.setDate(maxEnd.getDate() + getMaxRangeDays(options));
  if (options.end > maxEnd) {
    options.end = maxEnd;
  }
}

const webOnlyOpts = {
  yomTovOnly: true,
  noMinorHolidays: true,
  addAlternateDates: true,
  addAlternateDatesForEvents: true,
  hebrewMonths: true,
  gematriyaNumerals: true,
};

/**
 * @param {import('koa').Context} ctx
 * @param {import('@hebcal/core').CalOptions} options
 * @return {Event[]}
 */
export function makeHebrewCalendar(ctx, options) {
  let events;
  // Remove web-only options before passing to Hebcal library
  const opts = {...options};
  for (const key of Object.keys(webOnlyOpts)) {
    if (key in opts) {
      delete opts[key];
    }
  }
  const hebrewMonths = options.hebrewMonths;
  if (!hebrewMonths) {
    // No need for Hebrew dates when the whole calendar is fully Hebrew
    opts.addHebrewDatesForEvents = options.addAlternateDatesForEvents;
    opts.addHebrewDates = options.addAlternateDates;
  }
  try {
    events = calendar(opts);

    // When using Hebrew months with Hebrew year mode, splitByHebrewMonth()
    // intentionally includes Tishrei of the next year for printed calendars
    // (useful as a backup when distributed yearly by mail).
    // Generate events for that extra month so it's not empty.
    if (hebrewMonths && options.isHebrewYear && options.year && !options.start && !options.end) {
      const nextYear = options.year + 1;
      const tishrei = 7; // Tishrei is month 7

      // Use explicit start/end dates to get ONLY Tishrei, not the whole year
      const tishreiStart = new HDate(1, tishrei, nextYear);
      const tishreiEnd = new HDate(30, tishrei, nextYear); // Tishrei always has 30 days
      const optsNextTishrei = {
        ...opts,
        start: tishreiStart.greg(),
        end: tishreiEnd.greg(),
        isHebrewYear: false, // Using Gregorian date range
      };
      events = events.concat(calendar(optsNextTishrei));
    }
  } catch (err) {
    const status = err.status || 400;
    ctx.throw(status, err);
  }
  if (options.yomTovOnly) {
    events = events.filter((ev) => {
      const categories = getEventCategories(ev);
      return (categories[0] === 'holiday' && ev.hasFlag('CHAG'));
    });
  } else if (options.noMinorHolidays) {
    events = events.filter((ev) => {
      const categories = getEventCategories(ev);
      return categories.length < 2 || categories[1] !== 'minor';
    });
  }

  // When Hebrew months are selected and user wants alternate dates,
  // add Gregorian date events (reverse of normal behavior)
  if (hebrewMonths && (options.addAlternateDates || options.addAlternateDatesForEvents)) {
    // Build a map of dates that have events
    // Key is absolute day number, value is {hd, events[]}
    const dateMap = new Map();
    for (const ev of events) {
      const hd = ev.getDate();
      const dateKey = hd.abs();
      if (!dateMap.has(dateKey)) {
        dateMap.set(dateKey, {hd, events: []});
      }
      dateMap.get(dateKey).events.push(ev);
    }

    // If addAlternateDates, we need to add Gregorian dates for ALL days in range
    if (options.addAlternateDates && events.length > 0) {
      // Find the date range from the events
      const firstDate = events[0].getDate();
      const lastDate = events.at(-1).getDate();

      // Iterate over all days in the range
      let currentHd = firstDate;
      while (currentHd.abs() <= lastDate.abs()) {
        const dateKey = currentHd.abs();
        if (!dateMap.has(dateKey)) {
          // No events on this day, but we need to add a Gregorian date
          dateMap.set(dateKey, {hd: currentHd, events: []});
        }
        currentHd = currentHd.next();
      }
    }

    // Now build the final events array with Gregorian dates inserted
    const newEvents = [];
    const sortedDates = Array.from(dateMap.keys()).sort((a, b) => a - b);

    for (const dateKey of sortedDates) {
      const {hd, events: eventsOnDay} = dateMap.get(dateKey);

      // Add Gregorian date event if:
      // - addAlternateDates is true (all days), OR
      // - addAlternateDatesForEvents is true AND there are events on this day
      if (options.addAlternateDates || (options.addAlternateDatesForEvents && eventsOnDay.length > 0)) {
        newEvents.push(new GregorianDateEvent(hd));
      }

      // Add all events for this day
      newEvents.push(...eventsOnDay);
    }

    events = newEvents;
  }

  if (options.start && options.end && events.length > MAX_RANGE_EVENTS_HARD) {
    events = events.slice(0, MAX_RANGE_EVENTS_HARD);
  }

  // Suppress links for distant past or far-future
  if (events.length) {
    const hy1 = events[0].getDate().getFullYear();
    const hy2 = events.at(-1).getDate().getFullYear();
    if (yearIsOutsideNarrowHebRange(hy1) || yearIsOutsideNarrowHebRange(hy2)) {
      for (const ev of events) {
        ev.url = () => undefined;
      }
    }
  }
  return events;
}

export const maxNumYear = {
  candlelighting: 4,
  sedrot: 5,
  omer: 5,
  addAlternateDatesForEvents: 4,
  addAlternateDates: 2,
  dailyLearning: 2,
};

/**
 * Parse HebcalOptions to determine ideal numYears
 * @param {import('@hebcal/core').CalOptions} options
 * @return {number}
 */
export function getNumYears(options) {
  if (typeof options.numYears === 'number') {
    if (options.numYears < 1) {
      return 1;
    }
    return Math.min(options.numYears, 10);
  }
  let numYears = 7;
  // omer + sedrot adds 101 events
  if (options.omer && options.sedrot) {
    numYears = 4;
  }
  // Shabbat plus alternate dates every day can get very big
  const addAlternateDates = options.addAlternateDates;
  if (options.candlelighting) {
    if (addAlternateDates) {
      numYears = 2;
    } else if (options.addAlternateDatesForEvents) {
      numYears = 3;
    }
  }
  // possibly reduce further
  for (const [key, ny] of Object.entries(maxNumYear)) {
    if (options[key] && ny < numYears) {
      numYears = ny;
    }
  }
  // reduce duration if 2+ daily options are specified
  const daily = (addAlternateDates ? 1 : 0) +
    Object.keys(options.dailyLearning || {}).length;
  if (daily > 1) {
    numYears = 1;
  }
  return numYears;
}
