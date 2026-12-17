const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const frontend = path.resolve(__dirname, '..');
const appScript = fs.readFileSync(path.join(frontend, 'public', 'app.js'), 'utf8').replace(/\binitialize\(\);\s*$/, '');
const purchaseScript = fs.readFileSync(path.join(frontend, 'transaksi', 'pembelian', 'pembelian.js'), 'utf8');
const discountScript = fs.readFileSync(path.join(frontend, 'public', 'discount-calculation.js'), 'utf8');

function setup() {
  const events = {};
  const requests = [];
  const nodes = {
    'page-content': { innerHTML: '' },
    'modal-title': { textContent: '' },
    'modal-content': { innerHTML: '', querySelector() { return { focus() {} }; }, replaceChildren() {} },
    'modal-backdrop': { hidden: true, classList: { toggle() {} }, addEventListener() {} },
    'purchase-search': { value: '' },
    'purchase-categories': { innerHTML: '' },
    'purchase-catalog': { innerHTML: '' },
    'purchase-cart': { innerHTML: '' },
    'purchase-count': { textContent: '' },
    'purchase-total': { textContent: '' },
    'sale-search': { value: '' },
    'sale-categories': { innerHTML: '' },
    'sale-catalog': { innerHTML: '' },
    'sale-cart': { innerHTML: '' },
    'sale-count': { textContent: '' },
    'sale-total': { textContent: '' },
    'sale-order-discount': { textContent: '' }
  };
  class Form {
    constructor(values) {
      this.dataset = { form: 'purchase-receipt', id: 'order-1' };
      this.inputs = values.map(([id, value]) => ({ dataset: { itemId: id }, value }));
      this.notice = { hidden: true, textContent: '' };
      this.button = { disabled: false };
      this.secondButton = { disabled: false };
    }
    querySelector(selector) { return selector === '[data-receipt-error]' ? this.notice : this.button; }
    querySelectorAll() { return this.inputs; }
  }
  const response = {
    items: [
      { id: 'item-1', product_name: 'Teh & kopi', quantity: 5, received_quantity: 2, uom_label: 'DUS' },
      { id: 'item-2', product_name: 'Selesai', quantity: 1, received_quantity: 1, uom_label: 'PCS' }
    ],
    document: {
      invoice_number: 'PJ-1', created_at: '2025-01-02T03:04:00Z',
      distributor_name: 'Dist & Co', distributor_address: '<script>bad</script>', distributor_phone: '123',
      customer_name: 'Customer & Co', subtotal: '6.00', order_discount: '1.20',
      total: '4.80', paid_amount: '2.00', returned_total: '1.60', due: '1.20', refund_due: '0.00',
      items: [{ product_name: '<img src=x>', quantity: 3, returned_quantity: 1, unit: 'PCS', unit_price: '2.00', subtotal: '6.00' }]
    },
    failReceipt: false,
    failPurchase: false,
    failSale: false,
    failDocument: false
  };
  const purchaseNotice = { hidden: true, textContent: '' };
  const saleNotice = { hidden: true, textContent: '' };
  const notices = [];
  const context = {
    window: {}, Intl, HTMLFormElement: Form,
    document: {
      addEventListener(type, fn) { (events[type] ||= []).push(fn); },
      getElementById(id) { return nodes[id]; },
      querySelector(selector) {
        if (selector === '[data-purchase-error]') return purchaseNotice;
        if (selector === '[data-sale-error]') return saleNotice;
        if (selector === '[data-form="purchase"]') return {};
        return null;
      }
    },
    fetch: async (url, options = {}) => {
      requests.push({ url, options });
      if (options.method === 'POST' && response.failReceipt) {
        return { status: 409, ok: false, text: async () => JSON.stringify({ error: 'Jumlah melebihi sisa' }) };
      }
      if (options.method === 'POST' && response.failPurchase) {
        return { status: 400, ok: false, text: async () => JSON.stringify({ error: 'Pembelian gagal' }) };
      }
      if (options.method === 'POST' && response.failSale) {
        return { status: 409, ok: false, text: async () => JSON.stringify({ error: 'Stok tidak mencukupi' }) };
      }
      if (url.endsWith('/document') && response.failDocument) {
        return { status: 500, ok: false, text: async () => JSON.stringify({ error: 'Dokumen gagal dimuat' }) };
      }
      const payload = url.endsWith('/document') ? response.document
        : url.endsWith('/api/sales') && options.method === 'POST' ? { id: 'sale-1', invoiceNumber: 'PJ-1', total: '4.80' }
        : url.endsWith('/items') ? response.items
        : url.includes('/api/discount-tiers') ? []
        : url.endsWith('/api/customers') ? []
        : url.endsWith('/api/suppliers') ? [{ id: 's1', name: 'Supplier & Co' }]
          : url.endsWith('/api/products') ? [
            { id: 'p1', sku: 'A', name: 'Teh & kopi', category: 'Minuman', satuan_besar: 'DUS', satuan_tengah: 'PAK', satuan_kecil: 'PCS', qty_besar: 1, qty_tengah: 1, qty_kecil: 1, stock_small: '10', konv1: 2, konv2: 3, cost: 5, price: 0.335 },
            { id: 'p2', sku: 'B', name: 'Sabun', category: 'Bersih', satuan_besar: 'DUS', satuan_tengah: 'PAK', satuan_kecil: 'PCS', qty_besar: 0, qty_tengah: 0, qty_kecil: 0, stock_small: '0', konv1: 2, konv2: 3, cost: 4, price: 3 }
          ]
            : { id: 'order-1', reference: 'PB-1', total: '60.00' };
      return { status: 200, ok: true, text: async () => JSON.stringify(payload) };
    }
  };
  vm.createContext(context);
  vm.runInContext(purchaseScript, context);
  vm.runInContext(discountScript, context);
  vm.runInContext(appScript, context);
  context.isProductAction = () => false;
  context.testNotices = notices;
  vm.runInContext('showNotice = (message, error) => testNotices.push({ message, error }); loadPage = async () => {}', context);
  return { context, events, nodes, requests, response, Form, purchaseNotice, saleNotice, notices };
}

