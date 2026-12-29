import {HDate, calendar, months, ParshaEvent, flags, Locale, DailyLearning,
  ChanukahEvent, getHolidaysOnDate, getSedra, holidayDesc as hdesc} from '@hebcal/core';
import '@hebcal/learning';
import {getDefaultYear, getSunsetAwareDate} from './dateUtil.js';
import {setDefautLangTz} from './defaultLangTz.js';
import {shortenUrl, lightCandlesWhen} from './common.js';
import {cleanQuery} from './cleanQuery.js';
import {empty} from './empty.js';
import {lgToLocale, localeMap} from './lang.js';
import {processCookieAndQuery,
  urlArgs,
  makeGeoUrlArgs2,
} from './urlArgs.js';
import {makeHebcalOptions} from './calendar.js';
import {homepageMarkdown, prefersMarkdown} from './agentDiscovery.js';
import {pad2, pad4} from '@hebcal/hdate';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';
import './dayjs-locales.js';

dayjs.extend(utc);
dayjs.extend(timezone);

/**
 * schema.org identity for the homepage. Hebcal publishes no postal address
 * or phone number, so the contact point is the contact form.
 */
const homepageJsonLD = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Organization',
      '@id': 'https://www.hebcal.com/#organization',
      'name': 'Hebcal',
      'url': 'https://www.hebcal.com/',
      'logo': 'https://www.hebcal.com/android-chrome-512x512.png',
      'description': 'Free Jewish calendar, Hebrew date converter, ' +
        'Shabbat times and Torah readings.',
      'founder': {'@type': 'Person', 'name': 'Michael J. Radwin'},
      'sameAs': ['https://github.com/hebcal'],
      'contactPoint': {
        '@type': 'ContactPoint',
        'contactType': 'customer support',
        'url': 'https://www.hebcal.com/home/about/contact',
      },
    },
    {
      '@type': 'WebSite',
      '@id': 'https://www.hebcal.com/#website',
      'name': 'Hebcal Jewish Calendar',
      'url': 'https://www.hebcal.com/',
      'inLanguage': 'en',
      'publisher': {'@id': 'https://www.hebcal.com/#organization'},
      'license': 'https://creativecommons.org/licenses/by/4.0/',
    },
  ],
};

