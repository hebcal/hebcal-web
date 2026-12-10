import {murmur128Sync} from '@hebcal/murmurhash3';
import {version as coreVersion} from '@hebcal/core';
import {pkg} from './pkg.js';

const learningVersion = pkg.dependencies['@hebcal/learning'];

function murmur128SyncBase64(str) {
  const arr4 = murmur128Sync(str);
  const buf = Buffer.allocUnsafe(16);
  buf.writeUInt32LE(arr4[0], 0);
  buf.writeUInt32LE(arr4[1], 4);
  buf.writeUInt32LE(arr4[2], 8);
  buf.writeUInt32LE(arr4[3], 12);
  return buf.toString('base64url');
}

/**
 * @private
 * @param {import('koa').Context} ctx
 * @param {Object.<string,string>} options
 * @param {Object.<string,string>} attrs
 * @return {string}
 */

function makeETag(ctx, options, attrs) {
  const vers = {core: coreVersion, web: pkg.version};
  if (typeof options.dailyLearning === 'object') {
    vers.learning = learningVersion;
  }
  const etagObj = {...vers, ...options, ...attrs, path: ctx.request.path};
  const utm = Object.keys(etagObj).filter((k) => k.startsWith('utm_'));
  for (const key of utm) {
    delete etagObj[key];
  }
  // Recursively sort keys (including in nested objects) in lexicographic order
  const str = JSON.stringify(etagObj, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map( // NOSONAR: lexicographic order intended
(k) => [k, v[k]]))
      : v
  );
  const base64String = murmur128SyncBase64(str);
  return `W/"${base64String}"`;
}

/**
 * Computes a weak ETag for the response (unless one has already been set by
 * the caller) and checks whether the client's cached copy is still fresh.
 * Sets `ctx.response.etag` and `ctx.status` (200, or 304 when fresh). Returns
 * `true` when the response is fresh, in which case the caller should return
 * immediately without rendering a body.
 * @param {import('koa').Context} ctx
 * @param {Object.<string,string>} options
 * @param {Object.<string,string>} attrs
 * @return {boolean}
 */
export function checkFreshETag(ctx, options, attrs) {
  if (!ctx.response.etag) {
    ctx.response.etag = makeETag(ctx, options, attrs);
  }
  ctx.status = 200;
  if (ctx.fresh) {
    ctx.status = 304;
    return true;
  }
  return false;
}
