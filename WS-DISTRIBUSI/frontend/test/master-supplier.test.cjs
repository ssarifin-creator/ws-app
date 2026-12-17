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
  class Form {
    constructor(id = '') {
      this.dataset = { form: 'driver', id };
      this.elements = Object.fromEntries(Object.entries({
        code: 'DRV-0123456789AB', name: 'Test driver', phone: '0800000000', address: 'Alamat', licenseNumber: 'SIM-TEST', licenseExpires: '2030-12-31', password: ''
      }).map(([key, value]) => [key, { value }]));
      this.fileInput = { files: [] };
      this.error = { hidden: true, textContent: '' };
      this.submit = { disabled: false };
    }
    querySelector(selector) {
      if (selector === '#driver-photo' || selector === '#salesman-photo') return this.fileInput;
      if (selector === '[data-driver-error]') return this.error;
      if (selector === '[data-salesman-error]') return this.error;
      if (selector === '[type="submit"]') return this.submit;
      return null;
    }
  }
  const nodes = {
    'page-content': { innerHTML: '' },
    'modal-title': { textContent: '' },
    'modal-content': { innerHTML: '', querySelector() { return { focus() {} }; }, replaceChildren() { this.innerHTML = ''; } },
    'modal-backdrop': { hidden: true, classList: { toggle() {} }, addEventListener() {} },
    'driver-name': { focus() { this.focused = true; } },
    'salesman-name': { focus() { this.focused = true; } }
  };
  const context = {
    window: { location: { hash: '' }, addEventListener() {} }, URLSearchParams, Intl, HTMLFormElement: Form, confirm: () => true,
    document: {
      addEventListener(type, fn) { (events[type] ||= []).push(fn); },
      getElementById(id) { return nodes[id]; }
    },
    fetch: async (url, options = {}) => {
      requests.push({ url, options });
      if (options.method === 'DELETE') return { status: 204, ok: true };
      return { status: 200, ok: true, text: async () => JSON.stringify({ id: 'd1', code: 'DRV-0123456789AB' }) };
    }
  };
  vm.createContext(context);
  vm.runInContext(read('master', 'product', 'master-product.js'), context);
  vm.runInContext(read('master', 'supplier', 'master-supplier.js'), context);
  vm.runInContext(read('public', 'app.js').replace(/\binitialize\(\);\s*$/, ''), context);
  vm.runInContext('showNotice = () => {}; loadPage = async () => {}', context);
  return { context, events, nodes, requests, Form };
}

async function click(events, dataset) {
  const button = { dataset };
  const target = { closest(selector) { return selector === '[data-action]' ? button : null; } };
  for (const listener of events.click) await listener({ target });
}

test('supplier page is loaded separately and renders supplier data', () => {
  const html = read('public', 'index.html');
  assert.ok(html.indexOf('/supplier/master-supplier.js') >= 0);
  assert.ok(html.indexOf('/supplier/master-supplier.js') < html.indexOf('/app.js'));
  const { context, nodes } = setup();
  vm.runInContext("state.suppliers = [{id:'s1',name:'A & B',contact_name:'Dina',phone:'123',address:'Bandung'}]; renderSuppliers()", context);
  assert.match(nodes['page-content'].innerHTML, /A &amp; B/);
  assert.match(nodes['page-content'].innerHTML, /Dina/);
  assert.match(nodes['page-content'].innerHTML, /data-resource="suppliers"/);
  vm.runInContext('state.suppliers = []; renderSuppliers()', context);
  assert.match(nodes['page-content'].innerHTML, /Belum ada supplier/);
});

test('supplier add and edit actions open the existing directory form', async () => {
  const { context, events, nodes } = setup();
  vm.runInContext("state.suppliers = [{id:'s1',name:'A & B',contact_name:'Dina'}]", context);
  await click(events, { action: 'add', resource: 'suppliers' });
  assert.equal(nodes['modal-title'].textContent, 'Tambah supplier');
  assert.match(nodes['modal-content'].innerHTML, /data-form="directory" data-resource="suppliers"/);
  assert.match(nodes['modal-content'].innerHTML, /name="contactName"/);
  await click(events, { action: 'edit', resource: 'suppliers', id: 's1' });
  assert.equal(nodes['modal-title'].textContent, 'Edit supplier');
  assert.match(nodes['modal-content'].innerHTML, /value="A &amp; B"/);
  assert.match(nodes['modal-content'].innerHTML, /value="Dina"/);
});

