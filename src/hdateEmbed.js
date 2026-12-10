/**
 * Shared by the src/hdate-*.js embeddable widgets (served at /etc/hdate-*.js).
 *
 * Inserts the Hebrew date string into the embedding page without using
 * `document.write()`, so the `<script>` tag may be loaded with `async` or
 * `defer`, or injected dynamically after the page has loaded.
 *
 * - If the `<script>` tag has a `data-target="some-id"` attribute and an
 *   element with that id exists, the element's text is replaced with the date.
 * - Otherwise the date is inserted as a text node immediately before the
 *   `<script>` tag, which matches where `document.write()` used to put it.
 * - If the target element hasn't been parsed yet (e.g. an `async` script in
 *   `<head>`), insertion waits until `DOMContentLoaded`.
 *
 * `document.currentScript` is only set while a classic script is first
 * executing, so this must be called synchronously at the top level of the
 * bundle (not from a callback or a module script).
 * @param {string} str
 */
export function insertHebDate(str) {
  const s = document.currentScript;
  const id = s && s.getAttribute('data-target');
  const insert = () => {
    const t = id && document.getElementById(id);
    if (t) {
      t.textContent = str;
    } else if (s && s.parentNode) {
      s.parentNode.insertBefore(document.createTextNode(str), s);
    }
  };
  if (id && !document.getElementById(id) && document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', insert);
  } else {
    insert();
  }
}

/*
 * Minimal Hebrew calendar math for the embeddable widgets, adapted from
 * @hebcal/hdate (GPLv2 or later). Deliberately duplicated so the client
 * bundles skip hdate's elapsed-days cache (an Int32Array) and its argument
 * checks: the only input here is today's date.
 */

const EPOCH = -1373428;
// Avg year length in the cycle (19 solar years with 235 lunar months)
const AVG_HEBYEAR_DAYS = 365.24682220597794;
// Days in each month, 1=NISAN .. 13=ADAR_II; 0 = depends on the year
const DAYS_IN_MONTH = [0, 30, 29, 30, 29, 30, 29, 30, 0, 0, 29, 30, 0, 29];

/**
 * @param {number} year Hebrew year
 * @return {boolean}
 */
export function isLeapYear(year) {
  return (1 + year * 7) % 19 < 7;
}

/**
 * R.D. of Rosh Hashana (1 Tishrei) of the Hebrew year
 * @param {number} year
 * @return {number}
 */
function newYear(year) {
  const prevYear = year - 1;
  const mElapsed =
    235 * Math.floor(prevYear / 19) +
    12 * (prevYear % 19) +
    Math.floor(((prevYear % 19) * 7 + 1) / 19);
  const pElapsed = 204 + 793 * (mElapsed % 1080);
  const hElapsed =
    5 + 12 * mElapsed + 793 * Math.floor(mElapsed / 1080) + Math.floor(pElapsed / 1080);
  const parts = (pElapsed % 1080) + 1080 * (hElapsed % 24);
  let day = 1 + 29 * mElapsed + Math.floor(hElapsed / 24);
  if (
    parts >= 19440 ||
    (day % 7 === 2 && parts >= 9924 && !isLeapYear(year)) ||
    (day % 7 === 1 && parts >= 16789 && isLeapYear(prevYear))
  ) {
    day++;
  }
  const dow = day % 7;
  if (dow === 0 || dow === 3 || dow === 5) {
    day++;
  }
  return EPOCH + day;
}

/**
 * Converts R.D. days to a Hebrew date
 * @param {number} abs R.D. (Rata Die) day number
 * @return {{yy: number, mm: number, dd: number}}
 */
export function abs2hebrew(abs) {
  let year = Math.floor((abs - EPOCH) / AVG_HEBYEAR_DAYS);
  let next = newYear(year);
  let start;
  do {
    start = next;
    next = newYear(++year);
  } while (next <= abs);
  year--;
  const yearLen = next - start;
  const lastMonth = isLeapYear(year) ? 13 : 12;
  let day = abs - start + 1;
  let month = 7; // TISHREI
  for (;;) {
    let len = DAYS_IN_MONTH[month];
    if (len === 0) {
      if (month === 8) {
        len = yearLen % 10 === 5 ? 30 : 29; // CHESHVAN
      } else if (month === 9) {
        len = yearLen % 10 === 3 ? 29 : 30; // KISLEV
      } else {
        len = lastMonth === 13 ? 30 : 29; // ADAR_I
      }
    }
    if (day <= len) {
      return {yy: year, mm: month, dd: day};
    }
    day -= len;
    month = month === lastMonth ? 1 : month + 1;
  }
}

/**
 * Converts a Gregorian date (local time) to R.D. days
 * @param {Date} dt
 * @return {number}
 */
export function greg2abs(dt) {
  const year = dt.getFullYear();
  const month = dt.getMonth() + 1;
  const py = year - 1;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return (
    365 * py +
    Math.floor(py / 4) -
    Math.floor(py / 100) +
    Math.floor(py / 400) +
    Math.floor((367 * month - 362) / 12) +
    (month <= 2 ? 0 : leap ? -1 : -2) +
    dt.getDate()
  );
}

/**
 * Today's Hebrew date, rolling over to the next day after 8pm local time
 * @return {{yy: number, mm: number, dd: number}}
 */
export function hebrewToday() {
  const dt = new Date();
  return abs2hebrew(greg2abs(dt) + (dt.getHours() > 19 ? 1 : 0));
}
