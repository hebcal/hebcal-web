import {describe, it, expect} from 'vitest';
import {
  MSA_TENANT_ID,
  isMicrosoftLoginConfigured,
  isMicrosoftEmailVerified,
  microsoftIssuer,
  microsoftProfile,
  microsoftRedirectUri,
} from '../src/oauthMicrosoft.js';

const creds = {
  'hebcal.microsoft.oauth.client_id': '00000000-0000-0000-0000-000000000000',
  'hebcal.microsoft.oauth.client_secret': 'test-secret',
};

const WORK_TENANT = '72f988bf-86f1-41af-91ab-2d7cd011db47';

describe('isMicrosoftLoginConfigured', () => {
  it('is enabled when client id and secret are present', () => {
    expect(isMicrosoftLoginConfigured({...creds})).toBe(true);
  });

  it('is disabled when either credential is missing', () => {
    expect(isMicrosoftLoginConfigured({})).toBe(false);
    for (const k of Object.keys(creds)) {
      const partial = {...creds};
      delete partial[k];
      expect(isMicrosoftLoginConfigured(partial)).toBe(false);
    }
  });

  it('is disabled by the kill switch', () => {
    for (const v of ['1', 'true', 'yes', 'on', ' On ']) {
      expect(isMicrosoftLoginConfigured({...creds, 'hebcal.microsoft.oauth.disabled': v})).toBe(false);
    }
    for (const v of ['', '0', 'false', 'off']) {
      expect(isMicrosoftLoginConfigured({...creds, 'hebcal.microsoft.oauth.disabled': v})).toBe(true);
    }
  });
});

describe('microsoftIssuer', () => {
  it('defaults to the common (personal + work/school) authority', () => {
    expect(microsoftIssuer({}).href).toBe('https://login.microsoftonline.com/common/v2.0');
  });

  it('honours a configured tenant', () => {
    expect(microsoftIssuer({'hebcal.microsoft.oauth.tenant': 'consumers'}).href)
        .toBe('https://login.microsoftonline.com/consumers/v2.0');
  });

  it('rejects a tenant that could alter the URL', () => {
    expect(() => microsoftIssuer({'hebcal.microsoft.oauth.tenant': '../evil'})).toThrow();
  });
});

describe('microsoftRedirectUri', () => {
  const ctx = (host) => ({host, protocol: 'http', iniConfig: {}});
  it('uses the request host for loopback dev servers', () => {
    expect(microsoftRedirectUri(ctx('localhost:8080')))
        .toBe('http://localhost:8080/login/microsoft/callback');
  });
  it('ignores a non-loopback Host header', () => {
    expect(microsoftRedirectUri(ctx('evil.example')))
        .toBe('https://www.hebcal.com/login/microsoft/callback');
  });
});

describe('microsoftProfile email verification', () => {
  it('trusts the email of a personal Microsoft account', () => {
    const p = microsoftProfile({
      sub: 's1', tid: MSA_TENANT_ID, email: 'me@outlook.com', name: 'Me',
    });
    expect(p).toEqual({sub: 's1', email: 'me@outlook.com', emailVerified: true, name: 'Me'});
  });

  it('falls back to preferred_username for a personal account with no email claim', () => {
    const p = microsoftProfile({sub: 's1', tid: MSA_TENANT_ID, preferred_username: 'me@live.com'});
    expect(p.email).toBe('me@live.com');
    expect(p.emailVerified).toBe(true);
  });

  it('does NOT trust a work/school tenant email without xms_edov', () => {
    // An Entra admin can set any user's mail attribute, e.g. to someone
    // else's gmail address; merging on it would hand over that account.
    const p = microsoftProfile({sub: 's2', tid: WORK_TENANT, email: 'victim@gmail.com'});
    expect(p.email).toBe('victim@gmail.com');
    expect(p.emailVerified).toBe(false);
  });

  it('never uses a work/school UPN as an email', () => {
    const p = microsoftProfile({sub: 's2', tid: WORK_TENANT, preferred_username: 'someone@contoso.com'});
    expect(p.email).toBe('');
    expect(p.emailVerified).toBe(false);
  });

  it('trusts a work/school email when xms_edov is true', () => {
    for (const v of [true, 1, 'true', '1']) {
      expect(isMicrosoftEmailVerified({tid: WORK_TENANT, xms_edov: v})).toBe(true);
    }
    for (const v of [false, 0, 'false', undefined]) {
      expect(isMicrosoftEmailVerified({tid: WORK_TENANT, xms_edov: v})).toBe(false);
    }
  });

  it('requires a subject', () => {
    expect(() => microsoftProfile({tid: MSA_TENANT_ID, email: 'a@b.c'})).toThrow();
  });
});
