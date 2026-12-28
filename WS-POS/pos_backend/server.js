require('dotenv').config();

const express = require('express');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const nodemailer = require('nodemailer');

const app = express();
const server = http.createServer(app);

const frontendOrigin = process.env.FRONTEND_ORIGIN || 'http://localhost:8080';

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

app.use(express.json({ limit: '8mb' }));

const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      options: '-c search_path=ws_pos,public'
    })
  : null;

const SESSION_COOKIE = 'ws_pos_session';
const { createRegistry } = require('../../shared/agent-registry.cjs');
const agentRegistry = createRegistry({ Pool, pool });
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const REGISTRATION_WINDOW_MS = 15 * 60 * 1000;
const REGISTRATION_LIMIT = 5;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const sessions = new Map();
const registrationAttempts = new Map();
const passwordResetAttempts = new Map();
const passwordResetVersions = new Map();
let smtpTransporter;
if (process.env.SESSION_SECRET && Buffer.byteLength(sessionSecret, 'utf8') < 32) {
  throw new Error('SESSION_SECRET harus memiliki panjang minimal 32 byte.');
}
if (!process.env.SESSION_SECRET) {
  console.warn('SESSION_SECRET belum diatur; sesi login akan dihapus saat server dimulai ulang.');
}

function limitRegistrationAttempts(req, res, next) {
  const now = Date.now();
  for (const [ip, attempt] of registrationAttempts) {
    if (now - attempt.startedAt >= REGISTRATION_WINDOW_MS) registrationAttempts.delete(ip);
  }
  const ip = req.ip || 'unknown';
  let attempt = registrationAttempts.get(ip);
  if (!attempt) {
    attempt = { startedAt: now, count: 0 };
    registrationAttempts.set(ip, attempt);
  }
  if (attempt.count >= REGISTRATION_LIMIT) {
    const retryAfter = Math.ceil((REGISTRATION_WINDOW_MS - (now - attempt.startedAt)) / 1000);
    res.setHeader('Retry-After', String(retryAfter));
    return res.status(429).json({ error: 'Terlalu banyak percobaan pendaftaran. Coba lagi beberapa saat.' });
  }
  attempt.count += 1;
  next();
}

function validateUserCredentials(body) {
  const { email: submittedEmail, password } = body || {};
  const email = typeof submittedEmail === 'string' ? submittedEmail.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    const error = new Error('Alamat email tidak valid.');
    error.status = 400;
    throw error;
  }
  if (typeof password !== 'string' || [...password].length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
    const error = new Error('Password harus minimal 8 karakter dan maksimal 72 byte UTF-8.');
    error.status = 400;
    throw error;
  }
  return { email, password };
}

function validateGrosirProfile(value) {
  const profile = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const namaGrosir = typeof profile.nama_grosir === 'string' ? profile.nama_grosir.trim() : '';
  const noTelp = typeof profile.no_telp === 'string' ? profile.no_telp.trim() : '';
  const alamat = typeof profile.alamat === 'string' ? profile.alamat.trim() : '';
  const owner = typeof profile.owner === 'string' ? profile.owner.trim() : '';
  if (!namaGrosir || namaGrosir.length > 200) {
    const error = new Error('Nama grosir wajib diisi dan maksimal 200 karakter.');
    error.status = 400;
    throw error;
  }
  if (!owner || owner.length > 200) {
    const error = new Error('Nama pemilik wajib diisi dan maksimal 200 karakter.');
    error.status = 400;
    throw error;
  }
  if (noTelp.length > 32 || alamat.length > 1000) {
    const error = new Error('Nomor telepon maksimal 32 karakter dan alamat maksimal 1.000 karakter.');
    error.status = 400;
    throw error;
  }

  const photo = profile.foto_toko || null;
  if (photo === null) return { namaGrosir, noTelp, alamat, owner, fotoToko: null };
  const photoMatch = typeof photo === 'string'
    ? photo.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/)
    : null;
  if (!photoMatch) {
    const error = new Error('Foto toko harus berupa file JPG, PNG, atau WebP.');
    error.status = 400;
    throw error;
  }
  const photoBytes = Buffer.from(photoMatch[2], 'base64');
  if (!photoBytes.length || photoBytes.length > 2 * 1024 * 1024 || photoBytes.toString('base64') !== photoMatch[2]) {
    const error = new Error('Foto toko kosong, tidak valid, atau melebihi 2 MB.');
    error.status = 400;
    throw error;
  }
  const signatureValid = photoMatch[1] === 'image/jpeg'
    ? photoBytes[0] === 0xff && photoBytes[1] === 0xd8 && photoBytes[2] === 0xff
    : photoMatch[1] === 'image/png'
      ? photoBytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      : photoBytes.toString('ascii', 0, 4) === 'RIFF' && photoBytes.toString('ascii', 8, 12) === 'WEBP';
  if (!signatureValid) {
    const error = new Error('Isi file foto toko tidak sesuai dengan formatnya.');
    error.status = 400;
    throw error;
  }
  return { namaGrosir, noTelp, alamat, owner, fotoToko: photo };
}

async function insertUserAccount(email, password, grosirId) {
  await ensureDatabase();
  const passwordHash = await bcrypt.hash(password, 12);
  const { rows } = await pool.query(
    'INSERT INTO users (email, password_hash, grosir_id) VALUES ($1, $2, $3) RETURNING id, email, created_at',
    [email, passwordHash, grosirId]
  );
  return rows[0];
}

async function insertGrosirAndOwnerAccount(email, password, profile, referralCode = null) {
  await ensureDatabase();
  const passwordHash = await bcrypt.hash(password, 12);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: grosirRows } = await client.query(
      'INSERT INTO grosir (nama_grosir, no_telp, alamat, owner, foto_toko, referral_code) VALUES ($1, $2, $3, $4, $5, $6) RETURNING grosir_id, nama_grosir, no_telp, alamat, owner',
      [profile.namaGrosir, profile.noTelp || null, profile.alamat || null, profile.owner, profile.fotoToko, referralCode]
    );
    const { rows: userRows } = await client.query(
      'INSERT INTO users (email, password_hash, grosir_id) VALUES ($1, $2, $3) RETURNING id, email, created_at, grosir_id',
      [email, passwordHash, grosirRows[0].grosir_id]
    );
    await client.query('COMMIT');
    return { grosir: grosirRows[0], user: userRows[0] };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

let databaseInitialized = false;
let databaseInitialization;
const resources = {
  products: {
    table: 'products',
    columns: ['sku', 'name', 'category', 'price', 'cost', 'stock', 'image_url', 'supplier_id'],
    required: ['name', 'price', 'stock'],
    tenantColumn: 'grosir_id'
  },
  suppliers: {
    table: 'suppliers',
    columns: ['name', 'phone', 'email', 'address'],
    required: ['name'],
    tenantColumn: 'grosir_id'
  },
  customers: {
    table: 'customers',
    columns: ['name', 'phone', 'email', 'address'],
    required: ['name'],
    tenantColumn: 'grosir_id'
  }
};

