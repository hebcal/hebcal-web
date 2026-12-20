/* eslint-disable indent */
import {dsvFormat} from 'd3-dsv';

// eslint-disable-next-line spaced-comment
/*! hebcal client-yahrzeit.js */
document.addEventListener('DOMContentLoaded', function() {
const byId = (id) => document.getElementById(id);
const mainFormEl = byId('f3');
let count=mainFormEl.dataset.count;
function getCurrentCount() {
  return count;
}

// The blank-row markup lives in a single place: views/partials/yahrzeit-row.ejs.
// The server renders it once into <template id="yahrzeit-row-tmpl"> with the
// literal token __IDX__ standing in for the row number (see views/yahrzeit.ejs).
// To add a row we take that markup and swap __IDX__ for the new row number.
// A token replace (rather than cloning and walking attributes) is used because
// the index appears in both attributes and a text node (the "N." row label),
// and the ids are irregular (del-N, sN-0), so one string pass is simplest.
const rowTmpl = byId('yahrzeit-row-tmpl');

function addNewRow() {
  const n = ++count;
  const holder = document.createElement('div');
  holder.innerHTML = rowTmpl.innerHTML.replaceAll('__IDX__', n);
  const newNode = holder.firstElementChild;
  const parentDiv = byId('rows');
  parentDiv.insertBefore(newNode, null);
  const delBtn = byId('del-'+n);
  clickToDelete(delBtn);
  return n;
}

byId('newrow').addEventListener('click', function() {
  addNewRow();
  return false;
});

// Keep a spare blank row at the bottom: when the user focuses the Name, Day
// or Year field of the final row, append another blank row. One delegated
// focusin listener on #rows also covers rows added later by addNewRow().
const rowsEl = byId('rows');
rowsEl.addEventListener('focusin', function(event) {
  const el = event.target;
  if (!/^[ndy]\d+$/.test(el.id)) {
    return;
  }
  const row = el.closest('.yahrzeit-row');
  const rows = rowsEl.querySelectorAll('.yahrzeit-row');
  if (row && row === rows[rows.length - 1]) {
    addNewRow();
  }
});

const checkbox = byId('yizkor');
const radio0 = byId('i0');
const radio1 = byId('i1');
checkbox.addEventListener('change', () => {
  radio0.disabled = !checkbox.checked;
  radio1.disabled = !checkbox.checked;
});

function clickToDelete(el) {
  const num = el.id.substring(4);
  el.addEventListener('click', function() {
    const node = byId('row' + num);
    node.innerHTML = '<div class="row mb-3 align-items-center mt-1">'+
      '<div class="col-auto"><span class="text-danger lead">Deleted.</span></div>'+
      '<div class="col-auto"><span class="text-burgundy">Click “Update Calendar” to save changes.</span></div>'+
      '</div>';
  });
}
const delBtns = Array.from(document.querySelectorAll('button.del'));
delBtns.forEach(clickToDelete);

const now = new Date();
const maxYear = now.getFullYear() + 100;
const tzoEl = byId('tzo');
if (tzoEl) {
  const feb15 = new Date();
  feb15.setDate(15);
  feb15.setMonth(1);
  tzoEl.value = feb15.getTimezoneOffset();
}
mainFormEl.addEventListener('submit', function(event) {
  mainFormEl.classList.remove('was-validated');
  const _paq = window._paq = window._paq || [];
  let formInvalid = false;
  function checkNumber(el, event, min, max) {
    const value = el.value.trim();
    if (value.length === 0) {
      el.classList.remove('is-invalid');
      return true;
    }
    const num = Number.parseInt(value, 10);
    if (Number.isNaN(num) || num < min || num > max) {
      event.preventDefault();
      event.stopPropagation();
      el.classList.add('is-invalid');
      formInvalid = true;
      _paq.push(['trackEvent', 'Interaction', 'form-invalid', 'yahrzeit']);
      return false;
    } else {
      el.classList.remove('is-invalid');
      return true;
    }
  }
  const allInputs = Array.from(mainFormEl.querySelectorAll('input'));
  const dayNumberInputs = allInputs.filter((el) => /^d\d+$/.test(el.id));
  dayNumberInputs.forEach((el) => checkNumber(el, event, 1, 31));
  const yearInputs = allInputs.filter((el) => /^y\d+$/.test(el.id));
  yearInputs.forEach((el) => checkNumber(el, event, 1, maxYear));
  dayNumberInputs.forEach((el) => {
    const num = el.id.substring(1);
    const dd = Number.parseInt(el.value, 10);
    const mm = Number.parseInt(mainFormEl.querySelector('#m' + num).value, 10);
    const yy = Number.parseInt(mainFormEl.querySelector('#y' + num).value, 10);
    if (!Number.isNaN(dd) && !Number.isNaN(mm) && !Number.isNaN(yy)) {
      const daysInMonth = new Date(yy, mm, 0).getDate();
      if (dd > daysInMonth) {
        event.preventDefault();
        event.stopPropagation();
        el.classList.add('is-invalid');
        formInvalid = true;
      }
    }
  });
  if (!mainFormEl.checkValidity()) {
    event.preventDefault();
    event.stopPropagation();
    _paq.push(['trackEvent', 'Interaction', 'form-invalid', 'yahrzeit']);
    return;
  }
  if (!formInvalid) {
    mainFormEl.classList.add('was-validated');
  }
}, false);

const ANNIVERSARY_TYPES = {
  y: 'Yahrzeit',
  b: 'Birthday',
  a: 'Anniversary',
  o: 'Other',
};

function processRow(row) {
  const parts = row[0].trim().split('/');
  const mm = Number.parseInt(parts[0], 10);
  const dd = Number.parseInt(parts[1], 10);
  const yy = Number.parseInt(parts[2], 10);
  if (Number.isNaN(mm) || Number.isNaN(dd) || Number.isNaN(yy)) {
    return false;
  }
  let n = getCurrentCount();
  // Row fields have ids like y3, m3, d3, n3, t3, s3-0
  const field = (prefix) => byId(prefix + n);
  const y = field('y');
  const m = field('m');
  const d = field('d');
  // Fill the last row if it exists and isn't already filled in; else add one
  if (!y || !m || !d || (y.value && m.value && d.value)) {
    n = addNewRow();
  }
  field('d').value = ''+dd;
  field('m').value = ''+mm;
  field('y').value = ''+yy;
  if (typeof row[1] === 'string') {
    field('n').value = row[1].trim();
  }
  if (typeof row[2] === 'string' && row[2].trim().toLowerCase() === 'true') {
    byId('s'+n+'-0').checked = false;
    byId('s'+n+'-1').checked = true;
  }
  if (typeof row[3] === 'string') {
    // Match on first letter, so "birthday", "Birth", "b" all work
    const typ = ANNIVERSARY_TYPES[row[3].trim().toLowerCase()[0]];
    if (typ) {
      field('t').value = typ;
    }
  }
  addNewRow();
  return true;
}
/**
 * Parses CSV text into an array of rows (arrays of strings).
 * Guesses the delimiter from the first line, so that semicolon-
 * or tab-separated exports (e.g. European Excel) also work.
 * @param {string} text
 * @return {string[][]}
 */
function parseCsv(text) {
  // Drop quoted fields (including "" escapes) so that a delimiter
  // inside quotes isn't counted
  const unquoted = text.slice(0, 4096).replace(/"[^"]*"/g, '');
  const firstLine = unquoted.slice(0, unquoted.search(/[\r\n]|$/));
  let delim = ',';
  let max = firstLine.split(',').length;
  for (const d of [';', '\t', '|']) {
    const n = firstLine.split(d).length;
    if (n > max) {
      max = n;
      delim = d;
    }
  }
  return dsvFormat(delim).parseRows(text);
}
const formFileEl = byId('formFile');
const formEl = byId('import-form');
formEl.addEventListener('submit', function(event) {
  event.preventDefault();
  event.stopPropagation();
  const nofileAlertEl = byId('nofile-alert');
  const badimportAlertEl = byId('badimport-alert');
  const successAlertEl = byId('success-alert');
  const _paq = window._paq = window._paq || [];
  if (formFileEl.files.length == 0) {
    nofileAlertEl.hidden = false;
    badimportAlertEl.hidden = true;
    successAlertEl.hidden = true;
    _paq.push(['trackEvent', 'Interaction', 'csv-nofile', '(none)', 0]);
  } else {
    nofileAlertEl.hidden = true;
    badimportAlertEl.hidden = true;
    successAlertEl.hidden = true;
    const file = formFileEl.files[0];
    file.text().then(function(text) {
      const rows = parseCsv(text);
      let numOK = 0;
      for (const row of rows) {
        if (typeof row[0] === 'string') {
          const ok = processRow(row);
          if (ok) {
            numOK++;
          }
        }
      }
      if (numOK) {
        byId('success-numrecords').textContent = numOK;
        byId('success-filename').textContent = file.name;
        successAlertEl.hidden = false;
        _paq.push(['trackEvent', 'Upload', 'csv-import', file.name, numOK]);
      } else {
        badimportAlertEl.hidden = false;
        _paq.push(['trackEvent', 'Interaction', 'csv-fail', file.name, 0]);
      }
    }, function() {
      badimportAlertEl.hidden = false;
      _paq.push(['trackEvent', 'Interaction', 'csv-error', file.name, 0]);
    });
  }
});
});
