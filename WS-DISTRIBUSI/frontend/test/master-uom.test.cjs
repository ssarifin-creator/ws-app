const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const frontend = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(frontend, ...parts), 'utf8');

function setup() {
  const events = {};
  const requests = [];
  const nodes = {
    'page-content': { innerHTML: '' },
    'modal-title': { textContent: '' },
    'modal-content': { innerHTML: '', querySelector() { return { focus() {} }; } },
    'modal-backdrop': { hidden: true, classList: { toggle() {} }, addEventListener() {} }
  };
  class Form {
    constructor(code, values) {
      this.dataset = { form: 'uom', code };
      this.values = values;
      this.notice = { hidden: true, textContent: '' };
      this.button = { disabled: false };
    }
    querySelector(selector) { return selector === '[data-uom-error]' ? this.notice : this.button; }
  }
  class FormDataMock {
    constructor(form) { this.values = form.values; }
    entries() { return Object.entries(this.values)[Symbol.iterator](); }
  }
  const context = {
    window: {}, Intl, HTMLFormElement: Form, FormData: FormDataMock,
    document: {
      addEventListener(type, fn) { (events[type] ||= []).push(fn); },
      getElementById(id) { return nodes[id]; }
    },
    fetch: async (url, options) => {
      requests.push({ url, options });
      return { status: 200, ok: true, text: async () => '{}' };
    }
  };
  vm.createContext(context);
  vm.runInContext(read('master', 'product', 'master-product.js'), context);
  vm.runInContext(read('master', 'uom', 'master-uom.js'), context);
  vm.runInContext(read('public', 'app.js').replace(/\binitialize\(\);\s*$/, ''), context);
  vm.runInContext('closeModal = () => {}; showNotice = () => {}; loadPage = async () => {}', context);
  return { context, events, nodes, requests, Form };
}

async function click(events, dataset) {
  const button = { dataset };
  const target = { closest(selector) { return selector === '[data-action]' ? button : null; } };
  for (const listener of events.click) await listener({ target });
}

test('UOM submenu and table render shared data safely', () => {
  const html = read('public', 'index.html');
  assert.match(html, /data-page="uom"/);
  assert.ok(html.indexOf('/uom/master-uom.js') >= 0);
  assert.ok(html.indexOf('/uom/master-uom.js') < html.indexOf('/app.js'));
  const { context, nodes } = setup();
  vm.runInContext("state.uom = [{uom:'pak/6',keterangan:'A & B'}]; renderUom()", context);
  assert.match(nodes['page-content'].innerHTML, /pak\/6/);
  assert.match(nodes['page-content'].innerHTML, /A &amp; B/);
  vm.runInContext('state.uom = []; renderUom()', context);
  assert.match(nodes['page-content'].innerHTML, /Belum ada UOM/);
});

test('UOM add and edit forms keep existing codes read-only', async () => {
  const { context, events, nodes } = setup();
  vm.runInContext("state.uom = [{uom:'pak/6',keterangan:'Paket'}]", context);
  await click(events, { action: 'add-uom' });
  assert.equal(nodes['modal-title'].textContent, 'Tambah UOM');
  assert.doesNotMatch(nodes['modal-content'].innerHTML, /readonly/);
  await click(events, { action: 'edit-uom', code: 'pak/6' });
  assert.equal(nodes['modal-title'].textContent, 'Edit UOM');
  assert.match(nodes['modal-content'].innerHTML, /value="pak\/6" readonly/);
  assert.match(nodes['modal-content'].innerHTML, />Paket<\/textarea>/);
});

test('UOM input uppercases typing and paste while preserving selection and composition', () => {
  const { events } = setup();
  const input = {
    id: 'uom-code', value: 'aßc', readOnly: false, maxLength: 32,
    selectionStart: 2, selectionEnd: 3, selectionDirection: 'backward',
    setCustomValidity(message) { this.error = message; },
    setSelectionRange(start, end, direction) { this.selection = [start, end, direction]; }
  };
  for (const listener of events.input) listener({ target: input, isComposing: false });
  assert.equal(input.value, 'ASSC');
  assert.deepEqual(input.selection, [3, 4, 'backward']);
  input.value = 'pak';
  for (const listener of events.input) listener({ target: input, isComposing: true });
  assert.equal(input.value, 'pak');
  for (const listener of events.compositionend) listener({ target: input });
  assert.equal(input.value, 'PAK');
  input.value = 'ß'.repeat(17);
  for (const listener of events.input) listener({ target: input, isComposing: false });
  assert.equal(input.error, 'UOM maksimal 32 karakter.');
  input.value = 'legacy';
  input.readOnly = true;
  for (const listener of events.input) listener({ target: input, isComposing: false });
  assert.equal(input.value, 'legacy');
});

test('UOM forms submit create and description updates', async () => {
  const { events, requests, Form } = setup();
  const create = new Form('', { uom: 'pak/6', keterangan: 'Paket' });
  await events.submit[0]({ target: create, preventDefault() {} });
  assert.equal(requests[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(requests[0].options.body), { uom: 'pak/6', keterangan: 'Paket' });
  const edit = new Form('pak/6', { uom: 'pak/6', keterangan: 'Paket enam' });
  await events.submit[0]({ target: edit, preventDefault() {} });
  assert.equal(requests[1].options.method, 'PUT');
  assert.deepEqual(JSON.parse(requests[1].options.body), { originalUom: 'pak/6', uom: 'pak/6', keterangan: 'Paket enam' });
});

test('duplicate UOM errors are visible inside the form', async () => {
  const { context, events, Form } = setup();
  context.fetch = async () => ({ status: 409, ok: false, text: async () => '{"error":"UOM sudah digunakan."}' });
  const form = new Form('', { uom: 'pak/6', keterangan: '' });
  await events.submit[0]({ target: form, preventDefault() {} });
  assert.equal(form.notice.hidden, false);
  assert.equal(form.notice.textContent, 'UOM sudah digunakan.');
});
