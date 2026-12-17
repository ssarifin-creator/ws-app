const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

test('menu Tools contains expense and register route pages', () => {
  const html = read('public', 'index.html');
  const transaksi = html.split('id="nav-transaksi"')[1].split('id="nav-tools"')[0];
  const tools = html.split('id="nav-tools"')[1].split('id="nav-laporan"')[0];
  assert.doesNotMatch(transaksi, /data-page="expenses"/);
  assert.match(tools, /data-page="expenses"/);
  assert.match(tools, /data-page="route-mappings"/);
  assert.doesNotMatch(html, /data-page="salesman-routes"/);
});

test('mapping page shows days and edit form retains current assignment', () => {
  const nodes = {
    'page-content': { innerHTML: '' },
    'modal-title': { textContent: '' },
    'modal-content': { innerHTML: '', querySelector() { return { focus() {} }; } },
    'modal-backdrop': { hidden: true, classList: { toggle() {} }, addEventListener() {} }
  };
  const context = {
    window: { location: { hash: '', pathname: '/', search: '' }, addEventListener() {} },
    history: { replaceState() {} }, URLSearchParams, Intl,
    document: { addEventListener() {}, getElementById(id) { return nodes[id]; } }
  };
  vm.createContext(context);
  vm.runInContext(read('public', 'app.js').replace(/\binitialize\(\);\s*$/, ''), context);
  vm.runInContext(`state.customers = [{id:'customer-1',name:'Toko <A>'}];
    state.salesmen = [{id:'sales-1',code:'SLM-1',name:'Sales',active:true}];
    state.routeMappings = [{customer_id:'customer-1',customer_name:'Toko <A>',salesman_id:'sales-1',
      salesman_name:'Sales',salesman_code:'SLM-1',salesman_active:true,weekdays:[1,3]}];
    renderRouteMappings(); openRouteMappingForm(state.routeMappings[0]);`, context);
  assert.match(nodes['page-content'].innerHTML, /Toko &lt;A&gt;/);
  assert.match(nodes['page-content'].innerHTML, /Senin, Rabu/);
  assert.match(nodes['page-content'].innerHTML, /Atur kunjungan FSA/);
  assert.match(nodes['page-content'].innerHTML, /accept="\.xlsx/);
  assert.match(nodes['modal-content'].innerHTML, /value="sales-1" selected/);
  assert.match(nodes['modal-content'].innerHTML, /value="1" checked/);
  assert.match(nodes['modal-content'].innerHTML, /value="3" checked/);
});
