// Lints EJS templates against a "logic-free" subset that maps one-to-one onto
// Go's html/template, so a page that passes can be ported mechanically and its
// view model (plain JSON) becomes the contract between the two.
//
//   node tools/viewmodel/lint-templates.js              # report every file
//   node tools/viewmodel/lint-templates.js FILE...      # report these files
//   node tools/viewmodel/lint-templates.js --update-baseline
//
// Allowed tags, and their Go equivalents:
//
//   <%= PATH %>                         {{.Path}}
//   <%- PATH %>  (name ends Html/Json)  {{.PathHtml}} (a template.HTML field)
//   <% if (PATH) { %>                   {{if .Path}}
//   <% if (!PATH) { %>                  {{if not .Path}}
//   <% } else if (PATH) { %>            {{else if .Path}}
//   <% } else { %>                      {{else}}
//   <% } %>                             {{end}}
//   <% for (const x of PATH) { %>       {{range .Path}} (x is then ".")
//   <%- await include('f.ejs') %>       {{template "f" .}}
//   <%- await include('f.ejs', {k: PATH, k2: 'lit'}) %>
//                                       {{template "f" (dict "K" .Path ...)}}
//   <%# comment %>                      {{/* comment */}}
//
// where PATH is `locals.a.b`, `x.a.b` (a loop variable) or `locals.a[640]`.
// Anything else -- method calls, operators, comparisons, `const`, `||`
// defaults, ternaries -- is a violation: compute it in the page's view-model
// function instead. Raw (`<%-`) output is limited to fields named `...Html`
// or `...Json`, which marks every pre-escaped string at its source and makes
// XSS review a grep.
//
// test/templateLint.test.js enforces this: files listed in STRICT_TEMPLATES
// and any template not in the baseline must have zero violations, and every
// other file may not exceed its count in template-lint-baseline.json. When you
// clean up a template, run with --update-baseline to ratchet the count down.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const VIEWS_DIR = path.resolve(HERE, '../../views');
export const BASELINE_FILE = path.join(HERE, 'template-lint-baseline.json');

/** Templates that have been converted and must stay at zero violations. */
export const STRICT_TEMPLATES = [
  'holidayDetail.ejs',
  'partials/holidayDetailBreadcrumb.ejs',
  'partials/holidayBreadcrumbStructured.ejs',
];

const IDENT = '[A-Za-z_$][\\w$]*';
const PATH = `${IDENT}(?:\\.${IDENT}|\\[\\d+\\])*`;
const LIT = `'[^'\\\\]*'`;
const reEscaped = new RegExp(`^${PATH}$`);
const reRaw = new RegExp(`^${PATH}(?:Html|Json)$`);
const reInclude = new RegExp(
    `^await include\\(${LIT}(?:,\\s*\\{(?:\\s*${IDENT}:\\s*(?:${PATH}|${LIT})\\s*,?)*\\s*\\})?\\)$`);
const reCode = [
  new RegExp(`^if \\(!?${PATH}\\) \\{$`),
  new RegExp(`^\\} else if \\(!?${PATH}\\) \\{$`),
  /^\} else \{$/,
  /^\}$/,
  new RegExp(`^for \\(const ${IDENT} of ${PATH}\\) \\{$`),
];

/**
 * @param {string} body tag contents
 * @return {string}
 */
function normalize(body) {
  return body
      .replace(/\/\/[^\n'"]*$/, '') // trailing line comment
      .replaceAll(/\s+/g, ' ')
      .trim();
}

/**
 * @typedef {Object} Violation
 * @property {number} line 1-based
 * @property {string} tag the offending tag
 * @property {string} reason
 */

/**
 * @param {string} src template source
 * @return {Violation[]}
 */
export function lintTemplate(src) {
  const violations = [];
  for (const m of src.matchAll(/<%([_=\-#]?)([\s\S]*?)[_-]?%>/g)) {
    const [tag, kind, rawBody] = m;
    if (kind === '#') continue;
    const body = normalize(rawBody);
    let reason = null;
    if (kind === '=') {
      if (!reEscaped.test(body)) {
        reason = 'escaped output must be a plain field path';
      }
    } else if (kind === '-') {
      if (!reRaw.test(body) && !reInclude.test(body)) {
        reason = reEscaped.test(body) ?
          'raw output must be a field named ...Html or ...Json' :
          'raw output must be a ...Html/...Json field or an include()';
      }
    } else if (!reCode.some((re) => re.test(body))) {
      reason = 'logic in template: only if/else/for-of on a field path';
    }
    if (reason) {
      const line = src.substring(0, m.index).split('\n').length;
      violations.push({line, tag: tag.replaceAll(/\s+/g, ' ').substring(0, 120), reason});
    }
  }
  return violations;
}

/**
 * @return {string[]} template paths relative to VIEWS_DIR, sorted
 */
export function listTemplates() {
  return fs.readdirSync(VIEWS_DIR, {recursive: true})
      .filter((f) => f.endsWith('.ejs'))
      .map((f) => f.split(path.sep).join('/'))
      .sort();
}

/**
 * @return {Object<string, number>} violation count per template
 */
export function countAll() {
  const counts = {};
  for (const f of listTemplates()) {
    const n = lintTemplate(fs.readFileSync(path.join(VIEWS_DIR, f), 'utf8')).length;
    if (n) counts[f] = n;
  }
  return counts;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === '--update-baseline') {
    const counts = countAll();
    for (const f of STRICT_TEMPLATES) {
      if (counts[f]) {
        console.error(`${f} is strict but has ${counts[f]} violations`);
        process.exit(1);
      }
    }
    fs.writeFileSync(BASELINE_FILE, JSON.stringify(counts, null, 2) + '\n');
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    console.log(`wrote ${BASELINE_FILE}: ${total} violations in ${Object.keys(counts).length} files`);
  } else {
    const files = args.length ? args.map((f) => path.relative(VIEWS_DIR, path.resolve(f))) :
      listTemplates();
    let total = 0;
    for (const f of files) {
      const v = lintTemplate(fs.readFileSync(path.join(VIEWS_DIR, f), 'utf8'));
      total += v.length;
      for (const {line, tag, reason} of v) {
        console.log(`views/${f}:${line}: ${reason}\n    ${tag}`);
      }
    }
    console.log(`${total} violations`);
    process.exitCode = total && args.length ? 1 : 0;
  }
}
