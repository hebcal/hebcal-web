import * as oidc from 'openid-client';
import {OAUTH_TIMEOUT_SEC, timeProviderCall} from './oauthMetrics.js';

/**
 * "Sign in with Microsoft" using OpenID Connect against the Microsoft identity
 * platform v2.0 endpoint (Authorization Code flow with PKCE). The shape mirrors
 * oauthGoogle.js -- a static client secret, a GET callback with the response in
 * the query string -- with two Microsoft-specific twists:
 *
 *  1. **Multi-tenant issuer.** The `common` endpoint serves personal Microsoft
 *     accounts (outlook.com, hotmail.com, live.com, ...) *and* every work or
 *     school (Entra ID) tenant. Its discovery document advertises the issuer
 *     as the template `https://login.microsoftonline.com/{tenantid}/v2.0`.
 *     openid-client recognises login.microsoftonline.com and validates each ID
 *     token's `iss` against that template with the token's own `tid` filled
 *     in, so nothing special is needed here beyond using the right URL.
 *  2. **There is no `email_verified` claim**, and in a work/school tenant the
 *     `email` claim is an attribute an administrator can set to anything (the
 *     "nOAuth" account-takeover pattern). {@link isMicrosoftEmailVerified}
 *     only vouches for an address when Microsoft does: always for a personal
 *     Microsoft account, and for a work/school account only when the optional
 *     `xms_edov` ("email domain owner verified") claim is true. Anything else
 *     still signs in, but userAccount.js will not merge it into an existing
 *     account by email.
 *
 * Configuration comes from the INI (`hebcal.microsoft.oauth.*`). The OpenID
 * discovery document is fetched once and cached for the life of the process
 * -- at startup, via {@link prefetchMicrosoftConfig}.
 */

const SCOPE = 'openid email profile';

/**
 * The fixed tenant id that every personal Microsoft account's ID token
 * carries in `tid`. Microsoft owns and verifies these accounts' addresses.
 */
export const MSA_TENANT_ID = '9188040d-6c67-4c5b-b112-36a304b66dad';

/** @type {Promise<oidc.Configuration>|null} */
let configPromise = null;

/**
 * Whether Microsoft login is enabled on this host. Enabled by default when a
 * client id + secret are configured; an explicit
 * `hebcal.microsoft.oauth.disabled` flag (1/true/yes/on) is a kill switch.
 * @param {Object<string,string>} iniConfig
 * @return {boolean}
 */
export function isMicrosoftLoginConfigured(iniConfig) {
  const disabled = String(iniConfig['hebcal.microsoft.oauth.disabled'] ?? '').trim();
  if (/^(1|true|yes|on)$/i.test(disabled)) {
    return false;
  }
  return Boolean(
      iniConfig['hebcal.microsoft.oauth.client_id'] &&
      iniConfig['hebcal.microsoft.oauth.client_secret'],
  );
}

/**
 * The authority to discover. `common` (the default) accepts both personal and
 * work/school accounts and must match the app registration's "Supported
 * account types". `consumers` restricts sign-in to personal accounts.
 * @param {Object<string,string>} iniConfig
 * @return {URL}
 */
export function microsoftIssuer(iniConfig) {
  const tenant = String(iniConfig['hebcal.microsoft.oauth.tenant'] || 'common').trim();
  if (!/^[A-Za-z0-9.-]+$/.test(tenant)) {
    throw new Error(`Invalid hebcal.microsoft.oauth.tenant: ${tenant}`);
  }
  return new URL(`https://login.microsoftonline.com/${tenant}/v2.0`);
}

/**
 * Same rules as googleRedirectUri(): loopback hosts redirect to themselves (so
 * a dev server works once `http://localhost:8080/login/microsoft/callback` is
 * registered), everything else uses the configured value.
 * @param {import('koa').Context} ctx
 * @return {string}
 */
export function microsoftRedirectUri(ctx) {
  const host = ctx.host || '';
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) {
    return `${ctx.protocol}://${host}/login/microsoft/callback`;
  }
  return ctx.iniConfig['hebcal.microsoft.oauth.redirect_uri'] ||
    'https://www.hebcal.com/login/microsoft/callback';
}

/**
 * @param {import('koa').Context} ctx
 * @return {Promise<oidc.Configuration>}
 */
