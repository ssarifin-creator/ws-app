const apiBaseUrl = (window.DIST_API_URL || 'http://localhost:3100').replace(/\/$/, '');
const moneyFormat = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 });
const transactionMoneyFormat = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
const themeStorageKey = 'ws-distribusi-theme';
let resetToken = new URLSearchParams(window.location.hash.slice(1)).get('reset-password');
let authNavigationVersion = 0;
if (resetToken !== null) history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
const pageTitles = {
  profile: 'Profile',
  'rental-payments': 'Pembayaran Sewa',
  dashboard: 'Dashboard',
  products: 'Product',
  customers: 'Customer',
  suppliers: 'Supplier',
  drivers: 'Driver',
  salesmen: 'Salesman',
  uom: 'UOM',
  'expense-types': 'Master Biaya',
  'discount-tiers': 'Strata Diskon',
  purchases: 'Pembelian',
  'purchase-receipts': 'Terima Barang',
  sales: 'Penjualan',
  returns: 'Retur Penjualan',
  deliveries: 'Pengiriman',
  receivables: 'Invoice',
  expenses: 'Pencatatan Biaya',
  'stock-opname': 'Stock Opname',
  'tracking-stores': 'Tracking Toko',
  'route-mappings': 'Register Rute',
  reports: 'Laporan Operasional',
  'profit-loss': 'Rugi Laba',
  'sales-report': 'Laporan Penjualan',
  'receivables-report': 'Laporan Piutang',
  'payables-report': 'Laporan Hutang'
};
const state = {
  page: 'dashboard',
  products: [],
  customers: [],
  suppliers: [],
  drivers: [],
  salesmen: [],
  uom: [],
  expenseTypes: [],
  discountTiers: [],
  sales: [],
  deliveries: [],
  trackingStores: [],
  routeMappings: [],
  publicProducts: []
};

function applyTheme(theme, persist = false) {
  const dark = theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const button = document.querySelector('[data-action="toggle-theme"]');
  if (button) {
    button.textContent = dark ? '☀' : '☾';
    button.setAttribute('aria-label', dark ? 'Aktifkan mode terang' : 'Aktifkan mode malam');
    button.setAttribute('title', dark ? 'Aktifkan mode terang' : 'Aktifkan mode malam');
    button.setAttribute('aria-pressed', String(dark));
  }
  if (persist) localStorage.setItem(themeStorageKey, dark ? 'dark' : 'light');
}

applyTheme(localStorage.getItem(themeStorageKey) === 'dark' ? 'dark' : 'light');

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);
const money = (value) => moneyFormat.format(Number(value || 0));
const dateTime = (value) => dateFormat.format(new Date(value));
const todayWib = () => new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);

function uppercaseTextInput(input, label) {
  const original = input.value;
  const start = input.selectionStart;
  const end = input.selectionEnd;
  const direction = input.selectionDirection;
  input.value = original.toUpperCase();
  input.setCustomValidity(input.value.length > input.maxLength ? `${label} maksimal ${input.maxLength} karakter.` : '');
  if (start !== null && end !== null) {
    input.setSelectionRange(original.slice(0, start).toUpperCase().length, original.slice(0, end).toUpperCase().length, direction);
  }
}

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

