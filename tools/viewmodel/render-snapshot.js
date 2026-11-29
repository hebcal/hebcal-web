// Renders a list of www URLs in-process and writes each response (status,
// Location, body) to a directory, so a template or view-model refactor can be
// checked byte-for-byte against the output from before it:
//
//   node tools/viewmodel/holiday-urls.js > /tmp/urls.txt
//   node tools/viewmodel/render-snapshot.js /tmp/urls.txt /tmp/before
//   ...refactor...
//   node tools/viewmodel/render-snapshot.js /tmp/urls.txt /tmp/after
//   diff -r /tmp/before /tmp/after && echo identical
//
// The clock is pinned (NOW env var, default 2026-11-29T12:00:00Z) before the
// app is imported, so "next occurrence", past/future styling and Chanukah
// tables do not drift between the two runs. Per-request CSP nonces are
// replaced with a constant, and so is the ephemeral listen port. Run with the repo root as cwd (createBaseApp()
// reads hebcal-dot-com.ini relative to cwd).
import http from 'node:http';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const [urlsFile, outDir] = process.argv.slice(2);
if (!urlsFile || !outDir) {
  console.error('usage: node tools/viewmodel/render-snapshot.js URLS_FILE OUT_DIR');
  process.exit(1);
}

const FIXED = Date.parse(process.env.NOW || '2026-11-29T12:00:00Z');
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(FIXED); else super(...args);
  }
  static now() {
    return FIXED;
  }
};

const {app} = await import('../../src/app-www.js');
const server = http.createServer(app.callback());
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const {port} = server.address();

/**
 * @param {string} path
 * @return {Promise<{status: number, location: string, body: string}>}
 */
function get(path) {
  return new Promise((resolve, reject) => {
    http.get({host: '127.0.0.1', port, path, headers: {'accept-encoding': 'identity'}}, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        location: res.headers.location || '',
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    }).on('error', reject);
  });
}

mkdirSync(outDir, {recursive: true});
const urls = readFileSync(urlsFile, 'utf8').split('\n').filter(Boolean);
const statuses = {};
for (const url of urls) {
  const {status, location, body} = await get(url);
  statuses[status] = (statuses[status] || 0) + 1;
  const host = `http://127.0.0.1:${port}`;
  const normalized = body.replaceAll(/nonce="[^"]*"/g, 'nonce="X"')
      .replaceAll(host, 'http://HOST');
  const name = url.replaceAll(/[^A-Za-z0-9._-]+/g, '_').substring(0, 200);
  writeFileSync(join(outDir, name + '.txt'),
      `${url}\n${status} ${location.replace(host, 'http://HOST')}\n\n${normalized}`);
}
console.error(`${urls.length} URLs -> ${outDir}`, statuses);
server.close();
process.exit(0);
