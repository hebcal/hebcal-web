# Login, sessions and accounts

Files: `login.js`, `session.js`, `oauthGoogle.js`, `oauthApple.js`,
`userAccount.js`, `accountSubscriptions.js`; templates `login.ejs`,
`account.ejs`, `partials/google-signin-button.ejs`,
`partials/apple-signin-button.ejs`, `partials/navbar.ejs`.

"Sign in with Google" and "Sign in with Apple" via OpenID Connect
(Authorization Code, `openid-client`; PKCE on Google only). This is the app's
**only** notion of an authenticated user -- Yahrzeit and email are otherwise
identified by unguessable capability tokens.

## Sessions

`session.js` stores sessions in MySQL (`user_session`) behind a signed,
`httpOnly` `S` cookie; a shared store is required because several w hosts sit
behind Varnish. `loadSession()` runs as middleware in `app-www.js` and sets
`ctx.state.user`. It early-returns with no DB hit when no `S` cookie is
present, so anonymous requests pay nothing.

`userAccount.js` maps a provider login to a `user` row via `user_identity`,
merging accounts across providers **only** on a provider-verified email.

All routes (`/login`, `/login/google[/callback]`, `/login/apple[/callback]`,
`/logout`, `/account`) set `Cache-Control: private, no-store`.

## Configuration and gating

