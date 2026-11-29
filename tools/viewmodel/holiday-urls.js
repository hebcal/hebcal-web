// Prints /holidays/<name>[-<year>] URLs covering every holiday and the
// branches of holidayDetail.ejs: no year (next occurrence), past, current and
// future years, the <=1752 and <=1178 warnings, Israel vs Diaspora, and the
// 8-digit date form used by multi-occurrence holidays (Rosh Chodesh etc).
//
//   node tools/viewmodel/holiday-urls.js > /tmp/holiday-urls.txt
import {holidays} from '../../src/holidayCommon.js';

const years = ['', '-1100', '-1700', '-2020', '-2025', '-2026', '-2027', '-2090'];
for (const anchor of holidays.keys()) {
  for (const y of years) {
    console.log(`/holidays/${anchor}${y}`);
    console.log(`/holidays/${anchor}${y}?i=on`);
    console.log(`/holidays/${anchor}${y}?i=off`);
  }
}
// 8-digit date suffixes
for (const u of [
  'rosh-chodesh-adar-20270208', 'rosh-chodesh-kislev-20261111',
  'shabbat-mevarchim-chodesh-tevet-20261205', 'chanukah-20261204',
  'rosh-chodesh-tevet-20261210', 'asara-btevet-20261220', 'asara-btevet-20271209',
]) {
  console.log(`/holidays/${u}`);
}