export async function homepage(ctx) {
  // The date override is for testing only, and the homepage has no API mode;
  // stray requests like /?cfg=json&gy=10 meant /converter.
  if (!empty(ctx.query.cfg)) {
    ctx.throw(400, 'The homepage does not support the cfg parameter');
  }
  if (!empty(ctx.query.gy) && Number.parseInt(ctx.query.gy, 10) < 2000) {
    ctx.throw(400, 'Gregorian year must be 2000 or later');
  }
  const q0 = await setDefautLangTz(ctx);
  const cookie = ctx.cookies.get('C');
  const il = ctx.state.il;
  const defaults = {
    maj: 'on',
    min: 'on',
    nx: 'on',
    mf: 'on',
    ss: 'on',
    mod: 'on',
    i: il ? 'on' : 'off',
  };
  const q = ctx.state.q = processCookieAndQuery(cookie, defaults, q0);
  cleanQuery(q);
  ctx.state.calendarUrl = '/hebcal?v=1&' + urlArgs(q, cookie ? {} : {set: 'off'});
  const location = ctx.state.location || ctx.db.lookupLegacyCity('New York');
  const geoUrlArgs = makeGeoUrlArgs2(q, location);
  ctx.state.shabbatUrl = '/shabbat?' + geoUrlArgs;
  const gloc = ctx.state.geoip;
  if (gloc && gloc.geo !== 'none') {
    const mode = gloc.zip ? 'zip' : gloc.nn ? 'nn' : 'geonameid';
    ctx.state.shabbatUrl += `&geoip=${mode}`;
  }
  ctx.state.lang = 'en';
  const {gy, gd, gm, dt, afterSunset, dateOverride} = getSunsetAwareDate(q, ctx.state.location);
  ctx.state.gy = gy;
  const hdate = new HDate(dt);
  const hd = ctx.state.hd = afterSunset ? hdate.next() : hdate;
  Object.assign(ctx.state, {gy, gm, gd, afterSunset});
  ctx.state.lg = q.lg || 's';
  const lg = lgToLocale[ctx.state.lg] || ctx.state.lg;
  ctx.state.locale = localeMap[lg] || 'en';
  ctx.state.title = 'Jewish Calendar, Hebrew Date Converter, Holidays - hebcal.com';
  const yearInfo = getDefaultYear(dt, hd);
  Object.assign(ctx.state, yearInfo);
  const yearArgsOverride = makeRangeYearArgs(yearInfo, hd, gy, gm, gd);
  if (yearArgsOverride) {
    ctx.state.yearArgs = yearArgsOverride;
  }
  ctx.state.items = [];
  ctx.state.jsonLD = homepageJsonLD;
  mastheadDates(ctx, dt, afterSunset, hd);
  mastheadHolidays(ctx, hd, il);
  mastheadParsha(ctx, hd, il);
  mastheadCandles(ctx, dt);
  const [blurb, longText] = getMastheadGreeting(ctx, hd, il, dateOverride);
  if (blurb) {
    ctx.state.holidayBlurb = blurb;
    ctx.state.holidayLongText = longText;
  } else {
    ctx.state.holidayBlurb = false;
  }
  ctx.state.dafYomi = DailyLearning.lookup('dafYomi', hd);
  ctx.state.mishnaYomi = DailyLearning.lookup('mishnaYomi', hd);
  // Markdown for agents that ask for it (acceptmarkdown.com); the page is
  // Cache-Control: private, so varying on Accept costs Varnish nothing
  ctx.vary('Accept');
  if (prefersMarkdown(ctx)) {
    return homepageMarkdown(ctx);
  }
  return ctx.render('homepage');
}

function makeRangeYearArgs(yearInfo, hd, gy, gm, gd) {
  const isHebrewYear = yearInfo.isHebrewYear;
  if (isHebrewYear) {
    const mm = hd.getMonth();
    const dd = hd.getDate();
    if (mm === months.TISHREI || (mm === months.ELUL && dd > 2) || (mm === months.CHESHVAN && dd < 3)) {
      return undefined;
    }
  }
  const start = pad4(gy) + '-' + pad2(gm) + '-01';
  if (!isHebrewYear && (gm >= 4 && gm <= 8)) {
    const end = pad4(gy) + '-12-31';
    return `&start=${start}&end=${end}`;
  }
  if ((gm === 12 || (gm === 11 && gd >= 11)) || (isHebrewYear && yearInfo.todayAbs >= yearInfo.av15Abs)) {
    const end = pad4(gy + 1) + '-12-31';
    return `&start=${start}&end=${end}`;
  }
  return undefined;
}

function mastheadDates(ctx, dt, afterSunset, hd) {
  const items = ctx.state.items;
  const locale = ctx.state.locale;
  const d = ctx.state.d = dayjs(dt).locale(locale);
  const isoDt = d.format('YYYY-MM-DD');
  ctx.state.isoDt = afterSunset ? d.add(1, 'day').format('YYYY-MM-DD') : isoDt;
  const afterSunsetStr = afterSunset ?
    ' <small>' + Locale.gettext('after sunset', locale) + '</small>' : '';
  const fmtDt = d.format('ddd, D MMMM YYYY') + afterSunsetStr;
  items.push(`<time datetime="${isoDt}">${fmtDt}</time>`);
  const lg = lgToLocale[ctx.state.lg] || ctx.state.lg;
  items.push(locale === 'he' ? hd.renderGematriya() : hd.render(lg));
}

