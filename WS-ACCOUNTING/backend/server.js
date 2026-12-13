require('dotenv').config();

const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const app = express();
const frontendOrigin = process.env.FRONTEND_ORIGIN || 'http://localhost:8082';
const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL })
  : null;
const SESSION_COOKIE = 'ws_acc_session';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const ACCOUNT_TYPES = new Set(['asset', 'liability', 'equity', 'revenue', 'expense']);
const sessions = new Map();
let schemaReady = false;
let schemaInitialization;

app.use((req, res, next) => {
  const origin = req.get('Origin');
  if (origin && origin !== frontendOrigin) {
    return res.status(403).json({ error: 'Origin frontend tidak diizinkan.' });
  }
  if (origin) {
    res.vary('Origin');
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return res.sendStatus(204);
  }
  next();
});
app.use(express.json({ limit: '1mb' }));

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function validateText(value, label, maxLength, required = true) {
  const text = typeof value === 'string' ? value.trim() : '';
  if ((!text && required) || text.length > maxLength) {
    throw httpError(400, `${label} ${required ? 'wajib diisi dan ' : ''}maksimal ${maxLength} karakter.`);
  }
  return text;
}

function validateEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw httpError(400, 'Alamat email tidak valid.');
  }
  return email;
}

function validatePassword(value) {
  if (typeof value !== 'string' || [...value].length < 8 || Buffer.byteLength(value, 'utf8') > 72) {
    throw httpError(400, 'Password harus minimal 8 karakter dan maksimal 72 byte UTF-8.');
  }
  return value;
}

function validId(value) {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function validateDate(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
    || Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
    throw httpError(400, `${label} tidak valid.`);
  }
  return value;
}

function optionalDate(value, fallback, label) {
  return value === undefined ? fallback : validateDate(value, label);
}

function toCents(value, label) {
  if (value === '' || value === null || value === undefined) {
    throw httpError(400, `${label} wajib diisi.`);
  }
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > 99999999999) {
    throw httpError(400, `${label} tidak valid.`);
  }
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(cents) || Math.abs(amount * 100 - cents) > 0.000001) {
    throw httpError(400, `${label} maksimal memiliki 2 angka desimal.`);
  }
  return cents;
}

function centsToAmount(cents) {
  return (cents / 100).toFixed(2);
}

const defaultAccounts = [
  ['1000', 'Kas', 'asset'],
  ['1010', 'Bank', 'asset'],
  ['1100', 'Piutang Usaha', 'asset'],
  ['1200', 'Persediaan Barang Dagang', 'asset'],
  ['1500', 'Peralatan', 'asset'],
  ['1590', 'Akumulasi Penyusutan', 'asset'],
  ['2000', 'Utang Usaha', 'liability'],
  ['2100', 'Utang Pajak', 'liability'],
  ['3000', 'Modal Pemilik', 'equity'],
  ['3100', 'Saldo Laba', 'equity'],
  ['4000', 'Penjualan', 'revenue'],
  ['4100', 'Pendapatan Jasa', 'revenue'],
  ['5000', 'Harga Pokok Penjualan', 'expense'],
  ['5100', 'Beban Gaji', 'expense'],
  ['5200', 'Beban Sewa', 'expense'],
  ['5300', 'Beban Utilitas', 'expense'],
  ['5400', 'Beban Penyusutan', 'expense'],
  ['5500', 'Beban Administrasi', 'expense']
];

