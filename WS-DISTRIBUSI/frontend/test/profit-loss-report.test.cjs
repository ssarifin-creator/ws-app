const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'app.js'), 'utf8');

test('profit and loss uses report data without historical HPP entry controls', async () => {
  const requests = [];
  const nodes = {
    'profit-results': { innerHTML: '', textContent: '' },
    'modal-backdrop': { addEventListener() {} }
  };
  const filterForm = { elements: { from: { value: '2026-12-01' }, to: { value: '2026-12-17' } } };
  const context = {
    window: { location: { hash: '', pathname: '/', search: '' }, addEventListener() {} },
    history: { replaceState() {} },
    URLSearchParams,
    Intl,
    document: {
      addEventListener() {},
      querySelector() { return filterForm; },
      getElementById(id) { return nodes[id]; }
    }
  };
  vm.createContext(context);
  vm.runInContext(app.replace(/\binitialize\(\);\s*$/, ''), context);
  context.api = async (url) => {
    requests.push(url);
    if (url.startsWith('/api/expenses')) return [];
    return {
      sales: '100.00', returns: '10.00', net_sales: '90.00', cost_of_sales: '40.00',
      gross_profit: '50.00', expenses: '5.00', net_profit: '45.00'
    };
  };

  await context.refreshProfitLoss();

  assert.equal(requests.length, 2);
  assert.ok(requests.some((url) => url.startsWith('/api/reports/profit-loss?')));
  assert.ok(requests.some((url) => url.startsWith('/api/expenses?')));
  assert.ok(requests.every((url) => !url.includes('missing-costs')));
  assert.match(nodes['profit-results'].innerHTML, /HPP bersih/);
  assert.doesNotMatch(nodes['profit-results'].innerHTML, /Lengkapi HPP historis/);
  assert.doesNotMatch(nodes['profit-results'].innerHTML, /missing_cost_lines|Simpan HPP/);
});
