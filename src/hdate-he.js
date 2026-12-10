import {insertHebDate, hebrewToday} from './hdateEmbed.js';
import {gematriyaDate0} from './gematriyaDate.js';
const hd = hebrewToday();
insertHebDate(gematriyaDate0(hd.yy, hd.mm, hd.dd));