async function ensureSchema() {
  if (!pool) throw httpError(503, 'DATABASE_URL belum dikonfigurasi.');
  if (schemaReady) return;
  if (!schemaInitialization) {
    schemaInitialization = (async () => {
      await pool.query(`
        CREATE SCHEMA IF NOT EXISTS ws_acc;
        CREATE TABLE IF NOT EXISTS ws_acc.users (
          id UUID PRIMARY KEY,
          email TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique ON ws_acc.users (LOWER(email));
        CREATE TABLE IF NOT EXISTS ws_acc.accounts (
          id UUID PRIMARY KEY,
          code TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          type TEXT NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS ws_acc.journal_entries (
          id UUID PRIMARY KEY,
          entry_number TEXT NOT NULL UNIQUE,
          entry_date DATE NOT NULL,
          description TEXT NOT NULL,
          created_by UUID NOT NULL REFERENCES ws_acc.users(id),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS ws_acc.journal_lines (
          id UUID PRIMARY KEY,
          journal_entry_id UUID NOT NULL REFERENCES ws_acc.journal_entries(id) ON DELETE CASCADE,
          account_id UUID NOT NULL REFERENCES ws_acc.accounts(id),
          description TEXT,
          debit NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
          credit NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
          CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))
        );
        CREATE SEQUENCE IF NOT EXISTS ws_acc.journal_entry_number_seq START 1;
        CREATE INDEX IF NOT EXISTS journal_entries_entry_date_idx ON ws_acc.journal_entries(entry_date, entry_number);
        CREATE INDEX IF NOT EXISTS journal_lines_entry_id_idx ON ws_acc.journal_lines(journal_entry_id);
        CREATE INDEX IF NOT EXISTS journal_lines_account_id_idx ON ws_acc.journal_lines(account_id);
      `);
      for (const [code, name, type] of defaultAccounts) {
        await pool.query(
          'INSERT INTO ws_acc.accounts (id, code, name, type) VALUES ($1, $2, $3, $4) ON CONFLICT (code) DO NOTHING',
          [crypto.randomUUID(), code, name, type]
        );
      }
      schemaReady = true;
    })().catch((error) => {
      schemaInitialization = null;
      throw error;
    });
  }
  await schemaInitialization;
}

function readSession(req) {
  const prefix = `${SESSION_COOKIE}=`;
  const cookie = (req.headers.cookie || '').split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  if (!cookie) return null;
  const [token, signature, ...extra] = cookie.slice(prefix.length).split('.');
  if (extra.length || !/^[a-f0-9]{64}$/.test(token || '') || !/^[a-f0-9]{64}$/.test(signature || '')) return null;
  const expected = crypto.createHmac('sha256', process.env.SESSION_SECRET || 'ws-accounting-development-secret')
    .update(token)
    .digest();
  const supplied = Buffer.from(signature, 'hex');
  if (!crypto.timingSafeEqual(expected, supplied)) return null;
  const session = sessions.get(token);
  if (!session || session.expiresAt <= Date.now()) {
    sessions.delete(token);
    return null;
  }
  return session;
}

function setSessionCookie(res, token) {
  const signature = crypto.createHmac('sha256', process.env.SESSION_SECRET || 'ws-accounting-development-secret')
    .update(token)
    .digest('hex');
  const secure = process.env.COOKIE_SECURE === 'true' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${token}.${signature}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_MS / 1000}${secure}`
  );
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

function createSession(user, res) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + SESSION_TTL_MS;
  sessions.set(token, { id: user.id, email: user.email, expiresAt });
  setSessionCookie(res, token);
  return {
    user: { id: user.id, email: user.email },
    expiresAt: new Date(expiresAt).toISOString()
  };
}

function requireAuth(req, res, next) {
  const session = readSession(req);
  if (!session) {
    clearSessionCookie(res);
    return res.status(401).json({ error: 'Silakan login kembali.' });
  }
  req.user = session;
  next();
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

app.get('/api/health', (req, res) => res.json({ databaseConfigured: Boolean(pool) }));

app.get('/api/setup', asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query('SELECT NOT EXISTS (SELECT 1 FROM ws_acc.users) AS setup_required');
  res.json({ setupRequired: rows[0].setup_required });
}));

app.post('/api/setup', asyncRoute(async (req, res) => {
  await ensureSchema();
  const email = validateEmail(req.body?.email);
  const password = validatePassword(req.body?.password);
  const passwordHash = await bcrypt.hash(password, 12);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('LOCK TABLE ws_acc.users IN EXCLUSIVE MODE');
    const { rows: countRows } = await client.query('SELECT COUNT(*)::INTEGER AS count FROM ws_acc.users');
    if (countRows[0].count > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Admin awal sudah dibuat. Silakan login.' });
    }
    const { rows } = await client.query(
      'INSERT INTO ws_acc.users (id, email, password_hash) VALUES ($1, $2, $3) RETURNING id, email',
      [crypto.randomUUID(), email, passwordHash]
    );
    await client.query('COMMIT');
    res.status(201).json(createSession(rows[0], res));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}));

app.post('/api/login', asyncRoute(async (req, res) => {
  await ensureSchema();
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = req.body?.password;
  if (!email || email.length > 254 || typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(401).json({ error: 'Email atau password salah.' });
  }
  const { rows } = await pool.query(
    'SELECT id, email, password_hash FROM ws_acc.users WHERE LOWER(email)=$1 LIMIT 1',
    [email]
  );
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Email atau password salah.' });
  }
  res.json(createSession(user, res));
}));

app.post('/api/logout', (req, res) => {
  const session = readSession(req);
  if (session) {
    const token = (req.headers.cookie || '').split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${SESSION_COOKIE}=`))
      ?.slice(SESSION_COOKIE.length + 1)
      .split('.')[0];
    if (token) sessions.delete(token);
  }
  clearSessionCookie(res);
  res.sendStatus(204);
});

