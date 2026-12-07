import {HDate, calendar, Event, ParshaEvent, Locale, months, OmerEvent,
  greg, getHolidaysOnDate, getSedra, holidayDesc as hdesc} from '@hebcal/core';
import dayjs from 'dayjs';
import {checkFreshETag} from './etag.js';
import {httpRedirect, hebrewFontPreload} from './common.js';
import {setDefautLangTz} from './defaultLangTz.js';
import {CACHE_CONTROL_7DAYS} from './cacheControl.js';
import {lgToLocale, localeMap} from './lang.js';
import {makeGregDate, getBeforeAfterSunsetForLocation,
  simchatTorahDate,
  yearIsOutsideNarrowHebRange,
  makeHebDate, isoDateStringToDate} from './dateUtil.js';
import {empty} from './empty.js';
import {getLeyningOnDate} from '@hebcal/leyning';
import {pad4} from '@hebcal/hdate';
import './dayjs-locales.js';
import {gematriyaDate} from './gematriyaDate.js';

/**
 * @param {string} val
 * @return {boolean}
 */
function isset(val) {
  return typeof val === 'string';
}

// Date-range conversion (start/end and h2g&ndays, the old cfg=json batch mode)
// is served exclusively by hebcal-api-go now, and only as cfg=json. Varnish
// routes cfg=json|xml there, so the HTML page answers 400 for a range.
const RANGE_NOT_SUPPORTED = 'Date range conversion is only available with cfg=json';

/**
 * @param {import('koa').Context} ctx
 */
export async function hebrewDateConverter(ctx) {
  const now = ctx.state.now = new Date();
  if (ctx.method === 'GET' && ctx.request.querystring.length === 0) {
    await setDefautLangTz(ctx);
  }
  const q = ctx.request.query;
  // The ?cfg=xml and ?cfg=json variants are now served exclusively by
  // hebcal-api-go; this app only renders the HTML converter page. cfg=html is
  // the same as no cfg; any other value is a client error (often a scanner),
  // not a 501 that would page someone.
  if (q.cfg === 'json' || q.cfg === 'xml') {
    ctx.throw(501, `Please use hebcal-api-go for ${ctx.request.path}?cfg=${q.cfg}`);
  }
  if (!empty(q.cfg) && q.cfg !== 'html') {
    ctx.throw(400, 'Invalid cfg parameter');
  }
  // Resolve lg through lgToLocale before rendering anything, the way
  // makeHebcalOptions() does for /shabbat and /hebcal. Everything downstream
  // renders from ctx.state.lg, and @hebcal/hdate's own alias table knows only
  // a/h/s, so without this the "+ Hebrew" spellings ah and sh fell through to
  // English instead of Ashkenazi and Sephardic transliteration. The language
  // menus read q.lg rather than ctx.state.lg, so they still round-trip.
  ctx.state.lg = lgToLocale[q.lg] || q.lg || 's';
  ctx.state.locale = localeMap[ctx.state.lg] || 'en';
  let props;
  try {
    props = parseConverterQuery(ctx);
  } catch (err) {
    if (q.strict === '1') {
      const status = err.status || 400;
      ctx.throw(status, err);
    }
    props = g2h(now, false, true);
    props.message = err.message;
  }
  if (ctx.method === 'GET' && props.noCache && !props.message) {
    const location = ctx.state.location || ctx.db.lookupLegacyCity('New York');
    const {gy, gd, gm, afterSunset} = getBeforeAfterSunsetForLocation(now, location);
    const gs = afterSunset ? '&gs=on' : '';
    const il = location.getIsrael() ? '&i=on' : '';
    const lg = empty(q.lg) ? '' : `&lg=${q.lg}`;
    ctx.set('Cache-Control', 'private, max-age=1200');
    const url = `/converter?gd=${gd}&gm=${gm}&gy=${gy}${gs}${il}&g2h=1${lg}`;
    httpRedirect(ctx, url, 302);
    return;
  }
  const p = makeProperties(ctx, props);
  if (p.message) {
    ctx.status = 400;
  }
  if (ctx.status !== 400 && !p.noCache) {
    if (checkFreshETag(ctx, q, props)) {
      // RFC 7232 §4.1: a 304 SHOULD carry the same
      // Cache-Control/Expires/Vary it would have sent on a 200
      ctx.set('Cache-Control', CACHE_CONTROL_7DAYS);
      return;
    }
  }
  if (!p.noCache && ctx.method === 'GET' && ctx.request.querystring.length !== 0) {
    ctx.set('Cache-Control', CACHE_CONTROL_7DAYS);
  }
  if (!p.message) {
    makePrevNext(p);
    makeFutureYears(ctx, p);
  }
  addViewProperties(p, now);
  hebrewFontPreload(ctx);
  return ctx.render('converter', p);
}

