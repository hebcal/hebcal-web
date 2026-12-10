import {insertHebDate, hebrewToday, isLeapYear} from './hdateEmbed.js';
import {gematriya} from '@hebcal/hdate/dist/esm/gematriya';

const ADAR_I = 12;
const monthNames = [
  '',
  'ניסן',
  'אייר',
  'סיון',
  'תמוז',
  'אב',
  'אלול',
  'תשרי',
  'חשון',
  'כסלו',
  'טבת',
  'שבט',
  'אדר',
  'אדר ב׳',
];
const hd = hebrewToday();
const monthName = hd.mm === ADAR_I && isLeapYear(hd.yy) ? 'אדר א׳' : monthNames[hd.mm];
const str = gematriya(hd.dd) + ' ' + monthName + ' ' + gematriya(hd.yy);
insertHebDate(str);