function mastheadCandles(ctx, dt) {
  const location = ctx.state.location;
  if (!location) return;
  const lg = lgToLocale[ctx.state.lg] || ctx.state.lg;
  const query = {
    ...ctx.state.q,
    c: 'on',
  };
  const options = makeHebcalOptions(ctx.db, query);
  options.start = options.end = dt;
  delete options.mask;
  delete options.dailyLearning;
  const events = calendar(options);
  const items = ctx.state.items;
  for (const ev of events.filter((ev) => ev.fmtTime && ev.hasAnyFlag('LIGHT_CANDLES', 'LIGHT_CANDLES_TZEIS', 'YOM_TOV_ENDS'))) {
    items.push(location.getShortName() + ' ' + ev.renderBrief(lg) + ': ' + ev.fmtTime);
  }
}

function mastheadParsha(ctx, hd, il) {
  const items = ctx.state.items;
  const saturday = hd.onOrAfter(6);
  const sedra = getSedra(saturday.getFullYear(), il);
  const parsha = sedra.lookup(saturday);
  if (!parsha.chag) {
    const pe = new ParshaEvent(parsha);
    ctx.state.parshaEvent = pe;
    const url = shortenUrl(pe.url());
    const lg = lgToLocale[ctx.state.lg] || ctx.state.lg;
    const parshaStr = pe.render(lg).replaceAll('\'', '’');
    items.push(`<a href="${url}">${parshaStr}</a>`);
  }
}

const notBehab = (ev) => !ev.hasFlag('BEHAB');

function mastheadHolidays(ctx, hd, il) {
  const items = ctx.state.items;
  const holidays = calendar({
    start: hd,
    end: hd,
    il,
    yomKippurKatan: false,
    shabbatMevarchim: true,
    omer: true,
  });
  const lg = lgToLocale[ctx.state.lg] || ctx.state.lg;
  holidays
      .filter(notBehab)
      .map((ev) => {
        const url = shortenUrl(ev.url());
        const desc = ev.chanukahDay ?
          Locale.gettext('Chanukah', lg) + ' ' +
          Locale.gettext('day', lg) + ' ' + ev.chanukahDay :
          ev.render(lg).replaceAll('\'', '’');
        const suffix = il && url && !url.includes('?') ? '?i=on' : '';
        return url ? `<a href="${url}${suffix}">${desc}</a>` : desc;
      }).forEach((str) => items.push(str));
}

function myDateFormat(d) {
  const strtime = d.format('dddd, MMMM D');
  const isodate = d.format('YYYY-MM-DD');
  return `<time datetime="${isodate}" class="text-nowrap">${strtime}</time>`;
}

const chagSameach = {
  'Chanukah': true,
  'Sukkot': true,
  'Pesach': true,
  'Shavuot': true,
  'Rosh Hashana': true,
  'Rosh Hashana LaBehemot': true,
  'Tu BiShvat': true,
  'Tu B\'Av': true,
  'Purim': true,
  'Yom HaAtzma\'ut': true,
  'Lag B\'Omer': true,
  'Lag BaOmer': true,
  'Shmini Atzeret': true,
  'Simchat Torah': true,
};

const TZOM_KAL = '✡️&nbsp;Tzom Kal!&nbsp;&nbsp;<span lang="he" dir="rtl">צוֹם קַל</span>&nbsp;✡️';
const SHANA_TOVA = '🍏&nbsp;🍯&nbsp;<span lang="he" dir="rtl">שָׁנָה טוֹבָה וּמְתוּקָה</span>&nbsp;🍯&nbsp;🍏';
const SHANA_TOVA2 = '<strong>Shana Tova u\'Metukah!</strong> We wish you a happy and healthy New Year';
const WE_REMEMBER = '✡️ We remember ✡️';

/**
 * Masthead greetings for specific holidays, keyed by `ev.getDesc()`.
 * Each entry is `[desc, blurb, longText]`. In `longText`, `[link text]` is
 * replaced with a link to that holiday's page (see `expandLinkTemplate()`).
 * Checked in order, so earlier entries win when several fall on one day.
 * @type {[string, string, string][]}
 */
