require('dotenv').config();

const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const app = express();
const frontendOrigin = process.env.FRONTEND_ORIGIN || 'http://localhost:8081';
const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL })
  : null;
const SESSION_COOKIE = 'ws_dist_session';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MAX_INTEGER = 2147483647;
const MAX_AMOUNT_CENTS = 99999999999999;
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
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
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

function validateDistributorInput(body) {
  return {
    name: validateText(body?.distributorName, 'Nama distributor', 200),
    address: validateText(body?.address || '', 'Alamat', 500, false),
    owner: validateText(body?.owner || '', 'Owner', 200, false),
    phone: validateText(body?.phone || '', 'Nomor telepon', 32, false)
  };
}

function validatePassword(value) {
  if (typeof value !== 'string' || [...value].length < 8 || Buffer.byteLength(value, 'utf8') > 72) {
    throw httpError(400, 'Password harus minimal 8 karakter dan maksimal 72 byte UTF-8.');
  }
  return value;
}

function toCents(value, label, allowZero = true) {
  if (value === '' || value === null || value === undefined) {
    throw httpError(400, `${label} wajib diisi.`);
  }
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || (!allowZero && amount === 0) || amount > 999999999999) {
    throw httpError(400, `${label} tidak valid.`);
  }
  return Math.round(amount * 100);
}

function centsToAmount(cents) {
  return (cents / 100).toFixed(2);
}

function positiveInteger(value, label) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1 || number > MAX_INTEGER) {
    throw httpError(400, `${label} harus bilangan bulat lebih dari 0.`);
  }
  return number;
}

function addLineAmount(totalCents, quantity, unitAmountCents) {
  const subtotalCents = quantity * unitAmountCents;
  if (!Number.isSafeInteger(subtotalCents) || totalCents + subtotalCents > MAX_AMOUNT_CENTS) {
    throw httpError(400, 'Nilai transaksi melebihi batas yang didukung.');
  }
  return totalCents + subtotalCents;
}

