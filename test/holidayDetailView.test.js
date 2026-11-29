import {describe, it, expect, vi, afterEach} from 'vitest';
import '@hebcal/locales';
import {makeHolidayDetailView} from '../src/holidayDetail.js';

// The view model is the whole contract between holidayDetail.js and
// views/holidayDetail.ejs. These snapshots are plain JSON, so a change in
// what the page shows reads as a small, reviewable JSON diff, and the same
// files could feed a Go html/template port and be diffed against its output.
// Regenerate with: npx vitest run test/holidayDetailView.test.js -u

const NOW = new Date('2026-11-29T12:00:00Z');

const cases = [
  // Chanukah candle table, Rosh Chodesh Tevet readings, prev/next links
  ['chanukah-2026', {holiday: 'Chanukah', year: 2026, dateSuffix: '2026', il: false}],
  // Shalosh Regalim day table, Israel schedule, Hebrew-date plural heading
  ['pesach-2027-il', {holiday: 'Pesach', year: 2027, dateSuffix: '2027', il: true}],
  // No year in the URL: next occurrence, megillah readings, Article JSON-LD
  ['purim', {holiday: 'Purim', il: false}],
  // Pre-1752 warning, noindex, no structured data
  ['asara-btevet-1700', {holiday: 'Asara B\'Tevet', year: 1700, dateSuffix: '1700', il: false}],
];

/**
 * @param {Object} params
 * @return {Promise<Object>}
 */
function makeView(params) {
  return makeHolidayDetailView({
    year: null, dateSuffix: undefined, rpath: '/holidays/x', now: NOW, ...params,
  });
}

describe('makeHolidayDetailView', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(cases)('%s matches its JSON snapshot', async (name, params) => {
    const view = await makeView(params);
    await expect(JSON.stringify(view, null, 2) + '\n')
        .toMatchFileSnapshot(`./__snapshots__/holidayDetailView/${name}.json`);
  });

  it.each(cases)('%s is plain JSON data (no dayjs, HDate, Event or undefined)',
      async (name, params) => {
        const view = await makeView(params);
        expect(JSON.parse(JSON.stringify(view))).toStrictEqual(view);
      });

  it('depends only on the `now` it is given, not on the system clock', async () => {
    vi.useFakeTimers({toFake: ['Date']});
    vi.setSystemTime(new Date('2019-03-01T00:00:00Z'));
    const a = await makeView({holiday: 'Chanukah', il: false});
    vi.setSystemTime(new Date('2031-09-15T00:00:00Z'));
    const b = await makeView({holiday: 'Chanukah', il: false});
    expect(a).toStrictEqual(b);
  });

  it('returns null when the holiday does not occur in that year', async () => {
    // Purim Meshulash falls only in some years
    expect(await makeView({holiday: 'Purim Meshulash', year: 2026, dateSuffix: '2026'}))
        .toBe(null);
  });
});
