import {HDate, Locale, months, greg2abs} from '@hebcal/hdate';
import {flags, calendar, Event, ParshaEvent,
  HolidayEvent, getSedra, holidayDesc as hdesc} from '@hebcal/core';
import {getLeyningKeyForEvent, getLeyningForHolidayKey, getLeyningForHoliday,
  getLeyningForParshaHaShavua, hasFestival} from '@hebcal/leyning';
import {addLinksToLeyning, makeLeyningHtmlFromParts} from './parshaCommon.js';
import {getHolidayDescription, makeAnchor} from '@hebcal/rest-api';
import dayjs from 'dayjs';
import {basename} from 'node:path';
import {empty, off} from './empty.js';
import {langNames} from './lang.js';
import {checkFreshETag} from './etag.js';
import {yearIsOutsideGregRange} from './dateUtil.js';
import {httpRedirect, wrapHebrewInSpans, getBaseFromPath,
  lightCandlesWhen,
  hebrewFontPreload,
} from './common.js';
import {categories, holidays, israelOnly, getFirstOcccurences, eventToHolidayItem,
  eventToHolidayItemBase,
  smartApostrophes,
  wrapDisplaySpans, OMER_TITLE, appendPeriod, makeEventJsonLD} from './holidayCommon.js';
import {holidayMeta} from './holidayMeta.js';
import {distance, closest} from 'fastest-levenshtein';
import {getHolidayMeta} from './getHolidayMeta.js';
import isSameOrAfter from 'dayjs/plugin/isSameOrAfter.js';
import {CACHE_CONTROL_7DAYS} from './cacheControl.js';

dayjs.extend(isSameOrAfter);

const holidayYearRe = /^([^\d]+)-(\d+)$/;

const holidayAlias = new Map();
for (const [holiday, meta] of Object.entries(holidayMeta)) {
  const anchor = makeAnchor(holiday);
  const href = meta.wikipedia?.href;
  if (href) {
    const article0 = decodeURIComponent(basename(href));
    const hash = article0.indexOf('#');
    const article = hash === -1 ? article0 : article0.substring(hash + 1);
    const wname = makeAnchor(article).replaceAll('_', '-');
    if (wname !== anchor) {
      holidayAlias.set(wname, anchor);
    }
  }
}

/**
 * @param {Event[]} events
 * @param {string} holiday
 * @param {boolean} il
 * @return {any[]}
 */
function makeOccursOn(events, holiday, il) {
  const nowAbs = greg2abs(new Date());
  const occursOn = events
      .filter((ev) => holiday === ev.basename())
      .map((ev) => eventToHolidayItem(ev, il));
  for (const item of occursOn) {
    item.ppf = item.endAbs < nowAbs ? 'past' : 'future';
  }
  return occursOn;
}

const allHolidays = Array.from(holidays.keys());

function myRedir(ctx, anchor, year) {
  const slug = year ? `${anchor}-${year}` : anchor;
  return httpRedirect(ctx, `/holidays/${slug}?redir=spelling`);
}