app.get('/api/session', (req, res) => {
  const session = readSession(req);
  if (!session) return res.json({ authenticated: false });
  res.json({ authenticated: true, user: { id: session.id, email: session.email } });
});

app.get('/api/dashboard', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  const [summary, recentEntries] = await Promise.all([
    pool.query(`
      WITH balances AS (
        SELECT a.type,
          SUM(CASE WHEN a.type IN ('asset', 'expense') THEN l.debit - l.credit ELSE l.credit - l.debit END) AS balance
        FROM ws_acc.accounts a
        LEFT JOIN (
          SELECT jl.account_id, jl.debit, jl.credit
          FROM ws_acc.journal_lines jl
          JOIN ws_acc.journal_entries je ON je.id=jl.journal_entry_id
          WHERE je.entry_date <= CURRENT_DATE
        ) l ON l.account_id=a.id
        GROUP BY a.type
      ),
      period AS (
        SELECT a.type,
          SUM(CASE WHEN a.type='revenue' THEN l.credit-l.debit ELSE l.debit-l.credit END) AS balance
        FROM ws_acc.accounts a
        JOIN ws_acc.journal_lines l ON l.account_id=a.id
        JOIN ws_acc.journal_entries je ON je.id=l.journal_entry_id
        WHERE a.type IN ('revenue', 'expense')
          AND je.entry_date >= date_trunc('month', CURRENT_DATE)::date
          AND je.entry_date < CURRENT_DATE + INTERVAL '1 day'
        GROUP BY a.type
      )
      SELECT
        COALESCE((SELECT balance FROM balances WHERE type='asset'), 0) AS total_assets,
        COALESCE((SELECT balance FROM period WHERE type='revenue'), 0) AS month_revenue,
        COALESCE((SELECT balance FROM period WHERE type='expense'), 0) AS month_expense
    `),
    pool.query(`
      SELECT je.id, je.entry_number, je.entry_date, je.description,
        COALESCE(SUM(jl.debit), 0) AS total
      FROM ws_acc.journal_entries je
      LEFT JOIN ws_acc.journal_lines jl ON jl.journal_entry_id=je.id
      GROUP BY je.id
      ORDER BY je.entry_date DESC, je.entry_number DESC
      LIMIT 8
    `)
  ]);
  const totals = summary.rows[0];
  res.json({
    summary: {
      totalAssets: totals.total_assets,
      monthRevenue: totals.month_revenue,
      monthExpense: totals.month_expense,
      monthProfit: Number(totals.month_revenue) - Number(totals.month_expense)
    },
    recentEntries: recentEntries.rows
  });
}));

app.get('/api/accounts', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query('SELECT id, code, name, type FROM ws_acc.accounts ORDER BY code');
  res.json(rows);
}));

app.post('/api/accounts', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  const code = validateText(req.body?.code, 'Kode akun', 20).toUpperCase();
  if (!/^[A-Za-z0-9.-]+$/.test(code)) throw httpError(400, 'Kode akun hanya boleh berisi huruf, angka, titik, dan tanda hubung.');
  const name = validateText(req.body?.name, 'Nama akun', 120);
  const type = req.body?.type;
  if (!ACCOUNT_TYPES.has(type)) throw httpError(400, 'Kategori akun tidak valid.');
  const { rows } = await pool.query(
    'INSERT INTO ws_acc.accounts (id, code, name, type) VALUES ($1, $2, $3, $4) RETURNING id, code, name, type',
    [crypto.randomUUID(), code, name, type]
  );
  res.status(201).json(rows[0]);
}));

