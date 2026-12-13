const apiBaseUrl = (window.DIST_API_URL || 'http://localhost:3100').replace(/\/$/, '');
const moneyFormat = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 });
const dateFormat = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
const pageTitles = {
  dashboard: 'Dashboard',
  products: 'Produk & stok',
  customers: 'Pelanggan',
  suppliers: 'Supplier',
  purchases: 'Pembelian',
  sales: 'Penjualan',
  receivables: 'Piutang',
  reports: 'Laporan'
};
const state = {
  page: 'dashboard',
  products: [],
  customers: [],
  suppliers: [],
  sales: []
};

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);
const money = (value) => moneyFormat.format(Number(value || 0));
const dateTime = (value) => dateFormat.format(new Date(value));

async function api(path, options = {}) {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...options,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  if (response.status === 204) return null;
  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`Respons server tidak valid untuk ${path} (HTTP ${response.status}).`);
  }
  if (!response.ok) throw new Error(payload.error || 'Permintaan gagal.');
  return payload;
}

function renderAuth(mode, message = '') {
  const setup = mode === 'setup';
  const register = mode === 'register';
  const distributorFields = setup || register;
  document.getElementById('app-shell').hidden = true;
  document.getElementById('auth-root').innerHTML = `
    <main class="auth-screen">
      <section class="auth-card">
        <div class="brand"><img class="brand-logo" src="/images/wisdom-sun-logo.png" alt="Logo Wisdom Sun"><span><strong>WS Distribusi</strong><small>OPERASIONAL DISTRIBUTOR</small></span></div>
        <h1>${setup ? 'Buat Admin Pertama' : register ? 'Daftarkan Distributor' : 'Masuk ke WS Distribusi'}</h1>
        <p>${setup ? 'Buat akun admin dan profil distributor untuk mulai menggunakan aplikasi.' : register ? 'Buat akun admin dan profil distributor baru.' : 'Masuk menggunakan akun admin.'}</p>
        ${message ? `<div class="form-error" role="alert">${escapeHtml(message)}</div>` : ''}
        <form class="form-grid" data-form="auth" data-mode="${setup ? 'setup' : register ? 'register' : 'login'}">
          ${distributorFields ? `
            <div class="field"><label for="auth-distributor-name">Nama distributor</label><input id="auth-distributor-name" name="distributorName" type="text" maxlength="200" autocomplete="organization" required></div>
            <div class="field"><label for="auth-owner">Nama pemilik / penanggung jawab</label><input id="auth-owner" name="owner" type="text" maxlength="200" autocomplete="name"></div>
            <div class="field"><label for="auth-phone">Nomor telepon</label><input id="auth-phone" name="phone" type="tel" maxlength="32" autocomplete="tel"></div>
            <div class="field"><label for="auth-address">Alamat</label><textarea id="auth-address" name="address" maxlength="500" autocomplete="street-address"></textarea></div>
          ` : ''}
          <div class="field"><label for="auth-email">Email admin</label><input id="auth-email" name="email" type="email" maxlength="254" autocomplete="username" required></div>
          <div class="field"><label for="auth-password">Password</label><input id="auth-password" name="password" type="password" minlength="8" maxlength="72" autocomplete="${setup ? 'new-password' : 'current-password'}" required>
            ${setup || register ? '<small>Minimal 8 karakter.</small>' : ''}
          </div>
          <button class="button" type="submit">${setup ? 'Buat akun admin' : register ? 'Daftarkan distributor' : 'Masuk'}</button>
        </form>
        ${setup ? '' : `<p class="auth-switch">${register ? 'Sudah punya akun?' : 'Distributor baru?'} <button class="text-button" type="button" data-auth-mode="${register ? 'login' : 'register'}">${register ? 'Masuk' : 'Daftar di sini'}</button></p>`}
      </section>
    </main>`;
}