function renderAuth(mode, message = '', isSuccess = false) {
  const setup = mode === 'setup';
  const register = mode === 'register';
  const forgot = mode === 'forgot';
  const reset = mode === 'reset';
  const distributorFields = setup || register;
  document.getElementById('app-shell').hidden = true;
  document.getElementById('auth-root').innerHTML = `
    <main class="auth-screen">
      <section class="auth-card">
        <div class="brand"><img class="brand-logo" src="/images/wisdom-sun-logo.png" alt="Logo Wisdom Sun"><span><strong>WS Distribusi</strong><small>OPERASIONAL DISTRIBUTOR</small></span></div>
        <h1>${setup ? 'Buat Admin Pertama' : register ? 'Daftarkan Distributor' : forgot ? 'Lupa Password' : reset ? 'Atur Password Baru' : 'Masuk ke WS Distribusi'}</h1>
        <p>${setup ? 'Buat akun admin dan profil distributor untuk mulai menggunakan aplikasi.' : register ? 'Buat akun admin dan profil distributor baru.' : forgot ? 'Masukkan email admin untuk menerima tautan reset password.' : reset ? 'Masukkan password baru untuk akun Anda.' : 'Masuk menggunakan akun admin.'}</p>
        ${message ? `<div class="${isSuccess ? 'form-success' : 'form-error'}" role="${isSuccess ? 'status' : 'alert'}">${escapeHtml(message)}</div>` : ''}
        <form class="form-grid" data-form="auth" data-mode="${mode}" autocomplete="${register ? 'off' : 'on'}">
          ${distributorFields ? `
            <div class="field"><label for="auth-distributor-name">Nama distributor</label><input id="auth-distributor-name" name="distributorName" type="text" maxlength="200" autocomplete="organization" required></div>
            <div class="field"><label for="auth-owner">Nama pemilik / penanggung jawab</label><input id="auth-owner" name="owner" type="text" maxlength="200" autocomplete="name"></div>
            <div class="field"><label for="auth-phone">Nomor telepon</label><input id="auth-phone" name="phone" type="tel" maxlength="32" autocomplete="tel"></div>
            <div class="field"><label for="auth-address">Alamat</label><textarea id="auth-address" name="address" maxlength="500" autocomplete="street-address"></textarea></div>
          ` : ''}
          ${register ? '<div class="field"><label for="auth-referral">Kode referensi agen (opsional)</label><input id="auth-referral" name="referralCode" type="text" inputmode="numeric" pattern="[0-9]{10}" maxlength="10" placeholder="10 digit angka" autocomplete="off"></div>' : ''}
          ${reset ? '' : `<div class="field"><label for="auth-email">Email admin</label><input id="auth-email" name="email" type="email" maxlength="254" autocomplete="${register ? 'off' : 'username'}" required></div>`}
          ${forgot ? '' : `<div class="field"><label for="auth-password">${reset ? 'Password baru' : 'Password'}</label><div class="password-input-wrap"><input id="auth-password" name="password" type="password" minlength="8" maxlength="72" autocomplete="${setup || register || reset ? 'new-password' : 'current-password'}" required>
              <button class="password-toggle" type="button" data-toggle-password aria-label="Tampilkan password" aria-pressed="false"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z"></path><circle cx="12" cy="12" r="3"></circle><path data-eye-slash d="M3 3l18 18" hidden></path></svg></button></div>
            ${setup || register || reset ? '<small>Minimal 8 karakter, maksimal 72 byte UTF-8.</small>' : ''}
            ${!setup && !register && !reset ? '<button class="text-button forgot-password" type="button" data-auth-mode="forgot">Lupa password?</button>' : ''}
          </div>`}
          ${reset ? `<div class="field"><label for="auth-password-confirmation">Konfirmasi password baru</label><input id="auth-password-confirmation" name="passwordConfirmation" type="password" autocomplete="new-password" minlength="8" maxlength="72" required>
          </div>
          ` : ''}
          <button class="button" type="submit">${setup ? 'Buat akun admin' : register ? 'Daftarkan distributor' : forgot ? 'Kirim tautan reset' : reset ? 'Simpan password baru' : 'Masuk'}</button>
        </form>
        ${setup ? '' : `<p class="auth-switch">${forgot || reset ? '' : register ? 'Sudah punya akun?' : 'Distributor baru?'} <button class="text-button" type="button" data-auth-mode="${register || forgot || reset ? 'login' : 'register'}">${forgot || reset ? 'Kembali ke login' : register ? 'Masuk' : 'Daftar di sini'}</button></p>`}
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
  if (['products', 'customers', 'suppliers', 'drivers', 'salesmen', 'uom', 'expense-types', 'discount-tiers'].includes(page)) setGroupOpen('nav-master', true);
  if (['purchases', 'purchase-receipts', 'sales', 'returns', 'deliveries', 'receivables'].includes(page)) setGroupOpen('nav-transaksi', true);
  if (['stock-opname', 'expenses', 'tracking-stores', 'route-mappings'].includes(page)) setGroupOpen('nav-tools', true);
  if (['reports', 'profit-loss', 'sales-report', 'receivables-report', 'payables-report'].includes(page)) setGroupOpen('nav-laporan', true);
}

function setGroupOpen(id, open) {
  const group = document.getElementById(id);
  group.classList.toggle('open', open);
  group.querySelector('.nav-parent').setAttribute('aria-expanded', String(open));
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
    if (state.page === 'profile') {
      renderProfile(await api('/api/profile'));
    } else if (state.page === 'rental-payments') {
      renderRentalPayments(await api('/api/rental-payments'));
    } else if (state.page === 'dashboard') {
      const data = await api('/api/dashboard');
      renderDashboard(data);
    } else if (state.page === 'products') {
      state.products = await api('/api/products');
      renderProducts();
    } else if (state.page === 'customers') {
      [state.customers, state.salesmen] = await Promise.all([api('/api/customers'), api('/api/salesmen')]);
      renderDirectory('customers');
    } else if (state.page === 'suppliers') {
      state.suppliers = await api('/api/suppliers');
      renderSuppliers();
    } else if (state.page === 'drivers') {
      state.drivers = await api('/api/drivers');
      renderDrivers();
    } else if (state.page === 'salesmen') {
      state.salesmen = await api('/api/salesmen');
      renderSalesmen();
    } else if (state.page === 'uom') {
      state.uom = await api('/api/uom');
      renderUom();
    } else if (state.page === 'expense-types') {
      state.expenseTypes = await api('/api/expense-types');
      renderExpenseTypes();
    } else if (state.page === 'discount-tiers') {
      [state.products, state.discountTiers] = await Promise.all([api('/api/products'), api('/api/discount-tiers')]);
      renderDiscountTiers();
    } else if (state.page === 'purchases') {
      const purchases = await api('/api/purchases');
      renderPurchases(purchases);
    } else if (state.page === 'purchase-receipts') {
      const [purchases, receipts, balances] = await Promise.all([
        api('/api/purchases?pending=1'), api('/api/purchase-receipts'), api('/api/purchases?balances=1')
      ]);
      renderPurchaseReceipts(purchases, receipts, balances);
    } else if (state.page === 'sales') {
      state.sales = await api('/api/sales');
      renderSales();
    } else if (state.page === 'returns') {
      renderReturns(await api(`/api/sales-returns?search=${encodeURIComponent(returnsSearch)}`));
    } else if (state.page === 'deliveries') {
      state.deliveries = await api('/api/deliveries');
      renderDeliveries();
    } else if (state.page === 'receivables') {
      const receivables = await api('/api/receivables');
      renderReceivables(receivables);
    } else if (state.page === 'expenses') {
      await renderExpenses();
    } else if (state.page === 'stock-opname') {
      renderStockOpnames(await api('/api/stock-opnames'));
    } else if (state.page === 'tracking-stores') {
      [state.trackingStores, state.customers, state.drivers] = await Promise.all([
        api('/api/tracking-stores'), api('/api/customers'), api('/api/drivers')
      ]);
      renderTrackingStores();
    } else if (state.page === 'route-mappings') {
      [state.routeMappings, state.customers, state.salesmen] = await Promise.all([
        api('/api/route-mappings'), api('/api/customers'), api('/api/salesmen')
      ]);
      renderRouteMappings();
    } else if (state.page === 'reports') {
      renderReports();
    } else if (state.page === 'profit-loss') {
      await renderProfitLoss();
    } else if (['sales-report', 'receivables-report', 'payables-report'].includes(state.page)) {
      await renderFinancialReport(state.page);
    }
  } catch (error) {
    content.innerHTML = `<div class="panel empty">${escapeHtml(error.message)}</div>`;
  }
}

let opnameSaving = false;
let returnSaving = false;
let purchasePaymentSaving = false;

function renderStockOpnames(opnames) {
  const rows = opnames.map((opname) => `<tr><td><strong>${escapeHtml(opname.reference)}</strong></td>
    <td>${dateTime(opname.created_at)}</td><td>${escapeHtml(opname.created_by)}</td>
    <td>${escapeHtml(opname.counted_count)} / ${escapeHtml(opname.product_count)}</td>
    <td><span class="badge">${opname.status === 'confirmed' ? 'Dikonfirmasi' : 'Draft'}</span></td>
    <td><div class="table-actions">${opname.status === 'draft' ? `<button class="button secondary small" data-action="edit-opname" data-id="${escapeHtml(opname.id)}">Isi</button>
      <button class="button small" data-action="confirm-opname" data-id="${escapeHtml(opname.id)}">Konfirmasi</button>` : ''}
      <button class="button secondary small" data-action="print-opname" data-id="${escapeHtml(opname.id)}">Cetak</button></div></td></tr>`);
  document.getElementById('page-content').innerHTML = `${heading('Stock Opname', 'Hitung seluruh produk aktif dan konfirmasi untuk menyesuaikan stok.', '<button class="button" data-action="create-opname">+ Stock Opname</button>')}
    <section class="panel">${table(['Nomor', 'Tanggal', 'Dibuat oleh', 'Produk terisi', 'Status', 'Aksi'], rows, 'Belum ada stock opname.')}</section>`;
}

function opnameDifference(item) {
  if ([item.counted_besar, item.counted_tengah, item.counted_kecil].some((value) => value === null)) return null;
  return item.counted_besar * item.konv1 * item.konv2 + item.counted_tengah * item.konv2 + item.counted_kecil - item.system_small;
}

function openStockOpnameForm(opname, products) {
  if (opname.status !== 'draft') throw new Error('Stock opname sudah dikonfirmasi dan tidak dapat diubah.');
  const currentProducts = new Map(products.map((product) => [product.id, product]));
  const rows = opname.items.map((item) => {
    const current = currentProducts.get(item.product_id);
    const changed = !current || Number(current.stock_small) !== item.system_small ||
      ['konv1', 'konv2', 'satuan_besar', 'satuan_tengah', 'satuan_kecil'].some((key) => current[key] !== item[key]);
    const currentStock = current
      ? `${escapeHtml(current.qty_besar)} ${escapeHtml(current.satuan_besar)} · ${escapeHtml(current.qty_tengah)} ${escapeHtml(current.satuan_tengah)} · ${escapeHtml(current.qty_kecil)} ${escapeHtml(current.satuan_kecil)}<br><small>Total ${escapeHtml(current.stock_small)} ${escapeHtml(current.satuan_kecil)}</small>`
      : 'Produk tidak aktif atau tidak tersedia';
    return `<tr data-opname-row data-product-id="${escapeHtml(item.product_id)}" data-system-small="${escapeHtml(item.system_small)}" data-konv1="${escapeHtml(item.konv1)}" data-konv2="${escapeHtml(item.konv2)}">
    <td><strong>${escapeHtml(item.product_name)}</strong><br><small>${escapeHtml(item.sku)}</small></td>
    <td>${currentStock}${changed ? '<br><span class="badge warning">Berubah sejak draft; buat draft baru</span>' : ''}<br><small>Awal draft: ${escapeHtml(item.system_besar)} ${escapeHtml(item.satuan_besar)} · ${escapeHtml(item.system_tengah)} ${escapeHtml(item.satuan_tengah)} · ${escapeHtml(item.system_kecil)} ${escapeHtml(item.satuan_kecil)}</small></td>
    ${['besar', 'tengah', 'kecil'].map((level) => `<td><input type="number" min="0" max="2147483647" step="1" data-opname-count="${level}" aria-label="Fisik ${escapeHtml(item[`satuan_${level}`])} ${escapeHtml(item.product_name)}" value="${escapeHtml(item[`counted_${level}`] ?? '')}"><small>${escapeHtml(item[`satuan_${level}`])}</small></td>`).join('')}
    <td data-opname-difference>${opnameDifference(item) === null ? 'Belum lengkap' : `${escapeHtml(opnameDifference(item))} ${escapeHtml(item.satuan_kecil)}`}</td></tr>`;
  });
  openModal(`Isi ${opname.reference}`, `<form class="form-grid" data-form="stock-opname" data-id="${escapeHtml(opname.id)}" data-revision="${escapeHtml(opname.revision)}">
    <p class="muted">Jumlah fisik draft baru mengikuti stok awal. Periksa semua produk, ubah jika berbeda, lalu simpan sebelum konfirmasi. Stok saat dibuka dapat berubah; selisih dibandingkan dengan awal draft dalam satuan kecil. Stok baru disesuaikan saat konfirmasi.</p>
    ${table(['Produk', 'Stok saat dibuka', 'Fisik besar', 'Fisik tengah', 'Fisik kecil', 'Selisih'], rows)}
    <div class="field"><label for="opname-note">Catatan</label><textarea id="opname-note" name="note" maxlength="500">${escapeHtml(opname.note)}</textarea></div>
    <div class="form-error" data-opname-error role="alert" hidden></div>${formFooter('Simpan draft')}</form>`, true);
}

function updateOpnameDifference(row) {
  const fields = ['besar', 'tengah', 'kecil'].map((level) => row.querySelector(`[data-opname-count="${level}"]`).value);
  const difference = row.querySelector('[data-opname-difference]');
  if (fields.some((value) => value === '' || !Number.isSafeInteger(Number(value)) || Number(value) < 0)) {
    difference.textContent = 'Belum lengkap';
    return;
  }
  const total = Number(fields[0]) * Number(row.dataset.konv1) * Number(row.dataset.konv2) +
    Number(fields[1]) * Number(row.dataset.konv2) + Number(fields[2]);
  difference.textContent = Number.isSafeInteger(total) && total <= 2147483647
    ? `${total - Number(row.dataset.systemSmall)} ${row.querySelector('[data-opname-count="kecil"]').nextElementSibling.textContent}`
    : 'Jumlah melebihi batas';
}

async function printStockOpname(printWindow, id) {
  const opname = await api(`/api/stock-opnames/${encodeURIComponent(id)}`);
  const rows = opname.items.map((item, index) => {
    const difference = opnameDifference(item);
    const counted = ['besar', 'tengah', 'kecil'].map((level) => item[`counted_${level}`] === null
      ? '—' : `${escapeHtml(item[`counted_${level}`])} ${escapeHtml(item[`satuan_${level}`])}`).join(' · ');
    return `<tr><td>${index + 1}</td><td>${escapeHtml(item.sku)}<br>${escapeHtml(item.product_name)}</td>
      <td>${escapeHtml(item.system_besar)} ${escapeHtml(item.satuan_besar)} · ${escapeHtml(item.system_tengah)} ${escapeHtml(item.satuan_tengah)} · ${escapeHtml(item.system_kecil)} ${escapeHtml(item.satuan_kecil)}<br>Total ${escapeHtml(item.system_small)} ${escapeHtml(item.satuan_kecil)}</td>
      <td>${counted}</td><td>${difference === null ? '—' : `${escapeHtml(difference)} ${escapeHtml(item.satuan_kecil)}`}</td></tr>`;
  }).join('');
  printWindow.document.open();
  printWindow.document.write(`<!doctype html><html lang="id"><head><meta charset="utf-8"><title>Stock Opname ${escapeHtml(opname.reference)}</title>
    <style>@page { size: A4; margin: 12mm; } body { font: 11px Arial, sans-serif; color: #1c2924; } h1 { font-size: 19px; } table { width: 100%; border-collapse: collapse; } th, td { padding: 6px; border: 1px solid #999; text-align: left; vertical-align: top; } thead { display: table-header-group; } tr, .signatures { break-inside: avoid; } .note { white-space: pre-wrap; overflow-wrap: anywhere; } .signatures { display: flex; justify-content: space-around; text-align: center; margin-top: 28px; } .signature { width: 30%; } .signature-space { height: 65px; }</style></head>
    <body><h1>Dokumen Stock Opname</h1><p><strong>${escapeHtml(opname.distributor_name)}</strong><br>Nomor: ${escapeHtml(opname.reference)}<br>Tanggal draft: ${escapeHtml(dateTime(opname.created_at))}<br>Status: ${opname.status === 'confirmed' ? `Dikonfirmasi ${escapeHtml(dateTime(opname.confirmed_at))}` : 'DRAFT — belum menyesuaikan stok'}${opname.status === 'draft' && opname.revision === 0 ? '<br>Jumlah fisik belum disimpan setelah pemeriksaan.' : ''}<br>Dibuat oleh: ${escapeHtml(opname.created_by)}${opname.confirmed_by ? `<br>Dikonfirmasi oleh: ${escapeHtml(opname.confirmed_by)}` : ''}</p>
    <p class="note">Catatan: ${escapeHtml(opname.note || '-')}</p>
    <table><thead><tr><th>No.</th><th>Produk</th><th>Stok sistem saat draft</th><th>Jumlah fisik</th><th>Selisih</th></tr></thead><tbody>${rows}</tbody></table>
    <p>Selisih = jumlah fisik dikonversi ke satuan kecil dikurangi stok sistem saat draft.</p>
    <div class="signatures">${['Dihitung oleh', 'Diperiksa oleh', 'Disetujui oleh'].map((label) => `<div class="signature">${label}<div class="signature-space"></div>(____________________)</div>`).join('')}</div></body></html>`);
  printWindow.document.close();
  printWindow.focus();
  printWindow.print();
}

const deliveryStatusLabels = { prepared: 'Disiapkan', shipped: 'Dikirim', completed: 'Selesai', cancelled: 'Dibatalkan' };
let deliverySaving = false;
let deliveryFormOpening = false;
let trackingStoreSaving = false;

function renderTrackingStores() {
  const rows = state.trackingStores.map((store) => `<tr>
    <td><strong>${escapeHtml(store.name)}</strong><br><small>${escapeHtml(store.address || '-')}</small></td>
    <td>${escapeHtml(store.phone || '-')}</td>
    <td>${escapeHtml(store.supervisor_name)}<br><small>${escapeHtml(store.supervisor_code)}</small></td>
    <td>${store.latitude === null ? 'Belum diisi' : `${escapeHtml(store.latitude)}, ${escapeHtml(store.longitude)}`}</td>
    <td>${store.visited_at ? `Dikunjungi ${escapeHtml(dateTime(store.visited_at))}` : 'Belum dikunjungi'}</td>
    <td>${store.visited_at ? '' : `<button class="button secondary small" data-action="edit-tracking-store" data-id="${escapeHtml(store.id)}">Edit</button>`}</td>
  </tr>`);
  document.getElementById('page-content').innerHTML = `${heading('Tracking Toko', 'Tugaskan customer kepada supervisor untuk audit sekali kunjungan.', '<button class="button" data-action="add-tracking-store">+ Audit Customer</button>')}
    <section class="panel">${table(['Toko', 'Telepon', 'Supervisor', 'Latitude, longitude', 'Kunjungan', 'Aksi'], rows, 'Belum ada toko yang ditugaskan.')}</section>`;
}

const routeDayNames = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];
let routeMappingSaving = false;

function renderRouteMappings() {
  const rows = state.routeMappings.map((mapping) => `<tr>
    <td><strong>${escapeHtml(mapping.customer_name)}</strong><br><small>${escapeHtml(mapping.customer_phone || '-')} · ${escapeHtml(mapping.customer_address || '-')}</small></td>
    <td>${escapeHtml(mapping.salesman_name)}<br><small>${escapeHtml(mapping.salesman_code)}${mapping.salesman_active ? '' : ' · Nonaktif'}</small></td>
    <td>${mapping.weekdays.map((day) => routeDayNames[day - 1]).join(', ')}</td>
    <td><div class="table-actions"><button class="button secondary small" data-action="edit-route-mapping" data-id="${escapeHtml(mapping.customer_id)}">Edit</button>
      <button class="button danger small" data-action="delete-route-mapping" data-id="${escapeHtml(mapping.customer_id)}">Hapus</button></div></td>
  </tr>`);
  document.getElementById('page-content').innerHTML = `${heading('Register Rute', 'Atur kunjungan FSA: satu salesman per customer dan hari kunjungan berulang. Rute harian lama tetap berlaku.', '<button class="button" data-action="add-route-mapping">+ Mapping Customer</button>')}
    <section class="panel">
      <h3>Upload mapping Excel</h3>
      <p>Unduh template, isi kode salesman dan hari (contoh: Senin, Rabu), lalu upload file .xlsx. Baris yang diisi memperbarui mapping customer yang sudah ada; baris kosong tidak menghapus mapping. Maksimal 1,5 MB dan 2.000 customer.</p>
      <form class="report-filters" data-form="route-mapping-import">
        <button class="button secondary" type="button" data-action="download-route-template">Unduh template Excel</button>
        <div class="field"><label for="route-mapping-file">File Excel (.xlsx)</label><input id="route-mapping-file" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required></div>
        <button class="button" type="submit">Upload file</button>
      </form>
    </section>
    <section class="panel">${table(['Customer', 'Salesman', 'Hari kunjungan', 'Aksi'], rows, 'Belum ada mapping customer.')}</section>`;
}

function openRouteMappingForm(mapping = null) {
  const available = state.customers.filter((customer) => !state.routeMappings.some((row) => row.customer_id === customer.id) || customer.id === mapping?.customer_id);
  const salesmen = state.salesmen.filter((salesman) => salesman.active);
  openModal(mapping ? 'Edit mapping rute' : 'Tambah mapping rute', `<form class="form-grid" data-form="route-mapping" data-id="${escapeHtml(mapping?.customer_id || '')}">
    <div class="field"><label for="mapping-customer">Customer *</label><select id="mapping-customer" name="customerId" required ${mapping ? 'disabled' : ''}>
      <option value="">Pilih customer</option>${available.map((customer) => `<option value="${escapeHtml(customer.id)}" ${customer.id === mapping?.customer_id ? 'selected' : ''}>${escapeHtml(customer.name)}${customer.phone ? ` — ${escapeHtml(customer.phone)}` : ''}</option>`).join('')}</select></div>
    <div class="field"><label for="mapping-salesman">Salesman aktif *</label><select id="mapping-salesman" name="salesmanId" required>
      <option value="">Pilih salesman</option>${salesmen.map((salesman) => `<option value="${escapeHtml(salesman.id)}" ${salesman.id === mapping?.salesman_id ? 'selected' : ''}>${escapeHtml(salesman.code)} — ${escapeHtml(salesman.name)}</option>`).join('')}</select></div>
    <fieldset><legend>Hari kunjungan *</legend>${routeDayNames.map((day, index) => `<label><input type="checkbox" name="weekdays" value="${index + 1}" ${mapping?.weekdays.includes(index + 1) ? 'checked' : ''}> ${day}</label> `).join('')}</fieldset>
    <div class="form-error" data-route-mapping-error role="alert" hidden></div>${formFooter()}
  </form>`);
}

function openTrackingStoreForm(store = null) {
  const drivers = state.drivers.filter((driver) => driver.active);
  const customers = state.customers.filter((customer) =>
    !state.trackingStores.some((row) => row.customer_id === customer.id && !row.visited_at));
  openModal(store ? 'Edit tracking toko' : 'Tambah tracking toko', `<form class="form-grid" data-form="tracking-store" data-id="${escapeHtml(store?.id || '')}">
    ${store
      ? `<div class="field"><label>Customer</label><input value="${escapeHtml(store.name)}" disabled></div>`
      : `<div class="field"><label for="tracking-customer">Customer *</label><select id="tracking-customer" name="customerId" required>
        <option value="">Pilih customer</option>${customers.map((customer) => `<option value="${escapeHtml(customer.id)}">${escapeHtml(customer.name)}${customer.phone ? ` — ${escapeHtml(customer.phone)}` : ''}</option>`).join('')}</select>
        ${customers.length ? '' : '<small>Tidak ada customer yang tersedia untuk audit.</small>'}</div>`}
    <div class="field"><label for="tracking-supervisor">Supervisor aktif *</label><select id="tracking-supervisor" name="supervisorId" required><option value="">Pilih supervisor</option>
      ${drivers.map((driver) => `<option value="${escapeHtml(driver.id)}" ${driver.id === store?.supervisor_id ? 'selected' : ''}>${escapeHtml(driver.code)} — ${escapeHtml(driver.name)}</option>`).join('')}</select>
      ${drivers.length ? '' : '<small>Belum ada akun driver aktif untuk ditugaskan.</small>'}</div>
    <div class="form-error" data-tracking-error role="alert" hidden></div>${formFooter()}
  </form>`);
}

function renderDeliveries() {
  const rows = state.deliveries.map((delivery) => {
    const sales = delivery.sales.map((sale) => `<li><strong>${escapeHtml(sale.invoice_number)}</strong> — ${escapeHtml(sale.customer_name)}
      ${sale.customer_address ? `<br><small>${escapeHtml(sale.customer_address)}</small>` : ''}
      ${sale.has_return ? '<br><span class="badge warning">Ada retur</span>' : ''}
      <ul>${sale.items.map((item) => `<li>${escapeHtml(item.name)}: ${escapeHtml(item.quantity)} ${escapeHtml(item.unit || '')}${item.returned_quantity ? ` (retur ${escapeHtml(item.returned_quantity)})` : ''}</li>`).join('')}</ul></li>`).join('');
    const next = delivery.status === 'prepared' ? 'shipped' : delivery.status === 'shipped' ? 'completed' : null;
    return `<tr><td><strong>${escapeHtml(delivery.reference)}</strong><br><small>${dateTime(delivery.created_at)}</small></td>
      <td>${escapeHtml(delivery.driver_name)}<br><small>${escapeHtml(delivery.driver_code)}</small></td>
      <td><details><summary>${delivery.sales.length} penjualan</summary><ul>${sales}</ul></details></td>
      <td><span class="badge">${escapeHtml(deliveryStatusLabels[delivery.status] || delivery.status)}</span></td>
      <td><div class="table-actions">
        ${next ? `<button class="button secondary small" data-action="delivery-status" data-id="${escapeHtml(delivery.id)}" data-status="${next}">${deliveryStatusLabels[next]}</button>
          <button class="button danger small" data-action="delivery-status" data-id="${escapeHtml(delivery.id)}" data-status="cancelled">Batalkan</button>` : ''}
      </div></td></tr>`;
  });
  document.getElementById('page-content').innerHTML = `${heading('Pengiriman', 'Kelola pengiriman penjualan dan driver.', '<button class="button" data-action="add-delivery">+ Pengiriman</button>')}
    <section class="panel">${table(['Pengiriman', 'Driver', 'Penjualan dan barang', 'Status', 'Aksi'], rows, 'Belum ada pengiriman.')}</section>`;
}

function openDeliveryForm(drivers, sales) {
  const activeDrivers = drivers.filter((driver) => driver.active);
  openModal('Tambah pengiriman', `<form class="form-grid" data-form="delivery">
    <div class="field"><label for="delivery-driver">Driver *</label><select id="delivery-driver" name="driverId" required>
      <option value="">Pilih driver</option>${activeDrivers.map((driver) => `<option value="${escapeHtml(driver.id)}">${escapeHtml(driver.code)} — ${escapeHtml(driver.name)}</option>`).join('')}
    </select>${activeDrivers.length ? '' : '<small>Belum ada driver aktif.</small>'}</div>
    <fieldset class="delivery-sales"><legend>Penjualan *</legend>
      ${sales.length ? sales.map((sale) => `<label class="delivery-sale"><input type="checkbox" name="saleId" value="${escapeHtml(sale.id)}">
        <span><strong>${escapeHtml(sale.invoice_number)}</strong> — ${escapeHtml(sale.customer_name)}<br><small>${dateTime(sale.created_at)}${sale.customer_address ? ` · ${escapeHtml(sale.customer_address)}` : ''}</small></span></label>`).join('')
    : '<div class="empty">Tidak ada penjualan yang tersedia.</div>'}
    </fieldset><small class="muted">Seluruh barang dalam penjualan akan disertakan. Penjualan yang sudah diretur atau sudah dalam pengiriman tidak tersedia.</small>
    <div class="form-error" data-delivery-error role="alert" hidden></div>${formFooter()}
  </form>`, true);
}

function renderSalesmen() {
  const rows = state.salesmen.map((salesman) => `<tr>
    <td>${salesman.image_url ? `<img class="product-photo" src="${escapeHtml(salesman.image_url)}" alt="Foto ${escapeHtml(salesman.name)}" loading="lazy">` : '<div class="product-photo-placeholder" aria-label="Tidak ada foto">—</div>'}</td>
    <td>${escapeHtml(salesman.code)}</td><td><strong>${escapeHtml(salesman.name)}</strong></td>
    <td>${escapeHtml(salesman.phone)}</td><td>${escapeHtml(salesman.address || '-')}</td>
    <td>${escapeHtml(salesman.license_number || '-')}</td><td>${escapeHtml(salesman.license_expires || '-')}</td>
    <td>${salesman.active ? '<span class="badge">Aktif</span>' : '<span class="badge warning">Nonaktif</span>'}</td>
    <td>${salesman.login_enabled ? 'Siap login' : 'Belum diatur'}</td>
    <td><div class="table-actions"><button class="button secondary small" data-action="edit-salesman" data-id="${escapeHtml(salesman.id)}">Edit</button>
      ${salesman.active ? `<button class="button danger small" data-action="deactivate-salesman" data-id="${escapeHtml(salesman.id)}">Nonaktifkan</button>` : ''}</div></td>
  </tr>`);
  document.getElementById('page-content').innerHTML = `${heading('Salesman', 'Kelola data salesman per distributor.', '<div class="page-heading-actions"><button class="button secondary" type="button" data-action="export-excel" data-export-resource="salesmen">Export Excel</button><button class="button" data-action="add-salesman">+ Salesman</button></div>')}
    <section class="panel">${table(['Foto', 'Kode', 'Nama', 'Telepon', 'Alamat', 'Nomor SIM', 'Berlaku SIM', 'Status', 'Akun Android', 'Aksi'], rows, 'Belum ada salesman.')}</section>`;
}

function openSalesmanForm(salesman = null, generatedCode = '') {
  openModal(`${salesman ? 'Edit' : 'Tambah'} salesman`, `
    <form class="form-grid" data-form="salesman" data-id="${escapeHtml(salesman?.id || '')}">
      <div class="field"><label for="salesman-code">Kode salesman</label><input id="salesman-code" name="code" value="${escapeHtml(salesman?.code || generatedCode)}" disabled></div>
      <div class="field"><label for="salesman-name">Nama salesman *</label><input id="salesman-name" name="name" maxlength="200" value="${escapeHtml(salesman?.name || '')}" required></div>
      <div class="field"><label for="salesman-phone">Nomor telepon *</label><input id="salesman-phone" name="phone" type="tel" maxlength="32" value="${escapeHtml(salesman?.phone || '')}" required></div>
      <div class="field"><label for="salesman-address">Alamat</label><textarea id="salesman-address" name="address" maxlength="500">${escapeHtml(salesman?.address || '')}</textarea></div>
      <div class="field"><label for="salesman-license">Nomor SIM *</label><input id="salesman-license" name="licenseNumber" maxlength="64" value="${escapeHtml(salesman?.license_number || '')}" required></div>
      <div class="field"><label for="salesman-license-expires">Masa berlaku SIM</label><input id="salesman-license-expires" name="licenseExpires" type="date" value="${escapeHtml(salesman?.license_expires || '')}"></div>
      <div class="field"><label for="salesman-password">${salesman ? 'Password baru' : 'Password aplikasi'}${salesman ? '' : ' *'}</label><input id="salesman-password" name="password" type="password" minlength="8" maxlength="72" autocomplete="new-password"${salesman ? '' : ' required'}><small>${salesman ? (salesman.login_enabled ? 'Kosongkan jika tidak ingin mengubah password.' : 'Atur password untuk mengaktifkan login Android.') : 'Minimal 8 karakter. Digunakan untuk login salesman di aplikasi Android.'}</small></div>
      <div class="field"><label for="salesman-photo">Foto salesman</label><input id="salesman-photo" type="file" accept="image/jpeg,image/png,image/webp"><small>JPG, PNG, atau WebP, maksimal 2 MB.</small></div>
      ${salesman?.image_url ? `<div><img class="product-photo" src="${escapeHtml(salesman.image_url)}" alt="Foto salesman saat ini"><label><input type="checkbox" name="removePhoto"> Hapus foto saat ini</label></div>` : ''}
      <div class="form-error" data-salesman-error role="alert" hidden></div>${formFooter()}
    </form>`);
  document.getElementById('salesman-name').focus();
}

let salesmanSaving = false;
let salesmanFormOpening = false;

function renderDrivers() {
  const rows = state.drivers.map((driver) => `
    <tr>
      <td>${driver.image_url ? `<img class="product-photo" src="${escapeHtml(driver.image_url)}" alt="Foto ${escapeHtml(driver.name)}" loading="lazy">` : '<div class="product-photo-placeholder" aria-label="Tidak ada foto">—</div>'}</td>
      <td>${escapeHtml(driver.code)}</td><td><strong>${escapeHtml(driver.name)}</strong></td>
      <td>${escapeHtml(driver.phone)}</td><td>${escapeHtml(driver.address || '-')}</td>
      <td>${escapeHtml(driver.license_number)}</td><td>${escapeHtml(driver.license_expires || '-')}</td>
      <td>${driver.active ? '<span class="badge">Aktif</span>' : '<span class="badge warning">Nonaktif</span>'}</td>
      <td>${driver.login_enabled ? 'Siap login' : 'Belum diatur'}</td>
      <td><div class="table-actions"><button class="button secondary small" data-action="edit-driver" data-id="${escapeHtml(driver.id)}">Edit</button>
        ${driver.active ? `<button class="button danger small" data-action="deactivate-driver" data-id="${escapeHtml(driver.id)}">Nonaktifkan</button>` : ''}</div></td>
    </tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('Driver', 'Kelola data driver untuk pengiriman.', '<div class="page-heading-actions"><button class="button secondary" type="button" data-action="export-excel" data-export-resource="drivers">Export Excel</button><button class="button" data-action="add-driver">+ Driver</button></div>')}
    <section class="panel">${table(['Foto', 'Kode', 'Nama', 'Telepon', 'Alamat', 'Nomor SIM', 'Berlaku SIM', 'Status', 'Akun Android', 'Aksi'], rows, 'Belum ada driver.')}</section>`;
}

function openDriverForm(driver = null, generatedCode = '') {
  openModal(`${driver ? 'Edit' : 'Tambah'} driver`, `
    <form class="form-grid" data-form="driver" data-id="${escapeHtml(driver?.id || '')}">
      <div class="field"><label for="driver-code">Kode driver</label><input id="driver-code" name="code" value="${escapeHtml(driver?.code || generatedCode)}" disabled></div>
      <div class="field"><label for="driver-name">Nama driver *</label><input id="driver-name" name="name" maxlength="200" value="${escapeHtml(driver?.name || '')}" required></div>
      <div class="field"><label for="driver-phone">Nomor telepon *</label><input id="driver-phone" name="phone" type="tel" maxlength="32" value="${escapeHtml(driver?.phone || '')}" required></div>
      <div class="field"><label for="driver-address">Alamat</label><textarea id="driver-address" name="address" maxlength="500">${escapeHtml(driver?.address || '')}</textarea></div>
      <div class="field"><label for="driver-license">Nomor SIM *</label><input id="driver-license" name="licenseNumber" maxlength="64" value="${escapeHtml(driver?.license_number || '')}" required></div>
      <div class="field"><label for="driver-license-expires">Masa berlaku SIM</label><input id="driver-license-expires" name="licenseExpires" type="date" value="${escapeHtml(driver?.license_expires || '')}"></div>
      <div class="field"><label for="driver-password">${driver ? 'Password baru' : 'Password aplikasi'}${driver ? '' : ' *'}</label><input id="driver-password" name="password" type="password" minlength="8" maxlength="72" autocomplete="new-password"${driver ? '' : ' required'}><small>${driver ? 'Kosongkan jika tidak ingin mengubah password.' : 'Minimal 8 karakter. Digunakan untuk login driver di aplikasi Android.'}</small></div>
      <div class="field"><label for="driver-photo">Foto driver</label><input id="driver-photo" type="file" accept="image/jpeg,image/png,image/webp"><small>JPG, PNG, atau WebP, maksimal 2 MB.</small></div>
      ${driver?.image_url ? `<div><img class="product-photo" src="${escapeHtml(driver.image_url)}" alt="Foto driver saat ini"><label><input type="checkbox" name="removePhoto"> Hapus foto saat ini</label></div>` : ''}
      <div class="form-error" data-driver-error role="alert" hidden></div>${formFooter()}
    </form>`);
  document.getElementById('driver-name').focus();
}

let driverSaving = false;
let driverFormOpening = false;

function renderDiscountTiers() {
  const rows = state.discountTiers.map((tier) => {
    const unit = tier[`satuan_${tier.unit_level}`];
    const subject = tier.scope === 'total' ? 'Total belanja' : `<strong>${escapeHtml(tier.product_name)}</strong>${tier.active ? '' : ' (arsip)'}<br><small>${escapeHtml(tier.sku)}</small>`;
    const minimum = tier.scope === 'total' ? money(tier.minimum_amount) : `${escapeHtml(tier.minimum_quantity)} ${escapeHtml(unit)}`;
    const discount = tier.discount_amount == null ? `${escapeHtml(tier.discount_percent)}%` : `${money(tier.discount_amount)}${tier.scope === 'product' ? ` / ${escapeHtml(tier.minimum_quantity)} ${escapeHtml(unit)}` : ''}`;
    return `<tr><td>${subject}</td>
      <td>${minimum}</td><td>${discount}</td><td>${escapeHtml(tier.start_date || 'Tanpa batas')} – ${escapeHtml(tier.end_date || 'Tanpa batas')}</td>
      <td>${tier.active ? `<button class="button secondary small" data-action="edit-discount-tier" data-id="${escapeHtml(tier.id)}">Edit</button> ` : ''}<button class="button secondary small" data-action="delete-discount-tier" data-id="${escapeHtml(tier.id)}">Hapus</button></td></tr>`;
  });
  document.getElementById('page-content').innerHTML = `
    ${heading('Strata Diskon', 'Diskon produk dan total belanja dapat digabung; tiap jenis memakai potongan terbesar.', '<div class="page-heading-actions"><button class="button secondary" type="button" data-action="export-excel" data-export-resource="discount-tiers">Export Excel</button><button class="button" data-action="add-discount-tier">+ Strata diskon</button></div>')}
    <section class="panel">${table(['Dasar', 'Minimum pembelian', 'Diskon', 'Berlaku (WIB)', 'Aksi'], rows, 'Belum ada strata diskon.')}</section>`;
}

function openDiscountTierForm(tier = null) {
  const scope = tier?.scope || 'product';
  const product = tier?.product_id && state.products.find((item) => item.id === tier.product_id);
  if (tier && scope === 'product' && !product) {
    showNotice('Produk tidak ditemukan atau sudah diarsipkan.', true);
    return;
  }
  openModal(`${tier ? 'Edit' : 'Tambah'} strata diskon`, `
    <form class="form-grid" data-form="discount-tier" data-id="${escapeHtml(tier?.id || '')}">
      <div class="field"><label for="discount-scope">Dasar strata *</label><select id="discount-scope" name="scope" ${tier ? 'disabled' : ''}>
        <option value="product" ${scope === 'product' ? 'selected' : ''}>Produk</option><option value="total" ${scope === 'total' ? 'selected' : ''}>Total belanja</option></select></div>
      <div class="field" data-discount-product-field><label for="discount-product">Produk *</label><select id="discount-product" name="productId" ${tier ? 'disabled' : ''}>
        <option value="">Pilih produk</option>${state.products.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === tier?.product_id ? 'selected' : ''}>${escapeHtml(item.name)} (${escapeHtml(item.sku)})</option>`).join('')}</select></div>
      <div class="field" data-discount-product-field><label for="discount-unit">Satuan minimum *</label><select id="discount-unit" name="unitLevel">${product ? productUnitOptions(product, tier.unit_level) : '<option value="">Pilih produk terlebih dahulu</option>'}</select></div>
      <div class="field" data-discount-product-field><label for="discount-minimum">Minimum jumlah *</label><input id="discount-minimum" name="minimumQuantity" type="number" min="1" max="2147483647" step="1" value="${escapeHtml(tier?.minimum_quantity || 1)}"></div>
      <div class="field" data-discount-total-field><label for="discount-minimum-amount">Minimum total belanja (Rp) *</label><input id="discount-minimum-amount" name="minimumAmount" type="number" min="0.01" max="999999999999" step="0.01" value="${escapeHtml(tier?.minimum_amount || '')}"></div>
      <div class="field"><label for="discount-type">Jenis diskon *</label><select id="discount-type" name="discountType"><option value="percent" ${tier?.discount_amount == null ? 'selected' : ''}>Persen (%)</option><option value="amount" ${tier?.discount_amount != null ? 'selected' : ''}>Nominal (Rp)</option></select></div>
      <div class="field"><label for="discount-value">Nilai diskon *</label><input id="discount-value" name="discountValue" type="number" min="0.01" step="0.01" value="${escapeHtml(tier?.discount_amount ?? tier?.discount_percent ?? '')}" required><small data-discount-help>Diskon nominal berlaku untuk setiap kelipatan minimum jumlah.</small></div>
      <div class="field"><label for="discount-start">Tanggal mulai (WIB)</label><input id="discount-start" name="startDate" type="date" value="${escapeHtml(tier?.start_date || '')}"></div>
      <div class="field"><label for="discount-end">Tanggal selesai (WIB)</label><input id="discount-end" name="endDate" type="date" value="${escapeHtml(tier?.end_date || '')}"><small>Kosongkan tanggal untuk berlaku tanpa batas.</small></div>
      <div class="form-error" data-discount-error role="alert" hidden></div>${formFooter()}
    </form>`);
  updateDiscountForm();
}

