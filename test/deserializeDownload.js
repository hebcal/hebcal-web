import {abs2greg, isoDateString} from '@hebcal/hdate';
import DownloadProtoBuf from '../src/download_pb.cjs';
import {dailyLearningConfig, protocNameToMethodSuffix} from '../src/urlArgs.js';

/**
 * Protobuf `float` fields are 32-bit, so 19.8 decodes as 19.799999237060547.
 * Six significant digits is below float precision and turns it back into 19.8.
 * @param {number} num
 * @return {string}
 */
function floatToString(num) {
  return String(Number(num.toPrecision(6)));
}

/**
 * @param {string} data
 * @return {Object<string, string>}
 */
export function deserializeDownload(data) {
  const buff = Buffer.from(data, 'base64');
  const msg = DownloadProtoBuf.Download.deserializeBinary(buff);
  const q = {v: '1'};
  if (msg.getMajor()) q.maj = 'on';
  if (msg.getMinor()) q.min = 'on';
  if (msg.getRoshchodesh()) q.nx = 'on';
  if (msg.getModern()) q.mod = 'on';
  if (msg.getMinorfast()) q.mf = 'on';
  if (msg.getSpecialshabbat()) q.ss = 'on';
  if (msg.getIsrael()) q.i = 'on';
  q.M = msg.getHavdalahtzeit() ? 'on' : 'off';
  if (q.M === 'off') {
    q.m = msg.getHavdalahmins();
  }
  const tzeit = msg.getTzeit();
  if (tzeit !== 0) {
    q.td = String(tzeit);
  }
  const fastStartDeg = msg.getFaststartdeg();
  if (fastStartDeg !== 0) q.fsd = floatToString(fastStartDeg);
  const fastStartMins = msg.getFaststartmins();
  if (fastStartMins !== 0) q.fsm = String(fastStartMins);
  const fastEndDeg = msg.getFastenddeg();
  if (fastEndDeg !== 0) q.fed = floatToString(fastEndDeg);
  const fastEndMins = msg.getFastendmins();
  if (fastEndMins !== 0) q.fem = String(fastEndMins);
  const tishaBavEndDeg = msg.getTishabavenddeg();
  if (tishaBavEndDeg !== 0) q.tbed = floatToString(tishaBavEndDeg);
  const tishaBavEndMins = msg.getTishabavendmins();
  if (tishaBavEndMins !== 0) q.tbem = String(tishaBavEndMins);
  q.yt = msg.getIshebrewyear() ? 'H' : 'G';
  if (msg.getCandlelighting()) q.c = 'on';
  q.geonameid = msg.getGeonameid() || undefined;
  if (msg.getYearnow()) {
    q.year = 'now';
  } else {
    const year = msg.getYear();
    if (year) q.year = year;
  }
  q.lg = msg.getLocale() || 's';
  q.b = msg.hasCandlelightingmins() ? msg.getCandlelightingmins() : undefined;
  q.emoji = msg.getEmoji() ? '1' : undefined;
  q.euro = msg.getEuro() ? '1' : undefined;
  switch (msg.getHour12()) {
    case 1:
      q.h12 = '1';
      break;
    case 2:
      q.h12 = '0';
      break;
    default:
      // don't set q.h12
      break;
  }
  q.subscribe = msg.getSubscribe() ? '1' : undefined;
  q.ny = msg.getNumyears() || undefined;
  q.zip = msg.getZip() || undefined;
  if (msg.getOmer()) q.o = 'on';
  if (msg.getAddaltdates()) q.d = 'on';
  if (msg.getAddaltdatesforevents()) q.D = 'on';
  if (msg.getYomkippurkatan()) q.ykk = 'on';
  for (const {queryParam, protocName} of dailyLearningConfig) {
    const suffix = protocNameToMethodSuffix(protocName);
    if (msg[`get${suffix}`]()) q[queryParam] = 'on';
  }
  if (msg.getUseelevation()) q.ue = 'on';
  if (msg.getYizkor()) q.yzkr = 'on';
  if (msg.getShabbatmevarchim()) q.mvch = 'on';
  q.mm = String(msg.getMonthmode());
  if (msg.getYomtovonly()) q.yto = 'on';
  q.month = msg.getMonth() || undefined;
  if (msg.getGeopos()) {
    q.latitude = msg.hasOldLatitude() ? msg.getOldLatitude() : msg.getLatitude();
    q.longitude = msg.hasOldLongitude() ? msg.getOldLongitude() : msg.getLongitude();
    const elev = msg.getElev();
    if (elev > 0) {
      q.elev = elev;
    }
    q['city-typeahead'] = msg.getCityname() || undefined;
    q.geo = 'pos';
  }
  q.tzid = msg.getTzid() || undefined;
  if (msg.hasStartStr()) {
    q.start = msg.getStartStr();
  } else if (msg.hasStartRd()) {
    q.start = isoDateString(abs2greg(msg.getStartRd()));
  } else {
    const secs = msg.getStart();
    if (secs !== 0) {
      q.start = new Date(secs*1000).toISOString().substring(0, 10);
    }
  }
  if (msg.hasEndStr()) {
    q.end = msg.getEndStr();
  } else if (msg.hasEndRd()) {
    q.end = isoDateString(abs2greg(msg.getEndRd()));
  } else {
    const secs = msg.getEnd();
    if (secs !== 0) {
      q.end = new Date(secs*1000).toISOString().substring(0, 10);
    }
  }
  return q;
}