test('driver master shows status and opens add and edit forms', async () => {
  const html = read('public', 'index.html');
  assert.match(html, /data-page="drivers"[^>]*><span>[^<]+<\/span>Driver/);
  const { context, events, nodes, requests } = setup();
  vm.runInContext(`state.drivers = [
    {id:'d1',code:'DRV-123',name:'A & B',phone:'123',address:'Alamat',license_number:'SIM-1',license_expires:'2030-12-31',active:true,image_url:'data:image/png;base64,test'},
    {id:'d2',code:'DRV-456',name:'Nonaktif',phone:'456',license_number:'SIM-2',active:false}
  ]; renderDrivers()`, context);
  assert.match(nodes['page-content'].innerHTML, /A &amp; B/);
  assert.match(nodes['page-content'].innerHTML, /Nonaktif/);
  assert.equal((nodes['page-content'].innerHTML.match(/data-action="deactivate-driver"/g) || []).length, 1);
  await click(events, { action: 'add-driver' });
  assert.ok(requests.some((request) => request.url.endsWith('/api/drivers/new-code')));
  assert.match(nodes['modal-content'].innerHTML, /name="code" value="DRV-0123456789AB" disabled/);
  assert.equal(nodes['driver-name'].focused, true);
  assert.match(nodes['modal-content'].innerHTML, /name="licenseNumber"[^>]*required/);
  nodes['driver-name'].focused = false;
  await click(events, { action: 'edit-driver', id: 'd1' });
  assert.match(nodes['modal-content'].innerHTML, /name="code" value="DRV-123" disabled/);
  assert.equal(nodes['driver-name'].focused, true);
  assert.match(nodes['modal-content'].innerHTML, /value="A &amp; B"/);
  assert.match(nodes['modal-content'].innerHTML, /value="2030-12-31"/);
  assert.match(nodes['modal-content'].innerHTML, /name="removePhoto"/);
});

test('driver form reports failure to generate a code without opening', async () => {
  const { context, events, nodes } = setup();
  context.fetch = async () => ({ status: 503, ok: false, text: async () => JSON.stringify({ error: 'Kode gagal dibuat.' }) });
  vm.runInContext('showNotice = (message, isError) => { window.notice = { message, isError }; }', context);
  await click(events, { action: 'add-driver' });
  assert.equal(nodes['modal-backdrop'].hidden, true);
  assert.equal(context.window.notice.message, 'Kode gagal dibuat.');
  assert.equal(context.window.notice.isError, true);
});

test('salesman menu renders safely and supports add, edit and deactivate', async () => {
  assert.match(read('public', 'index.html'), /data-page="salesmen"/);
  const { context, events, nodes, requests, Form } = setup();
  context.fetch = async (url, options = {}) => {
    requests.push({ url, options });
    if (options.method === 'DELETE') return { status: 204, ok: true };
    return { status: 200, ok: true, text: async () => JSON.stringify({ code: 'SLM-0123456789AB' }) };
  };
  vm.runInContext(`state.salesmen = [
    {id:'s1',code:'SLM-1',name:'A & B',phone:'123',address:'Alamat',license_number:'SIM-1',license_expires:'2030-12-31',image_url:'data:image/png;base64,test',login_enabled:true,active:true},
    {id:'s2',code:'SLM-2',name:'Nonaktif',phone:'456',active:false}
  ]; renderSalesmen()`, context);
  assert.match(nodes['page-content'].innerHTML, /A &amp; B/);
  assert.equal((nodes['page-content'].innerHTML.match(/data-action="deactivate-salesman"/g) || []).length, 1);
  await click(events, { action: 'add-salesman' });
  assert.match(nodes['modal-content'].innerHTML, /name="code" value="SLM-0123456789AB" disabled/);
  assert.match(nodes['modal-content'].innerHTML, /name="phone"[^>]+required/);
  assert.match(nodes['modal-content'].innerHTML, /name="licenseNumber"[^>]+required/);
  assert.match(nodes['modal-content'].innerHTML, /name="password"[^>]+required/);
  assert.match(nodes['modal-content'].innerHTML, /id="salesman-photo"/);
  await click(events, { action: 'edit-salesman', id: 's1' });
  assert.match(nodes['modal-content'].innerHTML, /value="A &amp; B"/);
  assert.match(nodes['modal-content'].innerHTML, /value="SIM-1"/);
  assert.match(nodes['modal-content'].innerHTML, /name="removePhoto"/);
  const form = new Form();
  form.dataset = { form: 'salesman', id: '' };
  form.elements = Object.fromEntries(Object.entries({ code: 'SLM-0123456789AB', name: 'Sales', phone: '123',
    address: 'Alamat', licenseNumber: 'SIM-1', licenseExpires: '2030-12-31', password: 'testing-password'
  }).map(([key, value]) => [key, { value }]));
  await events.submit[0]({ target: form, preventDefault() {} });
  assert.deepEqual(JSON.parse(requests[1].options.body), { code: 'SLM-0123456789AB', name: 'Sales', phone: '123',
    address: 'Alamat', licenseNumber: 'SIM-1', licenseExpires: '2030-12-31', password: 'testing-password' });
  form.dataset.id = 's1';
  form.elements.password.value = '';
  form.elements.removePhoto = { checked: true };
  form.fileInput.files = [{ type: 'image/png', size: 20 }];
  await events.submit[0]({ target: form, preventDefault() {} });
  assert.match(form.error.textContent, /Pilih foto baru atau hapus/);
  form.fileInput.files = [];
  await events.submit[0]({ target: form, preventDefault() {} });
  assert.equal(requests[2].options.method, 'PUT');
  assert.deepEqual(JSON.parse(requests[2].options.body), { name: 'Sales', phone: '123', address: 'Alamat',
    licenseNumber: 'SIM-1', licenseExpires: '2030-12-31', imageUrl: null });
  await click(events, { action: 'deactivate-salesman', id: 's1' });
  assert.equal(requests[3].options.method, 'DELETE');
  assert.match(requests[3].url, /\/api\/salesmen\/s1$/);
  context.fetch = async () => ({ status: 400, ok: false, text: async () => '{"error":"Nomor telepon wajib diisi."}' });
  await events.submit[0]({ target: form, preventDefault() {} });
  assert.equal(form.error.textContent, 'Nomor telepon wajib diisi.');
  assert.equal(form.error.hidden, false);
});