const descGreetings = [
  [hdesc.EREV_TISHA_BAV, TZOM_KAL,
    '[Tish\'a B\'Av] begins tonight at sundown. We wish you an easy fast'],
  [hdesc.YOM_HASHOAH, WE_REMEMBER,
    'Today is [Yom HaShoah], Holocaust and Heroism Remembrance Day'],
  [hdesc.SWORDS_OF_IRON_WAR_MEMORIAL, WE_REMEMBER,
    'Today is [Swords of Iron War Memorial Day], October 7th Remembrance Day'],
  [hdesc.YOM_HAZIKARON, '🇮🇱 <span lang="he" dir="rtl">אנחנו זוכרים אותם</span> 🇮🇱',
    'Today is [Yom HaZikaron], Israeli Memorial Day'],
];

/**
 * Countdown greetings shown on days `from`..`to` (inclusive) of Hebrew
 * `month`, for a holiday that begins at sundown on day `erevDay` of that
 * same month. In `template`, `[link text]` links to `/holidays/${slug}-${gy}`,
 * `{date}` is the erev date, and `{hyear}` is the Hebrew year of the holiday.
 * @type {{month: number, from: number, to: number, erevDay: number,
 *   slug: string, blurb: string, template: string}[]}
 */
const countdownGreetings = [
  {month: months.ELUL, from: 1, to: 30, erevDay: 29, // entire month of Elul
    slug: 'rosh-hashana', blurb: SHANA_TOVA,
    template: SHANA_TOVA2 + '.<br> [Rosh Hashana {hyear}] begins at sundown on {date}'},
  {month: months.IYYAR, from: 14, to: 17, erevDay: 17,
    slug: 'lag-baomer',
    blurb: '🔥&nbsp;<span lang="he" dir="rtl">ל״ג בָּעוֹמֶר שָׂמֵחַ</span>&nbsp;🔥',
    template: '[Lag BaOmer] begins at sundown on {date}'},
  {month: months.AV, from: 23, to: 30, erevDay: 30, // last week of Av
    slug: 'rosh-hashana-labehemot',
    blurb: '🐑&nbsp;🐓&nbsp;<span lang="he" dir="rtl">רֹאשׁ הַשָּׁנָה לבְּהֵמוֹת שָׂמֵחַ</span>&nbsp;🐓&nbsp;🐑',
    template: '[Rosh Hashana LaBehemot] (New Year for Tithing Animals) begins at sundown on {date}'},
  {month: months.SHVAT, from: 2, to: 13, erevDay: 14, // first 2 weeks of Shvat
    slug: 'tu-bishvat',
    blurb: '🌳&nbsp;🌱&nbsp;<span lang="he" dir="rtl">ט״ו בִּשְׁבָט שָׂמֵחַ</span>&nbsp;🌱&nbsp;🌳',
    template: '[Tu BiShvat] (New Year for Trees) begins at sundown on {date}'},
];

/**
 * Replaces each `[link text]` in `template` with an anchor to `href`
 * @private
 * @param {string} template
 * @param {string} href
 * @return {string}
 */
function expandLinkTemplate(template, href) {
  return template.replace(/\[([^\]]+)\]/g, // NOSONAR: trusted template, linear regex
      (_, text) => `<a class="text-green1 text-nowrap" href="${href}">${text}</a>`);
}

/**
 * @private
 * @param {import('koa').Context} ctx
 * @param {HDate} hd
 * @param {boolean} il
 * @param {boolean} dateOverride
 * @return {string[]}
 */