/**
 * @param {HDate} hdate
 * @param {boolean} il
 * @return {any}
 */
function h2gURL(hdate, il) {
  const ilStr = il ? '&i=on' : '';
  const hy = hdate.getFullYear();
  const hmonthName = hdate.getMonthName();
  const hmStr = hmonthArg[hmonthName] || hmonthName;
  const hd = hdate.getDate();
  return {
    title: `${hd} ${hmonthName}`,
    url: `/converter?hd=${hd}&hm=${hmStr}&hy=${hy}${ilStr}&h2g=1`,
  };
}

// Gregorian years for which /holidays and /converter/csv are available
const MIN_LINKED_GREG_YEAR = 1752;
const MAX_LINKED_GREG_YEAR = 2499;

const GREG_MONTH_ABBREVS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Precomputes every derived value converter.ejs needs, so the template is
 * limited to plain interpolation, simple `if` on a value, and loops over
 * arrays of plain objects (no method calls, arithmetic or string munging).
 * @param {Object} p properties from makeProperties(), mutated in place
 * @param {Date} now
 */
function addViewProperties(p, now) {
  const gy = p.gy;
  const hasMessage = Boolean(p.message);
  p.pageTitle = 'Hebrew Date Converter - ' + p.gdateStr +
    (p.gs ? ' after sunset' : '') + ' / ' + p.hdateStr;
  p.robotsNofollow = gy <= 1752 || gy > now.getFullYear() + 100;
  p.isHebrewLocale = p.locale === 'he';
  p.showWarningEarly = !hasMessage && gy <= 1178;
  p.showWarning1752 = !hasMessage && gy > 1178 && gy <= 1752;
  p.gregMonthOptions = GREG_MONTH_ABBREVS.map((abbrev, idx) => {
    const month = idx + 1;
    return {
      value: month,
      label: String(month).padStart(2, '0') + '-' + abbrev,
      selected: month === p.gm,
    };
  });
  // "Hebrew year 5784 is a leap year (note month: Adar I)"
  if (p.hmStr.startsWith('Adar')) {
    const isPast = p.hy < new HDate(now).getFullYear();
    p.leapYearNote = (isPast ? 'was' : 'is') + ' ' +
      (p.hleap ? '' : 'not ') + 'a leap year';
  }
  p.hdateTitle = p.hdate.render(p.locale, false);
  const linkable = gy >= MIN_LINKED_GREG_YEAR && gy <= MAX_LINKED_GREG_YEAR;
  if (linkable) {
    const hy = p.hy;
    p.holidaysHref = `/holidays/${hy - 3761}-${hy - 3760}` + (p.il ? '?i=on' : '');
  }
  const hasFutureHeb = p.futureYearsHeb?.length > 0;
  if (hasFutureHeb && linkable) {
    p.csvHref = h2gURL(p.hdate, false).url.replace('/converter', '/converter/csv');
  }
  // 30 Cheshvan, 30 Kislev and 30 Adar I don't occur every year
  const hm = p.hm;
  const isVariable30 = p.hd === 30 &&
    (hm === months.CHESHVAN || hm === months.KISLEV || (p.hleap && hm === months.ADAR_I));
  if (hasFutureHeb && isVariable30) {
    p.yahrzeitHref = `/yahrzeit?y1=${gy}&m1=${p.gm}&d1=${p.gd}&s1=${p.gs ? 'on' : 'off'}`;
  }
  p.showFutureYears = !hasMessage;
  if (p.futureYearsGreg?.length > 0) {
    p.futureGregTitle = p.d.format('D MMMM');
  }
}

/**
 * @param {number} year Gregorian year, possibly <= 0
 * @return {string} e.g. `0070` or `101 B.C.E.`
 */
function formatGregYear(year) {
  return year > 0 ? pad4(year) : pad4(-(year - 1)) + ' B.C.E.';
}

/**
 * One row of a future-years table, ready for display
 * @param {HDate} hdate
 * @param {Date} dt
 * @param {string} locale
 * @param {boolean} il
 * @return {any}
 */