function clickPurchase(events, action, data = {}) {
  const button = { dataset: { action, ...data } };
  events.click[0]({ target: { closest() { return button; } } });
}

function purchaseForm(Form) {
  const form = new Form([]);
  form.dataset.form = 'purchase';
  form.elements = { supplierId: { value: 's1' }, note: { value: 'uji' } };
  form.querySelectorAll = () => [form.button, form.secondButton];
  return form;
}

function saleForm(Form) {
  const form = new Form([]);
  form.dataset.form = 'sale';
  form.elements = { customerId: { value: 'c1' }, paidAmount: { value: '0' } };
  form.querySelectorAll = () => [form.button, form.secondButton];
  return form;
}

async function clickSale(events, action, data = {}) {
  const button = { dataset: { action, ...data } };
  await events.click[1]({ target: { closest(selector) { return selector === '[data-action]' ? button : null; } } });
}

function purchaseInput(events, attribute, value, index = 0) {
  const input = {
    id: '', value, dataset: { index: String(index) },
    matches(selector) { return selector.includes(attribute); },
    hasAttribute(name) { return name === attribute; }
  };
  events[attribute === 'data-purchase-unit' ? 'change' : 'input'][0]({ target: input });
}

test('purchase and receipt pages show separate order statuses and history', () => {
  const html = fs.readFileSync(path.join(frontend, 'public', 'index.html'), 'utf8');
  assert.match(html, /data-page="purchases"[^]*data-page="purchase-receipts"/);
  assert.match(html, /data-page="purchases"><span>[^<]+<\/span>PO<\/button>/);
  assert.ok(html.indexOf('/transaksi/pembelian/pembelian.js') >= 0);
  assert.ok(html.indexOf('/transaksi/pembelian/pembelian.js') < html.indexOf('/app.js'));
  const { context, nodes } = setup();
  vm.runInContext(`renderPurchases([{reference:'PB1',supplier_name:'A',line_count:1,total:10,receipt_status:'pending',created_at:'2025-01-01'}])`, context);
  assert.match(nodes['page-content'].innerHTML, /Belum diterima/);
  assert.match(nodes['page-content'].innerHTML, /Stok diperbarui saat barang diterima/);
  vm.runInContext(`renderPurchaseReceipts([{id:'order-1',reference:'PB1',supplier_name:'A',receipt_status:'partial',created_at:'2025-01-01'}], [{id:'r1',reference:'PB1',supplier_name:'A',line_count:1,received_at:'2025-01-01'}])`, context);
  assert.match(nodes['page-content'].innerHTML, /Sebagian diterima/);
  assert.match(nodes['page-content'].innerHTML, /data-action="receive-purchase"/);
  assert.match(nodes['page-content'].innerHTML, /data-action="view-purchase-receipt"/);
});

test('separate purchase module opens and submits a purchase without receiving stock', async () => {
  const { context, nodes, events, requests, Form } = setup();
  await vm.runInContext('addPurchase()', context);
  assert.equal(nodes['modal-title'].textContent, 'Buat purchase order');
  assert.match(nodes['modal-content'].innerHTML, /Supplier &amp; Co/);
  assert.match(nodes['modal-content'].innerHTML, /class="purchase-catalog"[^]*id="purchase-supplier"[^]*id="purchase-note"[^]*<\/section>\s*<section class="purchase-checkout"/);
  assert.match(nodes['modal-content'].innerHTML, /Stok bertambah setelah barang diterima/);
  assert.match(nodes['purchase-catalog'].innerHTML, /Teh &amp; kopi/);
  clickPurchase(events, 'purchase-select', { id: 'p1' });
  clickPurchase(events, 'purchase-select', { id: 'p1' });
  purchaseInput(events, 'data-purchase-unit', 'besar');
  assert.match(nodes['purchase-cart'].innerHTML, /<table class="purchase-cart-table"/);
  assert.match(nodes['purchase-cart'].innerHTML, /<td class="purchase-cart-product"><strong>Teh &amp; kopi<\/strong>/);
  assert.match(nodes['purchase-cart'].innerHTML, /aria-label="Satuan Teh &amp; kopi"/);
  assert.match(nodes['purchase-cart'].innerHTML, /value="30.00"/);
  assert.equal(nodes['purchase-count'].textContent, '2 unit');
  assert.match(nodes['purchase-total'].textContent, /^Rp\s?60$/);
  const form = purchaseForm(Form);
  await events.submit[0]({ target: form, preventDefault() {} });
  const post = requests.find((request) => request.options.method === 'POST');
  assert.match(post.url, /\/api\/purchases$/);
  assert.deepEqual(JSON.parse(post.options.body), { supplierId: 's1', note: 'uji', items: [{ productId: 'p1', unitLevel: 'besar', quantity: 2, unitCost: 30 }] });
});