function validId(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

const distributorScopedTables = [
  'users', 'products', 'suppliers', 'customers', 'purchases', 'purchase_items',
  'sales', 'sale_items', 'payments', 'sales_returns', 'return_items'
];

async function addTenantForeignKey(client, table, name, columns, referencedTable, referencedColumns, onDelete = '') {
  const { rows } = await client.query(
    'SELECT 1 FROM pg_constraint WHERE conrelid=$1::regclass AND conname=$2',
    [`ws_dist.${table}`, name]
  );
  if (rows.length) return;
  await client.query(
    `ALTER TABLE ${table} ADD CONSTRAINT ${name} FOREIGN KEY (${columns.join(', ')}) REFERENCES ${referencedTable} (${referencedColumns.join(', ')}) ${onDelete}`
  );
}

async function migrateDistributorOwnership() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`LOCK TABLE distributor, ${distributorScopedTables.join(', ')} IN ACCESS EXCLUSIVE MODE`);
    for (const table of distributorScopedTables) {
      await client.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS dist_id UUID`);
    }

    const { rows: distributors } = await client.query('SELECT dist_id FROM distributor ORDER BY dist_id');
    let defaultDistributorId = null;
    if (!distributors.length) {
      defaultDistributorId = crypto.randomUUID();
      await client.query(
        'INSERT INTO distributor (dist_id, nama_dist) VALUES ($1, $2)',
        [defaultDistributorId, process.env.DEFAULT_DISTRIBUTOR_NAME || 'Distributor Utama']
      );
    } else if (distributors.length === 1) {
      defaultDistributorId = distributors[0].dist_id;
    } else {
      for (const table of distributorScopedTables) {
        const { rows } = await client.query(`SELECT EXISTS (SELECT 1 FROM ${table} WHERE dist_id IS NULL) AS has_unassigned`);
        if (rows[0].has_unassigned) {
          throw new Error(`Tabel ${table} memiliki baris tanpa distributor sementara ada beberapa distributor; pemetaan manual diperlukan.`);
        }
      }
    }

    if (defaultDistributorId) {
      for (const table of distributorScopedTables) {
        await client.query(`UPDATE ${table} SET dist_id=$1 WHERE dist_id IS NULL`, [defaultDistributorId]);
      }
    }
    for (const table of distributorScopedTables) {
      await client.query(`ALTER TABLE ${table} ALTER COLUMN dist_id SET NOT NULL`);
      await addTenantForeignKey(client, table, `${table}_dist_id_fk`, ['dist_id'], 'distributor', ['dist_id']);
      await client.query(`CREATE INDEX IF NOT EXISTS ${table}_dist_id_idx ON ${table} (dist_id)`);
    }

    for (const table of ['products', 'suppliers', 'customers', 'purchases', 'sales', 'sale_items', 'sales_returns']) {
      await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${table}_dist_id_id_uidx ON ${table} (dist_id, id)`);
    }

    await client.query('ALTER TABLE products DROP CONSTRAINT IF EXISTS products_sku_key');
    await client.query('CREATE UNIQUE INDEX IF NOT EXISTS products_dist_id_sku_uidx ON products (dist_id, sku)');

    const tenantRelations = [
      ['purchases', 'purchases_dist_supplier_fk', ['dist_id', 'supplier_id'], 'suppliers', ['dist_id', 'id']],
      ['purchase_items', 'purchase_items_dist_purchase_fk', ['dist_id', 'purchase_id'], 'purchases', ['dist_id', 'id'], 'ON DELETE CASCADE'],
      ['purchase_items', 'purchase_items_dist_product_fk', ['dist_id', 'product_id'], 'products', ['dist_id', 'id']],
      ['sales', 'sales_dist_customer_fk', ['dist_id', 'customer_id'], 'customers', ['dist_id', 'id']],
      ['sale_items', 'sale_items_dist_sale_fk', ['dist_id', 'sale_id'], 'sales', ['dist_id', 'id'], 'ON DELETE CASCADE'],
      ['sale_items', 'sale_items_dist_product_fk', ['dist_id', 'product_id'], 'products', ['dist_id', 'id']],
      ['payments', 'payments_dist_sale_fk', ['dist_id', 'sale_id'], 'sales', ['dist_id', 'id']],
      ['sales_returns', 'sales_returns_dist_sale_fk', ['dist_id', 'sale_id'], 'sales', ['dist_id', 'id']],
      ['return_items', 'return_items_dist_return_fk', ['dist_id', 'return_id'], 'sales_returns', ['dist_id', 'id'], 'ON DELETE CASCADE'],
      ['return_items', 'return_items_dist_sale_item_fk', ['dist_id', 'sale_item_id'], 'sale_items', ['dist_id', 'id']],
      ['return_items', 'return_items_dist_product_fk', ['dist_id', 'product_id'], 'products', ['dist_id', 'id']]
    ];
    for (const [table, name, columns, referencedTable, referencedColumns, onDelete] of tenantRelations) {
      await addTenantForeignKey(client, table, name, columns, referencedTable, referencedColumns, onDelete);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function ensureSchema() {
  if (!pool) throw httpError(503, 'DATABASE_URL belum dikonfigurasi.');
  if (schemaReady) return;
  if (!schemaInitialization) {
    schemaInitialization = (async () => {
      await pool.query(`
      CREATE TABLE IF NOT EXISTS distributor (
        dist_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        nama_dist TEXT NOT NULL,
        alamat TEXT,
        owner TEXT,
        no_telp TEXT
      );
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY,
        email TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique ON users (LOWER(email));
      CREATE TABLE IF NOT EXISTS products (
        id UUID PRIMARY KEY,
        sku TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        unit TEXT NOT NULL DEFAULT 'pcs',
        cost NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (cost >= 0),
        price NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (price >= 0),
        stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
        reorder_level INTEGER NOT NULL DEFAULT 5 CHECK (reorder_level >= 0),
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS suppliers (
        id UUID PRIMARY KEY,
        name TEXT NOT NULL,
        contact_name TEXT,
        phone TEXT,
        address TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS customers (
        id UUID PRIMARY KEY,
        name TEXT NOT NULL,
        phone TEXT,
        address TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS purchases (
        id UUID PRIMARY KEY,
        reference TEXT NOT NULL UNIQUE,
        supplier_id UUID NOT NULL REFERENCES suppliers(id),
        total NUMERIC(14, 2) NOT NULL CHECK (total >= 0),
        note TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS purchase_items (
        id UUID PRIMARY KEY,
        purchase_id UUID NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
        product_id UUID NOT NULL REFERENCES products(id),
        product_name TEXT NOT NULL,
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        unit_cost NUMERIC(14, 2) NOT NULL CHECK (unit_cost >= 0),
        subtotal NUMERIC(14, 2) NOT NULL CHECK (subtotal >= 0)
      );
      CREATE TABLE IF NOT EXISTS sales (
        id UUID PRIMARY KEY,
        invoice_number TEXT NOT NULL UNIQUE,
        customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
        total NUMERIC(14, 2) NOT NULL CHECK (total >= 0),
        paid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
        returned_total NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (returned_total >= 0),
        status TEXT NOT NULL DEFAULT 'unpaid'
          CHECK (status IN ('unpaid', 'partial', 'paid', 'partially_returned', 'returned')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS sale_items (
        id UUID PRIMARY KEY,
        sale_id UUID NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
        product_id UUID NOT NULL REFERENCES products(id),
        product_name TEXT NOT NULL,
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        returned_quantity INTEGER NOT NULL DEFAULT 0 CHECK (returned_quantity >= 0),
        unit_price NUMERIC(14, 2) NOT NULL CHECK (unit_price >= 0),
        subtotal NUMERIC(14, 2) NOT NULL CHECK (subtotal >= 0)
      );
      CREATE TABLE IF NOT EXISTS payments (
        id UUID PRIMARY KEY,
        sale_id UUID NOT NULL REFERENCES sales(id),
        amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
        note TEXT,
        paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS sales_returns (
        id UUID PRIMARY KEY,
        sale_id UUID NOT NULL REFERENCES sales(id),
        reason TEXT NOT NULL,
        total NUMERIC(14, 2) NOT NULL CHECK (total >= 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS return_items (
        id UUID PRIMARY KEY,
        return_id UUID NOT NULL REFERENCES sales_returns(id) ON DELETE CASCADE,
        sale_item_id UUID NOT NULL REFERENCES sale_items(id),
        product_id UUID NOT NULL REFERENCES products(id),
        product_name TEXT NOT NULL,
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        unit_price NUMERIC(14, 2) NOT NULL CHECK (unit_price >= 0),
        subtotal NUMERIC(14, 2) NOT NULL CHECK (subtotal >= 0)
      );
      CREATE INDEX IF NOT EXISTS sales_created_at_idx ON sales(created_at);
      CREATE INDEX IF NOT EXISTS sales_customer_id_idx ON sales(customer_id);
      CREATE INDEX IF NOT EXISTS purchase_items_purchase_id_idx ON purchase_items(purchase_id);
      CREATE INDEX IF NOT EXISTS sale_items_sale_id_idx ON sale_items(sale_id);
      `);
      await migrateDistributorOwnership();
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
  const cookie = (req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
  if (!cookie) return null;
  const [token, signature, ...extra] = cookie.slice(prefix.length).split('.');
  if (extra.length || !/^[a-f0-9]{64}$/.test(token || '') || !/^[a-f0-9]{64}$/.test(signature || '')) return null;
  const expected = crypto.createHmac('sha256', process.env.SESSION_SECRET || 'ws-distribusi-development-secret').update(token).digest();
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
  const signature = crypto.createHmac('sha256', process.env.SESSION_SECRET || 'ws-distribusi-development-secret').update(token).digest('hex');
  const secure = process.env.COOKIE_SECURE === 'true' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}.${signature}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_MS / 1000}${secure}`);
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

function createSession(user, res) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + SESSION_TTL_MS;
  sessions.set(token, {
    id: user.id,
    email: user.email,
    distId: user.dist_id,
    distributorName: user.nama_dist,
    expiresAt
  });
  setSessionCookie(res, token);
  return {
    user: { id: user.id, email: user.email, distributorName: user.nama_dist },
    expiresAt: new Date(expiresAt).toISOString()
  };
}

function requireAdmin(req, res, next) {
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

function normalizeLines(value, label, requireUnitPrice) {
  if (!Array.isArray(value) || !value.length || value.length > 100) {
    throw httpError(400, `Tambahkan 1 sampai 100 baris ${label}.`);
  }
  const seen = new Set();
  return value.map((line) => {
    if (!line || !validId(line.productId) || seen.has(line.productId)) {
      throw httpError(400, 'Produk tidak valid atau dipilih lebih dari sekali.');
    }
    seen.add(line.productId);
    return {
      productId: line.productId,
      quantity: positiveInteger(line.quantity, 'Jumlah'),
      unitAmount: requireUnitPrice ? toCents(line.unitPrice, 'Harga jual') : toCents(line.unitCost, 'Harga beli')
    };
  }).sort((left, right) => left.productId.localeCompare(right.productId));
}

app.get('/api/health', (req, res) => res.json({ databaseConfigured: Boolean(pool) }));

app.get('/api/setup', asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query('SELECT NOT EXISTS (SELECT 1 FROM users) AS setup_required');
  res.json({ setupRequired: rows[0].setup_required });
}));

app.post('/api/setup', asyncRoute(async (req, res) => {
  await ensureSchema();
  const email = validateEmail(req.body?.email);
  const password = validatePassword(req.body?.password);
  const distributor = validateDistributorInput(req.body);
  const passwordHash = await bcrypt.hash(password, 12);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('LOCK TABLE users IN EXCLUSIVE MODE');
    await client.query('LOCK TABLE distributor IN EXCLUSIVE MODE');
    const { rows: countRows } = await client.query('SELECT COUNT(*)::INTEGER AS count FROM users');
    if (countRows[0].count > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Admin awal sudah dibuat. Silakan login.' });
    }
    const { rows: distributorRows } = await client.query('SELECT dist_id FROM distributor ORDER BY dist_id LIMIT 1 FOR UPDATE');
    if (!distributorRows.length) throw httpError(500, 'Distributor awal belum tersedia.');
    const distId = distributorRows[0].dist_id;
    await client.query(
      'UPDATE distributor SET nama_dist=$2, alamat=$3, owner=$4, no_telp=$5 WHERE dist_id=$1',
      [distId, distributor.name, distributor.address || null, distributor.owner || null, distributor.phone || null]
    );
    const id = crypto.randomUUID();
    const { rows } = await client.query(
      `INSERT INTO users (id, dist_id, email, password_hash)
       VALUES ($1, $2, $3, $4)
       RETURNING id, dist_id, email, (SELECT nama_dist FROM distributor WHERE dist_id=$2) AS nama_dist`,
      [id, distId, email, passwordHash]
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

app.post('/api/register', asyncRoute(async (req, res) => {
  await ensureSchema();
  const email = validateEmail(req.body?.email);
  const password = validatePassword(req.body?.password);
  const distributor = validateDistributorInput(req.body);
  const passwordHash = await bcrypt.hash(password, 12);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const distId = crypto.randomUUID();
    await client.query(
      'INSERT INTO distributor (dist_id, nama_dist, alamat, owner, no_telp) VALUES ($1, $2, $3, $4, $5)',
      [distId, distributor.name, distributor.address || null, distributor.owner || null, distributor.phone || null]
    );
    const id = crypto.randomUUID();
    const { rows } = await client.query(
      `INSERT INTO users (id, dist_id, email, password_hash)
       VALUES ($1, $2, $3, $4)
       RETURNING id, dist_id, email, (SELECT nama_dist FROM distributor WHERE dist_id=$2) AS nama_dist`,
      [id, distId, email, passwordHash]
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
  const { rows } = await pool.query(`
    SELECT u.id, u.dist_id, u.email, u.password_hash, d.nama_dist
    FROM users u JOIN distributor d ON d.dist_id=u.dist_id
    WHERE LOWER(u.email)=$1 LIMIT 1
  `, [email]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Email atau password salah.' });
  }
  res.json(createSession(user, res));
}));

app.post('/api/logout', (req, res) => {
  const session = readSession(req);
  if (session) {
    const token = (req.headers.cookie || '').split(';').map((part) => part.trim())
      .find((part) => part.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1).split('.')[0];
    if (token) sessions.delete(token);
  }
  clearSessionCookie(res);
  res.sendStatus(204);
});

app.get('/api/session', (req, res) => {
  const session = readSession(req);
  if (!session) return res.json({ authenticated: false });
  res.json({
    authenticated: true,
    user: { id: session.id, email: session.email, distributorName: session.distributorName }
  });
});

app.get('/api/dashboard', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const [summary, recentSales, lowStock] = await Promise.all([
    pool.query(`
      SELECT
        (SELECT COUNT(*)::INTEGER FROM products WHERE dist_id=$1 AND active) AS product_count,
        (SELECT COUNT(*)::INTEGER FROM products WHERE dist_id=$1 AND active AND stock <= reorder_level) AS low_stock_count,
        (SELECT COALESCE(SUM(total - returned_total), 0) FROM sales WHERE dist_id=$1 AND created_at >= CURRENT_DATE AND created_at < CURRENT_DATE + INTERVAL '1 day') AS today_sales,
        (SELECT COALESCE(SUM(GREATEST(0, total - returned_total - paid_amount)), 0) FROM sales WHERE dist_id=$1 AND status <> 'returned') AS receivables
    `, [req.user.distId]),
    pool.query(`
      SELECT s.id, s.invoice_number, COALESCE(c.name, 'Pelanggan umum') AS customer_name,
        s.total, s.paid_amount, s.returned_total, s.status, s.created_at
      FROM sales s LEFT JOIN customers c ON c.id=s.customer_id AND c.dist_id=s.dist_id
      WHERE s.dist_id=$1
      ORDER BY s.created_at DESC LIMIT 8
    `, [req.user.distId]),
    pool.query('SELECT id, sku, name, stock, unit, reorder_level FROM products WHERE dist_id=$1 AND active AND stock <= reorder_level ORDER BY stock, name LIMIT 8', [req.user.distId])
  ]);
  res.json({ summary: summary.rows[0], recentSales: recentSales.rows, lowStock: lowStock.rows });
}));

app.get('/api/products', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query('SELECT id, sku, name, unit, cost, price, stock, reorder_level FROM products WHERE dist_id=$1 AND active ORDER BY name', [req.user.distId]);
  res.json(rows);
}));

app.post('/api/products', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const name = validateText(req.body?.name, 'Nama produk', 200);
  const sku = validateText(req.body?.sku, 'SKU', 64, false) || `DS-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  const unit = validateText(req.body?.unit || 'pcs', 'Satuan', 32);
  const cost = centsToAmount(toCents(req.body?.cost ?? 0, 'Harga beli'));
  const price = centsToAmount(toCents(req.body?.price ?? 0, 'Harga jual'));
  const reorderLevel = Number(req.body?.reorderLevel ?? 5);
  if (!Number.isSafeInteger(reorderLevel) || reorderLevel < 0) throw httpError(400, 'Batas stok minimum tidak valid.');
  const { rows } = await pool.query(
    'INSERT INTO products (id, dist_id, sku, name, unit, cost, price, reorder_level) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *',
    [crypto.randomUUID(), req.user.distId, sku, name, unit, cost, price, reorderLevel]
  );
  res.status(201).json(rows[0]);
}));

app.put('/api/products/:id', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID produk tidak valid.');
  const name = validateText(req.body?.name, 'Nama produk', 200);
  const sku = validateText(req.body?.sku, 'SKU', 64);
  const unit = validateText(req.body?.unit, 'Satuan', 32);
  const cost = centsToAmount(toCents(req.body?.cost, 'Harga beli'));
  const price = centsToAmount(toCents(req.body?.price, 'Harga jual'));
  const reorderLevel = Number(req.body?.reorderLevel);
  if (!Number.isSafeInteger(reorderLevel) || reorderLevel < 0) throw httpError(400, 'Batas stok minimum tidak valid.');
  const { rows } = await pool.query(
    'UPDATE products SET sku=$2, name=$3, unit=$4, cost=$5, price=$6, reorder_level=$7 WHERE id=$1 AND dist_id=$8 AND active RETURNING *',
    [req.params.id, sku, name, unit, cost, price, reorderLevel, req.user.distId]
  );
  if (!rows.length) throw httpError(404, 'Produk tidak ditemukan.');
  res.json(rows[0]);
}));

