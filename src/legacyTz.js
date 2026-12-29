import {ZIPCODES_TZ_MAP} from '@hebcal/geo-sqlite';

const euTzids = {
  '-2': 'Atlantic/Cape_Verde',
  '-1': 'Atlantic/Azores',
  '0': 'Europe/London',
  '1': 'Europe/Paris',
  '2': 'Europe/Athens',
};

/**
 * Converts the `tz=` and `dst=` parameters of very old hebcal.com URLs to
 * an Olson time zone ID. Copied from `Location.legacyTzToTzid()`, which is
 * being removed from @hebcal/core; results are deliberately identical.
 * @param {string|number} tz GMT offset in hours
 * @param {string} dst 'none', 'eu', 'usa', or 'israel'
 * @return {string|undefined} undefined if there is no matching time zone
 */
export function legacyTzToTzid(tz, dst) {
  const offset = Number(tz);
  switch (dst) {
    case 'none':
      if (offset === 0) {
        return 'UTC';
      }
      return `Etc/GMT${offset > 0 ? '+' : ''}${offset}`;
    case 'israel':
      return offset === 2 ? 'Asia/Jerusalem' : undefined;
    case 'eu':
      return euTzids[String(offset)];
    case 'usa':
      // keyed by hours west of UTC
      return ZIPCODES_TZ_MAP[offset * -1];
    default:
      return undefined;
  }
}
