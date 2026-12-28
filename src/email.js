import {ulid} from 'ulid';
import {getLocationFromQuery} from './location.js';
import {cleanQuery} from './cleanQuery.js';
import {queryDefaultCandleMins, processCookieAndQuery} from './urlArgs.js';
import {getIpAddress} from './getIpAddress.js';
import {getImgOpenHtml, validateEmail, sendMailLogErr, makeMessageId,
  makeVerificationEmailHtml, BLANK} from './emailCommon.js';
import {matomoTrack} from './matomoTrack.js';
import {xmlEsc} from './sanitize.js';
import {rejectForgedCrossOriginPost} from './common.js';

const UTM_PARAM = 'utm_source=newsletter&amp;utm_medium=email&amp;utm_campaign=shabbat-txn';

function cacheControlPrivate(ctx) {
  ctx.set('Cache-Control', 'private');
}

/**
 * GET /email/subscription-status -- JSON used by the candles modal's client-side
 * JS to personalize itself without the page HTML varying by user (cache-safe).
 * Reports whether the caller is signed in, their verified email, and whether
 * they already have an active Shabbat subscription for the requested city.
 * @param {import('koa').Context} ctx
 */
export async function emailSubscriptionStatus(ctx) {
  ctx.set('Cache-Control', 'private, no-store');
  ctx.type = 'application/json';
  const user = ctx.state.user;
  if (!user || !user.email) {
    ctx.body = {loggedIn: false};
    return;
  }
  const sql = `SELECT email_status FROM hebcal_shabbat_email WHERE email_address = ?`;
  const rows = await ctx.mysql.query(sql, user.email);
  // A user has at most one Shabbat subscription (keyed by email_address). If it
  // is active they manage it via "Update Settings" (which can switch its city);
  // otherwise they get a one-click "Subscribe <email>".
  const hasActiveSub = rows?.[0]?.email_status === 'active';
  ctx.body = {loggedIn: true, email: user.email, hasActiveSub};
}

export async function emailVerify(ctx) {
  cacheControlPrivate(ctx);
  const query = {...ctx.request.body, ...ctx.request.query};
  cleanQuery(query);
  const subscriptionId = ctx.state.subscriptionId = getSubscriptionId(ctx, query);
  if (!subscriptionId) {
    ctx.throw(400, 'No subscription confirmation key');
  }
  const db = ctx.mysql;
  const sql = `
SELECT email_address, email_candles_zipcode, email_candles_city, email_candles_geonameid
FROM hebcal_shabbat_email
WHERE email_id = ?`;
  const results = await db.query(sql, subscriptionId);
  const row = results?.[0];
  if (!row) {
    ctx.throw(404, `Subscription confirmation key ${subscriptionId} not found`);
  }
  ctx.state.emailAddress = row.email_address;
  const location = getLocationFromQuery(ctx.db, getGeoFromRow(row));
  ctx.state.locationName = location.getName();
  const confirmed = (query.commit === '1');
  if (confirmed) {
    await updateDbAndEmail(ctx, db);
  }
  const title = confirmed ? 'Shabbat Email Subscription Confirmed' : 'Confirm Shabbat Email Subscription';
  await ctx.render('verify', {
    title: `${title} - Hebcal`,
    confirmed,
  });
}

function getGeoFromRow(row) {
  if (row.email_candles_zipcode) {
    return {zip: row.email_candles_zipcode};
  } else if (row.email_candles_geonameid) {
    return {geonameid: String(row.email_candles_geonameid)};
  } else if (row.email_candles_city) {
    return {city: row.email_candles_city.replaceAll('+', ' ')};
  }
  return {};
}

/**
 * @param {string} emailAddress
 * @return {string}
 */
function makeFooter(emailAddress) {
  const unsubUrl = getUnsubUrl(emailAddress);
  return `<div style="font-size:11px;color:#999;font-family:arial,helvetica,sans-serif">
<div>This email was sent to ${xmlEsc(emailAddress)} by <a href="https://www.hebcal.com/?${UTM_PARAM}">Hebcal.com</a>.
Hebcal is a free Jewish calendar and holiday web site.</div>
${BLANK}
<div><a href="${unsubUrl}&amp;unsubscribe=1&amp;cfg=html&amp;${UTM_PARAM}">Unsubscribe</a> |
<a href="${unsubUrl}&amp;modify=1&amp;cfg=html&amp;${UTM_PARAM}">Update Settings</a> |
<a href="https://www.hebcal.com/home/about/privacy-policy?${UTM_PARAM}">Privacy Policy</a></div>
</div>`;
}