export async function holidayDetail(ctx) {
  const base0 = getBaseFromPath(ctx);
  const baseLc = base0.toLowerCase();
  const base = baseLc.endsWith('.html') ? baseLc.substring(0, baseLc.length - 5) : baseLc;
  const matches = holidayYearRe.exec(base);
  const dateSuffix = matches?.[2];
  const year = dateSuffix ? (dateSuffix.length === 8 ? +dateSuffix.substring(0, 4) : +dateSuffix) : null;
  const base1 = matches === null ? base : matches[1];
  const holiday = holidays.get(base1);
  if (typeof holiday !== 'string') {
    const str1 = makeAnchor(base1).replaceAll('_', '-');
    const alias = holidayAlias.get(str1);
    if (alias) {
      return myRedir(ctx, alias, year);
    }
    const candidate = closest(str1, allHolidays);
    const editDist = distance(str1, candidate);
    if (editDist <= 2) {
      return myRedir(ctx, candidate, year);
    }
    ctx.throw(404, `Holiday not found: ${base0}`);
  }
  const holidayAnchor = makeAnchor(holiday);
  if (year !== null && yearIsOutsideGregRange(year)) {
    ctx.throw(410, 'Gone');
  }
  if (base0 !== base) {
    // fix capitalization
    httpRedirect(ctx, `/holidays/${base}`);
    return;
  }
  const il = ctx.state.il;
  const q = ctx.request.query;
  if (!empty(q.gy)) {
    const year = Number.parseInt(q.gy, 10);
    if (Number.isNaN(year)) {
      ctx.throw(400, `invalid year: ${q.gy}`);
    } else if (yearIsOutsideGregRange(year)) {
      ctx.throw(410, 'Gone');
    }
    httpRedirect(ctx, `/holidays/${holidayAnchor}-${year}`);
    return;
  }
  if (doIsraelRedir(ctx, holiday)) {
    // It's Shalosh regalim and the URL doesn't have i=on/off
    ctx.set('Cache-Control', 'private, max-age=0');
    const rpath = ctx.request.path;
    const suffix = '?i=on';
    httpRedirect(ctx, rpath + suffix, 302);
    return;
  }
  const now = new Date();
  const attrs = dateSuffix ? {} : {hyear: new HDate(now).getFullYear()};
  ctx.set('Cache-Control', CACHE_CONTROL_7DAYS);
  if (checkFreshETag(ctx, q, attrs)) {
    return;
  }
  const meta = await getHolidayMeta(holiday);
  const {multiYearBegin, holidayBegin} = getHolidayBegin(holiday, year, il);
  const occursOn = makeOccursOn(holidayBegin, holiday, il);
  if (holiday === OMER_TITLE) {
    for (const item of occursOn) {
      item.href = '/omer/' + item.hd.getFullYear();
    }
  }
  const next = dateSuffix?.length === 8 ?
    occursOn.find((item) => item.d.format('YYYYMMDD') === dateSuffix) :
    year ? occursOn.find((item) => item.d.year() === year) :
      occursOn.find((item) => item.ppf === 'future');
  if (next === undefined) {
    httpRedirect(ctx, `/holidays/${holidayAnchor}`);
    return;
  }
  const idx = year ? multiYearBegin.indexOf(next.event) : -1;
  const prevNext = {};
  if (idx !== -1) {
    prevNext.prev = eventToHolidayItemBase(multiYearBegin[idx - 1], il);
    prevNext.next = eventToHolidayItemBase(multiYearBegin[idx + 1], il);
  }
  const cats = next.categories;
  const category0 = cats.length === 1 ? cats[0] : cats[1];
  const category = categories[category0] || categories.minor;
  next.ppf = 'current';
  makeHolidayReadings(meta, holiday, year, il, next);
  const [nextObserved, nextObservedHtml] = makeNextObserved(next, year, il);
  const descrShort = getHolidayDescription(next.event, true);
  const descrMedium0 = getHolidayDescription(next.event, false) || next.event.memo || '';
  const descrMediumP = appendPeriod(descrMedium0);
  const descrMedium = next.event.hasFlag('SHABBAT_MEVARCHIM') ?
    descrMediumP + ' ' + appendPeriod(next.event.memo) : descrMediumP;
  const sentences = descrMedium0.split(/\.\s+/).slice(0, 2);
  const descFirstTwo = appendPeriod(sentences.join('. '));
  const descrLong = appendPeriod(meta.about.text || meta.wikipedia?.text) || descrMedium;
  const hebrew = Locale.lookupTranslation(holiday, 'he') || next.event.render('he');
  const title = makePageTitle(holiday, year, il, descrShort);
  const today = dayjs(now);
  const noindex = Boolean(year && (year <= 1752 || year > today.year() + 100));
  const upcomingHebrewYear = next.hd.getFullYear();
  const translations0 = Object.keys(langNames)
      .map((lang) => Locale.lookupTranslation(holiday, lang))
      .filter((s) => typeof s === 'string')
      .concat(holiday);
  const translations = Array.from(new Set(translations0)).sort((a, b) => a.localeCompare(b));
  const jsonLD = makeJsonLD(noindex, year, next.event, il, meta);
  const isShaloshRegalim = shaloshRegalim[holiday];
  const pesachSukkotItems = isShaloshRegalim && holiday !== 'Shavuot' ?
    makeMultiDayHolidayItems(holiday, upcomingHebrewYear, il) :
    null;
  hebrewFontPreload(ctx);
  await ctx.render('holidayDetail', {
    title,
    year,
    holiday,
    holidayQ: smartApostrophes(holiday),
    holidayAnchor,
    hebrew,
    descrShort: smartApostrophes(descrShort),
    descrMedium: smartApostrophes(descrMedium),
    descFirstTwo: smartApostrophes(descFirstTwo),
    descrLong: wrapHebrewInSpans(smartApostrophes(descrLong)),
    categoryId: category.id,
    categoryName: category.name,
    currentItem: next,
    nextObserved,
    nextObservedHtml,
    upcomingHebrewYear,
    occursOn,
    meta,
    noindex,
    today,
    jsonLD,
    il,
    chanukahItems: holiday === 'Chanukah' ? makeChanukahItems(upcomingHebrewYear) : null,
    isShaloshRegalim,
    pesachSukkotItems,
    translations,
    emoji: holiday === 'Chanukah' ? '🕎' : (next.event.getEmoji() || ''),
    prev: prevNext.prev,
    next: prevNext.next,
  });
}

