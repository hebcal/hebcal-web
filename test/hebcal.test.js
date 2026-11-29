/* eslint-disable max-len */
import {describe, it, expect, beforeAll, afterAll} from 'vitest';
import request from 'supertest';
import {app} from '../src/app-www.js';
import {injectZipsMock} from './zipsMock.js';
import {expectConditionalEtag} from './conditionalEtag.js';
import {makeServer} from './testServer.js';

const server = makeServer(app);

describe('Hebcal Routes', () => {
  it('should return 200 for /hebcal with valid params', async () => {
    const response = await request(server)
        .get('/hebcal?c=on&geo=geoname&geonameid=5128581&m=50&maj=on&mf=on&min=on&mod=on&nx=on&s=on&ss=on&v=1&year=2023');
    expect(response.status).toBe(200);
    expect(response.type).toContain('html');
  });

  it('should return HTML with hebrewMonths and gematriyaNumerals opts when mm=2', async () => {
    const response = await request(server)
        .get('/hebcal?v=1&maj=on&min=on&nx=on&year=2026&month=3&mm=2');
    expect(response.status).toBe(200);
    expect(response.type).toContain('html');

    // Template embeds opts as JSON: window.hebcal.opts={...}
    // mm=2 sets both hebrewMonths and gematriyaNumerals in the opts
    expect(response.text).toContain('"hebrewMonths":true');
    expect(response.text).toContain('"gematriyaNumerals":true');
  });
});

describe('formats served by hebcal-api-go', () => {
  it.each([
    '/hebcal?v=1&cfg=json&maj=on&year=2026',
    '/hebcal?v=1&cfg=fc&maj=on&start=2026-03-01&end=2026-04-12',
    '/hebcal?v=1&cfg=ics&maj=on&year=2026',
    '/hebcal?v=1&cfg=csv&maj=on&year=2026',
    '/hebcal?v=1&cfg=e&maj=on&year=2026',
    '/hebcal?v=1&cfg=e2&maj=on&year=2026',
    '/hebcal/v3/?v=1&cfg=json&maj=on&year=2026',
  ])('returns 501 for %s', async (url) => {
    const response = await request(server).get(url);
    expect(response.status).toBe(501);
  });
});

describe('ZIP code lookup with mock database', () => {
  let teardown;
  beforeAll(() => {
    teardown = injectZipsMock(app.context.db);
  });
  afterAll(() => teardown());

  it('returns HTML calendar with city name for /hebcal?zip=90210', async () => {
    const response = await request(server)
        .get('/hebcal?v=0&zip=90210&m=1&M=off&year=2023&c=on&s=on&maj=on&min=on&mod=on&mf=on&ss=on&nx=on&geo=zip');
    expect(response.status).toBe(200);
    expect(response.type).toContain('html');
    expect(response.text).toContain('Beverly Hills');
  });
});