app.delete('/api/products/:id', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID produk tidak valid.');
  const { rowCount } = await pool.query('UPDATE products SET active=FALSE WHERE id=$1 AND dist_id=$2 AND active', [req.params.id, req.user.distId]);
  if (!rowCount) throw httpError(404, 'Produk tidak ditemukan.');
  res.sendStatus(204);
}));

async function listDirectory(table, distId) {
  const { rows } = await pool.query(`SELECT * FROM ${table} WHERE dist_id=$1 ORDER BY name`, [distId]);
  return rows;
}

function validateDirectoryInput(body) {
  const name = validateText(body?.name, 'Nama', 200);
  const phone = validateText(body?.phone || '', 'Nomor telepon', 32, false);
  const address = validateText(body?.address || '', 'Alamat', 500, false);
  const contactName = validateText(body?.contactName || '', 'Nama kontak', 200, false);
  return { name, phone, address, contactName };
}

for (const [resource, table, isCustomer] of [
  ['customers', 'customers', true],
  ['suppliers', 'suppliers', false]
]) {
  app.get(`/api/${resource}`, requireAdmin, asyncRoute(async (req, res) => {
    await ensureSchema();
    res.json(await listDirectory(table, req.user.distId));
  }));
  app.post(`/api/${resource}`, requireAdmin, asyncRoute(async (req, res) => {
    await ensureSchema();
    const values = validateDirectoryInput(req.body);
    const columns = isCustomer
      ? 'id, dist_id, name, phone, address'
      : 'id, dist_id, name, contact_name, phone, address';
    const parameters = isCustomer
      ? [crypto.randomUUID(), req.user.distId, values.name, values.phone || null, values.address || null]
      : [crypto.randomUUID(), req.user.distId, values.name, values.contactName || null, values.phone || null, values.address || null];
    const placeholders = parameters.map((_, index) => `$${index + 1}`).join(', ');
    const { rows } = await pool.query(`INSERT INTO ${table} (${columns}) VALUES (${placeholders}) RETURNING *`, parameters);
    res.status(201).json(rows[0]);
  }));
  app.put(`/api/${resource}/:id`, requireAdmin, asyncRoute(async (req, res) => {
    await ensureSchema();
    if (!validId(req.params.id)) throw httpError(400, 'ID data tidak valid.');
    const values = validateDirectoryInput(req.body);
    const sql = isCustomer
      ? 'UPDATE customers SET name=$2, phone=$3, address=$4 WHERE id=$1 AND dist_id=$5 RETURNING *'
      : 'UPDATE suppliers SET name=$2, contact_name=$3, phone=$4, address=$5 WHERE id=$1 AND dist_id=$6 RETURNING *';
    const parameters = isCustomer
      ? [req.params.id, values.name, values.phone || null, values.address || null, req.user.distId]
      : [req.params.id, values.name, values.contactName || null, values.phone || null, values.address || null, req.user.distId];
    const { rows } = await pool.query(sql, parameters);
    if (!rows.length) throw httpError(404, 'Data tidak ditemukan.');
    res.json(rows[0]);
  }));
}

