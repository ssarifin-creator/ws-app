const apiBaseUrl = (window.ACCOUNTING_API_URL || 'http://localhost:3110').replace(/\/$/, '');
const moneyFormat = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 });
const pageTitles = {
  dashboard: 'Dashboard',
  accounts: 'Daftar akun',
  journals: 'Jurnal umum',
  ledger: 'Buku besar',
  'trial-balance': 'Neraca saldo',
  'profit-loss': 'Laba rugi',
  'balance-sheet': 'Neraca'
};
const accountTypeNames = {
  asset: 'Aset',
  liability: 'Liabilitas',
  equity: 'Ekuitas',
  revenue: 'Pendapatan',
  expense: 'Beban'
};
const state = { page: 'dashboard', accounts: [] };
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);
const money = (value) => moneyFormat.format(Number(value || 0));
const today = () => new Date().toISOString().slice(0, 10);
const displayDate = (value) => {
  const date = String(value || '').slice(0, 10);
  return date ? new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium' }).format(new Date(`${date}T12:00:00`)) : '-';
};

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
        <div class="brand"><img class="brand-logo" src="/images/wisdom-sun-logo.png" alt="Logo Wisdom Sun"><span><strong>WS Accounting</strong><small>AKUNTANSI USAHA</small></span></div>
        <h1>${setup ? 'Buat Admin Pertama' : 'Masuk ke WS Accounting'}</h1>
        <p>${setup ? 'Buat akun admin untuk mulai mencatat transaksi akuntansi.' : 'Masuk menggunakan akun admin.'}</p>
        ${message ? `<div class="form-error" role="alert">${escapeHtml(message)}</div>` : ''}
        <form class="form-grid" data-form="auth" data-mode="${setup ? 'setup' : 'login'}">
          <div class="field"><label for="auth-email">Email admin</label><input id="auth-email" name="email" type="email" maxlength="254" autocomplete="username" required></div>
          <div class="field"><label for="auth-password">Password</label><input id="auth-password" name="password" type="password" minlength="8" maxlength="72" autocomplete="${setup ? 'new-password' : 'current-password'}" required>
            ${setup ? '<small>Minimal 8 karakter. Akun admin pertama disimpan pada schema ws_acc.</small>' : ''}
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
    if (['accounts', 'journals', 'ledger'].includes(state.page)) {
      state.accounts = await api('/api/accounts');
    }
    if (state.page === 'dashboard') {
      renderDashboard(await api('/api/dashboard'));
    } else if (state.page === 'accounts') {
      renderAccounts(state.accounts);
    } else if (state.page === 'journals') {
      renderJournals(await api('/api/journals'));
    } else if (state.page === 'ledger') {
      renderLedgerPage();
    } else if (state.page === 'trial-balance') {
      renderTrialBalancePage();
    } else if (state.page === 'profit-loss') {
      renderProfitLossPage();
    } else if (state.page === 'balance-sheet') {
      renderBalanceSheetPage();
    }
  } catch (error) {
    content.innerHTML = `<div class="panel empty">${escapeHtml(error.message)}</div>`;
  }
}

function renderDashboard(data) {
  const summary = data.summary;
  const rows = data.recentEntries.map((entry) => `
    <tr><td><strong>${escapeHtml(entry.entry_number)}</strong></td><td>${escapeHtml(entry.description)}</td>
      <td>${displayDate(entry.entry_date)}</td><td>${money(entry.total)}</td>
      <td><button class="button secondary small" data-action="view-journal" data-id="${entry.id}">Detail</button></td></tr>`);
  document.getElementById('page-content').innerHTML = `
    <div class="cards">
      <article class="stat-card"><span>Total aset</span><strong>${money(summary.totalAssets)}</strong></article>
      <article class="stat-card"><span>Pendapatan bulan ini</span><strong>${money(summary.monthRevenue)}</strong></article>
      <article class="stat-card"><span>Beban bulan ini</span><strong>${money(summary.monthExpense)}</strong></article>
      <article class="stat-card"><span>Laba bulan ini</span><strong>${money(summary.monthProfit)}</strong></article>
    </div>
    <section class="panel">
      <div class="panel-header"><h3>Jurnal terbaru</h3><button class="button secondary small" data-page="journals">Lihat semua</button></div>
      ${table(['Nomor', 'Keterangan', 'Tanggal', 'Debit / Kredit', 'Aksi'], rows, 'Belum ada jurnal. Buat jurnal pertama untuk mulai mencatat transaksi.')}
    </section>`;
}