app.get('/api/journals', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  const today = new Date().toISOString().slice(0, 10);
  const from = optionalDate(req.query.from, '0001-01-01', 'Tanggal awal');
  const to = optionalDate(req.query.to, today, 'Tanggal akhir');
  if (from > to) throw httpError(400, 'Rentang tanggal jurnal tidak valid.');
  const { rows } = await pool.query(`
    SELECT je.id, je.entry_number, je.entry_date, je.description,
      COUNT(jl.id)::INTEGER AS line_count, COALESCE(SUM(jl.debit), 0) AS total
    FROM ws_acc.journal_entries je
    JOIN ws_acc.journal_lines jl ON jl.journal_entry_id=je.id
    WHERE je.entry_date BETWEEN $1::date AND $2::date
    GROUP BY je.id
    ORDER BY je.entry_date DESC, je.entry_number DESC
    LIMIT 500
  `, [from, to]);
  res.json(rows);
}));

app.get('/api/journals/:id', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID jurnal tidak valid.');
  const { rows: entryRows } = await pool.query(
    'SELECT id, entry_number, entry_date, description, created_at FROM ws_acc.journal_entries WHERE id=$1',
    [req.params.id]
  );
  if (!entryRows.length) throw httpError(404, 'Jurnal tidak ditemukan.');
  const { rows: lines } = await pool.query(`
    SELECT jl.id, jl.description, jl.debit, jl.credit, a.id AS account_id, a.code, a.name AS account_name
    FROM ws_acc.journal_lines jl
    JOIN ws_acc.accounts a ON a.id=jl.account_id
    WHERE jl.journal_entry_id=$1
    ORDER BY a.code, jl.id
  `, [req.params.id]);
  res.json({ ...entryRows[0], lines });
}));