test('catalog filters by category and search, cart totals honor cents and removal', async () => {
  const { context, events, nodes } = setup();
  await vm.runInContext('addPurchase()', context);
  clickPurchase(events, 'purchase-category', { category: 'Minuman' });
  assert.match(nodes['purchase-catalog'].innerHTML, /Teh &amp; kopi/);
  assert.doesNotMatch(nodes['purchase-catalog'].innerHTML, /Sabun/);
  nodes['purchase-search'].value = 'sabun';
  events.input[0]({ target: { id: 'purchase-search' } });
  assert.match(nodes['purchase-catalog'].innerHTML, /Produk tidak ditemukan/);
  clickPurchase(events, 'purchase-category', { category: '' });
  assert.match(nodes['purchase-catalog'].innerHTML, /Sabun/);
  clickPurchase(events, 'purchase-select', { id: 'p1' });
  purchaseInput(events, 'data-purchase-cost', '12.34');
  purchaseInput(events, 'data-purchase-quantity', '3');
  assert.match(nodes['purchase-total'].textContent, /^Rp\s?37,02$/);
  purchaseInput(events, 'data-purchase-quantity', '');
  assert.match(nodes['purchase-total'].textContent, /Periksa/);
  clickPurchase(events, 'purchase-remove', { index: '0' });
  assert.match(nodes['purchase-cart'].innerHTML, /Pilih produk/);
  assert.match(nodes['purchase-total'].textContent, /^Rp\s?0$/);
});