function renderAccounts(accounts) {
  const rows = accounts.map((account) => `
    <tr><td><strong>${escapeHtml(account.code)}</strong></td><td>${escapeHtml(account.name)}</td>
      <td><span class="badge">${accountTypeNames[account.type]}</span></td></tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('Daftar akun', 'Kelola bagan akun yang digunakan pada jurnal dan laporan.', '<button class="button" data-action="toggle-account-form">+ Tambah akun</button>')}
    <section class="panel panel-body" id="account-form-panel" hidden>
      <form class="form-grid" data-form="account">
        <div class="report-filter">
          <div class="field"><label>Kode akun</label><input name="code" maxlength="20" required></div>
          <div class="field"><label>Nama akun</label><input name="name" maxlength="120" required></div>
          <div class="field"><label>Kategori</label><select name="type" required>${Object.entries(accountTypeNames).map(([key, label]) => `<option value="${key}">${label}</option>`).join('')}</select></div>
          <button class="button" type="submit">Simpan akun</button>
        </div>
      </form>
    </section>
    <section class="panel">${table(['Kode', 'Nama akun', 'Kategori'], rows, 'Belum ada akun.')}</section>`;
}

function accountOptions(selected = '') {
  return `<option value="">Pilih akun</option>${state.accounts.map((account) => `
    <option value="${account.id}" ${account.id === selected ? 'selected' : ''}>${escapeHtml(account.code)} - ${escapeHtml(account.name)}</option>`).join('')}`;
}

function journalLine() {
  return `<div class="journal-line" data-journal-line>
    <div class="field"><label>Akun</label><select name="accountId" required>${accountOptions()}</select></div>
    <div class="field"><label>Keterangan baris</label><input name="lineDescription" maxlength="300"></div>
    <div class="field"><label>Debit</label><input name="debit" type="number" min="0" step="0.01" value="0" required></div>
    <div class="field"><label>Kredit</label><input name="credit" type="number" min="0" step="0.01" value="0" required></div>
    <button class="icon-button" type="button" data-action="remove-journal-line" aria-label="Hapus baris">×</button>
  </div>`;
}

function updateJournalTotals() {
  const form = document.querySelector('[data-form="journal"]');
  if (!form) return;
  const debit = [...form.querySelectorAll('[name="debit"]')].reduce((sum, input) => sum + (Number(input.value) || 0), 0);
  const credit = [...form.querySelectorAll('[name="credit"]')].reduce((sum, input) => sum + (Number(input.value) || 0), 0);
  const difference = Math.round((debit - credit) * 100) / 100;
  const indicator = form.querySelector('[data-balance-status]');
  indicator.textContent = difference === 0 && debit > 0 ? 'Seimbang' : `Selisih ${money(Math.abs(difference))}`;
  indicator.classList.toggle('error-text', difference !== 0 || debit === 0);
  form.querySelector('[type="submit"]').disabled = difference !== 0 || debit === 0;
}

function journalForm() {
  return `<section class="panel panel-body">
    <form class="form-grid" data-form="journal">
      <div class="report-filter">
        <div class="field"><label>Tanggal</label><input name="date" type="date" value="${today()}" required></div>
        <div class="field"><label>Keterangan jurnal</label><input name="description" maxlength="500" required></div>
      </div>
      <div class="journal-lines">${journalLine()}${journalLine()}</div>
      <div class="modal-actions"><button class="button secondary" type="button" data-action="add-journal-line">+ Baris</button>
        <span class="journal-totals">Debit <strong data-total-debit>Rp0</strong> Kredit <strong data-total-credit>Rp0</strong> <strong data-balance-status>Belum seimbang</strong></span></div>
      <div class="modal-actions"><span class="muted">Jurnal tersimpan tidak dapat diedit atau dihapus.</span><button class="button" type="submit" disabled>Simpan jurnal</button></div>
    </form>
  </section>`;
}

function renderJournals(entries) {
  const rows = entries.map((entry) => `
    <tr><td><strong>${escapeHtml(entry.entry_number)}</strong></td><td>${displayDate(entry.entry_date)}</td>
      <td>${escapeHtml(entry.description)}</td><td>${Number(entry.line_count)} baris</td><td>${money(entry.total)}</td>
      <td><button class="button secondary small" data-action="view-journal" data-id="${entry.id}">Detail</button></td></tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('Jurnal umum', 'Catat transaksi dengan prinsip debit dan kredit yang seimbang.', '<button class="button" data-action="toggle-journal-form">+ Jurnal</button>')}
    <div id="journal-form-container" hidden>${journalForm()}</div>
    <section class="panel">${table(['Nomor jurnal', 'Tanggal', 'Keterangan', 'Baris', 'Total', 'Aksi'], rows, 'Belum ada jurnal.')}</section>`;
}

function renderLedgerPage() {
  document.getElementById('page-content').innerHTML = `
    ${heading('Buku besar', 'Telusuri mutasi dan saldo berjalan pada setiap akun.')}
    <form class="report-filter" data-form="ledger">
      <div class="field"><label>Akun</label><select name="accountId" required>${accountOptions()}</select></div>
      <div class="field"><label>Dari tanggal</label><input name="from" type="date" value="${today().slice(0, 8)}01" required></div>
      <div class="field"><label>Sampai tanggal</label><input name="to" type="date" value="${today()}" required></div>
      <button class="button" type="submit">Tampilkan</button>
    </form>
    <div id="report-results"></div>`;
}

function renderLedger(data) {
  const rows = data.entries.map((entry) => `
    <tr><td>${displayDate(entry.entry_date)}</td><td>${escapeHtml(entry.entry_number)}</td>
      <td>${escapeHtml(entry.entry_description)}${entry.line_description ? ` — ${escapeHtml(entry.line_description)}` : ''}</td>
      <td>${money(entry.debit)}</td><td>${money(entry.credit)}</td><td><strong>${money(entry.balance)}</strong></td></tr>`);
  document.getElementById('report-results').innerHTML = `
    <section class="panel">
      <div class="panel-header"><h3>${escapeHtml(data.account.code)} - ${escapeHtml(data.account.name)}</h3><span>Saldo awal: <strong>${money(data.openingBalance)}</strong></span></div>
      ${table(['Tanggal', 'Nomor jurnal', 'Keterangan', 'Debit', 'Kredit', 'Saldo'], rows, 'Tidak ada mutasi pada periode ini.')}
    </section>`;
}

function renderTrialBalancePage() {
  document.getElementById('page-content').innerHTML = `
    ${heading('Neraca saldo', 'Saldo akun berdasarkan seluruh jurnal sampai tanggal yang dipilih.')}
    <form class="report-filter" data-form="trial-balance">
      <div class="field"><label>Sampai tanggal</label><input name="asOf" type="date" value="${today()}" required></div>
      <button class="button" type="submit">Tampilkan</button>
    </form>
    <div id="report-results"></div>`;
}

function renderTrialBalance(data) {
  const rows = data.accounts.map((account) => {
    const balance = Number(account.balance);
    const debitNormal = account.type === 'asset' || account.type === 'expense';
    const debitBalance = debitNormal ? Math.max(balance, 0) : Math.max(-balance, 0);
    const creditBalance = debitNormal ? Math.max(-balance, 0) : Math.max(balance, 0);
    return `<tr><td>${escapeHtml(account.code)}</td><td>${escapeHtml(account.name)}</td><td>${accountTypeNames[account.type]}</td>
      <td>${debitBalance ? money(debitBalance) : '-'}</td><td>${creditBalance ? money(creditBalance) : '-'}</td></tr>`;
  });
  const totals = data.accounts.reduce((result, account) => {
    const balance = Number(account.balance);
    const debitNormal = account.type === 'asset' || account.type === 'expense';
    result.debit += debitNormal ? Math.max(balance, 0) : Math.max(-balance, 0);
    result.credit += debitNormal ? Math.max(-balance, 0) : Math.max(balance, 0);
    return result;
  }, { debit: 0, credit: 0 });
  document.getElementById('report-results').innerHTML = `
    <section class="panel">
      <div class="panel-header"><h3>Neraca saldo per ${displayDate(data.asOf)}</h3></div>
      ${table(['Kode', 'Nama akun', 'Kategori', 'Saldo debit', 'Saldo kredit'], rows)}
      <div class="panel-header"><strong>Total</strong><strong>${money(totals.debit)} / ${money(totals.credit)}</strong></div>
    </section>`;
}

function renderProfitLossPage() {
  document.getElementById('page-content').innerHTML = `
    ${heading('Laporan laba rugi', 'Ringkasan pendapatan dan beban untuk suatu periode.')}
    <form class="report-filter" data-form="profit-loss">
      <div class="field"><label>Dari tanggal</label><input name="from" type="date" value="${today().slice(0, 8)}01" required></div>
      <div class="field"><label>Sampai tanggal</label><input name="to" type="date" value="${today()}" required></div>
      <button class="button" type="submit">Tampilkan</button>
    </form>
    <div id="report-results"></div>`;
}

function reportRows(accounts) {
  return accounts.map((account) => `<tr><td>${escapeHtml(account.code)}</td><td>${escapeHtml(account.name)}</td><td>${money(account.balance)}</td></tr>`);
}

function renderProfitLoss(data) {
  document.getElementById('report-results').innerHTML = `
    <section class="panel">
      <div class="panel-header"><h3>Periode ${displayDate(data.from)} – ${displayDate(data.to)}</h3></div>
      ${table(['Kode', 'Akun pendapatan', 'Jumlah'], reportRows(data.revenue), 'Belum ada pendapatan pada periode ini.')}
      <div class="panel-header"><strong>Total pendapatan</strong><strong>${money(data.totalRevenue)}</strong></div>
      ${table(['Kode', 'Akun beban', 'Jumlah'], reportRows(data.expenses), 'Belum ada beban pada periode ini.')}
      <div class="panel-header"><strong>Total beban</strong><strong>${money(data.totalExpenses)}</strong></div>
      <div class="panel-header"><strong>${Number(data.netIncome) >= 0 ? 'Laba bersih' : 'Rugi bersih'}</strong><strong>${money(Math.abs(data.netIncome))}</strong></div>
    </section>`;
}

function renderBalanceSheetPage() {
  document.getElementById('page-content').innerHTML = `
    ${heading('Neraca', 'Posisi aset, liabilitas, dan ekuitas sampai tanggal yang dipilih.')}
    <form class="report-filter" data-form="balance-sheet">
      <div class="field"><label>Per tanggal</label><input name="asOf" type="date" value="${today()}" required></div>
      <button class="button" type="submit">Tampilkan</button>
    </form>
    <div id="report-results"></div>`;
}

function renderBalanceSheet(data) {
  const equityRows = reportRows(data.equity);
  equityRows.push(`<tr><td>-</td><td>Laba berjalan</td><td>${money(data.currentEarnings)}</td></tr>`);
  document.getElementById('report-results').innerHTML = `
    <section class="panel">
      <div class="panel-header"><h3>Posisi keuangan per ${displayDate(data.asOf)}</h3></div>
      ${table(['Kode', 'Aset', 'Jumlah'], reportRows(data.assets), 'Belum ada saldo aset.')}
      <div class="panel-header"><strong>Total aset</strong><strong>${money(data.totalAssets)}</strong></div>
      ${table(['Kode', 'Liabilitas', 'Jumlah'], reportRows(data.liabilities), 'Belum ada saldo liabilitas.')}
      ${table(['Kode', 'Ekuitas', 'Jumlah'], equityRows)}
      <div class="panel-header"><strong>Total liabilitas dan ekuitas</strong><strong>${money(data.totalLiabilitiesAndEquity)}</strong></div>
      <div class="panel-header"><span>Selisih pemeriksaan</span><strong>${money(Number(data.totalAssets) - Number(data.totalLiabilitiesAndEquity))}</strong></div>
    </section>`;
}

function openJournalDetails(entry) {
  document.getElementById('modal-title').textContent = `${entry.entry_number} - ${entry.description}`;
  document.getElementById('modal-content').innerHTML = `
    <p class="muted">Tanggal: ${displayDate(entry.entry_date)}</p>
    ${table(['Akun', 'Keterangan', 'Debit', 'Kredit'], entry.lines.map((line) => `
      <tr><td>${escapeHtml(line.code)} - ${escapeHtml(line.account_name)}</td><td>${escapeHtml(line.description || '-')}</td>
        <td>${money(line.debit)}</td><td>${money(line.credit)}</td></tr>`))}
    <div class="panel-header"><strong>Total</strong><strong>${money(entry.lines.reduce((sum, line) => sum + Number(line.debit), 0))}</strong></div>`;
  document.getElementById('modal-backdrop').hidden = false;
}

function closeModal() {
  document.getElementById('modal-backdrop').hidden = true;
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
    } else if (form.dataset.form === 'account') {
      const data = Object.fromEntries(new FormData(form).entries());
      await api('/api/accounts', { method: 'POST', body: JSON.stringify(data) });
      showNotice('Akun berhasil ditambahkan.');
      await loadPage();
    } else if (form.dataset.form === 'journal') {
      const lines = [...form.querySelectorAll('[data-journal-line]')].map((row) => ({
        accountId: row.querySelector('[name="accountId"]').value,
        description: row.querySelector('[name="lineDescription"]').value,
        debit: Number(row.querySelector('[name="debit"]').value || 0),
        credit: Number(row.querySelector('[name="credit"]').value || 0)
      }));
      const result = await api('/api/journals', {
        method: 'POST',
        body: JSON.stringify({ date: form.elements.date.value, description: form.elements.description.value, lines })
      });
      showNotice(`Jurnal ${result.entryNumber} berhasil dicatat.`);
      await loadPage();
    } else if (form.dataset.form === 'ledger') {
      const params = new URLSearchParams(new FormData(form));
      renderLedger(await api(`/api/reports/ledger?${params}`));
    } else if (form.dataset.form === 'trial-balance') {
      const params = new URLSearchParams(new FormData(form));
      renderTrialBalance(await api(`/api/reports/trial-balance?${params}`));
    } else if (form.dataset.form === 'profit-loss') {
      const params = new URLSearchParams(new FormData(form));
      renderProfitLoss(await api(`/api/reports/profit-loss?${params}`));
    } else if (form.dataset.form === 'balance-sheet') {
      const params = new URLSearchParams(new FormData(form));
      renderBalanceSheet(await api(`/api/reports/balance-sheet?${params}`));
    }
  } catch (error) {
    const message = error.message === 'Failed to fetch' ? 'Backend belum dapat dijangkau.' : error.message;
    if (form.dataset.form === 'auth') {
      const values = Object.fromEntries(new FormData(form).entries());
      renderAuth(form.dataset.mode, message);
      const email = document.querySelector('[data-form="auth"] [name="email"]');
      if (email) email.value = values.email || '';
    } else {
      showNotice(message, true);
    }
  } finally {
    if (submitButton && submitButton.isConnected) submitButton.disabled = false;
    updateJournalTotals();
  }
});

