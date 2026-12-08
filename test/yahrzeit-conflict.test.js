/* eslint-disable max-len */
// Mid-air collision detection when two people edit the same Yahrzeit calendar.
// See saveDataToDb() in src/yahrzeit.js.
import {describe, it, expect, beforeEach} from 'vitest';
import request from 'supertest';
import {app} from '../src/app-www.js';
import {MockMysqlDb} from './mock-mysql.js';
import {makeServer} from './testServer.js';
import {countLostEntries, mergeYahrzeitContents} from '../src/yahrzeitCommon.js';

const server = makeServer(app);
const ID = '01jthv2t5k88yermamssn9cnf1';

let mysql;
beforeEach(() => {
  mysql = app.context.mysql = new MockMysqlDb();
  mysql.mockData.yahrzeitCalendars[ID] = {
    contents: {x1: '1978-12-08', n1: 'Golda Meir', t1: 'y', s1: 0, years: 20, hebdate: 'on', seq: 5},
    updated: new Date('2025-01-01'),
    downloaded: 1,
  };
});

function row() {
  return mysql.mockData.yahrzeitCalendars[ID].contents;
}

const GOLDA = {n: 'Golda Meir', t: 'Yahrzeit', d: '8', m: '12', y: '1978', s: 'off'};
const BEN = {n: 'David Ben-Gurion', t: 'Yahrzeit', d: '1', m: '12', y: '1973', s: 'off'};
const RABIN = {n: 'Yitzhak Rabin', t: 'Yahrzeit', d: '4', m: '11', y: '1995', s: 'on'};

/**
 * @param {Object<string,string>[]} entries
 * @param {Object<string,string>} extra
 * @return {Object<string,string>}
 */
function formBody(entries, extra) {
  const body = {v: 'yahrzeit', ulid: ID, years: '20', anf: '1', an: 'on', hebdate: 'on', ...extra};
  entries.forEach((e, idx) => {
    for (const [k, val] of Object.entries(e)) {
      body[k + (idx + 1)] = val;
    }
  });
  return body;
}

function post(entries, extra) {
  return request(server).post('/yahrzeit').type('form').send(formBody(entries, extra));
}

function formSeq(text) {
  return text.match(/name="seq" value="(\d+)"/)[1];
}

