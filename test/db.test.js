import {describe, expect, it} from 'vitest';
import {mysqlSslOptions} from '../src/db.js';

describe('mysqlSslOptions', () => {
  it.each([undefined, '', 'false', false])('%s means no TLS', value => {
    expect(mysqlSslOptions(value)).toBeUndefined();
  });

  it('skip-verify encrypts without checking the certificate', () => {
    expect(mysqlSslOptions('skip-verify')).toEqual({rejectUnauthorized: false});
  });

  it.each(['true', true])('%s checks the certificate and host name', value => {
    expect(mysqlSslOptions(value)).toEqual({rejectUnauthorized: true, verifyIdentity: true});
  });

  it.each(['preferred', 'skip_verify'])('rejects %s', value => {
    expect(() => mysqlSslOptions(value)).toThrow('Unsupported hebcal.mysql.tls');
  });
});
