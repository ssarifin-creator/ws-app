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
    constructor(id, values) {
      this.dataset = { form: 'tracking-store', id };
      this.values = values;
      this.notice = { hidden: true, textContent: '' };
      this.button = { disabled: false };
    }
    querySelector(selector) { return selector === '[data-tracking-error]' ? this.notice : this.button; }
  }
  class FormDataMock {
    constructor(form) { this.values = form.values; }
    entries() { return Object.entries(this.values)[Symbol.iterator](); }
  }
  const context = {
    window: { location: { hash: '', pathname: '/', search: '' }, addEventListener() {} },
    history: { replaceState() {} }, URLSearchParams, Intl, HTMLFormElement: Form, FormData: FormDataMock,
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
  vm.runInContext(read('public', 'app.js').replace(/\binitialize\(\);\s*$/, ''), context);
  vm.runInContext('closeModal = () => {}; showNotice = () => {}; loadPage = async () => {}', context);
  return { context, events, nodes, requests, Form };
}

test('tracking menu renders assigned stores and preserves zero coordinates', () => {
  assert.match(read('public', 'index.html'), /data-page="tracking-stores"/);
  const { context, nodes } = setup();
  vm.runInContext(`state.drivers = [{id:'driver-1',code:'DRV',name:'Supervisor',active:true}];
    state.trackingStores = [
      {id:'store-1', name:'Toko <Baru>', address:'Alamat', supervisor_id:'driver-1',
       supervisor_name:'Supervisor', supervisor_code:'DRV', latitude:0, longitude:106, visited_at:null},
      {id:'store-2', name:'Toko Lama', supervisor_name:'Supervisor', supervisor_code:'DRV',
       latitude:null, longitude:null, visited_at:'2026-01-01T00:00:00.000Z'}
    ];
    renderTrackingStores();`, context);
  assert.match(nodes['page-content'].innerHTML, /Toko &lt;Baru&gt;/);
  assert.match(nodes['page-content'].innerHTML, /0, 106/);
  assert.match(nodes['page-content'].innerHTML, /data-id="store-1"/);
  assert.doesNotMatch(nodes['page-content'].innerHTML, /data-id="store-2"/);
  vm.runInContext("openTrackingStoreForm(state.trackingStores[0])", context);
  assert.match(nodes['modal-content'].innerHTML, /name="latitude"[^>]*value="0"/);
  assert.match(nodes['modal-content'].innerHTML, /value="driver-1" selected/);
});

test('tracking form submits create and edit requests with assigned supervisor', async () => {
  const { events, requests, Form } = setup();
  const values = { name: 'Toko', supervisorId: 'driver-1', latitude: '0', longitude: '106' };
  for (const id of ['', 'store-1']) {
    const form = new Form(id, values);
    await events.submit[0]({ target: form, preventDefault() {} });
  }
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[1].options.method, 'PUT');
  assert.match(requests[1].url, /\/api\/tracking-stores\/store-1$/);
  assert.deepEqual(JSON.parse(requests[0].options.body), values);
});