function getConfig(ctx) {
  if (configPromise === null) {
    const clientId = ctx.iniConfig['hebcal.microsoft.oauth.client_id'];
    const clientSecret = ctx.iniConfig['hebcal.microsoft.oauth.client_secret'];
    configPromise = timeProviderCall('microsoft', 'discovery', () =>
      oidc.discovery(microsoftIssuer(ctx.iniConfig), clientId, clientSecret,
          undefined, {timeout: OAUTH_TIMEOUT_SEC}))
        .catch((err) => {
          configPromise = null; // allow retry on the next request
          throw err;
        });
  }
  return configPromise;
}

/**
 * Fetch and cache the discovery document at startup. A failure is only
 * logged: the next login simply retries.
 * @param {import('koa').Context} ctx the app's context (`app.context`)
 * @return {Promise<void>}
 */
export async function prefetchMicrosoftConfig(ctx) {
  try {
    await getConfig(ctx);
  } catch (err) {
    ctx.logger.warn(err, 'Microsoft OIDC discovery prefetch failed');
  }
}

/**
 * Begin a login: generate PKCE/state/nonce and return the authorization URL
 * plus the transaction secrets to stash for the callback.
 * @param {import('koa').Context} ctx
 * @return {Promise<{url: string, txn: {code_verifier: string, state: string, nonce: string, redirect_uri: string}}>}
 */
export async function beginMicrosoftLogin(ctx) {
  const config = await getConfig(ctx);
  const code_verifier = oidc.randomPKCECodeVerifier();
  const code_challenge = await oidc.calculatePKCECodeChallenge(code_verifier);
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  const redirect_uri = microsoftRedirectUri(ctx);
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri,
    scope: SCOPE,
    response_mode: 'query',
    code_challenge,
    code_challenge_method: 'S256',
    state,
    nonce,
    // Show the account picker rather than silently reusing whichever
    // Microsoft account happens to be signed in to the browser.
    prompt: 'select_account',
  });
  return {url: url.href, txn: {code_verifier, state, nonce, redirect_uri}};
}

/**
 * Whether Microsoft vouches for the `email` claim. See point 2 at the top of
 * this file.
 * @param {Object<string,any>} claims verified ID token claims
 * @return {boolean}
 */
export function isMicrosoftEmailVerified(claims) {
  if (claims.tid === MSA_TENANT_ID) {
    return true;
  }
  const edov = claims.xms_edov;
  return edov === true || edov === 1 || edov === 'true' || edov === '1';
}

/**
 * Pick the account's email address from verified ID token claims. A personal
 * Microsoft account sometimes omits `email`; its `preferred_username` is then
 * the Microsoft-owned sign-in address, so it is used as a fallback for that
 * tenant only. In a work/school tenant `preferred_username` is a UPN, which
 * need not be a mailbox at all, so it is never used there.
 * @param {Object<string,any>} claims
 * @return {string}
 */
export function microsoftEmail(claims) {
  if (typeof claims.email === 'string' && claims.email.includes('@')) {
    return claims.email;
  }
  if (claims.tid === MSA_TENANT_ID &&
      typeof claims.preferred_username === 'string' &&
      claims.preferred_username.includes('@')) {
    return claims.preferred_username;
  }
  return '';
}

/**
 * Turn verified ID token claims into the profile findOrCreateUser() expects.
 * @param {Object<string,any>} claims
 * @return {{sub: string, email: string, emailVerified: boolean, name: string|undefined}}
 */
export function microsoftProfile(claims) {
  if (!claims || typeof claims.sub !== 'string') {
    throw new Error('Microsoft did not return an OpenID subject');
  }
  const email = microsoftEmail(claims);
  return {
    sub: claims.sub,
    email,
    emailVerified: email !== '' && isMicrosoftEmailVerified(claims),
    name: typeof claims.name === 'string' && claims.name !== '' ? claims.name : undefined,
  };
}

/**
 * Complete a login: exchange the authorization code for tokens and return the
 * profile. Throws if state/nonce/PKCE/issuer validation fails.
 * @param {import('koa').Context} ctx
 * @param {URL} currentUrl the full callback URL including the query string
 * @param {{code_verifier: string, state: string, nonce: string}} txn
 * @return {Promise<{sub: string, email: string, emailVerified: boolean, name: string|undefined}>}
 */
export async function completeMicrosoftLogin(ctx, currentUrl, txn) {
  const config = await getConfig(ctx);
  const tokens = await timeProviderCall('microsoft', 'token', () =>
    oidc.authorizationCodeGrant(config, currentUrl, {
      pkceCodeVerifier: txn.code_verifier,
      expectedState: txn.state,
      expectedNonce: txn.nonce,
      idTokenExpected: true,
    }));
  return microsoftProfile(tokens.claims());
}
