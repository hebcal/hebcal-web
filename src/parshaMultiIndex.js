import {ParshaEvent, parshiot} from '@hebcal/core';
import {HDate} from '@hebcal/hdate';
import {parshaYear} from '@hebcal/core/dist/esm/parshaYear';
import {getLeyningForParshaHaShavua} from '@hebcal/leyning';
import {parshaByBook, torahBookNames, VEZOT_HABERAKHAH} from './parshaCommon.js';
import {getDefaultHebrewYear, simchatTorahDate, yearIsOutsideNarrowHebRange} from './dateUtil.js';
import {checkFreshETag} from './etag.js';
import {CACHE_CONTROL_30DAYS} from './cacheControl.js';
import dayjs from 'dayjs';

export async function parshaMultiYearIndex(ctx) {
  const dt = new Date();
  const hd = new HDate(dt);
  const todayHebYear = hd.getFullYear();
  const q = ctx.request.query;
  const hyear0 = Number.parseInt(q?.year, 10);
  const hyear = hyear0 || getDefaultHebrewYear(hd);
  if (yearIsOutsideNarrowHebRange(hyear)) {
    ctx.throw(410, 'Hebrew year must be in range 5513-6260');
  }
  ctx.set('Cache-Control', CACHE_CONTROL_30DAYS);
  if (checkFreshETag(ctx, q, {hyear})) {
    return;
  }
  const il = q.i === 'on';
  const byParsha = new Map();
  for (const parshaName of parshiot) {
    byParsha.set(parshaName, new Map());
  }
  for (let yr = hyear - 1; yr <= hyear + 4; yr++) {
    const events = parshaYear(yr, il);
    const pe = new ParshaEvent({
      hdate: simchatTorahDate(yr, il),
      parsha: [VEZOT_HABERAKHAH],
      il,
    });
    events.push(pe);
    for (const ev of events) {
      const reading = getLeyningForParshaHaShavua(ev, il);
      const d = dayjs(ev.greg());
      const item = {ev, reading, d};
      const parsha = ev.p.parsha;
      // either 1- or 2-element array
      for (const parshaName of parsha) {
        const map = byParsha.get(parshaName);
        const prev = map.get(yr);
        if (prev) {
          prev.push(item);
        } else {
          map.set(yr, [item]);
        }
      }
    }
  }
  const canonical = new URL('https://www.hebcal.com/sedrot/grid');
  const inverse = new URL(canonical);
  const yearOverride = Boolean(hyear0);
  if (il) {
    canonical.searchParams.set('i', 'on');
  } else {
    inverse.searchParams.set('i', 'on');
  }
  if (yearOverride) {
    canonical.searchParams.set('year', hyear0);
    inverse.searchParams.set('year', hyear0);
  }
  const prev = new URL(canonical);
  prev.searchParams.set('year', hyear - 5);
  const next = new URL(canonical);
  next.searchParams.set('year', hyear + 5);
  const noIndex = hyear < todayHebYear - 20 || hyear > todayHebYear + 100;
  await ctx.render('parsha-multi-year-index', {
    il,
    hyear,
    parshaByBook,
    torahBookNames,
    byParsha,
    yearOverride,
    canonical,
    inverse,
    todayHebYear,
    noIndex,
    prev: prev.href,
    next: next.href,
  });
}