function getMastheadGreeting(ctx, hd, il, dateOverride) {
  const mm = hd.getMonth();
  const dd = hd.getDate();
  const yy = hd.getFullYear();
  const gy = hd.greg().getFullYear();
  const locale = ctx.state.locale;

  const isElul = mm === months.ELUL;
  const isTishrei = mm === months.TISHREI;
  const suffix = il ? '?i=on' : '';
  if ((isElul && dd === 29) || (isTishrei && (dd === 1 || dd === 2))) {
    return [SHANA_TOVA, SHANA_TOVA2];
  } else if (isTishrei && dd > 4 && dd <= 10) {
    // between RH & YK
    let longText = '<strong>G\'mar Chatima Tova!</strong> We wish you a good inscription in the Book of Life';
    if (dd < 10) {
      const erevYK = dayjs(new HDate(9, months.TISHREI, yy).greg()).locale(locale);
      const htmlDate = myDateFormat(erevYK);
      longText += `.\n<br><a class="text-green1 text-nowrap" href="/holidays/yom-kippur-${gy}">Yom Kippur</a>
 begins at sundown on ${htmlDate}`;
    }
    return ['✡️&nbsp;<span lang="he" dir="rtl">גְּמַר חֲתִימָה טוֹבָה</span>&nbsp;✡️',
      longText];
  } else if (isTishrei && dd >= 11 && dd <= 14) {
    const erevSukkot = dayjs(new HDate(14, months.TISHREI, yy).greg()).locale(locale);
    const htmlDate = myDateFormat(erevSukkot);
    const when = (dd === 14) ? 'tonight at sundown' :
      ` at sundown on ${htmlDate}`;
    const blurb = '🌿&nbsp;🍋&nbsp;<span lang="he" dir="rtl">חַג סוּכּוֹת שָׂמֵחַ</span>&nbsp;🍋&nbsp;🌿';
    const longText = `<strong>Chag Sukkot Sameach!</strong>
 <a class="text-green1 text-nowrap" href="/holidays/sukkot-${gy}${suffix}">Sukkot</a>
 begins ${when}`;
    return [blurb, longText];
  }

  const holidays = (getHolidaysOnDate(hd, il) || []).filter(notBehab);
  for (const [desc, blurb, template] of descGreetings) {
    const ev = holidays.find((ev) => ev.getDesc() === desc);
    if (ev) {
      const href = new URL(ev.url()).pathname;
      return [blurb, expandLinkTemplate(template, href)];
    }
  }
  const fastDay = holidays.find((ev) => ev.hasAnyFlag('MAJOR_FAST', 'MINOR_FAST'));
  if (fastDay?.url()) {
    return fastDayGreeting(ctx, fastDay);
  }

  const chmStart = il ? 16 : 17;
  const isNisan = mm === months.NISAN;

  if (mm === months.SIVAN && dd <= 5 && dd >= 2) {
    const erevShavuot = dayjs(new HDate(5, months.SIVAN, yy).greg()).locale(locale);
    const htmlDate = myDateFormat(erevShavuot);
    const suffix = il ? '?i=on' : '';
    return ['🌸&nbsp;⛰️&nbsp;<span lang="he" dir="rtl">חַג שָׁבוּעוֹת שָׂמֵחַ</span>&nbsp;⛰️&nbsp;🌸',
      `<strong>Chag Shavuot Sameach!</strong>
 <a class="text-green1 text-nowrap" href="/holidays/shavuot-${gy}${suffix}">Shavuot</a>
 begins at sundown on ${htmlDate}`];
  } else if ((isTishrei && dd >= chmStart && dd <= 21) || (isNisan && dd >= chmStart && dd <= 20)) {
    const holiday = isTishrei ? 'Sukkot' : 'Pesach';
    const emoji = isTishrei ? '🌿🍋' : '🫓';
    const blurb = `${emoji}&nbsp;<span lang="he" dir="rtl">מוֹעֲדִים לְשִׂמְחָה</span>&nbsp;${emoji}`;
    return [blurb, `<strong>Moadim L'Simcha!</strong> We wish you a very happy
 <a class="text-green1" href="/holidays/${holiday.toLowerCase()}-${gy}${suffix}">${holiday}</a>`];
  } else if (mm === months.KISLEV && dd <= 24 && dd >= 6) {
    // immediately after Rosh Chodesh Kislev, show Chanukah greeting
    // Chanukah is weeks away, so name the date rather than just "Friday evening"
    const erevHd = new HDate(24, months.KISLEV, yy);
    const erevEv = new ChanukahEvent(erevHd,
        hdesc.CHANUKAH_1_CANDLE, flags.CHANUKAH_CANDLES, undefined);
    const d = dayjs(erevHd.greg()).locale(locale);
    const when = lightCandlesWhen(d.day());
    const url = shortenUrl(erevEv.url());
    return ['🕎&nbsp;<span lang="he" dir="rtl">חֲנוּכָּה שָׂמֵחַ</span>&nbsp;🕎',
      `<strong>Happy Chanukah!</strong> Light the first
<a class="text-green1 text-nowrap" href="${url}#chanukah-candles">Chanukah candle</a>
${when} on ${myDateFormat(d)}`];
  }

  const chagToday = holidays.find((ev) => chagSameach[ev.basename()]);
  if (chagToday) {
    return getHolidayGreeting(ctx, chagToday, il, true, dateOverride);
  }

  const tomorrow = (getHolidaysOnDate(hd.next(), il) || []).filter(notBehab);
  const chagTomorrow = tomorrow.find((ev) => !ev.hasFlag('EREV') && chagSameach[ev.basename()]);
  if (chagTomorrow) {
    return getHolidayGreeting(ctx, chagTomorrow, il, false);
  }

  const roshChodeshToday = holidays.find((ev) => ev.hasFlag('ROSH_CHODESH'));
  if (roshChodeshToday) {
    return getRoshChodeshGreeting(ctx, hd, roshChodeshToday);
  }

  const roshChodeshTomorrow = tomorrow.find((ev) => ev.hasFlag('ROSH_CHODESH'));
  if (roshChodeshTomorrow) {
    return getRoshChodeshGreeting(ctx, hd, roshChodeshTomorrow);
  }

  for (const {month, from, to, erevDay, slug, blurb, template} of countdownGreetings) {
    if (mm === month && dd >= from && dd <= to) {
      const erevHd = new HDate(erevDay, month, yy);
      const erev = dayjs(erevHd.greg()).locale(locale);
      const longText = expandLinkTemplate(template, `/holidays/${slug}-${gy}`)
          .replace('{hyear}', String(erevHd.next().getFullYear()))
          .replace('{date}', myDateFormat(erev));
      return [blurb, longText];
    }
  }

  const purimMonth = HDate.isLeapYear(yy) ? months.ADAR_II : months.ADAR_I;
  if (il && mm === purimMonth && dd === 15 && holidays.length > 0) {
    // Shushan Purim
    return getHolidayGreeting(ctx, holidays[0], il, true, dateOverride);
  }
  if (mm === purimMonth && dd <= 13) {
    // show Purim greeting 1.5 weeks before
    const erevPurim = dayjs(new HDate(13, purimMonth, yy).greg()).locale(locale);
    const htmlDate = myDateFormat(erevPurim);
    return ['🎭️&nbsp;📜&nbsp;<span lang="he" dir="rtl">חַג פּוּרִים שָׂמֵחַ</span>&nbsp;📜&nbsp;🎭️',
      `<strong>Chag Purim Sameach!</strong> <a class="text-green1 text-nowrap" href="/holidays/purim-${gy}">Purim</a>
 begins at sundown on ${htmlDate}`];
  }
  if ((mm === purimMonth && dd >= 17) || (isNisan && dd <= 14)) {
    // show Pesach greeting shortly after Purim and ~2 weeks before
    const erevPesach = dayjs(new HDate(14, months.NISAN, yy).greg()).locale(locale);
    const deltaDays0 = erevPesach.diff(dayjs(hd.greg()), 'd');
    const deltaDays = deltaDays0 > 1 ? `in ${deltaDays0} days` : 'tomorrow';
    const htmlDate = myDateFormat(erevPesach);
    const blurb = '🫓&nbsp;🍷&nbsp;<span lang="he" dir="rtl">חַג כָּשֵׁר וְשָׂמֵחַ</span>&nbsp;🍷&nbsp;🫓';
    const suffix = il ? '?i=on' : '';
    return [blurb, `<strong>Chag Kasher v'Sameach!</strong>
 <a class="text-green1" href="/holidays/pesach-${gy}${suffix}">Passover</a>
 begins ${deltaDays} at sundown on ${htmlDate}`];
  }

  const fastTomorrow = tomorrow.find((ev) => ev.hasAnyFlag('MAJOR_FAST', 'MINOR_FAST'));
  if (fastTomorrow?.url()) {
    return fastDayGreeting(ctx, fastTomorrow);
  }

  return [null, null];
}