function makeFutureYearItem(hdate, dt, locale, il) {
  const d = dayjs(dt).locale(locale);
  return {
    isoDate: dateToISOString(dt),
    gregDate: d.format('ddd, D MMM') + ' ' + formatGregYear(d.year()),
    href: h2gURL(hdate, il).url,
    hebDate: hdate.toString().replaceAll('\'', '’'),
  };
}

function makePrevNext(p) {
  const isEpoch = p.hy === 1 && p.hd === 1 && p.hm === months.TISHREI;
  if (!isEpoch) {
    p.prev = h2gURL(p.hdate.prev(), p.il);
  }
  p.next = h2gURL(p.hdate.next(), p.il);
}

function makeFutureYears(ctx, p) {
  if (yearIsOutsideNarrowHebRange(p.hy)) {
    p.futureYearsHeb = [];
    p.futureYearsGreg = [];
    return;
  }
  const locale = ctx.state.locale;
  p.futureYearsHeb = makeFutureYearsHeb(p.hdate, 25, locale, p.il);
  p.futureYearsGreg = makeFutureYearsGreg(p.d, locale, p.il);
}

/**
 * @private
 * @param {Date} dt
 * @return {string}
 */
function dateToISOString(dt) {
  const s = dt.toISOString();
  return s.substring(0, s.indexOf('T'));
}

/**
 * @private
 * @param {dayjs.Dayjs} d
 * @param {string} locale
 * @param {boolean} il
 * @return {any[]}
 */
function makeFutureYearsGreg(d, locale, il) {
  const arr2 = [];
  const gy = d.year();
  const gm = d.month() + 1;
  const gd0 = d.date();
  for (let i = -5; i <= 25; i++) {
    const gyear = gy + i;
    if (gyear < -3760) {
      continue;
    }
    const gd = gm === 2 && gd0 === 29 && !greg.isLeapYear(gyear) ? 28 : gd0;
    try {
      const dt = makeGregDate(gyear, gm, gd);
      arr2.push(makeFutureYearItem(new HDate(dt), dt, locale, il));
    } catch {
      // ignore error from makeGregDate
    }
  }
  return arr2;
}

/**
 * @private
 * @param {HDate} orig
 * @param {number} numYears
 * @param {string} locale
 * @param {boolean} il
 * @return {any[]}
 */
function makeFutureYearsHeb(orig, numYears, locale, il) {
  const hy = orig.getFullYear();
  const month = orig.getMonth();
  const day = orig.getDate();
  const isOrigAdar = month === months.ADAR_I;
  const isOrigAdarNonLeap = isOrigAdar && !HDate.isLeapYear(hy);
  const isAdar30 = isOrigAdar && day === 30;
  const arr = [];
  for (let i = -5; i <= numYears; i++) {
    const hyear = hy + i;
    if (hyear < 1) {
      continue;
    }
    const isLeap = HDate.isLeapYear(hyear);
    const isNonLeap = !isLeap;
    const hm = isOrigAdarNonLeap && isLeap ? months.ADAR_II :
      isAdar30 && isNonLeap ? months.NISAN : month;
    const hd = isAdar30 && isNonLeap ? 1 : day;
    const hdate = new HDate(hd, hm, hyear);
    arr.push(makeFutureYearItem(hdate, hdate.greg(), locale, il));
  }
  return arr;
}

function renameChanukah(locale) {
  return (ev) => {
    if (ev.chanukahDay) {
      const str = Locale.lookupTranslation(`Chanukah Day ${ev.chanukahDay}`, locale);
      if (str) {
        return str;
      }
      return Locale.gettext('Chanukah', locale) + ' ' +
        Locale.gettext('day', locale) + ' ' + ev.chanukahDay;
    }
    return ev.render(locale);
  };
}

const hmonthArg = {
  'Sh\'vat': 'Shvat',
  'Adar I': 'Adar1',
  'Adar II': 'Adar2',
};

/**
 * @param {import('koa').Context} ctx
 * @param {Object} props
 * @return {Object}
 */
