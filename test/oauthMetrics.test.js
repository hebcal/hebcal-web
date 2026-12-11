import {describe, it, expect, vi, beforeEach} from 'vitest';
import promClient from 'prom-client';

vi.mock('openid-client', async (importOriginal) => {
  const orig = await importOriginal();
  return {...orig, discovery: vi.fn()};
});

const oidc = await import('openid-client');
const {timeProviderCall, OAUTH_TIMEOUT_SEC} = await import('../src/oauthMetrics.js');
const {prefetchGoogleConfig, beginGoogleLogin} = await import('../src/oauthGoogle.js');
const {prefetchAppleConfig} = await import('../src/oauthApple.js');

/**
 * @param {string} provider
 * @param {string} op
 * @param {string} outcome
 * @return {Promise<number>}
 */
async function sampleCount(provider, op, outcome) {
  const metric = await promClient.register
      .getSingleMetric('oauth_provider_request_duration_seconds').get();
  const v = metric.values.find((x) => x.metricName.endsWith('_count') &&
    x.labels.provider === provider && x.labels.op === op &&
    x.labels.outcome === outcome);
  return v ? v.value : 0;
}

const googleIni = {
  'hebcal.google.oauth.client_id': 'id',
  'hebcal.google.oauth.client_secret': 'secret',
};

describe('timeProviderCall', () => {
  it('records successes and failures separately and passes results through', async () => {
    const ok0 = await sampleCount('test', 'token', 'ok');
    const err0 = await sampleCount('test', 'token', 'error');
    expect(await timeProviderCall('test', 'token', async () => 42)).toBe(42);
    await expect(timeProviderCall('test', 'token', async () => {
      throw new Error('boom');
    })).rejects.toThrow('boom');
    expect(await sampleCount('test', 'token', 'ok')).toBe(ok0 + 1);
    expect(await sampleCount('test', 'token', 'error')).toBe(err0 + 1);
  });
});

describe('OIDC discovery prefetch', () => {
  beforeEach(() => {
    vi.mocked(oidc.discovery).mockReset();
  });

  it('passes the provider timeout to discovery, caches, and retries after a failure', async () => {
    const logger = {warn: vi.fn()};
    vi.mocked(oidc.discovery).mockRejectedValueOnce(new Error('unreachable'));
    await prefetchGoogleConfig({iniConfig: googleIni, logger});
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(vi.mocked(oidc.discovery).mock.calls[0][4])
        .toEqual({timeout: OAUTH_TIMEOUT_SEC});
    expect(await sampleCount('google', 'discovery', 'error')).toBeGreaterThan(0);

    // The failure cleared the cache, so the next attempt fetches again and the
    // result is then reused by a login without another fetch.
    const config = new oidc.Configuration(
        {issuer: 'https://accounts.google.com',
          authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth'},
        'id', 'secret');
    vi.mocked(oidc.discovery).mockResolvedValueOnce(config);
    await prefetchGoogleConfig({iniConfig: googleIni, logger});
    expect(oidc.discovery).toHaveBeenCalledTimes(2);
    const ctx = {host: 'www.hebcal.com', protocol: 'https', iniConfig: googleIni};
    const {url} = await beginGoogleLogin(ctx);
    expect(url).toMatch(/^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
    expect(oidc.discovery).toHaveBeenCalledTimes(2);
  });

  it('never rejects for Apple either', async () => {
    const logger = {warn: vi.fn()};
    vi.mocked(oidc.discovery).mockRejectedValueOnce(new Error('unreachable'));
    await expect(prefetchAppleConfig({iniConfig: {}, logger})).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(vi.mocked(oidc.discovery).mock.calls[0][4])
        .toEqual({timeout: OAUTH_TIMEOUT_SEC});
  });
});
