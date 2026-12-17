const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'app.js'), 'utf8');

test('customer master displays assigned salesman and requires an active salesman', () => {
  const nodes = {
    'page-content': { innerHTML: '' },
    'modal-title': { textContent: '' },
    'modal-content': { innerHTML: '', querySelector() { return { focus() {} }; } },
    'modal-backdrop': { hidden: true, classList: { toggle() {} }, addEventListener() {} }
  };
  const context = {
    window: { location: { hash: '', pathname: '/', search: '' }, addEventListener() {} },
    history: { replaceState() {} },
    URLSearchParams,
    Intl,
    document: { addEventListener() {}, getElementById(id) { return nodes[id]; } }
  };
  vm.createContext(context);
  vm.runInContext(app.replace(/\binitialize\(\);\s*$/, ''), context);
  vm.runInContext(`state.customers = [{id:'customer-1',name:'Toko <A>',salesman_id:'sales-1',
    salesman_name:'Sales & Co'}];
    state.salesmen = [
      {id:'sales-1',code:'SLM-1',name:'Sales & Co',active:true},
      {id:'sales-2',code:'SLM-2',name:'Nonaktif',active:false}
    ];
    renderDirectory('customers'); openEntityForm('customers', state.customers[0]);`, context);

  assert.match(nodes['page-content'].innerHTML, /Salesman/);
  assert.match(nodes['page-content'].innerHTML, /Sales &amp; Co/);
  assert.match(nodes['page-content'].innerHTML, /Toko &lt;A&gt;/);
  assert.match(nodes['modal-content'].innerHTML, /name="salesmanId" required/);
  assert.match(nodes['modal-content'].innerHTML, /value="sales-1" selected/);
  assert.doesNotMatch(nodes['modal-content'].innerHTML, /value="sales-2"/);
});