const shaloshRegalim = {Sukkot: true, Pesach: true, Shavuot: true};

function makePageTitle(holiday, year, il, descrShort) {
  const titleYear = year ? ' ' + year : '';
  const ilDiaspora = holiday === 'Pesach' || holiday === 'Shavuot' ?
    (il ? ' (Israel)' : ' (Diaspora)') : '';
  return `${holiday}${ilDiaspora}${titleYear} - ${descrShort} - Hebcal`;
}

function makeJsonLD(noindex, year, ev, il, meta) {
  if (noindex) {
    return null;
  }
  if (year) {
    return makeEventJsonLD(ev, meta, il);
  }
  if (meta.photo) {
    return makeArticleJsonLD(ev, meta);
  }
  return null;
}

const holidayYearRange = {
  'Birkat Hachamah': [80, 160],
  'Purim Meshulash': [20, 48],
  'Rosh Chodesh Adar': [5, 12],
  'Rosh Chodesh Adar I': [7, 20],
  'Rosh Chodesh Adar II': [7, 20],
  'Purim Katan': [7, 20],
  'Shushan Purim Katan': [7, 20],
};

function getHolidayBegin(holiday, year, il) {
  if (holiday === OMER_TITLE) {
    const events = makeOmerEvents(year);
    return {multiYearBegin: [], holidayBegin: events};
  }
  // multiYearBegin (prev/next links) is only used on year pages, and Shabbat
  // Mevarchim events are only needed for it or for a Mevarchim page itself
  const isYearPage = Boolean(year);
  year = year || new Date().getFullYear();
  const range = holidayYearRange[holiday] || [2, 8];
  const startYear = year - range[0];
  const numYears = range[1];
  const events0 = calendar({
    year: startYear,
    isHebrewYear: false,
    numYears,
    yomKippurKatan: false,
    shabbatMevarchim: isYearPage || holiday.startsWith('Shabbat Mevarchim'),
    il,
  });
  const events = events0.filter((ev) => ev.basename() === holiday);
  const multiYearBegin = isYearPage ? getFirstOcccurences(events0) : [];
  const holidayBegin = getFirstOcccurences(events);
  return {multiYearBegin, holidayBegin};
}