test('driver form submits data, removes photo, and deactivates', async () => {
  const { context, events, requests, Form } = setup();
  vm.runInContext("state.drivers = [{id:'d1',name:'Test driver',active:true}]", context);
  const form = new Form();
  await events.submit[0]({ target: form, preventDefault() {} });
  assert.equal(requests[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    name: 'Test driver', phone: '0800000000', address: 'Alamat', licenseNumber: 'SIM-TEST', licenseExpires: '2030-12-31', code: 'DRV-0123456789AB'
  });
  form.dataset.id = 'd1';
  form.elements.removePhoto = { checked: true };
  form.fileInput.files = [{ type: 'image/png', size: 20 }];
  await events.submit[0]({ target: form, preventDefault() {} });
  assert.match(form.error.textContent, /Pilih foto baru atau hapus/);
  assert.equal(requests.length, 1);
  form.fileInput.files = [];
  await events.submit[0]({ target: form, preventDefault() {} });
  assert.equal(requests[1].options.method, 'PUT');
  assert.equal(JSON.parse(requests[1].options.body).imageUrl, null);
  assert.equal('code' in JSON.parse(requests[1].options.body), false);
  await click(events, { action: 'deactivate-driver', id: 'd1' });
  assert.equal(requests[2].options.method, 'DELETE');
  assert.match(requests[2].url, /\/api\/drivers\/d1$/);
});

test('delivery form selects several sales and displays saved details', async () => {
  const { context, events, nodes, requests, Form } = setup();
  context.fetch = async (url, options = {}) => {
    requests.push({ url, options });
    const data = url.endsWith('/api/drivers') ? [
      { id: 'd1', code: 'DRV-1', name: 'Driver & Co', active: true },
      { id: 'd2', code: 'DRV-2', name: 'Inactive', active: false }
    ] : url.endsWith('/available-sales') ? [
      { id: 's1', invoice_number: 'INV-1', customer_name: 'Customer <A>', created_at: '2025-01-02T00:00:00Z' },
      { id: 's2', invoice_number: 'INV-2', customer_name: 'Customer B', created_at: '2025-01-03T00:00:00Z' }
    ] : { id: 'delivery-1' };
    return { status: 200, ok: true, text: async () => JSON.stringify(data) };
  };
  await click(events, { action: 'add-delivery' });
  assert.match(nodes['modal-content'].innerHTML, /Driver &amp; Co/);
  assert.doesNotMatch(nodes['modal-content'].innerHTML, /Inactive/);
  assert.match(nodes['modal-content'].innerHTML, /Customer &lt;A&gt;/);
  assert.match(nodes['modal-content'].innerHTML, /INV-2/);
  const form = new Form();
  form.dataset.form = 'delivery';
  form.elements.driverId = { value: 'd1' };
  form.querySelector = (selector) => selector === '[data-delivery-error]' ? form.error : form.submit;
  form.querySelectorAll = () => [];
  await events.submit[0]({ target: form, preventDefault() {} });
  assert.match(form.error.textContent, /Pilih setidaknya satu/);
  form.querySelectorAll = () => [{ value: 's1' }, { value: 's2' }];
  await events.submit[0]({ target: form, preventDefault() {} });
  const saved = requests.find((entry) => entry.options.method === 'POST');
  assert.deepEqual(JSON.parse(saved.options.body), { driverId: 'd1', saleIds: ['s1', 's2'] });
  vm.runInContext(`state.deliveries = [{id:'delivery-1', reference:'KRM-1', status:'prepared', created_at:'2025-01-02T00:00:00Z',
    driver_name:'Driver & Co', driver_code:'DRV-1', sales:[{invoice_number:'INV-1', customer_name:'Customer <A>',
    has_return:true, items:[{name:'Barang & lain', quantity:2, unit:'PCS', returned_quantity:1}]}]}]; renderDeliveries()`, context);
  assert.match(nodes['page-content'].innerHTML, /Barang &amp; lain/);
  assert.match(nodes['page-content'].innerHTML, /Ada retur/);
  assert.match(nodes['page-content'].innerHTML, /data-status="shipped"/);
  await click(events, { action: 'delivery-status', id: 'delivery-1', status: 'shipped' });
  const statusRequest = requests.find((entry) => entry.options.method === 'PATCH');
  assert.deepEqual(JSON.parse(statusRequest.options.body), { status: 'shipped' });
});
