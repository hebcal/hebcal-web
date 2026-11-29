import {describe, it, expect} from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {lintTemplate, listTemplates, STRICT_TEMPLATES, BASELINE_FILE, VIEWS_DIR,
} from '../tools/viewmodel/lint-templates.js';

// Ratchet for moving logic out of EJS: see tools/viewmodel/lint-templates.js.
const baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));

/**
 * @param {string} f
 * @return {import('../tools/viewmodel/lint-templates.js').Violation[]}
 */
function lint(f) {
  return lintTemplate(fs.readFileSync(path.join(VIEWS_DIR, f), 'utf8'));
}

describe('template lint', () => {
  it.each(STRICT_TEMPLATES)('%s is logic-free', (f) => {
    expect(lint(f)).toEqual([]);
    expect(baseline[f]).toBeUndefined();
  });

  it.each(listTemplates())('%s does not exceed its baseline', (f) => {
    // A template missing from the baseline (including every new one) must be
    // clean. Fixing violations? Run --update-baseline to lock the gain in.
    expect(lint(f).length).toBeLessThanOrEqual(baseline[f] || 0);
  });
});

describe('lintTemplate', () => {
  it.each([
    '<%= locals.a.b %>',
    '<%- locals.descrHtml %>',
    '<%- locals.breadcrumb.nameJson -%>',
    '<% if (locals.a) { %>x<% } else if (!item.b) { %>y<% } else { %>z<% } %>',
    '<% for (const x of locals.items) { -%><%= x.name %><% } // done %>',
    '<%- await include(\'partials/a.ejs\') -%>',
    '<%- await include(\'b.ejs\', {il: locals.il, subject: \'holiday schedule\'}) _%>',
    '<%= locals.photo.dimensions[640] %>',
    '<%# anything at all ( ) ? : %>',
  ])('allows %s', (src) => {
    expect(lintTemplate(src)).toEqual([]);
  });

  it.each([
    '<%= locals.d.format(\'YYYY\') %>',
    '<%= locals.year || \'\' %>',
    '<%= locals.il ? \'?i=on\' : \'\' %>',
    '<%- locals.descr %>',
    '<% if (locals.a === \'b\') { %>',
    '<% if (locals.a && locals.b) { %>',
    '<% const x = 1; %>',
    '<% locals.items.forEach((item) => { %>',
    '<%- await include(\'a.ejs\', {href: locals.rpath + \'?i=on\'}) %>',
  ])('rejects %s', (src) => {
    expect(lintTemplate(src)).toHaveLength(1);
  });
});
