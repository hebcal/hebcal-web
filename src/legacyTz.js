/**
 * Hours west of UTC to time zone, for legacy `dst=usa` URLs.
 * Uses the Zip-Codes.com convention, where 13-16 are Pacific islands
 * west of the date line.
 */
const usaTzids = {
  '0': 'UTC',
  '4': 'America/Puerto_Rico',
  '5': 'America/New_York',
  '6': 'America/Chicago',
  '7': 'America/Denver',
  '8': 'America/Los_Angeles',
  '9': 'America/Anchorage',
  '10': 'Pacific/Honolulu',
  '11': 'Pacific/Pago_Pago',
  '13': 'Pacific/Funafuti',
  '14': 'Pacific/Guam',
  '15': 'Pacific/Palau',
  '16': 'Pacific/Chuuk',
};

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
      return usaTzids[String(offset * -1)];
    default:
      return undefined;
  }
}