async function updateDbAndEmail(ctx, db) {
  const sql = `UPDATE hebcal_shabbat_email
    SET email_status = 'active', email_ip = ?
    WHERE email_id = ?`;
  const ip = getIpAddress(ctx);
  const subscriptionId = ctx.state.subscriptionId;
  await db.query(sql, [ip, subscriptionId]);

  const unsubAddr = `shabbat-unsubscribe+${subscriptionId}@hebcal.com`;
  const emailAddress = ctx.state.emailAddress;
  const locationName = ctx.state.locationName;
  const msgid = makeMessageId(subscriptionId);
  const imgOpen = getImgOpenHtml(msgid, locationName, 'shabbat-complete');
  const footerHtml = makeFooter(emailAddress);
  const message = {
    to: emailAddress,
    subject: 'Your subscription to Hebcal is complete',
    headers: {
      'List-Unsubscribe': `<mailto:${unsubAddr}>`,
    },
    messageId: `<${msgid}@hebcal.com>`,
    html: `<div dir="ltr" style="font-size:18px;font-family:georgia,'times new roman',times,serif;">
<div>Hello,</div>
${BLANK}
<div>Your subscription request for Shabbat candle-lighting times from Hebcal is complete.</div>
${BLANK}
<div>You'll receive a maximum of one message per week, typically on Thursday morning.</div>
${BLANK}
<div style="font-size:16px">Kol Tuv,
<br>Hebcal.com</div>
${BLANK}
${footerHtml}
${imgOpen}</div>
`,
  };
  sendMailLogErr(ctx, message);
}

function getUnsubUrl(emailAddress) {
  const encoded = encodeURIComponent(Buffer.from(emailAddress).toString('base64'));
  const unsubUrl = `https://www.hebcal.com/email?e=${encoded}`;
  return unsubUrl;
}

function getSubscriptionId(ctx, q) {
  const subscriptionRe = /^[0-9a-z]{24}$/;
  const k = q.k;
  if (typeof k === 'string') {
    if (!subscriptionRe.exec(k)) {
      ctx.throw(400, 'Invalid subscription confirmation key');
    }
    return k;
  } else {
    const qs = ctx.request.querystring;
    if (qs.length > 0 && subscriptionRe.exec(qs)) {
      return qs;
    }
  }
  return undefined;
}

