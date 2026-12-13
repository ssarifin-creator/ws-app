require('dotenv').config();

const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const app = express();
const frontendOrigin = process.env.FRONTEND_ORIGIN || 'http://localhost:8084';
const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL })
  : null;
const SESSION_COOKIE = 'ws_pajak_session';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const TAX_TYPES = new Set(['PPN', 'PPh 21', 'PPh 22', 'PPh 23', 'PPh Final', 'PPh 25', 'PPh 26', 'PPh 29', 'Lainnya']);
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
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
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

function validatePeriod(value) {
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
    throw httpError(400, 'Periode pajak harus berformat YYYY-MM.');
  }
  return value;
}

function toCents(value, label, allowZero = true) {
  if (value === '' || value === null || value === undefined) {
    throw httpError(400, `${label} wajib diisi.`);
  }
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || (!allowZero && amount === 0) || amount > 99999999999) {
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

function validateTaxType(value) {
  if (!TAX_TYPES.has(value)) throw httpError(400, 'Jenis pajak tidak valid.');
  return value;
}

async function ensureSchema() {
  if (!pool) throw httpError(503, 'DATABASE_URL belum dikonfigurasi.');
  if (schemaReady) return;
  if (!schemaInitialization) {
    schemaInitialization = (async () => {
      await pool.query(`
        CREATE SCHEMA IF NOT EXISTS ws_pajak;
        CREATE TABLE IF NOT EXISTS ws_pajak.users (
          id UUID PRIMARY KEY,
          email TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique ON ws_pajak.users (LOWER(email));
        CREATE TABLE IF NOT EXISTS ws_pajak.taxpayer_profile (
          id SMALLINT PRIMARY KEY CHECK (id = 1),
          name TEXT NOT NULL DEFAULT '',
          npwp TEXT NOT NULL DEFAULT '',
          address TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS ws_pajak.tax_records (
          id UUID PRIMARY KEY,
          tax_period CHAR(7) NOT NULL CHECK (tax_period ~ '^\\d{4}-(0[1-9]|1[0-2])$'),
          tax_date DATE NOT NULL,
          tax_type TEXT NOT NULL CHECK (tax_type IN ('PPN', 'PPh 21', 'PPh 22', 'PPh 23', 'PPh Final', 'PPh 25', 'PPh 26', 'PPh 29', 'Lainnya')),
          direction TEXT NOT NULL CHECK (direction IN ('payable', 'credit')),
          description TEXT NOT NULL,
          reference_number TEXT,
          counterparty TEXT,
          taxable_base NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (taxable_base >= 0),
          tax_amount NUMERIC(16, 2) NOT NULL CHECK (tax_amount > 0),
          due_date DATE,
          note TEXT,
          created_by UUID NOT NULL REFERENCES ws_pajak.users(id),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS ws_pajak.tax_payments (
          id UUID PRIMARY KEY,
          tax_period CHAR(7) NOT NULL CHECK (tax_period ~ '^\\d{4}-(0[1-9]|1[0-2])$'),
          tax_type TEXT NOT NULL CHECK (tax_type IN ('PPN', 'PPh 21', 'PPh 22', 'PPh 23', 'PPh Final', 'PPh 25', 'PPh 26', 'PPh 29', 'Lainnya')),
          payment_date DATE NOT NULL,
          amount NUMERIC(16, 2) NOT NULL CHECK (amount > 0),
          reference_number TEXT,
          note TEXT,
          created_by UUID NOT NULL REFERENCES ws_pajak.users(id),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS tax_records_period_type_idx ON ws_pajak.tax_records(tax_period, tax_type);
        CREATE INDEX IF NOT EXISTS tax_payments_period_type_idx ON ws_pajak.tax_payments(tax_period, tax_type);
        CREATE INDEX IF NOT EXISTS tax_records_date_idx ON ws_pajak.tax_records(tax_date);
        CREATE INDEX IF NOT EXISTS tax_payments_date_idx ON ws_pajak.tax_payments(payment_date);
        INSERT INTO ws_pajak.taxpayer_profile (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
      `);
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
  const expected = crypto.createHmac('sha256', process.env.SESSION_SECRET || 'ws-pajak-development-secret')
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
  const signature = crypto.createHmac('sha256', process.env.SESSION_SECRET || 'ws-pajak-development-secret')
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
  return { user: { id: user.id, email: user.email }, expiresAt: new Date(expiresAt).toISOString() };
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
  const { rows } = await pool.query('SELECT NOT EXISTS (SELECT 1 FROM ws_pajak.users) AS setup_required');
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
    await client.query('LOCK TABLE ws_pajak.users IN EXCLUSIVE MODE');
    const { rows: countRows } = await client.query('SELECT COUNT(*)::INTEGER AS count FROM ws_pajak.users');
    if (countRows[0].count > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Admin awal sudah dibuat. Silakan login.' });
    }
    const { rows } = await client.query(
      'INSERT INTO ws_pajak.users (id, email, password_hash) VALUES ($1, $2, $3) RETURNING id, email',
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
    'SELECT id, email, password_hash FROM ws_pajak.users WHERE LOWER(email)=$1 LIMIT 1',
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

app.get('/api/profile', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(
    'SELECT name, npwp, address, phone, email, updated_at FROM ws_pajak.taxpayer_profile WHERE id=1'
  );
  res.json(rows[0]);
}));

app.put('/api/profile', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  const name = validateText(req.body?.name, 'Nama wajib pajak', 200);
  const npwp = validateText(req.body?.npwp || '', 'NPWP/NIK', 32, false);
  if (npwp && !/^[0-9.\-\s]+$/.test(npwp)) throw httpError(400, 'NPWP/NIK hanya boleh berisi angka, titik, dan tanda hubung.');
  const address = validateText(req.body?.address || '', 'Alamat', 500, false);
  const phone = validateText(req.body?.phone || '', 'Nomor telepon', 32, false);
  const email = validateText(req.body?.email || '', 'Email', 254, false);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'Alamat email tidak valid.');
  const { rows } = await pool.query(`
    UPDATE ws_pajak.taxpayer_profile SET name=$1, npwp=$2, address=$3, phone=$4, email=$5, updated_at=NOW()
    WHERE id=1
    RETURNING name, npwp, address, phone, email, updated_at
  `, [name, npwp, address, phone, email]);
  res.json(rows[0]);
}));

app.get('/api/dashboard', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  const period = new Date().toISOString().slice(0, 7);
  const [summary, profile] = await Promise.all([
    pool.query(`
      SELECT
        COALESCE(SUM(tax_amount) FILTER (WHERE direction='payable'), 0) AS payable,
        COALESCE(SUM(tax_amount) FILTER (WHERE direction='credit'), 0) AS credits,
        COALESCE((SELECT SUM(amount) FROM ws_pajak.tax_payments WHERE tax_period=$1), 0) AS paid,
        COUNT(*)::INTEGER AS record_count
      FROM ws_pajak.tax_records
      WHERE tax_period=$1
    `, [period]),
    pool.query('SELECT name FROM ws_pajak.taxpayer_profile WHERE id=1')
  ]);
  const result = summary.rows[0];
  res.json({
    period,
    taxpayerName: profile.rows[0].name,
    summary: {
      payable: result.payable,
      credits: result.credits,
      paid: result.paid,
      outstanding: Number(result.payable) - Number(result.credits) - Number(result.paid),
      recordCount: result.record_count
    }
  });
}));

