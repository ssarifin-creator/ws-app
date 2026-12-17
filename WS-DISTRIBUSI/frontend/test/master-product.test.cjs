const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const frontend = path.resolve(__dirname, '..');
const productScript = fs.readFileSync(path.join(frontend, 'master', 'product', 'master-product.js'), 'utf8');
const appScript = fs.readFileSync(path.join(frontend, 'public', 'app.js'), 'utf8').replace(/\binitialize\(\);\s*$/, '');

function setup({ failUom = false, units = [{ uom: 'DUS', keterangan: 'Kotak & besar' }, { uom: 'PCS', keterangan: 'Satuan' }] } = {}) {
  const events = {};
  const requests = [];
  const createGroup = () => ({
    classList: {
      open: false,
      toggle(name, value) { this.open = value; },
      contains() { return this.open; }
    },
    parent: { setAttribute(name, value) { this[name] = value; } },
    querySelector() { return this.parent; }
  });
  const toolsGroup = createGroup();
  const nodes = {
    'page-content': { innerHTML: '' },
    'page-title': { textContent: '' },
    'nav-tools': toolsGroup,
    'nav-transaksi': createGroup(),
    'modal-title': { textContent: '' },
    'modal-content': { innerHTML: '', querySelector() { return { focus() {} }; } },
    'modal-backdrop': { hidden: true, classList: { toggle() {} }, addEventListener() {} },
    'product-name': { setCustomValidity(message) { this.error = message; } },
    'public-product-error': { hidden: true, textContent: '' },
    notice: { hidden: true, textContent: '', classList: { toggle() {} } }
  };
  const context = {
    window: {}, Intl,
    document: {
      addEventListener(type, fn) { (events[type] ||= []).push(fn); },
      getElementById(id) { return nodes[id]; },
      querySelectorAll() { return []; }
    },
    fetch: async (url) => {
      requests.push(url);
      if (url.endsWith('/api/uom') && failUom) {
        return { status: 500, ok: false, text: async () => JSON.stringify({ error: 'UOM gagal dimuat' }) };
      }
      const payload = url.endsWith('/api/products/new-sku') ? { sku: 'DS-123456789ABC' }
        : url.endsWith('/api/uom') ? units
          : url.endsWith('/api/receivables') || url.endsWith('/api/deliveries') || url.endsWith('/api/stock-opnames') ? []
          : [{ id: 's1', name: 'Supplier & Co' }];
      return { status: 200, ok: true, text: async () => JSON.stringify(payload) };
    }
  };
  vm.createContext(context);
  vm.runInContext(productScript, context);
  vm.runInContext(appScript, context);
  return { context, events, nodes, requests };
}

async function click(events, dataset) {
  const button = { dataset };
  const target = { closest(selector) { return selector === '[data-action]' ? button : null; } };
  for (const listener of events.click) await listener({ target });
}

test('Tools menu loads Stock Opname', async () => {
  const html = fs.readFileSync(path.join(frontend, 'public', 'index.html'), 'utf8');
  assert.match(html, /id="nav-tools"[^]*data-group="nav-tools"[^]*data-page="stock-opname"/);
  const { events, nodes, requests } = setup();
  await click(events, { action: 'toggle-group', group: 'nav-tools' });
  assert.equal(nodes['nav-tools'].classList.open, true);
  assert.equal(nodes['nav-tools'].parent['aria-expanded'], 'true');
  const button = { dataset: { page: 'stock-opname' } };
  for (const listener of events.click) {
    await listener({ target: { closest(selector) { return selector === '[data-page]' ? button : null; } } });
  }
  assert.equal(nodes['page-title'].textContent, 'Stock Opname');
  assert.match(nodes['page-content'].innerHTML, /Belum ada stock opname/);
  assert.ok(requests.some((url) => url.endsWith('/api/stock-opnames')));
});

test('Transaksi menu loads Pengiriman', async () => {
  const html = fs.readFileSync(path.join(frontend, 'public', 'index.html'), 'utf8');
  assert.match(html, /id="nav-transaksi"[^]*data-page="sales"[^]*data-page="deliveries"[^]*data-page="receivables"/);
  const { events, nodes, requests } = setup();
  const button = { dataset: { page: 'deliveries' } };
  for (const listener of events.click) {
    await listener({ target: { closest(selector) { return selector === '[data-page]' ? button : null; } } });
  }
  assert.equal(nodes['page-title'].textContent, 'Pengiriman');
  assert.equal(nodes['nav-transaksi'].classList.open, true);
  assert.equal(nodes['nav-transaksi'].parent['aria-expanded'], 'true');
  assert.match(nodes['page-content'].innerHTML, /Belum ada pengiriman/);
  assert.ok(requests.some((url) => url.endsWith('/api/deliveries')));
});