app.post('/api/journals', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  const entryDate = validateDate(req.body?.date, 'Tanggal jurnal');
  const description = validateText(req.body?.description, 'Keterangan jurnal', 500);
  if (!Array.isArray(req.body?.lines) || req.body.lines.length < 2 || req.body.lines.length > 100) {
    throw httpError(400, 'Jurnal harus memiliki 2 sampai 100 baris.');
  }
  const lines = req.body.lines.map((line) => {
    if (!validId(line?.accountId)) throw httpError(400, 'Pilih akun yang valid pada setiap baris.');
    const debit = toCents(line.debit ?? 0, 'Debit');
    const credit = toCents(line.credit ?? 0, 'Kredit');
    if ((debit === 0 && credit === 0) || (debit > 0 && credit > 0)) {
      throw httpError(400, 'Setiap baris harus berisi debit atau kredit, bukan keduanya.');
    }
    return {
      accountId: line.accountId,
      description: validateText(line.description || '', 'Keterangan baris', 300, false),
      debit,
      credit
    };
  });
  const totalDebit = lines.reduce((sum, line) => sum + line.debit, 0);
  const totalCredit = lines.reduce((sum, line) => sum + line.credit, 0);
  if (!Number.isSafeInteger(totalDebit) || !Number.isSafeInteger(totalCredit) || totalDebit !== totalCredit) {
    throw httpError(400, 'Total debit harus sama dengan total kredit.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const accountIds = [...new Set(lines.map((line) => line.accountId))];
    const accounts = await client.query(
      'SELECT id FROM ws_acc.accounts WHERE id=ANY($1::uuid[])',
      [accountIds]
    );
    if (accounts.rowCount !== accountIds.length) throw httpError(400, 'Salah satu akun tidak ditemukan.');
    const { rows: numberRows } = await client.query(
      "SELECT nextval('ws_acc.journal_entry_number_seq') AS value"
    );
    const month = entryDate.slice(0, 7).replace('-', '');
    const entryNumber = `JU-${month}-${String(numberRows[0].value).padStart(6, '0')}`;
    const entryId = crypto.randomUUID();
    await client.query(
      'INSERT INTO ws_acc.journal_entries (id, entry_number, entry_date, description, created_by) VALUES ($1, $2, $3, $4, $5)',
      [entryId, entryNumber, entryDate, description, req.user.id]
    );
    for (const line of lines) {
      await client.query(
        'INSERT INTO ws_acc.journal_lines (id, journal_entry_id, account_id, description, debit, credit) VALUES ($1, $2, $3, $4, $5, $6)',
        [
          crypto.randomUUID(),
          entryId,
          line.accountId,
          line.description || null,
          centsToAmount(line.debit),
          centsToAmount(line.credit)
        ]
      );
    }
    await client.query('COMMIT');
    res.status(201).json({ id: entryId, entryNumber, date: entryDate, description });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/reports/ledger', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  const accountId = req.query.accountId;
  if (!validId(accountId)) throw httpError(400, 'Pilih akun yang valid.');
  const today = new Date().toISOString().slice(0, 10);
  const from = optionalDate(req.query.from, today.slice(0, 8) + '01', 'Tanggal awal');
  const to = optionalDate(req.query.to, today, 'Tanggal akhir');
  if (from > to) throw httpError(400, 'Rentang tanggal buku besar tidak valid.');
  const { rows: accountRows } = await pool.query(
    'SELECT id, code, name, type FROM ws_acc.accounts WHERE id=$1',
    [accountId]
  );
  if (!accountRows.length) throw httpError(404, 'Akun tidak ditemukan.');
  const account = accountRows[0];
  const { rows: openingRows } = await pool.query(`
    SELECT COALESCE(SUM(CASE WHEN $2 IN ('asset', 'expense') THEN jl.debit-jl.credit ELSE jl.credit-jl.debit END), 0) AS balance
    FROM ws_acc.journal_lines jl
    JOIN ws_acc.journal_entries je ON je.id=jl.journal_entry_id
    WHERE jl.account_id=$1 AND je.entry_date < $3::date
  `, [accountId, account.type, from]);
  const { rows } = await pool.query(`
    WITH ledger AS (
      SELECT jl.id AS line_id, je.entry_date, je.entry_number, je.description AS entry_description,
        jl.description AS line_description, jl.debit, jl.credit,
        CASE WHEN $4 IN ('asset', 'expense') THEN jl.debit-jl.credit ELSE jl.credit-jl.debit END AS change
      FROM ws_acc.journal_lines jl
      JOIN ws_acc.journal_entries je ON je.id=jl.journal_entry_id
      WHERE jl.account_id=$1 AND je.entry_date BETWEEN $2::date AND $3::date
    )
    SELECT *, $5::numeric + SUM(change) OVER (
      ORDER BY entry_date, entry_number, line_id
      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    ) AS balance
    FROM ledger
    ORDER BY entry_date, entry_number, line_id
  `, [accountId, from, to, account.type, openingRows[0].balance]);
  res.json({ account, from, to, openingBalance: openingRows[0].balance, entries: rows });
}));

app.get('/api/reports/trial-balance', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  const asOf = optionalDate(req.query.asOf, new Date().toISOString().slice(0, 10), 'Tanggal laporan');
  const { rows } = await pool.query(`
    WITH balances AS (
      SELECT jl.account_id, SUM(jl.debit) AS debit_total, SUM(jl.credit) AS credit_total,
        SUM(CASE WHEN a.type IN ('asset', 'expense') THEN jl.debit-jl.credit ELSE jl.credit-jl.debit END) AS balance
      FROM ws_acc.journal_lines jl
      JOIN ws_acc.accounts a ON a.id=jl.account_id
      JOIN ws_acc.journal_entries je ON je.id=jl.journal_entry_id
      WHERE je.entry_date <= $1::date
      GROUP BY jl.account_id
    )
    SELECT a.id, a.code, a.name, a.type,
      COALESCE(b.debit_total, 0) AS debit_total,
      COALESCE(b.credit_total, 0) AS credit_total,
      COALESCE(b.balance, 0) AS balance
    FROM ws_acc.accounts a
    LEFT JOIN balances b ON b.account_id=a.id
    ORDER BY a.code
  `, [asOf]);
  res.json({
    asOf,
    accounts: rows,
    totals: rows.reduce((totals, account) => {
      const balance = Number(account.balance);
      const debitNormal = account.type === 'asset' || account.type === 'expense';
      totals.debit += debitNormal ? Math.max(balance, 0) : Math.max(-balance, 0);
      totals.credit += debitNormal ? Math.max(-balance, 0) : Math.max(balance, 0);
      return totals;
    }, { debit: 0, credit: 0 })
  });
}));

