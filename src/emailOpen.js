import {matomoTrack} from './matomoTrack.js';
import {getIpAddress} from './getIpAddress.js';
import {empty} from './empty.js';
import {sendGif} from './sendGif.js';
import {cleanQuery} from './cleanQuery.js';
import {transliterate} from 'transliteration';

export async function emailOpen(ctx) {
  const q = ctx.request.query;
  cleanQuery(q);
  if (empty(q.msgid)) {
    return sendGif(ctx);
  }
  if (!ctx.state.userId) {
    const msgid = q.msgid;
    const dot = msgid.indexOf('.');
    if (dot !== -1) {
      ctx.state.userId = msgid.substring(0, dot);
    }
  }
  const loc = transliterate(q.loc || '');
  matomoTrack(ctx, 'Email', 'open', q['utm_campaign']);
  // Don't make the mail client wait on MySQL: a slow connection or commit
  // used to hold the pixel for over a second, and a failed insert answered
  // 503 (a broken image). Open counts are approximate anyway (image blocking,
  // Apple Mail Privacy Protection), so a lost row is only logged.
  const logger = ctx.logger;
  const msgid = q.msgid;
  saveEmailOpenToDb(ctx, loc).catch((err) => {
    logger.warn({err, msgid}, 'email_open insert failed');
  });
  return sendGif(ctx);
}

async function saveEmailOpenToDb(ctx, loc) {
  const q = ctx.request.query;
  const msgid = q.msgid;
  const db = ctx.mysql;
  const sql = 'INSERT INTO email_open (msgid, ip_addr, loc) VALUES (?, ?, ?)';
  const ipAddress = getIpAddress(ctx);
  await db.query(sql, [
    msgid.substring(0, 80),
    ipAddress,
    loc.substring(0, 80),
  ]);
}