async function ensureDatabase() {
  if (!pool) {
    const error = new Error('DATABASE_URL belum dikonfigurasi.');
    error.status = 503;
    error.code = 'DATABASE_NOT_CONFIGURED';
    throw error;
  }
  if (databaseInitialized) return;
  if (!databaseInitialization) {
    databaseInitialization = (async () => {
      await pool.query(`
    CREATE SCHEMA IF NOT EXISTS ws_pos;
    DO $$
    DECLARE table_name TEXT;
    BEGIN
      FOREACH table_name IN ARRAY ARRAY[
        'customers', 'products', 'purchase_order_items', 'purchase_orders',
        'sale_items', 'sale_return_items', 'sale_returns', 'sales',
        'suppliers', 'users', 'mst_grosir', 'grosir'
      ] LOOP
        IF EXISTS (
          SELECT 1 FROM pg_tables
          WHERE schemaname = 'public' AND tablename = table_name
        ) THEN
          EXECUTE format('ALTER TABLE public.%I SET SCHEMA ws_pos', table_name);
        END IF;
      END LOOP;
    END $$;
    DO $$
    BEGIN
      IF to_regclass('ws_pos.mst_grosir') IS NOT NULL
         AND to_regclass('ws_pos.grosir') IS NULL THEN
        ALTER TABLE ws_pos.mst_grosir RENAME TO grosir;
      ELSIF to_regclass('ws_pos.mst_grosir') IS NOT NULL
         AND to_regclass('ws_pos.grosir') IS NOT NULL THEN
        RAISE EXCEPTION 'Both ws_pos.mst_grosir and ws_pos.grosir exist; refusing to merge them automatically.';
      END IF;
    END $$;
    ALTER SEQUENCE IF EXISTS public.product_sku_seq SET SCHEMA ws_pos;
    ALTER SEQUENCE IF EXISTS public.purchase_order_seq SET SCHEMA ws_pos;
    ALTER SEQUENCE IF EXISTS public.sale_return_seq SET SCHEMA ws_pos;
    DO $$
    BEGIN
      IF to_regprocedure('public.assign_product_sku()') IS NOT NULL
         AND to_regprocedure('ws_pos.assign_product_sku()') IS NULL THEN
        ALTER FUNCTION public.assign_product_sku() SET SCHEMA ws_pos;
      END IF;
    END $$;
    CREATE SEQUENCE IF NOT EXISTS product_sku_seq;
    CREATE TABLE IF NOT EXISTS grosir (
      grosir_id SERIAL PRIMARY KEY,
      nama_grosir TEXT NOT NULL,
      no_telp TEXT,
      alamat TEXT,
      owner TEXT,
      foto_toko TEXT,
      tgl_akses TIMESTAMPTZ,
      st_app TEXT,
      tgl_trial DATE
    );
    ALTER TABLE grosir ADD COLUMN IF NOT EXISTS tgl_akses TIMESTAMPTZ;
    ALTER TABLE grosir ADD COLUMN IF NOT EXISTS st_app TEXT;
    ALTER TABLE grosir ADD COLUMN IF NOT EXISTS tgl_trial DATE;
    ALTER TABLE grosir ADD COLUMN IF NOT EXISTS trial_days INTEGER CHECK (trial_days BETWEEN 1 AND 3650);
    ALTER TABLE grosir ADD COLUMN IF NOT EXISTS referral_code TEXT;
    ALTER TABLE grosir ADD COLUMN IF NOT EXISTS subscription_package TEXT;
    ALTER TABLE grosir ADD COLUMN IF NOT EXISTS subscription_duration TEXT;
    ALTER TABLE grosir ADD COLUMN IF NOT EXISTS rental_period TEXT;
    CREATE TABLE IF NOT EXISTS suppliers (
      id SERIAL PRIMARY KEY,
      grosir_id INTEGER NOT NULL REFERENCES grosir(grosir_id),
      name TEXT NOT NULL,
      phone TEXT,
      email TEXT,
      address TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS customers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      grosir_id INTEGER NOT NULL REFERENCES grosir(grosir_id),
      name TEXT NOT NULL,
      phone TEXT,
      email TEXT,
      address TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'ws_pos' AND table_name = 'customers' AND column_name = 'grosir_id'
      ) THEN
        ALTER TABLE customers ADD COLUMN grosir_id INTEGER REFERENCES grosir(grosir_id);
        UPDATE customers SET grosir_id = 1 WHERE grosir_id IS NULL;
      END IF;
    END $$;
    ALTER TABLE customers ALTER COLUMN grosir_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS customers_grosir_id_idx ON customers(grosir_id);
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS grosir_id INTEGER REFERENCES grosir(grosir_id) ON DELETE SET NULL;
    UPDATE users SET grosir_id = 1 WHERE grosir_id IS NULL;
    ALTER TABLE users ALTER COLUMN grosir_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS users_grosir_id_idx ON users(grosir_id);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS status_trial TEXT NOT NULL DEFAULT 'berlangganan' CHECK (status_trial IN ('trial','berlangganan'));
    ALTER TABLE users ADD COLUMN IF NOT EXISTS tanggal_trial DATE;
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS products (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      grosir_id INTEGER NOT NULL REFERENCES grosir(grosir_id),
      sku TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT,
      price NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (price >= 0),
      cost NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (cost >= 0),
      stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
      image_url TEXT,
      supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE products ADD COLUMN IF NOT EXISTS image_url TEXT;
    ALTER TABLE products ADD COLUMN IF NOT EXISTS used_last DATE NOT NULL DEFAULT CURRENT_DATE;
    CREATE SEQUENCE IF NOT EXISTS purchase_order_seq;
    CREATE TABLE IF NOT EXISTS purchase_orders (
      id SERIAL PRIMARY KEY,
      grosir_id INTEGER NOT NULL REFERENCES grosir(grosir_id),
      po_number TEXT NOT NULL UNIQUE,
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
      status TEXT NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered', 'received')),
      total NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (total >= 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      received_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS purchase_order_items (
      id SERIAL PRIMARY KEY,
      grosir_id INTEGER NOT NULL REFERENCES grosir(grosir_id),
      purchase_order_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
      product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
      product_sku TEXT NOT NULL,
      product_name TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_cost NUMERIC(14, 2) NOT NULL CHECK (unit_cost >= 0),
      subtotal NUMERIC(14, 2) NOT NULL CHECK (subtotal >= 0),
      received_quantity INTEGER NOT NULL DEFAULT 0,
      qty_jual INTEGER NOT NULL DEFAULT 0
    );
    ALTER TABLE purchase_order_items
      ADD COLUMN IF NOT EXISTS purchase_order_id INTEGER REFERENCES purchase_orders(id) ON DELETE CASCADE;
    ALTER TABLE purchase_order_items
      ADD COLUMN IF NOT EXISTS received_quantity INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE purchase_order_items
      ADD COLUMN IF NOT EXISTS qty_jual INTEGER NOT NULL DEFAULT 0;
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'purchase_order_items_received_quantity_check'
          AND conrelid = 'purchase_order_items'::regclass
      ) THEN
        ALTER TABLE purchase_order_items
          ADD CONSTRAINT purchase_order_items_received_quantity_check
          CHECK (received_quantity >= 0 AND received_quantity <= quantity);
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'purchase_order_items_qty_jual_check'
          AND conrelid = 'purchase_order_items'::regclass
      ) THEN
        ALTER TABLE purchase_order_items
          ADD CONSTRAINT purchase_order_items_qty_jual_check
          CHECK (qty_jual >= 0 AND qty_jual <= received_quantity);
      END IF;
    END $$;
    CREATE INDEX IF NOT EXISTS purchase_orders_created_at_idx ON purchase_orders(created_at);
    CREATE INDEX IF NOT EXISTS purchase_orders_supplier_id_idx ON purchase_orders(supplier_id);
    CREATE INDEX IF NOT EXISTS purchase_order_items_order_id_idx ON purchase_order_items(purchase_order_id);
    CREATE INDEX IF NOT EXISTS purchase_order_items_available_stock_idx
      ON purchase_order_items(product_id, grosir_id, id)
      WHERE received_quantity > qty_jual;
    CREATE TABLE IF NOT EXISTS sales (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      grosir_id INTEGER NOT NULL REFERENCES grosir(grosir_id),
      invoice_number TEXT NOT NULL UNIQUE,
      customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
      total NUMERIC(14, 2) NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'completed',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE sales ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'completed';
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'sales_status_check' AND conrelid = 'sales'::regclass
      ) THEN
        ALTER TABLE sales ADD CONSTRAINT sales_status_check
          CHECK (status IN ('completed', 'partially_returned', 'returned'));
      END IF;
    END $$;
    CREATE TABLE IF NOT EXISTS sale_items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      grosir_id INTEGER NOT NULL REFERENCES grosir(grosir_id),
      sale_id UUID NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      product_id UUID REFERENCES products(id) ON DELETE SET NULL, product_name TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0), unit_price NUMERIC(14, 2) NOT NULL,
      subtotal NUMERIC(14, 2) NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sale_item_purchase_order_allocations (
      id SERIAL PRIMARY KEY,
      grosir_id INTEGER NOT NULL REFERENCES grosir(grosir_id),
      sale_item_id UUID NOT NULL,
      purchase_order_item_id INTEGER,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      returned_quantity INTEGER NOT NULL DEFAULT 0
    );
    ALTER TABLE sale_item_purchase_order_allocations
      ADD COLUMN IF NOT EXISTS returned_quantity INTEGER NOT NULL DEFAULT 0;
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'sale_item_po_allocations_returned_quantity_check'
          AND conrelid = 'sale_item_purchase_order_allocations'::regclass
      ) THEN
        ALTER TABLE sale_item_purchase_order_allocations
          ADD CONSTRAINT sale_item_po_allocations_returned_quantity_check
          CHECK (returned_quantity >= 0 AND returned_quantity <= quantity);
      END IF;
    END $$;
    CREATE INDEX IF NOT EXISTS sale_item_purchase_order_allocations_sale_item_idx
      ON sale_item_purchase_order_allocations(sale_item_id, grosir_id, id);
    CREATE INDEX IF NOT EXISTS sale_item_purchase_order_allocations_purchase_order_item_idx
      ON sale_item_purchase_order_allocations(purchase_order_item_id, grosir_id)
      WHERE purchase_order_item_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS sale_item_purchase_order_allocations_sale_po_unique
      ON sale_item_purchase_order_allocations(sale_item_id, purchase_order_item_id)
      WHERE purchase_order_item_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS sale_item_purchase_order_allocations_sale_untracked_unique
      ON sale_item_purchase_order_allocations(sale_item_id)
      WHERE purchase_order_item_id IS NULL;
    CREATE SEQUENCE IF NOT EXISTS sale_return_seq;
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'ws_pos' AND table_name = 'sale_returns') THEN
        BEGIN
          DROP TABLE IF EXISTS ws_pos.sale_return_items CASCADE;
          DROP TABLE IF EXISTS ws_pos.sale_returns CASCADE;
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
      END IF;
    END $$;
    CREATE TABLE IF NOT EXISTS sale_returns (
      id SERIAL PRIMARY KEY,
      grosir_id INTEGER NOT NULL REFERENCES grosir(grosir_id),
      return_number TEXT NOT NULL UNIQUE,
      sale_id UUID NOT NULL REFERENCES sales(id) ON DELETE RESTRICT,
      reason TEXT NOT NULL,
      total NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (total >= 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS sale_return_items (
      id SERIAL PRIMARY KEY,
      grosir_id INTEGER NOT NULL REFERENCES grosir(grosir_id),
      return_id INTEGER NOT NULL REFERENCES sale_returns(id) ON DELETE CASCADE,
      sale_item_id UUID NOT NULL REFERENCES sale_items(id) ON DELETE RESTRICT,
      product_name TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price NUMERIC(14, 2) NOT NULL CHECK (unit_price >= 0),
      subtotal NUMERIC(14, 2) NOT NULL CHECK (subtotal >= 0),
      UNIQUE (return_id, sale_item_id)
    );
    ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS grosir_id INTEGER REFERENCES grosir(grosir_id);
    UPDATE suppliers SET grosir_id = 1 WHERE grosir_id IS NULL;
    ALTER TABLE suppliers ALTER COLUMN grosir_id SET NOT NULL;
    ALTER TABLE products ADD COLUMN IF NOT EXISTS grosir_id INTEGER REFERENCES grosir(grosir_id);
    UPDATE products SET grosir_id = 1 WHERE grosir_id IS NULL;
    ALTER TABLE products ALTER COLUMN grosir_id SET NOT NULL;
    ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS grosir_id INTEGER REFERENCES grosir(grosir_id);
    UPDATE purchase_orders SET grosir_id = 1 WHERE grosir_id IS NULL;
    ALTER TABLE purchase_orders ALTER COLUMN grosir_id SET NOT NULL;
    ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS grosir_id INTEGER REFERENCES grosir(grosir_id);
    UPDATE purchase_order_items SET grosir_id = 1 WHERE grosir_id IS NULL;
    ALTER TABLE purchase_order_items ALTER COLUMN grosir_id SET NOT NULL;
    ALTER TABLE sales ADD COLUMN IF NOT EXISTS grosir_id INTEGER REFERENCES grosir(grosir_id);
    UPDATE sales SET grosir_id = 1 WHERE grosir_id IS NULL;
    ALTER TABLE sales ALTER COLUMN grosir_id SET NOT NULL;
    ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS grosir_id INTEGER REFERENCES grosir(grosir_id);
    UPDATE sale_items SET grosir_id = 1 WHERE grosir_id IS NULL;
    ALTER TABLE sale_items ALTER COLUMN grosir_id SET NOT NULL;
    ALTER TABLE sale_returns ADD COLUMN IF NOT EXISTS grosir_id INTEGER REFERENCES grosir(grosir_id);
    UPDATE sale_returns SET grosir_id = 1 WHERE grosir_id IS NULL;
    ALTER TABLE sale_returns ALTER COLUMN grosir_id SET NOT NULL;
    ALTER TABLE sale_return_items ADD COLUMN IF NOT EXISTS grosir_id INTEGER REFERENCES grosir(grosir_id);
    UPDATE sale_return_items SET grosir_id = 1 WHERE grosir_id IS NULL;
    ALTER TABLE sale_return_items ALTER COLUMN grosir_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS suppliers_grosir_id_idx ON suppliers(grosir_id);
    CREATE INDEX IF NOT EXISTS products_grosir_id_idx ON products(grosir_id);
    CREATE INDEX IF NOT EXISTS purchase_orders_grosir_id_idx ON purchase_orders(grosir_id);
    CREATE INDEX IF NOT EXISTS purchase_order_items_grosir_id_idx ON purchase_order_items(grosir_id);
    CREATE INDEX IF NOT EXISTS sales_grosir_id_idx ON sales(grosir_id);
    CREATE INDEX IF NOT EXISTS sale_items_grosir_id_idx ON sale_items(grosir_id);
    CREATE INDEX IF NOT EXISTS sale_returns_grosir_id_idx ON sale_returns(grosir_id);
    CREATE INDEX IF NOT EXISTS sale_return_items_grosir_id_idx ON sale_return_items(grosir_id);
    CREATE UNIQUE INDEX IF NOT EXISTS suppliers_id_grosir_unique ON suppliers(id, grosir_id);
    CREATE UNIQUE INDEX IF NOT EXISTS customers_id_grosir_unique ON customers(id, grosir_id);
    CREATE UNIQUE INDEX IF NOT EXISTS products_id_grosir_unique ON products(id, grosir_id);
    CREATE UNIQUE INDEX IF NOT EXISTS purchase_orders_id_grosir_unique ON purchase_orders(id, grosir_id);
    CREATE UNIQUE INDEX IF NOT EXISTS purchase_order_items_id_grosir_unique ON purchase_order_items(id, grosir_id);
    CREATE UNIQUE INDEX IF NOT EXISTS sales_id_grosir_unique ON sales(id, grosir_id);
    CREATE UNIQUE INDEX IF NOT EXISTS sale_items_id_grosir_unique ON sale_items(id, grosir_id);
    CREATE UNIQUE INDEX IF NOT EXISTS sale_returns_id_grosir_unique ON sale_returns(id, grosir_id);
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_supplier_grosir_fkey' AND conrelid = 'ws_pos.products'::regclass) THEN
        ALTER TABLE products ADD CONSTRAINT products_supplier_grosir_fkey
          FOREIGN KEY (supplier_id, grosir_id) REFERENCES suppliers(id, grosir_id);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_orders_supplier_grosir_fkey' AND conrelid = 'ws_pos.purchase_orders'::regclass) THEN
        ALTER TABLE purchase_orders ADD CONSTRAINT purchase_orders_supplier_grosir_fkey
          FOREIGN KEY (supplier_id, grosir_id) REFERENCES suppliers(id, grosir_id);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_order_items_order_grosir_fkey' AND conrelid = 'ws_pos.purchase_order_items'::regclass) THEN
        ALTER TABLE purchase_order_items ADD CONSTRAINT purchase_order_items_order_grosir_fkey
          FOREIGN KEY (purchase_order_id, grosir_id) REFERENCES purchase_orders(id, grosir_id);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_order_items_product_grosir_fkey' AND conrelid = 'ws_pos.purchase_order_items'::regclass) THEN
        ALTER TABLE purchase_order_items ADD CONSTRAINT purchase_order_items_product_grosir_fkey
          FOREIGN KEY (product_id, grosir_id) REFERENCES products(id, grosir_id);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sales_customer_grosir_fkey' AND conrelid = 'ws_pos.sales'::regclass) THEN
        ALTER TABLE sales ADD CONSTRAINT sales_customer_grosir_fkey
          FOREIGN KEY (customer_id, grosir_id) REFERENCES customers(id, grosir_id);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sale_items_sale_grosir_fkey' AND conrelid = 'ws_pos.sale_items'::regclass) THEN
        ALTER TABLE sale_items ADD CONSTRAINT sale_items_sale_grosir_fkey
          FOREIGN KEY (sale_id, grosir_id) REFERENCES sales(id, grosir_id);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sale_items_product_grosir_fkey' AND conrelid = 'ws_pos.sale_items'::regclass) THEN
        ALTER TABLE sale_items ADD CONSTRAINT sale_items_product_grosir_fkey
          FOREIGN KEY (product_id, grosir_id) REFERENCES products(id, grosir_id);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sale_item_po_allocations_sale_grosir_fkey' AND conrelid = 'ws_pos.sale_item_purchase_order_allocations'::regclass) THEN
        ALTER TABLE sale_item_purchase_order_allocations ADD CONSTRAINT sale_item_po_allocations_sale_grosir_fkey
          FOREIGN KEY (sale_item_id, grosir_id) REFERENCES sale_items(id, grosir_id) ON DELETE CASCADE;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sale_item_po_allocations_po_grosir_fkey' AND conrelid = 'ws_pos.sale_item_purchase_order_allocations'::regclass) THEN
        ALTER TABLE sale_item_purchase_order_allocations ADD CONSTRAINT sale_item_po_allocations_po_grosir_fkey
          FOREIGN KEY (purchase_order_item_id, grosir_id) REFERENCES purchase_order_items(id, grosir_id);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sale_returns_sale_grosir_fkey' AND conrelid = 'ws_pos.sale_returns'::regclass) THEN
        ALTER TABLE sale_returns ADD CONSTRAINT sale_returns_sale_grosir_fkey
          FOREIGN KEY (sale_id, grosir_id) REFERENCES sales(id, grosir_id);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sale_return_items_return_grosir_fkey' AND conrelid = 'ws_pos.sale_return_items'::regclass) THEN
        ALTER TABLE sale_return_items ADD CONSTRAINT sale_return_items_return_grosir_fkey
          FOREIGN KEY (return_id, grosir_id) REFERENCES sale_returns(id, grosir_id);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sale_return_items_sale_item_grosir_fkey' AND conrelid = 'ws_pos.sale_return_items'::regclass) THEN
        ALTER TABLE sale_return_items ADD CONSTRAINT sale_return_items_sale_item_grosir_fkey
          FOREIGN KEY (sale_item_id, grosir_id) REFERENCES sale_items(id, grosir_id);
      END IF;
    END $$;
    CREATE INDEX IF NOT EXISTS sales_created_at_idx ON sales(created_at);
    CREATE INDEX IF NOT EXISTS sale_items_sale_id_idx ON sale_items(sale_id);
    CREATE INDEX IF NOT EXISTS sale_returns_sale_id_idx ON sale_returns(sale_id);
    CREATE INDEX IF NOT EXISTS sale_return_items_sale_item_id_idx ON sale_return_items(sale_item_id);
    CREATE INDEX IF NOT EXISTS sale_return_items_return_id_idx ON sale_return_items(return_id);
    CREATE OR REPLACE FUNCTION assign_product_sku()
    RETURNS TRIGGER AS $$
    DECLARE sku_number BIGINT;
    BEGIN
      sku_number := nextval('product_sku_seq');
      NEW.sku := 'SKU' || CASE
        WHEN sku_number < 1000000 THEN LPAD(sku_number::TEXT, 6, '0')
        ELSE sku_number::TEXT
      END;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS products_assign_sku ON products;
    CREATE TRIGGER products_assign_sku
      BEFORE INSERT ON products
      FOR EACH ROW EXECUTE FUNCTION assign_product_sku();
      `);

      const { rows: maxSkuRows } = await pool.query(`
        SELECT COALESCE(MAX(substring(sku FROM '^SKU([0-9]+)$')::BIGINT), 0) AS max_number
        FROM products
      `);
      const { rows: sequenceRows } = await pool.query('SELECT last_value FROM product_sku_seq');
      const nextSkuNumber = Number(maxSkuRows[0].max_number) + 1;
      if (Number(sequenceRows[0].last_value) < nextSkuNumber) {
        await pool.query("SELECT setval('product_sku_seq', $1, false)", [nextSkuNumber]);
      }
      databaseInitialized = true;
    })().catch((error) => {
      databaseInitialization = null;
      throw error;
    });
  }
  await databaseInitialization;
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function limitPasswordReset(req, res, next) {
  const now = Date.now();
  for (const [ip, entry] of passwordResetAttempts) {
    if (entry.expiresAt <= now) passwordResetAttempts.delete(ip);
  }
  const entry = passwordResetAttempts.get(req.ip) || { count: 0, expiresAt: now + 15 * 60 * 1000 };
  entry.count += 1;
  passwordResetAttempts.set(req.ip, entry);
  if (entry.count > 10) return res.status(429).json({ error: 'Terlalu banyak percobaan. Coba lagi setelah 15 menit.' });
  next();
}

function getSmtpTransporter() {
  const { SMTP_HOST: host, SMTP_USER: user, SMTP_PASS: pass, SMTP_FROM: from } = process.env;
  const port = Number(process.env.SMTP_PORT);
  if (!host || !user || !pass || !from || !Number.isInteger(port) || port < 1 || port > 65535) {
    const error = new Error('Pengiriman email belum dikonfigurasi. Hubungi administrator.');
    error.status = 503;
    throw error;
  }
  if (!smtpTransporter) {
    smtpTransporter = nodemailer.createTransport({
      host, port, secure: process.env.SMTP_SECURE === 'true' || port === 465,
      auth: { user, pass }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000
    });
  }
  return { transporter: smtpTransporter, from };
}

function getSession(req) {
  const cookiePrefix = `${SESSION_COOKIE}=`;
  const cookie = (req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(cookiePrefix));
  if (!cookie) return null;

  const [token, signature, ...extraParts] = cookie.slice(cookiePrefix.length).split('.');
  if (extraParts.length || !/^[a-f0-9]{64}$/.test(token || '') || !/^[a-f0-9]{64}$/.test(signature || '')) return null;

  const expectedSignature = crypto.createHmac('sha256', sessionSecret).update(token).digest();
  const suppliedSignature = Buffer.from(signature, 'hex');
  if (!crypto.timingSafeEqual(expectedSignature, suppliedSignature)) return null;

  const session = sessions.get(token);
  if (!session || session.expiresAt <= Date.now()) {
    sessions.delete(token);
    return null;
  }
  return { token, ...session };
}

function setSessionCookie(res, token) {
  const signature = crypto.createHmac('sha256', sessionSecret).update(token).digest('hex');
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}.${signature}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}${secure}`);
}

function createSession(user, res) {
  const now = Date.now();
  for (const [token, session] of sessions) {
    if (session.expiresAt <= now) sessions.delete(token);
  }
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { id: user.id, email: user.email, grosirId: user.grosir_id ?? null, passwordHash: user.password_hash, trialExpired: Boolean(user.trial_expired), expiresAt: now + SESSION_TTL_MS });
  setSessionCookie(res, token);
  return { user: { id: user.id, email: user.email, trialExpired: Boolean(user.trial_expired) } };
}

function clearSessionCookie(res) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`);
}

