import {flags, greg, HDate, calendar, Locale, months, Event, ParshaEvent,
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
  jsonForScript,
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
 * @param {Date} now
 * @return {any[]}
 */
function makeOccursOn(events, holiday, il, now) {
  const nowAbs = greg.greg2abs(now);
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
  const view = await makeHolidayDetailView({
    holiday, year, dateSuffix, il, now, rpath: ctx.request.path,
  });
  if (view === null) {
    httpRedirect(ctx, `/holidays/${holidayAnchor}`);
    return;
  }
  hebrewFontPreload(ctx);
  await ctx.render('holidayDetail', view);
}

const shaloshRegalim = {Sukkot: true, Pesach: true, Shavuot: true};

/**
 * Builds everything views/holidayDetail.ejs prints, as plain JSON-safe data:
 * strings, numbers, booleans, null, and arrays/objects of those. No dayjs,
 * HDate or Event objects, and no undefined. The template only prints fields
 * and branches on them (tools/viewmodel/lint-templates.js enforces this), so
 * this object is the whole contract for the page -- the same JSON could drive
 * a Go html/template port. Fields ending in `Html`/`Json` are already escaped
 * and are printed raw.
 * test/holidayDetailView.test.js snapshots it.
 * @param {Object} params
 * @param {string} params.holiday canonical holiday name, e.g. `Chanukah`
 * @param {number|null} params.year Gregorian year from the URL, if any
 * @param {string} [params.dateSuffix] the URL's year or YYYYMMDD suffix
 * @param {boolean} params.il Israel schedule
 * @param {Date} params.now
 * @param {string} params.rpath request path, for the Israel/Diaspora toggle
 * @return {Promise<Object|null>} null when the holiday doesn't occur in range
 */
export async function makeHolidayDetailView({holiday, year, dateSuffix, il, now, rpath}) {
  const holidayAnchor = makeAnchor(holiday);
  const meta = await getHolidayMeta(holiday);
  const {multiYearBegin, holidayBegin} = getHolidayBegin(holiday, year, il, now);
  const occursOn = makeOccursOn(holidayBegin, holiday, il, now);
  if (holiday === OMER_TITLE) {
    for (const item of occursOn) {
      item.href = '/omer/' + item.hd.getFullYear();
    }
  }
  const current = dateSuffix?.length === 8 ?
    occursOn.find((item) => item.d.format('YYYYMMDD') === dateSuffix) :
    year ? occursOn.find((item) => item.d.year() === year) :
      occursOn.find((item) => item.ppf === 'future');
  if (current === undefined) {
    return null;
  }
  const idx = year ? multiYearBegin.indexOf(current.event) : -1;
  const prev = idx === -1 ? null : prevNextView(multiYearBegin[idx - 1], il);
  const next = idx === -1 ? null : prevNextView(multiYearBegin[idx + 1], il);
  const cats = current.categories;
  const category0 = cats.length === 1 ? cats[0] : cats[1];
  const category = categories[category0] || categories.minor;
  current.ppf = 'current';
  makeHolidayReadings(meta, holiday, year, il, current);
  const [nextObserved, nextObservedHtml] = makeNextObserved(current, year, il, now);
  const ev = current.event;
  const descrShort = getHolidayDescription(ev, true);
  const descrMedium0 = getHolidayDescription(ev, false) || ev.memo || '';
  const descrMediumP = appendPeriod(descrMedium0);
  const descrMedium = ev.hasFlag('SHABBAT_MEVARCHIM') ?
    descrMediumP + ' ' + appendPeriod(ev.memo) : descrMediumP;
  const sentences = descrMedium0.split(/\.\s+/).slice(0, 2);
  const descFirstTwo = appendPeriod(sentences.join('. '));
  const descrLong = appendPeriod(meta.about.text || meta.wikipedia?.text) || descrMedium;
  const today = dayjs(now);
  const noindex = Boolean(year && (year <= 1752 || year > today.year() + 100));
  const upcomingHebrewYear = current.hd.getFullYear();
  const translations0 = Object.keys(langNames)
      .map((lang) => Locale.lookupTranslation(holiday, lang))
      .filter((s) => typeof s === 'string')
      .concat(holiday);
  const translations = Array.from(new Set(translations0)).sort((a, b) => a.localeCompare(b));
  const jsonLD = makeJsonLD(noindex, year, ev, il, meta);
  const isShaloshRegalim = Boolean(shaloshRegalim[holiday]);
  const holidayQ = smartApostrophes(holiday);
  const readings = makeReadingsView(meta.reading);
  const chanukahItems = holiday === 'Chanukah' ? makeChanukahRows(upcomingHebrewYear, now) : null;
  const pesachSukkotItems = isShaloshRegalim && holiday !== 'Shavuot' ?
    makePesachSukkotRows(holiday, upcomingHebrewYear, il) : null;
  const wikiHref = typeof meta.wikipedia?.href === 'string' ? meta.wikipedia.href : null;
  return {
    title: makePageTitle(holiday, year, il, descrShort),
    canonicalUrl: `https://www.hebcal.com/holidays/${holidayAnchor}` +
      (year ? '-' + year : '') + (il && isShaloshRegalim ? '?i=on' : ''),
    noindex,
    metaDescription: `${smartApostrophes(descFirstTwo)} ${holidayQ} ${nextObserved}`,
    keywords: translations.join(','),
    holiday,
    holidayQ,
    holidayAnchor,
    il,
    isShaloshRegalim,
    breadcrumb: makeBreadcrumb(holiday, holidayAnchor, year, il, upcomingHebrewYear, category),
    yearText: year ? String(year) : '',
    headingHebrewYear: year ? upcomingHebrewYear : null,
    warnEarly: Boolean(year && year <= 1178),
    warn1752: Boolean(year && year > 1178 && year <= 1752),
    hebrew: Locale.lookupTranslation(holiday, 'he') || ev.render('he'),
    descrShort: smartApostrophes(descrShort),
    emoji: holiday === 'Chanukah' ? '🕎' : (ev.getEmoji() || ''),
    upcomingHebrewYear,
    nextObservedHtml,
    currentParsha: current.parsha ? current.parsha.join('-') : null,
    photo: meta.photo ? {
      fn: meta.photo.fn,
      avif: meta.photo.avif || null,
      alt: meta.photo.caption || holiday,
      width: meta.photo.dimensions[640].width,
      height: meta.photo.dimensions[640].height,
    } : null,
    descrLongHtml: wrapHebrewInSpans(smartApostrophes(descrLong)),
    about: {name: meta.about.name, href: meta.about.href},
    wikipediaAltHref: meta.about.name !== 'Wikipedia' ? wikiHref : null,
    chanukahItems,
    pesachSukkotItems,
    ilToggleHref: rpath + (il ? '' : '?i=on'),
    showIsraelFlag: il && isShaloshRegalim,
    hebrewDatesPlural: occursOn[0].duration > 1,
    occursOn: occursOn.map(occursOnRow),
    showYearForm: holiday !== 'Asara B\'Tevet',
    readings,
    showReadingNav: readings !== null && readings.length >= 3,
    showStrassfeld: cats.length < 2 || cats[1] !== 'modern',
    wikipedia: wikiHref ? {href: wikiHref, title: meta.wikipedia.title} : null,
    books: Array.isArray(meta.books) ? meta.books.map(bookView) : null,
    prev,
    next,
    hasPrevNext: prev !== null || next !== null,
    structuredDataJson: !noindex && !current.d.isBefore(today) && jsonLD ?
      jsonForScript(jsonLD) : null,
  };
}

/**
 * Breadcrumb links, both the visible nav and the BreadcrumbList JSON-LD.
 * The JSON-LD holiday URL adds `?i=on` only for Pesach/Shavuot, while the
 * canonical URL adds it for all three Shalosh Regalim; kept as it was.
 * @param {string} holiday
 * @param {string} holidayAnchor
 * @param {number|null} year
 * @param {boolean} il
 * @param {number} hyear
 * @param {{id: string, name: string}} category
 * @return {Object}
 */
function makeBreadcrumb(holiday, holidayAnchor, year, il, hyear, category) {
  const ilSuffix = il ? '?i=on' : '';
  const ldSuffix = il && (holiday === 'Shavuot' || holiday === 'Pesach') ? '?i=on' : '';
  const yearPath = `/holidays/${hyear - 3761}-${hyear - 3760}${ilSuffix}`;
  const yearSlug = year ? `-${year}` : '';
  return {
    indexHref: `/holidays/${ilSuffix}`,
    indexUrl: `https://www.hebcal.com/holidays/${ilSuffix}`,
    yearName: year ? hyear : null,
    yearHref: year ? `${yearPath}#${category.id}` : null,
    yearUrl: year ? `https://www.hebcal.com${yearPath}` : null,
    categoryName: category.name,
    categoryHref: `/holidays/${ilSuffix}#${category.id}`,
    holidayJson: JSON.stringify(holiday).slice(1, -1),
    holidayUrl: `https://www.hebcal.com/holidays/${holidayAnchor}${yearSlug}${ldSuffix}`,
  };
}

/**
 * @param {any} item from eventToHolidayItem()
 * @return {Object}
 */
function occursOnRow(item) {
  return {
    href: item.href,
    year: item.d.year(),
    hebrewYear: typeof item.anchorDate === 'string' && item.anchorDate.length === 8 ?
      item.hd.getFullYear() : null,
    parsha: item.parsha ? item.parsha.join('-') : null,
    ppf: item.ppf,
    timeClass: item.ppf === 'current' ? 'text-burgundy' : item.ppf,
    startIsoDate: item.startIsoDate,
    startDowHtml: item.startDowHtml,
    startMonDayHtml: item.startMonDayHtml,
    endIsoDate: item.endIsoDate,
    endDowHtml: item.endDowHtml,
    endMonDayHtml: item.endMonDayHtml,
    hdRange: item.hdRange,
  };
}

/**
 * @param {Event|undefined} ev
 * @param {boolean} il
 * @return {Object|null}
 */
function prevNextView(ev, il) {
  if (ev === undefined) {
    return null;
  }
  const item = eventToHolidayItemBase(ev, il);
  return {
    href: item.href,
    startIsoDate: item.startIsoDate,
    dateHtml: item.d.format('D[&nbsp;]MMMM'),
    name: item.name.replaceAll('\'', '’'),
  };
}

/**
 * @param {any} book from getHolidayMeta()
 * @return {Object}
 */
function bookView(book) {
  return {
    ASIN: book.ASIN,
    text: book.text,
    shortTitle: book.shortTitle,
    author: book.author || null,
    avif: typeof book.avif === 'object',
    width: book.dimensions?.width || 104,
    height: book.dimensions?.height || 160,
  };
}

/**
 * @param {Object<string,any>|undefined} readingMap meta.reading, keyed by name
 * @return {Object[]|null}
 */
function makeReadingsView(readingMap) {
  if (readingMap === undefined) {
    return null;
  }
  return Object.entries(readingMap).map(([item, reading]) => {
    const d = reading.d;
    const mincha = item.endsWith(' (Mincha)') ? '-mincha' : '';
    return {
      id: reading.id,
      shortName: reading.shortName,
      title: item.replaceAll('\'', '’'),
      anchorId: d ? `r-${d.format('YYYY-MM-DD')}${mincha}` : null,
      hebrew: reading.hebrew || null,
      note: reading.note || null,
      dateIso: d ? d.format('YYYY-MM-DD') : null,
      dateDow: d ? d.format('dddd') : null,
      dateLong: d ? d.format('D MMMM YYYY') : null,
      dateHebrew: d ? reading.hd.toString().replaceAll('\'', '’') : null,
      summary: reading.summary || null,
      parsha: reading.parsha ? reading.parsha.join('-') : null,
      torahHtml: reading.torahHtml || null,
      torahHref: reading.torahHref || null,
      fullkriyah: reading.fullkriyah || null,
      haftaraHtml: reading.haftaraHtml || null,
      haftaraNumV: reading.haftaraNumV || null,
      haftaraReason: reading.reason?.haftara || null,
      sephardicHtml: reading.sephardicHtml || null,
      sephardicNumV: reading.sephardicNumV || null,
      sephardicReason: reading.reason?.sephardic || null,
      alt: reading.alt || null,
      megillah: reading.megillah || null,
    };
  });
}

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

function getHolidayBegin(holiday, year, il, now) {
  if (holiday === OMER_TITLE) {
    const events = makeOmerEvents(year, now);
    return {multiYearBegin: [], holidayBegin: events};
  }
  year = year || now.getFullYear();
  const range = holidayYearRange[holiday] || [2, 8];
  const startYear = year - range[0];
  const numYears = range[1];
  const events0 = calendar({
    year: startYear,
    isHebrewYear: false,
    numYears,
    yomKippurKatan: false,
    shabbatMevarchim: true,
    il,
  });
  const events = events0.filter((ev) => ev.basename() === holiday);
  const multiYearBegin = getFirstOcccurences(events0);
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
 * @param {Date} now0
 * @return {string[]}
 */
function makeNextObserved(item, year, il, now0) {
  const now = dayjs(now0);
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

function makeOmerEvents(year, now) {
  const events = [];
  const hy = year ? year + 3757 : new HDate(now).getFullYear() - 1;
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
 * The date cells shared by the Chanukah and Pesach/Sukkot day-by-day tables.
 * @param {Event} ev
 * @return {Object}
 */
function dayRowDate(ev) {
  const d = dayjs(ev.getDate().greg());
  return {
    isoDate: d.format('YYYY-MM-DD'),
    dow: d.format('dddd'),
    monthDayHtml: wrapDisplaySpans('sm', d.format('MMM D'), d.format('MMMM D')),
    year: d.year(),
  };
}

/**
 * @param {string} holiday
 * @param {number} hyear
 * @param {boolean} il
 * @return {Event[]}
 */
function multiDayEvents(holiday, hyear, il) {
  return calendar({year: hyear, isHebrewYear: true, il})
      .filter((ev) => ev.basename() === holiday);
}

/**
 * Day-by-day table for Pesach and Sukkot; yom tov days are bold.
 * @param {string} holiday
 * @param {number} hyear
 * @param {boolean} il
 * @return {Object[]}
 */
function makePesachSukkotRows(holiday, hyear, il) {
  return multiDayEvents(holiday, hyear, il).map((ev, i) => ({
    ...dayRowDate(ev),
    showYear: i === 0,
    weightClass: ev.hasFlag('CHAG') ? 'fw-bold' : 'fw-normal',
    desc: ev.render('en').replaceAll('\'', '’'),
  }));
}

/**
 * Candle-lighting table, only for this year or later.
 * @param {number} hyear
 * @param {Date} now
 * @return {Object[]|null}
 */
function makeChanukahRows(hyear, now) {
  if (hyear < new HDate(now).getFullYear()) {
    return null;
  }
  const rows = multiDayEvents('Chanukah', hyear, false).map((ev) => {
    const candles = typeof ev.chanukahDay === 'number' ? ev.chanukahDay + 1 : 1;
    const day8 = candles === 9;
    return {
      ...dayRowDate(ev),
      showYear: false,
      day8,
      candles: day8 ? null : candles,
      candlesWord: candles === 1 ? 'candle' : 'candles',
      digit: day8 ? null : KEYCAP_DIGITS[candles],
      when: lightCandlesWhen(ev.getDate().getDay()),
    };
  });
  for (const row of rows) {
    // the year is shown on the first row, and again if it changes
    row.showYear = row === rows[0] || row.year !== rows[0].year;
  }
  return rows;
}

/**
 * @param {any} meta
 * @param {string} holiday
 * @param {number} year
 * @param {boolean} il
 * @param {any} next
 */
function makeHolidayReadings(meta, holiday, year, il, next) {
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