app.get('/api/reports/profit-loss', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  const today = new Date().toISOString().slice(0, 10);
  const from = optionalDate(req.query.from, today.slice(0, 8) + '01', 'Tanggal awal');
  const to = optionalDate(req.query.to, today, 'Tanggal akhir');
  if (from > to) throw httpError(400, 'Rentang tanggal laporan laba rugi tidak valid.');
  const { rows } = await pool.query(`
    SELECT a.id, a.code, a.name, a.type,
      SUM(CASE WHEN a.type='revenue' THEN jl.credit-jl.debit ELSE jl.debit-jl.credit END) AS balance
    FROM ws_acc.accounts a
    JOIN ws_acc.journal_lines jl ON jl.account_id=a.id
    JOIN ws_acc.journal_entries je ON je.id=jl.journal_entry_id
    WHERE a.type IN ('revenue', 'expense') AND je.entry_date BETWEEN $1::date AND $2::date
    GROUP BY a.id
    ORDER BY a.code
  `, [from, to]);
  const revenue = rows.filter((row) => row.type === 'revenue');
  const expenses = rows.filter((row) => row.type === 'expense');
  const totalRevenue = revenue.reduce((sum, account) => sum + Number(account.balance), 0);
  const totalExpenses = expenses.reduce((sum, account) => sum + Number(account.balance), 0);
  res.json({ from, to, revenue, expenses, totalRevenue, totalExpenses, netIncome: totalRevenue - totalExpenses });
}));

app.get('/api/reports/balance-sheet', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  const asOf = optionalDate(req.query.asOf, new Date().toISOString().slice(0, 10), 'Tanggal laporan');
  const { rows } = await pool.query(`
    SELECT a.id, a.code, a.name, a.type,
      SUM(CASE WHEN a.type IN ('asset', 'expense') THEN jl.debit-jl.credit ELSE jl.credit-jl.debit END) AS balance
    FROM ws_acc.accounts a
    JOIN ws_acc.journal_lines jl ON jl.account_id=a.id
    JOIN ws_acc.journal_entries je ON je.id=jl.journal_entry_id
    WHERE je.entry_date <= $1::date
    GROUP BY a.id
    ORDER BY a.code
  `, [asOf]);
  const assets = rows.filter((row) => row.type === 'asset');
  const liabilities = rows.filter((row) => row.type === 'liability');
  const equity = rows.filter((row) => row.type === 'equity');
  const revenue = rows.filter((row) => row.type === 'revenue');
  const expenses = rows.filter((row) => row.type === 'expense');
  const totalAssets = assets.reduce((sum, account) => sum + Number(account.balance), 0);
  const totalLiabilities = liabilities.reduce((sum, account) => sum + Number(account.balance), 0);
  const recordedEquity = equity.reduce((sum, account) => sum + Number(account.balance), 0);
  const currentEarnings = revenue.reduce((sum, account) => sum + Number(account.balance), 0)
    - expenses.reduce((sum, account) => sum + Number(account.balance), 0);
  res.json({
    asOf,
    assets,
    liabilities,
    equity,
    currentEarnings,
    totalAssets,
    totalLiabilities,
    totalEquity: recordedEquity + currentEarnings,
    totalLiabilitiesAndEquity: totalLiabilities + recordedEquity + currentEarnings
  });
}));

app.use((error, req, res, next) => {
  if (!res.headersSent) {
    if (error.code !== '23505') console.error(error);
    const status = error.status || (error.code === '23505' ? 409 : 500);
    const message = error.code === '23505'
      ? 'Data dengan nilai unik tersebut sudah ada.'
      : error.message || 'Terjadi kesalahan pada server.';
    res.status(status).json({ error: message });
    return;
  }
  next(error);
});

const PORT = Number(process.env.PORT) || 3110;
if (process.env.SESSION_SECRET && Buffer.byteLength(process.env.SESSION_SECRET, 'utf8') < 32) {
  throw new Error('SESSION_SECRET harus memiliki panjang minimal 32 byte.');
}
if (!process.env.SESSION_SECRET) {
  console.warn('SESSION_SECRET belum diatur; sesi admin akan dihapus saat server dimulai ulang.');
}
if (require.main === module) {
  app.listen(PORT, () => console.log(`WS Accounting API berjalan di http://localhost:${PORT}`));
}

module.exports = { app, ensureSchema };