app.get('/api/tax-records', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  const period = req.query.period === undefined ? null : validatePeriod(req.query.period);
  const { rows } = await pool.query(`
    SELECT id, tax_period, tax_date, tax_type, direction, description, reference_number,
      counterparty, taxable_base, tax_amount, due_date, note, created_at
    FROM ws_pajak.tax_records
    WHERE ($1::char(7) IS NULL OR tax_period=$1)
    ORDER BY tax_period DESC, tax_date DESC, created_at DESC
    LIMIT 500
  `, [period]);
  res.json(rows);
}));

app.post('/api/tax-records', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  const period = validatePeriod(req.body?.period);
  const date = validateDate(req.body?.date, 'Tanggal transaksi');
  const taxType = validateTaxType(req.body?.taxType);
  const direction = req.body?.direction;
  if (!['payable', 'credit'].includes(direction)) throw httpError(400, 'Kategori harus berupa kewajiban atau kredit pajak.');
  const description = validateText(req.body?.description, 'Keterangan', 300);
  const reference = validateText(req.body?.reference || '', 'Nomor referensi', 100, false);
  const counterparty = validateText(req.body?.counterparty || '', 'Lawan transaksi', 200, false);
  const baseCents = toCents(req.body?.taxableBase ?? 0, 'Dasar pengenaan pajak');
  const taxCents = toCents(req.body?.taxAmount, 'Nilai pajak', false);
  const dueDate = req.body?.dueDate ? validateDate(req.body.dueDate, 'Tanggal jatuh tempo') : null;
  const note = validateText(req.body?.note || '', 'Catatan', 500, false);
  const { rows } = await pool.query(`
    INSERT INTO ws_pajak.tax_records
      (id, tax_period, tax_date, tax_type, direction, description, reference_number, counterparty,
       taxable_base, tax_amount, due_date, note, created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
    RETURNING id, tax_period, tax_date, tax_type, direction, description, reference_number,
      counterparty, taxable_base, tax_amount, due_date, note, created_at
  `, [
    crypto.randomUUID(), period, date, taxType, direction, description, reference || null, counterparty || null,
    centsToAmount(baseCents), centsToAmount(taxCents), dueDate, note || null, req.user.id
  ]);
  res.status(201).json(rows[0]);
}));