document.addEventListener('input', (event) => {
  if (event.target.closest('[data-form="journal"]')) updateJournalTotals();
});

document.addEventListener('change', (event) => {
  if (event.target.closest('[data-form="journal"]')) updateJournalTotals();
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
  } else if (button.dataset.action === 'toggle-account-form') {
    document.getElementById('account-form-panel').hidden = !document.getElementById('account-form-panel').hidden;
  } else if (button.dataset.action === 'toggle-journal-form') {
    const container = document.getElementById('journal-form-container');
    container.hidden = !container.hidden;
    updateJournalTotals();
  } else if (button.dataset.action === 'add-journal-line') {
    document.querySelector('.journal-lines').insertAdjacentHTML('beforeend', journalLine());
    updateJournalTotals();
  } else if (button.dataset.action === 'remove-journal-line') {
    const lines = document.querySelectorAll('[data-journal-line]');
    if (lines.length <= 2) {
      showNotice('Jurnal harus memiliki minimal dua baris.', true);
      return;
    }
    button.closest('[data-journal-line]').remove();
    updateJournalTotals();
  } else if (button.dataset.action === 'view-journal') {
    try {
      openJournalDetails(await api(`/api/journals/${button.dataset.id}`));
    } catch (error) {
      showNotice(error.message, true);
    }
  } else if (button.dataset.action === 'close-modal') {
    closeModal();
  }
});

document.getElementById('modal-backdrop').addEventListener('click', (event) => {
  if (event.target.id === 'modal-backdrop') closeModal();
});

initialize();