function doIsraelRedir(ctx, holiday) {
  const qi = ctx.request.query.i;
  if (israelOnly.has(holiday) && qi !== 'on') {
    return true;
  }
  if (!empty(qi) || !shaloshRegalim[holiday]) {
    return false;
  }
  const cookieStr = ctx.cookies.get('C');
  if (!cookieStr) {
    return false;
  }
  const ck = new URLSearchParams(cookieStr);
  return !off(ck.get('i'));
}

/**
 * @param {any} item
 * @param {number} year
 * @param {boolean} il
 * @return {string[]}
 */
function makeNextObserved(item, year, il) {
  const now = dayjs();
  const isPast = year ? !item.d.isSameOrAfter(now, 'd') : false;
  const verb = isPast ? (item.duration ? 'began' : 'occurred') : (item.duration ? 'begins' : 'occurs');
  const dateStrShort = item.d.format('D-MMM-YYYY');
  const beginsWhen = isPast ? '' : ` ${item.beginsWhen}`;
  const where = (item.basename === 'Shavuot' || item.basename === 'Pesach') ?
    (il ? ' in Israel 🇮🇱' : ' in the Diaspora') : '';
  const nextObserved = `${verb}${where}${beginsWhen} on ${dateStrShort}`;
  const dateStrLong = item.d.format('dddd, D MMMM YYYY');
  // eslint-disable-next-line max-len
  const nextObservedHtml = `${verb}${where}${beginsWhen} on <strong class="text-burgundy"><time datetime="${item.startIsoDate}">${dateStrLong}</time></strong>`;
  if (!item.duration) {
    return [nextObserved, nextObservedHtml];
  }
  const end = item.endD;
  const isPast2 = year ? !end.isSameOrAfter(now, 'd') : false;
  const endVerb = isPast2 ? 'ended' : 'ends';
  const endWhen = isPast2 ? '' : ' at nightfall';
  const endObservedPrefix = ` and ${endVerb}${endWhen} on `;
  const endObserved = endObservedPrefix + end.format('D-MMM-YYYY');
  const endObservedHtml = endObservedPrefix + `<strong class="text-burgundy"><time datetime="${item.endIsoDate}">` +
    end.format('dddd, D MMMM YYYY') + '</time></strong>';
  return [nextObserved + endObserved, nextObservedHtml + endObservedHtml];
}

function makeOmerEvents(year) {
  const events = [];
  const hy = year ? year + 3757 : new HDate().getFullYear() - 1;
  for (let i = 0; i < 11; i++) {
    const hd = new HDate(16, months.NISAN, hy + i);
    events.push(new Event(hd, OMER_TITLE, flags.OMER_COUNT, {emoji: '㊾'}));
  }
  return events;
}

const KEYCAP_DIGITS = [
  '0️⃣', '1️⃣', '2️⃣', '3️⃣', '4️⃣',
  '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣',
];

/**
 * @param {string} holiday
 * @param {number} hyear
 * @param {boolean} il
 * @return {any[]}
 */
function makeMultiDayHolidayItems(holiday, hyear, il) {
  const nowHd = new HDate();
  const nowAbs = nowHd.abs();
  const events = calendar({year: hyear, isHebrewYear: true, il});
  const items = events
      .filter((ev) => ev.basename() === holiday)
      .map((ev) => {
        const hd = ev.getDate();
        const d = dayjs(hd.greg());
        const abs = hd.abs();
        const ppf = abs === nowAbs ? 'current' : abs < nowAbs ? 'past' : 'future';
        return {
          hd,
          d,
          ppf,
          desc: ev.render('en'),
          event: ev,
          yomtov: ev.hasFlag('CHAG'),
          monthDayHtml: wrapDisplaySpans('sm', d.format('MMM D'), d.format('MMMM D')),
        };
      });
  return items;
}

/**
 * @param {number} hyear
 * @return {any[]}
 */
