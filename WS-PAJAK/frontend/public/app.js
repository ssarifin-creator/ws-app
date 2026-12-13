const apiBaseUrl = (window.TAX_API_URL || 'http://localhost:3112').replace(/\/$/, '');
const moneyFormat = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 });
const pageTitles = {
  dashboard: 'Dashboard',
  profile: 'Profil wajib pajak',
  records: 'Pencatatan pajak',
  payments: 'Pembayaran',
  reports: 'Laporan periode'
};
const taxTypes = ['PPN', 'PPh 21', 'PPh 22', 'PPh 23', 'PPh Final', 'PPh 25', 'PPh 26', 'PPh 29', 'Lainnya'];
const state = { page: 'dashboard', period: new Date().toISOString().slice(0, 7) };
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);
const money = (value) => moneyFormat.format(Number(value || 0));
const today = () => new Date().toISOString().slice(0, 10);
const periodNow = () => today().slice(0, 7);
const displayDate = (value) => {
  const date = String(value || '').slice(0, 10);
  return date ? new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium' }).format(new Date(`${date}T12:00:00`)) : '-';
};
const typeOptions = (selected = '') => taxTypes.map((type) => `
  <option value="${type}" ${type === selected ? 'selected' : ''}>${type}</option>`).join('');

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
  document.getElementById('app-shell').hidden = true;
  document.getElementById('auth-root').innerHTML = `
    <main class="auth-screen">
      <section class="auth-card">
        <div class="brand"><img class="brand-logo" src="/images/wisdom-sun-logo.png" alt="Logo Wisdom Sun"><span><strong>WS Pajak</strong><small>ADMINISTRASI PAJAK</small></span></div>
        <h1>${setup ? 'Buat Admin Pertama' : 'Masuk ke WS Pajak'}</h1>
        <p>${setup ? 'Buat akun admin untuk mulai mengelola pencatatan pajak.' : 'Masuk menggunakan akun admin.'}</p>
        ${message ? `<div class="form-error" role="alert">${escapeHtml(message)}</div>` : ''}
        <form class="form-grid" data-form="auth" data-mode="${setup ? 'setup' : 'login'}">
          <div class="field"><label for="auth-email">Email admin</label><input id="auth-email" name="email" type="email" maxlength="254" autocomplete="username" required></div>
          <div class="field"><label for="auth-password">Password</label><input id="auth-password" name="password" type="password" minlength="8" maxlength="72" autocomplete="${setup ? 'new-password' : 'current-password'}" required>
            ${setup ? '<small>Minimal 8 karakter. Data tersimpan pada schema ws_pajak.</small>' : ''}
          </div>
          <button class="button" type="submit">${setup ? 'Buat akun admin' : 'Masuk'}</button>
        </form>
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

function heading(title, description, action = '') {
  return `<div class="page-heading"><div><h2>${title}</h2><p>${description}</p></div>${action}</div>`;
}

function table(headers, rows, emptyMessage = 'Belum ada data.') {
  if (!rows.length) return `<div class="empty">${escapeHtml(emptyMessage)}</div>`;
  return `<div class="table-wrap"><table><thead><tr>${headers.map((header) => `<th>${header}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

async function loadPage() {
  setActivePage(state.page);
  const content = document.getElementById('page-content');
  content.innerHTML = '<div class="panel empty">Memuat data...</div>';
  try {
    if (state.page === 'dashboard') {
      renderDashboard(await api('/api/dashboard'));
    } else if (state.page === 'profile') {
      renderProfile(await api('/api/profile'));
    } else if (state.page === 'records') {
      const period = state.period;
      renderRecords(await api(`/api/tax-records?period=${encodeURIComponent(period)}`), period);
    } else if (state.page === 'payments') {
      const period = state.period;
      renderPayments(await api(`/api/tax-payments?period=${encodeURIComponent(period)}`), period);
    } else if (state.page === 'reports') {
      renderReportPage();
    }
  } catch (error) {
    content.innerHTML = `<div class="panel empty">${escapeHtml(error.message)}</div>`;
  }
}

function renderDashboard(data) {
  const summary = data.summary;
  document.getElementById('page-content').innerHTML = `
    ${heading(escapeHtml(data.taxpayerName || 'Ringkasan pajak'), `Ringkasan pencatatan untuk periode ${escapeHtml(data.period)}.`, '<button class="button secondary" data-page="reports">Laporan periode</button>')}
    <div class="disclaimer">Nilai pajak dicatat berdasarkan input pengguna. Aplikasi tidak menghitung tarif berdasarkan peraturan atau menggantikan pemeriksaan konsultan pajak.</div>
    <div class="cards">
      <article class="stat-card"><span>Kewajiban tercatat</span><strong>${money(summary.payable)}</strong></article>
      <article class="stat-card"><span>Kredit pajak</span><strong>${money(summary.credits)}</strong></article>
      <article class="stat-card"><span>Pembayaran</span><strong>${money(summary.paid)}</strong></article>
      <article class="stat-card"><span>Saldo kewajiban bersih</span><strong>${money(summary.outstanding)}</strong></article>
    </div>
    <section class="panel">
      <div class="panel-header"><h3>Periode ${escapeHtml(data.period)}</h3><span>${Number(summary.recordCount)} catatan pajak</span></div>
      <div class="panel-body"><button class="button" data-page="records">+ Catat pajak</button>
        <button class="button secondary" data-page="payments">Catat pembayaran</button></div>
    </section>`;
}

function renderProfile(profile) {
  document.getElementById('page-content').innerHTML = `
    ${heading('Profil wajib pajak', 'Informasi identitas untuk referensi internal dan laporan.')}
    <section class="panel panel-body">
      <form class="form-grid" data-form="profile">
        <div class="tax-form-grid">
          <div class="field"><label>Nama wajib pajak / badan</label><input name="name" maxlength="200" value="${escapeHtml(profile.name)}" required></div>
          <div class="field"><label>NPWP / NIK</label><input name="npwp" maxlength="32" value="${escapeHtml(profile.npwp)}"></div>
          <div class="field"><label>Email</label><input name="email" type="email" maxlength="254" value="${escapeHtml(profile.email)}"></div>
          <div class="field"><label>Nomor telepon</label><input name="phone" type="tel" maxlength="32" value="${escapeHtml(profile.phone)}"></div>
          <div class="field wide"><label>Alamat</label><textarea name="address" maxlength="500">${escapeHtml(profile.address)}</textarea></div>
        </div>
        <button class="button" type="submit">Simpan profil</button>
      </form>
    </section>`;
}

function recordForm() {
  return `<section class="panel panel-body record-form">
    <form class="form-grid" data-form="tax-record">
      <div class="tax-form-grid">
        <div class="field"><label>Periode pajak</label><input name="period" type="month" value="${state.period}" required></div>
        <div class="field"><label>Tanggal transaksi</label><input name="date" type="date" value="${today()}" required></div>
        <div class="field"><label>Jenis pajak</label><select name="taxType">${typeOptions('PPN')}</select></div>
        <div class="field"><label>Kategori catatan</label><select name="direction"><option value="payable">Kewajiban pajak</option><option value="credit">Kredit pajak</option></select></div>
        <div class="field"><label>Dasar pengenaan (opsional)</label><input name="taxableBase" type="number" min="0" step="0.01" value="0"></div>
        <div class="field"><label>Nilai pajak</label><input name="taxAmount" type="number" min="0.01" step="0.01" required></div>
        <div class="field wide"><label>Keterangan</label><input name="description" maxlength="300" required></div>
        <div class="field"><label>Nomor referensi</label><input name="reference" maxlength="100"></div>
        <div class="field"><label>Lawan transaksi</label><input name="counterparty" maxlength="200"></div>
        <div class="field"><label>Jatuh tempo (opsional)</label><input name="dueDate" type="date"></div>
        <div class="field wide"><label>Catatan</label><textarea name="note" maxlength="500"></textarea></div>
      </div>
      <p class="muted">Nilai pajak dimasukkan manual; tidak ada tarif atau kewajiban hukum yang dihitung otomatis.</p>
      <button class="button" type="submit">Simpan catatan pajak</button>
    </form>
  </section>`;
}

function renderRecords(records, period) {
  const rows = records.map((record) => `
    <tr><td>${displayDate(record.tax_date)}</td><td><strong>${escapeHtml(record.tax_type)}</strong></td>
      <td><span class="badge ${record.direction === 'credit' ? 'credit' : ''}">${record.direction === 'credit' ? 'Kredit pajak' : 'Kewajiban'}</span></td>
      <td>${escapeHtml(record.description)}</td><td>${escapeHtml(record.reference_number || '-')}</td>
      <td>${money(record.taxable_base)}</td><td><strong>${money(record.tax_amount)}</strong></td>
      <td>${displayDate(record.due_date)}</td></tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('Pencatatan pajak', 'Catat kewajiban dan kredit pajak per periode.', '<button class="button" data-action="toggle-record-form">+ Catatan pajak</button>')}
    <div class="disclaimer">Catatan yang tersimpan bersifat audit dan tidak dapat diedit atau dihapus. Gunakan catatan penyesuaian untuk koreksi.</div>
    <form class="filter-bar" data-form="record-filter">
      <div class="field"><label>Periode</label><input name="period" type="month" value="${escapeHtml(period)}" required></div>
      <button class="button secondary" type="submit">Tampilkan</button>
    </form>
    <div id="record-form-container" hidden>${recordForm()}</div>
    <section class="panel">${table(['Tanggal', 'Jenis', 'Kategori', 'Keterangan', 'Referensi', 'Dasar pengenaan', 'Nilai pajak', 'Jatuh tempo'], rows, `Belum ada catatan pajak untuk periode ${escapeHtml(period)}.`)}</section>`;
}

function paymentForm() {
  return `<section class="panel panel-body record-form">
    <form class="form-grid" data-form="payment">
      <div class="tax-form-grid">
        <div class="field"><label>Periode pajak</label><input name="period" type="month" value="${state.period}" required></div>
        <div class="field"><label>Jenis pajak</label><select name="taxType">${typeOptions('PPN')}</select></div>
        <div class="field"><label>Tanggal pembayaran</label><input name="date" type="date" value="${today()}" required></div>
        <div class="field"><label>Nominal pembayaran</label><input name="amount" type="number" min="0.01" step="0.01" required></div>
        <div class="field"><label>Nomor referensi</label><input name="reference" maxlength="100"></div>
        <div class="field wide"><label>Catatan</label><textarea name="note" maxlength="500"></textarea></div>
      </div>
      <p class="muted">Pembayaran tidak dapat melebihi saldo kewajiban bersih untuk jenis dan periode yang dipilih.</p>
      <button class="button" type="submit">Simpan pembayaran</button>
    </form>
  </section>`;
}

function renderPayments(payments, period) {
  const rows = payments.map((payment) => `
    <tr><td>${displayDate(payment.payment_date)}</td><td>${escapeHtml(payment.tax_type)}</td>
      <td><strong>${money(payment.amount)}</strong></td><td>${escapeHtml(payment.reference_number || '-')}</td>
      <td>${escapeHtml(payment.note || '-')}</td></tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('Pembayaran pajak', 'Catat pembayaran untuk mengurangi saldo kewajiban periode terkait.', '<button class="button" data-action="toggle-payment-form">+ Pembayaran</button>')}
    <form class="filter-bar" data-form="payment-filter">
      <div class="field"><label>Periode</label><input name="period" type="month" value="${escapeHtml(period)}" required></div>
      <button class="button secondary" type="submit">Tampilkan</button>
    </form>
    <div id="payment-form-container" hidden>${paymentForm()}</div>
    <section class="panel">${table(['Tanggal', 'Jenis pajak', 'Nominal', 'Referensi', 'Catatan'], rows, `Belum ada pembayaran untuk periode ${escapeHtml(period)}.`)}</section>`;
}

function renderReportPage() {
  document.getElementById('page-content').innerHTML = `
    ${heading('Laporan periode', 'Rekap kewajiban, kredit pajak, pembayaran, dan saldo bersih.')}
    <form class="filter-bar" data-form="report">
      <div class="field"><label>Periode pajak</label><input name="period" type="month" value="${state.period}" required></div>
      <button class="button" type="submit">Tampilkan laporan</button>
    </form>
    <div id="report-results"></div>`;
}

function renderReport(report) {
  const rows = report.rows.map((row) => `
    <tr><td><strong>${escapeHtml(row.tax_type)}</strong></td><td>${money(row.payable)}</td><td>${money(row.credits)}</td>
      <td>${money(row.paid)}</td><td><strong>${money(row.outstanding)}</strong></td>
      <td>${Number(row.record_count)}</td><td>${Number(row.payment_count)}</td></tr>`);
  document.getElementById('report-results').innerHTML = `
    <section class="panel">
      <div class="panel-header"><h3>Periode ${escapeHtml(report.period)}</h3></div>
      ${table(['Jenis pajak', 'Kewajiban', 'Kredit pajak', 'Dibayar', 'Saldo bersih', 'Catatan', 'Pembayaran'], rows, 'Belum ada data untuk periode ini.')}
      <div class="panel-header"><strong>Total periode</strong><strong>${money(report.totals.payable)} / ${money(report.totals.credits)} / ${money(report.totals.paid)} / ${money(report.totals.outstanding)}</strong></div>
    </section>`;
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
      const endpoint = form.dataset.mode === 'setup' ? '/api/setup' : '/api/login';
      const session = await api(endpoint, {
        method: 'POST',
        body: JSON.stringify(Object.fromEntries(new FormData(form).entries()))
      });
      showApplication(session.user);
      await loadPage();
    } else if (form.dataset.form === 'profile') {
      await api('/api/profile', {
        method: 'PUT',
        body: JSON.stringify(Object.fromEntries(new FormData(form).entries()))
      });
      showNotice('Profil wajib pajak berhasil disimpan.');
      await loadPage();
    } else if (form.dataset.form === 'tax-record') {
      const data = Object.fromEntries(new FormData(form).entries());
      data.taxableBase = Number(data.taxableBase || 0);
      data.taxAmount = Number(data.taxAmount);
      await api('/api/tax-records', { method: 'POST', body: JSON.stringify(data) });
      state.period = data.period;
      showNotice('Catatan pajak berhasil disimpan.');
      await loadPage();
    } else if (form.dataset.form === 'payment') {
      const data = Object.fromEntries(new FormData(form).entries());
      data.amount = Number(data.amount);
      await api('/api/tax-payments', { method: 'POST', body: JSON.stringify(data) });
      state.period = data.period;
      showNotice('Pembayaran pajak berhasil dicatat.');
      await loadPage();
    } else if (form.dataset.form === 'record-filter' || form.dataset.form === 'payment-filter') {
      state.period = form.elements.period.value;
      await loadPage();
    } else if (form.dataset.form === 'report') {
      state.period = form.elements.period.value;
      const report = await api(`/api/reports?period=${encodeURIComponent(state.period)}`);
      renderReport(report);
    }
  } catch (error) {
    const message = error.message === 'Failed to fetch' ? 'Backend belum dapat dijangkau.' : error.message;
    if (form.dataset.form === 'auth') {
      const emailValue = form.elements.email.value;
      renderAuth(form.dataset.mode, message);
      const newEmail = document.querySelector('[data-form="auth"] [name="email"]');
      if (newEmail) newEmail.value = emailValue;
    } else {
      showNotice(message, true);
    }
  } finally {
    if (submitButton && submitButton.isConnected) submitButton.disabled = false;
  }
});

document.addEventListener('click', async (event) => {
  const pageButton = event.target.closest('[data-page]');
  if (pageButton) {
    state.page = pageButton.dataset.page;
    await loadPage();
    return;
  }
  const button = event.target.closest('[data-action]');
  if (!button) return;
  if (button.dataset.action === 'logout') {
    try {
      await api('/api/logout', { method: 'POST' });
      renderAuth('login');
    } catch (error) {
      showNotice(error.message, true);
    }
  } else if (button.dataset.action === 'toggle-record-form') {
    const container = document.getElementById('record-form-container');
    container.hidden = !container.hidden;
  } else if (button.dataset.action === 'toggle-payment-form') {
    const container = document.getElementById('payment-form-container');
    container.hidden = !container.hidden;
  }
});

initialize();
