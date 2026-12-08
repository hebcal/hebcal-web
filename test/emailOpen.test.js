import {describe, it, expect, beforeAll, afterEach, vi} from 'vitest';
import request from 'supertest';
import {app} from '../src/app-www.js';
import {MockMysqlDb} from './mock-mysql.js';
import {makeServer} from './testServer.js';

const server = makeServer(app);
const MSGID = '55043r2mjpnbdtcmmen32yjp.mx7a10ql';

let mysql;
beforeAll(() => {
  mysql = new MockMysqlDb();
  app.context.mysql = mysql;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('/email/open', () => {
  it('records the open and answers the GIF', async () => {
    const spy = vi.spyOn(mysql, 'query');
    const response = await request(server)
        .get(`/email/open?msgid=${MSGID}&loc=Paris`);
    expect(response.status).toBe(200);
    expect(response.type).toBe('image/gif');
    await vi.waitFor(() => {
      const call = spy.mock.calls.find(([sql]) =>
        typeof sql === 'string' && sql.includes('INSERT INTO email_open'));
      expect(call).toBeDefined();
      expect(call[1][0]).toBe(MSGID);
      expect(call[1][2]).toBe('Paris');
    });
  });

  it('does not wait for the insert', async () => {
    let resolveInsert;
    vi.spyOn(mysql, 'query').mockImplementation(() =>
      new Promise((resolve) => {
        resolveInsert = resolve;
      }));
    const response = await request(server).get(`/email/open?msgid=${MSGID}`);
    expect(response.status).toBe(200);
    expect(response.type).toBe('image/gif');
    expect(resolveInsert).toBeTypeOf('function'); // insert started, still pending
    resolveInsert({insertId: 1});
  });

  it('still answers the GIF when the insert fails', async () => {
    vi.spyOn(mysql, 'query').mockRejectedValue(new Error('db down'));
    const warn = vi.spyOn(app.context.logger, 'warn');
    const response = await request(server).get(`/email/open?msgid=${MSGID}`);
    expect(response.status).toBe(200);
    expect(response.type).toBe('image/gif');
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith(
          expect.objectContaining({msgid: MSGID}), 'email_open insert failed');
    });
  });

  it('answers the GIF without a msgid and writes nothing', async () => {
    const spy = vi.spyOn(mysql, 'query');
    const response = await request(server).get('/email/open');
    expect(response.status).toBe(200);
    expect(response.type).toBe('image/gif');
    expect(spy).not.toHaveBeenCalled();
  });
});