Keys `hebcal.google.oauth.*`, `hebcal.apple.oauth.*`, `hebcal.session.secret`.
Each provider self-disables (button disappears, `/login/<provider>` 404s) when
its keys are absent, so dev hosts and tests are unaffected.
`hebcal.<provider>.oauth.disabled` (1/true/yes/on) is a kill switch.
`isGoogleLoginConfigured()` / `isAppleLoginConfigured()` are the single gates;
`app-www.js` exposes `ctx.state.googleLoginEnabled`, `appleLoginEnabled`, and
`loginEnabled` (either). **Templates gate a specific button on that provider's
flag and the surrounding chrome** (navbar account link, a modal's "or use your
email address" divider) **on `loginEnabled`**, or a host running one provider
renders an empty sign-in box.

**Redirect URI**: `googleRedirectUri()` derives it from the request host for
loopback addresses (`localhost` and `127.0.0.1` each redirect to themselves --
both must be registered on the OAuth client), otherwise uses the configured
`redirect_uri` (default www.hebcal.com). The chosen URI is recorded in the
signed transaction cookie so the token exchange uses the same value.

## Latency and metrics

The provider callbacks are the only slow part of login: each makes one
outbound token exchange to Google or Apple (typically 150-250ms), and the first
start after a restart would also pay for OIDC discovery. So:

- `app-www.js` prefetches each configured provider's discovery document at
  startup (`prefetchGoogleConfig()` / `prefetchAppleConfig()`); a failure is
  logged and the next login retries.
- Every provider request has a 5s timeout (`OAUTH_TIMEOUT_SEC` in
  `oauthMetrics.js`, passed to `discovery()` and inherited by the token
  exchange), well inside the 8s `useTimeout()`.
- `oauth_provider_request_duration_seconds{provider,op,outcome}` times those
  outbound requests (`op` is `discovery` or `token`), and the `route` labels
  `/login/google` and `/login/apple` keep the callbacks apart from the
  `/login` page.

## Cache safety: the navbar

Never render "signed in as…" server-side: a cached anonymous copy would leak
to logged-in users and vice versa. `navbar.ejs` renders both a "Sign in" and an
"Account" link for every viewer, and a small inline script flips between them
by reading a `hu=1` flag packed into the existing `C` cookie.
`setLoginHintCookie()` (`cookie.js`) adds/removes `hu` on login/logout and
`makeCookie()` preserves it across preference rewrites.

The sign-in buttons are plain links to our own `/login/<provider>`, **not** a
provider JS widget, so no third-party script or CSP exception is needed.
Google uses the 4-colour "G" from the colour sprite (`#google-color`); Apple uses
the monochrome sprite's `#icon-appleinc` with `fill="currentColor"`.

## Apple specifics (`oauthApple.js`)

Four differences from Google, none optional:

1. **No static client secret.** Apple issues a `.p8` ES256 key and wants a
   short-lived JWT (`iss`=Team ID, `sub`=Services ID,
   `aud`=`https://appleid.apple.com`) as `client_secret` on every token request.
   `makeClientSecret()` mints one per request with `node:crypto` (no `jose`).
   ES256 needs `dsaEncoding: 'ieee-p1363'` (node's default is DER, which Apple
   rejects). It's passed via a **custom `ClientAuth` function**, not
   `oidc.ClientSecretPost('…')`, because the cached `Configuration` would
   otherwise freeze an expiring secret.
2. **The callback is a cross-site POST.** Apple requires
   `response_mode=form_post` whenever a scope is requested, and the `email`
   scope is what makes account merging work. So `/login/apple/callback` accepts
   POST (it must stay in `postRoutes.js`'s `POST_EXACT`, or it 405s), does **not** call `rejectForgedCrossOriginPost()` -- the real callback has
   `Origin: https://appleid.apple.com`; `state` bound to the browser by the
   transaction cookie is the CSRF guarantee -- and synthesizes a URL from the
   body so `openid-client` can read it. The transaction cookie must therefore
   be `SameSite=None; Secure` (Lax isn't sent on a cross-site POST).
   `ctx.cookies.set()` refuses `Secure` because Koa sees http, so
   `setTxnCookie()` in `login.js` writes the header by hand. One `OT` cookie
   serves both providers and the payload names the provider, so an Apple
   transaction can't be spent in the Google callback.
3. **No PKCE**: Apple's discovery doc lists no `code_challenge_methods_supported`,
   and the token request is already authenticated by the signed secret.
4. **The display name arrives exactly once**, in the `user` field of the first
   callback POST, never in an ID token. `parseAppleUserField()` grabs it there
   or it's lost.

**Hide My Email** gives an `@privaterelay.appleid.com` alias (`is_private_email`
claim). It's deliverable, but Apple's relay only forwards from senders
registered under Sign in with Apple -> Email Communication; otherwise those
subscribers silently stop receiving Shabbat and Yahrzeit mail.

## `/account`

Lists the user's Shabbat and Yahrzeit+Anniversary email subscriptions
(`accountSubscriptions.js` joins by the verified email:
`hebcal_shabbat_email.email_address` and active `yahrzeit_email` rows). The
Shabbat "Manage subscription" link goes to `/email?e=<base64 email>` so the form
pre-fills that subscriber's settings.

## Integration with email and Yahrzeit

- **`/email`**: pre-fills a signed-in user's email; when the subscribed address
  equals their verified `user.email`, `subscribeVerifiedUser()` activates
  immediately instead of pending + confirm-by-email (`insertSub()` is the shared
  writer). The signed-in `/email` page is `Cache-Control: private`.
- **Yahrzeit**: the email modal shows the sign-in buttons to anonymous users. A
  signed-in user's toolbar "Save"/"Email reminders" button is a direct
  `POST /yahrzeit/email` (no modal) that activates the subscription and
  redirects to `/yahrzeit/edit/<ulid>?saved=1` (`yahrzeit.js` surfaces
  `savedToAccount` for the alert). `yahrzeit-email.js` skips the confirmation
  email for a verified address, and marks the calendar `downloaded=1` (so the
  hebcal-shabbat-email retention cron keeps it) via
  `getYahrzeitDetailsFromDb()`. Sign-in `next` targets must be
  `/yahrzeit/edit/<ulid>`, never `/yahrzeit?ulid=…`.
- **Modals** (`email-candles-modal.ejs`, yahrzeit modal): buttons sit inside a
  `#emc-signin` / `#ye-signin` wrapper so client scripts can hide the group with
  one `hidden`. That wrapper must not carry `d-grid` (`display:grid !important`
  overrides `hidden`).

No data migration was needed for pre-existing subscribers: old flows never
created `user` rows, subscriptions are keyed by email, and re-subscribing while
signed in reuses the same row.
