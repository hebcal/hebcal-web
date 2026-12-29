import {describe, it, expect} from 'vitest';
import request from 'supertest';
import {app} from '../src/app-www.js';
import {makeServer} from './testServer.js';

const server = makeServer(app);

describe('301 Redirects', () => {
  it.each([
    '/shabbat/browse',
    '/holidays',
    '/sedrot',
  ])('should add trailing slash to %s with 301', async (path) => {
    const response = await request(server)
        .get(path)
        .redirects(0);
    expect(response.status).toBe(301);
    expect(response.headers.location).toMatch(new RegExp(`${path}/$`));
  });
});

describe('410 Gone Responses', () => {
  it.each([
    ['/holidays/yom-haatzmaut-4493', 'holiday after year 2999'],
    ['/sedrot/tazria-metzora-82230517', 'parsha after year 2999'],
    ['/holidays/chanukah-10069', 'holiday after year 2999'],
  ])('should return 410 for %s (%s)', async (path) => {
    const response = await request(server).get(path);
    expect(response.status).toBe(410);
  });
});

describe('HTTP Method Restrictions', () => {
  it('should return 405 for GET-only route with POST', async () => {
    const response = await request(server)
        .post('/shabbat?geonameid=293397');
    expect(response.status).toBe(405);
    expect(response.type).toContain('html');
  });

  it('should reject PUT method with 405', async () => {
    const response = await request(server)
        .put('/');
    expect(response.status).toBe(405);
    expect(response.type).toContain('html');
    expect(response.headers['allow']).toBe('GET, POST, HEAD, OPTIONS');
  });

  it('should reject DELETE method with 405', async () => {
    const response = await request(server)
        .delete('/');
    expect(response.status).toBe(405);
    expect(response.type).toContain('html');
    expect(response.headers['allow']).toBe('GET, POST, HEAD, OPTIONS');
  });
});

describe('Routes served by hebcal-api-go', () => {
  it.each([
    '/converter',
    '/converter?gy=2025&gm=12&gd=24&g2h=1',
    '/converter?cfg=json&gy=2025&gm=12&gd=24&g2h=1',
    '/converter/csv?hd=4&hm=Tevet&hy=5786&h2g=1',
    '/leyning?cfg=json&date=2026-10-17',
  ])('should return 501 for GET %s', async (path) => {
    const response = await request(server).get(path);
    expect(response.status).toBe(501);
  });
});

describe('Duplicate query parameters', () => {
  // Regression: a repeated lg once arrived as an array instead of a scalar
  // and threw a 500. fixup0 now collapses every array-valued param.
  it('should not 500 when a param appears twice with different values', async () => {
    const response = await request(server)
        .get('/?lg=h&lg=s');
    expect(response.status).toBe(200);
  });
});

describe('Error Handling', () => {
  it.each([
    ['non-existent route', '/this-does-not-exist-12345'],
    ['extra slash in holidays path', '/holidays/foo/bar/baz'],
    ['extra slash in sedrot path', '/sedrot/foo/bar'],
  ])('should return 404 for %s', async (why, path) => {
    const response = await request(server).get(path);
    expect(response.status).toBe(404);
    expect(response.type).toContain('html');
  });
});

describe('Short URL Redirects (served by hebcal-api-go)', () => {
  it.each(['/h/foo', '/s/5785/17', '/o/5783/4'])('should return 501 for %s', async (path) => {
    const response = await request(server).get(path).redirects(0);
    expect(response.status).toBe(501);
  });
});