test('Invoice menu opens unpaid receivables', async () => {
  const html = fs.readFileSync(path.join(frontend, 'public', 'index.html'), 'utf8');
  assert.match(html, /data-page="receivables"><span>[^<]+<\/span>Invoice<\/button>/);
  const { events, nodes, requests } = setup();
  const button = { dataset: { page: 'receivables' } };
  for (const listener of events.click) {
    await listener({ target: { closest(selector) { return selector === '[data-page]' ? button : null; } } });
  }
  assert.equal(nodes['page-title'].textContent, 'Invoice');
  assert.match(nodes['page-content'].innerHTML, /Daftar invoice yang masih memiliki saldo belum dibayar/);
  assert.ok(requests.some((url) => url.endsWith('/api/receivables')));
});

test('master product loads separately before app and renders the product list', () => {
  const html = fs.readFileSync(path.join(frontend, 'public', 'index.html'), 'utf8');
  assert.ok(html.indexOf('/product/master-product.js') >= 0);
  assert.ok(html.indexOf('/product/master-product.js') < html.indexOf('/app.js'));
  const { context, nodes } = setup();
  vm.runInContext("state.products = [{id:'p1',sku:'A',name:'Teh',qty_besar:0,qty_tengah:0,qty_kecil:0,satuan_besar:'dus',satuan_tengah:'pak',satuan_kecil:'pcs',cost:2,price:3,stock_small:0,reorder_level:5}]; renderProducts()", context);
  assert.match(nodes['page-content'].innerHTML, /Teh/);
  assert.match(nodes['page-content'].innerHTML, /data-action="archive-product"/);
});

test('product list displays current stock by unit and retains total stock', () => {
  const { context, nodes } = setup();
  vm.runInContext("state.products = [{id:'p1',sku:'A',name:'Teh',qty_besar:2,qty_tengah:3,qty_kecil:4,satuan_besar:'DUS',satuan_tengah:'PAK',satuan_kecil:'PCS',cost:2,price:3,stock_small:274,reorder_level:5}]; renderProducts()", context);
  const html = nodes['page-content'].innerHTML;
  assert.match(html, /<th>Stock Current<\/th>/);
  assert.match(html, /<td>2 DUS · 3 PAK · 4 PCS<\/td>/);
  assert.match(html, /<span class="badge ">274 PCS<\/span>/);
});

test('selecting a filtered public product opens the add form with photo and suppliers', async () => {
  const { context, events, nodes, requests } = setup();
  vm.runInContext("state.publicProducts = [{sku:'A',name:'Lain'}, {sku:'B',name:'Teh & Susu',image_url:'https://example.test/a.png'}]", context);
  assert.match(vm.runInContext("renderPublicProductRows('teh')", context), /data-index="1"/);
  await click(events, { action: 'pick-public-product', index: '1' });
  assert.equal(nodes['modal-title'].textContent, 'Tambah produk');
  assert.match(nodes['modal-content'].innerHTML, /name="sku"[^>]*value="B" readonly/);
  assert.match(nodes['modal-content'].innerHTML, /value="TEH &amp; SUSU"/);
  assert.match(nodes['modal-content'].innerHTML, /value="https:\/\/example.test\/a.png"/);
  assert.match(nodes['modal-content'].innerHTML, /Supplier &amp; Co/);
  assert.match(nodes['modal-content'].innerHTML, /Besar: <b>0<\/b>[^]*Tengah: <b>0<\/b>[^]*Kecil: <b>0<\/b>/);
  assert.ok(requests.some((url) => url.endsWith('/api/uom')));
  assert.match(nodes['modal-content'].innerHTML, /<option value="DUS" label="Kotak &amp; besar">/);
});

test('adding a local product displays its generated read-only SKU', async () => {
  const { events, nodes, requests } = setup();
  await click(events, { action: 'add', resource: 'products' });
  assert.equal(nodes['modal-title'].textContent, 'Tambah produk');
  assert.match(nodes['modal-content'].innerHTML, /name="sku"[^>]*value="DS-123456789ABC" readonly/);
  assert.match(nodes['modal-content'].innerHTML, /Besar: <b>0<\/b>[^]*Tengah: <b>0<\/b>[^]*Kecil: <b>0<\/b>/);
  assert.match(nodes['modal-content'].innerHTML, /Stok awal nol dan dicatat melalui pembelian/);
  for (const field of ['satuanBesar', 'satuanTengah', 'satuanKecil']) {
    assert.match(nodes['modal-content'].innerHTML, new RegExp(`name="${field}" list="product-uom-options"`));
  }
  assert.match(nodes['modal-content'].innerHTML, /<option value="PCS" label="Satuan">/);
  assert.ok(requests.some((url) => url.endsWith('/api/uom')));
});

test('product unit fields precede their corresponding conversion fields', async () => {
  const { events, nodes } = setup();
  await click(events, { action: 'add', resource: 'products' });
  const html = nodes['modal-content'].innerHTML;
  assert.match(html, /class="field product-unit-medium"[^]*id="product-unit-medium"[^]*id="product-conversion-1"[^]*id="product-unit-small"[^]*id="product-conversion-2"/);
});

