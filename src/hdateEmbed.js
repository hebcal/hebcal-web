/**
 * Shared by the src/hdate-*.js embeddable widgets (served at /etc/hdate-*.js).
 *
 * Inserts the Hebrew date string into the embedding page without using
 * `document.write()`, so the `<script>` tag may be loaded with `async` or
 * `defer`, or injected dynamically after the page has loaded.
 *
 * - If the `<script>` tag has a `data-target="some-id"` attribute and an
 *   element with that id exists, the element's text is replaced with the date.
 * - Otherwise the date is inserted as a text node immediately before the
 *   `<script>` tag, which matches where `document.write()` used to put it.
 * - If the target element hasn't been parsed yet (e.g. an `async` script in
 *   `<head>`), insertion waits until `DOMContentLoaded`.
 *
 * `document.currentScript` is only set while a classic script is first
 * executing, so this must be called synchronously at the top level of the
 * bundle (not from a callback or a module script).
 * @param {string} str
 */
export function insertHebDate(str) {
  const s = document.currentScript;
  const id = s && s.getAttribute('data-target');
  const insert = () => {
    const t = id && document.getElementById(id);
    if (t) {
      t.textContent = str;
    } else if (s && s.parentNode) {
      s.parentNode.insertBefore(document.createTextNode(str), s);
    }
  };
  if (id && !document.getElementById(id) && document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', insert);
  } else {
    insert();
  }
}