function showNotice(message, isError = false) {
  const notice = document.getElementById('notice');
  notice.textContent = message;
  notice.classList.toggle('error', isError);
  notice.hidden = !message;
  if (message && !isError) {
    window.clearTimeout(showNotice.timeout);
    showNotice.timeout = window.setTimeout(() => { notice.hidden = true; }, 4500);
  }
}

function showApplication(user) {
  document.getElementById('auth-root').replaceChildren();
  document.getElementById('app-shell').hidden = false;
  document.getElementById('user-email').textContent = user.email;
}

function setActivePage(page) {
  state.page = page;
  document.querySelectorAll('[data-page]').forEach((button) => {
    button.classList.toggle('active', button.dataset.page === page);
  });
  document.getElementById('page-title').textContent = pageTitles[page];
}

function table(headers, rows, emptyMessage = 'Belum ada data.') {
  if (!rows.length) return `<div class="empty">${escapeHtml(emptyMessage)}</div>`;
  return `<div class="table-wrap"><table><thead><tr>${headers.map((header) => `<th>${header}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

function heading(title, description, action = '') {
  return `<div class="page-heading"><div><h2>${title}</h2><p>${description}</p></div>${action}</div>`;
}

async function loadPage() {
  setActivePage(state.page);
  const content = document.getElementById('page-content');
  content.innerHTML = '<div class="panel empty">Memuat data...</div>';
  try {
    if (state.page === 'dashboard') {
      const data = await api('/api/dashboard');
      renderDashboard(data);
    } else if (state.page === 'products') {
      state.products = await api('/api/products');
      renderProducts();
    } else if (state.page === 'customers') {
      state.customers = await api('/api/customers');
      renderDirectory('customers');
    } else if (state.page === 'suppliers') {
      state.suppliers = await api('/api/suppliers');
      renderDirectory('suppliers');
    } else if (state.page === 'purchases') {
      const purchases = await api('/api/purchases');
      renderPurchases(purchases);
    } else if (state.page === 'sales') {
      state.sales = await api('/api/sales');
      renderSales();
    } else if (state.page === 'receivables') {
      const receivables = await api('/api/receivables');
      renderReceivables(receivables);
    } else if (state.page === 'reports') {
      renderReports();
    }
  } catch (error) {
    content.innerHTML = `<div class="panel empty">${escapeHtml(error.message)}</div>`;
  }
}

function renderDashboard(data) {
  const summary = data.summary;
  document.getElementById('page-content').innerHTML = `
    <div class="cards">
      <article class="stat-card"><span>Produk aktif</span><strong>${Number(summary.product_count)}</strong></article>
      <article class="stat-card"><span>Stok menipis</span><strong>${Number(summary.low_stock_count)}</strong></article>
      <article class="stat-card"><span>Penjualan hari ini</span><strong>${money(summary.today_sales)}</strong></article>
      <article class="stat-card"><span>Total piutang</span><strong>${money(summary.receivables)}</strong></article>
    </div>
    <div class="grid-two">
      <section class="panel">
        <div class="panel-header"><h3>Penjualan terbaru</h3><button class="button secondary small" data-page="sales">Lihat semua</button></div>
        ${table(['No. invoice', 'Pelanggan', 'Total', 'Tanggal'], data.recentSales.map((sale) => `
          <tr><td><strong>${escapeHtml(sale.invoice_number)}</strong></td><td>${escapeHtml(sale.customer_name)}</td><td>${money(sale.total)}</td><td>${dateTime(sale.created_at)}</td></tr>`), 'Belum ada transaksi penjualan.')}
      </section>
      <section class="panel">
        <div class="panel-header"><h3>Perlu restok</h3><button class="button secondary small" data-page="products">Kelola stok</button></div>
        ${table(['SKU', 'Produk', 'Stok'], data.lowStock.map((product) => `
          <tr><td>${escapeHtml(product.sku)}</td><td>${escapeHtml(product.name)}</td><td><span class="badge warning">${product.stock} ${escapeHtml(product.unit)}</span></td></tr>`), 'Semua stok berada di atas batas minimum.')}
      </section>
    </div>`;
}

function renderProducts() {
  const rows = state.products.map((product) => `
    <tr>
      <td>${escapeHtml(product.sku)}</td><td><strong>${escapeHtml(product.name)}</strong></td>
      <td>${escapeHtml(product.unit)}</td><td>${money(product.cost)}</td><td>${money(product.price)}</td>
      <td><span class="badge ${product.stock <= product.reorder_level ? 'warning' : ''}">${product.stock}</span></td>
      <td><div class="table-actions"><button class="button secondary small" data-action="edit" data-resource="products" data-id="${product.id}">Edit</button><button class="button danger small" data-action="archive-product" data-id="${product.id}">Arsipkan</button></div></td>
    </tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('Produk & stok', 'Pantau harga, ketersediaan, dan batas stok minimum.', '<button class="button" data-action="add" data-resource="products">+ Produk</button>')}
    <section class="panel">${table(['SKU', 'Nama produk', 'Satuan', 'Modal rata-rata', 'Harga jual', 'Stok', 'Aksi'], rows, 'Belum ada produk. Tambahkan produk sebelum mencatat pembelian atau penjualan.')}</section>`;
}

function renderDirectory(resource) {
  const isCustomer = resource === 'customers';
  const rows = state[resource].map((record) => `
    <tr>
      <td><strong>${escapeHtml(record.name)}</strong></td>
      ${isCustomer ? '' : `<td>${escapeHtml(record.contact_name || '-')}</td>`}
      <td>${escapeHtml(record.phone || '-')}</td><td>${escapeHtml(record.address || '-')}</td>
      <td><button class="button secondary small" data-action="edit" data-resource="${resource}" data-id="${record.id}">Edit</button></td>
    </tr>`);
  const headers = isCustomer
    ? ['Nama pelanggan', 'Telepon', 'Alamat', 'Aksi']
    : ['Nama supplier', 'Kontak', 'Telepon', 'Alamat', 'Aksi'];
  const title = isCustomer ? 'Pelanggan' : 'Supplier';
  document.getElementById('page-content').innerHTML = `
    ${heading(title, `Kelola data ${isCustomer ? 'pelanggan' : 'pemasok barang'}.`, `<button class="button" data-action="add" data-resource="${resource}">+ ${isCustomer ? 'Pelanggan' : 'Supplier'}</button>`)}
    <section class="panel">${table(headers, rows, `Belum ada ${isCustomer ? 'pelanggan' : 'supplier'}.`)}</section>`;
}

function renderPurchases(purchases) {
  const rows = purchases.map((purchase) => `
    <tr><td><strong>${escapeHtml(purchase.reference)}</strong></td><td>${escapeHtml(purchase.supplier_name)}</td>
      <td>${Number(purchase.line_count)} baris</td><td>${money(purchase.total)}</td><td>${dateTime(purchase.created_at)}</td></tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('Pembelian & penerimaan stok', 'Catat barang masuk dari supplier untuk memperbarui stok dan modal rata-rata.', '<button class="button" data-action="add" data-resource="purchases">+ Pembelian</button>')}
    <section class="panel">${table(['Referensi', 'Supplier', 'Produk', 'Total', 'Tanggal'], rows, 'Belum ada penerimaan pembelian.')}</section>`;
}

function statusBadge(sale) {
  if (sale.status === 'returned') return '<span class="badge danger">Diretur</span>';
  if (sale.status === 'partially_returned') return '<span class="badge warning">Retur sebagian</span>';
  if (Number(sale.due) > 0) return `<span class="badge warning">${money(sale.due)} belum dibayar</span>`;
  return '<span class="badge">Lunas</span>';
}

function renderSales() {
  const rows = state.sales.map((sale) => `
    <tr><td><strong>${escapeHtml(sale.invoice_number)}</strong></td><td>${escapeHtml(sale.customer_name)}</td>
      <td>${money(sale.total)}</td><td>${money(sale.returned_total)}</td><td>${money(sale.paid_amount)}</td><td>${money(sale.refund_due)}</td>
      <td>${statusBadge(sale)}</td><td>${dateTime(sale.created_at)}</td>
      <td><div class="table-actions"><button class="button secondary small" data-action="return-sale" data-id="${sale.id}" ${sale.status === 'returned' ? 'disabled' : ''}>Retur</button></div></td></tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('Penjualan', 'Catat penjualan, pembayaran awal, dan retur barang.', '<button class="button" data-action="add" data-resource="sales">+ Penjualan</button>')}
    <section class="panel">${table(['Invoice', 'Pelanggan', 'Total', 'Retur', 'Dibayar', 'Refund perlu dibayar', 'Status', 'Tanggal', 'Aksi'], rows, 'Belum ada penjualan.')}</section>`;
}

function renderReceivables(rows) {
  const tableRows = rows.map((sale) => `
    <tr><td><strong>${escapeHtml(sale.invoice_number)}</strong></td><td>${escapeHtml(sale.customer_name)}</td>
      <td>${money(sale.total)}</td><td>${money(sale.paid_amount)}</td><td><strong>${money(sale.due)}</strong></td>
      <td>${dateTime(sale.created_at)}</td><td><button class="button small" data-action="record-payment" data-id="${sale.id}" data-due="${sale.due}">Catat pembayaran</button></td></tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('Piutang pelanggan', 'Daftar invoice yang masih memiliki saldo belum dibayar.')}
    <section class="panel">${table(['Invoice', 'Pelanggan', 'Total', 'Dibayar', 'Sisa piutang', 'Tanggal', 'Aksi'], tableRows, 'Tidak ada piutang yang belum dibayar.')}</section>`;
}

function renderReports() {
  const today = new Date();
  const to = today.toISOString().slice(0, 10);
  const from = `${to.slice(0, 8)}01`;
  document.getElementById('page-content').innerHTML = `
    ${heading('Laporan operasional', 'Ringkasan penjualan, pembelian, retur, dan produk terlaris.')}
    <section class="panel">
      <div class="panel-body">
        <form class="report-filters" data-form="reports"><div class="field"><label>Dari tanggal</label><input name="from" type="date" value="${from}" required></div>
          <div class="field"><label>Sampai tanggal</label><input name="to" type="date" value="${to}" required></div>
          <button class="button" type="submit">Tampilkan</button></form>
        <div id="report-results" class="empty">Pilih periode untuk menampilkan laporan.</div>
      </div>
    </section>`;
}

function renderReportResults(data) {
  const topRows = data.topProducts.map((item) => `<tr><td>${escapeHtml(item.product_name)}</td><td>${item.quantity}</td><td>${money(item.revenue)}</td></tr>`);
  document.getElementById('report-results').innerHTML = `
    <div class="cards">
      <article class="stat-card"><span>Penjualan bersih</span><strong>${money(data.sales.net_sales)}</strong><small>${data.sales.transactions} transaksi</small></article>
      <article class="stat-card"><span>Pembayaran diterima</span><strong>${money(data.sales.collected)}</strong></article>
      <article class="stat-card"><span>Pembelian</span><strong>${money(data.purchases.purchases)}</strong><small>${data.purchases.transactions} penerimaan</small></article>
      <article class="stat-card"><span>Retur</span><strong>${money(data.returns.returned)}</strong><small>${data.returns.transactions} transaksi</small></article>
    </div>
    <section class="panel"><div class="panel-header"><h3>Produk terlaris</h3></div>${table(['Produk', 'Qty bersih', 'Penjualan'], topRows, 'Belum ada penjualan pada periode ini.')}</section>`;
}

function openModal(title, body) {
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-content').innerHTML = body;
  document.getElementById('modal-backdrop').hidden = false;
  document.getElementById('modal-content').querySelector('input, select, textarea')?.focus();
}

function closeModal() {
  document.getElementById('modal-backdrop').hidden = true;
  document.getElementById('modal-content').replaceChildren();
}

function formFooter(label = 'Simpan') {
  return `<div class="modal-footer"><button class="button secondary" type="button" data-action="close-modal">Batal</button><button class="button" type="submit">${label}</button></div>`;
}

function openEntityForm(resource, record = null) {
  const editing = Boolean(record);
  let fields;
  if (resource === 'products') {
    fields = `
      <div class="field"><label>SKU</label><input name="sku" maxlength="64" value="${escapeHtml(record?.sku || '')}" placeholder="Kosongkan untuk dibuat otomatis"></div>
      <div class="field"><label>Nama produk</label><input name="name" maxlength="200" value="${escapeHtml(record?.name || '')}" required></div>
      <div class="field"><label>Satuan</label><input name="unit" maxlength="32" value="${escapeHtml(record?.unit || 'pcs')}" required></div>
      <div class="field"><label>Harga beli / modal rata-rata</label><input name="cost" type="number" min="0" step="0.01" value="${escapeHtml(record?.cost ?? 0)}" required></div>
      <div class="field"><label>Harga jual</label><input name="price" type="number" min="0" step="0.01" value="${escapeHtml(record?.price ?? 0)}" required></div>
      <div class="field"><label>Batas stok minimum</label><input name="reorderLevel" type="number" min="0" step="1" value="${escapeHtml(record?.reorder_level ?? 5)}" required></div>`;
  } else {
    const customer = resource === 'customers';
    fields = `
      <div class="field"><label>Nama</label><input name="name" maxlength="200" value="${escapeHtml(record?.name || '')}" required></div>
      ${customer ? '' : `<div class="field"><label>Nama kontak</label><input name="contactName" maxlength="200" value="${escapeHtml(record?.contact_name || '')}"></div>`}
      <div class="field"><label>Telepon</label><input name="phone" maxlength="32" value="${escapeHtml(record?.phone || '')}"></div>
      <div class="field"><label>Alamat</label><textarea name="address" maxlength="500">${escapeHtml(record?.address || '')}</textarea></div>`;
  }
  const title = `${editing ? 'Edit' : 'Tambah'} ${resource === 'products' ? 'produk' : resource === 'customers' ? 'pelanggan' : 'supplier'}`;
  openModal(title, `<form class="form-grid" data-form="directory" data-resource="${resource}" data-id="${record?.id || ''}">${fields}${formFooter()}</form>`);
}

function productOptions() {
  return state.products.map((product) => `<option value="${product.id}">${escapeHtml(product.sku)} — ${escapeHtml(product.name)}</option>`).join('');
}

function lineRow(kind) {
  const label = kind === 'purchases' ? 'Harga beli' : 'Harga jual';
  return `<div class="line-item" data-line>
    <div class="field"><label>Produk</label><select data-line-product required>${productOptions()}</select></div>
    <div class="field"><label>Qty</label><input data-line-quantity type="number" min="1" step="1" value="1" required></div>
    <div class="field"><label>${label}</label><input data-line-amount type="number" min="0" step="0.01" value="0" ${kind === 'sales' ? 'readonly' : ''} required></div>
    <button class="icon-button" type="button" data-action="remove-line" aria-label="Hapus baris">×</button>
  </div>`;
}

function refreshLineRow(row, kind) {
  const select = row.querySelector('[data-line-product]');
  const product = state.products.find((item) => item.id === select.value);
  const amount = row.querySelector('[data-line-amount]');
  if (product) amount.value = kind === 'purchases' ? Number(product.cost).toFixed(2) : Number(product.price).toFixed(2);
}

function openPurchaseForm() {
  if (!state.suppliers.length || !state.products.length) {
    showNotice('Tambahkan minimal satu supplier dan satu produk sebelum mencatat pembelian.', true);
    return;
  }
  openModal('Catat pembelian & stok masuk', `
    <form class="form-grid" data-form="purchase">
      <div class="field"><label>Supplier</label><select name="supplierId" required>${state.suppliers.map((item) => `<option value="${item.id}">${escapeHtml(item.name)}</option>`).join('')}</select></div>
      <div class="field"><label>Catatan (opsional)</label><input name="note" maxlength="500"></div>
      <div class="line-items">${lineRow('purchases')}</div>
      <div class="modal-actions"><button class="button secondary small" type="button" data-action="add-line">+ Tambah produk</button></div>
      ${formFooter('Simpan pembelian & tambah stok')}
    </form>`);
  const row = document.querySelector('[data-line]');
  row.dataset.kind = 'purchases';
  refreshLineRow(row, 'purchases');
}

function openSaleForm() {
  if (!state.products.length) {
    showNotice('Tambahkan produk sebelum mencatat penjualan.', true);
    return;
  }
  openModal('Catat penjualan', `
    <form class="form-grid" data-form="sale">
      <div class="field"><label>Pelanggan (opsional)</label><select name="customerId"><option value="">Pelanggan umum</option>${state.customers.map((item) => `<option value="${item.id}">${escapeHtml(item.name)}</option>`).join('')}</select></div>
      <div class="line-items">${lineRow('sales')}</div>
      <div class="modal-actions"><button class="button secondary small" type="button" data-action="add-line">+ Tambah produk</button></div>
      <div class="field"><label>Pembayaran awal (Rp)</label><input name="paidAmount" type="number" min="0" step="0.01" value="0" required></div>
      <small class="muted">Harga jual mengikuti harga pada master produk. Kekurangan pembayaran akan dicatat sebagai piutang.</small>
      ${formFooter('Simpan penjualan')}
    </form>`);
  const row = document.querySelector('[data-line]');
  row.dataset.kind = 'sales';
  refreshLineRow(row, 'sales');
}

async function openPaymentForm(saleId, due) {
  openModal('Catat pembayaran piutang', `
    <form class="form-grid" data-form="payment" data-id="${saleId}">
      <p class="muted">Sisa piutang: <strong>${money(due)}</strong></p>
      <div class="field"><label>Nominal pembayaran (Rp)</label><input name="amount" type="number" min="0.01" max="${Number(due)}" step="0.01" required></div>
      <div class="field"><label>Catatan (opsional)</label><input name="note" maxlength="300"></div>
      ${formFooter('Simpan pembayaran')}
    </form>`);
}

async function openReturnForm(saleId) {
  const items = await api(`/api/sales/${saleId}/items`);
  const availableItems = items.filter((item) => Number(item.available_quantity) > 0);
  if (!availableItems.length) {
    showNotice('Semua barang pada transaksi ini sudah diretur.', true);
    return;
  }
  openModal('Retur penjualan', `
    <form class="form-grid" data-form="return" data-id="${saleId}">
      <div class="field"><label>Alasan retur</label><textarea name="reason" maxlength="500" required></textarea></div>
      <div>${availableItems.map((item) => `
        <label class="return-line">
          <span>${escapeHtml(item.product_name)}<small>${item.available_quantity} ${escapeHtml(item.unit || 'pcs')} dapat diretur · ${money(item.unit_price)} / unit</small></span>
          <input type="hidden" data-return-id value="${item.id}">
          <input type="number" data-return-quantity min="0" max="${item.available_quantity}" step="1" value="0" aria-label="Jumlah retur ${escapeHtml(item.product_name)}">
        </label>`).join('')}</div>
      ${formFooter('Simpan retur & kembalikan stok')}
    </form>`);
}

function renderPurchaseLines(form) {
  return [...form.querySelectorAll('[data-line]')].map((row) => ({
    productId: row.querySelector('[data-line-product]').value,
    quantity: Number(row.querySelector('[data-line-quantity]').value),
    unitCost: Number(row.querySelector('[data-line-amount]').value)
  }));
}

function renderSaleLines(form) {
  return [...form.querySelectorAll('[data-line]')].map((row) => ({
    productId: row.querySelector('[data-line-product]').value,
    quantity: Number(row.querySelector('[data-line-quantity]').value)
  }));
}

async function initialize() {
  document.getElementById('today-label').textContent = new Intl.DateTimeFormat('id-ID', { dateStyle: 'full' }).format(new Date());
  try {
    const setup = await api('/api/setup');
    if (setup.setupRequired) {
      renderAuth('setup');
      return;
    }
    const session = await api('/api/session');
    if (!session.authenticated) {
      renderAuth('login');
      return;
    }
    showApplication(session.user);
    await loadPage();
  } catch (error) {
    renderAuth('login', error.message === 'Failed to fetch' ? 'Backend belum dapat dijangkau.' : error.message);
  }
}

document.addEventListener('submit', async (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  event.preventDefault();
  const submitButton = form.querySelector('[type="submit"]');
  if (submitButton) submitButton.disabled = true;
  try {
    if (form.dataset.form === 'auth') {
      const endpoint = form.dataset.mode === 'setup' ? '/api/setup'
        : form.dataset.mode === 'register' ? '/api/register' : '/api/login';
      const session = await api(endpoint, {
        method: 'POST',
        body: JSON.stringify(Object.fromEntries(new FormData(form).entries()))
      });
      showApplication(session.user);
      await loadPage();
    } else if (form.dataset.form === 'directory') {
      const resource = form.dataset.resource;
      const data = Object.fromEntries(new FormData(form).entries());
      for (const key of ['cost', 'price', 'reorderLevel']) {
        if (data[key] !== undefined) data[key] = Number(data[key]);
      }
      const id = form.dataset.id;
      await api(`/api/${resource}${id ? `/${id}` : ''}`, {
        method: id ? 'PUT' : 'POST',
        body: JSON.stringify(data)
      });
      closeModal();
      showNotice(`${resource === 'products' ? 'Produk' : resource === 'customers' ? 'Pelanggan' : 'Supplier'} berhasil disimpan.`);
      await loadPage();
    } else if (form.dataset.form === 'purchase') {
      await api('/api/purchases', {
        method: 'POST',
        body: JSON.stringify({
          supplierId: form.elements.supplierId.value,
          note: form.elements.note.value,
          items: renderPurchaseLines(form)
        })
      });
      closeModal();
      showNotice('Pembelian dicatat dan stok diperbarui.');
      await loadPage();
    } else if (form.dataset.form === 'sale') {
      await api('/api/sales', {
        method: 'POST',
        body: JSON.stringify({
          customerId: form.elements.customerId.value || null,
          paidAmount: Number(form.elements.paidAmount.value),
          items: renderSaleLines(form)
        })
      });
      closeModal();
      showNotice('Penjualan berhasil dicatat.');
      await loadPage();
    } else if (form.dataset.form === 'payment') {
      await api(`/api/sales/${form.dataset.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({ amount: Number(form.elements.amount.value), note: form.elements.note.value })
      });
      closeModal();
      showNotice('Pembayaran piutang berhasil dicatat.');
      await loadPage();
    } else if (form.dataset.form === 'return') {
      const items = [...form.querySelectorAll('[data-return-id]')].map((input) => ({
        saleItemId: input.value,
        quantity: Number(input.parentElement.querySelector('[data-return-quantity]').value)
      })).filter((item) => item.quantity > 0);
      if (!items.length) throw new Error('Masukkan jumlah barang yang akan diretur.');
      const result = await api(`/api/sales/${form.dataset.id}/returns`, {
        method: 'POST',
        body: JSON.stringify({ reason: form.elements.reason.value, items })
      });
      closeModal();
      showNotice(`Retur berhasil dicatat. Stok bertambah; total retur ${money(result.total)}.`);
      await loadPage();
    } else if (form.dataset.form === 'reports') {
      const data = await api(`/api/reports?from=${encodeURIComponent(form.elements.from.value)}&to=${encodeURIComponent(form.elements.to.value)}`);
      renderReportResults(data);
    }
  } catch (error) {
    const message = error.message === 'Failed to fetch' ? 'Backend belum dapat dijangkau.' : error.message;
    if (form.dataset.form === 'auth') {
      const values = Object.fromEntries(new FormData(form).entries());
      renderAuth(form.dataset.mode, message);
      for (const [name, value] of Object.entries(values)) {
        const field = document.querySelector(`[data-form="auth"] [name="${name}"]`);
        if (name !== 'password' && field) field.value = value;
      }
    } else {
      showNotice(message, true);
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
});

document.addEventListener('click', async (event) => {
  const authModeButton = event.target.closest('[data-auth-mode]');
  if (authModeButton) {
    renderAuth(authModeButton.dataset.authMode);
    return;
  }
  const pageButton = event.target.closest('[data-page]');
  if (pageButton) {
    state.page = pageButton.dataset.page;
    await loadPage();
    return;
  }
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  if (action === 'close-modal') {
    closeModal();
  } else if (action === 'logout') {
    try {
      await api('/api/logout', { method: 'POST' });
      renderAuth('login');
    } catch (error) {
      showNotice(error.message, true);
    }
  } else if (action === 'add') {
    try {
      if (button.dataset.resource === 'purchases') {
        [state.suppliers, state.products] = await Promise.all([api('/api/suppliers'), api('/api/products')]);
        openPurchaseForm();
      } else if (button.dataset.resource === 'sales') {
        [state.customers, state.products] = await Promise.all([api('/api/customers'), api('/api/products')]);
        openSaleForm();
      } else {
        openEntityForm(button.dataset.resource);
      }
    } catch (error) {
      showNotice(error.message, true);
    }
  } else if (action === 'edit') {
    const collection = button.dataset.resource;
    const rows = collection === 'products' ? state.products : collection === 'customers' ? state.customers : state.suppliers;
    openEntityForm(collection, rows.find((item) => item.id === button.dataset.id));
  } else if (action === 'archive-product') {
    if (!confirm('Arsipkan produk ini? Riwayat pembelian dan penjualan akan tetap tersimpan.')) return;
    try {
      await api(`/api/products/${button.dataset.id}`, { method: 'DELETE' });
      showNotice('Produk diarsipkan.');
      await loadPage();
    } catch (error) {
      showNotice(error.message, true);
    }
  } else if (action === 'add-line') {
    const form = button.closest('form');
    const kind = form.dataset.form;
    const container = form.querySelector('.line-items');
    container.insertAdjacentHTML('beforeend', lineRow(kind));
    const row = container.lastElementChild;
    row.dataset.kind = kind;
    refreshLineRow(row, kind);
  } else if (action === 'remove-line') {
    const rows = button.closest('.line-items').querySelectorAll('[data-line]');
    if (rows.length === 1) {
      showNotice('Minimal satu baris produk harus tersedia.', true);
      return;
    }
    button.closest('[data-line]').remove();
  } else if (action === 'record-payment') {
    try {
      await openPaymentForm(button.dataset.id, button.dataset.due);
    } catch (error) {
      showNotice(error.message, true);
    }
  } else if (action === 'return-sale') {
    try {
      await openReturnForm(button.dataset.id);
    } catch (error) {
      showNotice(error.message, true);
    }
  }
});

document.addEventListener('change', (event) => {
  if (!event.target.matches('[data-line-product]')) return;
  const row = event.target.closest('[data-line]');
  const kind = row.closest('form').dataset.form;
  refreshLineRow(row, kind);
});

document.getElementById('modal-backdrop').addEventListener('click', (event) => {
  if (event.target.id === 'modal-backdrop') closeModal();
});

initialize();