function makeChanukahItems(hyear) {
  const nowHd = new HDate();
  if (hyear < nowHd.getFullYear()) {
    return null;
  }
  const items = makeMultiDayHolidayItems('Chanukah', hyear, false);
  for (const item of items) {
    const dow = item.hd.getDay();
    item.when = lightCandlesWhen(dow);
    const ev = item.event;
    const candles = typeof ev.chanukahDay === 'number' ? ev.chanukahDay + 1 : 1;
    if (candles === 9) {
      item.day8 = true;
    } else {
      item.candles = candles;
      item.digit = KEYCAP_DIGITS[candles];
    }
  }
  return items;
}

/**
 * @param {any} meta
 * @param {string} holiday
 * @param {number} year
 * @param {boolean} il
 * @param {any} next
 */
function makeHolidayReadings(meta, holiday, year, il, next) {
  if (year && year <= 1752) {
    // Omit the Tanakh section (and its References entries) for years up to
    // the Gregorian calendar adoption in Britain and its colonies. Returning
    // before any calendar()/leyning lookup leaves meta.reading unset, which
    // is what hides both from the template.
    return;
  }
  meta.reading = meta.reading || {};
  if (year) {
    const events = calendar({
      year: next.event.getDate().getFullYear(),
      isHebrewYear: true,
      il,
      yomKippurKatan: false,
      shabbatMevarchim: false,
    }).filter((ev) => holiday === ev.basename());
    meta.items = [];
    const dupes = new Set(); // for Rosh Chodesh day 2
    for (const ev of events) {
      const reading = getReadingForHoliday(ev, il);
      if (reading !== undefined) {
        const desc = ev.getDesc();
        const key0 = getLeyningKeyForEvent(ev, il) || desc;
        const key1 = ev.hasFlag('ROSH_CHODESH') ? desc : key0;
        const key = dupes.has(key1) ? key1 + ' Day 2' : key1;
        const hd = ev.getDate();
        if (key === 'Simchat Torah') {
          const erevST = 'Erev ' + key;
          const erevHD = hd.prev();
          const erevEv = new HolidayEvent(erevHD, erevST, flags.EREV);
          const readingErev = getLeyningForHolidayKey(erevST, undefined, il);
          meta.items.push(erevST);
          dupes.add(erevST);
          makeHolidayReading(holiday, erevST, meta, readingErev, erevEv, il);
          readingErev.hd = hd;
          readingErev.d = dayjs(erevHD.greg());
        }
        meta.items.push(key);
        dupes.add(key);
        makeHolidayReading(holiday, key, meta, reading, ev, il);
        reading.hd = hd;
        reading.d = dayjs(hd.greg());
        // Add Mincha reading if available
        const minchaKey0 = key0 + ' (Mincha)';
        const minchaKey1 = desc + ' (Mincha)';
        const readingMincha1 = getLeyningForHolidayKey(minchaKey1);
        const readingMincha = readingMincha1 || getLeyningForHolidayKey(minchaKey0);
        if (readingMincha) {
          const minchaKey = readingMincha1 ? minchaKey1 : minchaKey0;
          meta.items.push(minchaKey);
          makeHolidayReading(holiday, minchaKey, meta, readingMincha, ev, il);
          readingMincha.hd = reading.hd;
          readingMincha.d = reading.d;
        }
      }
    }
    if (meta.items.length === 0) {
      delete meta.items;
    }
  } else {
    if (meta.items === undefined && hasFestival(holiday)) {
      meta.items = [holiday];
    }
    if (Array.isArray(meta.items)) {
      for (const item of meta.items) {
        const reading = getLeyningForHolidayKey(item);
        if (reading !== undefined) {
          makeHolidayReading(holiday, item, meta, reading);
        }
      }
    }
  }
  if (Object.keys(meta.reading).length === 0) {
    delete meta.reading;
  }
}

/**
 * @param {string} holiday
 * @param {string} item
 * @param {any} meta
 * @param {Leyning} reading
 * @param {Event} ev
 * @param {boolean} il
 */
