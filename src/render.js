// EJS renderer for app-www.js, replacing @koa/ejs.
//
// Templates never change while the process runs, so each one is compiled
// exactly once and an `include()` is a cached path lookup plus a direct call.
//
// ejs's own `include()` is the reason this exists. On every include, ejs 7
// shallow-copies the locals into a fresh null-prototype object twice (once in
// `include`, once in the compiled wrapper), as prototype-pollution hardening.
// Those copies are dictionary-mode objects, so every `locals.foo` read in the
// included template is a slow lookup too. With ~34 includes per page that
// cost ~0.19 ms per render, about half of all template execution (Nov 2026,
// w53 traffic replay). The fs.existsSync, options copy and cache lookup that
// ejs also does per include measured as noise; the copies are the whole cost.
//
// Here the locals object is passed through unchanged. An include that passes
// its own data gets `{...locals, ...data}`, like ejs. This is safe because no
// template assigns to `locals.*` (an include's additions never leak upward).
//
// Templates stay `async`: they say `await include(...)`. Making them sync was
// measured at ~0.004 ms per render, i.e. noise, so it isn't worth a codemod.
import fs from 'node:fs';
import path from 'node:path';
import ejs from 'ejs';

const AsyncFunction = (async () => {}).constructor;

/**
 * Compiles one template to the bare function ejs generates, skipping ejs's
 * own wrapper (which is where the per-include locals copies happen).
 * @param {string} filename absolute path
 * @return {Function} async (locals, escapeFn, include) => string
 */
export function compileTemplate(filename) {
  const tpl = new ejs.Template(fs.readFileSync(filename, 'utf8'), {
    filename,
    // No `with (locals)` block. Inside a `with` every identifier resolves
    // dynamically -- V8 probes the locals object first, even for ejs's own
    // __append -- which cost about a fifth of template execution time. So the
    // templates say `locals.foo`, never a bare `foo`.
    _with: false,
    async: true,
    compileDebug: false,
  });
  // `compile()` assembles the full function body into `tpl.source`. That
  // property isn't documented API; test/render.test.js fails loudly if an ejs
  // upgrade changes it.
  tpl.compile();
  return new AsyncFunction('locals, escapeFn, include, rethrow', tpl.source);
}

/**
 * Creates a renderer over a views directory. Every `.ejs` file is compiled up
 * front, so a template syntax error fails at startup rather than on the first
 * request for that page. Other included files (`.min.js`, `.css`) are
 * compiled on first use and cached from then on.
 * @param {string} root views directory
 * @param {Object} [opts]
 * @param {function(Function, string): Function} [opts.wrapTemplate] wraps each
 *   compiled template, given it and its filename; for the tools/perf and
 *   tools/codemod instrumentation
 * @return {function(string, Object): Promise<string>} renderFile
 */
export function makeRenderer(root, opts = {}) {
  root = path.resolve(root);
  /** @type {Map<string, Function>} */
  const fns = new Map();
  /** @type {Map<string, Map<string, string>>} per parent file: name -> path */
  const resolved = new Map();

  function getFn(filename) {
    let fn = fns.get(filename);
    if (!fn) {
      fn = compileTemplate(filename);
      if (opts.wrapTemplate) fn = opts.wrapTemplate(fn, filename);
      fns.set(filename, fn);
    }
    return fn;
  }

  function run(filename, locals) {
    let names = resolved.get(filename);
    if (!names) {
      names = new Map();
      resolved.set(filename, names);
    }
    const dir = path.dirname(filename);
    const include = (name, data) => {
      let target = names.get(name);
      if (!target) {
        target = path.resolve(dir, name);
        if (!path.extname(target)) target += '.ejs';
        names.set(name, target);
      }
      return run(target, data ? {...locals, ...data} : locals);
    };
    return getFn(filename)(locals, ejs.escapeXML, include);
  }

  for (const filename of fs.globSync('**/*.ejs', {cwd: root})) {
    getFn(path.join(root, filename));
  }

  return function renderFile(view, locals) {
    return run(path.join(root, view + '.ejs'), locals);
  };
}

/**
 * Installs `ctx.render(view, locals)` on a Koa app, compatible with the subset
 * of @koa/ejs this app used (`layout: false`, `viewExt: 'ejs'`): the locals are
 * `{...ctx.state, ...locals}`, and unless `locals.writeResp === false` the
 * result becomes the HTML response body. Always resolves to the HTML.
 * @param {import('koa')} app
 * @param {string} root views directory
 * @param {Object} [opts] passed to {@link makeRenderer}
 */
export function useRender(app, root, opts) {
  const renderFile = makeRenderer(root, opts);
  app.context.render = async function render(view, locals) {
    const context = {...this.state, ...locals};
    const html = await renderFile(view, context);
    if (context.writeResp !== false) {
      this.type = 'html';
      this.body = html;
    }
    return html;
  };
}