function makeProperties(ctx, props) {
  const query = ctx.request.query;
  const lg = ctx.state.lg;
  const locale = ctx.state.locale;
  const dt = props.dt;
  const d = dayjs(dt).locale(locale);
  const gy = dt.getFullYear();
  const gyStr = formatGregYear(gy);
  const dateStr = d.format('ddd, D MMMM ') + gyStr;
  const afterSunset = props.gs ? Locale.gettext('after sunset', locale) : '';
  const hdate = props.hdate;
  const hdateStr = hdate.render(lg);
  const il = Boolean(query.i === 'on');
  const events = getEvents(hdate, il);
  const gm = dt.getMonth() + 1;
  const gd = dt.getDate();
  const hy = hdate.getFullYear();
  const hmonthName = hdate.getMonthName();
  const hmStr = hmonthArg[hmonthName] || hmonthName;
  const greg2heb = props.type === 'g2h';
  const gsStr = props.gs ? '&gs=on' : '';
  const ilStr = il ? '&i=on' : '';
  const hd = hdate.getDate();
  const canonical = greg2heb ?
    `gd=${gd}&gm=${gm}&gy=${gy}${gsStr}${ilStr}&g2h=1` :
    `hd=${hd}&hm=${hmStr}&hy=${hy}${ilStr}&h2g=1`;
  const firstDate = greg2heb ? dateStr : hdateStr;
  const firstSuffix = greg2heb ? afterSunset : '';
  return {
    message: props.message,
    noCache: Boolean(props.noCache),
    events,
    dateItems: makeDiasporaIsraelItems(ctx, hdate),
    hdateStr,
    gdateStr: d.format('MMMM D, ') + gyStr,
    canonical,
    // the page body styles firstSuffix ("after sunset") separately
    first: firstSuffix ? firstDate + ' ' + firstSuffix : firstDate,
    firstDate,
    firstSuffix,
    second: greg2heb ? hdateStr : dateStr,
    hebrew: gematriyaDate(hdate),
    hebrewNoNikkud: Locale.hebrewStripNikkud(hdate.renderGematriya()),
    gs: props.gs,
    d,
    gy,
    gm,
    gd,
    hdate,
    hy,
    hm: hdate.getMonth(),
    hmStr: hmonthName,
    hd: hd,
    hleap: hdate.isLeapYear(),
    il,
    locale,
    lg,
  };
}

function eventToItem(ctx, ev) {
  const lg = ctx.state.lg;
  const desc = renameChanukah(lg)(ev);
  const emoji = ev.chanukahDay ? '🕎' : ev.omer ? '' : ev.getEmoji() || '';
  const hyear = ev.getDate().getFullYear();
  const url = yearIsOutsideNarrowHebRange(hyear) ? undefined : ev.url();
  return {desc, emoji, url};
}

/**
 * @param {import('koa').Context} ctx
 * @param {HDate} hdate
 * @return {any}
 */
function makeDiasporaIsraelItems(ctx, hdate) {
  const diaspora = getEvents(hdate, false);
  const israel = getEvents(hdate, true);
  const both = diaspora.filter((a) => israel.find((b) => a.getDesc() === b.getDesc()));
  const diasporaOnly = diaspora.filter((ev) => !both.includes(ev));
  const bothIL = new Set(israel.filter((a) => diaspora.find((b) => a.getDesc() === b.getDesc())));
  const israelOnly = israel.filter((ev) => !bothIL.has(ev));
  return {
    both: both.map((ev) => eventToItem(ctx, ev)),
    diasporaOnly: diasporaOnly.map((ev) => eventToItem(ctx, ev)),
    israelOnly: israelOnly.map((ev) => eventToItem(ctx, ev)),
  };
}

/** @private */
class PseudoParshaEvent extends Event {
  /**
   * @param {Event} ev
   */
  constructor(ev) {
    super(ev.getDate(), 'Parashat ' + ev.basename(), ev.mask);
    this.ev = ev;
  }
  /** @return {string} */
  basename() {
    return this.ev.basename();
  }
  /** @return {string} */
  url() {
    return this.ev.url();
  }
  /**
   * @param {string} locale
   * @return {string}
   */
  render(locale) {
    return Locale.gettext('Parashat', locale) + ' ' + Locale.gettext(this.basename(), locale);
  }
}

/**
 * @param {HDate} hdate
 * @param {boolean} il
 * @return {Event[]}
 */
function getEvents(hdate, il) {
  // Matan Torah traditionally on 6 Sivan 2448
  if (hdate.abs() < -479441) {
    return [];
  }
  let events = calendar({
    start: hdate,
    end: hdate,
    il,
    yomKippurKatan: false,
    shabbatMevarchim: true,
    molad: true,
  });
  events = events.filter((ev) => ev.getDesc() !== hdesc.CHANUKAH_1_CANDLE);
  events = events.concat(getParshaEvents(hdate, il));
  events = events.concat(makeOmer(hdate));
  return events;
}

