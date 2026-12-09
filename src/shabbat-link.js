import {setDefautLangTz} from './defaultLangTz.js';
import {empty} from './empty.js';
import {langNames} from './lang.js';
import {makeGeoUrlArgs2, processCookieAndQuery} from './urlArgs.js';

export async function shabbatJsLink(ctx) {
  const q0 = await setDefautLangTz(ctx);
  const location0 = ctx.state.location;
  // New York is the default only when neither query, cookie nor GeoIP gave a location
  const defaults = location0 ? {M: 'on'} : {geonameid: '281184', M: 'on'};
  const q = processCookieAndQuery(undefined, defaults, q0);
  const location = location0 || ctx.db.lookupLegacyCity('New York');
  if (location0 && empty(q.zip) && empty(q.geonameid) && location0.getGeoId?.()) {
    q.geonameid = String(location0.getGeoId());
  }
  const geoUrlArgs = makeGeoUrlArgs2(q, location);
  await ctx.render('link', {
    q, geoUrlArgs,
    locationName: location.getName(),
    title: 'Embed Shabbat candle-lighting times in your website - Hebcal',
    langNames,
  });
}