async function validAccountSession(session) {
  await ensureDatabase();
  const { rowCount } = await pool.query(
    'SELECT 1 FROM users WHERE id = $1 AND grosir_id = $2 AND password_hash = $3 AND email = $4',
    [session.id, session.grosirId, session.passwordHash, session.email]
  );
  if (!rowCount) sessions.delete(session.token);
  return rowCount > 0;
}

const requireAuthentication = asyncRoute(async (req, res, next) => {
  const session = getSession(req);
  if (!session || !(await validAccountSession(session))) {
    clearSessionCookie(res);
    return res.status(401).json({ error: 'Sesi tidak valid. Silakan login kembali.' });
  }
  req.user = { id: session.id, email: session.email, grosirId: session.grosirId };
  next();
});

function requireGrosirId(req, res) {
  const grosirId = req.user.grosirId;
  if (!Number.isSafeInteger(grosirId) || grosirId < 1) {
    res.status(403).json({ error: 'Akun ini belum terhubung ke grosir.' });
    return null;
  }
  return grosirId;
}

app.get('/api/health', (req, res) => {
  res.json({ databaseConfigured: Boolean(pool) });
});

app.get('/api/session', asyncRoute(async (req, res) => {
  const session = getSession(req);
  if (!session || !(await validAccountSession(session))) {
    clearSessionCookie(res);
    return res.json({ authenticated: false });
  }
  const { rows } = await pool.query(
    `SELECT CASE WHEN LOWER(TRIM(g.st_app))='trial'
      AND (g.tgl_trial IS NULL OR CURRENT_DATE >= g.tgl_trial + COALESCE(g.trial_days,7))
      THEN TRUE ELSE FALSE END AS trial_expired
     FROM users u LEFT JOIN grosir g ON g.grosir_id=u.grosir_id WHERE u.id=$1`,
    [session.id]
  );
  res.json({
    authenticated: true,
    user: { id: session.id, email: session.email, trialExpired: Boolean(rows[0]?.trial_expired) }
  });
}));

const registrationApps = {
  'WS POS': 'pos',
  'WS Distribusi': 'dist'
};
let registrationColumnsReady = false;

async function ensureRegistrationColumns() {
  if (registrationColumnsReady) return;
  for (const schema of ['ws_pos', 'ws_dist']) {
    await pool.query(`ALTER TABLE ${schema}.users ADD COLUMN IF NOT EXISTS status_trial TEXT NOT NULL DEFAULT 'berlangganan' CHECK (status_trial IN ('trial','berlangganan'))`);
    await pool.query(`ALTER TABLE ${schema}.users ADD COLUMN IF NOT EXISTS tanggal_trial DATE`);
  }
  await pool.query('ALTER TABLE ws_dist.distributor ADD COLUMN IF NOT EXISTS referral_code TEXT');
  await pool.query('ALTER TABLE ws_dist.distributor ADD COLUMN IF NOT EXISTS trial_days INTEGER CHECK (trial_days BETWEEN 1 AND 3650)');
  await pool.query('ALTER TABLE ws_dist.distributor ADD COLUMN IF NOT EXISTS subscription_package TEXT');
  await pool.query('ALTER TABLE ws_dist.distributor ADD COLUMN IF NOT EXISTS subscription_duration TEXT');
  registrationColumnsReady = true;
}