function getParshaEvents(hdate, il) {
  const saturday = hdate.onOrAfter(6);
  const hy = saturday.getFullYear();
  const sedra = getSedra(hy, il);
  const parsha = sedra.lookup(saturday);
  if (!parsha.chag) {
    const pe = new ParshaEvent(parsha);
    return [pe];
  }
  let hasFullKriyah = false;
  const readings = getLeyningOnDate(hdate, il, true);
  for (const reading of readings) {
    if (reading.fullkriyah && !reading.parshaNum) {
      hasFullKriyah = true;
    }
  }
  const mm = hdate.getMonth();
  const dd = hdate.getDate();
  let events = [];
  if (!hasFullKriyah) {
    if (mm === months.TISHREI && (dd > 2 && dd < 15)) {
      const simchatTorah = simchatTorahDate(hy, il);
      const pe = new ParshaEvent({
        hdate: simchatTorah,
        parsha: ['Vezot Haberakhah'],
        il,
      });
      events = events.concat(pe);
    } else {
      const satHolidays = getHolidaysOnDate(saturday, il) || [];
      for (const ev of satHolidays) {
        const pe = new PseudoParshaEvent(ev);
        events = events.concat(pe);
      }
    }
  }
  return events;
}

/**
 * @private
 * @param {HDate} hdate
 * @return {Event[]}
 */
function makeOmer(hdate) {
  const mm = hdate.getMonth();
  if (mm === months.NISAN || mm === months.IYYAR || mm === months.SIVAN) {
    const beginOmer = HDate.hebrew2abs(hdate.getFullYear(), months.NISAN, 16);
    const abs = hdate.abs();
    if (abs >= beginOmer && abs < (beginOmer + 49)) {
      const omer = abs - beginOmer + 1;
      return [new OmerEvent(hdate, omer)];
    }
  }
  return [];
}

/**
 * @param {import('koa').Context} ctx
 * @return {Object}
 */
function parseConverterQuery(ctx) {
  const query = ctx.request.query;
  if (!empty(query.start) && !empty(query.end)) {
    ctx.throw(400, RANGE_NOT_SUPPORTED);
  }
  if (isset(query.h2g) && query.strict === '1') {
    for (const param of ['hy', 'hm', 'hd']) {
      if (empty(query[param])) {
        ctx.throw(400, `Missing parameter '${param}' for conversion from Hebrew to Gregorian`);
      }
    }
  }
  if (isset(query.h2g)) {
    if (empty(query.ndays) && empty(query.hy) && empty(query.hm) && empty(query.hd)) {
      return g2h(ctx.state.now, false, true);
    }
    // ndays produced a date range (old cfg=json batch mode); reject before
    // validating hy/hm/hd so this message wins over a "missing param" 400.
    if (!empty(query.ndays)) {
      ctx.throw(400, RANGE_NOT_SUPPORTED);
    }
    // this will throw if the params are invalid
    const hdate = makeHebDate(query.hy, query.hm, query.hd);
    const dt = hdate.greg();
    const gy = dt.getFullYear();
    if (gy > 9999) {
      ctx.throw(400, `Gregorian year cannot be greater than 9999: ${gy}`);
    }
    return {type: 'h2g', dt, hdate, gs: false};
  }
  if (isset(query.g2h) && query.strict === '1') {
    if (isset(query.date)) {
      isoDateStringToDate(query.date); // throws if invalid
    } else {
      for (const param of ['gy', 'gm', 'gd']) {
        if (empty(query[param])) {
          ctx.throw(400, `Missing parameter '${param}' for conversion from Gregorian to Hebrew`);
        }
      }
    }
  }
  const gs = query.gs === 'on' || query.gs === '1';
  if (!empty(query.date)) {
    const dt = isoDateStringToDate(query.date);
    return g2h(dt, gs, false);
  } else if (empty(query.gy) && empty(query.gm) && empty(query.gd)) {
    return g2h(ctx.state.now, gs, true);
  } else {
    const dt = makeGregDate(query.gy, query.gm, query.gd);
    return g2h(dt, gs, false);
  }
}

/**
 * @private
 * @param {Date} dt
 * @param {boolean} gs
 * @param {boolean} noCache
 * @return {any}
 */
function g2h(dt, gs, noCache) {
  let hdate = new HDate(dt);
  if (gs) {
    hdate = hdate.next();
  }
  return {type: 'g2h', dt, hdate, gs, noCache};
}