export async function emailForm(ctx) {
  rejectForgedCrossOriginPost(ctx);
  let q = {...ctx.request.body, ...ctx.request.query};
  let defaultUnsubscribe = false;
  // Set when ?e= names an active subscriber (e.g. the newsletter's "Update
  // Settings" link). They already proved ownership of the address, so the
  // sign-in pitch ("skip the email confirmation step") is just noise.
  let knownSubscriber = false;
  if (typeof q.e === 'string') {
    const buff = Buffer.from(q.e, 'base64');
    q.em = buff.toString('ascii');
    const db = ctx.mysql;
    const subInfo = await getSubInfo(db, q.em);
    if (subInfo?.status === 'active') {
      q = {...subInfo, ...q};
      knownSubscriber = true;
    }
    defaultUnsubscribe = q.unsubscribe === '1';
    cacheControlPrivate(ctx);
  } else {
    const cookieString = ctx.cookies.get('C');
    if (cookieString) {
      cacheControlPrivate(ctx);
      q = processCookieAndQuery(cookieString, {}, q);
    }
  }
  // A signed-in user's provider-verified email lets us pre-fill the form and,
  // on submit, skip the email-confirmation round-trip. The rendered page is
  // then personalized, so it must never be cached.
  if (ctx.state.user) {
    cacheControlPrivate(ctx);
    if (!q.em && typeof ctx.state.user.email === 'string' && ctx.state.user.email) {
      q.em = ctx.state.user.email;
    }
  }
  // Only show "signed in as ..., press Subscribe" when the form is for the
  // signed-in user's own address and there is no active subscription to update.
  // A newsletter "Update Settings" link (?e=) may name a different subscriber;
  // let them edit that one plainly.
  let showSignedInNotice = Boolean(ctx.state.user &&
    typeof ctx.state.user.email === 'string' && ctx.state.user.email &&
    typeof q.em === 'string' &&
    ctx.state.user.email.toLowerCase() === q.em.toLowerCase());
  if (showSignedInNotice) {
    const subInfo = await getSubInfo(ctx.mysql, q.em);
    showSignedInNotice = subInfo?.status !== 'active';
  }
  cleanQuery(q);
  const isJSON = q.cfg === 'json';
  if (isJSON) {
    ctx.response.type = ctx.request.header['accept'] = 'application/json';
  }
  let location;
  try {
    location = getLocationFromQuery(ctx.db, q);
  } catch (err) {
    if (isJSON) {
      ctx.throw(err.status, err.message);
    }
    ctx.state.message = err.message;
    ctx.status = err.status || 400;
  }
  q['city-typeahead'] = location && location.geo !== 'pos' ? location.getName() : '';
  ctx.state.title = 'Shabbat Candle-lighting Times by Email - Hebcal';
  if (q.v === '1') {
    if (!q.em) {
      ctx.state.message = 'Please enter your email address.';
      ctx.status = 400;
      if (isJSON) {
        ctx.throw(ctx.status, ctx.state.message);
      }
    } else if (!validateEmail(q.em)) {
      ctx.state.message = `Invalid email address ${q.em}`;
      ctx.status = 400;
      if (isJSON) {
        ctx.throw(ctx.status, ctx.state.message);
      }
    } else if (q.unsubscribe === '1') {
      const emailAddress = ctx.state.emailAddress = q.em;
      const ok = await unsubscribe(ctx, q.em);
      matomoTrack(ctx, 'Email', 'unsubscribe', 'shabbat-weekly');
      if (ok) {
        if (isJSON) {
          ctx.body = {ok: true, unsubscribe: true, emailAddress};
          return;
        }
        return ctx.render('email-unsubscribe');
      } else {
        ctx.status = 404;
        if (isJSON) {
          ctx.throw(ctx.status, ctx.state.message);
        }
      }
    } else if (q.modify === '1' && !location) {
      ctx.state.message = 'Please enter your location.';
      ctx.status = 400;
      if (isJSON) {
        ctx.throw(ctx.status, ctx.state.message);
      }
    } else if (q.modify === '1' && !ctx.state.message) {
      if (q.M === 'on') {
        delete q.m;
      }
      const db = ctx.mysql;
      if (typeof q.prev === 'string' && q.prev !== q.em) {
        const subInfo = await getSubInfo(db, q.prev);
        if (subInfo?.status === 'active') {
          await unsubscribe(ctx, q.prev, subInfo);
        }
      }
      ctx.state.emailAddress = q.em;
      ctx.state.locationName = location.getName();
      // check if email address already verified
      const subInfo = await getSubInfo(db, q.em);
      if (subInfo && typeof subInfo.k === 'string') {
        ctx.state.subscriptionId = subInfo.k;
      }
      if (subInfo?.status === 'active') {
        try {
          await updateActiveSub(ctx, db, q);
        } catch (err) {
          ctx.logger.warn(err);
          ctx.throw(400, err.message);
        }
        if (isJSON) {
          ctx.body = {ok: true};
          return;
        }
        return ctx.render('email-success', {
          updated: true,
        });
      }
      // If the subscriber is signed in and the address they're subscribing is
      // their own provider-verified email, we already have proof of ownership,
      // so activate immediately and skip the confirmation email. `user.email`
      // is only ever set from a provider-verified address (see userAccount.js).
      const verifiedBySignin = ctx.state.user &&
        typeof ctx.state.user.email === 'string' &&
        ctx.state.user.email.length > 0 &&
        ctx.state.user.email.toLowerCase() === String(q.em).toLowerCase();
      if (verifiedBySignin) {
        try {
          await subscribeVerifiedUser(ctx, db, q);
        } catch (err) {
          ctx.logger.warn(err);
          ctx.throw(400, err.message);
        }
        if (isJSON) {
          ctx.body = {ok: true, verified: true};
          return;
        }
        return ctx.render('email-success', {
          alreadyVerified: true,
        });
      }
      try {
        await writeStagingInfo(ctx, db, q);
      } catch (err) {
        ctx.logger.warn(err);
        ctx.throw(400, err.message);
      }
      if (isJSON) {
        ctx.body = {ok: true};
        return;
      }
      return ctx.render('email-success', {
        updated: false,
      });
    }
  }
  if (defaultUnsubscribe) {
    return ctx.render('email-pre-unsub', {q});
  }
  return ctx.render('email', {
    q,
    defaultUnsubscribe,
    knownSubscriber,
    showSignedInNotice,
  });
}