app.post('/api/pendaftaran', limitRegistrationAttempts, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const referredAgent = body.agentPhone
    ? await agentRegistry.resolveAgentByPhone(body.agentPhone)
    : await agentRegistry.referral(body.referralCode);
  const referralCode = typeof referredAgent === 'object'
    ? referredAgent?.referral_code || null
    : referredAgent;
  const { email, password } = validateUserCredentials(body);
  const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
  const nama = text(body.nama, 200);
  const telp = text(body.telp, 30);
  const alamat = text(body.alamat, 500);
  const owner = text(body.owner, 200);
  const subscriptionPackage = body.paket === 'Trial' ? 'Trial' : 'Berlangganan';
  const subscriptionDuration = body.durasi === '12' ? '12' : body.durasi === '1' ? '1' : 'trial';
  if (!nama || !alamat || !/^\+?[0-9\s-]{8,16}$/.test(telp)) {
    return res.status(400).json({ error: 'Nama, nomor telepon, dan alamat wajib diisi dengan benar.' });
  }
  const isTrial = body.paket === 'Trial';
  if (!isTrial && body.paket !== 'Berlangganan') {
    return res.status(400).json({ error: 'Jenis pendaftaran tidak valid.' });
  }
  const requested = Array.isArray(body.aplikasi) ? body.aplikasi : [];
  const targets = [...new Set(requested.map((name) => registrationApps[name]).filter(Boolean))];
  if (!targets.length) {
    return res.status(400).json({ error: 'Pilih minimal satu aplikasi yang memiliki akun pengguna.' });
  }

  await ensureDatabase();
  await ensureRegistrationColumns();
  const trialDays = isTrial ? (await agentRegistry.query('SELECT trial_days FROM admin.system_settings WHERE id=TRUE')).rows[0]?.trial_days : null;
  if (isTrial && !trialDays) throw Object.assign(new Error('Pengaturan masa trial belum tersedia. Hubungi administrator.'), { status:503 });
  const passwordHash = await bcrypt.hash(password, 12);
  const status = isTrial ? 'trial' : 'berlangganan';
  const client = await pool.connect();
  const mappedClients = [];
  try {
    await client.query('BEGIN');
    if (targets.includes('pos')) {
      const { rows } = await client.query(
        `INSERT INTO ws_pos.grosir (nama_grosir,no_telp,alamat,owner,referral_code,st_app,tgl_trial,trial_days,subscription_package,subscription_duration)
         VALUES ($1,$2,$3,$4,$5,$7,CURRENT_DATE,$6,$8,$9) RETURNING grosir_id`,
        [nama, telp, alamat, owner || nama, referralCode, trialDays, isTrial ? 'Trial' : 'Subscribe', subscriptionPackage, subscriptionDuration]
      );
      await client.query(
        "INSERT INTO ws_pos.users (email,password_hash,grosir_id,status_trial,tanggal_trial) VALUES ($1,$2,$3,$4,CASE WHEN $4='trial' THEN CURRENT_DATE ELSE NULL END)",
        [email, passwordHash, rows[0].grosir_id, status]
      );
      mappedClients.push({ product: 'pos', clientId: String(rows[0].grosir_id) });
    }
    if (targets.includes('dist')) {
      const { rows } = await client.query(
        `INSERT INTO ws_dist.distributor (nama_dist,alamat,owner,no_telp,referral_code,st_app,tgl_trial,trial_days,subscription_package,subscription_duration)
         VALUES ($1,$2,$1,$3,$4,$6,CURRENT_DATE,$5,$7,$8) RETURNING kode_dist`,
        [nama, alamat, telp, referralCode, trialDays, isTrial ? 'Trial' : 'Subscribe', subscriptionPackage, subscriptionDuration]
      );
      await client.query(
        "INSERT INTO ws_dist.users (id,email,password_hash,dist_id,status_trial,tanggal_trial) VALUES (gen_random_uuid(),$1,$2,$3,$4,CASE WHEN $4='trial' THEN CURRENT_DATE ELSE NULL END)",
        [email, passwordHash, rows[0].kode_dist, status]
      );
      mappedClients.push({ product: 'dist', clientId: String(rows[0].kode_dist) });
    }
    await client.query('COMMIT');
    if (referredAgent && typeof referredAgent === 'object') {
      for (const mapped of mappedClients) {
        await agentRegistry.query(
          `UPDATE admin.agent_rental_payments SET agent_id=$3
           WHERE product=$1 AND client_id=$2 AND agent_id IS NULL`,
          [mapped.product, mapped.clientId, referredAgent.id]
        );
      }
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') {
      return res.status(409).json({ error: 'Email sudah terdaftar pada salah satu aplikasi.' });
    }
    throw error;
  } finally {
    client.release();
  }

  res.status(201).json({
    status,
    trialDays,
    applications: targets,
    agent: referredAgent && typeof referredAgent === 'object'
      ? { id: referredAgent.id, name: referredAgent.name, phone: referredAgent.phone, referralCode }
      : null
  });
}));

app.post('/api/register', limitRegistrationAttempts, asyncRoute(async (req, res) => {
  const { email, password } = validateUserCredentials(req.body);
  const profile = validateGrosirProfile(req.body && req.body.grosir);
  const referralCode = await agentRegistry.referral(req.body?.agentPhone || req.body?.referralCode);
  const registration = await insertGrosirAndOwnerAccount(email, password, profile, referralCode);
  res.status(201).json({ email: registration.user.email });
}));

app.post('/api/login', asyncRoute(async (req, res) => {
  const { email: submittedEmail, password } = req.body || {};
  const email = typeof submittedEmail === 'string' ? submittedEmail.trim().toLowerCase() : '';
  if (!email || email.length > 254 || typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(401).json({ error: 'Email atau password salah.' });
  }

  await ensureDatabase();
  const { rows } = await pool.query(
    `SELECT u.id,u.email,u.password_hash,u.grosir_id,
      CASE WHEN g.trial_days IS NOT NULL THEN COALESCE(LOWER(TRIM(g.st_app)),'trial')='trial'
        AND (g.tgl_trial IS NULL OR CURRENT_DATE >= g.tgl_trial + g.trial_days)
      ELSE u.status_trial='trial' AND CURRENT_DATE >= u.tanggal_trial + 7 END AS trial_expired
      FROM users u LEFT JOIN grosir g ON g.grosir_id=u.grosir_id WHERE LOWER(u.email)=LOWER($1) LIMIT 1`,
    [email]
  );
  const user = rows[0];
  const resetVersion = user ? passwordResetVersions.get(user.id) : undefined;
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Email atau password salah.' });
  }
  if (user.grosir_id !== null) {
    const { rowCount } = await pool.query(
      'UPDATE grosir SET tgl_akses = NOW() WHERE grosir_id = $1',
      [user.grosir_id]
    );
    if (!rowCount) throw new Error('Profil grosir akun tidak ditemukan.');
  }
  const current = await pool.query('SELECT password_hash FROM users WHERE id=$1', [user.id]);
  if (!current.rows.length || current.rows[0].password_hash !== user.password_hash || passwordResetVersions.get(user.id) !== resetVersion) {
    return res.status(401).json({ error: 'Email atau password salah.' });
  }
  res.json(createSession(user, res));
}));

app.post('/api/forgot-password', limitPasswordReset, asyncRoute(async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Alamat email tidak valid.' });
  }
  const { transporter, from } = getSmtpTransporter();
  await ensureDatabase();
  let deliveryFailed = false;
  const { rows } = await pool.query('SELECT id, email FROM users WHERE LOWER(email)=LOWER($1)', [email]);
  if (rows.length) {
    const token = crypto.randomBytes(32).toString('hex');
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    const result = await pool.query(`
      INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
      VALUES ($1, $2, NOW() + INTERVAL '1 hour')
      ON CONFLICT (user_id) DO UPDATE SET token_hash=EXCLUDED.token_hash,
        created_at=NOW(), expires_at=EXCLUDED.expires_at
      WHERE password_reset_tokens.created_at <= NOW() - INTERVAL '1 minute'
      RETURNING user_id
    `, [rows[0].id, hash]);
    if (result.rowCount) {
      const url = new URL('/', frontendOrigin);
      url.hash = `reset-password=${token}`;
      try {
        await transporter.sendMail({
          from, to: rows[0].email, subject: 'Reset password WS POS',
          text: `Untuk mengatur ulang password WS POS, buka tautan berikut:\n\n${url.href}\n\nTautan berlaku 1 jam dan hanya dapat digunakan sekali. Abaikan email ini jika Anda tidak meminta reset.`
        });
      } catch (error) {
        try {
          await pool.query('DELETE FROM password_reset_tokens WHERE user_id=$1 AND token_hash=$2', [rows[0].id, hash]);
        } catch (cleanupError) {
          console.error('Token reset gagal dibersihkan:', cleanupError);
        }
        console.error('Email reset password gagal dikirim:', error);
        deliveryFailed = true;
      }
    }
  }
  if (deliveryFailed) {
    return res.status(502).json({ error: 'Pengiriman email reset password gagal. Periksa koneksi SMTP dan coba kembali.' });
  }
  res.json({ message: 'Jika email terdaftar, tautan reset akan dikirim. Jika tidak diterima, hubungi administrator.' });
}));

app.post('/api/reset-password', limitPasswordReset, asyncRoute(async (req, res) => {
  const token = req.body?.token;
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
    return res.status(400).json({ error: 'Tautan reset tidak valid atau sudah kedaluwarsa.' });
  }
  const password = req.body?.password;
  if (typeof password !== 'string' || [...password].length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({ error: 'Password harus minimal 8 karakter dan maksimal 72 byte UTF-8.' });
  }
  await ensureDatabase();
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const passwordHash = await bcrypt.hash(password, 12);
  const client = await pool.connect();
  let userId;
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      'DELETE FROM password_reset_tokens WHERE token_hash=$1 AND expires_at > NOW() RETURNING user_id', [hash]
    );
    if (!rows.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Tautan reset tidak valid atau sudah kedaluwarsa.' });
    }
    userId = rows[0].user_id;
    await client.query('UPDATE users SET password_hash=$1 WHERE id=$2', [passwordHash, userId]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  passwordResetVersions.set(userId, (passwordResetVersions.get(userId) || 0) + 1);
  for (const [sessionToken, session] of sessions) {
    if (session.id === userId) sessions.delete(sessionToken);
  }
  clearSessionCookie(res);
  res.json({ message: 'Password berhasil diubah. Silakan masuk dengan password baru.' });
}));

app.post('/api/logout', (req, res) => {
  const session = getSession(req);
  if (session) sessions.delete(session.token);
  clearSessionCookie(res);
  res.status(204).end();
});

app.use('/api', requireAuthentication);

app.use('/api', asyncRoute(async (req, res, next) => {
  if (!req.user.grosirId) return next();
  const { rows } = await pool.query(
    `SELECT CASE WHEN LOWER(TRIM(st_app))='trial'
      AND (tgl_trial IS NULL OR CURRENT_DATE >= tgl_trial + COALESCE(trial_days,7))
      THEN TRUE ELSE FALSE END AS trial_expired
     FROM grosir WHERE grosir_id=$1`,
    [req.user.grosirId]
  );
  const trialExpired = Boolean(rows[0]?.trial_expired);
  req.user.trialExpired = trialExpired;
  if (!trialExpired) return next();
  const allowedRental = req.path === '/rental-payments' || req.path.startsWith('/rental-payments/');
  const allowedSupport = req.path === '/support/thread' || req.path === '/support/messages';
  const allowedProfile = req.method === 'GET' && req.path === '/grosir/profile';
  if (allowedRental || allowedSupport || allowedProfile) return next();
  return res.status(403).json({
    error: 'Masa trial telah berakhir dan pembayaran belum dikonfirmasi. Hanya Pembayaran Sewa yang dapat digunakan.'
  });
}));

require('../../shared/rental-payments.cjs').registerClientRentalRoutes({
  app, registry: agentRegistry, pool, product: 'pos', authenticate: (_req, _res, next) => next(),
  clientId: req => req.user.grosirId, wrap: asyncRoute, getMailTransporter: getSmtpTransporter
});

require('../../shared/support-chat.cjs').registerClientSupport({
  app, registry: agentRegistry, pool, product: 'pos', authenticate: (_req, _res, next) => next(),
  clientId: req => req.user.grosirId, wrap: asyncRoute
});

const donationBankAccounts = {
  BRI: '213501015773506',
  BCA: '6320677767',
  HIBANK: '610109081'
};
const donationProofExtensions = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'application/pdf': ['pdf']
};
const MAX_DONATION_PROOF_BYTES = 4 * 1024 * 1024;
const donationDraftOpenedAt = new Map();

function openOutlookDonationDraft(attachmentPath, amount, bank, fileName) {
  const scriptPath = path.join(__dirname, 'scripts', 'create-donation-draft.ps1');
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', [
      '-NoProfile',
      '-STA',
      '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-AttachmentPath', attachmentPath,
      '-Amount', String(amount),
      '-Bank', bank,
      '-FileName', fileName
    ], { windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error((stderr || stdout || error.message).trim()));
        return;
      }
      resolve();
    });
  });
}