function makeHolidayReading(holiday, item, meta, reading, ev, il) {
  for (const flavor of ['fullkriyah', 'megillah', 'alt']) {
    if (reading[flavor]) {
      addLinksToLeyning(reading[flavor], true, false);
    }
  }
  const itemReading = meta.reading[item] = reading;
  const hebrew = Locale.lookupTranslation(item, 'he');
  if (typeof hebrew === 'string') {
    itemReading.hebrew = hebrew;
  } else if (typeof ev === 'object') {
    itemReading.hebrew = ev.render('he');
  }
  itemReading.id = makeAnchor(item);
  if (itemReading.summaryParts) {
    itemReading.torahHtml = makeLeyningHtmlFromParts(itemReading.summaryParts);
  } else if (itemReading.summary) {
    const matches = /^([^\d]+)(\d.+)$/.exec(itemReading.summary);
    const book = matches[1].trim();
    const verses = matches[2].replaceAll(':', '.').replaceAll(/\s/g, '');
    itemReading.torahHref = `https://www.sefaria.org/${book}.${verses}?lang=bi`;
  }
  if (itemReading.haft) {
    itemReading.haftaraHtml = makeLeyningHtmlFromParts(itemReading.haft);
  }
  if (itemReading.seph) {
    itemReading.sephardicHtml = makeLeyningHtmlFromParts(itemReading.seph);
  }
  if (item.endsWith(' (Mincha)')) {
    itemReading.shortName = 'Mincha';
  } else if (item.startsWith(holiday)) {
    if (meta.items.length === 1 || item === holiday) {
      itemReading.shortName = item;
    } else if (item.startsWith(holiday) && item.includes('Chol ha-Moed')) {
      itemReading.shortName = item.substring(holiday.length + 1);
    } else if (item.startsWith(`${holiday} Day`)) {
      itemReading.shortName = item.substring(holiday.length + 1);
    } else if (item.startsWith(`${holiday} (`)) {
      const tmp = item.substring(holiday.length + 2);
      itemReading.shortName = tmp.substring(0, tmp.length - 1);
    } else {
      itemReading.shortName = 'Day ' + item.substring(holiday.length + 1);
    }
  } else {
    itemReading.shortName = item;
  }
  if (ev?.getDate().getDay() === 6 && ev.hasAnyFlag('SPECIAL_SHABBAT', 'ROSH_CHODESH', 'CHANUKAH_CANDLES')) {
    const hd = ev.getDate();
    const sedra = getSedra(hd.getFullYear(), il);
    const parsha = sedra.lookup(hd);
    if (!parsha.chag) {
      itemReading.parsha = parsha.parsha;
    }
  }
}

/**
 * @param {Event} ev
 * @param {boolean} il
 * @return {Leyning}
 */
function getReadingForHoliday(ev, il) {
  const hd = ev.getDate();
  const desc = ev.getDesc();
  if (desc === hdesc.CHANUKAH_1_CANDLE) {
    return undefined;
  } else if (hd.getDay() === 6 && ev.hasAnyFlag('SPECIAL_SHABBAT', 'ROSH_CHODESH', 'CHANUKAH_CANDLES')) {
    const sedra = getSedra(hd.getFullYear(), il);
    const parsha = sedra.lookup(hd);
    if (!parsha.chag) {
      const pe = new ParshaEvent(parsha);
      return getLeyningForParshaHaShavua(pe, il);
    }
  }
  return getLeyningForHoliday(ev, il);
}

/**
 * @param {Event} ev
 * @param {any} meta
 * @return {any}
 */
function makeArticleJsonLD(ev, meta) {
  const descrShort = getHolidayDescription(ev, true);
  const descrMedium = getHolidayDescription(ev, false);
  const descrLong = appendPeriod(meta.about.text || meta.wikipedia?.text) || descrMedium;
  const images = ['1x1', '4x3', '16x9'].map((size) => `https://www.hebcal.com/i/is/${size}/${meta.photo.fn}`);
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    'headline': ev.basename() + ' - ' + descrShort,
    'description': descrLong,
    'image': images,
    'author': [{
      '@type': 'Organization',
      'name': 'Hebcal',
      'url': 'https://www.hebcal.com/',
    }],
  };
}