app.get('/api/tax-payments', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  const period = req.query.period === undefined ? null : validatePeriod(req.query.period);
  const { rows } = await pool.query(`
    SELECT id, tax_period, tax_type, payment_date, amount, reference_number, note, created_at
    FROM ws_pajak.tax_payments
    WHERE ($1::char(7) IS NULL OR tax_period=$1)
    ORDER BY tax_period DESC, payment_date DESC, created_at DESC
    LIMIT 500
  `, [period]);
  res.json(rows);
}));

app.post('/api/tax-payments', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  const period = validatePeriod(req.body?.period);
  const taxType = validateTaxType(req.body?.taxType);
  const paymentDate = validateDate(req.body?.date, 'Tanggal pembayaran');
  const amountCents = toCents(req.body?.amount, 'Nominal pembayaran', false);
  const reference = validateText(req.body?.reference || '', 'Nomor referensi', 100, false);
  const note = validateText(req.body?.note || '', 'Catatan', 500, false);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [period, taxType]);
    const { rows: balanceRows } = await client.query(`
      SELECT
        COALESCE(SUM(tax_amount) FILTER (WHERE direction='payable'), 0)
        - COALESCE(SUM(tax_amount) FILTER (WHERE direction='credit'), 0)
        - COALESCE((SELECT SUM(amount) FROM ws_pajak.tax_payments WHERE tax_period=$1 AND tax_type=$2), 0) AS remaining
      FROM ws_pajak.tax_records
      WHERE tax_period=$1 AND tax_type=$2
    `, [period, taxType]);
    const remainingCents = Math.round(Number(balanceRows[0].remaining) * 100);
    if (amountCents > remainingCents) throw httpError(400, 'Pembayaran melebihi saldo kewajiban bersih pada periode ini.');
    const { rows } = await client.query(`
      INSERT INTO ws_pajak.tax_payments
        (id, tax_period, tax_type, payment_date, amount, reference_number, note, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      RETURNING id, tax_period, tax_type, payment_date, amount, reference_number, note, created_at
    `, [crypto.randomUUID(), period, taxType, paymentDate, centsToAmount(amountCents), reference || null, note || null, req.user.id]);
    await client.query('COMMIT');
    res.status(201).json(rows[0]);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/reports', requireAuth, asyncRoute(async (req, res) => {
  await ensureSchema();
  const period = validatePeriod(req.query.period);
  const { rows } = await pool.query(`
    WITH record_totals AS (
      SELECT tax_type,
        SUM(tax_amount) FILTER (WHERE direction='payable') AS payable,
        SUM(tax_amount) FILTER (WHERE direction='credit') AS credits,
        COUNT(*)::INTEGER AS record_count
      FROM ws_pajak.tax_records
      WHERE tax_period=$1
      GROUP BY tax_type
    ),
    payment_totals AS (
      SELECT tax_type, SUM(amount) AS paid, COUNT(*)::INTEGER AS payment_count
      FROM ws_pajak.tax_payments
      WHERE tax_period=$1
      GROUP BY tax_type
    )
    SELECT COALESCE(r.tax_type, p.tax_type) AS tax_type,
      COALESCE(r.payable, 0) AS payable,
      COALESCE(r.credits, 0) AS credits,
      COALESCE(p.paid, 0) AS paid,
      COALESCE(r.payable, 0) - COALESCE(r.credits, 0) - COALESCE(p.paid, 0) AS outstanding,
      COALESCE(r.record_count, 0) AS record_count,
      COALESCE(p.payment_count, 0) AS payment_count
    FROM record_totals r
    FULL OUTER JOIN payment_totals p USING (tax_type)
    ORDER BY COALESCE(r.tax_type, p.tax_type)
  `, [period]);
  const totals = rows.reduce((result, row) => {
    result.payable += Number(row.payable);
    result.credits += Number(row.credits);
    result.paid += Number(row.paid);
    result.outstanding += Number(row.outstanding);
    result.recordCount += Number(row.record_count);
    result.paymentCount += Number(row.payment_count);
    return result;
  }, { payable: 0, credits: 0, paid: 0, outstanding: 0, recordCount: 0, paymentCount: 0 });
  res.json({ period, rows, totals });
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

const PORT = Number(process.env.PORT) || 3112;
if (process.env.SESSION_SECRET && Buffer.byteLength(process.env.SESSION_SECRET, 'utf8') < 32) {
  throw new Error('SESSION_SECRET harus memiliki panjang minimal 32 byte.');
}
if (!process.env.SESSION_SECRET) {
  console.warn('SESSION_SECRET belum diatur; sesi admin akan dihapus saat server dimulai ulang.');
}
if (require.main === module) {
  app.listen(PORT, () => console.log(`WS Pajak API berjalan di http://localhost:${PORT}`));
}

module.exports = { app, ensureSchema };