function updateDiscountForm() {
  const form = document.querySelector('[data-form="discount-tier"]');
  if (!form) return;
  const productScope = form.elements.scope.value === 'product';
  for (const field of form.querySelectorAll('[data-discount-product-field], [data-discount-total-field]')) {
    const visible = field.hasAttribute(productScope ? 'data-discount-product-field' : 'data-discount-total-field');
    field.hidden = !visible;
    field.querySelector('input, select').required = visible;
  }
  form.elements.discountValue.max = form.elements.discountType.value === 'percent' ? '100' : '999999999999';
  const help = form.querySelector('[data-discount-help]');
  if (help) {
    if (!productScope) {
      help.textContent = 'Nominal diskon diterapkan pada total belanja yang memenuhi minimum.';
    } else if (form.elements.discountType.value === 'amount') {
      const product = state.products.find((row) => row.id === form.elements.productId.value);
      const level = form.elements.unitLevel.value;
      const unit = product?.[`satuan_${level}`];
      const minimumQuantity = Number(form.elements.minimumQuantity.value);
      help.textContent = unit && Number.isInteger(minimumQuantity) && minimumQuantity > 0
        ? `Nominal diskon berlaku untuk setiap kelipatan ${minimumQuantity} ${unit}.`
        : 'Pilih produk dan satuan minimum untuk melihat aturan nominal diskon.';
    } else {
      help.textContent = 'Diskon persen diterapkan pada harga setiap satuan yang dibeli.';
    }
  }
}

function renderRentalPayments(rows) {
  const date = todayWib();
  document.getElementById('page-content').innerHTML = `
    ${heading('Pembayaran Sewa', 'Unggah bukti pembayaran sewa aplikasi. Pembayaran menunggu pemeriksaan Administrator.')}
    <section class="panel"><form class="form-grid" data-form="rental-payment" data-request-id="${crypto.randomUUID()}">
      <div class="field"><label for="rental-amount">Nominal dibayar</label><input id="rental-amount" name="amount" type="number" min="0.01" max="999999999999.99" step="0.01" required></div>
      <div class="field"><label for="rental-date">Tanggal pembayaran</label><input id="rental-date" name="paymentDate" type="date" value="${date}" required></div>
      <div class="field"><label for="rental-period">Periode sewa</label><input id="rental-period" name="period" type="month" value="${date.slice(0,7)}" required></div>
      <div class="field"><label for="rental-reference">Referensi / nomor bukti transfer (unik)</label><input id="rental-reference" name="paymentReference" maxlength="100" required></div>
      <div class="field"><label for="rental-proof">Bukti pembayaran (JPG, PNG, WebP; maksimal 2 MB)</label><input id="rental-proof" name="proofPhoto" type="file" accept="image/jpeg,image/png,image/webp" required></div>
      <div class="field"><label for="rental-note">Catatan</label><textarea id="rental-note" name="note" maxlength="300"></textarea></div>
      <button class="button" type="submit">Kirim bukti pembayaran</button>
    </form></section>
    <section class="panel"><h3>Riwayat pembayaran sewa</h3>${table(['Tanggal','Periode','Nominal','Referensi','Status'],
      rows.map(row=>`<tr><td>${escapeHtml(row.payment_date)}</td><td>${escapeHtml(row.period)}</td><td>${transactionMoneyFormat.format(Number(row.amount))}</td><td>${escapeHtml(row.payment_reference)}</td><td>${row.status === 'confirmed' ? 'Dikonfirmasi' : 'Menunggu konfirmasi'}</td></tr>`))}</section>`;
}

function renderProfile(profile) {
  document.getElementById('page-content').innerHTML = `
    ${heading('Profile', 'Data distributor dan akun admin.')}
    <section class="panel">
      <form class="form-grid" data-form="profile">
        <div class="field"><label>Email admin</label><input type="email" value="${escapeHtml(profile.email)}" disabled></div>
        <div class="field"><label for="profile-name">Nama distributor</label><input id="profile-name" name="distributorName" type="text" maxlength="200" value="${escapeHtml(profile.distributorName)}" required></div>
        <div class="field"><label for="profile-owner">Nama pemilik / penanggung jawab</label><input id="profile-owner" name="owner" type="text" maxlength="200" value="${escapeHtml(profile.owner)}"></div>
        <div class="field"><label for="profile-phone">Nomor telepon</label><input id="profile-phone" name="phone" type="tel" maxlength="32" value="${escapeHtml(profile.phone)}"></div>
        <div class="field"><label for="profile-address">Alamat</label><textarea id="profile-address" name="address" maxlength="500">${escapeHtml(profile.address)}</textarea></div>
        <div class="field"><label for="profile-st-app">Status aplikasi</label><select id="profile-st-app" name="stApp"><option value="">Belum ditentukan</option><option value="trial" ${profile.stApp === 'trial' ? 'selected' : ''}>Trial</option><option value="berlangganan" ${profile.stApp === 'berlangganan' ? 'selected' : ''}>Berlangganan</option></select></div>
        <div class="field"><label for="profile-tgl-trial">Tanggal trial</label><input id="profile-tgl-trial" name="tglTrial" type="date" value="${escapeHtml(profile.tglTrial)}"></div>
        <button class="button" type="submit">Simpan profile</button>
      </form>
    </section>`;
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
        ${table(['No. invoice', 'Customer', 'Total', 'Tanggal'], data.recentSales.map((sale) => `
          <tr><td><strong>${escapeHtml(sale.invoice_number)}</strong></td><td>${escapeHtml(sale.customer_name)}</td><td>${money(sale.total)}</td><td>${dateTime(sale.created_at)}</td></tr>`), 'Belum ada transaksi penjualan.')}
      </section>
      <section class="panel">
        <div class="panel-header"><h3>Perlu restok</h3><button class="button secondary small" data-page="products">Kelola stok</button></div>
        ${table(['SKU', 'Produk', 'Stok'], data.lowStock.map((product) => `
          <tr><td>${escapeHtml(product.sku)}</td><td>${escapeHtml(product.name)}</td><td><span class="badge warning">${product.qty_besar} ${escapeHtml(product.satuan_besar)} · ${product.qty_tengah} ${escapeHtml(product.satuan_tengah)} · ${product.qty_kecil} ${escapeHtml(product.satuan_kecil)}</span></td></tr>`), 'Semua stok berada di atas batas minimum.')}
      </section>
    </div>`;
}

function renderDirectory(resource) {
  const rows = state[resource].map((record) => `
    <tr>
      <td><strong>${escapeHtml(record.name)}</strong></td>
      <td>${escapeHtml(record.phone || '-')}</td><td>${escapeHtml(record.address || '-')}</td>
      <td><button class="button secondary small" data-action="edit" data-resource="${resource}" data-id="${record.id}">Edit</button></td>
    </tr>`);
  const actions = `<div class="page-heading-actions"><button class="button secondary" type="button" data-action="import-master" data-import-resource="customers">Import Excel</button><button class="button secondary" type="button" data-action="export-customers">Export Excel</button><button class="button" data-action="add" data-resource="${resource}">+ Customer</button></div>`;
  document.getElementById('page-content').innerHTML = `
    ${heading('Customer', 'Kelola data customer.', actions)}
    <section class="panel">${table(['Nama customer', 'Telepon', 'Alamat', 'Aksi'], rows, 'Belum ada customer.')}</section>`;
}

function purchaseReceiptStatus(status) {
  if (status === 'received') return '<span class="badge">Diterima</span>';
  if (status === 'partial') return '<span class="badge warning">Sebagian diterima</span>';
  if (status === 'pending') return '<span class="badge warning">Belum diterima</span>';
  return '<span class="badge danger">Status tidak diketahui</span>';
}

function renderPurchaseReceipts(purchases, receipts, balances = []) {
  const pendingRows = purchases.map((purchase) => `
    <tr><td><strong>${escapeHtml(purchase.reference)}</strong></td><td>${escapeHtml(purchase.supplier_name)}</td>
      <td>${purchaseReceiptStatus(purchase.receipt_status)}</td><td>${dateTime(purchase.created_at)}</td>
      <td><button class="button small" data-action="receive-purchase" data-id="${escapeHtml(purchase.id)}">Terima</button></td></tr>`);
  const receiptRows = receipts.map((receipt) => `
    <tr><td>${escapeHtml(receipt.reference)}</td><td>${escapeHtml(receipt.supplier_name)}</td><td>${Number(receipt.line_count)} baris</td>
      <td>${dateTime(receipt.received_at)}</td><td><div class="table-actions"><button class="button secondary small" data-action="view-purchase-receipt" data-id="${escapeHtml(receipt.id)}">Detail</button>
        <button class="button secondary small" data-action="purchase-payment" data-id="${escapeHtml(receipt.purchase_id)}">Pembayaran</button></div></td></tr>`);
  const payableRows = balances.map((purchase) => `
    <tr><td>${escapeHtml(purchase.reference)}</td><td>${escapeHtml(purchase.supplier_name)}</td>
      <td>${transactionMoneyFormat.format(Number(purchase.total))}</td><td>${transactionMoneyFormat.format(Number(purchase.paid_amount))}</td>
      <td>${transactionMoneyFormat.format(Number(purchase.due))}</td><td>${purchaseReceiptStatus(purchase.receipt_status)}</td>
      <td><button class="button small" data-action="purchase-payment" data-id="${escapeHtml(purchase.id)}">${Number(purchase.due) > 0 ? 'Catat pembayaran' : 'Riwayat pembayaran'}</button></td></tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('Terima Barang', 'Terima barang berdasarkan pesanan pembelian; stok diperbarui saat penerimaan disimpan.')}
    <section class="panel"><div class="panel-header"><h3>Pesanan belum selesai</h3></div>${table(['Referensi', 'Supplier', 'Status', 'Tanggal', 'Aksi'], pendingRows, 'Tidak ada pesanan menunggu penerimaan.')}</section>
    <section class="panel receipt-history"><div class="panel-header"><h3>Pembayaran supplier per PO</h3></div>${table(['Referensi', 'Supplier', 'Total PO', 'Dibayar', 'Sisa hutang', 'Penerimaan', 'Aksi'], payableRows, 'Belum ada pesanan pembelian.')}</section>
    <section class="panel receipt-history"><div class="panel-header"><h3>Riwayat penerimaan</h3></div>${table(['Referensi pembelian', 'Supplier', 'Produk', 'Tanggal', 'Aksi'], receiptRows, 'Belum ada riwayat penerimaan baru.')}</section>`;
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
      <td>${sale.source === 'android' ? 'Android' : sale.source === 'admin' ? 'Input admin' : 'Tidak diketahui'}</td>
      <td>${money(sale.total)}</td><td>${money(sale.returned_total)}</td><td>${money(sale.paid_amount)}</td><td>${money(sale.refund_due)}</td>
      <td>${statusBadge(sale)}</td><td>${dateTime(sale.created_at)}</td>
      <td><div class="table-actions"><button class="button secondary small" data-action="print-sale" data-id="${escapeHtml(sale.id)}">Cetak</button><button class="button secondary small" data-action="return-sale" data-id="${escapeHtml(sale.id)}" ${sale.status === 'returned' ? 'disabled' : ''}>Retur</button></div></td></tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('Penjualan', 'Catat penjualan, pembayaran awal, dan retur barang.', '<button class="button" data-action="add" data-resource="sales">+ Penjualan</button>')}
    <section class="panel">${table(['Invoice', 'Customer', 'Asal order', 'Total', 'Retur', 'Dibayar', 'Refund perlu dibayar', 'Status', 'Tanggal', 'Aksi'], rows, 'Belum ada penjualan.')}</section>`;
}

let returnsSearch = '';