async function updateActiveSub(ctx, db, q) {
  await writeSubInfo(ctx, db, q);
  const emailAddress = ctx.state.emailAddress;
  const subscriptionId = ctx.state.subscriptionId;
  const unsubAddr = `shabbat-unsubscribe+${subscriptionId}@hebcal.com`;
  const msgid = makeMessageId(subscriptionId);
  const locationName = ctx.state.locationName;
  matomoTrack(ctx, 'Email', 'signup', 'shabbat-weekly');
  const imgOpen = getImgOpenHtml(msgid, locationName, 'shabbat-update');
  const footerHtml = makeFooter(emailAddress);
  const message = {
    to: emailAddress,
    subject: 'Your subscription to Hebcal is updated',
    messageId: `<${msgid}@hebcal.com>`,
    headers: {
      'List-Unsubscribe': `<mailto:${unsubAddr}>`,
    },
    html: `<div dir="ltr" style="font-size:18px;font-family:georgia,'times new roman',times,serif;">
<div>Hello,</div>
${BLANK}
<div>This message confirms that your weekly Shabbat candle-lighting times
for <strong>${locationName}</strong> have been updated.</div>
${BLANK}
<div style="font-size:16px">Kol Tuv,
<br>Hebcal.com</div>
${BLANK}
${footerHtml}
${imgOpen}</div>
`,
  };
  sendMailLogErr(ctx, message);
}

async function unsubscribe(ctx, emailAddress, subInfo) {
  const db = ctx.mysql;
  subInfo = subInfo || await getSubInfo(db, emailAddress);
  if (subInfo && typeof subInfo.k === 'string') {
    ctx.state.subscriptionId = subInfo.k;
  }
  let success;
  if (!subInfo) {
    ctx.state.message = `Sorry, ${emailAddress} is not currently subscribed`;
    success = false;
  } else if (subInfo.status === 'unsubscribed') {
    ctx.state.success = false;
    success = true;
  } else {
    const sql = `UPDATE hebcal_shabbat_email
    SET email_status = 'unsubscribed', email_ip = ?
    WHERE email_address = ?`;
    const ip = getIpAddress(ctx);
    await db.query(sql, [ip, emailAddress]);
    ctx.state.success = true;
    success = true;
  }
  return success;
}

async function getSubInfo(db, emailAddress) {
  const sql = `
  SELECT email_id, email_address, email_status, email_created,
    email_candles_zipcode, email_candles_city,
    email_candles_geonameid,
    email_use_elevation,
    email_candles_havdalah, email_havdalah_degrees, email_sundown_candles
  FROM hebcal_shabbat_email
  WHERE email_address = ?`;
  const results = await db.query(sql, emailAddress);
  const r = results?.[0];
  if (!r) {
    return null;
  }
  const m = r.email_candles_havdalah === null ? null : String(r.email_candles_havdalah);
  const td = r.email_havdalah_degrees;
  const geo = getGeoFromRow(r);
  return {
    k: r.email_id,
    em: r.email_address,
    status: r.email_status,
    m: m,
    M: td === null ? 'off' : 'on',
    td: td === null ? undefined : String(td),
    t: r.email_created,
    b: r.email_sundown_candles,
    ue: r.email_use_elevation ? 'on' : 'off',
    ...geo,
  };
}

