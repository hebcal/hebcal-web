import {insertHebDate, hebrewToday, isLeapYear} from './hdateEmbed.js';
const monthNames = [
  '',
  'Nisan',
  'Iyyar',
  'Sivan',
  'Tamuz',
  'Av',
  'Elul',
  'Tishrei',
  'Cheshvan',
  'Kislev',
  'Tevet',
  'Sh\'vat',
  'Adar',
  'Adar II',
];
function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
const hd = hebrewToday();
const mname = hd.mm === 12 && isLeapYear(hd.yy) ? 'Adar I' : monthNames[hd.mm];
const dateStr = ordinal(hd.dd) + ' of ' + mname + ', ' + hd.yy;
insertHebDate(dateStr);
