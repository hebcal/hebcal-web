import {describe, it, expect, beforeAll} from 'vitest';
import request from 'supertest';
import {app} from '../src/app-www.js';
import {MockMysqlDb} from './mock-mysql.js';
import {makeServer} from './testServer.js';
import {signValue, SESSION_COOKIE} from '../src/session.js';

const server = makeServer(app);
const SECRET = 'email-google-secret';
let mysql;

beforeAll(() => {
  mysql = new MockMysqlDb();
  app.context.mysql = mysql;
  app.context.iniConfig['hebcal.session.secret'] = SECRET;
  // Enable Google login so the "Sign in with Google" button renders.
  app.context.iniConfig['hebcal.google.oauth.client_id'] = 'test-client-id';
  app.context.iniConfig['hebcal.google.oauth.client_secret'] = 'test-client-secret';
});

function cookie(sid) {
  return `${SESSION_COOKIE}=${signValue(sid, SECRET)}`;
}

// A geonameid the test GeoDb resolves (same one the other email tests use).
const GEONAMEID = '293397';

describe('Google sign-in on /email', () => {
  it('pre-fills the signed-in email and marks the page private on GET', async () => {
    const sid = '1'.repeat(32);
    mysql.seedSession({userId: 'ug1', email: 'signed@example.com', sessionId: sid});
    const res = await request(server).get('/email').set('Cookie', cookie(sid));
    expect(res.status).toBe(200);
    expect(res.text).toContain('signed@example.com');
    expect(res.headers['cache-control']).toContain('private');
  });

  it('shows a Google sign-in button to anonymous visitors', async () => {
    const res = await request(server).get('/email');
    expect(res.status).toBe(200);
    expect(res.text).toContain('/login/google?next=');
    expect(res.text).toContain('class="signin-tile"');
    expect(res.text).toContain('>Sign in with</p>');
  });

  it('hides the sign-in buttons for an active subscriber arriving via ?e=', async () => {
    const e = Buffer.from('nobody@example.com').toString('base64');
    const res = await request(server).get(`/email?e=${encodeURIComponent(e)}&modify=1`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('nobody@example.com');
    expect(res.text).not.toContain('/login/google?next=');
  });

  it('still shows sign-in buttons when ?e= is not an active subscriber', async () => {
    const e = Buffer.from('verify@example.com').toString('base64');
    const res = await request(server).get(`/email?e=${encodeURIComponent(e)}`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('/login/google?next=');
  });

  it('shows the signed-in notice when the form is for the user\'s own address', async () => {
    const sid = '5'.repeat(32);
    mysql.seedSession({userId: 'ug5', email: 'Fresh@Example.com', sessionId: sid});
    const e = Buffer.from('fresh@example.com').toString('base64');
    const res = await request(server)
        .get(`/email?e=${encodeURIComponent(e)}&modify=1`)
        .set('Cookie', cookie(sid));
    expect(res.status).toBe(200);
    expect(res.text).toContain('Signed in as');
  });

  it('hides the signed-in notice when updating an active subscription', async () => {
    const sid = '7'.repeat(32);
    mysql.seedSession({userId: 'ug7', email: 'Nobody@Example.com', sessionId: sid});
    const e = Buffer.from('nobody@example.com').toString('base64');
    for (const url of [`/email?e=${encodeURIComponent(e)}&modify=1`, '/email?em=nobody@example.com']) {
      const res = await request(server).get(url).set('Cookie', cookie(sid));
      expect(res.status).toBe(200);
      expect(res.text).toContain('nobody@example.com');
      expect(res.text).not.toContain('Signed in as');
    }
  });

  it('hides the signed-in notice when ?e= names a different address', async () => {
    const sid = '6'.repeat(32);
    mysql.seedSession({userId: 'ug6', email: 'me@example.com', sessionId: sid});
    const e = Buffer.from('nobody@example.com').toString('base64');
    const res = await request(server)
        .get(`/email?e=${encodeURIComponent(e)}&modify=1`)
        .set('Cookie', cookie(sid));
    expect(res.status).toBe(200);
    expect(res.text).toContain('nobody@example.com');
    expect(res.text).not.toContain('Signed in as');
    expect(res.text).not.toContain('/login/google?next=');
  });

  it('activates immediately (no verification email) when the address matches the signed-in user', async () => {
    const sid = '2'.repeat(32);
    mysql.seedSession({userId: 'ug2', email: 'match@example.com', sessionId: sid});
    const res = await request(server)
        .post('/email')
        .set('Cookie', cookie(sid))
        .type('form')
        .send({cfg: 'json', v: '1', modify: '1', em: 'match@example.com',
          geo: 'geonameid', geonameid: GEONAMEID});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ok: true, verified: true});
    const id = mysql.mockData.emailsByAddress['match@example.com'];
    expect(mysql.mockData.subscriptions[id].email_status).toBe('active');
  });

  it('matches the signed-in email case-insensitively', async () => {
    const sid = '3'.repeat(32);
    mysql.seedSession({userId: 'ug4', email: 'Mixed@Example.com', sessionId: sid});
    const res = await request(server)
        .post('/email')
        .set('Cookie', cookie(sid))
        .type('form')
        .send({cfg: 'json', v: '1', modify: '1', em: 'mixed@example.com',
          geo: 'geonameid', geonameid: GEONAMEID});
    expect(res.body).toMatchObject({ok: true, verified: true});
  });

  it('still requires email verification when the address differs from the signed-in user', async () => {
    const sid = '4'.repeat(32);
    mysql.seedSession({userId: 'ug3', email: 'me@example.com', sessionId: sid});
    const res = await request(server)
        .post('/email')
        .set('Cookie', cookie(sid))
        .type('form')
        .send({cfg: 'json', v: '1', modify: '1', em: 'someone-else@example.com',
          geo: 'geonameid', geonameid: GEONAMEID});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ok: true});
    expect(res.body.verified).toBeUndefined();
    const id = mysql.mockData.emailsByAddress['someone-else@example.com'];
    expect(mysql.mockData.subscriptions[id].email_status).toBe('pending');
  });

  it('uses email verification for anonymous subscribers', async () => {
    const res = await request(server)
        .post('/email')
        .type('form')
        .send({cfg: 'json', v: '1', modify: '1', em: 'anon@example.com',
          geo: 'geonameid', geonameid: GEONAMEID});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ok: true});
    expect(res.body.verified).toBeUndefined();
  });
});