function renderReturns(data) {
  const salesRows = data.sales.map((sale) => `<tr><td><strong>${escapeHtml(sale.invoice_number)}</strong></td>
    <td>${escapeHtml(sale.customer_name)}</td><td>${dateTime(sale.created_at)}</td>
    <td><button class="button small" data-action="return-sale" data-id="${escapeHtml(sale.id)}">Retur</button></td></tr>`);
  const returnRows = data.returns.map((item) => `<tr><td>${dateTime(item.created_at)}</td><td>${escapeHtml(item.invoice_number)}</td>
    <td>${escapeHtml(item.customer_name)}</td><td>${escapeHtml(item.reason)}</td>
    <td>${item.items.map((line) => `${escapeHtml(line.product_name)}: ${escapeHtml(line.quantity)} ${escapeHtml(line.unit || '')}`).join('<br>')}</td>
    <td>${transactionMoneyFormat.format(Number(item.total))}</td></tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('Retur Penjualan', 'Pilih invoice untuk mencatat retur dari customer dan melihat riwayat.')}
    <section class="panel"><div class="panel-body"><form class="report-filters" data-form="returns-search">
      <div class="field"><label for="returns-search">Cari invoice atau customer</label><input id="returns-search" name="search" type="search" maxlength="100" value="${escapeHtml(returnsSearch)}"></div>
      <button class="button" type="submit">Cari</button></form>
      <p class="muted">Masing-masing daftar menampilkan maksimal 100 hasil terbaru. Gunakan pencarian untuk menemukan invoice lain.</p>
    </div></section>
    <section class="panel receipt-history"><div class="panel-header"><h3>Invoice yang dapat diretur</h3></div>${table(['Invoice', 'Customer', 'Tanggal penjualan', ''], salesRows, 'Tidak ada invoice yang dapat diretur.')}</section>
    <section class="panel receipt-history"><div class="panel-header"><h3>Riwayat retur</h3></div>${table(['Tanggal retur', 'Invoice', 'Customer', 'Alasan', 'Barang', 'Nilai retur'], returnRows, 'Belum ada riwayat retur.')}</section>`;
}

function renderReceivables(rows) {
  const tableRows = rows.map((sale) => `
    <tr><td><strong>${escapeHtml(sale.invoice_number)}</strong></td><td>${escapeHtml(sale.customer_name)}</td>
      <td>${money(sale.total)}</td><td>${money(sale.paid_amount)}</td><td><strong>${money(sale.due)}</strong></td>
      <td>${dateTime(sale.created_at)}</td><td><div class="table-actions"><button class="button secondary small" data-action="print-invoice" data-id="${escapeHtml(sale.id)}">Cetak</button><button class="button small" data-action="record-payment" data-id="${escapeHtml(sale.id)}" data-due="${escapeHtml(sale.due)}">Catat pembayaran</button></div></td></tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('Invoice', 'Daftar invoice yang masih memiliki saldo belum dibayar.')}
    <section class="panel">${table(['Invoice', 'Customer', 'Total', 'Dibayar', 'Sisa piutang', 'Tanggal', 'Aksi'], tableRows, 'Tidak ada piutang yang belum dibayar.')}</section>`;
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
      <article class="stat-card"><span>Pembelian</span><strong>${money(data.purchases.purchases)}</strong><small>${data.purchases.transactions} pesanan</small></article>
      <article class="stat-card"><span>Retur</span><strong>${money(data.returns.returned)}</strong><small>${data.returns.transactions} transaksi</small></article>
    </div>
    <section class="panel"><div class="panel-header"><h3>Produk terlaris</h3></div>${table(['Produk', 'Qty bersih', 'Penjualan'], topRows, 'Belum ada penjualan pada periode ini.')}</section>`;
}

function financialReportConfig(page) {
  const configs = {
    'sales-report': {
      type: 'sales',
      title: 'Laporan Penjualan',
      description: 'Ringkasan faktur, retur, pembayaran, dan sisa piutang pada periode transaksi.',
      headers: ['Tanggal', 'No. faktur', 'Customer', 'Penjualan', 'Retur', 'Dibayar', 'Sisa piutang', 'Status', 'Sumber'],
      row: (item) => `<tr><td>${escapeHtml(item.date)}</td><td>${escapeHtml(item.invoice_number)}</td><td>${escapeHtml(item.customer_name)}</td>
        <td>${money(item.total)}</td><td>${money(item.returned_total)}</td><td>${money(item.paid_amount)}</td><td>${money(item.due)}</td>
        <td>${escapeHtml(item.status)}</td><td>${escapeHtml(item.source)}</td></tr>`,
      empty: 'Belum ada transaksi penjualan pada periode ini.'
    },
    'receivables-report': {
      type: 'receivables',
      title: 'Laporan Piutang',
      description: 'Daftar faktur dengan saldo belum tertagih, difilter berdasarkan tanggal penjualan.',
      headers: ['Tanggal', 'No. faktur', 'Customer', 'Penjualan', 'Retur', 'Dibayar', 'Sisa piutang'],
      row: (item) => `<tr><td>${escapeHtml(item.date)}</td><td>${escapeHtml(item.invoice_number)}</td><td>${escapeHtml(item.customer_name)}</td>
        <td>${money(item.total)}</td><td>${money(item.returned_total)}</td><td>${money(item.paid_amount)}</td><td>${money(item.due)}</td></tr>`,
      empty: 'Tidak ada piutang pada periode ini.'
    },
    'payables-report': {
      type: 'payables',
      title: 'Laporan Hutang',
      description: 'Saldo hutang terkini setelah pembayaran, difilter berdasarkan tanggal pesanan pembelian.',
      headers: ['Tanggal PO', 'No. PO', 'Supplier', 'Total PO', 'Penerimaan barang', 'Dibayar', 'Saldo hutang'],
      row: (item) => `<tr><td>${escapeHtml(item.date)}</td><td>${escapeHtml(item.reference)}</td><td>${escapeHtml(item.supplier_name)}</td>
        <td>${transactionMoneyFormat.format(Number(item.total))}</td><td>${escapeHtml(item.receipt_status)}</td><td>${transactionMoneyFormat.format(Number(item.paid_amount))}</td><td>${transactionMoneyFormat.format(Number(item.debt))}</td></tr>`,
      empty: 'Belum ada pesanan pembelian pada periode ini.',
      note: 'Saldo hutang = total PO dikurangi pembayaran yang dicatat di Terima Barang. Pembayaran lama yang belum dicatat tetap dianggap belum dibayar; saldo bukan posisi historis pada akhir periode.'
    }
  };
  return configs[page];
}

async function loadFinancialReport(config, from, to) {
  const results = document.getElementById('financial-report-results');
  results.innerHTML = '<div class="empty">Memuat laporan...</div>';
  const query = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  const data = await api(`/api/reports/${config.type}?${query}`);
  results.innerHTML = table(config.headers, data.rows.map(config.row), config.empty);
}

async function renderFinancialReport(page) {
  const config = financialReportConfig(page);
  const to = new Date().toISOString().slice(0, 10);
  const from = `${to.slice(0, 8)}01`;
  document.getElementById('page-content').innerHTML = `
    ${heading(config.title, config.description, `<div class="page-heading-actions"><button class="button secondary" type="button" data-action="financial-report-export" data-report="${config.type}">Export Excel</button></div>`)}
    <section class="panel"><div class="panel-body">
      <form class="report-filters" data-form="financial-report" data-report="${config.type}">
        <div class="field"><label for="financial-report-from">Dari tanggal</label><input id="financial-report-from" name="from" type="date" value="${from}" required></div>
        <div class="field"><label for="financial-report-to">Sampai tanggal</label><input id="financial-report-to" name="to" type="date" value="${to}" required></div>
        <button class="button" type="submit">Tampilkan</button>
      </form>
      ${config.note ? `<p class="report-disclaimer">${escapeHtml(config.note)}</p>` : ''}
      <div id="financial-report-results"></div>
    </div></section>`;
  await loadFinancialReport(config, from, to);
}

let expenseEntries = [];

function renderExpenseTypes() {
  const rows = state.expenseTypes.map((type) => `<tr><td>${escapeHtml(type.name)}</td><td><div class="table-actions">
    <button class="button secondary small" data-action="edit-expense-type" data-id="${escapeHtml(type.id)}">Edit</button>
    <button class="button secondary small" data-action="delete-expense-type" data-id="${escapeHtml(type.id)}">Hapus</button>
  </div></td></tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('Master Biaya', 'Kelola jenis biaya untuk pencatatan biaya operasional.', '<div class="page-heading-actions"><button class="button secondary" type="button" data-action="export-excel" data-export-resource="expense-types">Export Excel</button><button class="button" data-action="add-expense-type">Tambah jenis biaya</button></div>')}
    <section class="panel">${table(['Jenis biaya', ''], rows, 'Belum ada jenis biaya.')}</section>`;
}

function openExpenseTypeForm(type = null) {
  openModal(type ? 'Edit jenis biaya' : 'Tambah jenis biaya', `
    <form class="form-grid" data-form="expense-type" ${type ? `data-id="${escapeHtml(type.id)}"` : ''}>
      <div class="form-error" data-expense-type-error role="alert" hidden></div>
      <div class="field"><label for="expense-type-name">Nama jenis biaya</label><input id="expense-type-name" name="name" type="text" maxlength="100" value="${escapeHtml(type?.name || '')}" required></div>
      ${formFooter('Simpan jenis biaya')}
    </form>`);
}

async function renderProfitLoss() {
  const to = new Date().toISOString().slice(0, 10);
  const from = `${to.slice(0, 8)}01`;
  document.getElementById('page-content').innerHTML = `
    ${heading('Laporan rugi laba', 'Penjualan dan retur dicatat pada tanggal transaksi; biaya berdasarkan tanggal biaya.')}
    <section class="panel"><div class="panel-body">
      <form class="report-filters" data-form="profit-loss">
        <div class="field"><label for="profit-from">Dari tanggal</label><input id="profit-from" name="from" type="date" value="${from}" required></div>
        <div class="field"><label for="profit-to">Sampai tanggal</label><input id="profit-to" name="to" type="date" value="${to}" required></div>
        <button class="button" type="submit">Tampilkan</button>
        <button class="button secondary" type="button" data-action="profit-loss-print">Cetak</button>
        <button class="button secondary" type="button" data-action="profit-loss-pdf">PDF</button>
        <button class="button secondary" type="button" data-action="profit-loss-export" data-format="xlsx">Excel</button>
        <button class="button secondary" type="button" data-action="profit-loss-export" data-format="csv">CSV</button>
      </form>
      <div id="profit-results" class="empty">Memuat laporan...</div>
    </div></section>`;
  await refreshProfitLoss();
}

function requireProfitAverages(report) {
  if (!Number.isSafeInteger(report.active_days)
    || !Object.hasOwn(report, 'average_sales_per_day')
    || !Object.hasOwn(report, 'average_net_profit_per_day')) {
    throw new Error('Backend belum mendukung rata-rata harian. Perbarui dan mulai ulang backend WS Distribusi.');
  }
}

async function refreshProfitLoss() {
  const form = document.querySelector('[data-form="profit-loss"]');
  const query = `from=${encodeURIComponent(form.elements.from.value)}&to=${encodeURIComponent(form.elements.to.value)}`;
  document.getElementById('profit-results').textContent = 'Memuat laporan...';
  const [report, expenses] = await Promise.all([api(`/api/reports/profit-loss?${query}`), api(`/api/expenses?${query}`)]);
  requireProfitAverages(report);
  const amount = (value) => value === null ? 'Tidak tersedia' : transactionMoneyFormat.format(Number(value));
  const rows = expenses.map((item) => `<tr><td>${escapeHtml(item.expense_date)}</td><td>${escapeHtml(item.expense_type_name || 'Belum dipilih')}</td><td>${escapeHtml(item.description || '-')}</td><td>${amount(item.amount)}</td></tr>`);
  const daily = Array.isArray(report.daily) ? report.daily : [];
  const dailyRows = daily.map((item) => `
    <tr>
      <td>${escapeHtml(item.date)}</td>
      <td>${amount(item.sales)}</td>
      <td>${amount(item.returns)}</td>
      <td>${amount(item.net_sales)}</td>
      <td>${amount(item.cost_of_sales)}</td>
      <td>${amount(item.gross_profit)}</td>
      <td>${amount(item.expenses)}</td>
      <td>${amount(item.net_profit)}</td>
    </tr>`);
  const trendValues = daily.map((item) => Number(item.net_profit) || 0);
  let trendChart = '<div class="empty">Belum ada data tren pada periode ini.</div>';
  if (trendValues.length) {
    const chartWidth = 900;
    const chartHeight = 260;
    const left = 42;
    const right = 18;
    const top = 24;
    const bottom = 42;
    const plotWidth = chartWidth - left - right;
    const plotHeight = chartHeight - top - bottom;
    const rawMin = Math.min(0, ...trendValues);
    const rawMax = Math.max(0, ...trendValues);
    const range = rawMax - rawMin || 1;
    const scaleX = (index) => trendValues.length === 1 ? left + plotWidth / 2 : left + (index * plotWidth / (trendValues.length - 1));
    const scaleY = (value) => top + ((rawMax - value) / range) * plotHeight;
    const points = trendValues.map((value, index) => `${scaleX(index)},${scaleY(value)}`).join(' ');
    const maxLabels = trendValues.length > 10 ? 10 : trendValues.length;
    const labelIndexes = new Set(Array.from({ length: maxLabels }, (_, index) =>
      Math.round(index * (trendValues.length - 1) / Math.max(1, maxLabels - 1))));
    const grid = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
      const y = top + ratio * plotHeight;
      const value = rawMax - ratio * range;
      return `<line x1="${left}" y1="${y}" x2="${chartWidth - right}" y2="${y}" class="profit-chart-grid"></line>
        <text x="${left - 8}" y="${y + 4}" text-anchor="end" class="profit-chart-axis">${value === 0 ? '0' : transactionMoneyFormat.format(value)}</text>`;
    }).join('');
    const labels = daily.map((item, index) => labelIndexes.has(index)
      ? `<text x="${scaleX(index)}" y="${chartHeight - 12}" text-anchor="middle" class="profit-chart-axis">${escapeHtml(item.date.slice(8, 10) + '/' + item.date.slice(5, 7))}</text>`
      : '').join('');
    const circles = trendValues.map((value, index) =>
      `<circle cx="${scaleX(index)}" cy="${scaleY(value)}" r="4" class="profit-chart-point">
        <title>${escapeHtml(daily[index].date)}: ${amount(value)}</title>
      </circle>`).join('');
    trendChart = `
      <div class="profit-chart-wrap">
        <svg class="profit-chart" viewBox="0 0 ${chartWidth} ${chartHeight}" role="img" aria-label="Tren laba atau rugi bersih per hari">
          ${grid}
          <polyline points="${points}" class="profit-chart-line"></polyline>
          ${circles}
          ${labels}
        </svg>
      </div>`;
  }
  document.getElementById('profit-results').innerHTML = `
    <div class="cards profit-summary">
      <article class="stat-card"><span>Penjualan</span><strong>${amount(report.sales)}</strong></article>
      <article class="stat-card"><span>Retur penjualan</span><strong>${amount(report.returns)}</strong></article>
      <article class="stat-card"><span>Penjualan bersih</span><strong>${amount(report.net_sales)}</strong></article>
      <article class="stat-card"><span>HPP bersih</span><strong>${amount(report.cost_of_sales)}</strong></article>
      <article class="stat-card"><span>Laba kotor</span><strong>${amount(report.gross_profit)}</strong></article>
      <article class="stat-card"><span>Biaya operasional</span><strong>${amount(report.expenses)}</strong></article>
      <article class="stat-card"><span>Laba / rugi bersih</span><strong>${amount(report.net_profit)}</strong></article>
      <article class="stat-card"><span>Rata-rata penjualan / hari aktif</span><strong>${amount(report.average_sales_per_day)}</strong><small>${escapeHtml(report.active_days)} hari aktif</small></article>
      <article class="stat-card"><span>Rata-rata laba / rugi bersih / hari aktif</span><strong>${amount(report.average_net_profit_per_day)}</strong><small>${escapeHtml(report.active_days)} hari aktif</small></article>
    </div>
    <section class="panel profit-trend"><div class="panel-header"><h3>Tren laba / rugi bersih per hari</h3></div>
      <div class="panel-body">${trendChart}</div>
    </section>
    <section class="panel profit-daily"><div class="panel-header"><h3>Rugi laba per hari</h3></div>
      ${table(['Tanggal', 'Penjualan', 'Retur', 'Penjualan bersih', 'HPP bersih', 'Laba kotor', 'Biaya operasional', 'Laba / rugi bersih'], dailyRows, 'Belum ada data pada periode ini.')}
    </section>
    <section class="panel"><div class="panel-header"><h3>Biaya operasional</h3></div>
      ${table(['Tanggal bayar', 'Jenis biaya', 'Keterangan', 'Nominal'], rows, 'Belum ada biaya pada periode ini.')}
    </section>`;
}

async function renderExpenses() {
  const to = new Date().toISOString().slice(0, 10);
  const from = `${to.slice(0, 8)}01`;
  document.getElementById('page-content').innerHTML = `
    ${heading('Pencatatan Biaya', 'Catat dan kelola pembayaran biaya operasional.', '<button class="button" data-action="add-expense" disabled>Tambah biaya</button>')}
    <section class="panel"><div class="panel-body">
      <form class="report-filters" data-form="expense-filter">
        <div class="field"><label for="expense-from">Dari tanggal</label><input id="expense-from" name="from" type="date" value="${from}" required></div>
        <div class="field"><label for="expense-to">Sampai tanggal</label><input id="expense-to" name="to" type="date" value="${to}" required></div>
        <button class="button" type="submit">Tampilkan</button>
      </form>
      <div id="expense-results" class="empty">Memuat biaya...</div>
    </div></section>`;
  await refreshExpenses();
}

async function refreshExpenses() {
  const form = document.querySelector('[data-form="expense-filter"]');
  const query = `from=${encodeURIComponent(form.elements.from.value)}&to=${encodeURIComponent(form.elements.to.value)}`;
  expenseEntries = [];
  document.getElementById('expense-results').textContent = 'Memuat biaya...';
  let expenses;
  let types;
  try {
    [expenses, types] = await Promise.all([api(`/api/expenses?${query}`), api('/api/expense-types')]);
  } catch (error) {
    document.getElementById('expense-results').textContent = 'Biaya gagal dimuat. Periksa periode dan coba lagi.';
    throw error;
  }
  expenseEntries = expenses;
  state.expenseTypes = types;
  const rows = expenses.map((item) => `<tr><td>${escapeHtml(item.expense_date)}</td><td>${escapeHtml(item.expense_type_name || 'Belum dipilih')}</td>
    <td>${escapeHtml(item.description || '-')}</td><td>${transactionMoneyFormat.format(Number(item.amount))}</td>
    <td><div class="table-actions"><button class="button secondary small" data-action="edit-expense" data-id="${escapeHtml(item.id)}">Edit</button>
    <button class="button secondary small" data-action="delete-expense" data-id="${escapeHtml(item.id)}">Hapus</button></div></td></tr>`);
  document.getElementById('expense-results').innerHTML = table(['Tanggal bayar', 'Jenis biaya', 'Keterangan', 'Nominal', ''], rows, 'Belum ada biaya pada periode ini.');
  document.querySelector('[data-action="add-expense"]').disabled = false;
}

function openExpenseForm(expense = null) {
  const today = new Date().toISOString().slice(0, 10);
  openModal(expense ? 'Edit biaya operasional' : 'Tambah biaya operasional', `
    <form class="form-grid" data-form="expense" ${expense ? `data-id="${escapeHtml(expense.id)}"` : ''}>
      <div class="form-error" data-expense-error role="alert" hidden></div>
      <div class="field"><label for="expense-date">Tanggal bayar</label><input id="expense-date" name="expenseDate" type="date" value="${escapeHtml(expense?.expense_date || today)}" required></div>
      <div class="field"><label for="expense-type">Jenis biaya</label><select id="expense-type" name="expenseTypeId" required>
        <option value="">Pilih jenis biaya</option>${state.expenseTypes.map((type) => `<option value="${escapeHtml(type.id)}"${expense?.expense_type_id === type.id ? ' selected' : ''}>${escapeHtml(type.name)}</option>`).join('')}
      </select>${state.expenseTypes.length ? '' : '<small>Tambahkan jenis biaya di menu Master Biaya terlebih dahulu.</small>'}</div>
      <div class="field"><label for="expense-description">Keterangan (opsional)</label><input id="expense-description" name="description" type="text" maxlength="200" value="${escapeHtml(expense?.description || '')}"></div>
      <div class="field"><label for="expense-amount">Nominal</label><input id="expense-amount" name="amount" type="number" min="0.01" max="999999999999" step="0.01" value="${escapeHtml(expense?.amount || '')}" required></div>
      ${formFooter('Simpan biaya')}
    </form>`);
}

function openModal(title, body, wide = false) {
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-content').innerHTML = body;
  document.getElementById('modal-backdrop').classList.toggle('product-modal', wide);
  document.getElementById('modal-backdrop').classList.toggle('purchase-modal', false);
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

const masterImportTitles = { products:'Product', customers:'Customer', suppliers:'Supplier' };
let masterImportSaving = false;

function openMasterImport(resource) {
  if (!Object.hasOwn(masterImportTitles, resource)) throw new Error('Jenis import tidak valid.');
  const title = masterImportTitles[resource];
  openModal(`Import ${title}`, `<form class="form-grid" data-form="master-import" data-resource="${resource}">
    <p>Unduh template, isi sheet ${title}, lalu unggah file .xlsx maksimal 1,5 MB dan 2.000 baris. Jangan mengubah judul atau urutan kolom. Angka harus berupa nilai polos, bukan rumus.</p>
    <p>${resource === 'customers'
      ? 'Hanya menambah data Customer baru. Nama Customer boleh sama dan baris duplikat tetap diimport. Baris tidak valid membatalkan seluruh file. Data lama tidak ditimpa.'
      : `Hanya menambah data baru. Duplikat ${resource === 'products' ? 'SKU atau nama Product' : `nama ${title}`} (abaikan kapital dan spasi tepi) atau baris tidak valid membatalkan seluruh file. Data lama tidak ditimpa.`}</p>
    ${resource === 'products' ? '<p>Stok awal selalu nol. SKU kosong dibuat otomatis. Ketiga satuan wajib diisi; Nama Supplier opsional dan harus cocok dengan data supplier.</p>' : ''}
    ${resource === 'customers' ? '<p>Nama Customer wajib. Penugasan salesman diatur terpisah melalui Register Rute.</p>' : ''}
    <button class="button secondary" type="button" data-action="download-master-template" data-import-resource="${resource}">Unduh template Excel</button>
    <div class="field"><label for="master-import-file">File Excel (.xlsx)</label><input id="master-import-file" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required></div>
    <div class="form-error" data-master-import-error role="alert" hidden></div>${formFooter('Import')}
  </form>`);
}

function openEntityForm(resource, record = null) {
  if (resource === 'suppliers') {
    openSupplierForm(record);
    return;
  }
  const editing = Boolean(record?.id);
  const fields = `
      <div class="field"><label>Nama</label><input name="name" maxlength="200" value="${escapeHtml(record?.name || '')}" required></div>
      <div class="field"><label>Telepon</label><input name="phone" maxlength="32" value="${escapeHtml(record?.phone || '')}"></div>
      <div class="field"><label>Alamat</label><textarea name="address" maxlength="500">${escapeHtml(record?.address || '')}</textarea></div>
      <div class="field"><label>Latitude</label><input name="latitude" type="number" step="any" min="-90" max="90" value="${escapeHtml(record?.latitude ?? '')}"></div>
      <div class="field"><label>Longitude</label><input name="longitude" type="number" step="any" min="-180" max="180" value="${escapeHtml(record?.longitude ?? '')}"><small>Isi kedua koordinat untuk menampilkan toko di peta.</small></div>`;
  const title = `${editing ? 'Edit' : 'Tambah'} customer`;
  openModal(title, `<form class="form-grid" data-form="directory" data-resource="${resource}" data-id="${record?.id || ''}">${fields}${formFooter()}</form>`);
}

function productUnitOptions(product, selectedLevel = 'kecil') {
  const units = [
    { level: 'besar', label: product.satuan_besar },
    { level: 'tengah', label: product.satuan_tengah },
    { level: 'kecil', label: product.satuan_kecil }
  ];
  return units.map((unit) => `
    <option value="${unit.level}" ${unit.level === selectedLevel ? 'selected' : ''}>${escapeHtml(unit.label)}</option>`).join('');
}

function saleStockText(product) {
  const fields = ['qty_besar', 'qty_tengah', 'qty_kecil', 'satuan_besar', 'satuan_tengah', 'satuan_kecil', 'stock_small'];
  if (fields.some((field) => product[field] === null || product[field] === undefined)) return 'Stok tidak tersedia';
  return `Stok saat dibuka: ${product.qty_besar} ${product.satuan_besar} · ${product.qty_tengah} ${product.satuan_tengah} · ${product.qty_kecil} ${product.satuan_kecil} (total ${product.stock_small} ${product.satuan_kecil})`;
}

function renderTransactionCatalog(kind, selectedCategory, priceField) {
  const categories = [...new Set(state.products.map((product) => (product.category || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  document.getElementById(`${kind}-categories`).innerHTML = ['', ...categories].map((category) => {
    const count = category ? state.products.filter((product) => (product.category || '').trim() === category).length : state.products.length;
    return `<button type="button" class="purchase-category ${selectedCategory === category ? 'active' : ''}" data-action="${kind}-category" data-category="${escapeHtml(category)}" aria-pressed="${selectedCategory === category}"><strong>${escapeHtml(category || 'Semua item')}</strong><small>${count} item</small></button>`;
  }).join('');
  const term = document.getElementById(`${kind}-search`).value.trim().toLowerCase();
  const products = state.products.filter((product) => (!selectedCategory || (product.category || '').trim() === selectedCategory)
    && `${product.name} ${product.sku} ${product.category || ''}`.toLowerCase().includes(term));
  document.getElementById(`${kind}-catalog`).innerHTML = products.length ? products.map((product) => {
    const saleCents = kind === 'sale' ? saleUnitPriceCents(product, 'kecil') : null;
    const price = kind === 'sale'
      ? saleCents === null ? 'Harga tidak valid' : transactionMoneyFormat.format(saleCents / 100)
      : transactionMoneyFormat.format(Number(product[priceField]));
    const stock = kind === 'sale' ? saleStockText(product) : '';
    return `<button class="purchase-product" type="button" data-action="${kind}-select" data-id="${escapeHtml(product.id)}" aria-label="Pilih ${escapeHtml(product.name)}${stock ? `, ${escapeHtml(stock)}` : ''}">
      <span class="purchase-product-image">${product.image_url ? `<img src="${escapeHtml(product.image_url)}" alt="">` : '<span>Tidak ada foto</span>'}</span>
      <span class="purchase-product-info"><strong>${escapeHtml(product.name)}</strong><small>${escapeHtml(product.sku)}</small><b>${price} / ${escapeHtml(product.satuan_kecil)}</b>${stock ? `<small class="sale-stock">${escapeHtml(stock)}</small>` : ''}</span>
    </button>`;
  }).join('') : '<div class="empty">Produk tidak ditemukan.</div>';
}

function renderTransactionCart(kind, items, priceLabel, renderPrice) {
  const cart = document.getElementById(`${kind}-cart`);
  const { scrollTop, scrollLeft } = cart;
  const rows = items.map((item, index) => {
    const product = state.products.find((row) => row.id === item.productId);
    return `<tr>
      <td class="purchase-cart-product"><strong>${escapeHtml(product.name)}</strong><small>SKU ${escapeHtml(product.sku)}</small></td>
      <td><select aria-label="Satuan ${escapeHtml(product.name)}" data-${kind}-unit data-index="${index}">${productUnitOptions(product, item.unitLevel)}</select></td>
      <td><input aria-label="Jumlah ${escapeHtml(product.name)}" data-${kind}-quantity data-index="${index}" type="number" min="1" max="2147483647" step="1" value="${escapeHtml(item.quantity)}" required></td>
      <td>${renderPrice(item, product, index)}</td>
      <td><button type="button" class="text-button purchase-cart-remove" data-action="${kind}-remove" data-index="${index}" aria-label="Hapus ${escapeHtml(product.name)}">×</button></td>
    </tr>`;
  }).join('');
  cart.innerHTML = `<table class="purchase-cart-table" aria-label="Daftar barang ${kind === 'purchase' ? 'pesanan' : 'penjualan'}">
    <colgroup><col><col class="purchase-cart-unit"><col class="purchase-cart-quantity"><col class="purchase-cart-cost"><col class="purchase-cart-action"></colgroup>
    <thead><tr><th scope="col">Produk</th><th scope="col">Satuan</th><th scope="col">Jumlah</th><th scope="col">${escapeHtml(priceLabel)}</th><th scope="col" aria-label="Aksi"></th></tr></thead>
    <tbody>${rows || `<tr><td class="purchase-cart-empty" colspan="5">Pilih produk dari katalog untuk memulai ${kind === 'purchase' ? 'PO' : 'penjualan'}.</td></tr>`}</tbody>
  </table>`;
  cart.scrollTop = scrollTop;
  cart.scrollLeft = scrollLeft;
}

async function openPurchaseReceiptForm(id) {
  const items = await api(`/api/purchases/${encodeURIComponent(id)}/items`);
  const pending = items.filter((item) => item.quantity > item.received_quantity);
  if (!pending.length) throw new Error('Pesanan ini sudah diterima seluruhnya.');
  const rows = pending.map((item) => {
    const remaining = item.quantity - item.received_quantity;
    return `<tr><td>${escapeHtml(item.product_name)}</td><td>${escapeHtml(item.uom_label)}</td><td>${item.quantity}</td>
      <td>${item.received_quantity}</td><td>${remaining}</td><td><input class="receipt-quantity" aria-label="Jumlah diterima ${escapeHtml(item.product_name)}" data-receipt-quantity data-item-id="${escapeHtml(item.id)}" type="number" min="0" max="${remaining}" step="1" value="0" required></td></tr>`;
  });
  openModal('Terima barang', `
    <form class="form-grid" data-form="purchase-receipt" data-id="${escapeHtml(id)}">
      <p class="muted">Masukkan jumlah yang diterima sekarang. Barang lain dapat diterima kemudian.</p>
      ${table(['Produk', 'Satuan', 'Dipesan', 'Diterima', 'Sisa', 'Terima sekarang'], rows)}
      <div class="form-error" data-receipt-error role="alert" hidden></div>
      ${formFooter('Simpan penerimaan')}
    </form>`, true);
}

async function openPurchaseReceiptDetails(id) {
  const items = await api(`/api/purchase-receipts/${encodeURIComponent(id)}/items`);
  const rows = items.map((item) => `<tr><td>${escapeHtml(item.product_name)}</td><td>${escapeHtml(item.quantity)} ${escapeHtml(item.uom_label)}</td><td>${money(item.unit_cost)}</td></tr>`);
  openModal('Detail penerimaan', `${table(['Produk', 'Jumlah', 'Harga beli / satuan'], rows, 'Tidak ada rincian penerimaan.')}<div class="modal-footer"><button type="button" class="button secondary" data-action="close-modal">Tutup</button></div>`);
}

async function openPurchasePaymentForm(id) {
  const purchase = await api(`/api/purchases/${encodeURIComponent(id)}/payments`);
  const paymentRows = purchase.payments.map((payment) => `<tr><td>${escapeHtml(payment.payment_date)}</td>
    <td>${transactionMoneyFormat.format(Number(payment.amount))}</td><td>${escapeHtml(payment.note || '-')}</td></tr>`);
  openModal('Pembayaran hutang supplier', `
    <p><strong>${escapeHtml(purchase.reference)}</strong> &mdash; ${escapeHtml(purchase.supplier_name)}</p>
    <p>Total PO: ${transactionMoneyFormat.format(Number(purchase.total))}<br>
      Dibayar: ${transactionMoneyFormat.format(Number(purchase.paid_amount))}<br>
      <strong>Sisa hutang: ${transactionMoneyFormat.format(Number(purchase.due))}</strong></p>
    ${Number(purchase.due) > 0 ? `<form class="form-grid" data-form="purchase-payment" data-id="${escapeHtml(purchase.id)}">
      <div class="form-error" data-purchase-payment-error role="alert" hidden></div>
      <div class="field"><label for="purchase-payment-date">Tanggal pembayaran</label><input id="purchase-payment-date" name="paymentDate" type="date" value="${todayWib()}" required></div>
      <div class="field"><label for="purchase-payment-amount">Nominal pembayaran (Rp)</label><input id="purchase-payment-amount" name="amount" type="number" min="0.01" max="${escapeHtml(purchase.due)}" step="0.01" required></div>
      <div class="field"><label for="purchase-payment-note">Catatan (opsional)</label><input id="purchase-payment-note" name="note" maxlength="300"></div>
      ${formFooter('Simpan pembayaran')}
    </form>` : '<p class="badge">Lunas</p>'}
    <h3>Riwayat pembayaran</h3>${table(['Tanggal', 'Nominal', 'Catatan'], paymentRows, 'Belum ada pembayaran dicatat.')}`);
}

let saleItems = [];
let saleCategory = '';
let saleSaving = false;

function openSaleForm() {
  if (!state.products.length) {
    showNotice('Tambahkan produk sebelum mencatat penjualan.', true);
    return;
  }
  saleItems = [];
  saleCategory = '';
  openModal('Catat penjualan', `
    <p class="purchase-caption">Pilih produk untuk transaksi penjualan. Stok ditampilkan saat formulir dibuka dan diperiksa kembali saat disimpan.</p>
    <form class="purchase-form" data-form="sale">
      <div class="purchase-layout">
        <section class="purchase-catalog" aria-label="Katalog produk">
          <div class="purchase-details">
            <div class="field"><label for="sale-customer">Customer *</label><select id="sale-customer" name="customerId" required><option value="">Pilih customer</option>${state.customers.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join('')}</select></div>
            <div class="field"><label for="sale-paid">Pembayaran awal (Rp)</label><input id="sale-paid" name="paidAmount" type="number" min="0" max="999999999999" step="0.01" value="0" required></div>
          </div>
          <div class="purchase-catalog-heading"><div><h3>Daftar produk</h3><small>Pilih item untuk ditambahkan ke penjualan</small></div>
            <input id="sale-search" type="search" placeholder="Cari produk atau SKU..." aria-label="Cari produk atau SKU" autocomplete="off"></div>
          <div id="sale-categories" class="purchase-categories"></div>
          <div id="sale-catalog" class="purchase-catalog-grid"></div>
        </section>
        <section class="purchase-checkout" aria-label="Rincian penjualan">
          <div class="purchase-cart-heading"><strong>Daftar penjualan</strong><span id="sale-count">0 unit</span></div>
          <div id="sale-cart" class="purchase-cart" role="region" aria-label="Barang penjualan" tabindex="0"></div>
          <div class="form-error" data-sale-error role="alert" hidden></div>
          <div class="purchase-summary"><div><span>Diskon total belanja</span><span id="sale-order-discount">Rp0</span></div><div><strong>Perkiraan total</strong><strong id="sale-total">Rp0</strong></div><small>Harga dan strata mengikuti master saat disimpan. Kekurangan pembayaran dicatat sebagai piutang.</small></div>
          <div class="purchase-actions sale-actions"><button class="button secondary" type="button" data-action="close-modal">Batal</button><button class="button secondary" type="submit">Simpan penjualan</button><button class="button" type="submit" data-print-sale="true">Simpan &amp; Cetak</button></div>
        </section>
      </div>
    </form>`);
  document.getElementById('modal-backdrop').classList.toggle('purchase-modal', true);
  renderTransactionCatalog('sale', saleCategory, 'price');
  renderSaleCart();
}

function saleUnitPriceCents(product, level) {
  const konv1 = Number(product.konv1);
  const konv2 = Number(product.konv2);
  if (product.price === '' || product.price === null || product.price === undefined
    || !Number.isSafeInteger(konv1) || konv1 < 1 || !Number.isSafeInteger(konv2) || konv2 < 1) return null;
  const factors = { besar: konv1 * konv2, tengah: konv2, kecil: 1 };
  const factor = factors[level];
  const amount = Number(product.price) * factor;
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(factor) || factor < 1 || !Number.isFinite(amount) || amount < 0
    || amount > 999999999999 || !Number.isSafeInteger(cents)) return null;
  return cents;
}

const saleLevels = ['besar', 'tengah', 'kecil'];

function saleProductAmounts(item) {
  const product = state.products.find((row) => row.id === item.productId);
  if (!product) return null;
  const factors = { besar: Number(product.konv1) * Number(product.konv2), tengah: Number(product.konv2), kecil: 1 };
  if (!Number.isSafeInteger(Number(product.konv1)) || Number(product.konv1) < 1
    || !Number.isSafeInteger(Number(product.konv2)) || Number(product.konv2) < 1) return null;
  let quantitySmall = 0;
  let count = 0;
  for (const level of saleLevels) {
    const raw = item.quantities[level];
    const quantity = Number(raw);
    if (raw === '' || !Number.isSafeInteger(quantity) || quantity < 0 || quantity > 2147483647) return null;
    if (quantity > 0) {
      const converted = quantity * factors[level];
      if (!Number.isSafeInteger(converted) || converted > 2147483647 - quantitySmall) return null;
      quantitySmall += converted;
    }
    count += quantity;
  }
  if (!count) return null;
  const lines = saleLevels.map((level) => ({ level, quantity: Number(item.quantities[level]), factor: factors[level], baseCents: saleUnitPriceCents(product, level) }));
  if (lines.some((line) => line.quantity && line.baseCents === null)) return null;
  for (const line of lines) if (line.baseCents === null) line.baseCents = 0;
  try {
    const result = discountCalculation.product(lines, state.discountTiers.filter((row) => row.product_id === item.productId), quantitySmall, factors);
    return { count, total: result.total, gross: result.gross, tier: result.tier, prices: Object.fromEntries(lines.map((line, index) => [line.level, result.prices[index]])) };
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function saleTotals() {
  let gross = 0;
  let count = 0;
  const subtotals = [];
  for (const item of saleItems) {
    const amounts = saleProductAmounts(item);
    if (!amounts) return null;
    count += amounts.count;
    gross += amounts.gross;
    subtotals.push(amounts.total);
    if (!Number.isSafeInteger(gross) || gross > 99999999999999) return null;
  }
  try {
    return { count, ...discountCalculation.order(gross, subtotals, state.discountTiers.filter((tier) => tier.scope === 'total')) };
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function renderSaleCart() {
  const cart = document.getElementById('sale-cart');
  const { scrollTop, scrollLeft } = cart;
  const rows = saleItems.map((item, index) => {
    const product = state.products.find((row) => row.id === item.productId);
    return `<tr><td class="purchase-cart-product"><strong>${escapeHtml(product.name)}</strong><small>SKU ${escapeHtml(product.sku)}</small><small>${escapeHtml(saleStockText(product))}</small></td>
      ${saleLevels.map((level) => `<td><input aria-label="Jumlah ${escapeHtml(product[`satuan_${level}`])} ${escapeHtml(product.name)}" data-sale-quantity data-index="${index}" data-level="${level}" type="number" min="0" max="2147483647" step="1" value="${escapeHtml(item.quantities[level])}" required>
        <small>${escapeHtml(product[`satuan_${level}`])}</small><small data-sale-price="${index}-${level}"></small></td>`).join('')}
      <td><span data-sale-discount="${index}"></span><small data-sale-subtotal="${index}"></small></td>
      <td><button type="button" class="text-button purchase-cart-remove" data-action="sale-remove" data-index="${index}" aria-label="Hapus ${escapeHtml(product.name)}">×</button></td></tr>`;
  }).join('');
  cart.innerHTML = `<table class="purchase-cart-table sale-cart-table" aria-label="Daftar barang penjualan">
    <colgroup><col><col class="sale-cart-quantity"><col class="sale-cart-quantity"><col class="sale-cart-quantity"><col class="sale-cart-total"><col class="purchase-cart-action"></colgroup>
    <thead><tr><th scope="col">Produk</th><th scope="col">Besar</th><th scope="col">Tengah</th><th scope="col">Kecil</th><th scope="col">Diskon / subtotal</th><th scope="col" aria-label="Aksi"></th></tr></thead>
    <tbody>${rows || '<tr><td class="purchase-cart-empty" colspan="6">Pilih produk dari katalog untuk memulai penjualan.</td></tr>'}</tbody></table>`;
  cart.scrollTop = scrollTop;
  cart.scrollLeft = scrollLeft;
  updateSaleTotal();
}

function updateSaleTotal() {
  saleItems.forEach((item, index) => {
    const amounts = saleProductAmounts(item);
    const product = state.products.find((row) => row.id === item.productId);
    for (const level of saleLevels) {
      const price = document.querySelector(`[data-sale-price="${index}-${level}"]`);
      if (price) price.textContent = amounts && amounts.prices[level] !== null
        ? `@ ${transactionMoneyFormat.format(amounts.prices[level] / 100)}${amounts.tier?.discount_amount != null ? ' (harga awal)' : ''}`
        : '-';
    }
    const discount = document.querySelector(`[data-sale-discount="${index}"]`);
    const subtotal = document.querySelector(`[data-sale-subtotal="${index}"]`);
    if (discount) discount.textContent = !amounts ? '-' : !amounts.tier ? '0%' : amounts.tier.discount_amount == null ? `${amounts.tier.discount_percent}%` : `${money(amounts.tier.discount_amount)} / ${amounts.tier.minimum_quantity} ${product[`satuan_${amounts.tier.unit_level}`]}`;
    if (subtotal) subtotal.textContent = amounts ? transactionMoneyFormat.format(amounts.total / 100) : 'Periksa jumlah';
  });
  const totals = saleTotals();
  document.getElementById('sale-order-discount').textContent = totals ? transactionMoneyFormat.format(totals.discount / 100) : '-';
  document.getElementById('sale-count').textContent = totals ? `${totals.count} unit` : 'Periksa jumlah / harga';
  document.getElementById('sale-total').textContent = totals ? transactionMoneyFormat.format(totals.total / 100) : 'Periksa jumlah / harga';
}

function saleFormError(message) {
  const error = document.querySelector('[data-sale-error]');
  error.textContent = message;
  error.hidden = !message;
}

function handleSaleAction(button) {
  if (button.dataset.action === 'sale-category') {
    saleCategory = button.dataset.category;
    renderTransactionCatalog('sale', saleCategory, 'price');
  } else if (button.dataset.action === 'sale-select') {
    const product = state.products.find((row) => row.id === button.dataset.id);
    if (!product) {
      saleFormError('Produk tidak ditemukan. Buka kembali formulir.');
      return;
    }
    const item = saleItems.find((row) => row.productId === product.id);
    if (item) {
      const quantity = Number(item.quantities.kecil);
      if (item.quantities.kecil === '' || !Number.isSafeInteger(quantity) || quantity < 0 || quantity >= 2147483647) {
        saleFormError('Jumlah produk tidak valid atau telah mencapai batas.');
        return;
      }
      item.quantities.kecil = String(quantity + 1);
    } else {
      if (saleItems.length >= 100) {
        saleFormError('Maksimal 100 produk dalam satu penjualan.');
        return;
      }
      saleItems.unshift({ productId: product.id, quantities: { besar: '0', tengah: '0', kecil: '1' } });
    }
    saleFormError('');
    renderSaleCart();
    if (!item) document.getElementById('sale-cart').scrollTop = 0;
  } else if (button.dataset.action === 'sale-remove') {
    const index = Number(button.dataset.index);
    if (!Number.isInteger(index) || index < 0 || index >= saleItems.length) return;
    saleItems.splice(index, 1);
    saleFormError('');
    renderSaleCart();
  }
}

function openSalePrintWindow() {
  const printWindow = window.open('', '_blank');
  if (!printWindow) throw new Error('Jendela cetak diblokir. Izinkan pop-up lalu coba lagi.');
  return printWindow;
}

async function printSavedSale(printWindow, id, invoice = false) {
  const sale = await api(`/api/sales/${encodeURIComponent(id)}/document`);
  const formatAmount = (value) => transactionMoneyFormat.format(Number(value));
  const title = invoice ? 'Tagihan Invoice' : 'Dokumen Penjualan';
  const rows = sale.items.map((item) => `<tr><td>${escapeHtml(item.product_name)}</td>
    <td>${escapeHtml(item.quantity)} ${escapeHtml(item.unit)}${item.returned_quantity ? `<br><small>Diretur: ${escapeHtml(item.returned_quantity)}</small>` : ''}</td>
    <td class="amount">${formatAmount(item.unit_price)}</td><td class="amount">${formatAmount(item.subtotal)}</td></tr>`).join('');
  printWindow.document.open();
  printWindow.document.write(`<!doctype html><html lang="id"><head><meta charset="utf-8"><title>${title} ${escapeHtml(sale.invoice_number)}</title><style>
    @page { size: A4; margin: 15mm; } body { font: 12px Arial, sans-serif; color: #1c2924; } h1 { font-size: 20px; } .address { white-space: pre-wrap; overflow-wrap: anywhere; } table { width: 100%; border-collapse: collapse; margin-top: 20px; } th, td { padding: 8px; border: 1px solid #d6dfd8; text-align: left; } th { background: #f3f6f2; } .amount { text-align: right; white-space: nowrap; } .summary { margin: 16px 0 0 auto; max-width: 340px; } .summary div { display: flex; justify-content: space-between; gap: 20px; padding: 3px 0; } .total { font-weight: bold; border-top: 1px solid #d6dfd8; } .note { margin-top: 18px; color: #52635b; }
    </style></head><body><h1>${title}</h1><p class="address"><strong>${escapeHtml(sale.distributor_name)}</strong>${sale.distributor_address ? `<br>Alamat: ${escapeHtml(sale.distributor_address)}` : ''}${sale.distributor_phone ? `<br>Telepon: ${escapeHtml(sale.distributor_phone)}` : ''}</p>
    <p><strong>Invoice:</strong> ${escapeHtml(sale.invoice_number)}<br><strong>Tanggal:</strong> ${escapeHtml(dateTime(sale.created_at))}<br><strong>Customer:</strong> ${escapeHtml(sale.customer_name)}</p>
    <table><thead><tr><th>Produk</th><th>Jumlah</th><th class="amount">Harga / satuan</th><th class="amount">Subtotal</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="summary"><div><span>Subtotal setelah diskon produk</span><span>${formatAmount(sale.subtotal)}</span></div>
    <div><span>Diskon total belanja</span><span>${formatAmount(sale.order_discount)}</span></div>
    <div class="total"><span>Total penjualan</span><span>${formatAmount(sale.total)}</span></div>
    <div><span>Retur tercatat</span><span>${formatAmount(sale.returned_total)}</span></div>
    <div><span>Pembayaran tercatat</span><span>${formatAmount(sale.paid_amount)}</span></div>
    <div${invoice ? ' class="total"' : ''}><span>${invoice ? 'Sisa tagihan' : 'Sisa piutang'}</span><span>${formatAmount(sale.due)}</span></div>
    <div><span>Refund perlu dibayar</span><span>${formatAmount(sale.refund_due)}</span></div></div>
    <p class="note">Harga satuan sudah dikurangi diskon produk. Pembayaran dan retur menunjukkan kondisi saat dokumen dicetak.</p></body></html>`);
  printWindow.document.close();
  printWindow.focus();
  printWindow.print();
}

async function submitSale(form, printRequested = false) {
  if (!saleItems.length) throw new Error('Pilih minimal satu produk untuk penjualan.');
  if (!saleTotals()) throw new Error('Periksa jumlah dan harga jual setiap produk.');
  if (!form.elements.customerId.value) throw new Error('Pilih customer untuk penjualan.');
  const paidValue = form.elements.paidAmount.value;
  const paidAmount = Number(paidValue);
  if (paidValue === '' || !Number.isFinite(paidAmount) || paidAmount < 0 || paidAmount > 999999999999) {
    throw new Error('Pembayaran awal tidak valid.');
  }
  const data = {
    customerId: form.elements.customerId.value,
    source: 'admin',
    paidAmount,
    items: saleItems.flatMap((item) => saleLevels
      .filter((level) => Number(item.quantities[level]) > 0)
      .map((level) => ({ productId: item.productId, unitLevel: level, quantity: Number(item.quantities[level]) })))
  };
  const controls = [...form.querySelectorAll('input, select, button')].map((control) => ({ control, disabled: control.disabled }));
  controls.forEach(({ control }) => { control.disabled = true; });
  saleSaving = true;
  let printWindow = null;
  try {
    if (printRequested) printWindow = openSalePrintWindow();
    let sale;
    try {
      sale = await api('/api/sales', { method: 'POST', body: JSON.stringify(data) });
    } catch (error) {
      if (printWindow) printWindow.close();
      throw error;
    }
    closeModal();
    showNotice('Penjualan berhasil dicatat.');
    if (printWindow) {
      try {
        await printSavedSale(printWindow, sale.id);
      } catch (error) {
        printWindow.close();
        showNotice(`Penjualan ${sale.invoiceNumber} tersimpan, tetapi gagal dicetak: ${error.message}. Cetak kembali dari daftar penjualan.`, true);
      }
    }
    await loadPage();
  } finally {
    controls.forEach(({ control, disabled }) => { control.disabled = disabled; });
    saleSaving = false;
  }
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
      <div class="form-error" data-return-error role="alert" hidden></div>
      <div class="field"><label>Alasan retur</label><textarea name="reason" maxlength="500" required></textarea></div>
      <p class="muted">Harga per unit belum dikurangi alokasi diskon total belanja; nilai retur dihitung secara proporsional.</p>
      <div>${availableItems.map((item) => `
        <label class="return-line">
          <span>${escapeHtml(item.product_name)}<small>${item.available_quantity} ${escapeHtml(item.unit || 'pcs')} dapat diretur · ${money(item.unit_price)} / unit</small></span>
          <input type="hidden" data-return-id value="${item.id}">
          <input type="number" data-return-quantity min="0" max="${item.available_quantity}" step="1" value="0" aria-label="Jumlah retur ${escapeHtml(item.product_name)}">
        </label>`).join('')}</div>
      ${formFooter('Simpan retur & kembalikan stok')}
    </form>`);
}

async function initialize() {
  const navigationVersion = authNavigationVersion;
  document.getElementById('today-label').textContent = new Intl.DateTimeFormat('id-ID', { dateStyle: 'full' }).format(new Date());
  if (resetToken !== null) {
    renderAuth('reset');
    return;
  }
  try {
    const setup = await api('/api/setup');
    if (navigationVersion !== authNavigationVersion) return;
    if (setup.setupRequired) {
      renderAuth('setup');
      return;
    }
    const session = await api('/api/session');
    if (navigationVersion !== authNavigationVersion) return;
    if (!session.authenticated) {
      renderAuth('login');
      return;
    }
    showApplication(session.user);
    await loadPage();
  } catch (error) {
    if (navigationVersion !== authNavigationVersion) return;
    renderAuth('login', error.message === 'Failed to fetch' ? 'Backend belum dapat dijangkau.' : error.message);
  }
}

window.addEventListener('hashchange', () => {
  const token = new URLSearchParams(window.location.hash.slice(1)).get('reset-password');
  if (token !== null) {
    authNavigationVersion += 1;
    resetToken = token;
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    renderAuth('reset');
  }
});

document.addEventListener('submit', async (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  event.preventDefault();
  if (form.dataset.form === 'rental-payment') {
    if (form.dataset.saving === 'true') return;
    form.dataset.saving = 'true';
  }
  if (form.dataset.form === 'purchase' && purchaseSaving) return;
  if (form.dataset.form === 'master-import' && masterImportSaving) return;
  if (form.dataset.form === 'purchase-payment' && purchasePaymentSaving) return;
  if (form.dataset.form === 'sale' && saleSaving) return;
  if (form.dataset.form === 'driver' && driverSaving) return;
  if (form.dataset.form === 'salesman' && salesmanSaving) return;
  if (['route-mapping', 'route-mapping-import'].includes(form.dataset.form) && routeMappingSaving) return;
  if (form.dataset.form === 'delivery' && deliverySaving) return;
  if (form.dataset.form === 'tracking-store' && trackingStoreSaving) return;
  if (form.dataset.form === 'stock-opname' && opnameSaving) return;
  if (form.dataset.form === 'return' && returnSaving) return;
  const submitButton = form.querySelector('[type="submit"]');
  if (submitButton) submitButton.disabled = true;
  try {
    if (form.dataset.form === 'auth') {
      if (form.dataset.mode === 'forgot') {
        const result = await api('/api/forgot-password', {
          method: 'POST', body: JSON.stringify({ email: form.elements.email.value })
        });
        renderAuth('forgot', result.message, true);
        return;
      }
      if (form.dataset.mode === 'reset') {
        if (form.elements.password.value !== form.elements.passwordConfirmation.value) throw new Error('Konfirmasi password tidak cocok.');
        const result = await api('/api/reset-password', {
          method: 'POST', body: JSON.stringify({ token: resetToken, password: form.elements.password.value })
        });
        resetToken = null;
        renderAuth('login', result.message, true);
        return;
      }
      const endpoint = form.dataset.mode === 'setup' ? '/api/setup'
        : form.dataset.mode === 'register' ? '/api/register' : '/api/login';
      const session = await api(endpoint, {
        method: 'POST',
        body: JSON.stringify(Object.fromEntries(new FormData(form).entries()))
      });
      showApplication(session.user);
      await loadPage();
    } else if (form.dataset.form === 'route-mapping') {
      routeMappingSaving = true;
      try {
        const weekdays = [...form.querySelectorAll('input[name="weekdays"]:checked')].map((input) => Number(input.value));
        if (!weekdays.length) throw new Error('Pilih setidaknya satu hari kunjungan.');
        const customerId = form.dataset.id || form.elements.customerId.value;
        await api(`/api/route-mappings${form.dataset.id ? `/${encodeURIComponent(customerId)}` : ''}`, {
          method: form.dataset.id ? 'PUT' : 'POST',
          body: JSON.stringify({ customerId, salesmanId: form.elements.salesmanId.value, weekdays })
        });
        closeModal();
        showNotice('Mapping rute berhasil disimpan.');
        await loadPage();
      } finally {
        routeMappingSaving = false;
      }
    } else if (form.dataset.form === 'master-import') {
      masterImportSaving = true;
      const notice = form.querySelector('[data-master-import-error]');
      notice.hidden = true;
      const file = form.querySelector('#master-import-file').files[0];
      if (!file || !file.name.toLowerCase().endsWith('.xlsx') || !file.size || file.size > 1572864) {
        throw new Error('Pilih file .xlsx yang tidak kosong, maksimal 1,5 MB.');
      }
      const encoded = await new Promise((resolve,reject)=>{
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(new Error('File Excel tidak dapat dibaca.'));
        reader.onabort = () => reject(new Error('Pembacaan file Excel dibatalkan.'));
        reader.readAsDataURL(file);
      });
      const result = await api(`/api/${form.dataset.resource}/import`,{method:'POST',body:JSON.stringify({file:encoded})});
      closeModal();
      showNotice(`${result.count} ${masterImportTitles[form.dataset.resource]} berhasil diimport. Data lama tidak diubah.`);
      await loadPage();
    } else if (form.dataset.form === 'route-mapping-import') {
      routeMappingSaving = true;
      try {
        const file = form.querySelector('#route-mapping-file').files[0];
        if (!file || !file.name.toLowerCase().endsWith('.xlsx') || file.size > 1572864) {
          throw new Error('Pilih file .xlsx dengan ukuran maksimal 1,5 MB.');
        }
        if (!confirm('Mapping pada baris yang diisi akan menggantikan mapping customer yang sudah ada. Lanjutkan?')) return;
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error('File Excel tidak dapat dibaca.'));
          reader.readAsDataURL(file);
        });
        const result = await api('/api/route-mappings/import', {
          method: 'POST', body: JSON.stringify({ file: data.split(',')[1] })
        });
        showNotice(`${result.count} mapping berhasil diimpor.`);
        await loadPage();
      } finally {
        routeMappingSaving = false;
      }
    } else if (form.dataset.form === 'expense-type') {
      const id = form.dataset.id;
      await api(`/api/expense-types${id ? `/${encodeURIComponent(id)}` : ''}`, {
        method: id ? 'PUT' : 'POST',
        body: JSON.stringify(Object.fromEntries(new FormData(form).entries()))
      });
      closeModal();
      showNotice('Jenis biaya berhasil disimpan.');
      await loadPage();
    } else if (form.dataset.form === 'expense') {
      const id = form.dataset.id;
      const expenseDate = form.elements.expenseDate.value;
      const filter = document.querySelector('[data-form="expense-filter"]');
      const outsidePeriod = expenseDate < filter.elements.from.value || expenseDate > filter.elements.to.value;
      await api(`/api/expenses${id ? `/${encodeURIComponent(id)}` : ''}`, {
        method: id ? 'PUT' : 'POST',
        body: JSON.stringify(Object.fromEntries(new FormData(form).entries()))
      });
      closeModal();
      showNotice(outsidePeriod ? 'Biaya tersimpan di luar periode tampilan. Ubah tanggal filter untuk melihatnya.' : 'Biaya operasional berhasil disimpan.');
      await refreshExpenses();
    } else if (form.dataset.form === 'expense-filter') {
      await refreshExpenses();
    } else if (form.dataset.form === 'profit-loss') {
      await refreshProfitLoss();
    } else if (form.dataset.form === 'rental-payment') {
      const body = Object.fromEntries(new FormData(form));
      const proof = form.elements.proofPhoto.files[0];
      if (!proof) throw new Error('Bukti pembayaran wajib diunggah.');
      body.proofPhoto = await readProductPhoto(proof);
      body.requestId = form.dataset.requestId;
      await api('/api/rental-payments',{method:'POST',body:JSON.stringify(body)});
      showNotice('Bukti pembayaran terkirim dan menunggu konfirmasi Administrator.');
      await loadPage();
    } else if (form.dataset.form === 'profile') {
      await api('/api/profile', {
        method: 'PUT',
        body: JSON.stringify(Object.fromEntries(new FormData(form).entries()))
      });
      showNotice('Profile berhasil disimpan.');
      await loadPage();
    } else if (form.dataset.form === 'directory') {
      const resource = form.dataset.resource;
      const data = Object.fromEntries(new FormData(form).entries());
      for (const key of ['reorderLevel', 'konv1', 'konv2']) {
        if (data[key] !== undefined) data[key] = Number(data[key]);
      }
      if (resource === 'products') {
        productFormError(form, '');
        const photo = form.querySelector('#product-photo-input').files[0];
        if (photo) data.imageUrl = await readProductPhoto(photo);
      }
      const id = form.dataset.id;
      await api(`/api/${resource}${id ? `/${id}` : ''}`, {
        method: id ? 'PUT' : 'POST',
        body: JSON.stringify(data)
      });
      closeModal();
      showNotice(`${resource === 'products' ? 'Produk' : resource === 'customers' ? 'Customer' : 'Supplier'} berhasil disimpan.`);
      await loadPage();
    } else if (form.dataset.form === 'tracking-store') {
      trackingStoreSaving = true;
      try {
        const id = form.dataset.id;
        await api(`/api/tracking-stores${id ? `/${encodeURIComponent(id)}` : ''}`, {
          method: id ? 'PUT' : 'POST',
          body: JSON.stringify(Object.fromEntries(new FormData(form).entries()))
        });
        closeModal();
        showNotice('Toko berhasil disimpan dan ditugaskan.');
        await loadPage();
      } finally {
        trackingStoreSaving = false;
      }
    } else if (form.dataset.form === 'salesman') {
      salesmanSaving = true;
      try {
        const id = form.dataset.id;
        const data = {
          name: form.elements.name.value, phone: form.elements.phone.value, address: form.elements.address.value,
          licenseNumber: form.elements.licenseNumber.value, licenseExpires: form.elements.licenseExpires.value
        };
        if (form.elements.password.value) data.password = form.elements.password.value;
        if (!id) data.code = form.elements.code.value;
        const photo = form.querySelector('#salesman-photo').files[0];
        const removePhoto = form.elements.removePhoto?.checked;
        if (photo && removePhoto) throw new Error('Pilih foto baru atau hapus foto saat ini, bukan keduanya.');
        if (photo) data.imageUrl = await readProductPhoto(photo);
        else if (removePhoto) data.imageUrl = null;
        await api(`/api/salesmen${id ? `/${encodeURIComponent(id)}` : ''}`, {
          method: id ? 'PUT' : 'POST', body: JSON.stringify(data)
        });
        closeModal();
        showNotice('Salesman berhasil disimpan.');
        await loadPage();
      } finally {
        salesmanSaving = false;
      }
    } else if (form.dataset.form === 'driver') {
      driverSaving = true;
      try {
        const data = {
          name: form.elements.name.value, phone: form.elements.phone.value, address: form.elements.address.value,
          licenseNumber: form.elements.licenseNumber.value, licenseExpires: form.elements.licenseExpires.value
        };
        if (form.elements.password.value) data.password = form.elements.password.value;
        if (!form.dataset.id) data.code = form.elements.code.value;
        const photo = form.querySelector('#driver-photo').files[0];
        const removePhoto = form.elements.removePhoto?.checked;
        if (photo && removePhoto) throw new Error('Pilih foto baru atau hapus foto saat ini, bukan keduanya.');
        if (photo) data.imageUrl = await readProductPhoto(photo);
        else if (removePhoto) data.imageUrl = null;
        const id = form.dataset.id;
        await api(`/api/drivers${id ? `/${encodeURIComponent(id)}` : ''}`, {
          method: id ? 'PUT' : 'POST', body: JSON.stringify(data)
        });
        closeModal();
        showNotice('Driver berhasil disimpan.');
        await loadPage();
      } finally {
        driverSaving = false;
      }
    } else if (form.dataset.form === 'stock-opname') {
      opnameSaving = true;
      try {
        const items = [...form.querySelectorAll('[data-opname-row]')].map((row) => {
          const item = { productId: row.dataset.productId };
          for (const level of ['besar', 'tengah', 'kecil']) {
            const value = row.querySelector(`[data-opname-count="${level}"]`).value;
            const count = value === '' ? null : Number(value);
            if (count !== null && (!Number.isSafeInteger(count) || count < 0 || count > 2147483647)) {
              throw new Error('Jumlah fisik harus bilangan bulat antara 0 dan 2147483647.');
            }
            item[level] = count;
          }
          return item;
        });
        await api(`/api/stock-opnames/${encodeURIComponent(form.dataset.id)}`, {
          method: 'PUT', body: JSON.stringify({ revision: Number(form.dataset.revision), note: form.elements.note.value, items })
        });
        closeModal();
        showNotice('Draft stock opname berhasil disimpan.');
        await loadPage();
      } finally {
        opnameSaving = false;
      }
    } else if (form.dataset.form === 'delivery') {
      deliverySaving = true;
      try {
        const saleIds = [...form.querySelectorAll('input[name="saleId"]:checked')].map((input) => input.value);
        if (!saleIds.length) throw new Error('Pilih setidaknya satu penjualan.');
        await api('/api/deliveries', { method: 'POST', body: JSON.stringify({ driverId: form.elements.driverId.value, saleIds }) });
        closeModal();
        showNotice('Pengiriman berhasil dibuat.');
        await loadPage();
      } finally {
        deliverySaving = false;
      }
    } else if (form.dataset.form === 'uom') {
      const code = form.dataset.code;
      const data = Object.fromEntries(new FormData(form).entries());
      if (code) data.originalUom = code;
      await api('/api/uom', {
        method: code ? 'PUT' : 'POST',
        body: JSON.stringify(data)
      });
      closeModal();
      showNotice('UOM berhasil disimpan.');
      await loadPage();
    } else if (form.dataset.form === 'discount-tier') {
      const id = form.dataset.id;
      await api(`/api/discount-tiers${id ? `/${encodeURIComponent(id)}` : ''}`, {
        method: id ? 'PUT' : 'POST',
        body: JSON.stringify({
          scope: form.elements.scope.value,
          productId: form.elements.productId.value,
          unitLevel: form.elements.unitLevel.value,
          minimumQuantity: form.elements.minimumQuantity.value,
          minimumAmount: form.elements.minimumAmount.value,
          discountType: form.elements.discountType.value,
          discountValue: form.elements.discountValue.value,
          startDate: form.elements.startDate.value,
          endDate: form.elements.endDate.value
        })
      });
      closeModal();
      showNotice('Strata diskon berhasil disimpan.');
      await loadPage();
    } else if (form.dataset.form === 'purchase') {
      await submitPurchase(form, event.submitter?.dataset.printPurchase === 'true');
    } else if (form.dataset.form === 'purchase-payment') {
      purchasePaymentSaving = true;
      try {
        await api(`/api/purchases/${encodeURIComponent(form.dataset.id)}/payments`, {
          method: 'POST', body: JSON.stringify({
            amount: form.elements.amount.value, paymentDate: form.elements.paymentDate.value, note: form.elements.note.value
          })
        });
        purchasePaymentSaving = false;
        closeModal();
        showNotice('Pembayaran hutang supplier berhasil dicatat.');
        await loadPage();
      } finally {
        purchasePaymentSaving = false;
      }
    } else if (form.dataset.form === 'purchase-receipt') {
      const inputs = [...form.querySelectorAll('[data-receipt-quantity]')];
      const items = inputs.map((input) => ({ purchaseItemId: input.dataset.itemId, quantity: Number(input.value) }));
      if (items.some((item) => !Number.isSafeInteger(item.quantity) || item.quantity < 0)) throw new Error('Jumlah penerimaan harus bilangan bulat dan tidak negatif.');
      const received = items.filter((item) => item.quantity > 0);
      if (!received.length) throw new Error('Masukkan jumlah barang yang diterima.');
      await api(`/api/purchases/${encodeURIComponent(form.dataset.id)}/receipts`, {
        method: 'POST', body: JSON.stringify({ items: received })
      });
      closeModal();
      showNotice('Penerimaan dicatat dan stok diperbarui.');
      await loadPage();
    } else if (form.dataset.form === 'sale') {
      await submitSale(form, event.submitter?.dataset.printSale === 'true');
    } else if (form.dataset.form === 'payment') {
      await api(`/api/sales/${form.dataset.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({ amount: Number(form.elements.amount.value), note: form.elements.note.value })
      });
      closeModal();
      showNotice('Pembayaran piutang berhasil dicatat.');
      await loadPage();
    } else if (form.dataset.form === 'return') {
      returnSaving = true;
      try {
        const items = [...form.querySelectorAll('[data-return-id]')].map((input) => ({
          saleItemId: input.value,
          quantity: Number(input.parentElement.querySelector('[data-return-quantity]').value)
        }));
        if (items.some((item) => !Number.isSafeInteger(item.quantity) || item.quantity < 0)) throw new Error('Jumlah retur harus bilangan bulat dan tidak negatif.');
        const selected = items.filter((item) => item.quantity > 0);
        if (!selected.length) throw new Error('Masukkan jumlah barang yang akan diretur.');
        const result = await api(`/api/sales/${encodeURIComponent(form.dataset.id)}/returns`, {
          method: 'POST',
          body: JSON.stringify({ reason: form.elements.reason.value, items: selected })
        });
        closeModal();
        showNotice(`Retur berhasil dicatat. Stok bertambah; total retur ${money(result.total)}.`);
        await loadPage();
      } finally {
        returnSaving = false;
      }
    } else if (form.dataset.form === 'returns-search') {
      returnsSearch = form.elements.search.value.trim();
      await loadPage();
    } else if (form.dataset.form === 'reports') {
      const data = await api(`/api/reports?from=${encodeURIComponent(form.elements.from.value)}&to=${encodeURIComponent(form.elements.to.value)}`);
      renderReportResults(data);
    } else if (form.dataset.form === 'financial-report') {
      const config = financialReportConfig(state.page);
      await loadFinancialReport(config, form.elements.from.value, form.elements.to.value);
    }
  } catch (error) {
    const message = error.message === 'Failed to fetch' ? 'Backend belum dapat dijangkau.' : error.message;
    if (form.dataset.form === 'auth') {
      const values = Object.fromEntries(new FormData(form).entries());
      renderAuth(form.dataset.mode, message);
      for (const [name, value] of Object.entries(values)) {
        const field = document.querySelector(`[data-form="auth"] [name="${name}"]`);
        const registeringCredentials = form.dataset.mode === 'register' && (name === 'email' || name === 'password');
        if (name !== 'password' && name !== 'passwordConfirmation' && !registeringCredentials && field) field.value = value;
      }
    } else if (form.dataset.form === 'return' && !document.getElementById('modal-backdrop').hidden) {
      const notice = form.querySelector('[data-return-error]');
      notice.textContent = message;
      notice.hidden = false;
    } else if (form.dataset.form === 'expense-type' && !document.getElementById('modal-backdrop').hidden) {
      const notice = form.querySelector('[data-expense-type-error]');
      notice.textContent = message;
      notice.hidden = false;
    } else if (form.dataset.form === 'expense' && !document.getElementById('modal-backdrop').hidden) {
      const notice = form.querySelector('[data-expense-error]');
      notice.textContent = message;
      notice.hidden = false;
    } else if (form.dataset.form === 'directory' && form.dataset.resource === 'products') {
      productFormError(form, message);
    } else if (form.dataset.form === 'tracking-store') {
      const notice = form.querySelector('[data-tracking-error]');
      notice.textContent = message;
      notice.hidden = false;
    } else if (form.dataset.form === 'route-mapping') {
      const notice = form.querySelector('[data-route-mapping-error]');
      notice.textContent = message;
      notice.hidden = false;
    } else if (form.dataset.form === 'salesman') {
      const notice = form.querySelector('[data-salesman-error]');
      notice.textContent = message;
      notice.hidden = false;
    } else if (form.dataset.form === 'driver') {
      const notice = form.querySelector('[data-driver-error]');
      notice.textContent = message;
      notice.hidden = false;
    } else if (form.dataset.form === 'stock-opname') {
      const notice = form.querySelector('[data-opname-error]');
      notice.textContent = message;
      notice.hidden = false;
    } else if (form.dataset.form === 'delivery') {
      const notice = form.querySelector('[data-delivery-error]');
      notice.textContent = message;
      notice.hidden = false;
    } else if (form.dataset.form === 'uom') {
      const notice = form.querySelector('[data-uom-error]');
      notice.textContent = message;
      notice.hidden = false;
    } else if (form.dataset.form === 'discount-tier') {
      const notice = form.querySelector('[data-discount-error]');
      notice.textContent = message;
      notice.hidden = false;
    } else if (form.dataset.form === 'purchase-receipt') {
      const notice = form.querySelector('[data-receipt-error]');
      notice.textContent = message;
      notice.hidden = false;
    } else if (form.dataset.form === 'master-import') {
      const notice = form.querySelector('[data-master-import-error]');
      notice.textContent = message;
      notice.hidden = false;
    } else if (form.dataset.form === 'purchase-payment') {
      const notice = form.querySelector('[data-purchase-payment-error]');
      notice.textContent = message;
      notice.hidden = false;
    } else if (form.dataset.form === 'purchase') {
      purchaseFormError(message);
    } else if (form.dataset.form === 'sale') {
      saleFormError(message);
    } else {
      showNotice(message, true);
    }
  } finally {
    if (form.dataset.form === 'master-import') masterImportSaving = false;
    if (form.dataset.form === 'rental-payment') delete form.dataset.saving;
    if (submitButton) submitButton.disabled = false;
  }
});

document.addEventListener('click', async (event) => {
  const toggle = event.target.closest('[data-toggle-password]');
  if (toggle) {
    const input = toggle.parentElement.querySelector('input');
    const visible = input.type === 'password';
    input.type = visible ? 'text' : 'password';
    toggle.setAttribute('aria-pressed', String(visible));
    toggle.setAttribute('aria-label', visible ? 'Sembunyikan password' : 'Tampilkan password');
    toggle.querySelector('[data-eye-slash]').hidden = !visible;
    return;
  }
  const authModeButton = event.target.closest('[data-auth-mode]');
  if (authModeButton) {
    const email = document.getElementById('auth-email')?.value || '';
    renderAuth(authModeButton.dataset.authMode);
    const emailInput = document.getElementById('auth-email');
    if (emailInput && authModeButton.dataset.authMode === 'forgot') emailInput.value = email;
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
  if (action === 'import-master') {
    if (!masterImportSaving) openMasterImport(button.dataset.importResource);
    return;
  }
  if (action === 'toggle-theme') {
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', true);
    return;
  }
  if (action === 'export-customers') {
    button.disabled = true;
    try {
      const response = await fetch(`${apiBaseUrl}/api/customers/export`, { credentials: 'include' });
      if (!response.ok) {
        const payload = await response.json();
        throw new Error(payload.error || 'Data customer tidak dapat diekspor.');
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = 'data-customer.xlsx';
      link.click();
      URL.revokeObjectURL(url);
      showNotice('Data customer berhasil diekspor ke Excel.');
    } catch (error) {
      showNotice(error.message, true);
    } finally {
      button.disabled = false;
    }
    return;
  }
  if (action === 'export-excel') {
    const exports = {
      suppliers: { filename: 'data-supplier.xlsx', label: 'Supplier' },
      drivers: { filename: 'data-driver.xlsx', label: 'Driver' },
      salesmen: { filename: 'data-salesman.xlsx', label: 'Salesman' },
      uom: { filename: 'data-uom.xlsx', label: 'UOM' },
      'expense-types': { filename: 'master-biaya.xlsx', label: 'Master biaya' },
      'discount-tiers': { filename: 'strata-diskon.xlsx', label: 'Strata diskon' }
    };
    const resource = button.dataset.exportResource;
    if (!Object.hasOwn(exports, resource)) return;
    const config = exports[resource];
    button.disabled = true;
    try {
      const response = await fetch(`${apiBaseUrl}/api/${resource}/export`, { credentials: 'include' });
      if (!response.ok) {
        const payload = await response.json();
        throw new Error(payload.error || `${config.label} tidak dapat diekspor.`);
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = config.filename;
      link.click();
      URL.revokeObjectURL(url);
      showNotice(`${config.label} berhasil diekspor ke Excel.`);
    } catch (error) {
      showNotice(error.message, true);
    } finally {
      button.disabled = false;
    }
    return;
  }
  if (action === 'financial-report-export') {
    const config = Object.values({
      'sales-report': financialReportConfig('sales-report'),
      'receivables-report': financialReportConfig('receivables-report'),
      'payables-report': financialReportConfig('payables-report')
    }).find((item) => item.type === button.dataset.report);
    const form = document.querySelector('[data-form="financial-report"]');
    if (!config || !form) return;
    button.disabled = true;
    try {
      const query = `from=${encodeURIComponent(form.elements.from.value)}&to=${encodeURIComponent(form.elements.to.value)}`;
      const response = await fetch(`${apiBaseUrl}/api/reports/${config.type}/export?${query}`, { credentials: 'include' });
      if (!response.ok) {
        const payload = await response.json();
        throw new Error(payload.error || 'Laporan tidak dapat diekspor.');
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = `laporan-${config.type}-${form.elements.from.value}-${form.elements.to.value}.xlsx`;
      link.click();
      URL.revokeObjectURL(url);
      showNotice(`${config.title} berhasil diekspor ke Excel.`);
    } catch (error) {
      showNotice(error.message, true);
    } finally {
      button.disabled = false;
    }
    return;
  }
  if (action === 'profit-loss-export') {
    const form = document.querySelector('[data-form="profit-loss"]');
    if (!form) return;
    const format = button.dataset.format;
    button.disabled = true;
    try {
      const query = `from=${encodeURIComponent(form.elements.from.value)}&to=${encodeURIComponent(form.elements.to.value)}&format=${encodeURIComponent(format)}`;
      const response = await fetch(`${apiBaseUrl}/api/reports/profit-loss/export?${query}`, { credentials: 'include' });
      if (!response.ok) {
        const payload = await response.json();
        throw new Error(payload.error || 'Laporan tidak dapat diekspor.');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `laporan-rugi-laba-${form.elements.from.value}-${form.elements.to.value}.${format}`;
      link.click();
      URL.revokeObjectURL(url);
      showNotice(`Laporan berhasil diekspor ke ${format.toUpperCase()}.`);
    } catch (error) {
      showNotice(error.message, true);
    } finally {
      button.disabled = false;
    }
    return;
  }
  if (action === 'profit-loss-print' || action === 'profit-loss-pdf') {
    const form = document.querySelector('[data-form="profit-loss"]');
    if (!form) return;
    const query = `from=${encodeURIComponent(form.elements.from.value)}&to=${encodeURIComponent(form.elements.to.value)}`;
    try {
      button.disabled = true;
      const [report, expenses] = await Promise.all([
        api(`/api/reports/profit-loss?${query}`),
        api(`/api/expenses?${query}`)
      ]);
      requireProfitAverages(report);
      const formatAmount = (value) => transactionMoneyFormat.format(Number(value || 0));
      const expenseRows = expenses.map((item) =>
        `<tr><td>${escapeHtml(item.expense_date)}</td><td>${escapeHtml(item.expense_type_name || 'Belum dipilih')}</td><td>${escapeHtml(item.description || '-')}</td><td class="amount">${formatAmount(item.amount)}</td></tr>`).join('');
      const dailyRows = (report.daily || []).map((item) =>
        `<tr><td>${escapeHtml(item.date)}</td><td class="amount">${formatAmount(item.sales)}</td><td class="amount">${formatAmount(item.returns)}</td><td class="amount">${formatAmount(item.net_sales)}</td><td class="amount">${formatAmount(item.cost_of_sales)}</td><td class="amount">${formatAmount(item.gross_profit)}</td><td class="amount">${formatAmount(item.expenses)}</td><td class="amount">${formatAmount(item.net_profit)}</td></tr>`).join('');
      const printWindow = window.open('', '_blank', 'width=1100,height=800');
      if (!printWindow) throw new Error('Izinkan popup agar laporan dapat dicetak atau disimpan sebagai PDF.');
      printWindow.document.write(`<!doctype html><html lang="id"><head><meta charset="utf-8"><title>Laporan Rugi Laba ${escapeHtml(form.elements.from.value)} - ${escapeHtml(form.elements.to.value)}</title>
        <style>
          @page{size:A4 landscape;margin:10mm}
          body{margin:0;font:11px Arial,sans-serif;color:#1c2924}
          h1{font-size:19px;margin:0 0 4px}
          .period{margin:0 0 10px;color:#64736f}
          .summary{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;margin-bottom:10px}
          .summary div{border:1px solid #ccd6cf;padding:6px;min-width:0}
          .summary span{display:block;color:#64736f;font-size:10px}
          .summary strong{display:block;margin-top:4px;font-size:12px;overflow-wrap:anywhere}
          .active-days{margin:0 0 8px}
          h2{font-size:14px;margin:10px 0 4px;break-after:avoid}
          table{width:100%;border-collapse:collapse;margin:4px 0 10px}
          thead{display:table-header-group}
          tr{break-inside:avoid}
          th,td{border:1px solid #aab6ae;padding:3px;text-align:left;overflow-wrap:anywhere}
          th{background:#eef3ef}
          .amount{text-align:right}
        </style></head><body>
        <h1>Laporan Rugi Laba</h1><p class="period">Periode ${escapeHtml(form.elements.from.value)} sampai ${escapeHtml(form.elements.to.value)}</p>
        <div class="summary">
          <div><span>Penjualan</span><strong>${formatAmount(report.sales)}</strong></div><div><span>Retur penjualan</span><strong>${formatAmount(report.returns)}</strong></div>
          <div><span>Penjualan bersih</span><strong>${formatAmount(report.net_sales)}</strong></div><div><span>HPP bersih</span><strong>${formatAmount(report.cost_of_sales)}</strong></div>
          <div><span>Laba kotor</span><strong>${formatAmount(report.gross_profit)}</strong></div><div><span>Biaya operasional</span><strong>${formatAmount(report.expenses)}</strong></div>
          <div><span>Laba / rugi bersih</span><strong>${formatAmount(report.net_profit)}</strong></div>
          <div><span>Rata-rata penjualan / hari aktif</span><strong>${report.average_sales_per_day === null ? 'Tidak tersedia' : formatAmount(report.average_sales_per_day)}</strong></div>
          <div><span>Rata-rata laba / rugi bersih / hari aktif</span><strong>${report.average_net_profit_per_day === null ? 'Tidak tersedia' : formatAmount(report.average_net_profit_per_day)}</strong></div>
        </div>
        <p class="active-days">Hari aktif: ${escapeHtml(report.active_days)} (ada penjualan, retur, atau biaya).</p>
        <section class="section"><h2>Rugi laba per hari</h2><table><thead><tr><th>Tanggal</th><th class="amount">Penjualan</th><th class="amount">Retur</th><th class="amount">Penjualan bersih</th><th class="amount">HPP bersih</th><th class="amount">Laba kotor</th><th class="amount">Biaya operasional</th><th class="amount">Laba / rugi bersih</th></tr></thead><tbody>${dailyRows || '<tr><td colspan="8">Belum ada data.</td></tr>'}</tbody></table></section>
        <section class="section"><h2>Biaya operasional</h2><table><thead><tr><th>Tanggal bayar</th><th>Jenis biaya</th><th>Keterangan</th><th class="amount">Nominal</th></tr></thead><tbody>${expenseRows || '<tr><td colspan="4">Belum ada biaya.</td></tr>'}</tbody></table></section>
        </body></html>`);
      printWindow.document.close();
      printWindow.focus();
      printWindow.print();
    } catch (error) {
      showNotice(error.message, true);
    } finally {
      button.disabled = false;
    }
    return;
  }
  if (action === 'download-route-template' || action === 'download-master-template') {
    button.disabled = true;
    try {
      const resource = button.dataset.importResource;
      if (action === 'download-master-template' && !Object.hasOwn(masterImportTitles, resource)) throw new Error('Jenis template tidak valid.');
      const path = action === 'download-route-template' ? '/api/route-mappings/template' : `/api/${resource}/import-template`;
      const response = await fetch(`${apiBaseUrl}${path}`, { credentials: 'include' });
      if (!response.ok) {
        const payload = await response.json();
        throw new Error(payload.error || 'Template tidak dapat diunduh.');
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = action === 'download-route-template' ? 'template-register-rute.xlsx' : `template-import-${masterImportTitles[resource].toLowerCase()}.xlsx`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      const notice = document.querySelector('[data-master-import-error]');
      if (action === 'download-master-template' && notice) {
        notice.textContent = error.message;
        notice.hidden = false;
      } else showNotice(error.message, true);
    } finally {
      button.disabled = false;
    }
    return;
  }
  if (['add-route-mapping', 'edit-route-mapping', 'delete-route-mapping'].includes(action)) {
    const mapping = state.routeMappings.find((item) => item.customer_id === button.dataset.id);
    if (action === 'add-route-mapping') {
      openRouteMappingForm();
    } else if (!mapping) {
      showNotice('Mapping tidak ditemukan. Muat ulang halaman.', true);
    } else if (action === 'edit-route-mapping') {
      openRouteMappingForm(mapping);
    } else if (confirm(`Hapus mapping ${mapping.customer_name} ke ${mapping.salesman_name}?`)) {
      button.disabled = true;
      try {
        await api(`/api/route-mappings/${encodeURIComponent(mapping.customer_id)}`, { method: 'DELETE' });
        showNotice('Mapping rute berhasil dihapus.');
        await loadPage();
      } catch (error) {
        showNotice(error.message, true);
      } finally {
        button.disabled = false;
      }
    }
    return;
  }
  if (action === 'add-tracking-store' || action === 'edit-tracking-store') {
    const store = action === 'edit-tracking-store' ? state.trackingStores.find((item) => item.id === button.dataset.id) : null;
    if (action === 'edit-tracking-store' && !store) showNotice('Toko tidak ditemukan. Muat ulang halaman.', true);
    else openTrackingStoreForm(store);
    return;
  }
  if (['add-expense-type', 'edit-expense-type', 'delete-expense-type'].includes(action)) {
    if (action === 'add-expense-type') {
      openExpenseTypeForm();
    } else {
      const type = state.expenseTypes.find((item) => item.id === button.dataset.id);
      if (!type) {
        showNotice('Jenis biaya tidak ditemukan. Muat ulang halaman.', true);
      } else if (action === 'edit-expense-type') {
        openExpenseTypeForm(type);
      } else if (confirm(`Hapus jenis biaya "${type.name}"?`)) {
        button.disabled = true;
        try {
          await api(`/api/expense-types/${encodeURIComponent(type.id)}`, { method: 'DELETE' });
          showNotice('Jenis biaya berhasil dihapus.');
          await loadPage();
        } catch (error) {
          showNotice(error.message, true);
        } finally {
          button.disabled = false;
        }
      }
    }
    return;
  }
  if (['add-expense', 'edit-expense', 'delete-expense'].includes(action)) {
    if (action === 'add-expense') {
      openExpenseForm();
    } else {
      const expense = expenseEntries.find((item) => item.id === button.dataset.id);
      if (!expense) {
        showNotice('Biaya tidak ditemukan. Muat ulang halaman.', true);
      } else if (action === 'edit-expense') {
        openExpenseForm(expense);
      } else if (confirm(`Hapus biaya "${expense.expense_type_name || expense.description || 'tanpa jenis'}" tanggal ${expense.expense_date}?`)) {
        button.disabled = true;
        try {
          await api(`/api/expenses/${encodeURIComponent(expense.id)}`, { method: 'DELETE' });
          await refreshExpenses();
          showNotice('Biaya operasional berhasil dihapus.');
        } catch (error) {
          showNotice(error.message, true);
        } finally {
          button.disabled = false;
        }
      }
    }
    return;
  }
  if (isProductAction(button)) {
    await handleProductAction(button);
    return;
  }
  if (action === 'create-opname' || action === 'confirm-opname') {
    if (opnameSaving) return;
    opnameSaving = true;
    button.disabled = true;
    try {
      if (action === 'create-opname') {
        const opname = await api('/api/stock-opnames', { method: 'POST' });
        showNotice(`Draft ${opname.reference} dibuat. Pilih Isi untuk mencatat hasil hitung.`);
      } else {
        const opname = await api(`/api/stock-opnames/${encodeURIComponent(button.dataset.id)}`);
        if (!confirm(`Pastikan jumlah fisik semua produk sudah diperiksa. Konfirmasi ${opname.reference}? Stok akan disesuaikan dan dokumen tidak dapat diubah.`)) return;
        await api(`/api/stock-opnames/${encodeURIComponent(button.dataset.id)}/confirm`, {
          method: 'POST', body: JSON.stringify({ revision: opname.revision })
        });
        showNotice('Stock opname dikonfirmasi dan stok disesuaikan.');
      }
      await loadPage();
    } catch (error) {
      showNotice(error.message === 'Failed to fetch' ? 'Backend belum dapat dijangkau.' : error.message, true);
    } finally {
      button.disabled = false;
      opnameSaving = false;
    }
    return;
  }
  if (action === 'edit-opname') {
    button.disabled = true;
    try {
      const [opname, products] = await Promise.all([
        api(`/api/stock-opnames/${encodeURIComponent(button.dataset.id)}`, { cache: 'no-store' }),
        api('/api/products', { cache: 'no-store' })
      ]);
      openStockOpnameForm(opname, products);
    } catch (error) {
      showNotice(error.message === 'Failed to fetch' ? 'Backend belum dapat dijangkau.' : error.message, true);
    } finally {
      button.disabled = false;
    }
    return;
  }
  if (action === 'print-opname') {
    let printWindow;
    try {
      printWindow = openSalePrintWindow();
      await printStockOpname(printWindow, button.dataset.id);
    } catch (error) {
      if (printWindow) printWindow.close();
      showNotice(error.message === 'Failed to fetch' ? 'Backend belum dapat dijangkau.' : error.message, true);
    }
    return;
  }
  if (action === 'add-delivery') {
    if (deliveryFormOpening) return;
    deliveryFormOpening = true;
    button.disabled = true;
    try {
      const [drivers, sales] = await Promise.all([api('/api/drivers'), api('/api/deliveries/available-sales')]);
      openDeliveryForm(drivers, sales);
    } catch (error) {
      showNotice(error.message === 'Failed to fetch' ? 'Backend belum dapat dijangkau.' : error.message, true);
    } finally {
      button.disabled = false;
      deliveryFormOpening = false;
    }
    return;
  }
  if (action === 'delivery-status') {
    const status = button.dataset.status;
    if (status === 'cancelled' && !confirm('Batalkan pengiriman ini? Penjualan dapat dipilih kembali.')) return;
    button.disabled = true;
    try {
      await api(`/api/deliveries/${encodeURIComponent(button.dataset.id)}/status`, { method: 'PATCH', body: JSON.stringify({ status }) });
      showNotice(`Status pengiriman: ${deliveryStatusLabels[status]}.`);
      await loadPage();
    } catch (error) {
      showNotice(error.message === 'Failed to fetch' ? 'Backend belum dapat dijangkau.' : error.message, true);
    } finally {
      button.disabled = false;
    }
    return;
  }
  if (action === 'add-uom') {
    openUomForm();
    return;
  }
  if (action === 'add-salesman') {
    if (salesmanFormOpening) return;
    salesmanFormOpening = true;
    button.disabled = true;
    try {
      const { code } = await api('/api/salesmen/new-code');
      if (typeof code !== 'string' || !/^SLM-[0-9A-F]{12}$/.test(code)) throw new Error('Kode salesman tidak tersedia.');
      openSalesmanForm(null, code);
    } catch (error) {
      showNotice(error.message, true);
    } finally {
      button.disabled = false;
      salesmanFormOpening = false;
    }
    return;
  }
  if (action === 'edit-salesman' || action === 'deactivate-salesman') {
    const salesman = state.salesmen.find((row) => row.id === button.dataset.id);
    if (!salesman) {
      showNotice('Salesman tidak ditemukan. Muat ulang halaman.', true);
      return;
    }
    if (action === 'edit-salesman') {
      openSalesmanForm(salesman);
    } else if (confirm(`Nonaktifkan salesman ${salesman.name}?`)) {
      button.disabled = true;
      try {
        await api(`/api/salesmen/${encodeURIComponent(salesman.id)}`, { method: 'DELETE' });
        showNotice('Salesman berhasil dinonaktifkan.');
        await loadPage();
      } catch (error) {
        showNotice(error.message, true);
      } finally {
        button.disabled = false;
      }
    }
    return;
  }
  if (action === 'add-driver') {
    if (driverFormOpening) return;
    driverFormOpening = true;
    button.disabled = true;
    try {
      const { code } = await api('/api/drivers/new-code');
      if (typeof code !== 'string' || !/^DRV-[0-9A-F]{12}$/.test(code)) throw new Error('Kode driver tidak tersedia.');
      openDriverForm(null, code);
    } catch (error) {
      showNotice(error.message, true);
    } finally {
      button.disabled = false;
      driverFormOpening = false;
    }
    return;
  }
  if (action === 'edit-driver' || action === 'deactivate-driver') {
    const driver = state.drivers.find((row) => row.id === button.dataset.id);
    if (!driver) {
      showNotice('Driver tidak ditemukan. Muat ulang halaman.', true);
      return;
    }
    if (action === 'edit-driver') {
      openDriverForm(driver);
    } else if (confirm(`Nonaktifkan driver ${driver.name}?`)) {
      try {
        await api(`/api/drivers/${encodeURIComponent(driver.id)}`, { method: 'DELETE' });
        showNotice('Driver berhasil dinonaktifkan.');
        await loadPage();
      } catch (error) {
        showNotice(error.message, true);
      }
    }
    return;
  }
  if (action === 'edit-uom') {
    const record = state.uom.find((item) => item.uom === button.dataset.code);
    if (!record) {
      showNotice('UOM tidak ditemukan. Muat ulang halaman.', true);
      return;
    }
    openUomForm(record);
    return;
  }
  if (action === 'add-discount-tier') {
    openDiscountTierForm();
    return;
  }
  if (action === 'edit-discount-tier' || action === 'delete-discount-tier') {
    const tier = state.discountTiers.find((item) => item.id === button.dataset.id);
    if (!tier) {
      showNotice('Strata diskon tidak ditemukan. Muat ulang halaman.', true);
      return;
    }
    if (action === 'edit-discount-tier') {
      openDiscountTierForm(tier);
    } else if (confirm(`Hapus strata diskon ${tier.scope === 'total' ? 'total belanja' : tier.product_name}?`)) {
      try {
        await api(`/api/discount-tiers/${encodeURIComponent(tier.id)}`, { method: 'DELETE' });
        showNotice('Strata diskon berhasil dihapus.');
        await loadPage();
      } catch (error) {
        showNotice(error.message, true);
      }
    }
    return;
  }
  if (action === 'toggle-group') {
    const id = button.dataset.group;
    setGroupOpen(id, !document.getElementById(id).classList.contains('open'));
    return;
  }
  if (action === 'receive-purchase' || action === 'view-purchase-receipt' || action === 'purchase-payment') {
    try {
      if (action === 'receive-purchase') await openPurchaseReceiptForm(button.dataset.id);
      else if (action === 'purchase-payment') await openPurchasePaymentForm(button.dataset.id);
      else await openPurchaseReceiptDetails(button.dataset.id);
    } catch (error) {
      showNotice(error.message, true);
    }
    return;
  }
  if (action === 'print-sale' || action === 'print-invoice') {
    let printWindow;
    try {
      printWindow = openSalePrintWindow();
      await printSavedSale(printWindow, button.dataset.id, action === 'print-invoice');
    } catch (error) {
      if (printWindow) printWindow.close();
      showNotice(error.message, true);
    }
    return;
  }
  if (['sale-category', 'sale-select', 'sale-remove'].includes(action)) {
    handleSaleAction(button);
    return;
  }
  if (action === 'close-modal') {
    if (!masterImportSaving && !purchaseSaving && !purchasePaymentSaving && !saleSaving && !driverSaving && !salesmanSaving && !routeMappingSaving && !opnameSaving && !returnSaving && !trackingStoreSaving) closeModal();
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
        await addPurchase();
      } else if (button.dataset.resource === 'sales') {
        [state.customers, state.products, state.discountTiers] = await Promise.all([api('/api/customers'), api('/api/products'), api('/api/discount-tiers?active=1')]);
        openSaleForm();
      } else {
        openEntityForm(button.dataset.resource);
      }
    } catch (error) {
      showNotice(error.message, true);
    }
  } else if (action === 'edit') {
    const collection = button.dataset.resource;
    const rows = collection === 'customers' ? state.customers : state.suppliers;
    try {
      openEntityForm(collection, rows.find((item) => item.id === button.dataset.id));
    } catch (error) {
      showNotice(error.message, true);
    }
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

document.addEventListener('input', (event) => {
  const input = event.target;
  if (input.id === 'discount-minimum') {
    updateDiscountForm();
  } else if (input.id === 'sale-search') {
    renderTransactionCatalog('sale', saleCategory, 'price');
  } else if (input.dataset && 'opnameCount' in input.dataset) {
    updateOpnameDifference(input.closest('[data-opname-row]'));
  } else if (input.dataset && 'saleQuantity' in input.dataset) {
    const item = saleItems[Number(input.dataset.index)];
    if (!item || !saleLevels.includes(input.dataset.level)) return;
    item.quantities[input.dataset.level] = input.value;
    updateSaleTotal();
  }
});

document.addEventListener('change', (event) => {
  const input = event.target;
  if (input.id === 'discount-scope' || input.id === 'discount-type' || input.id === 'discount-unit') updateDiscountForm();
  if (input.id !== 'discount-product') return;
  const product = state.products.find((row) => row.id === input.value);
  document.getElementById('discount-unit').innerHTML = product ? productUnitOptions(product, 'kecil') : '<option value="">Pilih produk terlebih dahulu</option>';
  updateDiscountForm();
});

document.getElementById('modal-backdrop').addEventListener('click', (event) => {
  if (event.target.id === 'modal-backdrop' && !masterImportSaving && !purchaseSaving && !purchasePaymentSaving && !saleSaving && !driverSaving && !salesmanSaving && !routeMappingSaving && !opnameSaving && !trackingStoreSaving) closeModal();
});

initialize();
