const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const backend = path.resolve(__dirname, '..');
const { Pool } = require('pg');

async function worker() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  let server;
  try {
    await pool.query('CREATE SCHEMA ws_dist');
    const appFile = path.join(backend, 'server.js');
    const { app, ensureSchema } = require(appFile);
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
    const frontendOrigin = process.env.FRONTEND_ORIGIN || 'http://localhost:8081';
    const preflight = await fetch(`${base}/api/deliveries/00000000-0000-4000-8000-000000000000/status`, {
      method: 'OPTIONS',
      headers: { Origin: frontendOrigin, 'Access-Control-Request-Method': 'PATCH', 'Access-Control-Request-Headers': 'content-type' }
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), frontendOrigin);
    assert.ok(preflight.headers.get('access-control-allow-methods').split(',').map((method) => method.trim()).includes('PATCH'));
    const deniedPreflight = await fetch(`${base}/api/deliveries/00000000-0000-4000-8000-000000000000/status`, {
      method: 'OPTIONS', headers: { Origin: 'https://untrusted.invalid', 'Access-Control-Request-Method': 'PATCH' }
    });
    assert.equal(deniedPreflight.status, 403);
    assert.equal(deniedPreflight.headers.get('access-control-allow-origin'), null);
    await request('GET', '/api/products/new-sku', undefined, 401);
    await request('GET', '/api/uom', undefined, 401);
    await request('GET', '/api/drivers', undefined, 401);
    await request('GET', '/api/drivers/new-code', undefined, 401);
    await request('GET', '/api/salesmen', undefined, 401);
    await request('GET', '/api/salesmen/new-code', undefined, 401);
    await request('POST', '/api/salesman/customers', { name: 'Tanpa login' }, 401);
    await request('GET', '/api/deliveries', undefined, 401);
    await request('GET', '/api/driver/deliveries', undefined, 401);
    await request('GET', '/api/stock-opnames', undefined, 401);
    await request('POST', '/api/setup', { email: 'test@example.test', password: 'testing-password', distributorName: 'Test' }, 201);
    const firstCookie = cookie;
    const newUom = await request('POST', '/api/uom', { uom: 'pak/6', keterangan: ' Paket ' }, 201);
    assert.equal(newUom.uom, 'PAK/6');
    const duplicateUom = await request('POST', '/api/uom', { uom: 'PaK/6' }, 409);
    assert.equal(duplicateUom.error, 'UOM sudah digunakan.');
    await request('POST', '/api/uom', { uom: ' '.repeat(2), keterangan: '' }, 400);
    await request('POST', '/api/uom', { uom: 'ß'.repeat(17), keterangan: '' }, 400);
    await request('PUT', '/api/uom', { originalUom: 'PAK/6', uom: 'ubah', keterangan: 'Test' }, 400);
    await request('PUT', '/api/uom', { originalUom: 'tidak ada', keterangan: 'Test' }, 404);
    await pool.query('INSERT INTO ws_dist.uom (uom, keterangan) VALUES ($1, $2)', ['legacy', 'Lama']);
    await request('PUT', '/api/uom', { originalUom: 'legacy', uom: 'legacy', keterangan: 'Tetap' });
    await request('POST', '/api/register', { email: 'other@example.test', password: 'testing-password', distributorName: 'Other test' }, 201);
    const otherCookie = cookie;
    const otherSalesman = await request('POST', '/api/salesmen', {
      name: 'Other salesman', phone: '0800000003', licenseNumber: 'SIM', password: 'salesman-password'
    }, 201);
    const otherCustomer = await request('POST', '/api/customers',
      { name: 'Other customer', salesmanId: otherSalesman.id }, 201);
    assert.deepEqual((await request('GET', '/api/salesmen')).map(({ id }) => id), [otherSalesman.id]);
    cookie = firstCookie;
    const legacySalesmanId = crypto.randomUUID();
    const testDist = (await pool.query("SELECT dist_id FROM ws_dist.users WHERE email='test@example.test'")).rows[0].dist_id;
    await pool.query(`ALTER TABLE ws_dist.salesmen DROP COLUMN address, DROP COLUMN license_number,
      DROP COLUMN license_expires, DROP COLUMN image_url, DROP COLUMN password_hash`);
    await pool.query('INSERT INTO ws_dist.salesmen (id, dist_id, code, name, phone) VALUES ($1,$2,$3,$4,$5)',
      [legacySalesmanId, testDist, 'SLM-000000000001', 'Legacy', '0800000001']);
    delete require.cache[require.resolve(appFile)];
    await require(appFile).ensureSchema();
    let legacy = (await request('GET', '/api/salesmen')).find((item) => item.id === legacySalesmanId);
    assert.deepEqual([legacy.name, legacy.license_number, legacy.login_enabled], ['Legacy', null, false]);
    await request('POST', '/api/salesman/login', { phone: '0800000001', password: 'testing-password' }, 401);
    cookie = firstCookie;
    const salesmanData = { name: ' Salesman ', phone: ' 0800000002 ', address: 'Alamat', licenseNumber: 'SIM-1',
      licenseExpires: '2030-12-31', password: 'salesman-password',
      imageUrl: `data:image/png;base64,${Buffer.from('89504e470d0a1a0a00000000', 'hex').toString('base64')}` };
    for (const invalid of [
      { name: ' ' }, { phone: '' }, { licenseNumber: '' }, { licenseExpires: '2025-02-29' },
      { imageUrl: 'data:image/png;base64,YmFk' }, { password: 'short' }, { code: 'invalid' }
    ]) await request('POST', '/api/salesmen', { ...salesmanData, ...invalid }, 400);
    const salesmanCode = await request('GET', '/api/salesmen/new-code');
    assert.match(salesmanCode.code, /^SLM-[0-9A-F]{12}$/);
    const salesman = await request('POST', '/api/salesmen', { ...salesmanData, code: salesmanCode.code }, 201);
    assert.equal(salesman.code, salesmanCode.code);
    await request('POST', '/api/salesmen', { ...salesmanData, code: salesman.code }, 409);
    let record = (await request('GET', '/api/salesmen')).find((item) => item.id === salesman.id);
    assert.deepEqual([record.name, record.phone, record.address, record.license_number, record.license_expires, record.image_url, record.login_enabled],
      ['Salesman', '0800000002', 'Alamat', 'SIM-1', '2030-12-31', salesmanData.imageUrl, true]);
    assert.equal('password_hash' in record, false);
    cookie = otherCookie;
    assert.deepEqual(await request('GET', '/api/salesmen'), []);
    await request('PUT', `/api/salesmen/${salesman.id}`, salesmanData, 404);
    await request('DELETE', `/api/salesmen/${salesman.id}`, undefined, 404);
    const duplicateSalesman = await request('POST', '/api/salesmen', { ...salesmanData, phone: '+62 800-000-002' }, 201);
    await request('POST', '/api/salesman/login', { phone: '0800000002', password: salesmanData.password }, 401);
    cookie = otherCookie;
    await request('DELETE', `/api/salesmen/${duplicateSalesman.id}`, undefined, 204);
    await request('POST', '/api/salesman/login', { phone: '+62 800-000-002', password: salesmanData.password });
    const salesmanCookie = cookie;
    await request('GET', '/api/drivers', undefined, 401);
    cookie = salesmanCookie;
    await request('GET', '/api/driver/deliveries', undefined, 401);
    cookie = firstCookie;
    await request('POST', '/api/salesman/customers', { name: 'Admin' }, 401);
    cookie = salesmanCookie;
    await request('POST', '/api/salesman/customers', { name: ' ' }, 400);
    await request('POST', '/api/salesman/customers', { name: 'Invalid', latitude: -6, longitude: '' }, 400);
    await request('POST', '/api/salesman/customers', { name: 'Invalid', latitude: -91, longitude: 106 }, 400);
    const newCustomer = await request('POST', '/api/salesman/customers', {
      name: ' Toko baru ', phone: ' 081234 ', address: ' Alamat ', latitude: '-6.2', longitude: '106.8',
      distId: otherCustomer.dist_id
    }, 201);
    assert.deepEqual([newCustomer.name, newCustomer.phone, newCustomer.address, newCustomer.latitude, newCustomer.longitude],
      ['Toko baru', '081234', 'Alamat', -6.2, 106.8]);
    assert.equal(newCustomer.dist_id, testDist);
    assert.equal(newCustomer.salesman_id, salesman.id);
    const withoutCoordinates = await request('POST', '/api/salesman/customers',
      { name: 'Tanpa koordinat', latitude: '', longitude: '' }, 201);
    assert.deepEqual([withoutCoordinates.phone, withoutCoordinates.address, withoutCoordinates.latitude, withoutCoordinates.longitude],
      [null, null, null, null]);
    assert.ok((await request('GET', '/api/salesman/customers')).some((item) => item.id === newCustomer.id));
    cookie = otherCookie;
    assert.ok(!(await request('GET', '/api/customers')).some((item) => item.id === newCustomer.id));
    cookie = firstCookie;
    await request('PUT', `/api/salesmen/${legacySalesmanId}`, { ...salesmanData, name: 'Legacy', phone: '0800000001' });
    legacy = (await request('GET', '/api/salesmen')).find((item) => item.id === legacySalesmanId);
    assert.equal(legacy.login_enabled, true);
    const { password, imageUrl: photo, ...update } = salesmanData;
    await request('PUT', `/api/salesmen/${salesman.id}`, { ...update, name: 'Updated', code: 'changed' });
    record = (await request('GET', '/api/salesmen')).find((item) => item.id === salesman.id);
    assert.deepEqual([record.code, record.name, record.image_url, record.login_enabled], [salesman.code, 'Updated', photo, true]);
    await request('PUT', `/api/salesmen/${salesman.id}`, { ...update, imageUrl: null, password: 'new-salesman-password' });
    assert.equal((await request('GET', '/api/salesmen')).find((item) => item.id === salesman.id).image_url, null);
    await request('POST', '/api/salesman/login', { phone: '0800000002', password }, 401);
    await request('POST', '/api/salesman/login', { phone: '0800000002', password: 'new-salesman-password' });
    cookie = firstCookie;
    await request('DELETE', `/api/salesmen/${salesman.id}`, undefined, 204);
    await request('DELETE', `/api/salesmen/${salesman.id}`, undefined, 404);
    assert.equal((await request('GET', '/api/salesmen')).find((item) => item.id === salesman.id).active, false);
    await request('POST', '/api/salesman/login', { phone: '0800000002', password: 'new-salesman-password' }, 401);
    cookie = otherCookie;
    const shared = await request('GET', '/api/uom');
    assert.ok(shared.some((item) => item.uom === 'PAK/6' && item.keterangan === 'Paket'));
    assert.ok(shared.some((item) => item.uom === 'legacy' && item.keterangan === 'Tetap'));
    await request('PUT', '/api/uom', { originalUom: 'PAK/6', uom: 'PAK/6', keterangan: 'Paket enam' });
    cookie = firstCookie;
    assert.ok((await request('GET', '/api/uom')).some((item) => item.uom === 'PAK/6' && item.keterangan === 'Paket enam'));
    const supplier = await request('POST', '/api/suppliers', { name: 'Test supplier' }, 201);
    await request('POST', '/api/customers', { name: 'Invalid', latitude: 91, longitude: 106 }, 400);
    await request('POST', '/api/customers', { name: 'Invalid', latitude: -6, longitude: '' }, 400);
    const customer = await request('POST', '/api/customers',
      { name: 'Test customer', salesmanId: legacySalesmanId, latitude: '-6.2', longitude: '106.8' }, 201);
    assert.deepEqual([customer.latitude, customer.longitude], [-6.2, 106.8]);
    await request('PUT', `/api/customers/${customer.id}`, { name: 'Test customer' }, 400);
    const unchangedCustomer = await request('PUT', `/api/customers/${customer.id}`,
      { name: 'Test customer', salesmanId: legacySalesmanId });
    assert.deepEqual([unchangedCustomer.latitude, unchangedCustomer.longitude], [-6.2, 106.8]);
    await request('PUT', `/api/customers/${customer.id}`, { name: 'Test customer', latitude: null, longitude: 181 }, 400);
    const clearedCustomer = await request('PUT', `/api/customers/${customer.id}`,
      { name: 'Test customer', salesmanId: legacySalesmanId, latitude: '', longitude: '' });
    assert.deepEqual([clearedCustomer.latitude, clearedCustomer.longitude], [null, null]);
    await request('PUT', `/api/customers/${customer.id}`,
      { name: 'Test customer', salesmanId: legacySalesmanId, latitude: -6.2, longitude: 106.8 });
    const imageUrl = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a00000000', 'hex').toString('base64')}`;
    const driverData = { name: 'Test driver', phone: '0800000000', address: 'Test address', licenseNumber: 'SIM-TEST', licenseExpires: '2030-12-31', imageUrl, password: 'driver-testing-password' };
    await request('POST', '/api/drivers', { ...driverData, phone: ' ' }, 400);
    await request('POST', '/api/drivers', { ...driverData, licenseNumber: '' }, 400);
    await request('POST', '/api/drivers', { ...driverData, licenseExpires: '2025-02-29' }, 400);
    await request('POST', '/api/drivers', { ...driverData, imageUrl: 'data:image/png;base64,YmFk' }, 400);
    await request('POST', '/api/drivers', { ...driverData, password: 'short' }, 400);
    const generatedDriverCode = await request('GET', '/api/drivers/new-code');
    assert.match(generatedDriverCode.code, /^DRV-[0-9A-F]{12}$/);
    const driver = await request('POST', '/api/drivers', { ...driverData, code: generatedDriverCode.code }, 201);
    assert.match(driver.code, /^DRV-[0-9A-F]{12}$/);
    assert.equal(driver.code, generatedDriverCode.code);
    await request('POST', '/api/drivers', { ...driverData, code: driver.code }, 409);
    await request('POST', '/api/drivers', { ...driverData, code: 'invalid' }, 400);
    let drivers = await request('GET', '/api/drivers');
    assert.deepEqual([drivers[0].code, drivers[0].name, drivers[0].license_expires, drivers[0].image_url, drivers[0].active],
      [driver.code, 'Test driver', '2030-12-31', imageUrl, true]);
    assert.equal(drivers[0].login_enabled, true);
    const trackingOtherDriver = await request('POST', '/api/drivers', { ...driverData, phone: '0800000007' }, 201);
    await request('POST', '/api/tracking-stores', { name: 'Invalid store', supervisorId: driver.id, latitude: 0, longitude: '' }, 400);
    const trackingStore = await request('POST', '/api/tracking-stores',
      { name: 'Prospect one', supervisorId: driver.id, latitude: 0, longitude: 106 }, 201);
    const updatedTrackingStore = await request('PUT', `/api/tracking-stores/${trackingStore.id}`,
      { name: 'Prospect one', supervisorId: driver.id, address: 'Test address' });
    assert.deepEqual([updatedTrackingStore.latitude, updatedTrackingStore.longitude], [0, 106]);
    const otherTrackingStore = await request('POST', '/api/tracking-stores',
      { name: 'Prospect two', supervisorId: trackingOtherDriver.id }, 201);
    cookie = otherCookie;
    assert.deepEqual(await request('GET', '/api/tracking-stores'), []);
    await request('PUT', `/api/tracking-stores/${trackingStore.id}`,
      { name: 'Cross tenant', supervisorId: trackingOtherDriver.id }, 404);
    cookie = firstCookie;
    await request('POST', '/api/driver/login', { phone: driverData.phone, password: 'wrong-password' }, 401);
    await request('POST', '/api/driver/login', { phone: '0800000000abc', password: driverData.password }, 401);
    await request('POST', '/api/driver/login', { code: driver.code, password: driverData.password }, 401);
    await request('POST', '/api/driver/login', { phone: '+62 800-000-000', password: driverData.password }, 200);
    const driverCookie = cookie;
    await request('GET', '/api/driver/deliveries', undefined, 403);
    const beforeAttendance = await request('GET', '/api/driver/attendance');
    assert.equal(beforeAttendance.onDuty, false);
    assert.equal(beforeAttendance.canCheckIn, true);
    const checkIns = await Promise.all([1, 2].map(() => fetch(`${base}/api/driver/attendance/check-in`, {
      method: 'POST', headers: { Cookie: driverCookie }
    })));
    assert.deepEqual(checkIns.map((response) => response.status).sort(), [201, 409]);
    assert.equal((await request('GET', '/api/driver/attendance')).onDuty, true);
    const assignedStores = await request('GET', '/api/driver/tracking-stores');
    assert.deepEqual(assignedStores.map((store) => store.id), [trackingStore.id]);
    assert.deepEqual([assignedStores[0].latitude, assignedStores[0].longitude], [0, 106]);
    await request('POST', `/api/driver/tracking-stores/${otherTrackingStore.id}/visit`, {}, 404);
    const visit = await request('POST', `/api/driver/tracking-stores/${trackingStore.id}/visit`, {});
    assert.ok(visit.visited_at);
    await request('POST', `/api/driver/tracking-stores/${trackingStore.id}/visit`, {}, 409);
    cookie = firstCookie;
    await request('PUT', `/api/tracking-stores/${trackingStore.id}`,
      { name: 'Changed', supervisorId: driver.id }, 409);
    await request('DELETE', `/api/drivers/${trackingOtherDriver.id}`, undefined, 204);
    cookie = driverCookie;
    const androidCookie = `$Version="1"; ${driverCookie.replace('=', '="')}";$Path="/";$Domain="10.0.2.2"`;
    cookie = androidCookie;
    assert.deepEqual(await request('GET', '/api/driver/deliveries'), []);
    const tamperedCookie = driverCookie.slice(0, -1) + (driverCookie.endsWith('0') ? '1' : '0');
    cookie = `$Version="1"; ${tamperedCookie.replace('=', '="')}";$Path="/"`;
    await request('GET', '/api/driver/deliveries', undefined, 401);
    cookie = androidCookie;
    await request('POST', '/api/logout', undefined, 204);
    cookie = androidCookie;
    await request('GET', '/api/driver/deliveries', undefined, 401);
    await request('POST', '/api/driver/login', { phone: driverData.phone, password: driverData.password }, 200);
    await request('GET', '/api/drivers', undefined, 401);
    cookie = otherCookie;
    assert.deepEqual(await request('GET', '/api/drivers'), []);
    await request('PUT', `/api/drivers/${driver.id}`, driverData, 404);
    await request('DELETE', `/api/drivers/${driver.id}`, undefined, 404);
    const duplicatePhoneDriver = await request('POST', '/api/drivers', { ...driverData, phone: '+62 800-000-000' }, 201);
    cookie = firstCookie;
    await request('POST', '/api/driver/login', { phone: driverData.phone, password: driverData.password }, 401);
    cookie = otherCookie;
    await request('DELETE', `/api/drivers/${duplicatePhoneDriver.id}`, undefined, 204);
    cookie = firstCookie;
    const { imageUrl: unusedDriverPhoto, ...editedDriverData } = driverData;
    await request('PUT', `/api/drivers/${driver.id}`, { ...editedDriverData, name: 'Updated driver' });
    drivers = await request('GET', '/api/drivers');
    assert.deepEqual([drivers[0].name, drivers[0].code, drivers[0].image_url], ['Updated driver', driver.code, imageUrl]);
    await request('PUT', `/api/drivers/${driver.id}`, { ...editedDriverData, imageUrl: null });
    assert.equal((await request('GET', '/api/drivers'))[0].image_url, null);
    await request('DELETE', `/api/drivers/${driver.id}`, undefined, 204);
    assert.equal((await request('GET', '/api/drivers'))[0].active, false);
    await request('DELETE', `/api/drivers/${driver.id}`, undefined, 404);
    const productData = {
      sku: 'TEST', name: 'Test product', satuanBesar: 'dus', satuanTengah: 'pak',
      satuanKecil: 'pcs', konv1: 2, konv2: 3, cost: 0, price: '3.123456', reorderLevel: 5,
      category: 'Test', supplierId: supplier.id, imageUrl
    };
    await request('POST', '/api/products', { ...productData, imageUrl: 'data:image/png;base64,YmFk' }, 400);
    const product = await request('POST', '/api/products', {
      ...productData
    }, 201);
    const generated = await request('GET', '/api/products/new-sku');
    assert.match(generated.sku, /^DS-[0-9A-F]{12}$/);
    const localProduct = await request('POST', '/api/products', { ...productData, sku: generated.sku, name: 'Local product' }, 201);
    assert.equal(localProduct.sku, generated.sku);
    await pool.query('DELETE FROM ws_dist.products WHERE id=$1', [localProduct.id]);
    const duplicate = await request('POST', '/api/products', productData, 409);
    assert.equal(duplicate.error, 'SKU sudah digunakan.');
    await request('PUT', `/api/products/${product.id}`, { ...productData, sku: 'CHANGED' }, 400);
    const listed = await request('GET', '/api/products');
    assert.deepEqual([listed[0].category, listed[0].supplier_id, listed[0].image_url, listed[0].price], ['Test', supplier.id, imageUrl, '3.123456']);
    assert.deepEqual([listed[0].qty_besar, listed[0].qty_tengah, listed[0].qty_kecil], [0, 0, 0]);
    const maxPhoto = Buffer.alloc(2 * 1024 * 1024);
    Buffer.from('89504e470d0a1a0a', 'hex').copy(maxPhoto);
    const maxImageUrl = `data:image/png;base64,${maxPhoto.toString('base64')}`;
    const withMaxPhoto = await request('PUT', `/api/products/${product.id}`, { ...productData, imageUrl: maxImageUrl });
    assert.equal(withMaxPhoto.image_url, maxImageUrl);
    const oversizedPhoto = Buffer.concat([maxPhoto, Buffer.alloc(1)]);
    await request('PUT', `/api/products/${product.id}`, {
      ...productData, imageUrl: `data:image/png;base64,${oversizedPhoto.toString('base64')}`
    }, 400);
    await request('PUT', `/api/products/${product.id}`, productData);
    const distId = (await pool.query('SELECT dist_id FROM ws_dist.products WHERE id=$1', [product.id])).rows[0].dist_id;
    const legacyPurchase = crypto.randomUUID();
    const legacyItem = crypto.randomUUID();
    await pool.query('INSERT INTO ws_dist.purchases (id, dist_id, reference, supplier_id, total) VALUES ($1,$2,$3,$4,0)', [legacyPurchase, distId, 'LEGACY', supplier.id]);
    await pool.query('INSERT INTO ws_dist.purchase_items (id,dist_id,purchase_id,product_id,product_name,quantity,unit_cost,subtotal) VALUES ($1,$2,$3,$4,$5,2,0,0)', [legacyItem, distId, legacyPurchase, product.id, 'Legacy']);
    await pool.query('ALTER TABLE ws_dist.purchase_items DROP COLUMN received_quantity');
    await pool.query('ALTER TABLE ws_dist.product_discount_tiers ADD CONSTRAINT legacy_product_tier_unique UNIQUE (dist_id, product_id, unit_level, minimum_quantity)');
    await pool.query('ALTER TABLE ws_dist.total_discount_tiers ADD CONSTRAINT legacy_total_tier_unique UNIQUE (dist_id, minimum_amount)');
    delete require.cache[require.resolve(appFile)];
    await require(appFile).ensureSchema();
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM pg_constraint WHERE conname IN ('legacy_product_tier_unique', 'legacy_total_tier_unique')")).rows[0].count, 0);
    assert.equal((await pool.query('SELECT received_quantity FROM ws_dist.purchase_items WHERE id=$1', [legacyItem])).rows[0].received_quantity, 2);
    assert.equal((await request('GET', '/api/purchases')).find((p) => p.id === legacyPurchase).receipt_status, 'received');
    await request('POST', `/api/purchases/${legacyPurchase}/receipts`, { items: [{ purchaseItemId: legacyItem, quantity: 1 }] }, 409);

    const firstPurchase = await request('POST', '/api/purchases', {
      supplierId: supplier.id,
      items: [{ productId: product.id, unitLevel: 'besar', quantity: 2, unitCost: 30 }]
    }, 201);
    let row = (await pool.query('SELECT * FROM ws_dist.products WHERE id=$1', [product.id])).rows[0];
    assert.deepEqual([row.qty_besar, row.qty_tengah, row.qty_kecil, Number(row.cost)], [0, 0, 0, 0]);
    assert.equal((await request('GET', '/api/purchases')).find((p) => p.id === firstPurchase.id).receipt_status, 'pending');
    await request('DELETE', `/api/products/${product.id}`, undefined, 409);
    const firstItem = (await request('GET', `/api/purchases/${firstPurchase.id}/items`))[0];
    const firstReceipt = await request('POST', `/api/purchases/${firstPurchase.id}/receipts`, { items: [{ purchaseItemId: firstItem.id, quantity: 1 }] }, 201);
    const receiptDetails = await request('GET', `/api/purchase-receipts/${firstReceipt.id}/items`);
    assert.deepEqual([receiptDetails[0].product_name, receiptDetails[0].quantity, receiptDetails[0].uom_label], ['Test product', 1, 'dus']);
    row = (await pool.query('SELECT * FROM ws_dist.products WHERE id=$1', [product.id])).rows[0];
    assert.deepEqual([row.qty_besar, row.qty_tengah, row.qty_kecil, Number(row.cost)], [1, 0, 0, 5]);
    assert.equal((await request('GET', '/api/purchases')).find((p) => p.id === firstPurchase.id).receipt_status, 'partial');
    await request('POST', `/api/purchases/${firstPurchase.id}/receipts`, { items: [{ purchaseItemId: firstItem.id, quantity: 2 }] }, 409);
    await request('POST', `/api/purchases/${firstPurchase.id}/receipts`, { items: [{ purchaseItemId: firstItem.id, quantity: 1 }] }, 201);
    await request('POST', `/api/purchases/${firstPurchase.id}/receipts`, { items: [{ purchaseItemId: firstItem.id, quantity: 1 }] }, 409);
    assert.equal((await request('GET', '/api/purchases')).find((p) => p.id === firstPurchase.id).receipt_status, 'received');
    assert.ok(!(await request('GET', '/api/purchases?pending=1')).some((p) => p.id === firstPurchase.id || p.id === legacyPurchase));
    row = (await pool.query('SELECT * FROM ws_dist.products WHERE id=$1', [product.id])).rows[0];
    assert.deepEqual([row.qty_besar, row.qty_tengah, row.qty_kecil, Number(row.cost)], [2, 0, 0, 5]);
    const secondPurchase = await request('POST', '/api/purchases', {
      supplierId: supplier.id,
      items: [{ productId: product.id, unitLevel: 'kecil', quantity: 1, unitCost: 1 }]
    }, 201);
    const secondItem = (await request('GET', `/api/purchases/${secondPurchase.id}/items`))[0];
    const receiptUrl = `${base}/api/purchases/${secondPurchase.id}/receipts`;
    const concurrent = await Promise.all([1, 2].map(() => fetch(receiptUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: firstCookie },
      body: JSON.stringify({ items: [{ purchaseItemId: secondItem.id, quantity: 1 }] })
    })));
    assert.deepEqual(concurrent.map((response) => response.status).sort(), [201, 409]);
    assert.equal((await request('GET', '/api/purchase-receipts')).length, 3);
    row = (await pool.query('SELECT * FROM ws_dist.products WHERE id=$1', [product.id])).rows[0];
    assert.deepEqual([row.qty_besar, row.qty_tengah, row.qty_kecil, row.cost], [2, 0, 1, '4.692308']);
    const saleLine = [{ productId: product.id, unitLevel: 'besar', quantity: 1 }];
    for (const customerId of [undefined, null, '', 'invalid', otherCustomer.id]) {
      await request('POST', '/api/sales', { customerId, items: saleLine }, 400);
    }
    const sale = await request('POST', '/api/sales', { customerId: customer.id,
      items: [{ productId: product.id, unitLevel: 'besar', quantity: 1, unitPrice: 0 }], paidAmount: 0
    }, 201);
    assert.equal(Number(sale.total), 18.74);
    let items = await request('GET', `/api/sales/${sale.id}/items`);
    assert.equal(items[0].unit, 'dus');
    const stockError = await request('POST', '/api/sales', { customerId: customer.id,
      items: [{ productId: product.id, unitLevel: 'besar', quantity: 2 }], paidAmount: 0
    }, 409);
    assert.match(stockError.error, /Stok Test product tidak mencukupi\. Stok saat ini: 1 dus · 0 pak · 1 pcs \(total 7 pcs\)/);
    row = (await pool.query('SELECT * FROM ws_dist.products WHERE id=$1', [product.id])).rows[0];
    assert.deepEqual([row.qty_besar, row.qty_tengah, row.qty_kecil], [1, 0, 1]);
    await request('PUT', `/api/products/${product.id}`, {
      sku: 'TEST', name: 'Test product', satuanBesar: 'dus', satuanTengah: 'pak',
      satuanKecil: 'pcs', konv1: 1, konv2: 3, cost: 5, price: 3, reorderLevel: 5
    });
    await request('POST', `/api/sales/${sale.id}/returns`, {
      reason: 'Test return', items: [{ saleItemId: items[0].id, quantity: 1 }]
    }, 201);
    row = (await pool.query('SELECT * FROM ws_dist.products WHERE id=$1', [product.id])).rows[0];
    assert.deepEqual([row.qty_besar, row.qty_tengah, row.qty_kecil], [4, 0, 1]);
    assert.deepEqual([row.category, row.supplier_id, row.image_url], ['Test', supplier.id, imageUrl]);

    const tier = await request('POST', '/api/discount-tiers', {
      productId: product.id, unitLevel: 'tengah', minimumQuantity: 2, discountPercent: '8.00'
    }, 201);
    await request('POST', '/api/discount-tiers', { productId: product.id, unitLevel: 'besar', minimumQuantity: 3, discountPercent: 5 }, 201);
    const bestTier = await request('POST', '/api/discount-tiers', { productId: product.id, unitLevel: 'kecil', minimumQuantity: 10, discountPercent: 12.5 }, 201);
    await request('POST', '/api/discount-tiers', { productId: product.id, unitLevel: 'kecil', minimumQuantity: 1, discountPercent: '1.001' }, 400);
    await request('POST', '/api/discount-tiers', { productId: product.id, unitLevel: 'kecil', minimumQuantity: 1, discountPercent: 0 }, 400);
    await request('POST', '/api/discount-tiers', { productId: product.id, unitLevel: 'kecil', minimumQuantity: 1, discountPercent: '100.01' }, 400);
    await request('POST', '/api/discount-tiers', { productId: product.id, unitLevel: 'tengah', minimumQuantity: 2, discountPercent: 3 }, 409);
    await request('PUT', `/api/discount-tiers/${tier.id}`, { productId: product.id, unitLevel: 'tengah', minimumQuantity: 2, discountPercent: 8 });
    await request('POST', '/api/sales', { customerId: customer.id, items: [
      { productId: product.id, unitLevel: 'kecil', quantity: 1 },
      { productId: product.id, unitLevel: 'kecil', quantity: 1 }
    ] }, 400);
    await request('POST', '/api/sales', { customerId: customer.id, items: [
      { productId: product.id, unitLevel: 'besar', quantity: 3 },
      { productId: product.id, unitLevel: 'tengah', quantity: 2 }
    ] }, 409);
    await request('POST', '/api/sales', { customerId: customer.id, items: [
      { productId: product.id, unitLevel: 'besar', quantity: 2147483647 }
    ] }, 400);
    const belowMinimum = await request('POST', '/api/sales', { customerId: customer.id, items: [{ productId: product.id, unitLevel: 'kecil', quantity: 1 }] }, 201);
    assert.equal(belowMinimum.total, '3.00');
    const belowItems = await request('GET', `/api/sales/${belowMinimum.id}/items`);
    assert.equal(belowItems[0].discount_percent, '0.00');
    await request('POST', `/api/sales/${belowMinimum.id}/returns`, { reason: 'Return', items: [{ saleItemId: belowItems[0].id, quantity: 1 }] }, 201);

    const combinedSale = await request('POST', '/api/sales', { customerId: customer.id, items: [
      { productId: product.id, unitLevel: 'besar', quantity: 1, unitPrice: 0 },
      { productId: product.id, unitLevel: 'tengah', quantity: 2 },
      { productId: product.id, unitLevel: 'kecil', quantity: 1 }
    ] }, 201);
    assert.equal(combinedSale.total, '26.27');
    let combinedItems = await request('GET', `/api/sales/${combinedSale.id}/items`);
    assert.deepEqual(combinedItems.map((item) => item.discount_percent), ['12.50', '12.50', '12.50']);
    assert.deepEqual(combinedItems.map((item) => Number(item.unit_price)).sort((a, b) => a - b), [2.63, 7.88, 7.88]);
    row = (await pool.query('SELECT * FROM ws_dist.products WHERE id=$1', [product.id])).rows[0];
    assert.deepEqual([row.qty_besar, row.qty_tengah, row.qty_kecil], [1, 0, 0]);
    await request('DELETE', `/api/discount-tiers/${bestTier.id}`, undefined, 204);
    const convertedProduct = {
      sku: 'TEST', name: 'Test product', satuanBesar: 'dus', satuanTengah: 'pak',
      satuanKecil: 'pcs', konv1: 1, konv2: 2, cost: 5, price: 3, reorderLevel: 5
    };
    await request('PUT', `/api/products/${product.id}`, convertedProduct);
    const combinedReturn = await request('POST', `/api/sales/${combinedSale.id}/returns`, {
      reason: 'Return all units', items: combinedItems.map((item) => ({ saleItemId: item.id, quantity: item.quantity }))
    }, 201);
    assert.equal(combinedReturn.total, '26.27');
    row = (await pool.query('SELECT * FROM ws_dist.products WHERE id=$1', [product.id])).rows[0];
    assert.deepEqual([row.qty_besar, row.qty_tengah, row.qty_kecil], [6, 0, 1]);
    await request('PUT', `/api/products/${product.id}`, { ...convertedProduct, konv2: 3 });

    const lowerTierSale = await request('POST', '/api/sales', { customerId: customer.id, items: [
      { productId: product.id, unitLevel: 'besar', quantity: 1 },
      { productId: product.id, unitLevel: 'tengah', quantity: 2 }
    ] }, 201);
    combinedItems = await request('GET', `/api/sales/${lowerTierSale.id}/items`);
    assert.ok(combinedItems.every((item) => item.discount_percent === '8.00'));
    await request('POST', `/api/sales/${lowerTierSale.id}/returns`, {
      reason: 'Return', items: combinedItems.map((item) => ({ saleItemId: item.id, quantity: item.quantity }))
    }, 201);
    const freeTier = await request('POST', '/api/discount-tiers', { productId: product.id, unitLevel: 'kecil', minimumQuantity: 1, discountPercent: 100 }, 201);
    const freeSale = await request('POST', '/api/sales', { customerId: customer.id, items: [{ productId: product.id, unitLevel: 'kecil', quantity: 1 }] }, 201);
    assert.equal(freeSale.total, '0.00');
    assert.equal(freeSale.status, 'paid');
    const freeItems = await request('GET', `/api/sales/${freeSale.id}/items`);
    await request('POST', `/api/sales/${freeSale.id}/returns`, { reason: 'Return', items: [{ saleItemId: freeItems[0].id, quantity: 1 }] }, 201);
    await request('DELETE', `/api/discount-tiers/${freeTier.id}`, undefined, 204);

    const nominalTier = await request('POST', '/api/discount-tiers', {
      scope: 'product', productId: product.id, unitLevel: 'kecil', minimumQuantity: 1, discountType: 'amount', discountValue: '1.00'
    }, 201);
    const totalTier = await request('POST', '/api/discount-tiers', {
      scope: 'total', minimumAmount: '9.00', discountType: 'percent', discountValue: '20'
    }, 201);
    const nominalTotalTier = await request('POST', '/api/discount-tiers', {
      scope: 'total', minimumAmount: '8.00', discountType: 'amount', discountValue: '1.01'
    }, 201);
    const dates = (await pool.query(`SELECT
      to_char((now() AT TIME ZONE 'Asia/Jakarta')::date - 1, 'YYYY-MM-DD') AS yesterday,
      to_char((now() AT TIME ZONE 'Asia/Jakarta')::date, 'YYYY-MM-DD') AS today,
      to_char((now() AT TIME ZONE 'Asia/Jakarta')::date + 1, 'YYYY-MM-DD') AS tomorrow`)).rows[0];
    const productDiscount = { scope: 'product', productId: product.id, unitLevel: 'kecil', minimumQuantity: 1, discountType: 'amount', discountValue: '1.00' };
    const orderDiscount = { scope: 'total', minimumAmount: '9.00', discountType: 'percent', discountValue: '20' };
    await request('PUT', `/api/discount-tiers/${nominalTier.id}`, { ...productDiscount, startDate: dates.today, endDate: dates.today });
    await request('PUT', `/api/discount-tiers/${totalTier.id}`, { ...orderDiscount, startDate: dates.today, endDate: dates.today });
    const expiredProduct = await request('POST', '/api/discount-tiers', { ...productDiscount, discountType: 'percent', discountValue: '100', endDate: dates.yesterday }, 201);
    const futureProduct = await request('POST', '/api/discount-tiers', { ...productDiscount, discountType: 'percent', discountValue: '100', startDate: dates.tomorrow }, 201);
    const expiredTotal = await request('POST', '/api/discount-tiers', { ...orderDiscount, discountValue: '100', endDate: dates.yesterday }, 201);
    const futureTotal = await request('POST', '/api/discount-tiers', { ...orderDiscount, discountValue: '100', startDate: dates.tomorrow }, 201);
    await request('POST', '/api/discount-tiers', { ...productDiscount, startDate: dates.today, endDate: dates.tomorrow }, 409);
    await request('POST', '/api/discount-tiers', { ...orderDiscount, startDate: dates.yesterday, endDate: dates.today }, 409);
    await request('POST', '/api/discount-tiers', { ...orderDiscount, minimumAmount: '10', startDate: dates.tomorrow, endDate: dates.today }, 400);
    await request('POST', '/api/discount-tiers', { ...orderDiscount, minimumAmount: '10', startDate: '2025-02-29' }, 400);
    const concurrentTiers = await Promise.all([1, 2].map(() => fetch(`${base}/api/discount-tiers`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: firstCookie },
      body: JSON.stringify({ ...orderDiscount, minimumAmount: '100', startDate: dates.today, endDate: dates.today })
    })));
    assert.deepEqual(concurrentTiers.map((response) => response.status).sort(), [201, 409]);
    const createdTier = await concurrentTiers.find((response) => response.status === 201).json();
    await request('DELETE', `/api/discount-tiers/${createdTier.id}`, undefined, 204);
    const allTiers = await request('GET', '/api/discount-tiers');
    assert.deepEqual([allTiers.find((item) => item.id === nominalTier.id).start_date, allTiers.find((item) => item.id === nominalTier.id).end_date], [dates.today, dates.today]);
    const activeTiers = await request('GET', '/api/discount-tiers?active=1');
    assert.ok(activeTiers.some((item) => item.id === nominalTier.id));
    assert.ok(activeTiers.some((item) => item.id === totalTier.id));
    assert.ok(!activeTiers.some((item) => [expiredProduct.id, futureProduct.id, expiredTotal.id, futureTotal.id].includes(item.id)));
    await request('PUT', `/api/discount-tiers/${totalTier.id}`, orderDiscount);
    assert.equal((await request('GET', '/api/discount-tiers')).find((item) => item.id === totalTier.id).start_date, dates.today);
    await request('POST', '/api/discount-tiers', { scope: 'total', minimumAmount: '8.00', discountType: 'percent', discountValue: '5' }, 409);
    await request('POST', '/api/discount-tiers', { scope: 'total', minimumAmount: '1.001', discountType: 'amount', discountValue: '1' }, 400);
    await request('POST', '/api/discount-tiers', { scope: 'total', minimumAmount: '1', discountType: 'amount', discountValue: '0' }, 400);
    assert.ok((await request('GET', '/api/discount-tiers')).some((item) => item.id === totalTier.id && item.scope === 'total'));
    cookie = otherCookie;
    await request('PUT', `/api/discount-tiers/${totalTier.id}`, { scope: 'total', minimumAmount: 1, discountType: 'amount', discountValue: 1 }, 404);
    await request('DELETE', `/api/discount-tiers/${totalTier.id}`, undefined, 404);
    cookie = firstCookie;
    await request('POST', '/api/sales', { customerId: customer.id,
      paidAmount: '4.81', items: [{ productId: product.id, unitLevel: 'kecil', quantity: 3 }]
    }, 400);
    const stackedSale = await request('POST', '/api/sales', { customerId: customer.id,
      items: [{ productId: product.id, unitLevel: 'kecil', quantity: 3 }]
    }, 201);
    assert.equal(stackedSale.total, '4.80');
    const stackedItems = await request('GET', `/api/sales/${stackedSale.id}/items`);
    assert.equal(stackedItems[0].unit_price, '2.00');
    await request('PUT', '/api/profile', { distributorName: 'Test', address: 'Alamat distributor', phone: '08001234' });
    let document = await request('GET', `/api/sales/${stackedSale.id}/document`);
    assert.deepEqual([document.invoice_number, document.total, document.subtotal, document.order_discount, document.distributor_name, document.distributor_address, document.distributor_phone, document.customer_name],
      [stackedSale.invoiceNumber, '4.80', '6.00', '1.20', 'Test', 'Alamat distributor', '08001234', 'Test customer']);
    assert.deepEqual([document.items[0].product_name, document.items[0].quantity, document.items[0].unit, document.items[0].unit_price], ['Test product', 3, 'pcs', '2.00']);
    cookie = otherCookie;
    await request('GET', `/api/sales/${stackedSale.id}/document`, undefined, 404);
    cookie = firstCookie;
    for (let i = 0; i < 3; i++) {
      const returned = await request('POST', `/api/sales/${stackedSale.id}/returns`, {
        reason: 'Partial return', items: [{ saleItemId: stackedItems[0].id, quantity: 1 }]
      }, 201);
      assert.equal(returned.total, '1.60');
      if (i === 0) {
        document = await request('GET', `/api/sales/${stackedSale.id}/document`);
        assert.deepEqual([document.returned_total, document.due, document.items[0].returned_quantity], ['1.60', '3.20', 1]);
      }
    }
    await request('DELETE', `/api/discount-tiers/${nominalTotalTier.id}`, undefined, 204);
    await request('PUT', `/api/discount-tiers/${totalTier.id}`, {
      scope: 'total', minimumAmount: '9', discountType: 'amount', discountValue: '0.01'
    });
    const roundingSale = await request('POST', '/api/sales', { customerId: customer.id,
      items: [{ productId: product.id, unitLevel: 'kecil', quantity: 3 }]
    }, 201);
    assert.equal(roundingSale.total, '5.99');
    const roundingItems = await request('GET', `/api/sales/${roundingSale.id}/items`);
    for (const expected of ['2.00', '2.00', '1.99']) {
      const returned = await request('POST', `/api/sales/${roundingSale.id}/returns`, {
        reason: 'Partial return', items: [{ saleItemId: roundingItems[0].id, quantity: 1 }]
      }, 201);
      assert.equal(returned.total, expected);
    }
    await request('DELETE', `/api/discount-tiers/${nominalTier.id}`, undefined, 204);
    await request('DELETE', `/api/discount-tiers/${totalTier.id}`, undefined, 204);
    for (const id of [expiredProduct.id, futureProduct.id, expiredTotal.id, futureTotal.id]) await request('DELETE', `/api/discount-tiers/${id}`, undefined, 204);

    const otherDist = crypto.randomUUID();
    const otherSupplier = crypto.randomUUID();
    await pool.query('INSERT INTO ws_dist.distributor (kode_dist, nama_dist) VALUES ($1, $2)', [otherDist, 'Other']);
    await assert.rejects(pool.query(`INSERT INTO ws_dist.product_discount_tiers
      (id, dist_id, product_id, unit_level, minimum_quantity, discount_percent) VALUES ($1,$2,$3,'kecil',1,5)`,
    [crypto.randomUUID(), otherDist, product.id]), { code: '23503' });
    await pool.query('INSERT INTO ws_dist.suppliers (id, dist_id, name) VALUES ($1, $2, $3)', [otherSupplier, otherDist, 'Other supplier']);
    await assert.rejects(pool.query('UPDATE ws_dist.products SET supplier_id=$2 WHERE id=$1', [product.id, otherSupplier]), { code: '23503' });
    await request('PUT', `/api/products/${product.id}`, { ...productData, supplierId: otherSupplier }, 400);
    cookie = otherCookie;
    assert.deepEqual(await request('GET', '/api/products'), []);
    assert.deepEqual(await request('GET', '/api/suppliers'), []);
    assert.deepEqual(await request('GET', '/api/sales'), []);
    assert.deepEqual(await request('GET', '/api/purchases'), []);
    assert.deepEqual(await request('GET', '/api/purchase-receipts'), []);
    assert.deepEqual(await request('GET', '/api/discount-tiers'), []);
    await request('POST', '/api/discount-tiers', { productId: product.id, unitLevel: 'kecil', minimumQuantity: 1, discountPercent: 10 }, 404);
    await request('PUT', `/api/discount-tiers/${tier.id}`, { productId: product.id, unitLevel: 'kecil', minimumQuantity: 1, discountPercent: 10 }, 404);
    await request('DELETE', `/api/discount-tiers/${tier.id}`, undefined, 404);
    await request('GET', `/api/purchases/${firstPurchase.id}/items`, undefined, 404);
    await request('GET', `/api/purchase-receipts/${firstReceipt.id}/items`, undefined, 404);
    await request('POST', `/api/purchases/${firstPurchase.id}/receipts`, { items: [{ purchaseItemId: firstItem.id, quantity: 1 }] }, 404);
    assert.equal((await request('GET', '/api/profile')).distributorName, 'Other test');
    await request('PUT', '/api/profile', { distributorName: 'Other updated', owner: 'Owner', address: 'Address', phone: '123' });
    cookie = firstCookie;
    assert.equal((await request('GET', '/api/profile')).distributorName, 'Test');
    await request('PUT', `/api/products/${product.id}`, {
      ...productData, konv1: 1, cost: '4.692308', category: '', supplierId: '', imageUrl: ''
    });
    row = (await pool.query('SELECT category, supplier_id, image_url, cost FROM ws_dist.products WHERE id=$1', [product.id])).rows[0];
    assert.deepEqual([row.category, row.supplier_id, row.image_url, row.cost], [null, null, null, '4.692308']);
    await pool.query(`
      ALTER TABLE ws_dist.products ADD COLUMN stock INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE ws_dist.products ADD CONSTRAINT products_independent_stock_check CHECK (stock >= 0);
      UPDATE ws_dist.products SET stock=77 WHERE sku='TEST';
    `);
    delete require.cache[require.resolve(appFile)];
    await require(appFile).ensureSchema();
    row = (await pool.query('SELECT * FROM ws_dist.products WHERE id=$1', [product.id])).rows[0];
    assert.deepEqual([row.qty_besar, row.qty_tengah, row.qty_kecil], [4, 0, 1]);
    assert.equal(Object.hasOwn(row, 'stock'), false);
    await pool.query(`
      ALTER TABLE ws_dist.products ADD COLUMN stock INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE ws_dist.products ADD COLUMN unit_besar TEXT;
      ALTER TABLE ws_dist.products ADD COLUMN unit_tengah TEXT;
      ALTER TABLE ws_dist.products ADD COLUMN unit_kecil TEXT;
      ALTER TABLE ws_dist.products ADD COLUMN konv_tengah INTEGER;
      ALTER TABLE ws_dist.products ADD COLUMN konv_kecil INTEGER;
      UPDATE ws_dist.products SET stock=2, unit_besar='dus', unit_tengah='pak',
        unit_kecil='pcs', konv_tengah=1, konv_kecil=3 WHERE sku='TEST';
    `);
    delete require.cache[require.resolve(appFile)];
    await require(appFile).ensureSchema();
    row = (await pool.query('SELECT * FROM ws_dist.products WHERE id=$1', [product.id])).rows[0];
    assert.deepEqual([row.qty_besar, row.qty_tengah, row.qty_kecil], [0, 0, 2]);
    assert.equal(Object.hasOwn(row, 'stock'), false);

    const snapshotProduct = await request('POST', '/api/products', { ...productData, sku: 'SNAPSHOT', name: 'Snapshot product', imageUrl: '' }, 201);
    const snapshotOrder = await request('POST', '/api/purchases', {
      supplierId: supplier.id,
      items: [{ productId: snapshotProduct.id, unitLevel: 'besar', quantity: 2, unitCost: 30 }]
    }, 201);
    const snapshotItem = (await request('GET', `/api/purchases/${snapshotOrder.id}/items`))[0];
    await request('PUT', `/api/products/${snapshotProduct.id}`, { ...productData, sku: 'SNAPSHOT', name: 'Snapshot product', imageUrl: '', konv1: 1 });
    await request('POST', `/api/purchases/${snapshotOrder.id}/receipts`, { items: [{ purchaseItemId: snapshotItem.id, quantity: 1 }] }, 201);
    const snapshotStock = (await pool.query('SELECT qty_besar, qty_tengah, qty_kecil, cost FROM ws_dist.products WHERE id=$1', [snapshotProduct.id])).rows[0];
    assert.deepEqual([snapshotStock.qty_besar, snapshotStock.qty_tengah, snapshotStock.qty_kecil, snapshotStock.cost], [2, 0, 0, '5.000000']);
    assert.ok((await request('GET', '/api/purchases?pending=1')).some((p) => p.id === snapshotOrder.id));

    const multiOrder = await request('POST', '/api/purchases', { supplierId: supplier.id, items: [
      { productId: product.id, unitLevel: 'kecil', quantity: 1, unitCost: 1 },
      { productId: snapshotProduct.id, unitLevel: 'kecil', quantity: 1, unitCost: 1 }
    ] }, 201);
    const multiItems = await request('GET', `/api/purchases/${multiOrder.id}/items`);
    const stockBeforeInvalidReceipt = (await pool.query('SELECT id,qty_besar,qty_tengah,qty_kecil FROM ws_dist.products WHERE id=ANY($1::uuid[]) ORDER BY id', [[product.id, snapshotProduct.id]])).rows;
    await request('POST', `/api/purchases/${multiOrder.id}/receipts`, { items: [
      { purchaseItemId: multiItems[0].id, quantity: 1 }, { purchaseItemId: multiItems[1].id, quantity: 2 }
    ] }, 409);
    assert.deepEqual((await pool.query('SELECT id,qty_besar,qty_tengah,qty_kecil FROM ws_dist.products WHERE id=ANY($1::uuid[]) ORDER BY id', [[product.id, snapshotProduct.id]])).rows, stockBeforeInvalidReceipt);
    assert.ok((await request('GET', `/api/purchases/${multiOrder.id}/items`)).every((item) => item.received_quantity === 0));

    const activeDriver = await request('POST', '/api/drivers', editedDriverData, 201);
    const deliverySales = Array.from({ length: 4 }, () => crypto.randomUUID());
    for (const [index, id] of deliverySales.entries()) {
      await pool.query('INSERT INTO ws_dist.sales (id,dist_id,invoice_number,customer_id,total) VALUES ($1,$2,$3,$4,10)',
        [id, distId, `DELIVERY-TEST-${index}`, customer.id]);
      await pool.query(`INSERT INTO ws_dist.sale_items (id,dist_id,sale_id,product_id,product_name,quantity,unit_price,subtotal)
        VALUES ($1,$2,$3,$4,'Delivery product',1,10,10)`, [crypto.randomUUID(), distId, id, product.id]);
    }
    await pool.query('INSERT INTO ws_dist.sales_returns (id,dist_id,sale_id,reason,total) VALUES ($1,$2,$3,$4,0)',
      [crypto.randomUUID(), distId, deliverySales[3], 'Returned']);
    let available = await request('GET', '/api/deliveries/available-sales');
    assert.ok(deliverySales.slice(0, 3).every((id) => available.some((sale) => sale.id === id)));
    assert.ok(!available.some((sale) => sale.id === deliverySales[3]));
    await request('POST', '/api/deliveries', { driverId: driver.id, saleIds: [deliverySales[0]] }, 400);
    await request('POST', '/api/deliveries', { driverId: activeDriver.id, saleIds: [] }, 400);
    await request('POST', '/api/deliveries', { driverId: activeDriver.id, saleIds: [deliverySales[0], deliverySales[0]] }, 400);
    await request('POST', '/api/deliveries', { driverId: activeDriver.id, saleIds: [deliverySales[3]] }, 409);
    const delivery = await request('POST', '/api/deliveries', { driverId: activeDriver.id, saleIds: deliverySales.slice(0, 2) }, 201);
    assert.match(delivery.reference, /^KRM-[0-9A-F]{12}$/);
    const deliveryList = await request('GET', '/api/deliveries');
    const listedDelivery = deliveryList.find((item) => item.id === delivery.id);
    assert.equal(listedDelivery.status, 'prepared');
    assert.equal(listedDelivery.driver_code, activeDriver.code);
    assert.equal(listedDelivery.sales.length, 2);
    assert.equal(listedDelivery.sales[0].items[0].name, 'Delivery product');
    assert.ok(!(await request('GET', '/api/deliveries/available-sales')).some((sale) => sale.id === deliverySales[0]));
    await request('POST', '/api/deliveries', { driverId: activeDriver.id, saleIds: [deliverySales[0]] }, 409);
    await request('PATCH', `/api/deliveries/${delivery.id}/status`, { status: 'completed' }, 409);
    cookie = otherCookie;
    assert.deepEqual(await request('GET', '/api/deliveries'), []);
    await request('POST', '/api/deliveries', { driverId: activeDriver.id, saleIds: [deliverySales[2]] }, 400);
    const otherDriver = await request('POST', '/api/drivers', { ...editedDriverData, phone: '0800000001' }, 201);
    await request('POST', '/api/deliveries', { driverId: otherDriver.id, saleIds: [deliverySales[2]] }, 400);
    await request('PATCH', `/api/deliveries/${delivery.id}/status`, { status: 'cancelled' }, 404);
    cookie = firstCookie;
    await request('PATCH', `/api/deliveries/${delivery.id}/status`, { status: 'cancelled' });
    available = await request('GET', '/api/deliveries/available-sales');
    assert.ok(deliverySales.slice(0, 2).every((id) => available.some((sale) => sale.id === id)));
    assert.equal((await request('GET', '/api/deliveries')).find((item) => item.id === delivery.id).sales.length, 2);
    const concurrentDeliveries = await Promise.all([1, 2].map(() => fetch(`${base}/api/deliveries`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: firstCookie },
      body: JSON.stringify({ driverId: activeDriver.id, saleIds: [deliverySales[0]] })
    })));
    assert.deepEqual(concurrentDeliveries.map((response) => response.status).sort(), [201, 409]);
    const winningDelivery = await concurrentDeliveries.find((response) => response.status === 201).json();
    await request('PATCH', `/api/deliveries/${winningDelivery.id}/status`, { status: 'shipped' });
    await request('PATCH', `/api/deliveries/${winningDelivery.id}/status`, { status: 'completed' });
    await request('PATCH', `/api/deliveries/${winningDelivery.id}/status`, { status: 'cancelled' }, 409);
    const returnDelivery = await request('POST', '/api/deliveries', { driverId: activeDriver.id, saleIds: [deliverySales[1], deliverySales[2]] }, 201);
    await pool.query('INSERT INTO ws_dist.sales_returns (id,dist_id,sale_id,reason,total) VALUES ($1,$2,$3,$4,0)',
      [crypto.randomUUID(), distId, deliverySales[1], 'Returned after assignment']);
    assert.equal((await request('GET', '/api/deliveries')).find((item) => item.id === returnDelivery.id).sales.find((s) => s.id === deliverySales[1]).has_return, true);
    await request('PATCH', `/api/deliveries/${returnDelivery.id}/status`, { status: 'shipped' }, 409);
    await request('PATCH', `/api/deliveries/${returnDelivery.id}/status`, { status: 'cancelled' });
    available = await request('GET', '/api/deliveries/available-sales');
    assert.ok(!available.some((sale) => sale.id === deliverySales[1]));
    assert.ok(available.some((sale) => sale.id === deliverySales[2]));
    const assignedToOtherDriver = await request('POST', '/api/drivers', { ...editedDriverData, phone: '0800000002' }, 201);
    const otherDriverSale = crypto.randomUUID();
    await pool.query('INSERT INTO ws_dist.sales (id,dist_id,invoice_number,total) VALUES ($1,$2,$3,10)',
      [otherDriverSale, distId, 'DELIVERY-OTHER-DRIVER']);
    const otherDriverDelivery = await request('POST', '/api/deliveries', {
      driverId: assignedToOtherDriver.id, saleIds: [otherDriverSale]
    }, 201);
    const driverDelivery = await request('POST', '/api/deliveries', {
      driverId: activeDriver.id, saleIds: [deliverySales[2]]
    }, 201);
    await request('POST', '/api/driver/login', { phone: driverData.phone, password: 'wrong-password' }, 401);
    await request('POST', '/api/driver/login', { phone: driverData.phone, password: driverData.password }, 200);
    const activeDriverCookie = cookie;
    await request('GET', '/api/driver/deliveries', undefined, 403);
    await request('POST', '/api/driver/attendance/check-in', {}, 201);
    const assignedDeliveries = await request('GET', '/api/driver/deliveries');
    assert.ok(assignedDeliveries.some((item) => item.id === driverDelivery.id));
    assert.ok(!assignedDeliveries.some((item) => item.id === otherDriverDelivery.id));
    const assignedDelivery = assignedDeliveries.find((item) => item.id === driverDelivery.id);
    assert.equal(assignedDelivery.driver_name, editedDriverData.name);
    assert.equal(assignedDelivery.sales[0].invoice_number, 'DELIVERY-TEST-2');
    assert.equal(assignedDelivery.sales[0].customer_name, 'Test customer');
    assert.deepEqual([assignedDelivery.sales[0].latitude, assignedDelivery.sales[0].longitude], [-6.2, 106.8]);
    await request('GET', '/api/deliveries', undefined, 401);
    cookie = activeDriverCookie;
    await request('PATCH', `/api/driver/deliveries/${otherDriverDelivery.id}/status`, { status: 'shipped' }, 404);
    await request('PATCH', `/api/driver/deliveries/${driverDelivery.id}/status`, { status: 'completed' }, 409);
    await request('PATCH', `/api/driver/deliveries/${driverDelivery.id}/status`, { status: 'cancelled' }, 400);
    await request('POST', `/api/driver/deliveries/${driverDelivery.id}/status`, { status: 'shipped' });
    await request('PATCH', `/api/driver/deliveries/${driverDelivery.id}/status`, { status: 'shipped' }, 409);
    await request('PATCH', `/api/driver/deliveries/${driverDelivery.id}/status`, { status: 'completed' });
    await request('POST', '/api/driver/attendance/check-out', {});
    assert.equal((await request('GET', '/api/driver/attendance')).onDuty, false);
    await request('GET', '/api/driver/deliveries', undefined, 403);
    await request('POST', '/api/driver/attendance/check-in', {}, 409);
    await request('POST', '/api/driver/attendance/check-out', {}, 409);
    await pool.query(`UPDATE ws_dist.driver_attendance SET work_date=(NOW() AT TIME ZONE 'Asia/Jakarta')::date - 1,
      check_in_at=NOW() - INTERVAL '1 day', check_out_at=NULL WHERE driver_id=$1`, [activeDriver.id]);
    assert.equal((await request('GET', '/api/driver/attendance')).onDuty, true);
    await request('POST', '/api/driver/attendance/check-out', {});
    assert.equal((await request('GET', '/api/driver/attendance')).canCheckIn, true);
    await request('POST', '/api/driver/attendance/check-in', {}, 201);
    cookie = firstCookie;
    await request('DELETE', `/api/drivers/${activeDriver.id}`, undefined, 204);
    cookie = activeDriverCookie;
    await request('GET', '/api/driver/deliveries', undefined, 401);
    cookie = firstCookie;

    const opnameCreated = await request('POST', '/api/stock-opnames', undefined, 201);
    assert.match(opnameCreated.reference, /^SO-[0-9A-F]{12}$/);
    let opname = await request('GET', `/api/stock-opnames/${opnameCreated.id}`);
    const activeProducts = await request('GET', '/api/products');
    assert.equal(opname.items.length, activeProducts.length);
    assert.ok(opname.items.every((item) => item.counted_besar === item.system_besar && item.counted_tengah === item.system_tengah && item.counted_kecil === item.system_kecil));
    const baselineStock = Object.fromEntries(activeProducts.map((item) => [item.id, Number(item.stock_small)]));
    cookie = otherCookie;
    assert.deepEqual(await request('GET', '/api/stock-opnames'), []);
    await request('GET', `/api/stock-opnames/${opnameCreated.id}`, undefined, 404);
    await request('PUT', `/api/stock-opnames/${opnameCreated.id}`, { revision: 0, note: '', items: [] }, 404);
    await request('POST', `/api/stock-opnames/${opnameCreated.id}/confirm`, { revision: 0 }, 404);
    cookie = firstCookie;
    const unsavedOpname = await request('POST', `/api/stock-opnames/${opnameCreated.id}/confirm`, { revision: 0 }, 400);
    assert.match(unsavedOpname.error, /simpan draft/);
    let opnameItems = opname.items.map((item) => ({ productId: item.product_id, besar: null, tengah: null, kecil: null }));
    await request('PUT', `/api/stock-opnames/${opnameCreated.id}`, { revision: 0, note: '', items: opnameItems.slice(1) }, 400);
    await request('PUT', `/api/stock-opnames/${opnameCreated.id}`, { revision: 0, note: '', items: [...opnameItems, opnameItems[0]] }, 400);
    await request('PUT', `/api/stock-opnames/${opnameCreated.id}`, { revision: 0, note: '', items: opnameItems.map((item, index) => index ? item : { ...item, kecil: -1 }) }, 400);
    await request('PUT', `/api/stock-opnames/${opnameCreated.id}`, { revision: 0, note: '', items: opnameItems.map((item) => ({
      ...item, besar: item.productId === product.id ? 2147483647 : 0, tengah: 0, kecil: 0
    })) }, 400);
    await request('PUT', `/api/stock-opnames/${opnameCreated.id}`, { revision: 0, note: 'Sebagian', items: opnameItems });
    await request('POST', `/api/stock-opnames/${opnameCreated.id}/confirm`, { revision: 1 }, 400);
    await request('PUT', `/api/stock-opnames/${opnameCreated.id}`, { revision: 0, note: '', items: opnameItems }, 409);
    assert.deepEqual(Object.fromEntries((await request('GET', '/api/products')).map((item) => [item.id, Number(item.stock_small)])), baselineStock);
    opname = await request('GET', `/api/stock-opnames/${opnameCreated.id}`);
    opnameItems = opname.items.map((item) => ({ productId: item.product_id, besar: item.system_besar, tengah: item.system_tengah, kecil: item.system_kecil + (item.product_id === product.id ? 1 : 0) }));
    await request('PUT', `/api/stock-opnames/${opnameCreated.id}`, { revision: 1, note: 'Hasil hitung', items: opnameItems });
    await pool.query('UPDATE ws_dist.product_satuan SET konv2=konv2+1 WHERE dist_id=$1 AND kode_product=$2', [distId, 'SNAPSHOT']);
    await request('POST', `/api/stock-opnames/${opnameCreated.id}/confirm`, { revision: 2 }, 409);
    await pool.query('UPDATE ws_dist.product_satuan SET konv2=konv2-1 WHERE dist_id=$1 AND kode_product=$2', [distId, 'SNAPSHOT']);
    await pool.query('UPDATE ws_dist.products SET qty_kecil=qty_kecil+1 WHERE id=$1', [product.id]);
    await request('POST', `/api/stock-opnames/${opnameCreated.id}/confirm`, { revision: 2 }, 409);
    assert.equal(Number((await request('GET', '/api/products')).find((item) => item.id === snapshotProduct.id).stock_small), baselineStock[snapshotProduct.id]);
    await pool.query('UPDATE ws_dist.products SET qty_kecil=qty_kecil-1 WHERE id=$1', [product.id]);
    await request('POST', `/api/stock-opnames/${opnameCreated.id}/confirm`, { revision: 2 });
    assert.equal(Number((await request('GET', '/api/products')).find((item) => item.id === product.id).stock_small), baselineStock[product.id] + 1);
    opname = await request('GET', `/api/stock-opnames/${opnameCreated.id}`);
    assert.equal(opname.status, 'confirmed');
    assert.equal(opname.note, 'Hasil hitung');
    assert.equal(opname.items.find((item) => item.product_id === product.id).system_small, baselineStock[product.id]);
    await request('PUT', `/api/stock-opnames/${opnameCreated.id}`, { revision: opname.revision, note: '', items: opnameItems }, 409);
    await request('POST', `/api/stock-opnames/${opnameCreated.id}/confirm`, { revision: opname.revision }, 409);
    const secondOpname = await request('POST', '/api/stock-opnames', undefined, 201);
    const secondDetails = await request('GET', `/api/stock-opnames/${secondOpname.id}`);
    const secondCounts = secondDetails.items.map((item) => ({ productId: item.product_id, besar: item.system_besar, tengah: item.system_tengah, kecil: item.system_kecil }));
    await request('PUT', `/api/stock-opnames/${secondOpname.id}`, { revision: 0, note: '', items: secondCounts });
    const confirms = await Promise.all([1, 2].map(() => fetch(`${base}/api/stock-opnames/${secondOpname.id}/confirm`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: firstCookie }, body: JSON.stringify({ revision: 1 })
    })));
    assert.deepEqual(confirms.map((response) => response.status).sort(), [200, 409]);

    const before = (await pool.query('SELECT kode_dist, nama_dist FROM ws_dist.distributor ORDER BY kode_dist')).rows;
    await pool.query('ALTER TABLE ws_dist.distributor RENAME COLUMN kode_dist TO dist_id');
    delete require.cache[require.resolve(appFile)];
    await require(appFile).ensureSchema();
    assert.deepEqual((await pool.query('SELECT kode_dist, nama_dist FROM ws_dist.distributor ORDER BY kode_dist')).rows, before);
    const links = await pool.query(`
      SELECT c.relname AS table_name
      FROM pg_constraint fk
      JOIN pg_class c ON c.oid=fk.conrelid
      JOIN pg_attribute src ON src.attrelid=fk.conrelid AND src.attnum=fk.conkey[1]
      JOIN pg_attribute dst ON dst.attrelid=fk.confrelid AND dst.attnum=fk.confkey[1]
      WHERE fk.contype='f' AND fk.confrelid='ws_dist.distributor'::regclass
        AND src.attname='dist_id' AND dst.attname='kode_dist'
    `);
    for (const table of ['users', 'products', 'product_satuan', 'suppliers', 'customers', 'purchases', 'purchase_items', 'purchase_receipts', 'purchase_receipt_items', 'sales', 'sale_items', 'payments', 'sales_returns', 'return_items']) {
      assert.ok(links.rows.some((link) => link.table_name === table), `${table} must reference distributor.kode_dist`);
    }
    await request('POST', '/api/login', { email: 'test@example.test', password: 'testing-password' });
    assert.equal((await request('GET', '/api/profile')).distributorName, 'Test');
    assert.ok((await request('GET', '/api/products')).some((item) => item.id === product.id));
    console.log('Isolated migration, tenant constraints, purchase, sale, conversion, return and restart checks passed.');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
}

async function main() {
  if (process.argv[2] === 'worker') return worker();
  if (!process.env.WS_DIST_TEST_DATABASE_URL) throw new Error('WS_DIST_TEST_DATABASE_URL harus menunjuk ke server PostgreSQL untuk pengujian.');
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