describe('Hebcal output formats', () => {
  it.each([
    {cfg: 'rss', type: 'xml', text: '<rss', what: 'RSS XML'},
  ])('should return $what with cfg=$cfg', async ({cfg, type, text}) => {
    const response = await request(server)
        .get(`/hebcal?v=1&cfg=${cfg}&maj=on&year=2026&month=3`);
    expect(response.status).toBe(200);
    expect(response.type).toContain(type);
    expect(response.text).toContain(text);
  });

  it('should send X-Content-Type-Options: nosniff', async () => {
    const response = await request(server)
        .get('/hebcal?v=1&cfg=rss&maj=on&year=2026&month=3');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('Hebcal error handling', () => {
  it.each([
    ['Gregorian year > 9999', '/hebcal?v=1&maj=on&year=10000'],
    ['Hebrew year > 13760', '/hebcal?v=1&maj=on&yt=H&year=13761'],
    ['invalid year with v=1', '/hebcal?v=1&maj=on&year=INVALID'],
  ])('should return a 400 HTML form for %s', async (why, url) => {
    const response = await request(server).get(url);
    expect(response.status).toBe(400);
    expect(response.type).toContain('html');
  });

  it('should return 400 with error message in HTML when no event types selected', async () => {
    const response = await request(server)
        .get('/hebcal?v=1&maj=off&min=off&mod=off&nx=off&ss=off&mf=off&s=off&c=off&year=2026&month=3');
    expect(response.status).toBe(400);
    expect(response.type).toContain('html');
    expect(response.text).toContain('Please select at least one event option');
  });

  const futureWarn = 'You are viewing <strong>Gregorian</strong> year 5764';
  const futureWarnGeonameid = '5128581';
  it('should warn about far-future Gregorian year with explicit yt=G', async () => {
    const response = await request(server)
        .get(`/hebcal?geonameid=${futureWarnGeonameid}&maj=on&nx=on&s=on&ss=on&td=8.5&v=1&year=5764&yt=G`);
    expect(response.status).toBe(200);
    expect(response.text).toContain(futureWarn);
    expect(response.text).toContain('Hebrew year 5764');
  });

  it('should warn about far-future Gregorian year when yt is missing (implicit G)', async () => {
    const response = await request(server)
        .get(`/hebcal?geonameid=${futureWarnGeonameid}&maj=on&nx=on&s=on&ss=on&td=8.5&v=1&year=5764`);
    expect(response.status).toBe(200);
    expect(response.text).toContain(futureWarn);
    // Missing yt is implicitly Gregorian, so the Hebrew-year suggestion still shows.
    expect(response.text).toContain('Hebrew year 5764');
  });

  it('should warn about far-future Gregorian dates with start/end (no yt or year)', async () => {
    const response = await request(server)
        .get(`/hebcal?geonameid=${futureWarnGeonameid}&maj=on&nx=on&s=on&ss=on&td=8.5&v=1&start=5764-01-01&end=5765-12-12`);
    expect(response.status).toBe(200);
    expect(response.text).toContain(futureWarn);
    // No year param to convert, so no Hebrew-year suggestion link.
    expect(response.text).not.toContain('Hebrew year 5764');
  });

  it('should not warn for a Hebrew year in that range (yt=H)', async () => {
    const response = await request(server)
        .get(`/hebcal?geonameid=${futureWarnGeonameid}&maj=on&nx=on&s=on&ss=on&td=8.5&v=1&year=5764&yt=H`);
    expect(response.status).toBe(200);
    expect(response.text).not.toContain('is <strong>Gregorian</strong> year');
    expect(response.text).not.toContain(futureWarn);
  });
});

describe('Hebcal HTML rendering options', () => {
  it('should render HTML calendar for date range using start/end params', async () => {
    const response = await request(server)
        .get('/hebcal?v=1&maj=on&start=2026-03-01&end=2026-03-31&set=off');
    expect(response.status).toBe(200);
    expect(response.type).toContain('html');
  });

  it('should render HTML calendar with Hebrew locale (lg=he)', async () => {
    const response = await request(server)
        .get('/hebcal?v=1&maj=on&year=2026&month=3&lg=he&set=off');
    expect(response.status).toBe(200);
    expect(response.type).toContain('html');
  });

  it('should set Cache-Control header when set=off prevents cookie writing', async () => {
    const response = await request(server)
        .get('/hebcal?v=1&maj=on&year=2026&month=3&set=off');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBeDefined();
  });
});


describe('304 Not Modified (ETag / If-None-Match)', () => {
  it.each([
    ['cfg=rss', '/hebcal?v=1&cfg=rss&maj=on&year=2026&month=3'],
    ['HTML calendar (no cfg)', '/hebcal?v=1&maj=on&year=2026&month=3&set=off'],
  ])('handles conditional requests for %s', async (what, url) => {
    await expectConditionalEtag(server, url);
  });
});

describe('/hebcal far-future years', () => {
  // Daily-learning calendars are computed by walking forward from each cycle's
  // start date, so their cost grows linearly with distance from that epoch:
  // Gregorian year 9999 renders in ~4ms without them and ~8.7s with them. That
  // work is synchronous, so a single such request blocked the event loop for
  // every other request on the process and outlasted the 8s timeout, which
  // cannot fire while synchronous code runs.
  //
  // Far-future calendars themselves are legitimate and still render; only the
  // learning calendars are dropped, since those cycles began in the 20th and
  // 21st centuries and mean nothing millennia out.
  const learning = '&F=on&myomi=on&dpy=on&nyomi=on&dty=on&dps=on&d929=on' +
    '&dr1=on&dr3=on&yyomi=on&dcc=on&dshl=on&ayd=on&dw=on&dpa=on&ahsy=on&dksa=on&dtn=on';
  const cal = (year, extra = '') =>
    `/hebcal?v=1&year=${year}&yt=G&maj=on&min=on&nx=on&ss=on&s=on${extra}`;

  it.each([
    ['html', ''],
  ])('still renders a far-future calendar (%s)', async (why, suffix) => {
    const response = await request(server).get(cal(9999, learning + suffix));
    expect(response.status).toBe(200);
  });

  it('still rejects out-of-range years for .rss, as before', async () => {
    const response = await request(server).get(cal(9999, '&cfg=rss'));
    expect(response.status).toBe(410);
  });
});

describe('download links are not exposed to non-JS clients', () => {
  // Absolute download.hebcal.com URLs (or their dev equivalents) in the HTML
  // invite crawlers to fetch every .pdf/.ics variant; the links are filled in
  // client-side from the host-less #dlURLs JSON instead.
  const absDlUrl = /(download\.hebcal\.com|127\.0\.0\.1:808[12])(\/|%2F)v[34](\/|%2F)/;
  for (const url of [
    '/hebcal?v=1&maj=on&min=on&nx=on&c=on&geonameid=5391811&year=now&month=x',
    '/holidays/2026-2027',
  ]) {
    it(url, async () => {
      const response = await request(server).get(url);
      expect(response.status).toBe(200);
      expect(response.text).not.toMatch(absDlUrl);
      const json = response.text.match(/<script type="application\/json" id="dlURLs">([\s\S]*?)<\/script>/);
      const dl = JSON.parse(json[1]);
      expect(dl.subical).toMatch(/^\/v4\//);
      expect(new URL(dl.subical, dl.host).hostname).toBe('127.0.0.1');
      expect(response.text).toContain('id="dl-ios-alt"');
      expect(response.text).toContain('data-hebcal-src="ics1year"');
    });
  }
});

it('fridge.cgi link has no href in the HTML', async () => {
  const response = await request(server).get('/hebcal?v=1&maj=on&min=on&nx=on&c=on&geonameid=5391811&year=now&month=x');
  expect(response.status).toBe(200);
  expect(response.text).not.toMatch(/href="\/shabbat\/fridge\.cgi/);
  expect(response.text).toContain('data-hebcal-src="fridge"');
  const json = response.text.match(/<script type="application\/json" id="dlURLs">([\s\S]*?)<\/script>/);
  const dl = JSON.parse(json[1]);
  expect(dl.fridge).toMatch(/^\/shabbat\/fridge\.cgi\?geonameid=5391811&/);
});

describe('multi-year .ics download button', () => {
  for (const [url, filename, title] of [
    ['/hebcal?v=1&year=2019&yt=G&i=off&maj=on&min=on&nx=on&mf=on&ss=on&mod=on&mm=0&lg=s&c=off&geo=none', 'hebcal_2019_2025.ics', '2019-2025'],
    ['/hebcal?v=1&year=5787&yt=H&i=off&maj=on&min=on&nx=on&mf=on&ss=on&mod=on&lg=s&c=off&geo=none', 'hebcal_5787h_5793h.ics', '5787-5793'],
    ['/sedrot/5787?i=off', 'hebcal_5787h_5791h.ics', '5787-5791'],
    ['/omer/5787', 'hebcal_5787h_5789h.ics', '5787-5789'],
  ]) {
    it(url, async () => {
      const response = await request(server).get(url);
      expect(response.status).toBe(200);
      for (const id of ['dl-ios', 'dl-ol-ics', 'dl-gcal']) {
        expect(response.text).toContain(`id="${id}-multi"`);
      }
      expect(response.text).toContain(`download="${filename}"`);
      expect(response.text).toContain(`Download ${title}</a>`);
      expect(response.text).toContain('data-hebcal-src="icsMultiYear"');
      const json = response.text.match(/<script type="application\/json" id="dlURLs">([\s\S]*?)<\/script>/);
      const dl = JSON.parse(json[1]);
      expect(dl.icsMultiYear).toMatch(new RegExp(`^/v4/.+/${filename.replace('.', '\\.')}$`));
    });
  }

  it('is omitted when the inferred numYears is 1', async () => {
    // two daily learning options reduce numYears to 1
    const response = await request(server).get('/hebcal?v=1&year=2019&yt=G&maj=on&F=on&myomi=on&geo=none');
    expect(response.status).toBe(200);
    expect(response.text).toContain('id="dl-ios-alt"');
    expect(response.text).not.toContain('id="dl-ios-multi"');
    expect(response.text).not.toContain('data-hebcal-src="icsMultiYear"');
    expect(response.text).not.toContain('"icsMultiYear":');
  });
});