test('printing uses the saved PO and escapes user data', async () => {
  const { context, events, requests, Form } = setup();
  await vm.runInContext('addPurchase()', context);
  clickPurchase(events, 'purchase-select', { id: 'p1' });
  const form = purchaseForm(Form);
  form.elements.note.value = '<script>alert(1)</script>';
  const printWindow = { document: { open() {}, write(html) { this.html = html; }, close() {} }, focus() {}, print() { this.printed = true; }, close() {} };
  context.window.open = () => printWindow;
  await events.submit[0]({ target: form, submitter: { dataset: { printPurchase: 'true' } }, preventDefault() {} });
  assert.equal(requests.filter((request) => request.options.method === 'POST').length, 1);
  assert.equal(printWindow.printed, true);
  assert.match(printWindow.document.html, /PB-1/);
  assert.match(printWindow.document.html, /Supplier &amp; Co/);
  assert.match(printWindow.document.html, /Teh &amp; kopi/);
  assert.match(printWindow.document.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(printWindow.document.html, /<script>/);
});

test('blocked popup or failed save does not lose the form or leave a blank window', async () => {
  const { context, events, requests, response, Form, purchaseNotice } = setup();
  await vm.runInContext('addPurchase()', context);
  clickPurchase(events, 'purchase-select', { id: 'p1' });
  const form = purchaseForm(Form);
  context.window.open = () => null;
  const event = { target: form, submitter: { dataset: { printPurchase: 'true' } }, preventDefault() {} };
  await events.submit[0](event);
  assert.match(purchaseNotice.textContent, /pop-up/);
  assert.equal(requests.filter((request) => request.options.method === 'POST').length, 0);
  assert.equal(form.secondButton.disabled, false);
  const printWindow = { close() { this.closed = true; } };
  context.window.open = () => printWindow;
  response.failPurchase = true;
  await events.submit[0](event);
  assert.equal(printWindow.closed, true);
  assert.match(purchaseNotice.textContent, /Pembelian gagal/);
  assert.equal(form.button.disabled, false);
});

test('print failure after save reports success and does not submit again', async () => {
  const { context, events, requests, Form, notices } = setup();
  await vm.runInContext('addPurchase()', context);
  clickPurchase(events, 'purchase-select', { id: 'p1' });
  const printWindow = { document: { open() {}, write() {}, close() {} }, focus() {}, print() { throw new Error('Printer error'); }, close() { this.closed = true; } };
  context.window.open = () => printWindow;
  await events.submit[0]({ target: purchaseForm(Form), submitter: { dataset: { printPurchase: 'true' } }, preventDefault() {} });
  assert.equal(requests.filter((request) => request.options.method === 'POST').length, 1);
  assert.equal(printWindow.closed, true);
  assert.match(notices.at(-1).message, /PB-1 tersimpan, tetapi gagal dicetak/);
});

test('purchase validation and double submission prevent invalid or repeated orders', async () => {
  const { context, events, requests, Form, purchaseNotice } = setup();
  await vm.runInContext('addPurchase()', context);
  const form = purchaseForm(Form);
  const event = { target: form, preventDefault() {} };
  await events.submit[0](event);
  assert.match(purchaseNotice.textContent, /minimal satu produk/);
  clickPurchase(events, 'purchase-select', { id: 'p1' });
  purchaseInput(events, 'data-purchase-quantity', '');
  await events.submit[0](event);
  assert.match(purchaseNotice.textContent, /Periksa jumlah/);
  assert.equal(requests.filter((request) => request.options.method === 'POST').length, 0);
  purchaseInput(events, 'data-purchase-quantity', '1');
  let resolveSave;
  const originalFetch = context.fetch;
  context.fetch = (url, options) => options.method === 'POST' ? new Promise((resolve) => { resolveSave = resolve; }) : originalFetch(url, options);
  const first = events.submit[0](event);
  assert.equal(form.button.disabled, true);
  assert.equal(form.secondButton.disabled, true);
  await events.submit[0](event);
  resolveSave({ status: 201, ok: true, text: async () => JSON.stringify({ id: 'order-1', reference: 'PB-1', total: '5.00' }) });
  await first;
  assert.equal(form.button.disabled, false);
  assert.equal(form.secondButton.disabled, false);
});

test('sales catalog filters and table shows converted master price and accurate total', async () => {
  const { context, events, nodes } = setup();
  await vm.runInContext('addPurchase()', context);
  vm.runInContext("state.customers = [{id:'c1', name:'Customer & Co'}]; openSaleForm()", context);
  assert.match(nodes['modal-content'].innerHTML, /Customer &amp; Co/);
  assert.match(nodes['modal-content'].innerHTML, /name="customerId" required><option value="">Pilih customer/);
  assert.match(nodes['modal-content'].innerHTML, /Pembayaran awal/);
  assert.match(nodes['sale-catalog'].innerHTML, /Stok saat dibuka: 1 DUS · 1 PAK · 1 PCS \(total 10 PCS\)/);
  assert.match(nodes['sale-catalog'].innerHTML, /Stok saat dibuka: 0 DUS · 0 PAK · 0 PCS \(total 0 PCS\)/);
  assert.match(nodes['sale-cart'].innerHTML, /<table class="purchase-cart-table sale-cart-table"/);
  vm.runInContext("state.products[0].price = 1.005; renderTransactionCatalog('sale', '', 'price')", context);
  assert.match(nodes['sale-catalog'].innerHTML, /Rp\s?1 \/ PCS/);
  vm.runInContext('state.products[0].price = 0.335', context);
  await clickSale(events, 'sale-category', { category: 'Minuman' });
  assert.match(nodes['sale-catalog'].innerHTML, /Teh &amp; kopi/);
  assert.doesNotMatch(nodes['sale-catalog'].innerHTML, /Sabun/);
  nodes['sale-search'].value = 'sabun';
  events.input[1]({ target: { id: 'sale-search' } });
  assert.match(nodes['sale-catalog'].innerHTML, /Produk tidak ditemukan/);
  nodes['sale-search'].value = '';
  await clickSale(events, 'sale-select', { id: 'p1' });
  assert.match(nodes['sale-cart'].innerHTML, /Stok saat dibuka: 1 DUS · 1 PAK · 1 PCS \(total 10 PCS\)/);
  await clickSale(events, 'sale-select', { id: 'p1' });
  events.input[1]({ target: { id: '', value: '2', dataset: { saleQuantity: '', index: '0', level: 'besar' } } });
  events.input[1]({ target: { id: '', value: '0', dataset: { saleQuantity: '', index: '0', level: 'kecil' } } });
  assert.equal(vm.runInContext("saleProductAmounts(saleItems[0]).prices.besar", context), 201);
  assert.doesNotMatch(nodes['sale-cart'].innerHTML, /data-sale-cost/);
  assert.equal(nodes['sale-count'].textContent, '2 unit');
  assert.match(nodes['sale-total'].textContent, /^Rp\s?4,02$/);
  events.input[1]({ target: { id: '', value: '3', dataset: { saleQuantity: '', index: '0', level: 'besar' } } });
  assert.equal(nodes['sale-count'].textContent, '3 unit');
  assert.match(nodes['sale-total'].textContent, /^Rp\s?6,03$/);
  await clickSale(events, 'sale-remove', { index: '0' });
  assert.match(nodes['sale-cart'].innerHTML, /Pilih produk/);
});

test('sales submits customer, payment and unit quantities without a client price', async () => {
  const { context, events, requests, Form, saleNotice } = setup();
  await vm.runInContext('addPurchase()', context);
  vm.runInContext('openSaleForm()', context);
  const form = saleForm(Form);
  const event = { target: form, preventDefault() {} };
  await events.submit[0](event);
  assert.match(saleNotice.textContent, /minimal satu produk/);
  await clickSale(events, 'sale-select', { id: 'p1' });
  events.input[1]({ target: { id: '', value: '', dataset: { saleQuantity: '', index: '0', level: 'kecil' } } });
  await events.submit[0](event);
  assert.match(saleNotice.textContent, /Periksa jumlah/);
  assert.equal(requests.filter((request) => request.options.method === 'POST').length, 0);
  events.input[1]({ target: { id: '', value: '2', dataset: { saleQuantity: '', index: '0', level: 'kecil' } } });
  events.input[1]({ target: { id: '', value: '1', dataset: { saleQuantity: '', index: '0', level: 'besar' } } });
  events.input[1]({ target: { id: '', value: '1', dataset: { saleQuantity: '', index: '0', level: 'tengah' } } });
  form.elements.customerId.value = '';
  await events.submit[0](event);
  assert.match(saleNotice.textContent, /Pilih customer/);
  assert.equal(requests.filter((request) => request.options.method === 'POST').length, 0);
  form.elements.customerId.value = 'c1';
  form.elements.paidAmount.value = '0.5';
  await events.submit[0](event);
  const post = requests.find((request) => request.options.method === 'POST');
  assert.match(post.url, /\/api\/sales$/);
  assert.deepEqual(JSON.parse(post.options.body), { customerId: 'c1', paidAmount: 0.5, items: [
    { productId: 'p1', unitLevel: 'besar', quantity: 1 },
    { productId: 'p1', unitLevel: 'tengah', quantity: 1 },
    { productId: 'p1', unitLevel: 'kecil', quantity: 2 }
  ] });
});

test('new sale products appear first and retain correct quantities when edited and removed', async () => {
  const { context, events, nodes } = setup();
  await vm.runInContext('addPurchase()', context);
  vm.runInContext('openSaleForm()', context);
  await clickSale(events, 'sale-select', { id: 'p1' });
  events.input[1]({ target: { id: '', value: '3', dataset: { saleQuantity: '', index: '0', level: 'kecil' } } });
  nodes['sale-cart'].scrollTop = 100;
  await clickSale(events, 'sale-select', { id: 'p2' });
  assert.ok(nodes['sale-cart'].innerHTML.indexOf('Sabun') < nodes['sale-cart'].innerHTML.indexOf('Teh &amp; kopi'));
  assert.equal(nodes['sale-cart'].scrollTop, 0);
  events.input[1]({ target: { id: '', value: '2', dataset: { saleQuantity: '', index: '0', level: 'kecil' } } });
  assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(saleItems.map(item => [item.productId, item.quantities.kecil]))', context)), [['p2', '2'], ['p1', '3']]);
  await clickSale(events, 'sale-remove', { index: '0' });
  assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(saleItems.map(item => [item.productId, item.quantities.kecil]))', context)), [['p1', '3']]);
});

test('sales list prints stored document including returns, payment, and safe text', async () => {
  const { context, events, nodes, requests } = setup();
  vm.runInContext(`state.sales = [{id:'sale-1', invoice_number:'PJ-1', customer_name:'Customer', total:4.8, returned_total:1.6, paid_amount:2, refund_due:0, due:1.2, created_at:'2025-01-02', status:'partial'}]; renderSales()`, context);
  assert.match(nodes['page-content'].innerHTML, /data-action="print-sale"/);
  const printWindow = { document: { open() {}, write(html) { this.html = html; }, close() {} }, focus() {}, print() { this.printed = true; }, close() {} };
  context.window.open = () => printWindow;
  await clickSale(events, 'print-sale', { id: 'sale-1' });
  assert.ok(requests.some((request) => request.url.endsWith('/api/sales/sale-1/document')));
  assert.equal(printWindow.printed, true);
  assert.match(printWindow.document.html, /PJ-1/);
  assert.match(printWindow.document.html, /Dist &amp; Co/);
  assert.match(printWindow.document.html, /&lt;img src=x&gt;/);
  assert.match(printWindow.document.html, /Alamat: &lt;script&gt;bad&lt;\/script&gt;/);
  assert.match(printWindow.document.html, /Telepon: 123/);
  assert.match(printWindow.document.html, /Diretur: 1/);
  assert.match(printWindow.document.html, /Diskon total belanja/);
  assert.match(printWindow.document.html, /Sisa piutang/);
  assert.doesNotMatch(printWindow.document.html, /<script>/);
});

test('invoice prints a collection document with the latest balance and reports print failures', async () => {
  const { context, events, nodes, requests, response, notices } = setup();
  vm.runInContext(`renderReceivables([{id:'sale-1', invoice_number:'PJ-1', customer_name:'Customer', total:4.8,
    paid_amount:0, due:3.2, created_at:'2025-01-02T00:00:00Z'}])`, context);
  assert.match(nodes['page-content'].innerHTML, /data-action="print-invoice" data-id="sale-1"/);
  assert.match(nodes['page-content'].innerHTML, /data-action="record-payment"/);
  const printWindow = { document: { open() {}, write(html) { this.html = html; }, close() {} }, focus() {}, print() { this.printed = true; }, close() { this.closed = true; } };
  context.window.open = () => printWindow;
  await clickSale(events, 'print-invoice', { id: 'sale-1' });
  assert.ok(requests.some((request) => request.url.endsWith('/api/sales/sale-1/document')));
  assert.equal(printWindow.printed, true);
  assert.match(printWindow.document.html, /<h1>Tagihan Invoice<\/h1>/);
  assert.match(printWindow.document.html, /Customer &amp; Co/);
  assert.match(printWindow.document.html, /Alamat: &lt;script&gt;bad&lt;\/script&gt;/);
  assert.match(printWindow.document.html, /Telepon: 123/);
  assert.match(printWindow.document.html, /Sisa tagihan<\/span><span>Rp\s?1,2(?:0)?<\/span>/);
  assert.match(printWindow.document.html, /Retur tercatat/);
  assert.match(printWindow.document.html, /Pembayaran tercatat/);
  response.failDocument = true;
  await clickSale(events, 'print-invoice', { id: 'sale-1' });
  assert.equal(printWindow.closed, true);
  assert.match(notices.at(-1).message, /Dokumen gagal dimuat/);
  context.window.open = () => null;
  await clickSale(events, 'print-invoice', { id: 'sale-1' });
  assert.match(notices.at(-1).message, /pop-up/);
});

test('stock opname saves counts, shows differences, confirms and prints signatures', async () => {
  const { context, events, nodes, requests, Form } = setup();
  const opname = { id: 'op1', reference: 'SO-1', status: 'draft', revision: 3, note: 'Uji & catatan',
    distributor_name: 'Distributor', created_by: 'admin@example.test', created_at: '2025-01-02T00:00:00Z',
    confirmed_by: null, confirmed_at: null, items: [
      { product_id: 'p1', sku: 'A', product_name: 'Teh & kopi', satuan_besar: 'DUS', satuan_tengah: 'PAK', satuan_kecil: 'PCS',
        konv1: 2, konv2: 3, system_besar: 1, system_tengah: 0, system_kecil: 2, system_small: 8,
        counted_besar: 1, counted_tengah: 0, counted_kecil: 1 }
    ] };
  const currentProducts = [{ id: 'p1', qty_besar: 1, qty_tengah: 0, qty_kecil: 2, stock_small: '8',
    satuan_besar: 'DUS', satuan_tengah: 'PAK', satuan_kecil: 'PCS', konv1: 2, konv2: 3 }];
  context.confirm = () => true;
  context.fetch = async (url, options = {}) => {
    requests.push({ url, options });
    const data = url.endsWith('/api/products') ? currentProducts : options.method === 'POST' && url.endsWith('/confirm') ? { status: 'confirmed' } : opname;
    return { status: 200, ok: true, text: async () => JSON.stringify(data) };
  };
  vm.runInContext(`renderStockOpnames([{id:'op1',reference:'SO-1',status:'draft',created_at:'2025-01-02T00:00:00Z',created_by:'admin',
    counted_count:1,product_count:1}])`, context);
  assert.match(nodes['page-content'].innerHTML, /data-action="edit-opname"/);
  assert.match(nodes['page-content'].innerHTML, /data-action="confirm-opname"/);
  assert.match(nodes['page-content'].innerHTML, /data-action="print-opname"/);
  await clickSale(events, 'edit-opname', { id: 'op1' });
  assert.match(nodes['modal-content'].innerHTML, /Teh &amp; kopi/);
  assert.match(nodes['modal-content'].innerHTML, /Stok saat dibuka/);
  assert.match(nodes['modal-content'].innerHTML, /Total 8 PCS/);
  assert.doesNotMatch(nodes['modal-content'].innerHTML, /Berubah sejak draft/);
  assert.match(nodes['modal-content'].innerHTML, /-1 PCS/);
  currentProducts[0].qty_kecil = 3;
  currentProducts[0].stock_small = '9';
  opname.items[0].counted_kecil = null;
  await clickSale(events, 'edit-opname', { id: 'op1' });
  assert.match(nodes['modal-content'].innerHTML, /Total 9 PCS/);
  assert.match(nodes['modal-content'].innerHTML, /Berubah sejak draft/);
  assert.match(nodes['modal-content'].innerHTML, /data-opname-count="kecil"[^>]*value=""/);
  currentProducts[0].stock_small = '8';
  currentProducts[0].konv2 = 4;
  await clickSale(events, 'edit-opname', { id: 'op1' });
  assert.match(nodes['modal-content'].innerHTML, /Berubah sejak draft/);
  currentProducts.length = 0;
  await clickSale(events, 'edit-opname', { id: 'op1' });
  assert.match(nodes['modal-content'].innerHTML, /Produk tidak aktif atau tidak tersedia/);
  assert.match(nodes['modal-content'].innerHTML, /Berubah sejak draft/);
  assert.match(nodes['modal-content'].innerHTML, /data-opname-count="kecil"[^>]*value=""/);
  opname.items[0].counted_kecil = 1;
  const inputs = { besar: { value: '1' }, tengah: { value: '0' }, kecil: { value: '1', nextElementSibling: { textContent: 'PCS' } } };
  const difference = { textContent: '' };
  const row = {
    dataset: { productId: 'p1', systemSmall: '8', konv1: '2', konv2: '3' },
    querySelector(selector) {
      if (selector === '[data-opname-difference]') return difference;
      return inputs[selector.match(/"(besar|tengah|kecil)"/)[1]];
    }
  };
  events.input[1]({ target: { id: '', dataset: { opnameCount: 'kecil' }, closest() { return row; } } });
  assert.equal(difference.textContent, '-1 PCS');
  inputs.kecil.value = '';
  events.input[1]({ target: { id: '', dataset: { opnameCount: 'kecil' }, closest() { return row; } } });
  assert.equal(difference.textContent, 'Belum lengkap');
  const form = new Form([]);
  form.dataset = { form: 'stock-opname', id: 'op1', revision: '3' };
  form.elements = { note: { value: 'Catatan' } };
  form.querySelectorAll = () => [row];
  form.querySelector = (selector) => selector === '[data-opname-error]' ? form.notice : form.button;
  await events.submit[0]({ target: form, preventDefault() {} });
  const save = requests.find((entry) => entry.options.method === 'PUT');
  assert.deepEqual(JSON.parse(save.options.body), { revision: 3, note: 'Catatan', items: [{ productId: 'p1', besar: 1, tengah: 0, kecil: null }] });
  await clickSale(events, 'confirm-opname', { id: 'op1' });
  const confirmRequest = requests.find((entry) => entry.url.endsWith('/confirm'));
  assert.deepEqual(JSON.parse(confirmRequest.options.body), { revision: 3 });
  const printWindow = { document: { open() {}, write(html) { this.html = html; }, close() {} }, focus() {}, print() { this.printed = true; }, close() {} };
  context.window.open = () => printWindow;
  await clickSale(events, 'print-opname', { id: 'op1' });
  assert.equal(printWindow.printed, true);
  assert.match(printWindow.document.html, /DRAFT — belum menyesuaikan stok/);
  assert.match(printWindow.document.html, /Teh &amp; kopi/);
  assert.match(printWindow.document.html, /-1 PCS/);
  for (const label of ['Dihitung oleh', 'Diperiksa oleh', 'Disetujui oleh']) assert.match(printWindow.document.html, new RegExp(label));
});

test('save and print uses the saved sale and reports printing failures without resubmitting', async () => {
  const { context, events, requests, response, Form, notices, saleNotice } = setup();
  await vm.runInContext('addPurchase()', context);
  vm.runInContext('openSaleForm()', context);
  await clickSale(events, 'sale-select', { id: 'p1' });
  const form = saleForm(Form);
  const event = { target: form, submitter: { dataset: { printSale: 'true' } }, preventDefault() {} };
  context.window.open = () => null;
  await events.submit[0](event);
  assert.match(saleNotice.textContent, /pop-up/);
  assert.equal(requests.filter((request) => request.options.method === 'POST').length, 0);
  const printWindow = { close() { this.closed = true; } };
  context.window.open = () => printWindow;
  response.failSale = true;
  await events.submit[0](event);
  assert.equal(printWindow.closed, true);
  assert.match(saleNotice.textContent, /Stok tidak mencukupi/);
  response.failSale = false;
  printWindow.closed = false;
  response.failDocument = true;
  await events.submit[0](event);
  assert.equal(printWindow.closed, true);
  assert.match(notices.at(-1).message, /PJ-1 tersimpan, tetapi gagal dicetak/);
  assert.equal(requests.filter((request) => request.options.method === 'POST').length, 2);
  response.failDocument = false;
  const successfulWindow = { document: { open() {}, write(html) { this.html = html; }, close() {} }, focus() {}, print() { this.printed = true; }, close() {} };
  context.window.open = () => successfulWindow;
  await events.submit[0](event);
  assert.equal(successfulWindow.printed, true);
  assert.match(successfulWindow.document.html, /Alamat: &lt;script&gt;bad&lt;\/script&gt;/);
  assert.match(successfulWindow.document.html, /Telepon: 123/);
  assert.ok(requests.some((request) => request.url.endsWith('/api/sales/sale-1/document')));
});

test('combined units apply the highest eligible discount and round each unit price', async () => {
  const { context, events, nodes } = setup();
  await vm.runInContext('addPurchase()', context);
  vm.runInContext(`state.discountTiers = [
    {product_id:'p1',unit_level:'besar',minimum_quantity:1,discount_percent:'12.50'},
    {product_id:'p1',unit_level:'tengah',minimum_quantity:3,discount_percent:'7.00'},
    {product_id:'p1',unit_level:'kecil',minimum_quantity:10,discount_percent:'15.00'}
  ]; openSaleForm()`, context);
  await clickSale(events, 'sale-select', { id: 'p1' });
  events.input[1]({ target: { id: '', value: '1', dataset: { saleQuantity: '', index: '0', level: 'besar' } } });
  events.input[1]({ target: { id: '', value: '1', dataset: { saleQuantity: '', index: '0', level: 'tengah' } } });
  assert.equal(vm.runInContext('saleProductAmounts(saleItems[0]).tier.discount_percent', context), '15.00');
  assert.match(nodes['sale-total'].textContent, /^Rp\s?2,86$/);
  events.input[1]({ target: { id: '', value: '0', dataset: { saleQuantity: '', index: '0', level: 'tengah' } } });
  assert.equal(vm.runInContext('saleProductAmounts(saleItems[0]).tier.discount_percent', context), '12.50');
  events.input[1]({ target: { id: '', value: '2147483647', dataset: { saleQuantity: '', index: '0', level: 'besar' } } });
  assert.match(nodes['sale-total'].textContent, /Periksa jumlah/);
});

test('sales preview combines product nominal and order percent discounts', async () => {
  const { context, events, nodes } = setup();
  await vm.runInContext('addPurchase()', context);
  vm.runInContext(`state.discountTiers = [
    {scope:'product', product_id:'p2', unit_level:'kecil', minimum_quantity:1, discount_percent:null, discount_amount:'1.00'},
    {scope:'total', minimum_amount:'9.00', discount_percent:'20.00', discount_amount:null}
  ]; openSaleForm()`, context);
  await clickSale(events, 'sale-select', { id: 'p2' });
  events.input[1]({ target: { id: '', value: '3', dataset: { saleQuantity: '', index: '0', level: 'kecil' } } });
  assert.match(nodes['sale-order-discount'].textContent, /^Rp\s?1,2$/);
  assert.match(nodes['sale-total'].textContent, /^Rp\s?4,8$/);
});

test('discount form switches required fields and value limits by scope and type', () => {
  const { context } = setup();
  const makeField = (attribute) => ({
    hidden: false, input: { required: false },
    hasAttribute(name) { return name === attribute; },
    querySelector() { return this.input; }
  });
  const product = makeField('data-discount-product-field');
  const total = makeField('data-discount-total-field');
  const form = {
    elements: { scope: { value: 'product' }, discountType: { value: 'percent' }, discountValue: {} },
    querySelectorAll() { return [product, total]; }
  };
  context.document.querySelector = () => form;
  vm.runInContext('updateDiscountForm()', context);
  assert.deepEqual([product.hidden, product.input.required, total.hidden, total.input.required, form.elements.discountValue.max], [false, true, true, false, '100']);
  form.elements.scope.value = 'total';
  form.elements.discountType.value = 'amount';
  vm.runInContext('updateDiscountForm()', context);
  assert.deepEqual([product.hidden, product.input.required, total.hidden, total.input.required, form.elements.discountValue.max], [true, false, false, true, '999999999999']);
});

test('discount master actions open separate add and edit forms', async () => {
  const { context, nodes, events } = setup();
  await vm.runInContext('addPurchase()', context);
  vm.runInContext(`state.discountTiers = [{
    id:'t1',product_id:'p1',product_name:'Teh & kopi',sku:'A',active:true,unit_level:'tengah',
    minimum_quantity:2,discount_percent:'10.00',satuan_tengah:'PAK',start_date:'2027-01-02',end_date:'2027-02-03'
  }]; renderDiscountTiers()`, context);
  assert.match(nodes['page-content'].innerHTML, /Teh &amp; kopi/);
  assert.match(nodes['page-content'].innerHTML, /2 PAK/);
  assert.match(nodes['page-content'].innerHTML, /2027-01-02.*2027-02-03/);
  await clickSale(events, 'add-discount-tier');
  assert.match(nodes['modal-content'].innerHTML, /data-form="discount-tier"/);
  await clickSale(events, 'edit-discount-tier', { id: 't1' });
  assert.match(nodes['modal-content'].innerHTML, /data-form="discount-tier"/);
  assert.match(nodes['modal-content'].innerHTML, /10.00/);
  assert.match(nodes['modal-content'].innerHTML, /name="startDate" type="date" value="2027-01-02"/);
  assert.match(nodes['modal-content'].innerHTML, /name="endDate" type="date" value="2027-02-03"/);
});

test('discount form sends dates and sales loads active tiers', async () => {
  const { context, events, requests, Form } = setup();
  await vm.runInContext('addPurchase()', context);
  const form = new Form([]);
  form.dataset = { form: 'discount-tier', id: '' };
  form.elements = Object.fromEntries(Object.entries({
    scope: 'total', productId: '', unitLevel: '', minimumQuantity: '1',
    minimumAmount: '100', discountType: 'percent', discountValue: '10',
    startDate: '2027-01-02', endDate: '2027-02-03'
  }).map(([name, value]) => [name, { value }]));
  await events.submit[0]({ target: form, preventDefault() {} });
  const saved = requests.find((request) => request.url.endsWith('/api/discount-tiers') && request.options.method === 'POST');
  assert.deepEqual([JSON.parse(saved.options.body).startDate, JSON.parse(saved.options.body).endDate], ['2027-01-02', '2027-02-03']);
  await clickSale(events, 'add', { resource: 'sales' });
  assert.ok(requests.some((request) => request.url.endsWith('/api/discount-tiers?active=1')));
});

test('sales shows stock errors inside the form and prevents double submission', async () => {
  const { context, events, requests, response, Form, saleNotice } = setup();
  await vm.runInContext('addPurchase()', context);
  vm.runInContext('openSaleForm()', context);
  await clickSale(events, 'sale-select', { id: 'p1' });
  const form = saleForm(Form);
  const event = { target: form, preventDefault() {} };
  response.failSale = true;
  await events.submit[0](event);
  assert.equal(saleNotice.textContent, 'Stok tidak mencukupi');
  assert.equal(saleNotice.hidden, false);
  assert.equal(form.button.disabled, false);
  response.failSale = false;
  let resolveSave;
  let posts = 0;
  const originalFetch = context.fetch;
  context.fetch = (url, options) => {
    if (options.method !== 'POST') return originalFetch(url, options);
    posts += 1;
    return new Promise((resolve) => { resolveSave = resolve; });
  };
  const first = events.submit[0](event);
  assert.equal(form.button.disabled, true);
  assert.equal(form.secondButton.disabled, true);
  await events.submit[0](event);
  assert.equal(posts, 1);
  resolveSave({ status: 201, ok: true, text: async () => JSON.stringify({ id: 'sale-1' }) });
  await first;
  assert.equal(form.button.disabled, false);
  assert.equal(form.secondButton.disabled, false);
  assert.equal(requests.filter((request) => request.options.method === 'POST').length, 1);
});

test('receipt form offers only remaining quantities and safely displays product names', async () => {
  const { context, nodes, response } = setup();
  await vm.runInContext("openPurchaseReceiptForm('order-1')", context);
  assert.match(nodes['modal-content'].innerHTML, /Teh &amp; kopi/);
  assert.match(nodes['modal-content'].innerHTML, /max="3"/);
  assert.doesNotMatch(nodes['modal-content'].innerHTML, /Selesai/);
  response.items = [{ id: 'item-2', quantity: 1, received_quantity: 1 }];
  await assert.rejects(vm.runInContext("openPurchaseReceiptForm('order-1')", context), /sudah diterima seluruhnya/);
});

test('receipt submission requires a positive quantity and sends only received lines', async () => {
  const { events, requests, response, Form } = setup();
  const empty = new Form([['item-1', '0']]);
  await events.submit[0]({ target: empty, preventDefault() {} });
  assert.equal(empty.notice.textContent, 'Masukkan jumlah barang yang diterima.');
  assert.equal(requests.length, 0);
  const invalid = new Form([['item-1', '-1']]);
  await events.submit[0]({ target: invalid, preventDefault() {} });
  assert.match(invalid.notice.textContent, /tidak negatif/);
  const form = new Form([['item-1', '2'], ['item-2', '0']]);
  await events.submit[0]({ target: form, preventDefault() {} });
  assert.match(requests[0].url, /\/api\/purchases\/order-1\/receipts$/);
  assert.deepEqual(JSON.parse(requests[0].options.body), { items: [{ purchaseItemId: 'item-1', quantity: 2 }] });
  response.failReceipt = true;
  await events.submit[0]({ target: form, preventDefault() {} });
  assert.equal(form.notice.textContent, 'Jumlah melebihi sisa');
  assert.equal(form.notice.hidden, false);
  assert.equal(form.button.disabled, false);
});