async function writeSubInfo(ctx, db, q) {
  const sql = `UPDATE hebcal_shabbat_email
    SET email_status = 'active',
      email_candles_zipcode = ?,
      email_candles_geonameid = ?,
      email_use_elevation = ?,
      email_candles_havdalah = ?,
      email_havdalah_degrees = ?,
      email_sundown_candles = ?,
      email_ip = ?
    WHERE email_id = ?`;
  const mins = getHavdalahMins(q);
  let degs = getHavdalahDegrees(q);
  if (mins === null && degs === null) {
    degs = 8.5;
  }
  await db.query(sql, [
    getZip(q),
    getGeonameId(q),
    getUseElevation(q),
    mins,
    degs,
    getCandleMins(ctx, q),
    getIpAddress(ctx),
    ctx.state.subscriptionId,
  ]);
}

// Range limits for values persisted to hebcal_shabbat_email. Values outside
// these ranges overflow their MySQL columns (e.g. email_sundown_candles is a
// signed tinyint), so reject them with a 400 rather than let the INSERT fail.
const MAX_CANDLE_MINS = 99; // email_sundown_candles tinyint (two-digit max)
const MAX_HAVDALAH_MINS = 99; // email_candles_havdalah tinyint
const MAX_HAVDALAH_DEGREES = 30; // email_havdalah_degrees float
const MAX_GEONAMEID = 99999999; // email_candles_geonameid int (signed 32-bit)

function getUseElevation(q) {
  return q.ue === 'on' ? 1 : 0;
}

function getHavdalahDegrees(q) {
  if (q.M !== 'on') return null;
  const deg = Number.parseFloat(q.td);
  if (deg) {
    if (deg < 0 || deg > MAX_HAVDALAH_DEGREES) {
      throw new RangeError(
        `Havdalah degrees below horizon must be between 0 and ${MAX_HAVDALAH_DEGREES}`);
    }
    return deg;
  }
  const mins = getHavdalahMins(q);
  if (mins === null || Number.isNaN(mins)) return 8.5;
  return null;
}

function getCandleMins(ctx, q) {
  const minDefault = queryDefaultCandleMins(ctx, q);
  const mins = Number.parseInt(q.b, 10);
  if (Number.isNaN(mins)) {
    return minDefault;
  }
  if (mins < 0 || mins > MAX_CANDLE_MINS) {
    throw new RangeError(
      `Candle-lighting minutes before sundown must be between 0 and ${MAX_CANDLE_MINS}`);
  }
  return mins || minDefault;
}

// allow zero as a valid Havdalah minutes past sundown
function getHavdalahMins(q) {
  const havdalahMins = Number.parseInt(q.m, 10);
  if (Number.isNaN(havdalahMins)) {
    return null;
  }
  if (havdalahMins < 0 || havdalahMins > MAX_HAVDALAH_MINS) {
    throw new RangeError(
      `Havdalah minutes past sundown must be between 0 and ${MAX_HAVDALAH_MINS}`);
  }
  return havdalahMins;
}

// email_candles_geonameid is a signed 32-bit int column
function getGeonameId(q) {
  const geonameid = Number.parseInt(q.geonameid, 10);
  if (Number.isNaN(geonameid)) {
    return null;
  }
  if (geonameid < 1 || geonameid > MAX_GEONAMEID) {
    throw new RangeError(`Invalid geonameid ${q.geonameid}`);
  }
  return geonameid;
}

// email_candles_zipcode is a varchar(5) column
function getZip(q) {
  if (!q.zip) {
    return null;
  }
  const zip = String(q.zip);
  if (!/^\d{5}$/.test(zip)) {
    throw new RangeError(`Invalid ZIP code ${q.zip}`);
  }
  return zip;
}

/**
 * Random subscription ID generator, returns a 24-character string.
 * A lowercased ULID (Crockford base32) truncated to 24 chars: a 10-char
 * millisecond timestamp prefix followed by 14 chars (~70 bits) of randomness.
 * The Crockford alphabet is a subset of [0-9a-z], so the result satisfies the
 * subscription-key validator.
 * @param {import('koa').Context} ctx
 * @return {string}
 */
function makeSubscriptionId(ctx) {
  if (ctx.state.subscriptionId) {
    return ctx.state.subscriptionId;
  }
  return ulid().toLowerCase().substring(0, 24);
}

/**
 * Insert (or replace) a subscription row with the given status, returning the
 * subscription id. Shared by the pending (verify-by-email) flow and the
 * signed-in "activate immediately" flow.
 * @param {import('koa').Context} ctx
 * @param {import('./db.js').MysqlDb} db
 * @param {Object} q
 * @param {'pending'|'active'} status
 * @return {Promise<string>}
 */