test('new product names uppercase input without disturbing selection or composition', () => {
  const { events } = setup();
  const input = {
    id: 'product-name', value: 'aßc', maxLength: 200,
    selectionStart: 2, selectionEnd: 3, selectionDirection: 'backward', form: { dataset: { id: '' } },
    setCustomValidity(message) { this.error = message; },
    setSelectionRange(start, end, direction) { this.selection = [start, end, direction]; }
  };
  for (const listener of events.input) listener({ target: input, isComposing: false });
  assert.equal(input.value, 'ASSC');
  assert.deepEqual(input.selection, [3, 4, 'backward']);
  input.value = 'teh';
  for (const listener of events.input) listener({ target: input, isComposing: true });
  assert.equal(input.value, 'teh');
  for (const listener of events.compositionend) listener({ target: input });
  assert.equal(input.value, 'TEH');
  input.value = 'ß'.repeat(101);
  for (const listener of events.input) listener({ target: input, isComposing: false });
  assert.equal(input.error, 'Nama produk maksimal 200 karakter.');
  input.value = 'teh';
  for (const listener of events.input) listener({ target: input, isComposing: false });
  assert.equal(input.error, '');
  input.value = 'Teh lama';
  input.form.dataset.id = 'p1';
  for (const listener of events.input) listener({ target: input, isComposing: false });
  assert.equal(input.value, 'Teh lama');
});

test('expanded public product name exceeding the limit is rejected in the form', async () => {
  const { context, events, nodes } = setup();
  vm.runInContext("state.publicProducts = [{sku:'A', name:'ß'.repeat(101)}]", context);
  await click(events, { action: 'pick-public-product', index: '0' });
  assert.equal(nodes['product-name'].error, 'Nama produk maksimal 200 karakter.');
});

test('editing a product and opening a customer form remain separate', async () => {
  const { context, events, nodes } = setup();
  vm.runInContext("state.products = [{id:'p1',sku:'A',name:'Teh',category:'Minuman',supplier_id:'s1',satuan_besar:'dus lama',satuan_tengah:'pak',satuan_kecil:'pcs',qty_besar:2,qty_tengah:3,qty_kecil:4}]", context);
  await click(events, { action: 'edit', resource: 'products', id: 'p1' });
  assert.equal(nodes['modal-title'].textContent, 'Edit produk');
  assert.match(nodes['modal-content'].innerHTML, /name="name"[^>]*value="Teh"/);
  assert.match(nodes['modal-content'].innerHTML, /name="sku"[^>]*value="A" readonly/);
  assert.match(nodes['modal-content'].innerHTML, /value="Minuman"/);
  assert.match(nodes['modal-content'].innerHTML, /value="s1" selected/);
  assert.match(nodes['modal-content'].innerHTML, /name="satuanBesar"[^>]*value="dus lama"/);
  assert.match(nodes['modal-content'].innerHTML, /<option value="DUS"/);
  assert.match(nodes['modal-content'].innerHTML, /Besar: <b>2<\/b>[^]*Tengah: <b>3<\/b>[^]*Kecil: <b>4<\/b>/);
  assert.doesNotMatch(nodes['modal-content'].innerHTML, /Stok awal nol/);
  vm.runInContext("openEntityForm('customers')", context);
  assert.equal(nodes['modal-title'].textContent, 'Tambah customer');
  assert.doesNotMatch(nodes['modal-content'].innerHTML, /product-form-grid/);
});

test('UOM loading errors are shown without opening a product form', async () => {
  const { context, events, nodes } = setup({ failUom: true });
  await click(events, { action: 'add', resource: 'products' });
  assert.equal(nodes.notice.textContent, 'UOM gagal dimuat');
  assert.equal(nodes['modal-title'].textContent, '');
  vm.runInContext("state.publicProducts = [{sku:'A',name:'Teh'}]", context);
  await click(events, { action: 'pick-public-product', index: '0' });
  assert.equal(nodes['public-product-error'].textContent, 'UOM gagal dimuat');
  assert.equal(nodes['public-product-error'].hidden, false);
  assert.equal(nodes['modal-title'].textContent, '');
});

test('product form reloads UOM suggestions and still supports manual input when empty', async () => {
  const units = [];
  const { events, nodes, requests } = setup({ units });
  await click(events, { action: 'add', resource: 'products' });
  assert.match(nodes['modal-content'].innerHTML, /<datalist id="product-uom-options"><\/datalist>/);
  assert.match(nodes['modal-content'].innerHTML, /<input id="product-unit-large"/);
  units.push({ uom: 'A"B', keterangan: '<uji>' });
  await click(events, { action: 'add', resource: 'products' });
  assert.equal(requests.filter((url) => url.endsWith('/api/uom')).length, 2);
  assert.match(nodes['modal-content'].innerHTML, /<option value="A&quot;B" label="&lt;uji&gt;">/);
});
