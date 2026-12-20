import {describe, it, expect} from 'vitest';
import request from 'supertest';
import {app} from '../src/app-www.js';
import {makeServer} from './testServer.js';

const server = makeServer(app);

describe('Converter Routes', () => {
  it('should return 200 for GET /converter with Hebrew date', async () => {
    const response = await request(server)
        .get('/converter?h2g=1&hd=10&hm=Av&hy=6872');
    expect(response.status).toBe(200);
    expect(response.type).toContain('html');
  });

  it('renders precomputed CSV, holidays and future-year links', async () => {
    const response = await request(server)
        .get('/converter?hd=10&hm=Av&hy=5786&h2g=1&i=on');
    expect(response.status).toBe(200);
    expect(response.text).toContain('href="/converter/csv?hd=10&amp;hm=Av&amp;hy=5786&amp;h2g=1"');
    expect(response.text).toContain('href="/holidays/2025-2026?i=on"');
    expect(response.text).toContain('<a href="/converter?hd=10&amp;hm=Av&amp;hy=5787&amp;i=on&amp;h2g=1">10 Av 5787</a>');
    expect(response.text).toContain('<option selected value="7">07-Jul</option>');
  });

  it('omits CSV and holidays links outside 1752-2499', async () => {
    const response = await request(server)
        .get('/converter?gd=1&gm=1&gy=1500&g2h=1');
    expect(response.status).toBe(200);
    expect(response.text).not.toContain('/converter/csv');
    expect(response.text).not.toContain('Calendar &raquo;</a>');
  });

  it('styles the localized after-sunset suffix separately', async () => {
    const response = await request(server)
        .get('/converter?gd=2&gm=12&gy=2026&gs=on&g2h=1&lg=he');
    expect(response.status).toBe(200);
    expect(response.text).toMatch(/<span class="text-nowrap">[^<]+2026<\/span> <span class="smaller text-nowrap text-burgundy">[^<]+<\/span>/);
  });

  it('links to the Yahrzeit calculator for 30 Kislev', async () => {
    const response = await request(server)
        .get('/converter?hd=30&hm=Kislev&hy=5785&h2g=1');
    expect(response.status).toBe(200);
    expect(response.text).toContain('href="/yahrzeit?y1=2024&amp;m1=12&amp;d1=31&amp;s1=off"');
  });

  // ?cfg=xml and ?cfg=json are served exclusively by hebcal-api-go now.
  it('should return 501 for GET /converter?cfg=json', async () => {
    const response = await request(server)
        .get('/converter?cfg=json&gy=2025&gm=12&gd=24&g2h=1');
    expect(response.status).toBe(501);
  });

  it('should return 501 for GET /converter?cfg=xml', async () => {
    const response = await request(server)
        .get('/converter/?cfg=xml&gy=2025&gm=12&gd=24&g2h=1');
    expect(response.status).toBe(501);
  });

  it('should treat cfg=html like no cfg', async () => {
    const response = await request(server)
        .get('/converter?cfg=html&gy=2025&gm=12&gd=24&g2h=1');
    expect(response.status).toBe(200);
    expect(response.type).toBe('text/html');
  });

  it('should return 400 for any other cfg value', async () => {
    for (const cfg of ['converter', "json'%20AND%202*3*8=6*8%20AND%20'b5c6'='b5c6", 'HttP://bxss.me/t/xss.html%3F%2500', 'JSON']) {
      const response = await request(server)
          .get(`/converter?cfg=${cfg}&gy=2025&gm=12&gd=24&g2h=1`);
      expect(response.status).toBe(400);
    }
  });

  it('should return 400 for a date range without cfg=json', async () => {
    const response = await request(server)
        .get('/converter?start=2022-09-21&end=2022-09-26');
    expect(response.status).toBe(400);
    expect(response.text).toContain('Date range conversion is only available with cfg=json');
  });
});

describe('Converter CSV Route', () => {
  // /converter/csv is served exclusively by hebcal-api-go.
  it('should return 501 for GET /converter/csv', async () => {
    const response = await request(server)
        .get('/converter/csv?hd=4&hm=Tevet&hy=5786&h2g=1');
    expect(response.status).toBe(501);
  });

  it('should return 501 for POST /converter/csv', async () => {
    const response = await request(server)
        .post('/converter/csv');
    expect(response.status).toBe(501);
  });
});

describe('Duplicate query parameters', () => {
  // Regression: this exact URL threw a 500 because lg arrived as ['hn','h']
  // instead of a scalar. fixup0 now collapses every array-valued param.
  it('should not 500 when a param appears twice with different values', async () => {
    const response = await request(server)
        .get('/converter?g2h=1&g2h=1&gd=25&gm=12&gs=on&gy=2025&lg=hn&lg=h');
    expect(response.status).toBe(200);
  });
});