/**
 * @private
 * @param {import('koa').Context} ctx
 * @param {Event} ev
 * @return {string[]}
 */
function fastDayGreeting(ctx, ev) {
  const locale = ctx.state.locale;
  const d = dayjs(ev.greg()).locale(locale);
  const htmlDate = myDateFormat(d);
  const url = shortenUrl(ev.url());
  return [TZOM_KAL,
    `<a class="text-green1 text-nowrap" href="${url}">${ev.render('en')}</a>
 occurs on ${htmlDate}. We wish you an easy fast`];
}

/**
 * @private
 * @param {import('koa').Context} ctx
 * @param {Event} ev
 * @param {boolean} il
 * @param {boolean} today
 * @param {boolean} dateOverride
 * @return {string[]}
 */
function getHolidayGreeting(ctx, ev, il, today, dateOverride) {
  if (today && !dateOverride && ev.hasFlag('CHANUKAH_CANDLES') && ev.chanukahDay) {
    const tzid = ctx.state.timezone;
    const d = dayjs.tz(new Date(), tzid);
    const dt = new Date(d.year(), d.month(), d.date());
    const hd = new HDate(dt);
    const holidays = (getHolidaysOnDate(hd, il) || []).filter(notBehab);
    const ev2 = holidays.find((ev) => ev.hasFlag('CHANUKAH_CANDLES'));
    if (ev2) {
      return getChanukahGreeting(d, ev2);
    }
  }
  const url = shortenUrl(ev.url());
  const title = ev.basename();
  const emoji0 = ev.getEmoji();
  const emoji = emoji0 ? `<span class="text-nowrap">${emoji0}</span>` : '';
  const longText = today ?
    `We wish you a happy <a class="text-green1 text-nowrap" href="${url}">${title}</a>` :
    `<a class="text-green1 text-nowrap" href="${url}">${title}</a> begins tonight at sundown`;
  const blurb = `${emoji}&nbsp;Chag Sameach!&nbsp;&nbsp;<span lang="he" dir="rtl">חַג שָׂמֵחַ</span>&nbsp;${emoji}`;
  return [`${blurb}`, longText];
}

