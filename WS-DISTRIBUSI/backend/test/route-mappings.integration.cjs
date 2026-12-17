const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const ExcelJS = require('exceljs');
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
    await request('GET', '/api/route-mappings', undefined, 401);
    await request('POST', '/api/salesman/visits', { customerId: crypto.randomUUID() }, 401);
    await request('POST', '/api/setup', { email: 'admin@example.test', password: 'testing-password', distributorName: 'First' }, 201);
    const adminCookie = cookie;
    const salesman = await request('POST', '/api/salesmen', {
      name: 'Salesman', phone: '0800000002', licenseNumber: 'SIM', password: 'salesman-password'
    }, 201);
    await request('POST', '/api/customers', { name: 'Tanpa salesman' }, 400);
    const customer = await request('POST', '/api/customers', {
      name: 'Customer A', salesmanId: salesman.id, latitude: -6.2, longitude: 106.8
    }, 201);
    const second = await request('POST', '/api/customers', { name: 'Customer B', salesmanId: salesman.id }, 201);
    assert.equal((await request('GET', '/api/customers')).find((row) => row.id === customer.id).salesman_name, 'Salesman');
    const { rows } = await pool.query(`SELECT TO_CHAR(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD') AS today,
      EXTRACT(ISODOW FROM NOW() AT TIME ZONE 'Asia/Jakarta')::int AS day`);
    const { today, day } = rows[0];
    const otherDay = day === 7 ? 1 : day + 1;
    const mapping = { customerId: customer.id, salesmanId: salesman.id, weekdays: [day] };
    await request('POST', '/api/route-mappings', { ...mapping, weekdays: [] }, 400);
    await request('POST', '/api/route-mappings', mapping, 201);
    await request('POST', '/api/route-mappings', mapping, 409);
    await request('POST', '/api/salesman-routes', { ...mapping, visitDate: today }, 201);
    const routes = await request('GET', `/api/salesman-routes?date=${today}`);
    assert.equal(routes.length, 1);
    assert.equal(routes[0].source, 'manual');
    await request('POST', '/api/salesman/login', { phone: '0800000002', password: 'salesman-password' });
    const mobileCookie = cookie;
    const mobileRoutes = await request('GET', '/api/salesman/routes');
    assert.equal(mobileRoutes.length, 1);
    assert.equal(mobileRoutes[0].latitude, -6.2);
    assert.equal(mobileRoutes[0].longitude, 106.8);
    cookie = adminCookie;
    await request('DELETE', `/api/salesman-routes/${routes[0].id}`, undefined, 204);
    assert.equal((await request('GET', `/api/salesman-routes?date=${today}`))[0].source, 'mapping');
    cookie = mobileCookie;
    assert.equal((await request('GET', '/api/salesman/routes'))[0].customer_id, customer.id);
    assert.equal((await request('GET', '/api/salesman/customers')).find((row) => row.id === customer.id).on_route, true);
    await request('POST', '/api/salesman/visits', { customerId: customer.id }, 403);
    await request('POST', '/api/salesman/attendance/check-in', {}, 201);
    assert.equal((await request('POST', '/api/salesman/visits', { customerId: customer.id }, 201)).out_of_route, false);
    cookie = adminCookie;
    await request('PUT', `/api/route-mappings/${customer.id}`, { salesmanId: salesman.id, weekdays: [otherDay] });
    cookie = mobileCookie;
    assert.equal((await request('GET', '/api/salesman/routes')).length, 0);
    assert.equal((await request('GET', '/api/salesman/customers')).find((row) => row.id === customer.id).on_route, false);
    const outsideRoutes = await request('GET', '/api/salesman/out-of-route-customers');
    assert.deepEqual(outsideRoutes.map((row) => row.id), [customer.id]);
    assert.ok(outsideRoutes[0].visited_at);
    cookie = adminCookie;
    const manualRoute = await request('POST', '/api/salesman-routes',
      { customerId: customer.id, salesmanId: salesman.id, visitDate: today }, 201);
    cookie = mobileCookie;
    assert.deepEqual(await request('GET', '/api/salesman/out-of-route-customers'), []);
    cookie = adminCookie;
    await request('DELETE', `/api/salesman-routes/${manualRoute.id}`, undefined, 204);
    const response = await fetch(`${base}/api/route-mappings/template`, { headers: { Cookie: cookie } });
    assert.equal(response.status, 200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()));
    const sheet = workbook.getWorksheet('Mapping');
    const days = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];
    const rowA = sheet.getRow(2);
    const rowB = sheet.getRow(3);
    assert.equal(rowA.getCell(1).value, customer.id);
    rowA.getCell(4).value = salesman.code;
    rowA.getCell(5).value = days[day - 1];
    rowB.getCell(4).value = salesman.code;
    rowB.getCell(5).value = 'Hari tidak valid';
    const encoded = async () => ({ file: Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64') });
    await request('POST', '/api/route-mappings/import', await encoded(), 400);
    assert.deepEqual((await request('GET', '/api/route-mappings'))[0].weekdays, [otherDay]);
    rowB.getCell(5).value = days[day - 1];
    rowB.getCell(1).value = crypto.randomUUID();
    await request('POST', '/api/route-mappings/import', await encoded(), 400);
    assert.deepEqual((await request('GET', '/api/route-mappings'))[0].weekdays, [otherDay]);
    rowB.getCell(1).value = second.id;
    await request('POST', '/api/route-mappings/import', { file: Buffer.from('not xlsx').toString('base64') }, 400);
    assert.equal((await request('POST', '/api/route-mappings/import', await encoded())).count, 2);
    assert.equal((await request('GET', '/api/route-mappings')).length, 2);
    cookie = mobileCookie;
    assert.equal((await request('GET', '/api/salesman/routes')).length, 2);
    assert.deepEqual(await request('GET', '/api/salesman/out-of-route-customers'), []);
    assert.equal((await request('POST', '/api/salesman/visits', { customerId: second.id }, 201)).out_of_route, false);
    cookie = adminCookie;
    await request('POST', '/api/register', { email: 'other@example.test', password: 'testing-password', distributorName: 'Other' }, 201);
    assert.deepEqual(await request('GET', '/api/route-mappings'), []);
    await request('POST', '/api/route-mappings', mapping, 400);
    await request('DELETE', `/api/route-mappings/${customer.id}`, undefined, 404);
    cookie = adminCookie;
    await request('DELETE', `/api/route-mappings/${customer.id}`, undefined, 204);
    assert.equal((await request('GET', '/api/route-mappings')).length, 1);
    console.log('Route mapping integration checks passed.');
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
