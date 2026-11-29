import {describe, it, expect, beforeAll, afterAll} from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ejs from 'ejs';
import {makeRenderer, useRender} from '../src/render.js';

let root;

function write(rel, src) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), {recursive: true});
  fs.writeFileSync(p, src);
}

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'hebcal-render-'));
  write('page.ejs', [
    '<title><%= locals.title %></title>',
    '<%- await include(\'partials/head.ejs\', {extra: \'x&y\'}) -%>',
    '<%- await include(\'partials/plain\') %>',
    '<style><%- await include(locals.css) %></style>',
    '<% for (const n of locals.items) { -%>',
    '<li><%= n %></li>',
    '<% } -%>',
    '<%# a comment %>',
    '<%- locals.missing %>|<%= locals.missing %>|',
  ].join('\n'));
  // relative include from inside partials/, and data merged with parent locals
  write('partials/head.ejs',
      '<h1><%= locals.title %> <%= locals.extra %></h1>' +
      '<%- await include(\'nested.ejs\') %>');
  // the include's data must reach its own includes, not leak back up
  write('partials/nested.ejs', '[<%= locals.extra %>]');
  write('partials/plain.ejs', '<p><%= locals.extra %></p>');
  write('partials/inline.css', 'b{color:red}');
  write('bad.ejs.txt', '<% if ( { %>');
});

afterAll(() => {
  fs.rmSync(root, {recursive: true, force: true});
});

const locals = () => ({
  title: '<Shabbat & "Havdalah">',
  css: 'partials/inline.css',
  items: [1, '<2>'],
});

describe('makeRenderer', () => {
  it('renders exactly what stock ejs renders', async () => {
    // Guards the one undocumented ejs internal render.js relies on
    // (Template#source after compile()). If an ejs upgrade changes the
    // generated code, this comparison catches it.
    const renderFile = makeRenderer(root);
    const ours = await renderFile('page', locals());
    const stock = await ejs.renderFile(path.join(root, 'page.ejs'), locals(),
        {_with: false, async: true});
    expect(ours).toBe(stock);
  });

  it('merges include data over the parent locals without leaking upward', async () => {
    const html = await makeRenderer(root)('page', locals());
    expect(html).toContain(
        '<h1>&lt;Shabbat &amp; &#34;Havdalah&#34;&gt; x&amp;y</h1>[x&amp;y]');
    expect(html).toContain('<p></p>');
    expect(html).toContain('<style>b{color:red}</style>');
    expect(html).toContain('<li>&lt;2&gt;</li>');
    expect(html).toContain('\n||');
  });

  it('passes the same locals object to an include given no data', async () => {
    const seen = [];
    const renderFile = makeRenderer(root, {
      wrapTemplate: (fn, filename) => (data, ...rest) => {
        seen.push([path.relative(root, filename), data]);
        return fn(data, ...rest);
      },
    });
    const data = locals();
    await renderFile('page', data);
    const byFile = Object.fromEntries(seen);
    expect(byFile['page.ejs']).toBe(data);
    expect(byFile['partials/head.ejs']).not.toBe(data);
    expect(byFile['partials/nested.ejs']).toBe(byFile['partials/head.ejs']);
    expect(data.extra).toBeUndefined();
  });

  it('fails at construction on a template syntax error', () => {
    fs.renameSync(path.join(root, 'bad.ejs.txt'), path.join(root, 'bad.ejs'));
    try {
      expect(() => makeRenderer(root)).toThrow(/bad\.ejs/);
    } finally {
      fs.renameSync(path.join(root, 'bad.ejs'), path.join(root, 'bad.ejs.txt'));
    }
  });
});

describe('useRender', () => {
  const app = {context: {}};
  beforeAll(() => {
    useRender(app, root);
  });

  it('merges ctx.state and sets the HTML body', async () => {
    const ctx = {state: {title: 'from state', css: 'partials/inline.css', items: []}};
    const html = await app.context.render.call(ctx, 'page', {title: 'override'});
    expect(html).toContain('<title>override</title>');
    expect(ctx.type).toBe('html');
    expect(ctx.body).toBe(html);
  });

  it('leaves the body alone when writeResp is false', async () => {
    const ctx = {state: {css: 'partials/inline.css', items: []}};
    const html = await app.context.render.call(ctx, 'page', {writeResp: false});
    expect(html).toContain('<title></title>');
    expect(ctx.body).toBeUndefined();
    expect(ctx.type).toBeUndefined();
  });
});