app.post('/api/donations/outlook-draft', asyncRoute(async (req, res) => {
  if (process.platform !== 'win32') {
    return res.status(501).json({ error: 'Pembukaan Outlook desktop hanya tersedia pada Windows.' });
  }

  const { amount, bank, proofName, proofType, proofData } = req.body || {};
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000000000) {
    return res.status(400).json({ error: 'Nominal donasi tidak valid.' });
  }
  if (!Object.prototype.hasOwnProperty.call(donationBankAccounts, bank)) {
    return res.status(400).json({ error: 'Bank tujuan tidak valid.' });
  }
  if (!Object.prototype.hasOwnProperty.call(donationProofExtensions, proofType) || typeof proofName !== 'string' || proofName.length < 1 || proofName.length > 120 || typeof proofData !== 'string') {
    return res.status(400).json({ error: 'Bukti transfer tidak valid.' });
  }
  const originalFileName = proofName.split(/[\\/]/).pop();
  const extensionSeparator = originalFileName.lastIndexOf('.');
  const originalExtension = originalFileName.slice(extensionSeparator + 1).toLowerCase();
  if (!originalFileName || extensionSeparator <= 0 || !donationProofExtensions[proofType].includes(originalExtension)) {
    return res.status(400).json({ error: 'Nama file bukti transfer tidak sesuai dengan formatnya.' });
  }

  const proofDataMatch = /^data:(image\/jpeg|image\/png|image\/webp|application\/pdf);base64,([A-Za-z0-9+/]+={0,2})$/.exec(proofData);
  if (!proofDataMatch || proofDataMatch[1] !== proofType) {
    return res.status(400).json({ error: 'Bukti transfer harus berupa JPG, PNG, WebP, atau PDF.' });
  }
  const proofBuffer = Buffer.from(proofDataMatch[2], 'base64');
  if (!proofBuffer.length || proofBuffer.length > MAX_DONATION_PROOF_BYTES || proofBuffer.toString('base64') !== proofDataMatch[2]) {
    return res.status(400).json({ error: 'Ukuran atau isi bukti transfer tidak valid (maksimal 4 MB).' });
  }

  const validSignature = proofType === 'image/jpeg'
    ? proofBuffer.length >= 3 && proofBuffer[0] === 0xff && proofBuffer[1] === 0xd8 && proofBuffer[2] === 0xff
    : proofType === 'image/png'
      ? proofBuffer.length >= 8 && proofBuffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      : proofType === 'image/webp'
        ? proofBuffer.length >= 12 && proofBuffer.toString('ascii', 0, 4) === 'RIFF' && proofBuffer.toString('ascii', 8, 12) === 'WEBP'
        : proofBuffer.length >= 5 && proofBuffer.toString('ascii', 0, 5) === '%PDF-';
  if (!validSignature) {
    return res.status(400).json({ error: 'Isi file bukti transfer tidak cocok dengan formatnya.' });
  }

  const now = Date.now();
  const previousDraftAt = donationDraftOpenedAt.get(req.user.id) || 0;
  if (now - previousDraftAt < 30000) {
    return res.status(429).json({ error: 'Tunggu 30 detik sebelum membuka draf donasi berikutnya.' });
  }

  const extension = donationProofExtensions[proofType][0];
  const originalStem = originalFileName.slice(0, extensionSeparator);
  const safeFileName = `bukti-${originalStem.replace(/[^A-Za-z0-9._ -]/g, '_').replace(/^\.+/, '').slice(0, 80) || 'transfer'}.${extension}`;
  const attachmentPath = path.join(os.tmpdir(), `ws-pos-donation-${crypto.randomBytes(16).toString('hex')}.${extension}`);
  try {
    await fs.promises.writeFile(attachmentPath, proofBuffer, { flag: 'wx' });
  } catch (error) {
    console.error('Bukti donasi sementara gagal disiapkan:', error);
    const fileError = new Error('Bukti transfer gagal disiapkan untuk Outlook.');
    fileError.status = 500;
    throw fileError;
  }

  try {
    await openOutlookDonationDraft(attachmentPath, amount, bank, safeFileName);
  } catch (error) {
    console.error('Draf Outlook donasi gagal dibuka:', error);
    const outlookError = new Error('Outlook klasik tidak dapat membuka draf. Pastikan Outlook terpasang dan profil email sudah disiapkan.');
    outlookError.status = 503;
    throw outlookError;
  } finally {
    try {
      await fs.promises.unlink(attachmentPath);
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Bukti donasi sementara gagal dihapus:', error);
    }
  }

  donationDraftOpenedAt.set(req.user.id, now);
  res.json({ draftOpened: true });
}));

app.get('/api/public-products', asyncRoute(async (req, res) => {
  await ensureDatabase();
  const { rows } = await pool.query('SELECT sku, name, barcode, image_url FROM public.product ORDER BY name');
  res.json(rows);
}));

for (const [resourceName, resource] of Object.entries(resources)) {
  app.get(`/api/${resourceName}`, asyncRoute(async (req, res) => {
    await ensureDatabase();
    const grosirId = resource.tenantColumn ? requireGrosirId(req, res) : null;
    if (resource.tenantColumn && grosirId === null) return;
    const query = resourceName === 'products'
      ? 'SELECT p.*, s.name AS supplier_name FROM products p LEFT JOIN suppliers s ON s.id = p.supplier_id AND s.grosir_id = p.grosir_id WHERE p.grosir_id = $1 ORDER BY p.name'
      : resource.tenantColumn
        ? `SELECT * FROM ${resource.table} WHERE ${resource.tenantColumn} = $1 ORDER BY name`
        : `SELECT * FROM ${resource.table} ORDER BY name`;
    const { rows } = resource.tenantColumn
      ? await pool.query(query, [grosirId])
      : await pool.query(query);
    res.json(rows);
  }));

  app.post(`/api/${resourceName}`, asyncRoute(async (req, res) => {
    await ensureDatabase();
    const grosirId = resource.tenantColumn ? requireGrosirId(req, res) : null;
    if (resource.tenantColumn && grosirId === null) return;
    const insertColumns = resourceName === 'products'
      ? resource.columns.filter((column) => column !== 'sku')
      : [...resource.columns];
    if (resource.tenantColumn) insertColumns.push(resource.tenantColumn);
    const values = insertColumns.map((column) => column === resource.tenantColumn && resource.tenantColumn
      ? grosirId
      : req.body[column] ?? (column === 'cost' ? 0 : null));
    for (const column of resource.required) {
      if (req.body[column] === undefined || req.body[column] === '') {
        return res.status(400).json({ error: `${column} wajib diisi.` });
      }
    }
    const columns = insertColumns.map((column) => `"${column}"`).join(', ');
    const placeholders = values.map((_, index) => `$${index + 1}`).join(', ');
    const { rows } = await pool.query(`INSERT INTO ${resource.table} (${columns}) VALUES (${placeholders}) RETURNING *`, values);
    res.status(201).json(rows[0]);
  }));

  app.put(`/api/${resourceName}/:id`, asyncRoute(async (req, res) => {
    await ensureDatabase();
    const grosirId = resource.tenantColumn ? requireGrosirId(req, res) : null;
    if (resource.tenantColumn && grosirId === null) return;
    const columns = resource.columns.filter((column) => req.body[column] !== undefined && !(resourceName === 'products' && column === 'sku'));
    if (!columns.length) return res.status(400).json({ error: 'Tidak ada perubahan data.' });
    for (const column of resource.required) {
      if (columns.includes(column) && req.body[column] === '') {
        return res.status(400).json({ error: `${column} wajib diisi.` });
      }
    }
    const values = columns.map((column) => req.body[column] ?? (column === 'cost' ? 0 : null));
    values.push(req.params.id);
    const assignments = columns.map((column, index) => `"${column}" = $${index + 1}`).join(', ');
    let whereClause = `id = $${values.length}`;
    if (resource.tenantColumn) {
      values.push(grosirId);
      whereClause += ` AND ${resource.tenantColumn} = $${values.length}`;
    }
    const { rows } = await pool.query(`UPDATE ${resource.table} SET ${assignments} WHERE ${whereClause} RETURNING *`, values);
    if (!rows[0]) return res.status(404).json({ error: 'Data tidak ditemukan.' });
    res.json(rows[0]);
  }));

  app.delete(`/api/${resourceName}/:id`, asyncRoute(async (req, res) => {
    await ensureDatabase();
    const grosirId = resource.tenantColumn ? requireGrosirId(req, res) : null;
    if (resource.tenantColumn && grosirId === null) return;
    const values = [req.params.id];
    let whereClause = 'id = $1';
    if (resource.tenantColumn) {
      values.push(grosirId);
      whereClause += ` AND ${resource.tenantColumn} = $${values.length}`;
    }
    const { rowCount } = await pool.query(`DELETE FROM ${resource.table} WHERE ${whereClause}`, values);
    if (!rowCount) return res.status(404).json({ error: 'Data tidak ditemukan.' });
    res.status(204).end();
  }));
}

app.post('/api/users', asyncRoute(async (req, res) => {
  const grosirId = requireGrosirId(req, res);
  if (grosirId === null) return;
  const { email, password } = validateUserCredentials(req.body);
  let user;
  try {
    user = await insertUserAccount(email, password, grosirId);
  } catch (error) {
    if (error.code === '23505' && error.constraint === 'users_email_key') {
      return res.status(409).json({ error: 'Email sudah terdaftar.' });
    }
    throw error;
  }
  res.status(201).json(user);
}));

app.get('/api/users', asyncRoute(async (req, res) => {
  await ensureDatabase();
  const grosirId = requireGrosirId(req, res);
  if (grosirId === null) return;
  const { rows } = await pool.query(
    'SELECT id, email, created_at FROM users WHERE grosir_id = $1 ORDER BY created_at DESC, email',
    [grosirId]
  );
  res.json(rows);
}));