app.get('/api/purchases', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`
    SELECT p.id, p.reference, p.total, p.note, p.created_at, s.name AS supplier_name,
      (SELECT COUNT(*)::INTEGER FROM purchase_items i WHERE i.dist_id=p.dist_id AND i.purchase_id=p.id) AS line_count
    FROM purchases p JOIN suppliers s ON s.id=p.supplier_id AND s.dist_id=p.dist_id
    WHERE p.dist_id=$1
    ORDER BY p.created_at DESC LIMIT 200
  `, [req.user.distId]);
  res.json(rows);
}));

app.post('/api/purchases', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.body?.supplierId)) throw httpError(400, 'Pilih supplier yang valid.');
  const lines = normalizeLines(req.body?.items, 'produk pembelian', false);
  const note = validateText(req.body?.note || '', 'Catatan', 500, false);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const supplier = await client.query('SELECT id FROM suppliers WHERE id=$1 AND dist_id=$2 FOR SHARE', [req.body.supplierId, req.user.distId]);
    if (!supplier.rowCount) throw httpError(400, 'Supplier tidak ditemukan.');
    const lineData = [];
    let totalCents = 0;
    for (const line of lines) {
      const { rows } = await client.query('SELECT id, name, stock, cost FROM products WHERE id=$1 AND dist_id=$2 AND active FOR UPDATE', [line.productId, req.user.distId]);
      if (!rows.length) throw httpError(400, 'Produk tidak ditemukan atau sudah dinonaktifkan.');
      const product = rows[0];
      if (product.stock + line.quantity > MAX_INTEGER) throw httpError(400, `Stok ${product.name} melebihi batas yang didukung.`);
      totalCents = addLineAmount(totalCents, line.quantity, line.unitAmount);
      lineData.push({ ...line, name: product.name, stock: product.stock, cost: toCents(product.cost, 'Harga beli') });
    }
    const purchaseId = crypto.randomUUID();
    const reference = `PB-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    await client.query(
      'INSERT INTO purchases (id, dist_id, reference, supplier_id, total, note) VALUES ($1, $2, $3, $4, $5, $6)',
      [purchaseId, req.user.distId, reference, req.body.supplierId, centsToAmount(totalCents), note || null]
    );
    for (const line of lineData) {
      const itemId = crypto.randomUUID();
      const subtotalCents = line.quantity * line.unitAmount;
      const updatedCostCents = line.stock + line.quantity
        ? Math.round((line.stock * line.cost + line.quantity * line.unitAmount) / (line.stock + line.quantity))
        : line.unitAmount;
      await client.query(
        'INSERT INTO purchase_items (id, dist_id, purchase_id, product_id, product_name, quantity, unit_cost, subtotal) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [itemId, req.user.distId, purchaseId, line.productId, line.name, line.quantity, centsToAmount(line.unitAmount), centsToAmount(subtotalCents)]
      );
      await client.query('UPDATE products SET stock=stock+$2, cost=$3 WHERE id=$1 AND dist_id=$4', [line.productId, line.quantity, centsToAmount(updatedCostCents), req.user.distId]);
    }
    await client.query('COMMIT');
    res.status(201).json({ id: purchaseId, reference, total: centsToAmount(totalCents) });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/sales', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`
    SELECT s.id, s.invoice_number, COALESCE(c.name, 'Pelanggan umum') AS customer_name,
      s.total, s.paid_amount, s.returned_total,
      GREATEST(0, s.total - s.returned_total - s.paid_amount) AS due,
      GREATEST(0, s.paid_amount - s.total + s.returned_total) AS refund_due,
      s.status, s.created_at
    FROM sales s LEFT JOIN customers c ON c.id=s.customer_id AND c.dist_id=s.dist_id
    WHERE s.dist_id=$1
    ORDER BY s.created_at DESC LIMIT 300
  `, [req.user.distId]);
  res.json(rows);
}));

app.get('/api/sales/:id/items', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID transaksi tidak valid.');
  const { rows } = await pool.query(`
    SELECT si.id, si.product_id, si.product_name, si.quantity, si.returned_quantity,
      si.quantity - si.returned_quantity AS available_quantity, si.unit_price, p.unit
    FROM sale_items si JOIN products p ON p.id=si.product_id AND p.dist_id=si.dist_id
    WHERE si.sale_id=$1 AND si.dist_id=$2 ORDER BY si.product_name
  `, [req.params.id, req.user.distId]);
  if (!rows.length) {
    const sale = await pool.query('SELECT 1 FROM sales WHERE id=$1 AND dist_id=$2', [req.params.id, req.user.distId]);
    if (!sale.rowCount) throw httpError(404, 'Transaksi tidak ditemukan.');
  }
  res.json(rows);
}));

app.post('/api/sales', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const lines = normalizeLines(req.body?.items, 'produk penjualan', true);
  const customerId = req.body?.customerId || null;
  if (customerId && !validId(customerId)) throw httpError(400, 'Pilih pelanggan yang valid.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (customerId) {
      const customer = await client.query('SELECT id FROM customers WHERE id=$1 AND dist_id=$2 FOR SHARE', [customerId, req.user.distId]);
      if (!customer.rowCount) throw httpError(400, 'Pelanggan tidak ditemukan.');
    }
    const lineData = [];
    let totalCents = 0;
    for (const line of lines) {
      const { rows } = await client.query('SELECT id, name, stock, price FROM products WHERE id=$1 AND dist_id=$2 AND active FOR UPDATE', [line.productId, req.user.distId]);
      if (!rows.length) throw httpError(400, 'Produk tidak ditemukan atau sudah dinonaktifkan.');
      const product = rows[0];
      if (product.stock < line.quantity) throw httpError(409, `Stok ${product.name} tidak mencukupi.`);
      const unitPriceCents = toCents(product.price, 'Harga jual');
      totalCents = addLineAmount(totalCents, line.quantity, unitPriceCents);
      lineData.push({ ...line, name: product.name, unitPriceCents });
    }
    const paidCents = toCents(req.body?.paidAmount ?? 0, 'Pembayaran awal');
    if (paidCents > totalCents) throw httpError(400, 'Pembayaran awal melebihi total penjualan.');
    const saleId = crypto.randomUUID();
    const invoiceNumber = `PJ-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const status = totalCents === 0 || paidCents === totalCents ? 'paid' : paidCents === 0 ? 'unpaid' : 'partial';
    await client.query(
      'INSERT INTO sales (id, dist_id, invoice_number, customer_id, total, paid_amount, status) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [saleId, req.user.distId, invoiceNumber, customerId, centsToAmount(totalCents), centsToAmount(paidCents), status]
    );
    for (const line of lineData) {
      const subtotalCents = line.quantity * line.unitPriceCents;
      await client.query(
        'INSERT INTO sale_items (id, dist_id, sale_id, product_id, product_name, quantity, unit_price, subtotal) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [crypto.randomUUID(), req.user.distId, saleId, line.productId, line.name, line.quantity, centsToAmount(line.unitPriceCents), centsToAmount(subtotalCents)]
      );
      await client.query('UPDATE products SET stock=stock-$2 WHERE id=$1 AND dist_id=$3', [line.productId, line.quantity, req.user.distId]);
    }
    if (paidCents > 0) {
      await client.query('INSERT INTO payments (id, dist_id, sale_id, amount, note) VALUES ($1, $2, $3, $4, $5)', [crypto.randomUUID(), req.user.distId, saleId, centsToAmount(paidCents), 'Pembayaran awal']);
    }
    await client.query('COMMIT');
    res.status(201).json({ id: saleId, invoiceNumber, total: centsToAmount(totalCents), status });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/receivables', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`
    SELECT s.id, s.invoice_number, COALESCE(c.name, 'Pelanggan umum') AS customer_name,
      s.total, s.paid_amount, s.returned_total,
      GREATEST(0, s.total - s.returned_total - s.paid_amount) AS due,
      s.created_at
    FROM sales s LEFT JOIN customers c ON c.id=s.customer_id AND c.dist_id=s.dist_id
    WHERE GREATEST(0, s.total - s.returned_total - s.paid_amount) > 0
      AND s.dist_id=$1
    ORDER BY s.created_at
  `, [req.user.distId]);
  res.json(rows);
}));

app.post('/api/sales/:id/payments', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID transaksi tidak valid.');
  const amountCents = toCents(req.body?.amount, 'Nominal pembayaran', false);
  const note = validateText(req.body?.note || '', 'Catatan', 300, false);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT id, total, paid_amount, returned_total FROM sales WHERE id=$1 AND dist_id=$2 FOR UPDATE', [req.params.id, req.user.distId]);
    if (!rows.length) throw httpError(404, 'Transaksi tidak ditemukan.');
    const sale = rows[0];
    const dueCents = toCents(sale.total, 'Total') - toCents(sale.returned_total, 'Retur') - toCents(sale.paid_amount, 'Pembayaran');
    if (amountCents > dueCents) throw httpError(400, 'Nominal pembayaran melebihi sisa piutang.');
    const paidCents = toCents(sale.paid_amount, 'Pembayaran') + amountCents;
    const status = toCents(sale.returned_total, 'Retur') > 0
      ? 'partially_returned'
      : paidCents >= toCents(sale.total, 'Total') ? 'paid' : 'partial';
    await client.query('INSERT INTO payments (id, dist_id, sale_id, amount, note) VALUES ($1, $2, $3, $4, $5)', [crypto.randomUUID(), req.user.distId, sale.id, centsToAmount(amountCents), note || null]);
    await client.query('UPDATE sales SET paid_amount=$2, status=$3 WHERE id=$1 AND dist_id=$4', [sale.id, centsToAmount(paidCents), status, req.user.distId]);
    await client.query('COMMIT');
    res.json({ paidAmount: centsToAmount(paidCents), due: centsToAmount(Math.max(0, dueCents - amountCents)) });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}));

app.post('/api/sales/:id/returns', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID transaksi tidak valid.');
  const reason = validateText(req.body?.reason, 'Alasan retur', 500);
  if (!Array.isArray(req.body?.items) || !req.body.items.length) throw httpError(400, 'Pilih minimal satu barang untuk diretur.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const saleResult = await client.query('SELECT id, total, paid_amount, returned_total FROM sales WHERE id=$1 AND dist_id=$2 FOR UPDATE', [req.params.id, req.user.distId]);
    if (!saleResult.rowCount) throw httpError(404, 'Transaksi tidak ditemukan.');
    const sale = saleResult.rows[0];
    const returnLines = [];
    const seen = new Set();
    let returnCents = 0;
    for (const item of req.body.items) {
      if (!validId(item?.saleItemId) || seen.has(item.saleItemId)) throw httpError(400, 'Baris retur tidak valid atau duplikat.');
      seen.add(item.saleItemId);
      const quantity = positiveInteger(item.quantity, 'Jumlah retur');
      const { rows } = await client.query(
        'SELECT id, product_id, product_name, quantity, returned_quantity, unit_price FROM sale_items WHERE id=$1 AND sale_id=$2 AND dist_id=$3 FOR UPDATE',
        [item.saleItemId, sale.id, req.user.distId]
      );
      if (!rows.length) throw httpError(400, 'Barang tidak ditemukan pada transaksi.');
      const line = rows[0];
      if (line.returned_quantity + quantity > line.quantity) throw httpError(400, `Jumlah retur melebihi barang terjual untuk ${line.product_name}.`);
      const unitPriceCents = toCents(line.unit_price, 'Harga barang');
      returnCents = addLineAmount(returnCents, quantity, unitPriceCents);
      const subtotalCents = unitPriceCents * quantity;
      returnLines.push({ ...line, quantity, unitPriceCents, subtotalCents });
    }
    const returnId = crypto.randomUUID();
    await client.query('INSERT INTO sales_returns (id, dist_id, sale_id, reason, total) VALUES ($1, $2, $3, $4, $5)', [returnId, req.user.distId, sale.id, reason, centsToAmount(returnCents)]);
    let returnedUnits = 0;
    for (const line of returnLines) {
      await client.query(
        'INSERT INTO return_items (id, dist_id, return_id, sale_item_id, product_id, product_name, quantity, unit_price, subtotal) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
        [crypto.randomUUID(), req.user.distId, returnId, line.id, line.product_id, line.product_name, line.quantity, centsToAmount(line.unitPriceCents), centsToAmount(line.subtotalCents)]
      );
      await client.query('UPDATE sale_items SET returned_quantity=returned_quantity+$2 WHERE id=$1 AND dist_id=$3', [line.id, line.quantity, req.user.distId]);
      await client.query('UPDATE products SET stock=stock+$2 WHERE id=$1 AND dist_id=$3', [line.product_id, line.quantity, req.user.distId]);
      returnedUnits += line.quantity;
    }
    const { rows: totals } = await client.query(
      'SELECT COALESCE(SUM(quantity), 0)::INTEGER AS sold, COALESCE(SUM(returned_quantity), 0)::INTEGER AS returned FROM sale_items WHERE sale_id=$1 AND dist_id=$2',
      [sale.id, req.user.distId]
    );
    const fullReturn = totals[0].sold === totals[0].returned;
    const returnedTotalCents = toCents(sale.returned_total, 'Retur') + returnCents;
    const netTotalCents = toCents(sale.total, 'Total') - returnedTotalCents;
    const paidCents = toCents(sale.paid_amount, 'Pembayaran');
    const status = fullReturn ? 'returned'
      : returnedTotalCents > 0 ? 'partially_returned'
        : paidCents >= netTotalCents ? 'paid' : paidCents > 0 ? 'partial' : 'unpaid';
    await client.query('UPDATE sales SET returned_total=$2, status=$3 WHERE id=$1 AND dist_id=$4', [sale.id, centsToAmount(returnedTotalCents), status, req.user.distId]);
    await client.query('COMMIT');
    res.status(201).json({
      id: returnId,
      total: centsToAmount(returnCents),
      due: centsToAmount(Math.max(0, netTotalCents - paidCents)),
      refundDue: centsToAmount(Math.max(0, paidCents - netTotalCents)),
      returnedUnits
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/reports', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const today = new Date().toISOString().slice(0, 10);
  const from = typeof req.query.from === 'string' ? req.query.from : today.slice(0, 8) + '01';
  const to = typeof req.query.to === 'string' ? req.query.to : today;
  const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!isDate(from) || !isDate(to) || from > to) {
    throw httpError(400, 'Periode laporan tidak valid.');
  }
  const [sales, collected, purchases, returns, topProducts] = await Promise.all([
    pool.query(`SELECT COUNT(*)::INTEGER AS transactions, COALESCE(SUM(total-returned_total),0) AS net_sales
      FROM sales WHERE dist_id=$3 AND created_at >= $1::date AND created_at < $2::date + INTERVAL '1 day'`, [from, to, req.user.distId]),
    pool.query(`SELECT COALESCE(SUM(amount),0) AS collected FROM payments
      WHERE dist_id=$3 AND paid_at >= $1::date AND paid_at < $2::date + INTERVAL '1 day'`, [from, to, req.user.distId]),
    pool.query(`SELECT COUNT(*)::INTEGER AS transactions, COALESCE(SUM(total),0) AS purchases
      FROM purchases WHERE dist_id=$3 AND created_at >= $1::date AND created_at < $2::date + INTERVAL '1 day'`, [from, to, req.user.distId]),
    pool.query(`SELECT COUNT(*)::INTEGER AS transactions, COALESCE(SUM(total),0) AS returned
      FROM sales_returns WHERE dist_id=$3 AND created_at >= $1::date AND created_at < $2::date + INTERVAL '1 day'`, [from, to, req.user.distId]),
    pool.query(`SELECT product_name, SUM(quantity-returned_quantity)::INTEGER AS quantity,
      SUM((quantity-returned_quantity)*unit_price) AS revenue FROM sale_items
      JOIN sales ON sales.id=sale_items.sale_id AND sales.dist_id=sale_items.dist_id
      WHERE sale_items.dist_id=$3 AND sales.created_at >= $1::date AND sales.created_at < $2::date + INTERVAL '1 day'
      GROUP BY product_name ORDER BY revenue DESC LIMIT 10`, [from, to, req.user.distId])
  ]);
  res.json({
    from, to,
    sales: { ...sales.rows[0], collected: collected.rows[0].collected },
    purchases: purchases.rows[0],
    returns: returns.rows[0],
    topProducts: topProducts.rows
  });
}));

app.use((error, req, res, next) => {
  if (!res.headersSent) {
    if (error.code !== '23505') console.error(error);
    const status = error.status || (error.code === '23505' ? 409 : 500);
    const message = error.code === '23505'
      ? error.constraint === 'users_email_lower_unique' ? 'Email sudah terdaftar.'
        : error.constraint === 'products_sku_key' ? 'SKU sudah digunakan.'
          : 'Data dengan nilai unik tersebut sudah ada.'
      : error.message || 'Terjadi kesalahan pada server.';
    res.status(status).json({ error: message });
    return;
  }
  next(error);
});

const PORT = Number(process.env.PORT) || 3100;
if (process.env.SESSION_SECRET && Buffer.byteLength(process.env.SESSION_SECRET, 'utf8') < 32) {
  throw new Error('SESSION_SECRET harus memiliki panjang minimal 32 byte.');
}
if (!process.env.SESSION_SECRET) {
  console.warn('SESSION_SECRET belum diatur; sesi admin akan dihapus saat server dimulai ulang.');
}
if (require.main === module) {
  app.listen(PORT, () => console.log(`WS Distribusi API berjalan di http://localhost:${PORT}`));
}

module.exports = { app, ensureSchema };