const roshChodeshBlurb = '🌒&nbsp;Chodesh Tov!&nbsp;&nbsp;<span lang="he" dir="rtl">חוֹדֶשׁ טוֹב</span>&nbsp;🌒';

function getChanukahGreeting(d, ev) {
  const url = shortenUrl(ev.url());
  const dow = d.day();
  const when = lightCandlesWhen(dow);
  const candles = typeof ev.chanukahDay === 'number' ? ev.chanukahDay + 1 : 1;
  const nth = Locale.ordinal(candles, 'en');
  const dowStr = d.format('dddd');
  return [`🕎&nbsp;<span lang="he" dir="rtl">חַג אוּרִים שָׂמֵחַ</span>&nbsp;🕎`,
    `<strong>Happy Chanukah!</strong> Light the ${nth}
<a class="text-green1 text-nowrap" href="${url}#chanukah-candles">Chanukah candle</a> ${dowStr} evening ${when}`];
}

function getRoshChodeshGreeting(ctx, hd, ev) {
  const locale = ctx.state.locale;
  const monthName0 = ev.getDesc().substring(13); // 'Rosh Chodesh '
  const monthName = monthName0.replaceAll('\'', '’');
  const url = shortenUrl(ev.url());
  const d = dayjs(ev.greg()).locale(locale);
  const today = dayjs(hd.greg()).isSame(d, 'day');
  if (today) {
    return [roshChodeshBlurb,
      `We wish you a good new month of <a class="text-green1 text-nowrap" href="${url}">${monthName}</a>`];
  }
  const htmlDate = myDateFormat(d.subtract(1, 'day'));
  return [roshChodeshBlurb,
    `<a class="text-green1 text-nowrap" href="${url}">Rosh Chodesh ${monthName}</a> begins at sundown on ${htmlDate}`];
}