async function insertSub(ctx, db, q, status) {
  const ip = getIpAddress(ctx);
  const subscriptionId = ctx.state.subscriptionId = makeSubscriptionId(ctx);
  const zip = getZip(q);
  const geonameid = getGeonameId(q);
  const locationColumn = zip ? 'email_candles_zipcode' : 'email_candles_geonameid';
  const locationValue = zip || geonameid;
  const sql = `REPLACE INTO hebcal_shabbat_email
  (email_id, email_address, email_status, email_created,
   email_use_elevation,
   email_candles_havdalah, email_havdalah_degrees, email_sundown_candles,
   ${locationColumn}, email_ip)
  VALUES (?, ?, ?, NOW(), ?, ?, ?, ?, ?, ?)`;
  const mins = getHavdalahMins(q);
  let degs = getHavdalahDegrees(q);
  if (mins === null && degs === null) {
    degs = 8.5;
  }
  await db.query(sql, [
    subscriptionId,
    q.em,
    status,
    getUseElevation(q),
    mins,
    degs,
    getCandleMins(ctx, q),
    locationValue,
    ip,
  ]);
  return subscriptionId;
}

/**
 * Activate a subscription immediately for a signed-in user whose provider-
 * verified email matches the address, skipping the confirmation round-trip,
 * and send a "subscription complete" welcome message.
 * @param {import('koa').Context} ctx
 * @param {import('./db.js').MysqlDb} db
 * @param {Object} q
 */
async function subscribeVerifiedUser(ctx, db, q) {
  const subscriptionId = await insertSub(ctx, db, q, 'active');
  const emailAddress = ctx.state.emailAddress;
  const locationName = ctx.state.locationName;
  matomoTrack(ctx, 'Email', 'signup', 'shabbat-weekly-google');
  const unsubAddr = `shabbat-unsubscribe+${subscriptionId}@hebcal.com`;
  const msgid = makeMessageId(subscriptionId);
  const imgOpen = getImgOpenHtml(msgid, locationName, 'shabbat-complete');
  const footerHtml = makeFooter(emailAddress);
  const message = {
    to: emailAddress,
    subject: 'Your subscription to Hebcal is complete',
    messageId: `<${msgid}@hebcal.com>`,
    headers: {
      'List-Unsubscribe': `<mailto:${unsubAddr}>`,
    },
    html: `<div dir="ltr" style="font-size:18px;font-family:georgia,'times new roman',times,serif;">
<div>Hello,</div>
${BLANK}
<div>Your subscription to weekly Shabbat candle-lighting times from Hebcal for
<strong>${locationName}</strong> is now active.</div>
${BLANK}
<div>You'll receive a maximum of one message per week, typically on Thursday morning.</div>
${BLANK}
<div style="font-size:16px">Kol Tuv,
<br>Hebcal.com</div>
${BLANK}
${footerHtml}
${imgOpen}</div>
`,
  };
  sendMailLogErr(ctx, message);
}

async function writeStagingInfo(ctx, db, q) {
  const ip = getIpAddress(ctx);
  const subscriptionId = await insertSub(ctx, db, q, 'pending');
  const locationName = ctx.state.locationName;
  matomoTrack(ctx, 'Email', 'signup-backend', 'shabbat-weekly');
  const url = `https://www.hebcal.com/email/verify?${subscriptionId}`;
  const msgid = makeMessageId(subscriptionId);
  const imgOpen = getImgOpenHtml(msgid, locationName, 'shabbat-verify');
  const message = {
    to: q.em,
    subject: 'Please confirm your request to subscribe to Hebcal',
    messageId: `<${msgid}@hebcal.com>`,
    html: makeVerificationEmailHtml({
      intro: `We have received your request to receive weekly Shabbat
candle-lighting times from Hebcal.com for
${locationName}.`,
      confirmPrompt: 'Please confirm your request by clicking on this link:',
      url,
      declineText: `If you did not request (or do not want) weekly Shabbat
candle-lighting times, please accept our apologies and ignore this message.`,
      email: q.em,
      ip,
      utmParam: UTM_PARAM,
      imgOpen,
    }),
  };
  sendMailLogErr(ctx, message);
}
