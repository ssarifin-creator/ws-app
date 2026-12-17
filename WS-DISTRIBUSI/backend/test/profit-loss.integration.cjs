const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { Pool } = require('pg');

async function worker() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  let server;
  try {
    await pool.query('CREATE SCHEMA ws_dist');
    const { app, ensureSchema } = require('../server.js');
    await ensureSchema();
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    let cookie = '';
    async function request(method, url, data, expected = 200) {
      const response = await fetch(base + url, {
        method, headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: data === undefined ? undefined : JSON.stringify(data)
      });
      if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      const text = await response.text();
      assert.equal(response.status, expected, `${method} ${url}: ${text}`);
      return text ? JSON.parse(text) : null;
    }
    await request('GET', '/api/sales-returns', undefined, 401);
    await request('POST', '/api/setup', { email: 'admin@example.test', password: 'testing-password', distributorName: 'First' }, 201);
    const firstCookie = cookie;
    const salesman = await request('POST', '/api/salesmen', {
      name: 'Salesman', phone: '0800000002', licenseNumber: 'SIM', password: 'salesman-password'
    }, 201);
    const customer = await request('POST', '/api/customers', { name: 'Customer', salesmanId: salesman.id }, 201);
    const product = await request('POST', '/api/products', {
      sku: 'TEST', name: 'Product', satuanBesar: 'dus', satuanTengah: 'pak', satuanKecil: 'pcs',
      konv1: 2, konv2: 3, cost: '0.335432', price: '3', reorderLevel: 0
    }, 201);
    await pool.query('UPDATE ws_dist.products SET qty_kecil=6 WHERE id=$1', [product.id]);
    const sale = await request('POST', '/api/sales', {
      customerId: customer.id, items: [{ productId: product.id, unitLevel: 'kecil', quantity: 3 }]
    }, 201);
    await pool.query("UPDATE ws_dist.sales SET created_at='2025-01-15 12:00:00+00' WHERE id=$1", [sale.id]);
    const item = (await request('GET', `/api/sales/${sale.id}/items`))[0];
    assert.equal((await pool.query('SELECT cost_total FROM ws_dist.sale_items WHERE id=$1', [item.id])).rows[0].cost_total, '1.01');
    await pool.query('UPDATE ws_dist.products SET cost=50 WHERE id=$1', [product.id]);
    for (let i = 0; i < 2; i++) {
      const returned = await request('POST', `/api/sales/${sale.id}/returns`, {
        reason: 'Return', items: [{ saleItemId: item.id, quantity: 1 }]
      }, 201);
      await pool.query("UPDATE ws_dist.sales_returns SET created_at='2025-01-16 12:00:00+00' WHERE id=$1", [returned.id]);
    }
    const costs = (await pool.query('SELECT cost_total FROM ws_dist.return_items WHERE sale_item_id=$1 ORDER BY cost_total', [item.id])).rows;
    assert.deepEqual(costs.map((row) => row.cost_total), ['0.33', '0.34']);
    const returns = await request('GET', `/api/sales-returns?search=${encodeURIComponent(sale.invoiceNumber.toLowerCase())}`);
    assert.deepEqual(returns.sales.map((row) => row.id), [sale.id]);
    assert.equal(returns.returns.length, 2);
    assert.deepEqual(returns.returns[0].items.map((line) => [line.product_name, line.quantity, line.unit]), [['Product', 1, 'pcs']]);
    assert.equal(returns.returns[0].reason, 'Return');
    assert.equal((await request('GET', '/api/sales-returns?search=customer')).returns.length, 2);
    assert.deepEqual(await request('GET', '/api/sales-returns?search=%25'), { sales: [], returns: [] });
    const type = await request('POST', '/api/expense-types', { name: 'Sewa' }, 201);
    await request('POST', '/api/expense-types', { name: ' seWA ' }, 409);
    await request('POST', '/api/expense-types', { name: ' ' }, 400);
    const expense = await request('POST', '/api/expenses', { expenseDate: '2025-01-16', description: 'Sewa', amount: '1.10', expenseTypeId: type.id }, 201);
    await request('DELETE', `/api/expense-types/${type.id}`, undefined, 409);
    await request('POST', '/api/expenses', { expenseDate: '2025-02-30', description: 'Bad', amount: '1' }, 400);
    await request('POST', '/api/expenses', { expenseDate: '2025-01-16', description: 'Bad', amount: '1.001' }, 400);
    const report = await request('GET', '/api/reports/profit-loss?from=2025-01-15&to=2025-01-16');
    assert.deepEqual([report.sales, report.returns, report.net_sales, report.cost_of_sales, report.gross_profit, report.expenses, report.net_profit],
      ['9.00', '6.00', '3.00', '50.00', '-47.00', '1.10', '-48.10']);
    assert.equal('missing_cost_lines' in report, false);
    const later = await request('GET', '/api/reports/profit-loss?from=2025-01-16&to=2025-01-16');
    assert.deepEqual([later.net_sales, later.cost_of_sales, later.net_profit], ['-6.00', '-100.00', '92.90']);
    await request('PUT', `/api/expenses/${expense.id}`, { expenseDate: '2025-01-15', description: 'Sewa baru', amount: '2.00' });
    await request('PUT', `/api/expenses/${expense.id}`, { expenseDate: '2025-01-15', amount: '2.00', expenseTypeId: type.id });
    await request('PUT', `/api/expense-types/${type.id}`, { name: 'Sewa gedung' });
    const listed = (await request('GET', '/api/expenses?from=2025-01-15&to=2025-01-15'))[0];
    assert.deepEqual([listed.description, listed.expense_type_id, listed.expense_type_name], ['Sewa baru', type.id, 'Sewa gedung']);
    await request('POST', '/api/register', { email: 'other@example.test', password: 'testing-password', distributorName: 'Other' }, 201);
    assert.deepEqual(await request('GET', '/api/expenses?from=2025-01-01&to=2025-01-31'), []);
    assert.deepEqual(await request('GET', '/api/expense-types'), []);
    assert.deepEqual(await request('GET', `/api/sales-returns?search=${encodeURIComponent(sale.invoiceNumber)}`), { sales: [], returns: [] });
    await request('POST', '/api/expenses', { expenseDate: '2025-01-15', description: 'Other', amount: '1', expenseTypeId: type.id }, 400);
    await request('PUT', `/api/expense-types/${type.id}`, { name: 'Other' }, 404);
    await request('DELETE', `/api/expense-types/${type.id}`, undefined, 404);
    await request('POST', '/api/expense-types', { name: 'Sewa gedung' }, 201);
    await request('PUT', `/api/expenses/${expense.id}`, { expenseDate: '2025-01-15', description: 'Other', amount: '1' }, 404);
    await request('DELETE', `/api/expenses/${expense.id}`, undefined, 404);
    assert.equal((await request('GET', '/api/reports/profit-loss?from=2025-01-15&to=2025-01-16')).net_profit, '0');
    cookie = firstCookie;
    await pool.query('UPDATE ws_dist.sale_items SET cost_total=NULL WHERE id=$1', [item.id]);
    const reportWithoutStoredCost = await request('GET', '/api/reports/profit-loss?from=2025-01-15&to=2025-01-16');
    assert.deepEqual([reportWithoutStoredCost.cost_of_sales, reportWithoutStoredCost.net_profit], ['50.00', '-48.10']);
    assert.equal('missing_cost_lines' in reportWithoutStoredCost, false);
    const legacyReturn = await request('POST', `/api/sales/${sale.id}/returns`, {
      reason: 'Legacy return', items: [{ saleItemId: item.id, quantity: 1 }]
    }, 201);
    const fullyReturned = await request('GET', `/api/sales-returns?search=${encodeURIComponent(sale.invoiceNumber)}`);
    assert.deepEqual(fullyReturned.sales, []);
    assert.equal(fullyReturned.returns.length, 3);
    await pool.query("UPDATE ws_dist.sales_returns SET created_at='2025-01-17 12:00:00+00' WHERE id=$1", [legacyReturn.id]);
    const reportWithLegacyReturn = await request('GET', '/api/reports/profit-loss?from=2025-01-17&to=2025-01-17');
    assert.deepEqual([reportWithLegacyReturn.returns, reportWithLegacyReturn.cost_of_sales, reportWithLegacyReturn.net_profit],
      ['3.00', '-50.00', '47.00']);
    await request('DELETE', `/api/expenses/${expense.id}`, undefined, 204);
    const newExpense = await request('POST', '/api/expenses', { expenseDate: '2025-01-15', amount: '1.00', expenseTypeId: type.id }, 201);
    assert.equal((await request('GET', '/api/expenses?from=2025-01-01&to=2025-01-31'))[0].description, '');
    await request('DELETE', `/api/expenses/${newExpense.id}`, undefined, 204);
    await request('DELETE', `/api/expense-types/${type.id}`, undefined, 204);
    const legacyExpense = await request('POST', '/api/expenses', { expenseDate: '2025-01-15', description: 'Lama', amount: '1.00' }, 201);
    assert.equal((await request('GET', '/api/expenses?from=2025-01-01&to=2025-01-31'))[0].expense_type_id, null);
    await request('DELETE', `/api/expenses/${legacyExpense.id}`, undefined, 204);
    assert.deepEqual(await request('GET', '/api/expenses?from=2025-01-01&to=2025-01-31'), []);
    await request('GET', '/api/reports/profit-loss?from=2025-02-30&to=2025-03-01', undefined, 400);
    console.log('Profit and loss integration checks passed.');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
}

async function main() {
  if (process.argv[2] === 'worker') return worker();
  if (!process.env.WS_DIST_TEST_DATABASE_URL) throw new Error('WS_DIST_TEST_DATABASE_URL harus menunjuk ke PostgreSQL pengujian.');
  const admin = new Pool({ connectionString: process.env.WS_DIST_TEST_DATABASE_URL });
  const name = `ws_dist_test_${crypto.randomBytes(8).toString('hex')}`;
  let created = false;
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    created = true;
    const url = new URL(process.env.WS_DIST_TEST_DATABASE_URL);
    url.pathname = `/${name}`;
    url.searchParams.set('options', '-c search_path=ws_dist,public');
    const result = spawnSync(process.execPath, [__filename, 'worker'], {
      env: { ...process.env, DATABASE_URL: url.toString() }, encoding: 'utf8', timeout: 90000
    });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error) throw result.error;
    assert.equal(result.status, 0, 'Integration worker failed');
  } finally {
    if (created) await admin.query(`DROP DATABASE "${name}"`);
    await admin.end();
  }
}

main().then(() => process.exit(0)).catch((error) => { console.error(error); process.exit(1); });