describe('yahrzeit mid-air collision', () => {
  it('edit page carries seq one past the DB', async () => {
    const res = await request(server).get(`/yahrzeit/edit/${ID}`);
    expect(res.status).toBe(200);
    expect(formSeq(res.text)).toBe('6');
  });

  it('a current form saves and advances seq', async () => {
    const res = await post([GOLDA, BEN], {seq: '6'});
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('conflict-alert');
    expect(row().seq).toBe(6);
    expect(row().n2).toBe('David Ben-Gurion');
    expect(formSeq(res.text)).toBe('7');
    // ...and the next save from that page works too
    const res2 = await post([GOLDA, BEN, RABIN], {seq: '7'});
    expect(res2.status).toBe(200);
    expect(row().seq).toBe(7);
  });

  it('a stale form that would drop an entry gets 409 and a merge, not a save', async () => {
    // Someone else added Ben-Gurion since our form (seq=5) was loaded.
    mysql.mockData.yahrzeitCalendars[ID].contents = {
      x1: '1978-12-08', n1: 'Golda Meir', t1: 'y', s1: 0,
      x2: '1973-12-01', n2: 'David Ben-Gurion', t2: 'y', s2: 0,
      years: 20, hebdate: 'on', seq: 6,
    };
    const before = structuredClone(row());
    const res = await post([GOLDA, RABIN], {seq: '6'});
    expect(res.status).toBe(409);
    expect(row()).toEqual(before);
    expect(res.text).toContain('conflict-alert');
    expect(res.text).toContain('Not saved yet');
    // merged form: DB entries first, then ours
    expect(res.text).toMatch(/name="n1"[^>]*value="Golda Meir"/);
    expect(res.text).toMatch(/name="n2"[^>]*value="David Ben-Gurion"/);
    expect(res.text).toMatch(/name="n3"[^>]*value="Yitzhak Rabin"/);
    expect(res.text).not.toMatch(/name="n4"/);
    expect(formSeq(res.text)).toBe('7');
    // Clicking Update on the merged form saves all three.
    const res2 = await post([GOLDA, BEN, RABIN], {seq: '7'});
    expect(res2.status).toBe(200);
    expect(row().seq).toBe(7);
    expect([row().n1, row().n2, row().n3]).toEqual(['Golda Meir', 'David Ben-Gurion', 'Yitzhak Rabin']);
  });

  it('the 409 page gets the normal nonce CSP, not the error lockdown', async () => {
    const res = await post([{...GOLDA, n: 'Someone Else'}], {seq: '5'});
    expect(res.status).toBe(409);
    const csp = res.headers['content-security-policy'];
    const nonce = csp.match(/'nonce-([\w-]+)'/)[1];
    expect(csp).not.toContain(`default-src 'self'`);
    expect(res.text).toContain(`<script nonce="${nonce}"`);
  });

  it('a stale form with an edited entry keeps both versions in the merge', async () => {
    const res = await post([{...GOLDA, n: 'Golda Meyerson'}], {seq: '5'});
    expect(res.status).toBe(409);
    expect(row().n1).toBe('Golda Meir');
    expect(res.text).toMatch(/name="n1"[^>]*value="Golda Meir"/);
    expect(res.text).toMatch(/name="n2"[^>]*value="Golda Meyerson"/);
  });

  it('a stale resubmit of unchanged content is harmless', async () => {
    const res = await post([GOLDA], {seq: '3'});
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('conflict-alert');
    expect(row().seq).toBe(5);
    expect(formSeq(res.text)).toBe('6');
  });

  it('a stale form that keeps every DB entry saves, and keeps em', async () => {
    // e.g. the email modal (AJAX) set em and bumped seq after this page loaded
    mysql.mockData.yahrzeitCalendars[ID].contents.em = 'owner@example.com';
    const res = await post([GOLDA, BEN], {seq: '5', em: ''});
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('conflict-alert');
    expect(row().n2).toBe('David Ben-Gurion');
    expect(row().em).toBe('owner@example.com');
    expect(row().seq).toBe(6);
  });

  it('deleting every entry from a stale form is blocked', async () => {
    const before = structuredClone(row());
    const res = await post([], {seq: '5'});
    expect(res.status).toBe(409);
    expect(row()).toEqual(before);
    expect(res.text).toMatch(/name="n1"[^>]*value="Golda Meir"/);
  });

  it('deleting every entry from a current form works', async () => {
    const res = await post([], {seq: '6'});
    expect(res.status).toBe(200);
    expect(row().n1).toBeUndefined();
    expect(row().seq).toBe(6);
  });

  it('a POST with no seq (API client) is not checked, but seq still advances', async () => {
    const res = await post([BEN], {});
    expect(res.status).toBe(200);
    expect(row().n1).toBe('David Ben-Gurion');
    expect(row().seq).toBe(6);
  });

  it('a save that loses the race after its SELECT is retried and then caught', async () => {
    const orig = mysql.query2.bind(mysql);
    let raced = false;
    mysql.query2 = async (ctx, options) => {
      if (!raced && options.sql.startsWith('UPDATE yahrzeit SET updated = NOW(), contents = ?')) {
        raced = true;
        // another request saves first, adding Ben-Gurion
        Object.assign(row(), {x2: '1973-12-01', n2: 'David Ben-Gurion', t2: 'y', s2: 0, seq: 6});
      }
      return orig(ctx, options);
    };
    const res = await post([GOLDA, RABIN], {seq: '6'});
    expect(raced).toBe(true);
    expect(res.status).toBe(409);
    expect(row().n2).toBe('David Ben-Gurion');
    expect(row().n3).toBeUndefined();
    expect(formSeq(res.text)).toBe('7');
  });

  it('new calendars still save with seq 1', async () => {
    const res = await request(server).post('/yahrzeit').type('form')
        .send(formBody([GOLDA], {seq: '1', ulid: ''}));
    expect(res.status).toBe(200);
    const id = res.text.match(/name="ulid" value="(\w{26})"/)[1];
    expect(mysql.mockData.yahrzeitCalendars[id].contents.seq).toBe(1);
    expect(formSeq(res.text)).toBe('2');
  });

  it('adding an email to the calendar bumps seq', async () => {
    const res = await request(server).post('/yahrzeit/email').type('form')
        .send({v: '1', type: 'Yahrzeit', ulid: ID, em: 'someone@example.com'});
    expect(res.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 10)); // fire-and-forget UPDATE
    expect(row().em).toBe('someone@example.com');
    expect(row().seq).toBe(6);
  });
});

describe('mergeYahrzeitContents / countLostEntries', () => {
  const current = {x1: '1978-12-08', n1: 'Golda Meir', t1: 'y', s1: 0,
    x2: '1973-12-01', n2: 'David Ben-Gurion', t2: 'y', s2: 0, years: 20, em: 'a@example.com'};

  it('counts entries the submission would drop', () => {
    expect(countLostEntries(current, {x1: '1978-12-08', n1: ' Golda Meir ', t1: 'y', s1: 0})).toBe(1);
    expect(countLostEntries(current, {...current, years: 5})).toBe(0);
    expect(countLostEntries(current, {})).toBe(2);
    // sunset flag and type are part of an entry's identity
    expect(countLostEntries({x1: '1978-12-08', n1: 'A', t1: 'y', s1: 1},
        {x1: '1978-12-08', n1: 'A', t1: 'y', s1: 0})).toBe(1);
    expect(countLostEntries({x1: '1978-12-08', n1: 'A', t1: 'b'},
        {x1: '1978-12-08', n1: 'A', t1: 'y'})).toBe(1);
  });

  it('unions entries, renumbers, takes settings from the submission and em from the DB', () => {
    const submitted = {x3: '1995-11-04', n3: 'Yitzhak Rabin', t3: 'y', s3: 1,
      x7: '1978-12-08', n7: 'Golda Meir', t7: 'y', s7: 0, years: 5, yizkor: 'on'};
    expect(mergeYahrzeitContents(current, submitted)).toEqual({
      x1: '1978-12-08', n1: 'Golda Meir', t1: 'y', s1: 0,
      x2: '1973-12-01', n2: 'David Ben-Gurion', t2: 'y', s2: 0,
      x3: '1995-11-04', n3: 'Yitzhak Rabin', t3: 'y', s3: 1,
      years: 5, yizkor: 'on', em: 'a@example.com',
    });
  });
});
