import promClient from 'prom-client';

/**
 * Shared plumbing for the outbound HTTPS calls that "Sign in with Google",
 * "Sign in with Apple" and "Sign in with Microsoft" make: the OpenID discovery fetch and the token exchange.
 *
 * These calls are why the login callbacks are slow (typically 150-250ms, all
 * spent waiting on the provider) while everything else under /login renders in
 * a couple of milliseconds. Timing them separately from
 * `http_request_duration_seconds` tells "the provider is slow" apart from "we
 * are slow".
 */

/**
 * Timeout, in seconds, for every request to an OAuth provider. openid-client
 * defaults to 30s, far past the 8s `useTimeout()` budget: a hung provider would
 * get a 503 from us while the request kept running. Failing at 5s instead lands
 * in the callback's "please try again" path.
 */
export const OAUTH_TIMEOUT_SEC = 5;

const providerRequestDuration = new promClient.Histogram({
  name: 'oauth_provider_request_duration_seconds',
  help: 'Latency of outbound requests to an OAuth provider, by provider and operation',
  labelNames: ['provider', 'op', 'outcome'],
  buckets: [0.05, 0.1, 0.15, 0.25, 0.5, 1, 2.5, 5, 10],
});

/**
 * Run one outbound provider call and record its latency.
 * @template T
 * @param {string} provider 'google', 'apple' or 'microsoft'
 * @param {string} op 'discovery' or 'token'
 * @param {() => Promise<T>} fn
 * @return {Promise<T>}
 */
export async function timeProviderCall(provider, op, fn) {
  const end = providerRequestDuration.startTimer({provider, op});
  try {
    const result = await fn();
    end({outcome: 'ok'});
    return result;
  } catch (err) {
    end({outcome: 'error'});
    throw err;
  }
}