app.get('/api/grosir/profile', asyncRoute(async (req, res) => {
  await ensureDatabase();
  const { rows } = await pool.query(
    `SELECT g.grosir_id, g.nama_grosir, g.no_telp, g.alamat, g.owner, g.foto_toko, g.tgl_akses,
      g.st_app, g.tgl_trial, g.trial_days, g.subscription_package, g.subscription_duration, g.rental_period,
      u.email
     FROM users u JOIN grosir g ON g.grosir_id = u.grosir_id
     WHERE u.id = $1`,
    [req.user.id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Profil grosir tidak ditemukan untuk akun ini.' });
  const profile = rows[0];
  if (!profile.rental_period) {
    const payment = await agentRegistry.query(
      `SELECT MAX(d.period) AS rental_period
       FROM admin.agent_rental_payments p
       JOIN admin.agent_rental_payment_details d ON d.payment_id=p.id
       WHERE p.product='pos' AND p.status='confirmed' AND p.activation_sync_enabled
         AND p.client_id=$1
         AND (p.duration_months=1 OR d.payment_date <= (NOW() AT TIME ZONE 'Asia/Jakarta')::date)`,
      [String(profile.grosir_id)]
    );
    if (payment.rows[0]?.rental_period) {
      const updated = await pool.query(`UPDATE grosir SET rental_period=$2
        WHERE grosir_id=$1 AND (rental_period IS NULL OR rental_period='')
        RETURNING rental_period`, [profile.grosir_id, payment.rows[0].rental_period]);
      if (updated.rows.length) profile.rental_period = updated.rows[0].rental_period;
      else {
        const current = await pool.query('SELECT rental_period FROM grosir WHERE grosir_id=$1', [profile.grosir_id]);
        if (!current.rows.length) return res.status(404).json({ error: 'Profil grosir akun tidak ditemukan.' });
        profile.rental_period = current.rows[0].rental_period;
      }
    }
  }
  res.json(profile);
}));

app.put('/api/grosir/profile', asyncRoute(async (req, res) => {
  await ensureDatabase();
  const profile = validateGrosirProfile(req.body);
  const { rows } = await pool.query(
    `UPDATE grosir
     SET nama_grosir = $1, no_telp = $2, alamat = $3, owner = $4,
       foto_toko = COALESCE($5, foto_toko)
     WHERE grosir_id = (SELECT grosir_id FROM users WHERE id = $6)
     RETURNING grosir_id, nama_grosir, no_telp, alamat, owner, foto_toko, tgl_akses,
       st_app, tgl_trial, trial_days`,
    [profile.namaGrosir, profile.noTelp || null, profile.alamat || null, profile.owner, profile.fotoToko, req.user.id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Profil grosir tidak ditemukan untuk akun ini.' });
  res.json(rows[0]);
}));

app.get('/api/sales', asyncRoute(async (req, res) => {
  await ensureDatabase();
  const grosirId = requireGrosirId(req, res);
  if (grosirId === null) return;
  const { rows } = await pool.query(`
    SELECT s.id, s.invoice_number, s.total, s.status, s.created_at, c.name AS customer_name,
      COALESCE(SUM(si.quantity), 0)::INTEGER AS item_count
    FROM sales s LEFT JOIN customers c ON c.id = s.customer_id AND c.grosir_id = s.grosir_id
    LEFT JOIN sale_items si ON si.sale_id = s.id AND si.grosir_id = s.grosir_id
    WHERE s.grosir_id = $1
    GROUP BY s.id, c.name ORDER BY s.created_at DESC LIMIT 100
  `, [grosirId]);
  res.json(rows);
}));

app.get('/api/returns/eligible-sales', asyncRoute(async (req, res) => {
  await ensureDatabase();
  const grosirId = requireGrosirId(req, res);
  if (grosirId === null) return;
  const { rows } = await pool.query(`
    SELECT s.id AS sale_id, s.invoice_number, s.created_at, s.status AS sale_status,
      c.name AS customer_name, si.id AS sale_item_id, si.product_name, si.quantity AS sold_quantity,
      si.unit_price, COALESCE(SUM(sri.quantity), 0)::INTEGER AS returned_quantity,
      (si.quantity - COALESCE(SUM(sri.quantity), 0))::INTEGER AS available_quantity
    FROM sales s
    JOIN sale_items si ON si.sale_id = s.id AND si.grosir_id = s.grosir_id
    LEFT JOIN customers c ON c.id = s.customer_id AND c.grosir_id = s.grosir_id
    LEFT JOIN sale_return_items sri ON sri.sale_item_id = si.id AND sri.grosir_id = si.grosir_id
    WHERE s.grosir_id = $1 AND s.status <> 'returned' AND si.product_id IS NOT NULL
    GROUP BY s.id, c.name, si.id
    HAVING si.quantity > COALESCE(SUM(sri.quantity), 0)
    ORDER BY s.created_at DESC, s.id DESC, si.id
  `, [grosirId]);
  const sales = new Map();
  for (const row of rows) {
    let sale = sales.get(row.sale_id);
    if (!sale) {
      sale = {
        id: row.sale_id,
        invoice_number: row.invoice_number,
        created_at: row.created_at,
        sale_status: row.sale_status,
        customer_name: row.customer_name,
        items: []
      };
      sales.set(row.sale_id, sale);
    }
    sale.items.push({
      sale_item_id: row.sale_item_id,
      product_name: row.product_name,
      sold_quantity: row.sold_quantity,
      returned_quantity: row.returned_quantity,
      available_quantity: row.available_quantity,
      unit_price: row.unit_price
    });
  }
  res.json([...sales.values()]);
}));

app.get('/api/returns', asyncRoute(async (req, res) => {
  await ensureDatabase();
  const grosirId = requireGrosirId(req, res);
  if (grosirId === null) return;
  const { rows } = await pool.query(`
    SELECT sr.id, sr.return_number, sr.sale_id, s.invoice_number, s.status AS sale_status,
      c.name AS customer_name, sr.reason, sr.total, sr.created_at,
      COUNT(sri.id)::INTEGER AS line_count,
      COALESCE(SUM(sri.quantity), 0)::INTEGER AS item_count
    FROM sale_returns sr
    JOIN sales s ON s.id = sr.sale_id AND s.grosir_id = sr.grosir_id
    LEFT JOIN customers c ON c.id = s.customer_id AND c.grosir_id = s.grosir_id
    LEFT JOIN sale_return_items sri ON sri.return_id = sr.id AND sri.grosir_id = sr.grosir_id
    WHERE sr.grosir_id = $1
    GROUP BY sr.id, s.invoice_number, s.status, c.name
    ORDER BY sr.created_at DESC, sr.id DESC
  `, [grosirId]);
  res.json(rows);
}));

app.get('/api/returns/:id', asyncRoute(async (req, res) => {
  const returnId = Number(req.params.id);
  if (!Number.isInteger(returnId) || returnId < 1) {
    return res.status(400).json({ error: 'Nomor retur tidak valid.' });
  }
  await ensureDatabase();
  const grosirId = requireGrosirId(req, res);
  if (grosirId === null) return;
  const { rows } = await pool.query(`
    SELECT sr.id, sr.return_number, sr.sale_id, s.invoice_number, s.status AS sale_status,
      c.name AS customer_name, sr.reason, sr.total, sr.created_at
    FROM sale_returns sr
    JOIN sales s ON s.id = sr.sale_id AND s.grosir_id = sr.grosir_id
    LEFT JOIN customers c ON c.id = s.customer_id AND c.grosir_id = s.grosir_id
    WHERE sr.id = $1 AND sr.grosir_id = $2
  `, [returnId, grosirId]);
  const returnRecord = rows[0];
  if (!returnRecord) return res.status(404).json({ error: 'Dokumen retur tidak ditemukan.' });
  const { rows: items } = await pool.query(`
    SELECT product_name, quantity, unit_price, subtotal
    FROM sale_return_items
    WHERE return_id = $1 AND grosir_id = $2
    ORDER BY id
  `, [returnId, grosirId]);
  res.json({ ...returnRecord, items });
}));

app.post('/api/returns', asyncRoute(async (req, res) => {
  const saleId = typeof req.body?.sale_id === 'string' ? req.body.sale_id.trim().toLowerCase() : '';
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  const submittedItems = req.body?.items;
  if (!UUID_PATTERN.test(saleId)) {
    return res.status(400).json({ error: 'Transaksi penjualan tidak valid.' });
  }
  if (!reason || reason.length > 500) {
    return res.status(400).json({ error: 'Alasan retur wajib diisi (maksimal 500 karakter).' });
  }
  if (!Array.isArray(submittedItems) || submittedItems.length === 0) {
    return res.status(400).json({ error: 'Pilih minimal satu barang untuk diretur.' });
  }
  const quantities = new Map();
  for (const item of submittedItems) {
    const saleItemId = typeof item?.sale_item_id === 'string' ? item.sale_item_id.trim().toLowerCase() : '';
    const quantity = Number(item?.quantity);
    if (!UUID_PATTERN.test(saleItemId) || !Number.isInteger(quantity) || quantity < 1 || quantity > 2147483647) {
      return res.status(400).json({ error: 'Produk dan jumlah retur harus valid.' });
    }
    if (quantities.has(saleItemId)) {
      return res.status(400).json({ error: 'Produk yang sama hanya boleh dicantumkan sekali.' });
    }
    quantities.set(saleItemId, quantity);
  }

  await ensureDatabase();
  const grosirId = requireGrosirId(req, res);
  if (grosirId === null) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: saleRows } = await client.query(`
      SELECT s.id, s.invoice_number, s.status, c.name AS customer_name
      FROM sales s
      LEFT JOIN customers c ON c.id = s.customer_id AND c.grosir_id = s.grosir_id
      WHERE s.id = $1 AND s.grosir_id = $2
      FOR UPDATE OF s
    `, [saleId, grosirId]);
    const sale = saleRows[0];
    if (!sale) throw Object.assign(new Error('Transaksi penjualan tidak ditemukan.'), { status: 404 });
    if (sale.status === 'returned') throw Object.assign(new Error('Transaksi ini sudah diretur seluruhnya.'), { status: 409 });

    const saleItemIds = [...quantities.keys()].sort((left, right) => left.localeCompare(right));
    const { rows: saleItems } = await client.query(`
      SELECT id, product_id, product_name, quantity, unit_price
      FROM sale_items
      WHERE sale_id = $1 AND id = ANY($2::UUID[]) AND grosir_id = $3
      ORDER BY id
      FOR UPDATE
    `, [saleId, saleItemIds, grosirId]);
    if (saleItems.length !== saleItemIds.length) {
      throw Object.assign(new Error('Barang retur tidak sesuai dengan transaksi yang dipilih.'), { status: 400 });
    }
    if (saleItems.some((item) => item.product_id === null)) {
      throw Object.assign(new Error('Produk sudah tidak tersedia sehingga stoknya tidak dapat dikembalikan.'), { status: 409 });
    }

    const productIds = [...new Set(saleItems.map((item) => String(item.product_id).toLowerCase()))].sort((left, right) => left.localeCompare(right));
    const { rows: products } = await client.query(
      'SELECT id FROM products WHERE id = ANY($1::UUID[]) AND grosir_id = $2 ORDER BY id FOR UPDATE',
      [productIds, grosirId]
    );
    if (products.length !== productIds.length) {
      throw Object.assign(new Error('Produk sudah tidak tersedia sehingga stoknya tidak dapat dikembalikan.'), { status: 409 });
    }

    const { rows: previousRows } = await client.query(`
      SELECT sale_item_id, SUM(quantity)::INTEGER AS quantity
      FROM sale_return_items
      WHERE sale_item_id = ANY($1::UUID[]) AND grosir_id = $2
      GROUP BY sale_item_id
    `, [saleItemIds, grosirId]);
    const previouslyReturned = new Map(previousRows.map((row) => [String(row.sale_item_id).toLowerCase(), Number(row.quantity)]));
    const returnItems = [];
    let totalCents = 0;
    for (const item of saleItems) {
      const itemId = String(item.id).toLowerCase();
      const quantity = quantities.get(itemId);
      const available = Number(item.quantity) - (previouslyReturned.get(itemId) || 0);
      if (quantity > available) {
        throw Object.assign(new Error(`Jumlah retur ${item.product_name} melebihi sisa barang yang dapat diretur (${available}).`), { status: 400 });
      }
      const unitPriceCents = Math.round(Number(item.unit_price) * 100);
      const subtotalCents = unitPriceCents * quantity;
      totalCents += subtotalCents;
      if (!Number.isSafeInteger(unitPriceCents) || !Number.isSafeInteger(totalCents) || totalCents > 99999999999999) {
        throw Object.assign(new Error('Nilai retur melebihi batas yang diperbolehkan.'), { status: 400 });
      }
      returnItems.push({ ...item, quantity, unitPriceCents, subtotalCents });
    }

    const { rows: sequenceRows } = await client.query("SELECT nextval('sale_return_seq') AS number");
    const returnNumber = `RET-${String(sequenceRows[0].number).padStart(6, '0')}`;
    const { rows: returnRows } = await client.query(`
      INSERT INTO sale_returns (grosir_id, return_number, sale_id, reason, total)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING id, return_number, reason, total, created_at
    `, [grosirId, returnNumber, saleId, reason, totalCents / 100]);
    const returnRecord = returnRows[0];
    for (const item of returnItems) {
      await client.query(`
        INSERT INTO sale_return_items (grosir_id, return_id, sale_item_id, product_name, quantity, unit_price, subtotal)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
      `, [grosirId, returnRecord.id, item.id, item.product_name, item.quantity, item.unitPriceCents / 100, item.subtotalCents / 100]);
      const { rows: allocations } = await client.query(`
        SELECT id, purchase_order_item_id, quantity, returned_quantity
        FROM sale_item_purchase_order_allocations
        WHERE sale_item_id = $1 AND grosir_id = $2
        ORDER BY id DESC
        FOR UPDATE
      `, [item.id, grosirId]);
      let quantityToRestore = item.quantity;
      for (const allocation of allocations) {
        const availableReturnQuantity = Number(allocation.quantity) - Number(allocation.returned_quantity);
        const restoredQuantity = Math.min(availableReturnQuantity, quantityToRestore);
        if (restoredQuantity <= 0) continue;
        const { rowCount: allocationRowCount } = await client.query(
          `UPDATE sale_item_purchase_order_allocations
           SET returned_quantity = returned_quantity + $1
           WHERE id = $2 AND grosir_id = $3 AND quantity - returned_quantity >= $1`,
          [restoredQuantity, allocation.id, grosirId]
        );
        if (!allocationRowCount) throw Object.assign(new Error('Alokasi stok berubah saat retur diproses.'), { status: 409 });
        if (allocation.purchase_order_item_id !== null) {
          const { rowCount: purchaseOrderItemRowCount } = await client.query(
            `UPDATE purchase_order_items
             SET qty_jual = qty_jual - $1
             WHERE id = $2 AND grosir_id = $3 AND qty_jual >= $1`,
            [restoredQuantity, allocation.purchase_order_item_id, grosirId]
          );
          if (!purchaseOrderItemRowCount) throw Object.assign(new Error('Jumlah terjual PO tidak sesuai dengan retur.'), { status: 409 });
        }
        quantityToRestore -= restoredQuantity;
        if (quantityToRestore === 0) break;
      }
      const { rowCount } = await client.query(
        'UPDATE products SET stock = stock + $1, used_last = CURRENT_DATE WHERE id = $2 AND grosir_id = $3 AND stock <= 2147483647 - $1',
        [item.quantity, item.product_id, grosirId]
      );
      if (!rowCount) throw Object.assign(new Error(`Stok ${item.product_name} akan melebihi batas maksimum.`), { status: 409 });
    }

    const { rows: totalsRows } = await client.query(`
      SELECT SUM(si.quantity)::BIGINT AS sold_quantity,
        SUM(COALESCE(returned.quantity, 0))::BIGINT AS returned_quantity
      FROM sale_items si
      LEFT JOIN (
        SELECT sale_item_id, SUM(quantity) AS quantity
        FROM sale_return_items
        WHERE grosir_id = $2
        GROUP BY sale_item_id
      ) returned ON returned.sale_item_id = si.id
      WHERE si.sale_id = $1 AND si.grosir_id = $2
    `, [saleId, grosirId]);
    const saleStatus = Number(totalsRows[0].returned_quantity) >= Number(totalsRows[0].sold_quantity)
      ? 'returned'
      : 'partially_returned';
    await client.query('UPDATE sales SET status = $1 WHERE id = $2 AND grosir_id = $3', [saleStatus, saleId, grosirId]);
    await client.query('COMMIT');
    res.status(201).json({
      ...returnRecord,
      sale_id: sale.id,
      invoice_number: sale.invoice_number,
      customer_name: sale.customer_name,
      sale_status: saleStatus,
      items: returnItems.map((item) => ({
        product_name: item.product_name,
        quantity: item.quantity,
        unit_price: item.unitPriceCents / 100,
        subtotal: item.subtotalCents / 100
      }))
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/purchase-orders', asyncRoute(async (req, res) => {
  await ensureDatabase();
  const grosirId = requireGrosirId(req, res);
  if (grosirId === null) return;
  const { rows } = await pool.query(`
    SELECT po.id, po.po_number, po.supplier_id, s.name AS supplier_name, po.status,
      po.total, po.created_at, po.received_at,
      COUNT(poi.id)::INTEGER AS line_count,
      COALESCE(SUM(poi.quantity), 0)::INTEGER AS total_quantity
    FROM purchase_orders po
    JOIN suppliers s ON s.id = po.supplier_id AND s.grosir_id = po.grosir_id
    LEFT JOIN purchase_order_items poi ON poi.purchase_order_id = po.id AND poi.grosir_id = po.grosir_id
    WHERE po.grosir_id = $1
    GROUP BY po.id, s.name
    ORDER BY po.created_at DESC, po.id DESC
  `, [grosirId]);
  res.json(rows);
}));

app.get('/api/purchase-orders/:id', asyncRoute(async (req, res) => {
  const purchaseOrderId = Number(req.params.id);
  if (!Number.isInteger(purchaseOrderId) || purchaseOrderId < 1) {
    return res.status(400).json({ error: 'Nomor PO tidak valid.' });
  }
  await ensureDatabase();
  const grosirId = requireGrosirId(req, res);
  if (grosirId === null) return;
  const { rows: orderRows } = await pool.query(`
    SELECT po.id, po.po_number, po.supplier_id, s.name AS supplier_name, po.status,
      po.total, po.created_at, po.received_at
    FROM purchase_orders po
    JOIN suppliers s ON s.id = po.supplier_id AND s.grosir_id = po.grosir_id
    WHERE po.id = $1 AND po.grosir_id = $2
  `, [purchaseOrderId, grosirId]);
  const order = orderRows[0];
  if (!order) return res.status(404).json({ error: 'PO tidak ditemukan.' });
  const { rows: items } = await pool.query(`
    SELECT id, product_sku, product_name, quantity, received_quantity, qty_jual, unit_cost, subtotal
    FROM purchase_order_items
    WHERE purchase_order_id = $1 AND grosir_id = $2
    ORDER BY id
  `, [purchaseOrderId, grosirId]);
  res.json({ ...order, items });
}));

app.post('/api/purchase-orders', asyncRoute(async (req, res) => {
  await ensureDatabase();
  const grosirId = requireGrosirId(req, res);
  if (grosirId === null) return;
  const supplierId = Number(req.body?.supplier_id);
  const { items } = req.body || {};
  if (!Number.isInteger(supplierId) || supplierId < 1) {
    return res.status(400).json({ error: 'Supplier wajib dipilih.' });
  }
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Tambahkan minimal satu produk ke PO.' });
  }

  const seenProducts = new Set();
  let totalCents = 0;
  const normalizedItems = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') {
      return res.status(400).json({ error: 'Data item PO tidak valid.' });
    }
    const productId = typeof item.product_id === 'string' ? item.product_id.trim().toLowerCase() : '';
    const quantity = Number(item.quantity);
    const unitCost = Number(item.unit_cost);
    const unitCostCents = Math.round(unitCost * 100);
    if (!UUID_PATTERN.test(productId) || !Number.isInteger(quantity) || quantity < 1 || quantity > 2147483647) {
      return res.status(400).json({ error: 'Produk dan jumlah PO harus valid.' });
    }
    if (!Number.isFinite(unitCost) || unitCost < 0 || !Number.isSafeInteger(unitCostCents) || Math.abs(unitCost - unitCostCents / 100) > 1e-8) {
      return res.status(400).json({ error: 'Harga beli harus berupa angka dengan maksimal dua angka desimal.' });
    }
    if (seenProducts.has(productId)) {
      return res.status(400).json({ error: 'Produk yang sama tidak boleh ditambahkan lebih dari sekali.' });
    }
    seenProducts.add(productId);
    const subtotalCents = unitCostCents * quantity;
    totalCents += subtotalCents;
    if (!Number.isSafeInteger(totalCents) || totalCents > 99999999999999) {
      return res.status(400).json({ error: 'Total PO melebihi batas yang diperbolehkan.' });
    }
    normalizedItems.push({ productId, quantity, unitCostCents });
  }

  normalizedItems.sort((left, right) => left.productId.localeCompare(right.productId));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: supplierRows } = await client.query(
      'SELECT id FROM suppliers WHERE id = $1 AND grosir_id = $2 FOR KEY SHARE',
      [supplierId, grosirId]
    );
    if (!supplierRows[0]) throw Object.assign(new Error('Supplier tidak ditemukan.'), { status: 400 });

    const orderItems = [];
    for (const item of normalizedItems) {
      const { rows } = await client.query(
        'SELECT id, sku, name FROM products WHERE id = $1 AND grosir_id = $2 FOR UPDATE',
        [item.productId, grosirId]
      );
      if (!rows[0]) throw Object.assign(new Error('Produk tidak ditemukan.'), { status: 400 });
      orderItems.push({ ...item, product: rows[0] });
    }

    const { rows: sequenceRows } = await client.query("SELECT nextval('purchase_order_seq') AS number");
    const poNumber = `PO-${String(sequenceRows[0].number).padStart(6, '0')}`;
    const { rows: orderRows } = await client.query(
      'INSERT INTO purchase_orders (grosir_id, po_number, supplier_id, total) VALUES ($1, $2, $3, $4) RETURNING *',
      [grosirId, poNumber, supplierId, totalCents / 100]
    );
    const order = orderRows[0];
    for (const item of orderItems) {
      const subtotalCents = item.unitCostCents * item.quantity;
      await client.query(
        `INSERT INTO purchase_order_items
          (grosir_id, purchase_order_id, product_id, product_sku, product_name, quantity, unit_cost, subtotal)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [grosirId, order.id, item.product.id, item.product.sku, item.product.name, item.quantity, item.unitCostCents / 100, subtotalCents / 100]
      );
    }
    await client.query('COMMIT');
    res.status(201).json(order);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

app.post('/api/purchase-orders/:id/receive', asyncRoute(async (req, res) => {
  const purchaseOrderId = Number(req.params.id);
  if (!Number.isInteger(purchaseOrderId) || purchaseOrderId < 1) {
    return res.status(400).json({ error: 'Nomor PO tidak valid.' });
  }
  const submittedItems = req.body?.items;
  if (!Array.isArray(submittedItems) || submittedItems.length === 0) {
    return res.status(400).json({ error: 'Masukkan jumlah barang yang diterima.' });
  }
  const receivedQuantities = new Map();
  for (const item of submittedItems) {
    const purchaseOrderItemId = Number(item?.purchase_order_item_id);
    const quantity = Number(item?.quantity);
    if (!Number.isInteger(purchaseOrderItemId) || purchaseOrderItemId < 1
      || !Number.isInteger(quantity) || quantity < 0 || quantity > 2147483647) {
      return res.status(400).json({ error: 'Rincian dan jumlah penerimaan tidak valid.' });
    }
    if (receivedQuantities.has(purchaseOrderItemId)) {
      return res.status(400).json({ error: 'Rincian barang PO tidak boleh dikirim lebih dari sekali.' });
    }
    receivedQuantities.set(purchaseOrderItemId, quantity);
  }

  await ensureDatabase();
  const grosirId = requireGrosirId(req, res);
  if (grosirId === null) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: orderRows } = await client.query(`
      SELECT po.id, po.po_number, po.status, po.total, po.created_at, po.received_at,
        s.name AS supplier_name
      FROM purchase_orders po
      JOIN suppliers s ON s.id = po.supplier_id AND s.grosir_id = po.grosir_id
      WHERE po.id = $1 AND po.grosir_id = $2
      FOR UPDATE OF po
    `,
      [purchaseOrderId, grosirId]
    );
    const order = orderRows[0];
    if (!order) throw Object.assign(new Error('PO tidak ditemukan.'), { status: 404 });
    if (order.status === 'received') throw Object.assign(new Error('PO ini sudah diterima.'), { status: 409 });

    const { rows: productRows } = await client.query(
      'SELECT DISTINCT product_id FROM purchase_order_items WHERE purchase_order_id = $1 AND grosir_id = $2 ORDER BY product_id',
      [purchaseOrderId, grosirId]
    );
    if (!productRows.length) throw Object.assign(new Error('PO tidak memiliki rincian barang.'), { status: 409 });
    const productIds = productRows.map((item) => item.product_id);
    const { rows: lockedProducts } = await client.query(
      'SELECT id FROM products WHERE id = ANY($1::UUID[]) AND grosir_id = $2 ORDER BY id FOR UPDATE',
      [productIds, grosirId]
    );
    if (lockedProducts.length !== productIds.length) {
      throw Object.assign(new Error('Produk pada PO tidak ditemukan untuk grosir ini.'), { status: 409 });
    }

    const { rows: items } = await client.query(
      `SELECT id, product_id, product_sku, product_name, quantity, unit_cost
       FROM purchase_order_items WHERE purchase_order_id = $1 AND grosir_id = $2 ORDER BY id FOR UPDATE`,
      [purchaseOrderId, grosirId]
    );
    if (receivedQuantities.size !== items.length || items.some((item) => !receivedQuantities.has(Number(item.id)))) {
      throw Object.assign(new Error('Rincian penerimaan tidak sesuai dengan PO.'), { status: 400 });
    }

    const receiptItems = [];
    let totalReceivedQuantity = 0;
    let totalCents = 0;
    for (const item of items) {
      const receivedQuantity = receivedQuantities.get(Number(item.id));
      if (receivedQuantity > Number(item.quantity)) {
        throw Object.assign(new Error(`Jumlah diterima untuk ${item.product_name} melebihi jumlah PO (${item.quantity}).`), { status: 400 });
      }
      const unitCostCents = Math.round(Number(item.unit_cost) * 100);
      const subtotalCents = unitCostCents * receivedQuantity;
      totalCents += subtotalCents;
      totalReceivedQuantity += receivedQuantity;
      if (!Number.isSafeInteger(unitCostCents) || !Number.isSafeInteger(subtotalCents)
        || !Number.isSafeInteger(totalCents) || totalCents > 99999999999999) {
        throw Object.assign(new Error('Total penerimaan melebihi batas yang diperbolehkan.'), { status: 400 });
      }
      await client.query(
        'UPDATE purchase_order_items SET received_quantity = $1 WHERE id = $2 AND grosir_id = $3',
        [receivedQuantity, item.id, grosirId]
      );
      if (receivedQuantity > 0) {
        const { rowCount } = await client.query(
          'UPDATE products SET stock = stock + $1, cost = $2, used_last = CURRENT_DATE WHERE id = $3 AND grosir_id = $4 AND stock <= 2147483647 - $1',
          [receivedQuantity, item.unit_cost, item.product_id, grosirId]
        );
        if (!rowCount) throw Object.assign(new Error(`Stok ${item.product_name} akan melebihi batas maksimum.`), { status: 409 });
      }
      receiptItems.push({
        ordered_quantity: Number(item.quantity),
        product_sku: item.product_sku,
        product_name: item.product_name,
        quantity: receivedQuantity,
        unit_cost: item.unit_cost,
        subtotal: subtotalCents / 100
      });
    }
    if (totalReceivedQuantity === 0) {
      throw Object.assign(new Error('Jumlah barang diterima minimal satu unit.'), { status: 400 });
    }
    const { rows: receivedRows } = await client.query(
      "UPDATE purchase_orders SET status = 'received', received_at = NOW() WHERE id = $1 AND grosir_id = $2 RETURNING id, status, received_at",
      [purchaseOrderId, grosirId]
    );
    await client.query('COMMIT');
    res.json({
      ...order,
      ...receivedRows[0],
      po_total: order.total,
      total: totalCents / 100,
      items: receiptItems
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

app.post('/api/sales', asyncRoute(async (req, res) => {
  await ensureDatabase();
  const grosirId = requireGrosirId(req, res);
  if (grosirId === null) return;
  const rawCustomerId = req.body?.customer_id;
  const customerId = rawCustomerId === undefined || rawCustomerId === null || rawCustomerId === ''
    ? null
    : typeof rawCustomerId === 'string'
      ? rawCustomerId.trim().toLowerCase()
      : '';
  const { items } = req.body || {};
  if (customerId !== null && !UUID_PATTERN.test(customerId)) {
    return res.status(400).json({ error: 'Customer tidak valid.' });
  }
  if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ error: 'Tambahkan minimal satu produk.' });

  const quantities = new Map();
  for (const item of items) {
    const productId = typeof item.product_id === 'string' ? item.product_id.trim().toLowerCase() : '';
    const quantity = Number(item.quantity);
    if (!UUID_PATTERN.test(productId) || !Number.isInteger(quantity) || quantity < 1) {
      return res.status(400).json({ error: 'Produk dan jumlah harus valid.' });
    }
    quantities.set(productId, (quantities.get(productId) || 0) + quantity);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (customerId) {
      const { rows: customerRows } = await client.query(
        'SELECT id FROM customers WHERE id = $1 AND grosir_id = $2 FOR KEY SHARE',
        [customerId, grosirId]
      );
      if (!customerRows[0]) {
        throw Object.assign(new Error('Customer tidak ditemukan untuk grosir ini.'), { status: 400 });
      }
    }
    const productIds = [...quantities.keys()].sort((left, right) => left.localeCompare(right));
    const { rows: products } = await client.query(
      'SELECT * FROM products WHERE id = ANY($1::UUID[]) AND grosir_id = $2 ORDER BY id FOR UPDATE',
      [productIds, grosirId]
    );
    if (products.length !== productIds.length) throw Object.assign(new Error('Produk tidak ditemukan.'), { status: 400 });
    const productsById = new Map(products.map((product) => [String(product.id).toLowerCase(), product]));
    const saleItems = [];
    let totalInCents = 0;
    for (const productId of productIds) {
      const quantity = quantities.get(productId);
      const product = productsById.get(productId);
      if (product.stock < quantity) throw Object.assign(new Error(`Stok ${product.name} tidak mencukupi.`), { status: 400 });
      const { rows: purchaseOrderItems } = await client.query(`
        SELECT poi.id, poi.received_quantity, poi.qty_jual
        FROM purchase_order_items poi
        JOIN purchase_orders po ON po.id = poi.purchase_order_id AND po.grosir_id = poi.grosir_id
        WHERE poi.product_id = $1 AND poi.grosir_id = $2
          AND po.status = 'received' AND poi.received_quantity > poi.qty_jual
        ORDER BY po.received_at, po.created_at, po.id, poi.id
        FOR UPDATE OF poi
      `, [product.id, grosirId]);
      const allocations = [];
      let unallocatedQuantity = quantity;
      for (const purchaseOrderItem of purchaseOrderItems) {
        const availableQuantity = Number(purchaseOrderItem.received_quantity) - Number(purchaseOrderItem.qty_jual);
        const allocatedQuantity = Math.min(availableQuantity, unallocatedQuantity);
        if (allocatedQuantity > 0) {
          allocations.push({ purchaseOrderItemId: Number(purchaseOrderItem.id), quantity: allocatedQuantity });
          unallocatedQuantity -= allocatedQuantity;
        }
        if (unallocatedQuantity === 0) break;
      }
      if (unallocatedQuantity > 0) allocations.push({ purchaseOrderItemId: null, quantity: unallocatedQuantity });
      const unitPriceInCents = Math.round(Number(product.price) * 100);
      const unitPrice = unitPriceInCents / 100;
      const subtotal = (unitPriceInCents * quantity) / 100;
      totalInCents += unitPriceInCents * quantity;
      saleItems.push({ product, quantity, unitPrice, subtotal, allocations });
    }

    const invoiceNumber = `INV-${Date.now()}-${Math.floor(Math.random() * 1000).toString().padStart(3, '0')}`;
    const { rows } = await client.query(
      'INSERT INTO sales (grosir_id, invoice_number, customer_id, total) VALUES ($1, $2, $3, $4) RETURNING *',
      [grosirId, invoiceNumber, customerId || null, totalInCents / 100]
    );
    const sale = rows[0];
    for (const item of saleItems) {
      const { rows: saleItemRows } = await client.query(
        'INSERT INTO sale_items (grosir_id, sale_id, product_id, product_name, quantity, unit_price, subtotal) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
        [grosirId, sale.id, item.product.id, item.product.name, item.quantity, item.unitPrice, item.subtotal]
      );
      for (const allocation of item.allocations) {
        if (allocation.purchaseOrderItemId !== null) {
          const { rowCount } = await client.query(
            `UPDATE purchase_order_items
             SET qty_jual = qty_jual + $1
             WHERE id = $2 AND grosir_id = $3 AND received_quantity - qty_jual >= $1`,
            [allocation.quantity, allocation.purchaseOrderItemId, grosirId]
          );
          if (!rowCount) throw Object.assign(new Error('Stok PO berubah saat penjualan diproses.'), { status: 409 });
        }
        await client.query(
          `INSERT INTO sale_item_purchase_order_allocations
            (grosir_id, sale_item_id, purchase_order_item_id, quantity)
           VALUES ($1, $2, $3, $4)`,
          [grosirId, saleItemRows[0].id, allocation.purchaseOrderItemId, allocation.quantity]
        );
      }
      await client.query('UPDATE products SET stock = stock - $1, used_last = CURRENT_DATE WHERE id = $2 AND grosir_id = $3', [item.quantity, item.product.id, grosirId]);
    }
    await client.query('COMMIT');
    res.status(201).json(sale);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/dashboard', asyncRoute(async (req, res) => {
  await ensureDatabase();
  const grosirId = requireGrosirId(req, res);
  if (grosirId === null) return;
  const [today, productCount, customerCount, recentSales, topProducts] = await Promise.all([
    pool.query('SELECT COALESCE(SUM(total), 0) AS revenue, COUNT(*)::INTEGER AS transactions FROM sales WHERE grosir_id = $1 AND created_at::date = CURRENT_DATE', [grosirId]),
    pool.query('SELECT COUNT(*)::INTEGER AS count FROM products WHERE grosir_id = $1', [grosirId]),
    pool.query('SELECT COUNT(*)::INTEGER AS count FROM customers WHERE grosir_id = $1', [grosirId]),
    pool.query('SELECT s.id, s.invoice_number, s.total, s.created_at, c.name AS customer_name FROM sales s LEFT JOIN customers c ON c.id = s.customer_id AND c.grosir_id = s.grosir_id WHERE s.grosir_id = $1 ORDER BY s.created_at DESC LIMIT 6', [grosirId]),
    pool.query('SELECT si.product_name, SUM(si.quantity)::INTEGER AS quantity FROM sale_items si JOIN sales s ON s.id = si.sale_id AND s.grosir_id = si.grosir_id WHERE si.grosir_id = $1 GROUP BY si.product_name ORDER BY quantity DESC LIMIT 5', [grosirId])
  ]);
  res.json({ revenue: today.rows[0].revenue, transactions: today.rows[0].transactions, products: productCount.rows[0].count, customers: customerCount.rows[0].count, recentSales: recentSales.rows, topProducts: topProducts.rows });
}));

app.get('/api/reports/sales', asyncRoute(async (req, res) => {
  await ensureDatabase();
  const grosirId = requireGrosirId(req, res);
  if (grosirId === null) return;
  const from = req.query.from || new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().slice(0, 10);
  const to = req.query.to || new Date().toISOString().slice(0, 10);
  const [summary, daily, topProducts] = await Promise.all([
    pool.query("SELECT COALESCE(SUM(total), 0) AS revenue, COUNT(*)::INTEGER AS transactions FROM sales WHERE grosir_id = $3 AND created_at >= $1::date AND created_at < $2::date + INTERVAL '1 day'", [from, to, grosirId]),
    pool.query("SELECT created_at::date AS date, SUM(total) AS revenue, COUNT(*)::INTEGER AS transactions FROM sales WHERE grosir_id = $3 AND created_at >= $1::date AND created_at < $2::date + INTERVAL '1 day' GROUP BY created_at::date ORDER BY date", [from, to, grosirId]),
    pool.query("SELECT si.product_name, SUM(si.quantity)::INTEGER AS quantity, SUM(si.subtotal) AS revenue FROM sale_items si JOIN sales s ON s.id = si.sale_id AND s.grosir_id = si.grosir_id WHERE si.grosir_id = $3 AND s.created_at >= $1::date AND s.created_at < $2::date + INTERVAL '1 day' GROUP BY si.product_name ORDER BY revenue DESC LIMIT 10", [from, to, grosirId])
  ]);
  res.json({ ...summary.rows[0], daily: daily.rows, topProducts: topProducts.rows });
}));

app.use((error, req, res, next) => {
  if (error.code !== 'DATABASE_NOT_CONFIGURED') console.error(error);
  const status = error.status || (error.code === '23505' || error.code === '23503' ? 409 : 500);
  const message = error.code === '23505'
    ? error.constraint === 'products_sku_key' ? 'SKU sudah digunakan.'
      : error.constraint === 'users_email_key' ? 'Email sudah terdaftar.'
        : 'Data dengan nilai unik tersebut sudah ada.'
    : error.code === '23503'
      ? error.constraint === 'purchase_orders_supplier_id_fkey' ? 'Supplier sudah digunakan oleh PO dan tidak dapat dihapus.'
        : error.constraint === 'purchase_order_items_product_id_fkey' ? 'Produk sudah digunakan oleh PO dan tidak dapat dihapus.'
          : 'Data masih digunakan dan tidak dapat dihapus.'
    : error.message || 'Terjadi kesalahan pada server.';
  res.status(status).json({ error: message });
});

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`POS berjalan di http://localhost:${PORT}`);
  });
}

module.exports = { server };