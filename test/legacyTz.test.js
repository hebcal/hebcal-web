import {describe, it, expect} from 'vitest';
import {legacyTzToTzid} from '../src/legacyTz.js';
import {getLocationFromQuery} from '../src/location.js';

describe('legacyTzToTzid', () => {
  it.each([
    ['0', 'none', 'UTC'],
    ['-5', 'none', 'Etc/GMT-5'],
    ['3', 'none', 'Etc/GMT+3'],
    ['2', 'israel', 'Asia/Jerusalem'],
    ['3', 'israel', undefined],
    ['-2', 'eu', 'Atlantic/Cape_Verde'],
    ['0', 'eu', 'Europe/London'],
    ['1', 'eu', 'Europe/Paris'],
    ['2', 'eu', 'Europe/Athens'],
    ['5', 'eu', undefined],
    ['0', 'usa', 'UTC'],
    ['-5', 'usa', 'America/New_York'],
    ['-8', 'usa', 'America/Los_Angeles'],
    ['-10', 'usa', 'Pacific/Honolulu'],
    ['5', 'usa', undefined],
    ['-5', 'bogus', undefined],
  ])('tz=%s dst=%s -> %s', (tz, dst, expected) => {
    expect(legacyTzToTzid(tz, dst)).toBe(expected);
  });
});

describe('getLocationFromQuery with legacy tz= and dst=', () => {
  const chicago = {
    geo: 'pos', ladeg: '41', lamin: '51', ladir: 'n', lodeg: '87', lomin: '39', lodir: 'w',
  };

  it('uses tz and dst rather than guessing from the coordinates', () => {
    const query = {...chicago, tz: '-5', dst: 'usa'};
    expect(getLocationFromQuery(null, query).getTzid()).toBe('America/New_York');
    expect(query.tzid).toBe('America/New_York');
  });

  it('falls back to the coordinates when tz and dst do not match a zone', () => {
    const query = {...chicago, tz: '5', dst: 'usa'};
    expect(getLocationFromQuery(null, query).getTzid()).toBe('America/Chicago');
  });
});
