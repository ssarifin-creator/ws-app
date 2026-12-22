require('dotenv').config();

const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');
const ExcelJS = require('exceljs');
const yauzl = require('yauzl');
const { Pool } = require('pg');
const discountCalculation = require('../frontend/public/discount-calculation.js');

const app = express();
const frontendOrigin = process.env.FRONTEND_ORIGIN || 'http://localhost:8081';
const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      options: '-c search_path=ws_dist,public'
    })
  : null;
const SESSION_COOKIE = 'ws_dist_session';
const { createRegistry, registerPublicAgentRoute } = require('../../shared/agent-registry.cjs');
const agentRegistry = createRegistry({ Pool, pool });
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MAX_INTEGER = 2147483647;
const MAX_AMOUNT_CENTS = 99999999999999;
const sessions = new Map();
const passwordResetRequests = new Map();
let smtpTransporter;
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
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return res.sendStatus(204);
  }
  next();
});
app.use('/api/products', express.json({ limit: '3mb' }));
app.use('/api/drivers', express.json({ limit: '3mb' }));
app.use('/api/salesmen', express.json({ limit: '3mb' }));
app.use('/api/route-mappings/import', express.json({ limit: '3mb' }));
for (const resource of ['products', 'customers', 'suppliers']) {
  app.post(`/api/${resource}/import`, express.json({ limit: '3mb' }));
}
app.post('/api/agents/register', express.json({ limit: '3mb' }));
app.post('/api/rental-payments', express.json({ limit: '3mb' }));
app.use(express.json({ limit: '1mb' }));
registerPublicAgentRoute({ app, registry: agentRegistry, asyncRoute });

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

function validateProductDetails(body, current = {}) {
  const category = body.category === undefined ? current.category : body.category;
  const supplierId = body.supplierId === undefined ? current.supplier_id : body.supplierId;
  const imageUrl = body.imageUrl === undefined ? current.image_url : body.imageUrl;
  if (category != null && typeof category !== 'string') throw httpError(400, 'Kategori tidak valid.');
  const cleanCategory = validateText(category || '', 'Kategori', 200, false);
  if (supplierId != null && supplierId !== '' && !validId(supplierId)) throw httpError(400, 'Pilih supplier yang valid.');
  validateImage(imageUrl, 'produk');
  return { category: cleanCategory || null, supplierId: supplierId || null, imageUrl: imageUrl || null };
}

function validateImage(imageUrl, label) {
  if (imageUrl != null && typeof imageUrl !== 'string') throw httpError(400, `Foto ${label} tidak valid.`);
  if (imageUrl) {
    const match = imageUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/);
    if (match) {
      const bytes = Buffer.from(match[2], 'base64');
      const validSignature = match[1] === 'image/jpeg'
        ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
        : match[1] === 'image/png'
          ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
          : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
      if (!bytes.length || bytes.length > 2 * 1024 * 1024 || bytes.toString('base64') !== match[2] || !validSignature) {
        throw httpError(400, `Foto ${label} tidak valid atau melebihi 2 MB.`);
      }
    } else {
      let url;
      try { url = new URL(imageUrl); } catch { throw httpError(400, `Alamat foto ${label} tidak valid.`); }
      if (!['http:', 'https:'].includes(url.protocol) || imageUrl.length > 2048) {
        throw httpError(400, `Alamat foto ${label} tidak valid.`);
      }
    }
  }
}

function productAmount(value, label) {
  if (typeof value !== 'string' && typeof value !== 'number') throw httpError(400, `${label} tidak valid.`);
  const text = String(value).trim();
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text);
  if (!match || match[1].replace(/^0+/, '').length > 12) throw httpError(400, `${label} tidak valid.`);
  return text;
}

async function validateProductSupplier(client, supplierId, distId) {
  if (!supplierId) return;
  const { rowCount } = await client.query('SELECT id FROM suppliers WHERE id=$1 AND dist_id=$2 FOR SHARE', [supplierId, distId]);
  if (!rowCount) throw httpError(400, 'Supplier tidak ditemukan.');
}

function validateEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw httpError(400, 'Alamat email tidak valid.');
  }
  return email;
}

function validateDistributorInput(body) {
  const appStatus = typeof body?.stApp === 'string' ? body.stApp.trim().toLowerCase() : '';
  if (appStatus && !['trial', 'berlangganan'].includes(appStatus)) {
    throw httpError(400, 'Status aplikasi tidak valid.');
  }
  let trialDate = typeof body?.tglTrial === 'string' ? body.tglTrial.trim() : '';
  if (trialDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trialDate)) {
      throw httpError(400, 'Tanggal trial tidak valid.');
    }
    const parsed = new Date(`${trialDate}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trialDate) {
      throw httpError(400, 'Tanggal trial tidak valid.');
    }
  } else {
    trialDate = null;
  }
  return {
    name: validateText(body?.distributorName, 'Nama distributor', 200),
    address: validateText(body?.address || '', 'Alamat', 500, false),
    owner: validateText(body?.owner || '', 'Owner', 200, false),
    phone: validateText(body?.phone || '', 'Nomor telepon', 32, false),
    appStatus: appStatus || null,
    trialDate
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

function unitFactor(product, level) {
  const konv1 = Number(product.konv1);
  const konv2 = Number(product.konv2);
  if (!Number.isSafeInteger(konv1) || konv1 < 1 || !Number.isSafeInteger(konv2) || konv2 < 1) {
    throw httpError(500, `Konversi satuan produk ${product.name} tidak valid.`);
  }
  const units = {
    besar: { label: product.satuan_besar, factor: konv1 * konv2 },
    tengah: { label: product.satuan_tengah, factor: konv2 },
    kecil: { label: product.satuan_kecil, factor: 1 }
  };
  const selected = units[level];
  if (!selected || !Number.isSafeInteger(selected.factor) || selected.factor < 1) {
    throw httpError(400, 'Pilih satuan produk yang valid.');
  }
  return selected;
}

function scaledAmountCents(amountPerSmall, factor, label) {
  const amount = Number(amountPerSmall) * factor;
  const cents = Math.round(amount * 100);
  if (!Number.isFinite(amount) || amount > 999999999999 || !Number.isSafeInteger(cents)) {
    throw httpError(400, `${label} melebihi batas yang didukung.`);
  }
  return cents;
}

function saleCostCents(costPerSmall, quantitySmall) {
  const [whole, fraction = ''] = String(costPerSmall).split('.');
  const micros = BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'));
  const cents = (micros * BigInt(quantitySmall) + 5000n) / 10000n;
  if (cents > BigInt(MAX_AMOUNT_CENTS)) throw httpError(400, 'Harga pokok penjualan melebihi batas yang didukung.');
  return Number(cents);
}

function discountBasisPoints(value) {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(text)) throw httpError(400, 'Diskon harus antara 0,01 dan 100 persen, maksimal dua desimal.');
  const points = Math.round(Number(text) * 100);
  if (points < 1 || points > 10000) throw httpError(400, 'Diskon harus antara 0,01 dan 100 persen, maksimal dua desimal.');
  return points;
}

function legacyUnitMapping(product) {
  const konv1 = Number(product.konv1);
  const konv2 = Number(product.konv2);
  if (!Number.isSafeInteger(konv1) || konv1 < 1 || !Number.isSafeInteger(konv2) || konv2 < 1) {
    throw new Error(`Konversi satuan produk ${product.sku} tidak valid.`);
  }
  const candidates = [
    { level: 'besar', label: product.satuan_besar, factor: konv1 * konv2 },
    { level: 'tengah', label: product.satuan_tengah, factor: konv2 },
    { level: 'kecil', label: product.satuan_kecil, factor: 1 }
  ].filter((candidate) => String(candidate.label).trim().toLowerCase() === String(product.unit).trim().toLowerCase());
  const factors = new Set(candidates.map((candidate) => candidate.factor));
  if (!candidates.length || factors.size !== 1 || !Number.isSafeInteger(candidates[0].factor)) {
    throw new Error(`Satuan lama produk ${product.sku} tidak dapat dipetakan secara pasti ke product_satuan.`);
  }
  return candidates[0];
}

function stockInSmallest(product) {
  const largeFactor = Number(product.konv1) * Number(product.konv2);
  const total = Number(product.qty_besar) * largeFactor
    + Number(product.qty_tengah) * Number(product.konv2)
    + Number(product.qty_kecil);
  if (!Number.isSafeInteger(total) || total < 0 || total > MAX_INTEGER) {
    throw httpError(500, `Jumlah stok produk ${product.name} melebihi batas yang didukung.`);
  }
  return total;
}

function splitStock(totalSmall, konv1, konv2) {
  const largeFactor = konv1 * konv2;
  if (!Number.isSafeInteger(totalSmall) || totalSmall < 0 || totalSmall > MAX_INTEGER
    || !Number.isSafeInteger(largeFactor) || largeFactor < 1) {
    throw httpError(400, 'Jumlah stok setelah konversi melebihi batas yang didukung.');
  }
  const qtyBesar = Math.floor(totalSmall / largeFactor);
  const remainder = totalSmall % largeFactor;
  const qtyTengah = Math.floor(remainder / konv2);
  const qtyKecil = remainder % konv2;
  if (qtyBesar > MAX_INTEGER || qtyTengah > MAX_INTEGER || qtyKecil > MAX_INTEGER) {
    throw httpError(400, 'Jumlah stok setelah konversi melebihi batas yang didukung.');
  }
  return { qtyBesar, qtyTengah, qtyKecil };
}

async function updateProductStock(client, product, totalSmall, distId) {
  const quantities = splitStock(totalSmall, Number(product.konv1), Number(product.konv2));
  await client.query(
    'UPDATE products SET qty_besar=$2, qty_tengah=$3, qty_kecil=$4 WHERE id=$1 AND dist_id=$5',
    [product.id, quantities.qtyBesar, quantities.qtyTengah, quantities.qtyKecil, distId]
  );
  Object.assign(product, {
    qty_besar: quantities.qtyBesar,
    qty_tengah: quantities.qtyTengah,
    qty_kecil: quantities.qtyKecil
  });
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

async function migrateDistributorCode() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('LOCK TABLE distributor IN ACCESS EXCLUSIVE MODE');
    const { rows } = await client.query(`
      SELECT attname FROM pg_attribute
      WHERE attrelid='ws_dist.distributor'::regclass
        AND attname IN ('dist_id', 'kode_dist') AND NOT attisdropped
    `);
    const columns = rows.map((row) => row.attname);
    if (columns.includes('dist_id') && !columns.includes('kode_dist')) {
      await client.query('ALTER TABLE distributor RENAME COLUMN dist_id TO kode_dist');
    } else if (!columns.includes('kode_dist') || columns.includes('dist_id')) {
      throw new Error('Struktur kode distributor tidak valid; pemeriksaan manual diperlukan.');
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function migrateDistributorOwnership() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`LOCK TABLE distributor, ${distributorScopedTables.join(', ')} IN ACCESS EXCLUSIVE MODE`);
    
    // Drop existing foreign key constraints that reference single-column primary keys before migrating to composite keys
    const constraintsToDrop = [
      { table: 'purchase_items', constraint: 'purchase_items_product_id_fkey' },
      { table: 'sale_items', constraint: 'sale_items_product_id_fkey' },
      { table: 'sale_items', constraint: 'sale_items_sale_id_fkey' },
      { table: 'return_items', constraint: 'return_items_sale_item_id_fkey' }
    ];
    for (const { table, constraint } of constraintsToDrop) {
      await client.query(`ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${constraint}`);
    }
    
    for (const table of distributorScopedTables) {
      await client.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS dist_id UUID`);
    }

    const { rows: distributors } = await client.query('SELECT kode_dist FROM distributor ORDER BY kode_dist');
    let defaultDistributorId = null;
    if (!distributors.length) {
      defaultDistributorId = crypto.randomUUID();
      await client.query(
        'INSERT INTO distributor (kode_dist, nama_dist) VALUES ($1, $2)',
        [defaultDistributorId, process.env.DEFAULT_DISTRIBUTOR_NAME || 'Distributor Utama']
      );
    } else if (distributors.length === 1) {
      defaultDistributorId = distributors[0].kode_dist;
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
      await addTenantForeignKey(client, table, `${table}_dist_id_fk`, ['dist_id'], 'distributor', ['kode_dist']);
      await client.query(`CREATE INDEX IF NOT EXISTS ${table}_dist_id_idx ON ${table} (dist_id)`);
    }

    for (const table of ['products', 'suppliers', 'customers', 'purchases', 'sales', 'sale_items', 'sales_returns']) {
      await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${table}_dist_id_id_uidx ON ${table} (dist_id, id)`);
    }

    await client.query('ALTER TABLE products DROP CONSTRAINT IF EXISTS products_sku_key');
    await client.query('CREATE UNIQUE INDEX IF NOT EXISTS products_dist_id_sku_uidx ON products (dist_id, sku)');
    await client.query(`
      ALTER TABLE products ADD COLUMN IF NOT EXISTS category TEXT;
      ALTER TABLE products ADD COLUMN IF NOT EXISTS image_url TEXT;
      ALTER TABLE products ADD COLUMN IF NOT EXISTS supplier_id UUID;
    `);

    const tenantRelations = [
      ['products', 'products_dist_supplier_fk', ['dist_id', 'supplier_id'], 'suppliers', ['dist_id', 'id']],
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

async function migrateProductStock() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('LOCK TABLE products, product_satuan, purchase_items, sale_items IN ACCESS EXCLUSIVE MODE');
    await client.query(`
      ALTER TABLE products ADD COLUMN IF NOT EXISTS qty_besar INTEGER NOT NULL DEFAULT 0 CHECK (qty_besar >= 0);
      ALTER TABLE products ADD COLUMN IF NOT EXISTS qty_tengah INTEGER NOT NULL DEFAULT 0 CHECK (qty_tengah >= 0);
      ALTER TABLE products ADD COLUMN IF NOT EXISTS qty_kecil INTEGER NOT NULL DEFAULT 0 CHECK (qty_kecil >= 0);
      ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS uom_level TEXT NOT NULL DEFAULT 'kecil';
      ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS uom_label TEXT NOT NULL DEFAULT '';
      ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS qty_small_per_unit INTEGER NOT NULL DEFAULT 1 CHECK (qty_small_per_unit > 0);
      ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS uom_level TEXT NOT NULL DEFAULT 'kecil';
      ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS uom_label TEXT NOT NULL DEFAULT '';
      ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS qty_small_per_unit INTEGER NOT NULL DEFAULT 1 CHECK (qty_small_per_unit > 0);
      ALTER TABLE products ALTER COLUMN cost TYPE NUMERIC(18, 6);
      ALTER TABLE products ALTER COLUMN price TYPE NUMERIC(18, 6);
      DROP TRIGGER IF EXISTS products_sync_product_satuan ON ws_dist.products;
      DROP FUNCTION IF EXISTS ws_dist.sync_product_satuan_from_product();
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'product_satuan_product_fk'
            AND conrelid = 'ws_dist.product_satuan'::regclass
        ) THEN
          ALTER TABLE product_satuan
            ADD CONSTRAINT product_satuan_product_fk
            FOREIGN KEY (dist_id, kode_product)
            REFERENCES products (dist_id, sku)
            ON UPDATE CASCADE ON DELETE CASCADE;
        END IF;
      END $$;
    `);
    const { rows: stockColumn } = await client.query(`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema='ws_dist' AND table_name='products' AND column_name='stock'
      ) AS exists, EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid='ws_dist.products'::regclass
          AND conname='products_independent_stock_check'
      ) AS independent
    `);
    if (stockColumn[0].exists && !stockColumn[0].independent) {
      const { rows: legacyColumns } = await client.query(`
        SELECT COUNT(*)::INTEGER AS count
        FROM information_schema.columns
        WHERE table_schema='ws_dist' AND table_name='products'
          AND column_name IN ('unit_besar', 'unit_tengah', 'unit_kecil', 'konv_tengah', 'konv_kecil')
      `);
      if (legacyColumns[0].count !== 5) {
        throw new Error('Migrasi stok dibatalkan: kolom konversi lama produk tidak lengkap.');
      }
      await client.query(`
        INSERT INTO product_satuan (dist_id, kode_product, satuan_besar, satuan_tengah, satuan_kecil, konv1, konv2)
        SELECT p.dist_id, p.sku, p.unit_besar, p.unit_tengah, p.unit_kecil, p.konv_tengah, p.konv_kecil
        FROM products p
        ON CONFLICT (dist_id, kode_product) DO NOTHING;
      `);
      const { rows: products } = await client.query(`
        SELECT p.id, p.dist_id, p.sku, p.unit, p.stock, p.cost, p.price, p.reorder_level,
          ps.satuan_besar, ps.satuan_tengah, ps.satuan_kecil, ps.konv1, ps.konv2
        FROM products p
        LEFT JOIN product_satuan ps ON ps.dist_id=p.dist_id AND ps.kode_product=p.sku
        ORDER BY p.sku
      `);
      const mappings = new Map();
      for (const product of products) {
        if (!product.satuan_besar || !product.satuan_tengah || !product.satuan_kecil) {
          throw new Error(`Migrasi stok dibatalkan: satuan produk ${product.sku} tidak ditemukan di product_satuan.`);
        }
        const mapping = legacyUnitMapping(product);
        const stockSmall = BigInt(product.stock) * BigInt(mapping.factor);
        const reorderSmall = BigInt(product.reorder_level) * BigInt(mapping.factor);
        const largeFactor = BigInt(product.konv1) * BigInt(product.konv2);
        if (stockSmall > BigInt(MAX_INTEGER) || reorderSmall > BigInt(MAX_INTEGER)) {
          throw new Error(`Migrasi stok dibatalkan: stok atau batas minimum produk ${product.sku} melebihi batas.`);
        }
        const qtyBesar = stockSmall / largeFactor;
        const remainder = stockSmall % largeFactor;
        const qtyTengah = remainder / BigInt(product.konv2);
        const qtyKecil = remainder % BigInt(product.konv2);
        mappings.set(product.id, { ...mapping, label: product.unit, factor: mapping.factor });
        await client.query(`
          UPDATE products
          SET qty_besar=$2, qty_tengah=$3, qty_kecil=$4,
              cost=ROUND(cost / $5::numeric, 6),
              price=ROUND(price / $5::numeric, 6),
              reorder_level=$6,
              unit=$7
          WHERE id=$1
        `, [
          product.id,
          Number(qtyBesar),
          Number(qtyTengah),
          Number(qtyKecil),
          mapping.factor,
          Number(reorderSmall),
          product.satuan_kecil
        ]);
      }
      for (const table of ['purchase_items', 'sale_items']) {
        const { rows: items } = await client.query(`SELECT id, product_id FROM ${table}`);
        for (const item of items) {
          const mapping = mappings.get(item.product_id);
          if (!mapping) throw new Error(`Migrasi stok dibatalkan: satuan transaksi produk ${item.product_id} tidak dapat dipetakan.`);
          await client.query(
            `UPDATE ${table} SET uom_level=$2, uom_label=$3, qty_small_per_unit=$4 WHERE id=$1`,
            [item.id, mapping.level, mapping.label, mapping.factor]
          );
        }
      }
    }
    if (stockColumn[0].exists) {
      await client.query('ALTER TABLE products DROP COLUMN stock');
    }
    await client.query(`
      DROP TRIGGER IF EXISTS products_sync_product_satuan ON ws_dist.products;
      DROP FUNCTION IF EXISTS ws_dist.sync_product_satuan_from_product();
      ALTER TABLE products DROP COLUMN IF EXISTS unit_besar;
      ALTER TABLE products DROP COLUMN IF EXISTS unit_tengah;
      ALTER TABLE products DROP COLUMN IF EXISTS unit_kecil;
      ALTER TABLE products DROP COLUMN IF EXISTS konv_tengah;
      ALTER TABLE products DROP COLUMN IF EXISTS konv_kecil;
    `);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function migratePurchaseReceipts() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('LOCK TABLE purchases, purchase_items IN ACCESS EXCLUSIVE MODE');
    await client.query(`
      ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS received_quantity INTEGER;
      UPDATE purchase_items SET received_quantity=quantity WHERE received_quantity IS NULL;
      ALTER TABLE purchase_items ALTER COLUMN received_quantity SET DEFAULT 0;
      ALTER TABLE purchase_items ALTER COLUMN received_quantity SET NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS purchase_items_dist_purchase_id_uidx ON purchase_items (dist_id, purchase_id, id);
      CREATE TABLE IF NOT EXISTS purchase_receipts (
        id UUID PRIMARY KEY,
        dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
        purchase_id UUID NOT NULL,
        received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (dist_id, id, purchase_id),
        FOREIGN KEY (dist_id, purchase_id) REFERENCES purchases (dist_id, id)
      );
      CREATE TABLE IF NOT EXISTS purchase_receipt_items (
        id UUID PRIMARY KEY,
        dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
        receipt_id UUID NOT NULL,
        purchase_id UUID NOT NULL,
        purchase_item_id UUID NOT NULL,
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        FOREIGN KEY (dist_id, receipt_id, purchase_id) REFERENCES purchase_receipts (dist_id, id, purchase_id),
        FOREIGN KEY (dist_id, purchase_id, purchase_item_id) REFERENCES purchase_items (dist_id, purchase_id, id),
        UNIQUE (receipt_id, purchase_item_id)
      );
      CREATE INDEX IF NOT EXISTS purchase_receipts_dist_purchase_idx ON purchase_receipts (dist_id, purchase_id);
      CREATE INDEX IF NOT EXISTS purchase_receipt_items_dist_receipt_idx ON purchase_receipt_items (dist_id, receipt_id);
      CREATE TABLE IF NOT EXISTS purchase_payments (
        id UUID PRIMARY KEY,
        dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
        purchase_id UUID NOT NULL,
        amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
        payment_date DATE NOT NULL,
        note TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        FOREIGN KEY (dist_id, purchase_id) REFERENCES purchases (dist_id, id)
      );
      CREATE INDEX IF NOT EXISTS purchase_payments_dist_purchase_idx ON purchase_payments (dist_id, purchase_id);
    `);
    const { rows } = await client.query("SELECT 1 FROM pg_constraint WHERE conrelid='ws_dist.purchase_items'::regclass AND conname='purchase_items_received_quantity_check'");
    if (!rows.length) {
      await client.query('ALTER TABLE purchase_items ADD CONSTRAINT purchase_items_received_quantity_check CHECK (received_quantity >= 0 AND received_quantity <= quantity)');
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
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
      CREATE SCHEMA IF NOT EXISTS ws_dist;
      CREATE TABLE IF NOT EXISTS distributor (
        kode_dist UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        nama_dist TEXT NOT NULL,
        alamat TEXT,
        owner TEXT,
        no_telp TEXT,
        st_app TEXT,
        tgl_trial DATE
      )`);
      await pool.query(`
        ALTER TABLE distributor ADD COLUMN IF NOT EXISTS st_app TEXT;
        ALTER TABLE distributor ADD COLUMN IF NOT EXISTS tgl_trial DATE;
        ALTER TABLE distributor ADD COLUMN IF NOT EXISTS referral_code TEXT;
      `);
      await migrateDistributorCode();
      await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY,
        email TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique ON users (LOWER(email));
      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL
      );
      CREATE TABLE IF NOT EXISTS public.uom (
        uom VARCHAR(32) PRIMARY KEY,
        keterangan TEXT NOT NULL DEFAULT '',
        CHECK (BTRIM(uom) <> '')
      );
      CREATE TABLE IF NOT EXISTS public.product (
        sku TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        barcode TEXT,
        image_url TEXT
      );
      CREATE TABLE IF NOT EXISTS products (
        id UUID PRIMARY KEY,
        sku TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        unit TEXT NOT NULL DEFAULT 'pcs',
        qty_besar INTEGER NOT NULL DEFAULT 0 CHECK (qty_besar >= 0),
        qty_tengah INTEGER NOT NULL DEFAULT 0 CHECK (qty_tengah >= 0),
        qty_kecil INTEGER NOT NULL DEFAULT 0 CHECK (qty_kecil >= 0),
        cost NUMERIC(18, 6) NOT NULL DEFAULT 0 CHECK (cost >= 0),
        price NUMERIC(18, 6) NOT NULL DEFAULT 0 CHECK (price >= 0),
        reorder_level INTEGER NOT NULL DEFAULT 5 CHECK (reorder_level >= 0),
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS product_satuan (
        dist_id UUID NOT NULL REFERENCES distributor(kode_dist) ON DELETE CASCADE,
        kode_product TEXT NOT NULL,
        satuan_besar TEXT NOT NULL,
        satuan_tengah TEXT NOT NULL,
        satuan_kecil TEXT NOT NULL,
        konv1 INTEGER NOT NULL CHECK (konv1 > 0),
        konv2 INTEGER NOT NULL CHECK (konv2 > 0),
        PRIMARY KEY (dist_id, kode_product)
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
      ALTER TABLE customers ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION CHECK (latitude BETWEEN -90 AND 90);
      ALTER TABLE customers ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION CHECK (longitude BETWEEN -180 AND 180);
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
        uom_level TEXT NOT NULL DEFAULT 'kecil',
        uom_label TEXT NOT NULL DEFAULT '',
        qty_small_per_unit INTEGER NOT NULL DEFAULT 1 CHECK (qty_small_per_unit > 0),
        subtotal NUMERIC(14, 2) NOT NULL CHECK (subtotal >= 0)
      );
      CREATE TABLE IF NOT EXISTS sales (
        id UUID PRIMARY KEY,
        invoice_number TEXT NOT NULL UNIQUE,
        customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
        source TEXT NOT NULL DEFAULT 'admin' CHECK (source IN ('android', 'admin')),
        total NUMERIC(14, 2) NOT NULL CHECK (total >= 0),
        paid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
        returned_total NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (returned_total >= 0),
        status TEXT NOT NULL DEFAULT 'unpaid'
          CHECK (status IN ('unpaid', 'partial', 'paid', 'partially_returned', 'returned')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE sales ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'admin';
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='sales'::regclass AND conname='sales_source_check') THEN
          ALTER TABLE sales ADD CONSTRAINT sales_source_check CHECK (source IN ('android', 'admin'));
        END IF;
      END $$;
      CREATE TABLE IF NOT EXISTS sale_items (
        id UUID PRIMARY KEY,
        sale_id UUID NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
        product_id UUID NOT NULL REFERENCES products(id),
        product_name TEXT NOT NULL,
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        returned_quantity INTEGER NOT NULL DEFAULT 0 CHECK (returned_quantity >= 0),
        unit_price NUMERIC(14, 2) NOT NULL CHECK (unit_price >= 0),
        uom_level TEXT NOT NULL DEFAULT 'kecil',
        uom_label TEXT NOT NULL DEFAULT '',
        qty_small_per_unit INTEGER NOT NULL DEFAULT 1 CHECK (qty_small_per_unit > 0),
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
      await migrateProductStock();
      await migratePurchaseReceipts();
      await pool.query(`
        CREATE TABLE IF NOT EXISTS salesmen (
          id UUID PRIMARY KEY,
          dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
          code TEXT NOT NULL,
          name TEXT NOT NULL CHECK (BTRIM(name) <> ''),
          phone TEXT NOT NULL CHECK (BTRIM(phone) <> ''),
          address TEXT,
          license_number TEXT,
          license_expires DATE,
          image_url TEXT,
          password_hash TEXT,
          active BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (dist_id, code),
          UNIQUE (dist_id, id)
        );
        ALTER TABLE salesmen ADD COLUMN IF NOT EXISTS address TEXT;
        ALTER TABLE salesmen ADD COLUMN IF NOT EXISTS license_number TEXT;
        ALTER TABLE salesmen ADD COLUMN IF NOT EXISTS license_expires DATE;
        ALTER TABLE salesmen ADD COLUMN IF NOT EXISTS image_url TEXT;
        ALTER TABLE salesmen ADD COLUMN IF NOT EXISTS password_hash TEXT;
        ALTER TABLE customers DROP COLUMN IF EXISTS salesman_id;
        CREATE TABLE IF NOT EXISTS drivers (
          id UUID PRIMARY KEY,
          dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
          code TEXT NOT NULL,
          name TEXT NOT NULL CHECK (BTRIM(name) <> ''),
          phone TEXT NOT NULL CHECK (BTRIM(phone) <> ''),
          address TEXT,
          license_number TEXT NOT NULL CHECK (BTRIM(license_number) <> ''),
          license_expires DATE,
          image_url TEXT,
          password_hash TEXT,
          active BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (dist_id, code),
          UNIQUE (dist_id, id)
        );
        ALTER TABLE drivers ADD COLUMN IF NOT EXISTS password_hash TEXT;
        CREATE TABLE IF NOT EXISTS driver_attendance (
          id UUID PRIMARY KEY,
          dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
          driver_id UUID NOT NULL,
          work_date DATE NOT NULL DEFAULT ((NOW() AT TIME ZONE 'Asia/Jakarta')::date),
          check_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          check_out_at TIMESTAMPTZ,
          CHECK (check_out_at IS NULL OR check_out_at >= check_in_at),
          UNIQUE (dist_id, driver_id, work_date),
          FOREIGN KEY (dist_id, driver_id) REFERENCES drivers(dist_id, id)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS driver_attendance_open_uidx
          ON driver_attendance(dist_id, driver_id) WHERE check_out_at IS NULL;
        CREATE TABLE IF NOT EXISTS salesman_attendance (
          id UUID PRIMARY KEY,
          dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
          salesman_id UUID NOT NULL,
          work_date DATE NOT NULL DEFAULT ((NOW() AT TIME ZONE 'Asia/Jakarta')::date),
          check_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          check_out_at TIMESTAMPTZ,
          CHECK (check_out_at IS NULL OR check_out_at >= check_in_at),
          UNIQUE (dist_id, salesman_id, work_date),
          FOREIGN KEY (dist_id, salesman_id) REFERENCES salesmen(dist_id, id)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS salesman_attendance_open_uidx
          ON salesman_attendance(dist_id, salesman_id) WHERE check_out_at IS NULL;
        CREATE TABLE IF NOT EXISTS salesman_visit_routes (
          id UUID PRIMARY KEY,
          dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
          salesman_id UUID NOT NULL,
          customer_id UUID NOT NULL,
          visit_date DATE NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (dist_id, salesman_id, customer_id, visit_date),
          FOREIGN KEY (dist_id, salesman_id) REFERENCES salesmen(dist_id, id),
          FOREIGN KEY (dist_id, customer_id) REFERENCES customers(dist_id, id)
        );
        CREATE INDEX IF NOT EXISTS salesman_visit_routes_date_idx
          ON salesman_visit_routes(dist_id, visit_date, salesman_id);
        CREATE TABLE IF NOT EXISTS salesman_route_mappings (
          id UUID PRIMARY KEY,
          dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
          salesman_id UUID NOT NULL,
          customer_id UUID NOT NULL,
          weekdays SMALLINT[] NOT NULL CHECK (cardinality(weekdays) BETWEEN 1 AND 7
            AND weekdays <@ ARRAY[1,2,3,4,5,6,7]::smallint[]),
          UNIQUE (dist_id, customer_id),
          FOREIGN KEY (dist_id, salesman_id) REFERENCES salesmen(dist_id, id),
          FOREIGN KEY (dist_id, customer_id) REFERENCES customers(dist_id, id)
        );
        CREATE TABLE IF NOT EXISTS salesman_customer_visits (
          id UUID PRIMARY KEY,
          dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
          salesman_id UUID NOT NULL,
          customer_id UUID NOT NULL,
          visit_date DATE NOT NULL DEFAULT ((NOW() AT TIME ZONE 'Asia/Jakarta')::date),
          visited_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          out_of_route BOOLEAN NOT NULL,
          UNIQUE (dist_id, salesman_id, customer_id, visit_date),
          FOREIGN KEY (dist_id, salesman_id) REFERENCES salesmen(dist_id, id),
          FOREIGN KEY (dist_id, customer_id) REFERENCES customers(dist_id, id)
        );
        CREATE INDEX IF NOT EXISTS salesman_customer_visits_history_idx
          ON salesman_customer_visits(dist_id, salesman_id, visited_at DESC);
        CREATE TABLE IF NOT EXISTS tracking_stores (
          id UUID PRIMARY KEY,
          dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
          supervisor_id UUID NOT NULL,
          name TEXT NOT NULL CHECK (BTRIM(name) <> ''),
          address TEXT,
          phone TEXT,
          latitude DOUBLE PRECISION CHECK (latitude BETWEEN -90 AND 90),
          longitude DOUBLE PRECISION CHECK (longitude BETWEEN -180 AND 180),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          visited_at TIMESTAMPTZ,
          visited_by UUID,
          CHECK ((latitude IS NULL) = (longitude IS NULL)),
          CHECK ((visited_at IS NULL) = (visited_by IS NULL)),
          FOREIGN KEY (dist_id, supervisor_id) REFERENCES drivers(dist_id, id),
          FOREIGN KEY (dist_id, visited_by) REFERENCES drivers(dist_id, id)
        );
        ALTER TABLE tracking_stores ADD COLUMN IF NOT EXISTS customer_id UUID;
        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='tracking_stores_customer_fk'
            AND conrelid='tracking_stores'::regclass) THEN
            ALTER TABLE tracking_stores ADD CONSTRAINT tracking_stores_customer_fk
              FOREIGN KEY (dist_id, customer_id) REFERENCES customers(dist_id, id);
          END IF;
        END $$;
        CREATE INDEX IF NOT EXISTS tracking_stores_supervisor_idx ON tracking_stores(dist_id, supervisor_id, created_at DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS tracking_stores_pending_customer_uidx
          ON tracking_stores(dist_id, customer_id) WHERE visited_at IS NULL AND customer_id IS NOT NULL;
        CREATE TABLE IF NOT EXISTS deliveries (
          id UUID PRIMARY KEY,
          dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
          reference TEXT NOT NULL,
          driver_id UUID NOT NULL,
          status TEXT NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared', 'shipped', 'completed', 'cancelled')),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (dist_id, id),
          UNIQUE (dist_id, reference),
          FOREIGN KEY (dist_id, driver_id) REFERENCES drivers(dist_id, id)
        );
        CREATE TABLE IF NOT EXISTS delivery_sales (
          dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
          delivery_id UUID NOT NULL,
          sale_id UUID NOT NULL,
          active BOOLEAN NOT NULL DEFAULT TRUE,
          PRIMARY KEY (delivery_id, sale_id),
          FOREIGN KEY (dist_id, delivery_id) REFERENCES deliveries(dist_id, id),
          FOREIGN KEY (dist_id, sale_id) REFERENCES sales(dist_id, id)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS delivery_sales_active_sale_uidx ON delivery_sales(dist_id, sale_id) WHERE active;
        CREATE INDEX IF NOT EXISTS deliveries_dist_created_idx ON deliveries(dist_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS stock_opnames (
          id UUID PRIMARY KEY,
          dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
          reference TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'confirmed')),
          revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
          note TEXT NOT NULL DEFAULT '',
          distributor_name TEXT NOT NULL,
          created_by TEXT NOT NULL,
          confirmed_by TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          confirmed_at TIMESTAMPTZ,
          UNIQUE (dist_id, id),
          UNIQUE (dist_id, reference)
        );
        CREATE TABLE IF NOT EXISTS stock_opname_items (
          dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
          opname_id UUID NOT NULL,
          product_id UUID NOT NULL,
          sku TEXT NOT NULL,
          product_name TEXT NOT NULL,
          satuan_besar TEXT NOT NULL,
          satuan_tengah TEXT NOT NULL,
          satuan_kecil TEXT NOT NULL,
          konv1 INTEGER NOT NULL CHECK (konv1 > 0),
          konv2 INTEGER NOT NULL CHECK (konv2 > 0),
          system_besar INTEGER NOT NULL CHECK (system_besar >= 0),
          system_tengah INTEGER NOT NULL CHECK (system_tengah >= 0),
          system_kecil INTEGER NOT NULL CHECK (system_kecil >= 0),
          system_small INTEGER NOT NULL CHECK (system_small >= 0),
          counted_besar INTEGER CHECK (counted_besar >= 0),
          counted_tengah INTEGER CHECK (counted_tengah >= 0),
          counted_kecil INTEGER CHECK (counted_kecil >= 0),
          PRIMARY KEY (opname_id, product_id),
          FOREIGN KEY (dist_id, opname_id) REFERENCES stock_opnames(dist_id, id),
          FOREIGN KEY (dist_id, product_id) REFERENCES products(dist_id, id)
        );
        CREATE INDEX IF NOT EXISTS stock_opnames_dist_created_idx ON stock_opnames(dist_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS product_discount_tiers (
          id UUID PRIMARY KEY,
          dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
          product_id UUID NOT NULL,
          unit_level TEXT NOT NULL CHECK (unit_level IN ('besar', 'tengah', 'kecil')),
          minimum_quantity INTEGER NOT NULL CHECK (minimum_quantity > 0),
          discount_percent NUMERIC(5,2) NOT NULL CHECK (discount_percent > 0 AND discount_percent <= 100),
          FOREIGN KEY (dist_id, product_id) REFERENCES products(dist_id, id) ON DELETE CASCADE
        );
        ALTER TABLE product_discount_tiers ALTER COLUMN discount_percent DROP NOT NULL;
        ALTER TABLE product_discount_tiers ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(14,2) CHECK (discount_amount > 0);
        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='product_discount_tiers'::regclass AND conname='product_discount_tiers_discount_kind_check') THEN
            ALTER TABLE product_discount_tiers ADD CONSTRAINT product_discount_tiers_discount_kind_check
              CHECK ((discount_percent IS NULL) <> (discount_amount IS NULL));
          END IF;
        END $$;
        CREATE TABLE IF NOT EXISTS total_discount_tiers (
          id UUID PRIMARY KEY,
          dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
          minimum_amount NUMERIC(14,2) NOT NULL CHECK (minimum_amount > 0),
          discount_percent NUMERIC(5,2) CHECK (discount_percent > 0 AND discount_percent <= 100),
          discount_amount NUMERIC(14,2) CHECK (discount_amount > 0),
          CHECK ((discount_percent IS NULL) <> (discount_amount IS NULL))
        );
        ALTER TABLE product_discount_tiers ADD COLUMN IF NOT EXISTS start_date DATE;
        ALTER TABLE product_discount_tiers ADD COLUMN IF NOT EXISTS end_date DATE;
        ALTER TABLE total_discount_tiers ADD COLUMN IF NOT EXISTS start_date DATE;
        ALTER TABLE total_discount_tiers ADD COLUMN IF NOT EXISTS end_date DATE;
        DO $$
        DECLARE item RECORD;
        BEGIN
          FOR item IN
            SELECT c.conrelid::regclass AS table_name, c.conname
            FROM pg_constraint c
            WHERE c.contype='u' AND (
              (c.conrelid='product_discount_tiers'::regclass AND
                (SELECT array_agg(a.attname::text ORDER BY k.ordinality) FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ordinality)
                 JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum) = ARRAY['dist_id','product_id','unit_level','minimum_quantity'])
              OR (c.conrelid='total_discount_tiers'::regclass AND
                (SELECT array_agg(a.attname::text ORDER BY k.ordinality) FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ordinality)
                 JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum) = ARRAY['dist_id','minimum_amount'])
            )
          LOOP
            EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', item.table_name, item.conname);
          END LOOP;
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='product_discount_tiers'::regclass AND conname='product_discount_tiers_dates_check') THEN
            ALTER TABLE product_discount_tiers ADD CONSTRAINT product_discount_tiers_dates_check CHECK (start_date IS NULL OR end_date IS NULL OR start_date <= end_date);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='total_discount_tiers'::regclass AND conname='total_discount_tiers_dates_check') THEN
            ALTER TABLE total_discount_tiers ADD CONSTRAINT total_discount_tiers_dates_check CHECK (start_date IS NULL OR end_date IS NULL OR start_date <= end_date);
          END IF;
        END $$;
        ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0;
        ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS order_discount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (order_discount >= 0);
        ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS cost_total NUMERIC(14,2) CHECK (cost_total >= 0);
        ALTER TABLE return_items ADD COLUMN IF NOT EXISTS cost_total NUMERIC(14,2) CHECK (cost_total >= 0);
        CREATE TABLE IF NOT EXISTS operating_expenses (
          id UUID PRIMARY KEY,
          dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
          expense_date DATE NOT NULL,
          description TEXT NOT NULL,
          amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS operating_expenses_dist_date_idx ON operating_expenses (dist_id, expense_date);
        CREATE TABLE IF NOT EXISTS expense_types (
          id UUID PRIMARY KEY,
          dist_id UUID NOT NULL REFERENCES distributor(kode_dist),
          name TEXT NOT NULL CHECK (BTRIM(name) <> '')
        );
        CREATE UNIQUE INDEX IF NOT EXISTS expense_types_dist_id_id_uidx ON expense_types (dist_id, id);
        CREATE UNIQUE INDEX IF NOT EXISTS expense_types_dist_name_uidx ON expense_types (dist_id, LOWER(name));
        ALTER TABLE operating_expenses ADD COLUMN IF NOT EXISTS expense_type_id UUID;
        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='operating_expenses'::regclass AND conname='operating_expenses_type_fk') THEN
            ALTER TABLE operating_expenses ADD CONSTRAINT operating_expenses_type_fk
              FOREIGN KEY (dist_id, expense_type_id) REFERENCES expense_types (dist_id, id);
          END IF;
        END $$;
      `);
      schemaReady = true;
    })().catch((error) => {
      schemaInitialization = null;
      throw error;
    });
  }
  await schemaInitialization;
}

function sessionCookieValue(req) {
  const prefix = `${SESSION_COOKIE}=`;
  const cookie = (req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
  if (!cookie) return '';
  const value = cookie.slice(prefix.length);
  return value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
}

function readSession(req) {
  const [token, signature, ...extra] = sessionCookieValue(req).split('.');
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
    passwordHash: user.password_hash,
    role: 'admin',
    expiresAt
  });
  setSessionCookie(res, token);
  return {
    user: { id: user.id, email: user.email, distributorName: user.nama_dist },
    expiresAt: new Date(expiresAt).toISOString()
  };
}

function createMobileSession(user, role, res) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + SESSION_TTL_MS;
  sessions.set(token, {
    id: user.id,
    [role === 'driver' ? 'driverId' : 'salesmanId']: user.id,
    code: user.code,
    name: user.name,
    distId: user.dist_id,
    distributorName: user.nama_dist,
    role,
    expiresAt
  });
  setSessionCookie(res, token);
  return {
    user: { id: user.id, code: user.code, name: user.name, distributorName: user.nama_dist },
    expiresAt: new Date(expiresAt).toISOString()
  };
}

async function validAdminSession(session, req) {
  const { rowCount } = await pool.query(
    'SELECT 1 FROM users WHERE id=$1 AND dist_id=$2 AND password_hash=$3 AND email=$4',
    [session.id, session.distId, session.passwordHash, session.email]
  );
  if (!rowCount) sessions.delete(sessionCookieValue(req).split('.')[0]);
  return rowCount > 0;
}

const requireAdmin = async (req, res, next) => {
  try {
    const session = readSession(req);
    if (!session || session.role !== 'admin' || !(await validAdminSession(session, req))) {
      clearSessionCookie(res);
      return res.status(401).json({ error: 'Silakan login kembali.' });
    }
    req.user = session;
    next();
  } catch (error) {
    next(error);
  }
};

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

async function sendXlsx(res, workbook, filename) {
  const buffer = await workbook.xlsx.writeBuffer();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(Buffer.from(buffer));
}

const requireDriver = asyncRoute(async (req, res, next) => {
  const session = readSession(req);
  if (!session || session.role !== 'driver') {
    clearSessionCookie(res);
    return res.status(401).json({ error: 'Silakan login kembali.' });
  }
  const { rowCount } = await pool.query(
    'SELECT 1 FROM drivers WHERE id=$1 AND dist_id=$2 AND active',
    [session.driverId, session.distId]
  );
  if (!rowCount) {
    clearSessionCookie(res);
    return res.status(401).json({ error: 'Akun driver tidak aktif. Hubungi administrator.' });
  }
  req.user = session;
  next();
});

const requireSalesman = asyncRoute(async (req, res, next) => {
  const session = readSession(req);
  if (!session || session.role !== 'salesman') {
    clearSessionCookie(res);
    return res.status(401).json({ error: 'Silakan login kembali.' });
  }
  const { rowCount } = await pool.query(
    'SELECT 1 FROM salesmen WHERE id=$1 AND dist_id=$2 AND active',
    [session.salesmanId, session.distId]
  );
  if (!rowCount) {
    clearSessionCookie(res);
    return res.status(401).json({ error: 'Akun salesman tidak aktif. Hubungi administrator.' });
  }
  req.user = session;
  next();
});

const requireDriverOnDuty = asyncRoute(async (req, res, next) => {
  await ensureSchema();
  const { rowCount } = await pool.query(
    'SELECT 1 FROM driver_attendance WHERE dist_id=$1 AND driver_id=$2 AND check_out_at IS NULL',
    [req.user.distId, req.user.driverId]
  );
  if (!rowCount) throw httpError(403, 'Silakan absen masuk sebelum mengakses pengiriman.');
  next();
});

const requireSalesmanOnDuty = asyncRoute(async (req, res, next) => {
  await ensureSchema();
  const { rowCount } = await pool.query(
    'SELECT 1 FROM salesman_attendance WHERE dist_id=$1 AND salesman_id=$2 AND check_out_at IS NULL',
    [req.user.distId, req.user.salesmanId]
  );
  if (!rowCount) throw httpError(403, 'Silakan absen masuk sebelum mencatat kunjungan.');
  next();
});

function limitPasswordReset(req, res, next) {
  const now = Date.now();
  for (const [ip, entry] of passwordResetRequests) {
    if (entry.expiresAt <= now) passwordResetRequests.delete(ip);
  }
  const entry = passwordResetRequests.get(req.ip) || { count: 0, expiresAt: now + 15 * 60 * 1000 };
  entry.count += 1;
  passwordResetRequests.set(req.ip, entry);
  if (entry.count > 10) return res.status(429).json({ error: 'Terlalu banyak percobaan. Coba lagi setelah 15 menit.' });
  next();
}

function getSmtpTransporter() {
  const { SMTP_HOST: host, SMTP_USER: user, SMTP_PASS: pass, SMTP_FROM: from } = process.env;
  const port = Number(process.env.SMTP_PORT);
  if (!host || !user || !pass || !from || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw httpError(503, 'Pengiriman email belum dikonfigurasi. Hubungi administrator.');
  }
  if (!smtpTransporter) {
    smtpTransporter = nodemailer.createTransport({
      host, port, secure: process.env.SMTP_SECURE === 'true' || port === 465,
      auth: { user, pass }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000
    });
  }
  return { transporter: smtpTransporter, from };
}

function normalizeLines(value, label, isSale) {
  if (!Array.isArray(value) || !value.length || value.length > 100) {
    throw httpError(400, `Tambahkan 1 sampai 100 baris ${label}.`);
  }
  const seen = new Set();
  return value.map((line) => {
    if (!line || !validId(line.productId) || seen.has(line.productId)) {
      throw httpError(400, 'Produk tidak valid atau dipilih lebih dari sekali.');
    }
    seen.add(line.productId);
    if (!['besar', 'tengah', 'kecil'].includes(line.unitLevel)) {
      throw httpError(400, 'Pilih satuan transaksi yang valid.');
    }
    return {
      productId: line.productId,
      unitLevel: line.unitLevel,
      quantity: positiveInteger(line.quantity, 'Jumlah'),
      unitAmount: isSale ? null : toCents(line.unitCost, 'Harga beli')
    };
  }).sort((left, right) => left.productId.localeCompare(right.productId));
}

function normalizeSaleLines(value) {
  if (!Array.isArray(value) || !value.length || value.length > 300) {
    throw httpError(400, 'Tambahkan 1 sampai 100 produk penjualan, maksimal tiga satuan per produk.');
  }
  const products = new Set();
  const seen = new Set();
  const lines = value.map((line) => {
    if (!line || !validId(line.productId) || !['besar', 'tengah', 'kecil'].includes(line.unitLevel)) {
      throw httpError(400, 'Produk atau satuan penjualan tidak valid.');
    }
    const key = `${line.productId.toLowerCase()}:${line.unitLevel}`;
    if (seen.has(key)) throw httpError(400, 'Satuan produk tidak boleh dipilih lebih dari sekali.');
    seen.add(key);
    products.add(line.productId.toLowerCase());
    return { productId: line.productId.toLowerCase(), unitLevel: line.unitLevel, quantity: positiveInteger(line.quantity, 'Jumlah') };
  });
  if (products.size > 100) throw httpError(400, 'Maksimal 100 produk dalam satu penjualan.');
  return lines.sort((left, right) => left.productId.localeCompare(right.productId));
}

app.get('/api/health', (req, res) => res.json({ databaseConfigured: Boolean(pool) }));

app.get('/api/uom', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query('SELECT uom, keterangan FROM public.uom ORDER BY uom');
  res.json(rows);
}));

app.get('/api/uom/export', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query('SELECT uom, keterangan FROM public.uom ORDER BY uom');
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'WS Distribusi';
  const sheet = workbook.addWorksheet('UOM');
  sheet.addRow(['UOM', 'Keterangan']);
  rows.forEach((row) => sheet.addRow([row.uom, row.keterangan || '']));
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7F2EB' } };
  sheet.getRow(1).alignment = { horizontal: 'center' };
  sheet.columns = [{ width: 24 }, { width: 48 }];
  sheet.autoFilter = { from: 'A1', to: 'B1' };
  await sendXlsx(res, workbook, 'data-uom.xlsx');
}));

app.post('/api/uom', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const uom = validateText(typeof req.body?.uom === 'string' ? req.body.uom.toUpperCase() : req.body?.uom, 'UOM', 32);
  const keterangan = req.body?.keterangan ?? '';
  if (typeof keterangan !== 'string') throw httpError(400, 'Keterangan tidak valid.');
  const { rows } = await pool.query('INSERT INTO public.uom (uom, keterangan) VALUES ($1, $2) RETURNING uom, keterangan', [uom, keterangan.trim()]);
  res.status(201).json(rows[0]);
}));

app.put('/api/uom', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const uom = req.body?.originalUom;
  if (typeof uom !== 'string' || !uom.trim() || uom.length > 32) throw httpError(400, 'UOM tidak valid.');
  if (req.body?.uom !== undefined && req.body.uom !== uom) throw httpError(400, 'Kode UOM tidak dapat diubah.');
  if (typeof req.body?.keterangan !== 'string') throw httpError(400, 'Keterangan tidak valid.');
  const { rows } = await pool.query('UPDATE public.uom SET keterangan=$2 WHERE uom=$1 RETURNING uom, keterangan', [uom, req.body.keterangan.trim()]);
  if (!rows.length) throw httpError(404, 'UOM tidak ditemukan.');
  res.json(rows[0]);
}));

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
    const { rows: distributorRows } = await client.query('SELECT kode_dist FROM distributor ORDER BY kode_dist LIMIT 1 FOR UPDATE');
    if (!distributorRows.length) throw httpError(500, 'Distributor awal belum tersedia.');
    const distId = distributorRows[0].kode_dist;
    await client.query(
      'UPDATE distributor SET nama_dist=$2, alamat=$3, owner=$4, no_telp=$5, st_app=$6, tgl_trial=$7 WHERE kode_dist=$1',
      [distId, distributor.name, distributor.address || null, distributor.owner || null, distributor.phone || null, distributor.appStatus, distributor.trialDate]
    );
    const id = crypto.randomUUID();
    const { rows } = await client.query(
      `INSERT INTO users (id, dist_id, email, password_hash)
       VALUES ($1, $2, $3, $4)
       RETURNING id, dist_id, email, (SELECT nama_dist FROM distributor WHERE kode_dist=$2) AS nama_dist`,
      [id, distId, email, passwordHash]
    );
    await client.query('COMMIT');
    res.status(201).json(createSession({ ...rows[0], password_hash: passwordHash }, res));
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
  const referralCode = await agentRegistry.referral(req.body?.referralCode);
  const passwordHash = await bcrypt.hash(password, 12);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const distId = crypto.randomUUID();
    await client.query(
      'INSERT INTO distributor (kode_dist, nama_dist, alamat, owner, no_telp, st_app, tgl_trial, referral_code) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [distId, distributor.name, distributor.address || null, distributor.owner || null, distributor.phone || null, distributor.appStatus, distributor.trialDate, referralCode]
    );
    const id = crypto.randomUUID();
    const { rows } = await client.query(
      `INSERT INTO users (id, dist_id, email, password_hash)
       VALUES ($1, $2, $3, $4)
       RETURNING id, dist_id, email, (SELECT nama_dist FROM distributor WHERE kode_dist=$2) AS nama_dist`,
      [id, distId, email, passwordHash]
    );
    await client.query('COMMIT');
    res.status(201).json(createSession({ ...rows[0], password_hash: passwordHash }, res));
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
    FROM users u JOIN distributor d ON d.kode_dist=u.dist_id
    WHERE LOWER(u.email)=$1 LIMIT 1
  `, [email]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Email atau password salah.' });
  }
  const current = await pool.query('SELECT password_hash FROM users WHERE id=$1', [user.id]);
  if (!current.rows.length || current.rows[0].password_hash !== user.password_hash) {
    return res.status(401).json({ error: 'Email atau password salah.' });
  }
  res.json(createSession(user, res));
}));

async function mobileLogin(req, res, role) {
  await ensureSchema();
  const rawPhone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
  const password = req.body?.password;
  const loginError = 'Nomor HP atau password salah. Jika nomor digunakan beberapa akun, hubungi admin.';
  if (rawPhone.length > 32 || !/^\+?[0-9 ()-]+$/.test(rawPhone) ||
      typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(401).json({ error: loginError });
  }
  const digits = rawPhone.replace(/[ ()+-]/g, '');
  const phone = digits.startsWith('0') ? `62${digits.slice(1)}` : digits;
  if (phone.length < 8 || phone.length > 15) return res.status(401).json({ error: loginError });
  const table = role === 'driver' ? 'drivers' : 'salesmen';
  const { rows } = await pool.query(`
    SELECT dr.id, dr.dist_id, dr.code, dr.name, dr.password_hash, d.nama_dist
    FROM ${table} dr JOIN distributor d ON d.kode_dist=dr.dist_id
    CROSS JOIN LATERAL (SELECT regexp_replace(dr.phone, '[ ()-]', '', 'g') AS formatted) p
    CROSS JOIN LATERAL (SELECT ltrim(p.formatted, '+') AS digits) n
    WHERE dr.active AND p.formatted ~ '^\\+?[0-9]+$'
      AND (CASE WHEN n.digits LIKE '0%' THEN '62' || substring(n.digits FROM 2) ELSE n.digits END)=$1
    LIMIT 2
  `, [phone]);
  if (rows.length !== 1) return res.status(401).json({ error: loginError });
  const user = rows[0];
  if (!user?.password_hash || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: loginError });
  }
  const current = await pool.query(
    `SELECT password_hash, active FROM ${table} WHERE id=$1 AND dist_id=$2`,
    [user.id, user.dist_id]
  );
  if (!current.rows.length || !current.rows[0].active || current.rows[0].password_hash !== user.password_hash) {
    return res.status(401).json({ error: loginError });
  }
  res.json(createMobileSession(user, role, res));
}

app.post('/api/driver/login', asyncRoute((req, res) => mobileLogin(req, res, 'driver')));
app.post('/api/salesman/login', asyncRoute((req, res) => mobileLogin(req, res, 'salesman')));

app.post('/api/forgot-password', limitPasswordReset, asyncRoute(async (req, res) => {
  const email = validateEmail(req.body?.email);
  const { transporter, from } = getSmtpTransporter();
  await ensureSchema();
  const { rows } = await pool.query('SELECT id, email FROM users WHERE LOWER(email)=$1', [email]);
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
          from, to: rows[0].email, subject: 'Reset password WS Distribusi',
          text: `Untuk mengatur ulang password WS Distribusi, buka tautan berikut:\n\n${url.href}\n\nTautan berlaku 1 jam dan hanya dapat digunakan sekali. Abaikan email ini jika Anda tidak meminta reset.`
        });
      } catch (error) {
        await pool.query('DELETE FROM password_reset_tokens WHERE user_id=$1 AND token_hash=$2', [rows[0].id, hash]);
        console.error('Email reset password gagal dikirim:', error);
      }
    }
  }
  res.json({ message: 'Jika email terdaftar, tautan reset akan dikirim. Jika tidak diterima, hubungi administrator.' });
}));

app.post('/api/reset-password', limitPasswordReset, asyncRoute(async (req, res) => {
  const token = req.body?.token;
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
    throw httpError(400, 'Tautan reset tidak valid atau sudah kedaluwarsa.');
  }
  const password = validatePassword(req.body?.password);
  await ensureSchema();
  const passwordHash = await bcrypt.hash(password, 12);
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const client = await pool.connect();
  let userId;
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      'DELETE FROM password_reset_tokens WHERE token_hash=$1 AND expires_at > NOW() RETURNING user_id', [tokenHash]
    );
    if (!rows.length) throw httpError(400, 'Tautan reset tidak valid atau sudah kedaluwarsa.');
    userId = rows[0].user_id;
    await client.query('UPDATE users SET password_hash=$1 WHERE id=$2', [passwordHash, userId]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  for (const [sessionToken, session] of sessions) {
    if (session.id === userId) sessions.delete(sessionToken);
  }
  clearSessionCookie(res);
  res.json({ message: 'Password berhasil diubah. Silakan masuk dengan password baru.' });
}));

app.post('/api/logout', (req, res) => {
  const session = readSession(req);
  if (session) {
    const token = sessionCookieValue(req).split('.')[0];
    if (token) sessions.delete(token);
  }
  clearSessionCookie(res);
  res.sendStatus(204);
});

app.get('/api/session', asyncRoute(async (req, res) => {
  const session = readSession(req);
  if (!session) return res.json({ authenticated: false });
  if (session.role === 'admin' && !(await validAdminSession(session, req))) {
    clearSessionCookie(res);
    return res.json({ authenticated: false });
  }
  res.json({
    authenticated: true,
    user: { id: session.id, email: session.email, distributorName: session.distributorName }
  });
}));

require('../../shared/rental-payments.cjs').registerClientRentalRoutes({
  app, registry: agentRegistry, pool, product: 'dist', authenticate: requireAdmin,
  clientId: req => req.user.distId, wrap: asyncRoute
});

app.get('/api/profile', requireAdmin, asyncRoute(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT nama_dist, alamat, owner, no_telp, st_app,
      to_char(tgl_trial, 'YYYY-MM-DD') AS tgl_trial
      FROM distributor WHERE kode_dist=$1`,
    [req.user.distId]
  );
  if (!rows.length) throw httpError(404, 'Profil tidak ditemukan.');
  res.json({
    email: req.user.email,
    distributorName: rows[0].nama_dist,
    address: rows[0].alamat || '',
    owner: rows[0].owner || '',
    phone: rows[0].no_telp || '',
    stApp: rows[0].st_app || '',
    tglTrial: rows[0].tgl_trial || ''
  });
}));

app.put('/api/profile', requireAdmin, asyncRoute(async (req, res) => {
  const data = validateDistributorInput(req.body);
  await pool.query(
    'UPDATE distributor SET nama_dist=$2, alamat=$3, owner=$4, no_telp=$5, st_app=$6, tgl_trial=$7 WHERE kode_dist=$1',
    [req.user.distId, data.name, data.address || null, data.owner || null, data.phone || null, data.appStatus, data.trialDate]
  );
  req.user.distributorName = data.name;
  res.json({ ok: true });
}));

app.get('/api/public-products', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query('SELECT sku, name, barcode, image_url FROM public.product ORDER BY name');
  res.json(rows);
}));

app.get('/api/dashboard', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const [summary, recentSales, lowStock] = await Promise.all([
    pool.query(`
      SELECT
        (SELECT COUNT(*)::INTEGER FROM products WHERE dist_id=$1 AND active) AS product_count,
        (SELECT COUNT(*)::INTEGER
         FROM products p JOIN product_satuan ps ON ps.dist_id=p.dist_id AND ps.kode_product=p.sku
         WHERE p.dist_id=$1 AND p.active
           AND (p.qty_besar::BIGINT * ps.konv1 * ps.konv2
             + p.qty_tengah::BIGINT * ps.konv2 + p.qty_kecil) <= p.reorder_level) AS low_stock_count,
        (SELECT COALESCE(SUM(total - returned_total), 0) FROM sales WHERE dist_id=$1 AND created_at >= CURRENT_DATE AND created_at < CURRENT_DATE + INTERVAL '1 day') AS today_sales,
        (SELECT COALESCE(SUM(GREATEST(0, total - returned_total - paid_amount)), 0) FROM sales WHERE dist_id=$1 AND status <> 'returned') AS receivables
    `, [req.user.distId]),
    pool.query(`
      SELECT s.id, s.invoice_number, COALESCE(c.name, 'Customer umum') AS customer_name,
        s.total, s.paid_amount, s.returned_total, s.status, s.created_at
      FROM sales s LEFT JOIN customers c ON c.id=s.customer_id AND c.dist_id=s.dist_id
      WHERE s.dist_id=$1
      ORDER BY s.created_at DESC LIMIT 8
    `, [req.user.distId]),
    pool.query(`
      SELECT p.id, p.sku, p.name, ps.satuan_besar, ps.satuan_tengah, ps.satuan_kecil,
        p.qty_besar, p.qty_tengah, p.qty_kecil, p.reorder_level,
        (p.qty_besar::BIGINT * ps.konv1 * ps.konv2
          + p.qty_tengah::BIGINT * ps.konv2 + p.qty_kecil) AS stock_small
      FROM products p JOIN product_satuan ps ON ps.dist_id=p.dist_id AND ps.kode_product=p.sku
      WHERE p.dist_id=$1 AND p.active
        AND (p.qty_besar::BIGINT * ps.konv1 * ps.konv2
          + p.qty_tengah::BIGINT * ps.konv2 + p.qty_kecil) <= p.reorder_level
      ORDER BY stock_small, p.name LIMIT 8
    `, [req.user.distId])
  ]);
  res.json({ summary: summary.rows[0], recentSales: recentSales.rows, lowStock: lowStock.rows });
}));

app.get('/api/products', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`
    SELECT p.id, p.sku, p.name, ps.satuan_kecil AS unit,
      p.qty_besar, p.qty_tengah, p.qty_kecil,
      ps.satuan_besar, ps.satuan_tengah, ps.satuan_kecil, ps.konv1, ps.konv2,
      p.cost, p.price, p.reorder_level, p.category, p.supplier_id, p.image_url,
      (p.qty_besar::BIGINT * ps.konv1 * ps.konv2
        + p.qty_tengah::BIGINT * ps.konv2 + p.qty_kecil) AS stock_small
    FROM products p JOIN product_satuan ps ON ps.dist_id=p.dist_id AND ps.kode_product=p.sku
    WHERE p.dist_id=$1 AND p.active ORDER BY p.name
  `, [req.user.distId]);
  res.json(rows);
}));

app.get('/api/products/export', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`
    SELECT p.sku, p.name, p.category, p.qty_besar, p.qty_tengah, p.qty_kecil,
      ps.satuan_besar, ps.satuan_tengah, ps.satuan_kecil, ps.konv1, ps.konv2,
      p.cost, p.price, p.reorder_level,
      (p.qty_besar::BIGINT * ps.konv1 * ps.konv2
        + p.qty_tengah::BIGINT * ps.konv2 + p.qty_kecil) AS stock_small
    FROM products p JOIN product_satuan ps ON ps.dist_id=p.dist_id AND ps.kode_product=p.sku
    WHERE p.dist_id=$1 AND p.active
    ORDER BY p.name
  `, [req.user.distId]);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'WS Distribusi';
  const sheet = workbook.addWorksheet('Produk dan Stok');
  sheet.addRow([
    'SKU', 'Nama Produk', 'Kategori', 'Qty Besar', 'Satuan Besar',
    'Qty Tengah', 'Satuan Tengah', 'Qty Kecil', 'Satuan Kecil',
    'Konv. 1', 'Konv. 2', 'Modal / Satuan Kecil',
    'Harga / Satuan Kecil', 'Batas Stok Minimum', 'Total Stok Kecil'
  ]);
  rows.forEach((row) => sheet.addRow([
    row.sku, row.name, row.category || '',
    Number(row.qty_besar), row.satuan_besar,
    Number(row.qty_tengah), row.satuan_tengah,
    Number(row.qty_kecil), row.satuan_kecil,
    Number(row.konv1), Number(row.konv2),
    Number(row.cost), Number(row.price),
    Number(row.reorder_level), Number(row.stock_small)
  ]));
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7F2EB' } };
  sheet.getRow(1).alignment = { horizontal: 'center' };
  sheet.columns.forEach((column) => { column.width = 20; });
  sheet.columns.forEach((column, index) => {
    if (index >= 11 && index <= 13) column.numFmt = '#,##0.00';
  });
  sheet.autoFilter = { from: 'A1', to: 'O1' };

  const buffer = await workbook.xlsx.writeBuffer();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="produk-dan-stok.xlsx"');
  res.send(Buffer.from(buffer));
}));

async function generateProductSku(distId, database = pool) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const sku = `DS-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const { rowCount } = await database.query('SELECT 1 FROM products WHERE dist_id=$1 AND sku=$2', [distId, sku]);
    if (!rowCount) return sku;
  }
  throw httpError(503, 'Kode produk tidak dapat dibuat. Silakan coba lagi.');
}

app.get('/api/products/new-sku', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  res.set('Cache-Control', 'no-store');
  res.json({ sku: await generateProductSku(req.user.distId) });
}));

function newProductInput(body) {
  const name = validateText(body?.name, 'Nama produk', 200);
  const sku = validateText(body?.sku, 'SKU', 64, false);
  const satuanBesar = validateText(body?.satuanBesar, 'Satuan besar', 32);
  const satuanTengah = validateText(body?.satuanTengah, 'Satuan tengah', 32);
  const satuanKecil = validateText(body?.satuanKecil, 'Satuan kecil', 32);
  const konv1 = positiveInteger(body?.konv1, 'Konversi tengah');
  const konv2 = positiveInteger(body?.konv2, 'Konversi kecil');
  const cost = productAmount(body?.cost ?? 0, 'Harga beli');
  const price = productAmount(body?.price ?? 0, 'Harga jual');
  const details = validateProductDetails(body);
  const reorderLevel = Number(body?.reorderLevel ?? 5);
  if (!Number.isSafeInteger(reorderLevel) || reorderLevel < 0 || reorderLevel > MAX_INTEGER) throw httpError(400, 'Batas stok minimum tidak valid.');
  return { name,sku,satuanBesar,satuanTengah,satuanKecil,konv1,konv2,cost,price,reorderLevel,...details };
}

async function insertProduct(client, distId, data) {
  const sku = data.sku || await generateProductSku(distId, client);
  await validateProductSupplier(client, data.supplierId, distId);
  const { rows } = await client.query(
    `INSERT INTO products (id, dist_id, sku, name, unit, cost, price, reorder_level, category, supplier_id, image_url)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
    [crypto.randomUUID(), distId, sku, data.name, data.satuanKecil, data.cost, data.price, data.reorderLevel, data.category, data.supplierId, data.imageUrl]
  );
  await client.query(
    `INSERT INTO product_satuan
      (dist_id, kode_product, satuan_besar, satuan_tengah, satuan_kecil, konv1, konv2)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [distId, sku, data.satuanBesar, data.satuanTengah, data.satuanKecil, data.konv1, data.konv2]
  );
  return rows[0];
}

app.post('/api/products', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const data = newProductInput(req.body);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const product = await insertProduct(client, req.user.distId, data);
    await client.query('COMMIT');
    res.status(201).json(product);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}));

app.put('/api/products/:id', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID produk tidak valid.');
  const name = validateText(req.body?.name, 'Nama produk', 200);
  const sku = validateText(req.body?.sku, 'SKU', 64);
  const satuanBesar = validateText(req.body?.satuanBesar, 'Satuan besar', 32);
  const satuanTengah = validateText(req.body?.satuanTengah, 'Satuan tengah', 32);
  const satuanKecil = validateText(req.body?.satuanKecil, 'Satuan kecil', 32);
  const konv1 = positiveInteger(req.body?.konv1, 'Konversi tengah');
  const konv2 = positiveInteger(req.body?.konv2, 'Konversi kecil');
  const cost = productAmount(req.body?.cost, 'Harga beli');
  const price = productAmount(req.body?.price, 'Harga jual');
  const reorderLevel = Number(req.body?.reorderLevel);
  if (!Number.isSafeInteger(reorderLevel) || reorderLevel < 0) throw httpError(400, 'Batas stok minimum tidak valid.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: currentRows } = await client.query(`
      SELECT p.id, p.sku, p.qty_besar, p.qty_tengah, p.qty_kecil, p.category, p.supplier_id, p.image_url,
        ps.satuan_besar, ps.satuan_tengah, ps.satuan_kecil, ps.konv1, ps.konv2
      FROM products p JOIN product_satuan ps ON ps.dist_id=p.dist_id AND ps.kode_product=p.sku
      WHERE p.id=$1 AND p.dist_id=$2 AND p.active FOR UPDATE OF p, ps
    `, [req.params.id, req.user.distId]);
    if (!currentRows.length) throw httpError(404, 'Produk tidak ditemukan.');
    const currentProduct = currentRows[0];
    if (sku !== currentProduct.sku) throw httpError(400, 'Kode produk tidak dapat diubah.');
    const details = validateProductDetails(req.body, currentProduct);
    await validateProductSupplier(client, details.supplierId, req.user.distId);
    const currentStockSmall = stockInSmallest(currentProduct);
    const nextBreakdown = splitStock(currentStockSmall, konv1, konv2);
    const { rows } = await client.query(
      `UPDATE products SET sku=$2, name=$3, unit=$4, cost=$5, price=$6, reorder_level=$7,
          qty_besar=$8, qty_tengah=$9, qty_kecil=$10, category=$12, supplier_id=$13, image_url=$14
       WHERE id=$1 AND dist_id=$11 AND active RETURNING *`,
      [req.params.id, sku, name, satuanKecil, cost, price, reorderLevel,
        nextBreakdown.qtyBesar, nextBreakdown.qtyTengah, nextBreakdown.qtyKecil, req.user.distId,
        details.category, details.supplierId, details.imageUrl]
    );
    await client.query(
      `UPDATE product_satuan SET satuan_besar=$3, satuan_tengah=$4, satuan_kecil=$5, konv1=$6, konv2=$7
       WHERE dist_id=$1 AND kode_product=$2`,
      [req.user.distId, sku, satuanBesar, satuanTengah, satuanKecil, konv1, konv2]
    );
    await client.query('COMMIT');
    res.json(rows[0]);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}));

app.delete('/api/products/:id', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID produk tidak valid.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const product = await client.query('SELECT id FROM products WHERE id=$1 AND dist_id=$2 AND active FOR UPDATE', [req.params.id, req.user.distId]);
    if (!product.rowCount) throw httpError(404, 'Produk tidak ditemukan.');
    const pending = await client.query('SELECT 1 FROM purchase_items WHERE dist_id=$1 AND product_id=$2 AND received_quantity<quantity LIMIT 1', [req.user.distId, req.params.id]);
    if (pending.rowCount) throw httpError(409, 'Produk masih memiliki pesanan yang belum diterima seluruhnya.');
    await client.query('UPDATE products SET active=FALSE WHERE id=$1 AND dist_id=$2', [req.params.id, req.user.distId]);
    await client.query('COMMIT');
    res.sendStatus(204);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/discount-tiers/export', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`
    SELECT 'product' AS scope, p.name AS product_name, p.sku,
      CASE t.unit_level WHEN 'besar' THEN ps.satuan_besar
        WHEN 'tengah' THEN ps.satuan_tengah WHEN 'kecil' THEN ps.satuan_kecil END AS unit_label,
      t.minimum_quantity, NULL::numeric AS minimum_amount, t.discount_percent, t.discount_amount,
      to_char(t.start_date, 'YYYY-MM-DD') AS start_date, to_char(t.end_date, 'YYYY-MM-DD') AS end_date,
      p.active
    FROM product_discount_tiers t
    JOIN products p ON p.dist_id=t.dist_id AND p.id=t.product_id
    JOIN product_satuan ps ON ps.dist_id=p.dist_id AND ps.kode_product=p.sku
    WHERE t.dist_id=$1
    UNION ALL
    SELECT 'total', NULL::text, NULL::text, NULL::text,
      NULL::integer, t.minimum_amount, t.discount_percent, t.discount_amount,
      to_char(t.start_date, 'YYYY-MM-DD'), to_char(t.end_date, 'YYYY-MM-DD'), TRUE
    FROM total_discount_tiers t WHERE t.dist_id=$1
    ORDER BY scope, product_name, minimum_quantity, minimum_amount
  `, [req.user.distId]);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'WS Distribusi';
  const sheet = workbook.addWorksheet('Strata Diskon');
  sheet.addRow([
    'Dasar', 'Produk', 'SKU', 'Satuan minimum', 'Minimum jumlah',
    'Minimum total (Rp)', 'Diskon persen', 'Diskon nominal (Rp)',
    'Tanggal mulai', 'Tanggal selesai', 'Status produk'
  ]);
  rows.forEach((row) => sheet.addRow([
    row.scope === 'total' ? 'Total belanja' : 'Produk',
    row.product_name || '', row.sku || '', row.unit_label || '',
    row.minimum_quantity == null ? '' : Number(row.minimum_quantity),
    row.minimum_amount == null ? '' : Number(row.minimum_amount),
    row.discount_percent == null ? '' : Number(row.discount_percent),
    row.discount_amount == null ? '' : Number(row.discount_amount),
    row.start_date || '', row.end_date || '',
    row.scope === 'total' ? '' : row.active ? 'Aktif' : 'Arsip'
  ]));
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7F2EB' } };
  sheet.getRow(1).alignment = { horizontal: 'center' };
  sheet.columns.forEach((column) => { column.width = 22; });
  sheet.autoFilter = { from: 'A1', to: 'K1' };
  await sendXlsx(res, workbook, 'strata-diskon.xlsx');
}));

app.get('/api/discount-tiers', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`
    SELECT t.id, 'product' AS scope, t.product_id, t.unit_level, t.minimum_quantity, NULL::numeric AS minimum_amount, t.discount_percent, t.discount_amount,
      to_char(t.start_date, 'YYYY-MM-DD') AS start_date, to_char(t.end_date, 'YYYY-MM-DD') AS end_date,
      p.name AS product_name, p.sku, p.active,
      ps.satuan_besar, ps.satuan_tengah, ps.satuan_kecil
    FROM product_discount_tiers t
    JOIN products p ON p.dist_id=t.dist_id AND p.id=t.product_id
    JOIN product_satuan ps ON ps.dist_id=p.dist_id AND ps.kode_product=p.sku
    WHERE t.dist_id=$1 AND (NOT $2::boolean OR
      ((t.start_date IS NULL OR t.start_date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date)
       AND (t.end_date IS NULL OR t.end_date >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date)))
    UNION ALL
    SELECT t.id, 'total', NULL::uuid, NULL::text, NULL::integer, t.minimum_amount, t.discount_percent, t.discount_amount,
      to_char(t.start_date, 'YYYY-MM-DD'), to_char(t.end_date, 'YYYY-MM-DD'),
      NULL::text, NULL::text, TRUE, NULL::text, NULL::text, NULL::text
    FROM total_discount_tiers t WHERE t.dist_id=$1 AND (NOT $2::boolean OR
      ((t.start_date IS NULL OR t.start_date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date)
       AND (t.end_date IS NULL OR t.end_date >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date)))
    ORDER BY scope, product_name, minimum_quantity, minimum_amount
  `, [req.user.distId, req.query.active === '1']);
  res.json(rows);
}));

async function lockTierProduct(client, distId, productId, activeOnly) {
  const { rows } = await client.query(`
    SELECT p.id, p.name, ps.satuan_besar, ps.satuan_tengah, ps.satuan_kecil, ps.konv1, ps.konv2
    FROM products p JOIN product_satuan ps ON ps.dist_id=p.dist_id AND ps.kode_product=p.sku
    WHERE p.id=$1 AND p.dist_id=$2 AND ($3::boolean = FALSE OR p.active)
    FOR UPDATE OF p, ps
  `, [productId, distId, activeOnly]);
  if (!rows.length) throw httpError(404, 'Produk tidak ditemukan atau sudah dinonaktifkan.');
  return rows[0];
}

async function saveDiscountTier(req, res, editing) {
  await ensureSchema();
  const id = editing ? req.params.id : crypto.randomUUID();
  if (!validId(id)) throw httpError(400, 'ID strata tidak valid.');
  const scope = req.body?.scope || 'product';
  if (!['product', 'total'].includes(scope)) throw httpError(400, 'Dasar strata tidak valid.');
  const kind = req.body?.discountType || 'percent';
  if (!['percent', 'amount'].includes(kind)) throw httpError(400, 'Jenis diskon tidak valid.');
  const discount = kind === 'percent'
    ? centsToAmount(discountBasisPoints(req.body?.discountValue ?? req.body?.discountPercent))
    : centsToAmount(strictPositiveAmount(req.body?.discountValue, 'Diskon'));
  const percent = kind === 'percent' ? discount : null;
  const amount = kind === 'amount' ? discount : null;
  const productId = req.body?.productId;
  const level = req.body?.unitLevel;
  if (scope === 'product' && !validId(productId)) throw httpError(400, 'Pilih produk yang valid.');
  if (scope === 'product' && !['besar', 'tengah', 'kecil'].includes(level)) throw httpError(400, 'Pilih satuan yang valid.');
  const minimum = scope === 'product'
    ? positiveInteger(req.body?.minimumQuantity, 'Minimum jumlah')
    : centsToAmount(strictPositiveAmount(req.body?.minimumAmount, 'Minimum belanja'));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT kode_dist FROM distributor WHERE kode_dist=$1 FOR NO KEY UPDATE', [req.user.distId]);
    let current = null;
    if (editing) {
      const table = scope === 'product' ? 'product_discount_tiers' : 'total_discount_tiers';
      const result = await client.query(`SELECT *, to_char(start_date, 'YYYY-MM-DD') AS start_text, to_char(end_date, 'YYYY-MM-DD') AS end_text
        FROM ${table} WHERE id=$1 AND dist_id=$2`, [id, req.user.distId]);
      if (!result.rowCount) throw httpError(404, 'Strata diskon tidak ditemukan.');
      current = result.rows[0];
      if (scope === 'product' && current.product_id !== productId.toLowerCase()) throw httpError(400, 'Produk strata tidak dapat diubah.');
    }
    const startDate = validateOptionalDate(req.body?.startDate === undefined ? current?.start_text : req.body.startDate, 'Tanggal mulai');
    const endDate = validateOptionalDate(req.body?.endDate === undefined ? current?.end_text : req.body.endDate, 'Tanggal selesai');
    if (startDate && endDate && startDate > endDate) throw httpError(400, 'Tanggal selesai tidak boleh sebelum tanggal mulai.');
    let result;
    if (scope === 'product') {
      const product = await lockTierProduct(client, req.user.distId, productId, true);
      if (minimum * unitFactor(product, level).factor > MAX_INTEGER) {
        throw httpError(400, 'Minimum jumlah setelah konversi melebihi batas yang didukung.');
      }
      const overlap = await client.query(`SELECT 1 FROM product_discount_tiers
        WHERE dist_id=$1 AND id<>$2 AND product_id=$3 AND unit_level=$4 AND minimum_quantity=$5
          AND ($6::date IS NULL OR end_date IS NULL OR end_date >= $6::date)
          AND ($7::date IS NULL OR start_date IS NULL OR start_date <= $7::date)`,
      [req.user.distId, id, productId, level, minimum, startDate, endDate]);
      if (overlap.rowCount) throw httpError(409, 'Periode strata untuk minimum produk dan satuan ini bertumpang tindih.');
      result = editing
        ? await client.query(`UPDATE product_discount_tiers SET unit_level=$3, minimum_quantity=$4, discount_percent=$5, discount_amount=$6, start_date=$7, end_date=$8
            WHERE id=$1 AND dist_id=$2 RETURNING *`, [id, req.user.distId, level, minimum, percent, amount, startDate, endDate])
        : await client.query(`INSERT INTO product_discount_tiers (id, dist_id, product_id, unit_level, minimum_quantity, discount_percent, discount_amount, start_date, end_date)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`, [id, req.user.distId, productId, level, minimum, percent, amount, startDate, endDate]);
    } else {
      const overlap = await client.query(`SELECT 1 FROM total_discount_tiers
        WHERE dist_id=$1 AND id<>$2 AND minimum_amount=$3
          AND ($4::date IS NULL OR end_date IS NULL OR end_date >= $4::date)
          AND ($5::date IS NULL OR start_date IS NULL OR start_date <= $5::date)`,
      [req.user.distId, id, minimum, startDate, endDate]);
      if (overlap.rowCount) throw httpError(409, 'Periode strata untuk minimum belanja ini bertumpang tindih.');
      result = editing
        ? await client.query(`UPDATE total_discount_tiers SET minimum_amount=$3, discount_percent=$4, discount_amount=$5, start_date=$6, end_date=$7
            WHERE id=$1 AND dist_id=$2 RETURNING *`, [id, req.user.distId, minimum, percent, amount, startDate, endDate])
        : await client.query(`INSERT INTO total_discount_tiers (id, dist_id, minimum_amount, discount_percent, discount_amount, start_date, end_date)
            VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [id, req.user.distId, minimum, percent, amount, startDate, endDate]);
    }
    if (!result.rowCount) throw httpError(404, 'Strata diskon tidak ditemukan.');
    await client.query('COMMIT');
    res.status(editing ? 200 : 201).json(result.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function validateOptionalDate(value, label) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) {
    throw httpError(400, `${label} tidak valid.`);
  }
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw httpError(400, `${label} tidak valid.`);
  }
  return value;
}

function strictPositiveAmount(value, label) {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(text)) throw httpError(400, `${label} harus lebih dari 0 dan maksimal dua desimal.`);
  const cents = toCents(text, label, false);
  if (cents < 1) throw httpError(400, `${label} harus lebih dari 0.`);
  return cents;
}

app.post('/api/discount-tiers', requireAdmin, asyncRoute((req, res) => saveDiscountTier(req, res, false)));
app.put('/api/discount-tiers/:id', requireAdmin, asyncRoute((req, res) => saveDiscountTier(req, res, true)));

app.delete('/api/discount-tiers/:id', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID strata tidak valid.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query('SELECT product_id FROM product_discount_tiers WHERE id=$1 AND dist_id=$2', [req.params.id, req.user.distId]);
    if (!current.rowCount) {
      const total = await client.query('DELETE FROM total_discount_tiers WHERE id=$1 AND dist_id=$2', [req.params.id, req.user.distId]);
      if (!total.rowCount) throw httpError(404, 'Strata diskon tidak ditemukan.');
      await client.query('COMMIT');
      return res.sendStatus(204);
    }
    await lockTierProduct(client, req.user.distId, current.rows[0].product_id, false);
    const result = await client.query('DELETE FROM product_discount_tiers WHERE id=$1 AND dist_id=$2', [req.params.id, req.user.distId]);
    if (!result.rowCount) throw httpError(404, 'Strata diskon tidak ditemukan.');
    await client.query('COMMIT');
    res.sendStatus(204);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/salesmen/export', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`SELECT code, name, phone, address, license_number,
      to_char(license_expires, 'YYYY-MM-DD') AS license_expires, active,
      password_hash IS NOT NULL AS login_enabled
    FROM salesmen WHERE dist_id=$1 ORDER BY active DESC, name, code`, [req.user.distId]);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'WS Distribusi';
  const sheet = workbook.addWorksheet('Salesman');
  sheet.addRow(['Kode', 'Nama', 'Telepon', 'Alamat', 'Nomor SIM', 'Berlaku SIM', 'Status', 'Akun Android']);
  rows.forEach((row) => sheet.addRow([
    row.code, row.name, row.phone, row.address || '', row.license_number || '',
    row.license_expires || '', row.active ? 'Aktif' : 'Nonaktif',
    row.login_enabled ? 'Siap login' : 'Belum diatur'
  ]));
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7F2EB' } };
  sheet.getRow(1).alignment = { horizontal: 'center' };
  sheet.columns.forEach((column) => { column.width = 22; });
  sheet.autoFilter = { from: 'A1', to: 'H1' };
  await sendXlsx(res, workbook, 'data-salesman.xlsx');
}));

app.get('/api/salesmen', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`SELECT id, code, name, phone, address, license_number,
      to_char(license_expires, 'YYYY-MM-DD') AS license_expires, image_url, active,
      password_hash IS NOT NULL AS login_enabled
    FROM salesmen WHERE dist_id=$1 ORDER BY active DESC, name, code`, [req.user.distId]);
  res.json(rows);
}));

app.get('/api/salesmen/new-code', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = `SLM-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const { rowCount } = await pool.query('SELECT 1 FROM salesmen WHERE dist_id=$1 AND code=$2', [req.user.distId, code]);
    if (!rowCount) {
      res.set('Cache-Control', 'no-store');
      return res.json({ code });
    }
  }
  throw httpError(503, 'Kode salesman tidak dapat dibuat. Silakan coba lagi.');
}));

app.post('/api/salesmen', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const salesman = validateMobileWorker(req.body, 'salesman');
  const passwordHash = await bcrypt.hash(validatePassword(req.body?.password), 12);
  const requestedCode = req.body?.code;
  if (requestedCode !== undefined && (typeof requestedCode !== 'string' || !/^SLM-[0-9A-F]{12}$/.test(requestedCode))) {
    throw httpError(400, 'Kode salesman tidak valid.');
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = requestedCode || `SLM-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const { rows } = await pool.query(`INSERT INTO salesmen
      (id, dist_id, code, name, phone, address, license_number, license_expires, image_url, password_hash)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (dist_id, code) DO NOTHING RETURNING id, code`,
    [crypto.randomUUID(), req.user.distId, code, salesman.name, salesman.phone, salesman.address,
      salesman.licenseNumber, salesman.licenseExpires, req.body?.imageUrl || null, passwordHash]);
    if (rows.length) return res.status(201).json(rows[0]);
    if (requestedCode) throw httpError(409, 'Kode salesman sudah digunakan. Buka kembali formulir untuk mendapatkan kode baru.');
  }
  throw httpError(503, 'Kode salesman tidak dapat dibuat. Silakan coba lagi.');
}));

app.put('/api/salesmen/:id', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID salesman tidak valid.');
  const salesman = validateMobileWorker(req.body, 'salesman');
  const passwordHash = req.body?.password ? await bcrypt.hash(validatePassword(req.body.password), 12) : null;
  const { rows } = await pool.query(`UPDATE salesmen SET name=$3, phone=$4, address=$5, license_number=$6, license_expires=$7,
      image_url=CASE WHEN $8::boolean THEN $9 ELSE image_url END,
      password_hash=COALESCE($10, password_hash)
    WHERE id=$1 AND dist_id=$2 RETURNING id, code`,
  [req.params.id, req.user.distId, salesman.name, salesman.phone, salesman.address, salesman.licenseNumber,
    salesman.licenseExpires, req.body?.imageUrl !== undefined, req.body?.imageUrl || null, passwordHash]);
  if (!rows.length) throw httpError(404, 'Salesman tidak ditemukan.');
  res.json(rows[0]);
}));

app.delete('/api/salesmen/:id', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID salesman tidak valid.');
  const { rowCount } = await pool.query('UPDATE salesmen SET active=FALSE WHERE id=$1 AND dist_id=$2 AND active', [req.params.id, req.user.distId]);
  if (!rowCount) throw httpError(404, 'Salesman tidak ditemukan atau sudah dinonaktifkan.');
  res.sendStatus(204);
}));

const routeDayNames = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];

function validateWorkbookZip(buffer) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: true }, (error, zip) => {
      if (error) return reject(httpError(400, 'File Excel tidak dapat dibaca.'));
      let total = 0;
      let count = 0;
      const names = new Set();
      const fail = () => {
        zip.close();
        reject(httpError(400, 'File Excel tidak valid atau isi file terlalu besar.'));
      };
      zip.on('error', fail);
      zip.on('end', resolve);
      zip.on('entry', (entry) => {
        count++;
        total += entry.uncompressedSize;
        if (count > 200 || total > 20 * 1024 * 1024 || entry.uncompressedSize > 10 * 1024 * 1024 || names.has(entry.fileName)) return fail();
        names.add(entry.fileName);
        if (/\/$/.test(entry.fileName)) return zip.readEntry();
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError) return fail();
          stream.on('error', fail);
          stream.on('end', () => zip.readEntry());
          stream.resume();
        });
      });
      zip.readEntry();
    });
  });
}

function validateRouteMapping(entry) {
  if (!validId(entry?.customerId)) throw httpError(400, 'Customer tidak valid.');
  if (!validId(entry?.salesmanId)) throw httpError(400, 'Salesman tidak valid.');
  if (!Array.isArray(entry.weekdays) || !entry.weekdays.length ||
      entry.weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7) ||
      new Set(entry.weekdays).size !== entry.weekdays.length) {
    throw httpError(400, 'Pilih setidaknya satu hari kunjungan yang valid.');
  }
  return { customerId: entry.customerId, salesmanId: entry.salesmanId, weekdays: [...entry.weekdays].sort() };
}

async function saveRouteMappings(distId, entries, mode) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const entry of [...entries].sort((a, b) => a.customerId.localeCompare(b.customerId))) {
      const customer = await client.query('SELECT id FROM customers WHERE dist_id=$1 AND id=$2 FOR KEY SHARE', [distId, entry.customerId]);
      if (!customer.rowCount) throw httpError(400, 'Customer tidak ditemukan pada distributor ini.');
      const salesman = await client.query('SELECT id FROM salesmen WHERE dist_id=$1 AND id=$2 AND active FOR SHARE', [distId, entry.salesmanId]);
      if (!salesman.rowCount) throw httpError(400, 'Salesman tidak ditemukan atau tidak aktif.');
      if (mode === 'edit') {
        const result = await client.query(`UPDATE salesman_route_mappings SET salesman_id=$3, weekdays=$4
          WHERE dist_id=$1 AND customer_id=$2 RETURNING id`, [distId, entry.customerId, entry.salesmanId, entry.weekdays]);
        if (!result.rowCount) throw httpError(404, 'Mapping tidak ditemukan.');
      } else {
        const result = await client.query(`INSERT INTO salesman_route_mappings (id, dist_id, customer_id, salesman_id, weekdays)
          VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT (dist_id, customer_id) ${mode === 'import'
            ? 'DO UPDATE SET salesman_id=EXCLUDED.salesman_id, weekdays=EXCLUDED.weekdays'
            : 'DO NOTHING'} RETURNING id`,
        [crypto.randomUUID(), distId, entry.customerId, entry.salesmanId, entry.weekdays]);
        if (!result.rowCount) throw httpError(409, 'Customer sudah memiliki mapping. Gunakan Edit untuk mengubahnya.');
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

app.get('/api/route-mappings', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`SELECT m.id, m.customer_id, m.salesman_id, m.weekdays,
      c.name AS customer_name, c.phone AS customer_phone, c.address AS customer_address,
      s.name AS salesman_name, s.code AS salesman_code, s.active AS salesman_active
    FROM salesman_route_mappings m
    JOIN customers c ON c.dist_id=m.dist_id AND c.id=m.customer_id
    JOIN salesmen s ON s.dist_id=m.dist_id AND s.id=m.salesman_id
    WHERE m.dist_id=$1 ORDER BY c.name, c.id`, [req.user.distId]);
  res.json(rows);
}));

app.get('/api/route-mappings/template', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const [customers, salesmen] = await Promise.all([
    pool.query(`SELECT c.id, c.name, c.phone, s.code, m.weekdays FROM customers c
      LEFT JOIN salesman_route_mappings m ON m.dist_id=c.dist_id AND m.customer_id=c.id
      LEFT JOIN salesmen s ON s.dist_id=m.dist_id AND s.id=m.salesman_id
      WHERE c.dist_id=$1 ORDER BY c.name, c.id`, [req.user.distId]),
    pool.query('SELECT code, name FROM salesmen WHERE dist_id=$1 AND active ORDER BY name, code', [req.user.distId])
  ]);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Mapping');
  sheet.addRow(['customer_id', 'customer', 'telepon', 'kode_salesman', 'hari']);
  for (const customer of customers.rows) {
    sheet.addRow([customer.id, customer.name, customer.phone || '', customer.code || '',
      customer.weekdays ? customer.weekdays.map((day) => routeDayNames[day - 1]).join(', ') : '']);
  }
  sheet.columns.forEach((column) => { column.width = 25; });
  const reference = workbook.addWorksheet('Salesman aktif');
  reference.addRow(['kode_salesman', 'nama']);
  salesmen.rows.forEach((salesman) => reference.addRow([salesman.code, salesman.name]));
  reference.columns.forEach((column) => { column.width = 28; });
  const buffer = await workbook.xlsx.writeBuffer();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="template-register-rute.xlsx"');
  res.send(Buffer.from(buffer));
}));

async function readImportWorkbook(encoded) {
  if (typeof encoded !== 'string' || encoded.length > 2 * 1024 * 1024 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw httpError(400, 'File Excel tidak valid atau terlalu besar (maksimal 1,5 MB).');
  const buffer = Buffer.from(encoded, 'base64');
  if (buffer.toString('base64') !== encoded || buffer.length < 4 || buffer.readUInt32LE(0) !== 0x04034b50) {
    throw httpError(400, 'File harus berupa Excel .xlsx yang valid.');
  }
  await validateWorkbookZip(buffer);
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch {
    throw httpError(400, 'File Excel tidak dapat dibaca.');
  }
  return workbook;
}

const masterImports = {
  products: {
    title: 'Product',
    headers: ['SKU','Nama Produk','Kategori','Nama Supplier','Satuan Besar','Satuan Tengah','Satuan Kecil',
      'Konv. 1','Konv. 2','Modal / Satuan Kecil','Harga / Satuan Kecil','Batas Stok Minimum'],
    textColumns: [1,2,3,4,5,6,7],
    instructions: 'Nama Produk dan ketiga satuan wajib. SKU kosong dibuat otomatis. Konversi kosong = 1, modal/harga kosong = 0, batas stok kosong = 5. Stok awal selalu nol. Nama Supplier opsional, harus cocok dengan satu supplier distributor ini.'
  },
  customers: {
    title: 'Customer',
    headers: ['Nama Customer','Telepon','Alamat','Latitude','Longitude'],
    textColumns: [1,2,3],
    instructions: 'Nama Customer wajib. Telepon wajib berformat teks agar angka nol awal tetap utuh. Koordinat opsional, tetapi latitude dan longitude harus diisi bersama. Penugasan salesman diatur terpisah melalui Register Rute.'
  },
  suppliers: {
    title: 'Supplier',
    headers: ['Nama Supplier','Nama Kontak','Telepon','Alamat'],
    textColumns: [1,2,3,4],
    instructions: 'Nama Supplier wajib. Kolom lain opsional. Telepon wajib berformat teks agar angka nol awal tetap utuh.'
  }
};

for (const [resource, config] of Object.entries(masterImports)) {
  app.get(`/api/${resource}/import-template`, requireAdmin, asyncRoute(async (req, res) => {
    await ensureSchema();
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'WS Distribusi';
    const sheet = workbook.addWorksheet(config.title);
    sheet.addRow(config.headers);
    sheet.views = [{ state:'frozen', ySplit:1 }];
    sheet.getRow(1).font = { bold:true };
    sheet.columns.forEach(column => { column.width = 25; });
    config.textColumns.forEach(column => { sheet.getColumn(column).numFmt = '@'; });
    const instructions = workbook.addWorksheet('Petunjuk');
    instructions.addRow(['Petunjuk import']);
    instructions.addRow([config.instructions]);
    instructions.addRow([resource === 'customers'
      ? 'Hanya menambah data Customer. Nama Customer boleh sama dan baris duplikat tetap diimport. Baris tidak valid akan membatalkan seluruh file. Tidak ada data lama yang ditimpa.'
      : 'Hanya menambah data. Duplikat SKU atau nama Product, serta nama Supplier (abaikan kapital dan spasi tepi) menolak seluruh file, termasuk data arsip. Tidak ada data lama yang ditimpa.']);
    instructions.addRow(['Isi hanya sheet data dengan urutan/judul kolom yang tetap. Maksimal 2000 baris, file .xlsx maksimal 1,5 MB. Gunakan angka polos, bukan rumus. Seluruh file batal jika ada baris yang tidak valid.']);
    instructions.getColumn(1).width = 110;
    instructions.getColumn(1).alignment = { wrapText:true, vertical:'top' };
    for (let number = 2; number <= 4; number++) instructions.getRow(number).height = 65;
    if (resource === 'products') {
      const { rows } = await pool.query('SELECT name FROM suppliers WHERE dist_id=$1 ORDER BY name', [req.user.distId]);
      const reference = workbook.addWorksheet('Supplier');
      reference.addRow(['Nama Supplier']);
      rows.forEach(row=>reference.addRow([row.name]));
      reference.getColumn(1).width=40;
    }
    await sendXlsx(res, workbook, `template-import-${config.title.toLowerCase()}.xlsx`);
  }));
  app.post(`/api/${resource}/import`, requireAdmin, asyncRoute(async (req, res) => {
    await ensureSchema();
    const workbook = await readImportWorkbook(req.body?.file);
    const sheet = workbook.getWorksheet(config.title);
    if (!sheet || sheet.rowCount > 2001 || sheet.columnCount !== config.headers.length ||
        config.headers.some((header,index)=>sheet.getRow(1).getCell(index+1).value !== header)) {
      throw httpError(400, `Gunakan template import ${config.title}, maksimal 2000 baris tanpa mengubah kolom.`);
    }
    const entries = [];
    for (let number=2; number<=sheet.rowCount; number++) {
      const values = config.headers.map((_,index)=>sheet.getRow(number).getCell(index+1).value);
      if (values.every(value=>value == null || (typeof value === 'string' && !value.trim()))) continue;
      if (values.some(value=>value != null && typeof value !== 'string' && (typeof value !== 'number' || !Number.isFinite(value)))) {
        throw httpError(400, `Baris ${number}: isi nilai polos, bukan rumus, tautan, atau objek Excel.`);
      }
      if (config.textColumns.some(column=>values[column-1] != null && typeof values[column-1] !== 'string')) {
        throw httpError(400, `Baris ${number}: kolom nama, kode, telepon, alamat, dan satuan harus berformat teks.`);
      }
      const cells = values.map(value=>typeof value === 'string' ? value.trim() : value ?? '');
      entries.push({ number,cells });
    }
    if (!entries.length) throw httpError(400, 'Tidak ada data yang diisi dalam file.');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const suppliers = resource === 'products' ? (await client.query('SELECT id,name FROM suppliers WHERE dist_id=$1 FOR SHARE', [req.user.distId])).rows : [];
      // Include ordinary CRUD writes in duplicate protection; imports remain all-or-nothing.
      await client.query(`LOCK TABLE ${resource} IN SHARE ROW EXCLUSIVE MODE`);
      const existing = (await client.query(`SELECT name${resource === 'products' ? ',sku' : ''} FROM ${resource} WHERE dist_id=$1`, [req.user.distId])).rows;
      const names = new Set(existing.map(row=>row.name.trim().toLowerCase()));
      const skus = new Set(existing.map(row=>row.sku?.trim().toUpperCase()).filter(Boolean));
      for (const { number,cells } of entries) {
        try {
          const name = resource === 'products' ? cells[1] : cells[0];
          const nameKey = validateText(name, 'Nama', 200).toLowerCase();
          if (resource !== 'customers') {
            if (names.has(nameKey)) throw httpError(409, 'Nama sudah ada atau duplikat dalam file.');
            names.add(nameKey);
          }
          if (resource === 'products') {
            const sku = cells[0];
            if (sku && skus.has(sku.toUpperCase())) throw httpError(409, 'SKU sudah ada atau duplikat dalam file.');
            if (sku) skus.add(sku.toUpperCase());
            const matches = suppliers.filter(row=>row.name.trim().toLowerCase() === cells[3].toLowerCase());
            if (cells[3] && matches.length !== 1) throw httpError(400, 'Nama Supplier harus cocok dengan satu supplier distributor ini.');
            const data = newProductInput({
              sku,name,category:cells[2],supplierId:cells[3] ? matches[0].id : null,
              satuanBesar:cells[4],satuanTengah:cells[5],satuanKecil:cells[6],
              konv1:cells[7] === '' ? 1 : cells[7],konv2:cells[8] === '' ? 1 : cells[8],
              cost:cells[9] === '' ? 0 : cells[9],price:cells[10] === '' ? 0 : cells[10],
              reorderLevel:cells[11] === '' ? 5 : cells[11]
            });
            await insertProduct(client, req.user.distId, data);
          } else if (resource === 'customers') {
            await createCustomer(req.user.distId, { name,phone:cells[1],address:cells[2],latitude:cells[3],longitude:cells[4] }, client);
          } else {
            const data = validateDirectoryInput({ name,contactName:cells[1],phone:cells[2],address:cells[3] });
            await client.query('INSERT INTO suppliers(id,dist_id,name,contact_name,phone,address) VALUES($1,$2,$3,$4,$5,$6)',
              [crypto.randomUUID(),req.user.distId,data.name,data.contactName || null,data.phone || null,data.address || null]);
          }
        } catch (error) {
          if (error.status === 400 || error.status === 409) throw httpError(error.status, `Baris ${number}: ${error.message} Seluruh import dibatalkan.`);
          throw error;
        }
      }
      await client.query('COMMIT');
      res.status(201).json({ count:entries.length });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }));
}

app.post('/api/route-mappings/import', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const workbook = await readImportWorkbook(req.body?.file);
  const sheet = workbook.getWorksheet('Mapping');
  if (!sheet || sheet.rowCount > 2001 ||
      ['customer_id', 'customer', 'telepon', 'kode_salesman', 'hari'].some((name, index) => sheet.getRow(1).getCell(index + 1).value !== name)) {
    throw httpError(400, 'Gunakan template Register Rute; maksimal 2000 baris customer.');
  }
  const { rows: salesmen } = await pool.query('SELECT id, code FROM salesmen WHERE dist_id=$1 AND active', [req.user.distId]);
  const salesmenByCode = new Map();
  for (const salesman of salesmen) {
    const code = salesman.code.toUpperCase();
    salesmenByCode.set(code, salesmenByCode.has(code) ? null : salesman.id);
  }
  const seen = new Set();
  const entries = [];
  for (let number = 2; number <= sheet.rowCount; number++) {
    const row = sheet.getRow(number);
    const values = [1, 4, 5].map((column) => row.getCell(column).value);
    if (values.some((value) => value != null && typeof value !== 'string')) throw httpError(400, `Baris ${number}: nilai harus berupa teks, bukan rumus.`);
    const [customerId, code, dayText] = values.map((value) => (value || '').trim());
    if (!customerId && !code && !dayText) continue;
    if (!code && !dayText) continue;
    const salesmanId = salesmenByCode.get(code.toUpperCase());
    const weekdays = dayText.split(',').map((day) => routeDayNames.findIndex((name) => name.toLowerCase() === day.trim().toLowerCase()) + 1);
    if (!salesmanId || !validId(customerId) || !weekdays.length || weekdays.includes(0) || new Set(weekdays).size !== weekdays.length) {
      throw httpError(400, `Baris ${number}: periksa ID customer, kode salesman aktif, dan hari (pisahkan dengan koma).`);
    }
    if (seen.has(customerId.toLowerCase())) throw httpError(400, `Baris ${number}: customer tercantum lebih dari sekali.`);
    seen.add(customerId.toLowerCase());
    entries.push(validateRouteMapping({ customerId, salesmanId, weekdays }));
  }
  if (!entries.length) throw httpError(400, 'Tidak ada mapping yang diisi dalam file.');
  await saveRouteMappings(req.user.distId, entries, 'import');
  res.json({ count: entries.length });
}));

app.post('/api/route-mappings', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  await saveRouteMappings(req.user.distId, [validateRouteMapping(req.body)], 'create');
  res.status(201).json({ message: 'Mapping berhasil disimpan.' });
}));

app.put('/api/route-mappings/:customerId', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  await saveRouteMappings(req.user.distId, [validateRouteMapping({ ...req.body, customerId: req.params.customerId })], 'edit');
  res.json({ message: 'Mapping berhasil diubah.' });
}));

app.delete('/api/route-mappings/:customerId', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.customerId)) throw httpError(400, 'Customer tidak valid.');
  const result = await pool.query('DELETE FROM salesman_route_mappings WHERE dist_id=$1 AND customer_id=$2', [req.user.distId, req.params.customerId]);
  if (!result.rowCount) throw httpError(404, 'Mapping tidak ditemukan.');
  res.sendStatus(204);
}));

app.get('/api/salesman-routes', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const visitDate = validateOptionalDate(req.query.date, 'Tanggal rute');
  if (!visitDate) throw httpError(400, 'Tanggal rute wajib diisi.');
  const { rows } = await pool.query(`
    SELECT r.id, r.visit_date, r.salesman_id, s.code AS salesman_code, s.name AS salesman_name,
      r.customer_id, c.name AS customer_name, c.phone AS customer_phone, c.address AS customer_address
      , 'manual' AS source
    FROM salesman_visit_routes r
    JOIN salesmen s ON s.id=r.salesman_id AND s.dist_id=r.dist_id
    JOIN customers c ON c.id=r.customer_id AND c.dist_id=r.dist_id
    WHERE r.dist_id=$1 AND r.visit_date=$2
    UNION ALL
    SELECT m.id, $2::date, m.salesman_id, s.code, s.name, m.customer_id, c.name, c.phone, c.address, 'mapping'
    FROM salesman_route_mappings m
    JOIN salesmen s ON s.id=m.salesman_id AND s.dist_id=m.dist_id AND s.active
    JOIN customers c ON c.id=m.customer_id AND c.dist_id=m.dist_id
    WHERE m.dist_id=$1 AND EXTRACT(ISODOW FROM $2::date)::smallint=ANY(m.weekdays)
      AND NOT EXISTS (SELECT 1 FROM salesman_visit_routes r WHERE r.dist_id=m.dist_id
        AND r.salesman_id=m.salesman_id AND r.customer_id=m.customer_id AND r.visit_date=$2::date)
    ORDER BY salesman_name, customer_name, id
  `, [req.user.distId, visitDate]);
  res.json(rows);
}));

app.post('/api/salesman-routes', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const salesmanId = req.body?.salesmanId;
  const customerId = req.body?.customerId;
  const visitDate = validateOptionalDate(req.body?.visitDate, 'Tanggal rute');
  if (!validId(salesmanId)) throw httpError(400, 'Salesman tidak valid.');
  if (!validId(customerId)) throw httpError(400, 'Customer tidak valid.');
  if (!visitDate) throw httpError(400, 'Tanggal rute wajib diisi.');

  const salesman = await pool.query(
    'SELECT 1 FROM salesmen WHERE id=$1 AND dist_id=$2 AND active',
    [salesmanId, req.user.distId]
  );
  if (!salesman.rowCount) throw httpError(400, 'Salesman tidak ditemukan atau tidak aktif.');
  const customer = await pool.query(
    'SELECT 1 FROM customers WHERE id=$1 AND dist_id=$2',
    [customerId, req.user.distId]
  );
  if (!customer.rowCount) throw httpError(400, 'Customer tidak ditemukan.');
  const { rows } = await pool.query(`
    INSERT INTO salesman_visit_routes (id, dist_id, salesman_id, customer_id, visit_date)
    VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (dist_id, salesman_id, customer_id, visit_date) DO NOTHING
    RETURNING id, visit_date, salesman_id, customer_id
  `, [crypto.randomUUID(), req.user.distId, salesmanId, customerId, visitDate]);
  if (!rows.length) throw httpError(409, 'Customer sudah ada di rute salesman pada tanggal tersebut.');
  res.status(201).json(rows[0]);
}));

app.delete('/api/salesman-routes/:id', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'Rute kunjungan tidak valid.');
  const { rowCount } = await pool.query(
    'DELETE FROM salesman_visit_routes WHERE id=$1 AND dist_id=$2',
    [req.params.id, req.user.distId]
  );
  if (!rowCount) throw httpError(404, 'Rute kunjungan tidak ditemukan.');
  res.sendStatus(204);
}));

function validateMobileWorker(body, label) {
  if (body?.address != null && typeof body.address !== 'string') throw httpError(400, 'Alamat tidak valid.');
  validateImage(body?.imageUrl, label);
  return {
    name: validateText(body?.name, `Nama ${label}`, 200),
    phone: validateText(body?.phone, 'Nomor telepon', 32),
    address: validateText(body?.address || '', 'Alamat', 500, false) || null,
    licenseNumber: validateText(body?.licenseNumber, 'Nomor SIM', 64),
    licenseExpires: validateOptionalDate(body?.licenseExpires, 'Masa berlaku SIM')
  };
}

app.get('/api/drivers/export', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`SELECT code, name, phone, address, license_number,
      to_char(license_expires, 'YYYY-MM-DD') AS license_expires, active,
      password_hash IS NOT NULL AS login_enabled
    FROM drivers WHERE dist_id=$1 ORDER BY active DESC, name, code`, [req.user.distId]);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'WS Distribusi';
  const sheet = workbook.addWorksheet('Driver');
  sheet.addRow(['Kode', 'Nama', 'Telepon', 'Alamat', 'Nomor SIM', 'Berlaku SIM', 'Status', 'Akun Android']);
  rows.forEach((row) => sheet.addRow([
    row.code, row.name, row.phone, row.address || '', row.license_number || '',
    row.license_expires || '', row.active ? 'Aktif' : 'Nonaktif',
    row.login_enabled ? 'Siap login' : 'Belum diatur'
  ]));
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7F2EB' } };
  sheet.getRow(1).alignment = { horizontal: 'center' };
  sheet.columns.forEach((column) => { column.width = 22; });
  sheet.autoFilter = { from: 'A1', to: 'H1' };
  await sendXlsx(res, workbook, 'data-driver.xlsx');
}));

app.get('/api/drivers', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`SELECT id, code, name, phone, address, license_number,
      to_char(license_expires, 'YYYY-MM-DD') AS license_expires, image_url, active,
      password_hash IS NOT NULL AS login_enabled
    FROM drivers WHERE dist_id=$1 ORDER BY active DESC, name, code`, [req.user.distId]);
  res.json(rows);
}));

app.get('/api/drivers/new-code', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = `DRV-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const { rowCount } = await pool.query('SELECT 1 FROM drivers WHERE dist_id=$1 AND code=$2', [req.user.distId, code]);
    if (!rowCount) {
      res.set('Cache-Control', 'no-store');
      return res.json({ code });
    }
  }
  throw httpError(503, 'Kode driver tidak dapat dibuat. Silakan coba lagi.');
}));

app.post('/api/drivers', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const driver = validateMobileWorker(req.body, 'driver');
  const password = validatePassword(req.body?.password);
  const passwordHash = await bcrypt.hash(password, 12);
  const requestedCode = req.body?.code;
  if (requestedCode !== undefined && (typeof requestedCode !== 'string' || !/^DRV-[0-9A-F]{12}$/.test(requestedCode))) {
    throw httpError(400, 'Kode driver tidak valid.');
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = requestedCode || `DRV-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const { rows } = await pool.query(`INSERT INTO drivers
      (id, dist_id, code, name, phone, address, license_number, license_expires, image_url, password_hash)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (dist_id, code) DO NOTHING RETURNING id, code`,
    [crypto.randomUUID(), req.user.distId, code, driver.name, driver.phone, driver.address, driver.licenseNumber, driver.licenseExpires, req.body?.imageUrl || null, passwordHash]);
    if (rows.length) return res.status(201).json(rows[0]);
    if (requestedCode) throw httpError(409, 'Kode driver sudah digunakan. Buka kembali formulir untuk mendapatkan kode baru.');
  }
  throw httpError(503, 'Kode driver tidak dapat dibuat. Silakan coba lagi.');
}));

app.put('/api/drivers/:id', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID driver tidak valid.');
  const driver = validateMobileWorker(req.body, 'driver');
  const passwordHash = req.body?.password ? await bcrypt.hash(validatePassword(req.body.password), 12) : null;
  const { rows } = await pool.query(`UPDATE drivers SET name=$3, phone=$4, address=$5, license_number=$6, license_expires=$7,
      image_url=CASE WHEN $8::boolean THEN $9 ELSE image_url END,
      password_hash=COALESCE($10, password_hash)
    WHERE id=$1 AND dist_id=$2 RETURNING id, code`,
  [req.params.id, req.user.distId, driver.name, driver.phone, driver.address, driver.licenseNumber,
    driver.licenseExpires, req.body?.imageUrl !== undefined, req.body?.imageUrl || null, passwordHash]);
  if (!rows.length) throw httpError(404, 'Driver tidak ditemukan.');
  res.json(rows[0]);
}));

app.delete('/api/drivers/:id', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID driver tidak valid.');
  const { rowCount } = await pool.query('UPDATE drivers SET active=FALSE WHERE id=$1 AND dist_id=$2 AND active', [req.params.id, req.user.distId]);
  if (!rowCount) throw httpError(404, 'Driver tidak ditemukan atau sudah dinonaktifkan.');
  res.sendStatus(204);
}));

app.get('/api/deliveries/available-sales', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`
    SELECT s.id, s.invoice_number, s.created_at, COALESCE(c.name, 'Customer umum') AS customer_name,
      c.address AS customer_address
    FROM sales s LEFT JOIN customers c ON c.id=s.customer_id AND c.dist_id=s.dist_id
    WHERE s.dist_id=$1
      AND NOT EXISTS (SELECT 1 FROM delivery_sales ds WHERE ds.dist_id=s.dist_id AND ds.sale_id=s.id AND ds.active)
      AND NOT EXISTS (SELECT 1 FROM sales_returns sr WHERE sr.dist_id=s.dist_id AND sr.sale_id=s.id)
    ORDER BY s.created_at DESC, s.id`, [req.user.distId]);
  res.json(rows);
}));

async function listDeliveries(distId, driverId = null) {
  const { rows } = await pool.query(`
    SELECT d.id, d.reference, d.status, d.created_at, d.updated_at, dr.code AS driver_code, dr.name AS driver_name,
      COALESCE((SELECT json_agg(json_build_object(
        'id', s.id, 'invoice_number', s.invoice_number, 'customer_name', COALESCE(c.name, 'Customer umum'),
        'customer_address', c.address, 'latitude', c.latitude, 'longitude', c.longitude,
        'has_return', EXISTS (SELECT 1 FROM sales_returns sr WHERE sr.dist_id=s.dist_id AND sr.sale_id=s.id),
        'items', (SELECT COALESCE(json_agg(json_build_object('name', si.product_name, 'quantity', si.quantity,
          'returned_quantity', si.returned_quantity, 'unit', si.uom_label) ORDER BY si.product_name, si.id), '[]'::json)
          FROM sale_items si WHERE si.dist_id=s.dist_id AND si.sale_id=s.id)
      ) ORDER BY s.created_at, s.id)
      FROM delivery_sales ds JOIN sales s ON s.id=ds.sale_id AND s.dist_id=ds.dist_id
      LEFT JOIN customers c ON c.id=s.customer_id AND c.dist_id=s.dist_id
      WHERE ds.delivery_id=d.id AND ds.dist_id=d.dist_id), '[]'::json) AS sales
    FROM deliveries d JOIN drivers dr ON dr.id=d.driver_id AND dr.dist_id=d.dist_id
    WHERE d.dist_id=$1 AND ($2::uuid IS NULL OR d.driver_id=$2)
    ORDER BY d.created_at DESC, d.id`, [distId, driverId]);
  return rows;
}

app.get('/api/deliveries', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  res.json(await listDeliveries(req.user.distId));
}));

app.get('/api/driver/deliveries', requireDriver, requireDriverOnDuty, asyncRoute(async (req, res) => {
  await ensureSchema();
  res.json(await listDeliveries(req.user.distId, req.user.driverId));
}));

app.route('/api/driver/deliveries/:id/status').patch(requireDriver, requireDriverOnDuty, asyncRoute(updateDriverDeliveryStatus))
  .post(requireDriver, requireDriverOnDuty, asyncRoute(updateDriverDeliveryStatus));

async function updateDriverDeliveryStatus(req, res) {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID pengiriman tidak valid.');
  const status = req.body?.status;
  if (!['shipped', 'completed'].includes(status)) throw httpError(400, 'Perubahan status pengiriman tidak diizinkan.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const delivery = await client.query(
      'SELECT status FROM deliveries WHERE id=$1 AND dist_id=$2 AND driver_id=$3 FOR UPDATE',
      [req.params.id, req.user.distId, req.user.driverId]
    );
    if (!delivery.rowCount) throw httpError(404, 'Pengiriman tidak ditemukan.');
    const previous = delivery.rows[0].status;
    if (!((previous === 'prepared' && status === 'shipped') || (previous === 'shipped' && status === 'completed'))) {
      throw httpError(409, 'Perubahan status pengiriman tidak diizinkan. Muat ulang halaman.');
    }
    if (status === 'shipped') {
      await client.query(`SELECT s.id FROM sales s JOIN delivery_sales ds ON ds.sale_id=s.id AND ds.dist_id=s.dist_id
        WHERE ds.delivery_id=$1 AND ds.dist_id=$2 ORDER BY s.id FOR UPDATE OF s`, [req.params.id, req.user.distId]);
      const returns = await client.query(`SELECT 1 FROM delivery_sales ds JOIN sales_returns sr ON sr.sale_id=ds.sale_id AND sr.dist_id=ds.dist_id
        WHERE ds.delivery_id=$1 AND ds.dist_id=$2 LIMIT 1`, [req.params.id, req.user.distId]);
      if (returns.rowCount) throw httpError(409, 'Ada penjualan yang sudah diretur. Hubungi administrator.');
    }
    await client.query('UPDATE deliveries SET status=$3, updated_at=NOW() WHERE id=$1 AND dist_id=$2',
      [req.params.id, req.user.distId, status]);
    await client.query('COMMIT');
    res.json({ id: req.params.id, status });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

app.post('/api/deliveries', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { driverId, saleIds } = req.body || {};
  if (!validId(driverId)) throw httpError(400, 'Pilih driver yang valid.');
  if (!Array.isArray(saleIds) || !saleIds.length || saleIds.some((id) => !validId(id)) || new Set(saleIds).size !== saleIds.length) {
    throw httpError(400, 'Pilih setidaknya satu penjualan yang valid tanpa duplikat.');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const driver = await client.query('SELECT id FROM drivers WHERE id=$1 AND dist_id=$2 AND active FOR SHARE', [driverId, req.user.distId]);
    if (!driver.rowCount) throw httpError(400, 'Driver tidak ditemukan atau tidak aktif.');
    const sales = await client.query('SELECT id FROM sales WHERE dist_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE', [req.user.distId, saleIds]);
    if (sales.rowCount !== saleIds.length) throw httpError(400, 'Penjualan tidak ditemukan.');
    const unavailable = await client.query(`
      SELECT s.id FROM sales s WHERE s.dist_id=$1 AND s.id=ANY($2::uuid[])
        AND (EXISTS (SELECT 1 FROM delivery_sales ds WHERE ds.dist_id=s.dist_id AND ds.sale_id=s.id AND ds.active)
          OR EXISTS (SELECT 1 FROM sales_returns sr WHERE sr.dist_id=s.dist_id AND sr.sale_id=s.id))`, [req.user.distId, saleIds]);
    if (unavailable.rowCount) throw httpError(409, 'Penjualan sudah digunakan dalam pengiriman atau sudah diretur. Muat ulang daftar.');
    const id = crypto.randomUUID();
    const reference = `KRM-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    await client.query('INSERT INTO deliveries (id, dist_id, reference, driver_id) VALUES ($1,$2,$3,$4)', [id, req.user.distId, reference, driverId]);
    for (const saleId of saleIds) {
      await client.query('INSERT INTO delivery_sales (dist_id, delivery_id, sale_id) VALUES ($1,$2,$3)', [req.user.distId, id, saleId]);
    }
    await client.query('COMMIT');
    res.status(201).json({ id, reference });
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505' && error.constraint === 'delivery_sales_active_sale_uidx') {
      throw httpError(409, 'Penjualan sudah digunakan dalam pengiriman. Muat ulang daftar.');
    }
    throw error;
  } finally {
    client.release();
  }
}));

app.patch('/api/deliveries/:id/status', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID pengiriman tidak valid.');
  const status = req.body?.status;
  if (!['shipped', 'completed', 'cancelled'].includes(status)) throw httpError(400, 'Status pengiriman tidak valid.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const delivery = await client.query('SELECT status FROM deliveries WHERE id=$1 AND dist_id=$2 FOR UPDATE', [req.params.id, req.user.distId]);
    if (!delivery.rowCount) throw httpError(404, 'Pengiriman tidak ditemukan.');
    const previous = delivery.rows[0].status;
    if (!((previous === 'prepared' && ['shipped', 'cancelled'].includes(status)) ||
      (previous === 'shipped' && ['completed', 'cancelled'].includes(status)))) {
      throw httpError(409, 'Perubahan status pengiriman tidak diizinkan. Muat ulang halaman.');
    }
    if (status === 'shipped') {
      await client.query(`SELECT s.id FROM sales s JOIN delivery_sales ds ON ds.sale_id=s.id AND ds.dist_id=s.dist_id
        WHERE ds.delivery_id=$1 AND ds.dist_id=$2 ORDER BY s.id FOR UPDATE OF s`, [req.params.id, req.user.distId]);
      const returns = await client.query(`SELECT 1 FROM delivery_sales ds JOIN sales_returns sr ON sr.sale_id=ds.sale_id AND sr.dist_id=ds.dist_id
        WHERE ds.delivery_id=$1 AND ds.dist_id=$2 LIMIT 1`, [req.params.id, req.user.distId]);
      if (returns.rowCount) throw httpError(409, 'Ada penjualan yang sudah diretur. Batalkan pengiriman dan buat kembali tanpa penjualan tersebut.');
    }
    await client.query('UPDATE deliveries SET status=$3, updated_at=NOW() WHERE id=$1 AND dist_id=$2', [req.params.id, req.user.distId, status]);
    if (status === 'cancelled') await client.query('UPDATE delivery_sales SET active=FALSE WHERE delivery_id=$1 AND dist_id=$2', [req.params.id, req.user.distId]);
    await client.query('COMMIT');
    res.json({ id: req.params.id, status });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/stock-opnames', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`SELECT o.id, o.reference, o.status, o.created_at, o.confirmed_at, o.created_by,
      COUNT(i.product_id)::integer AS product_count,
      COUNT(*) FILTER (WHERE i.counted_besar IS NOT NULL AND i.counted_tengah IS NOT NULL AND i.counted_kecil IS NOT NULL)::integer AS counted_count
    FROM stock_opnames o JOIN stock_opname_items i ON i.opname_id=o.id AND i.dist_id=o.dist_id
    WHERE o.dist_id=$1 GROUP BY o.id ORDER BY o.created_at DESC, o.id`, [req.user.distId]);
  res.json(rows);
}));

app.get('/api/stock-opnames/:id', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID stock opname tidak valid.');
  const { rows } = await pool.query(`SELECT o.id, o.reference, o.status, o.revision, o.note, o.distributor_name,
      o.created_by, o.confirmed_by, o.created_at, o.confirmed_at,
      COALESCE((SELECT json_agg(i ORDER BY i.product_name, i.sku, i.product_id)
        FROM stock_opname_items i WHERE i.opname_id=o.id AND i.dist_id=o.dist_id), '[]'::json) AS items
    FROM stock_opnames o WHERE o.id=$1 AND o.dist_id=$2`, [req.params.id, req.user.distId]);
  if (!rows.length) throw httpError(404, 'Stock opname tidak ditemukan.');
  res.json(rows[0]);
}));

app.post('/api/stock-opnames', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const missingUnits = await client.query(`SELECT p.name FROM products p
      LEFT JOIN product_satuan ps ON ps.dist_id=p.dist_id AND ps.kode_product=p.sku
      WHERE p.dist_id=$1 AND p.active AND ps.kode_product IS NULL LIMIT 1`, [req.user.distId]);
    if (missingUnits.rowCount) throw httpError(409, `Satuan produk ${missingUnits.rows[0].name} tidak tersedia.`);
    const { rows: products } = await client.query(`SELECT p.id, p.sku, p.name, p.qty_besar, p.qty_tengah, p.qty_kecil,
        ps.satuan_besar, ps.satuan_tengah, ps.satuan_kecil, ps.konv1, ps.konv2
      FROM products p JOIN product_satuan ps ON ps.dist_id=p.dist_id AND ps.kode_product=p.sku
      WHERE p.dist_id=$1 AND p.active ORDER BY p.id FOR SHARE OF p, ps`, [req.user.distId]);
    if (!products.length) throw httpError(400, 'Tidak ada produk aktif untuk dihitung.');
    const distributor = await client.query('SELECT nama_dist FROM distributor WHERE kode_dist=$1', [req.user.distId]);
    const id = crypto.randomUUID();
    const reference = `SO-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    await client.query(`INSERT INTO stock_opnames (id, dist_id, reference, distributor_name, created_by)
      VALUES ($1,$2,$3,$4,$5)`, [id, req.user.distId, reference, distributor.rows[0].nama_dist, req.user.email]);
    for (const product of products) {
      await client.query(`INSERT INTO stock_opname_items
        (dist_id, opname_id, product_id, sku, product_name, satuan_besar, satuan_tengah, satuan_kecil,
         konv1, konv2, system_besar, system_tengah, system_kecil, system_small, counted_besar, counted_tengah, counted_kecil)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$11,$12,$13)`,
      [req.user.distId, id, product.id, product.sku, product.name, product.satuan_besar, product.satuan_tengah,
        product.satuan_kecil, product.konv1, product.konv2, product.qty_besar, product.qty_tengah, product.qty_kecil, stockInSmallest(product)]);
    }
    await client.query('COMMIT');
    res.status(201).json({ id, reference });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

function opnameCount(value) {
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_INTEGER) {
    throw httpError(400, 'Jumlah fisik harus bilangan bulat 0 sampai 2147483647 atau kosong.');
  }
  return value;
}

app.put('/api/stock-opnames/:id', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID stock opname tidak valid.');
  const { revision, items, note } = req.body || {};
  if (!Number.isSafeInteger(revision) || revision < 0 || !Array.isArray(items) || typeof note !== 'string') {
    throw httpError(400, 'Data stock opname tidak valid.');
  }
  const cleanNote = validateText(note, 'Catatan', 500, false);
  const counts = new Map();
  for (const item of items) {
    if (!item || !validId(item.productId) || counts.has(item.productId.toLowerCase())) throw httpError(400, 'Produk opname tidak valid atau duplikat.');
    counts.set(item.productId.toLowerCase(), [opnameCount(item.besar), opnameCount(item.tengah), opnameCount(item.kecil)]);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: headers } = await client.query('SELECT status, revision FROM stock_opnames WHERE id=$1 AND dist_id=$2 FOR UPDATE', [req.params.id, req.user.distId]);
    if (!headers.length) throw httpError(404, 'Stock opname tidak ditemukan.');
    if (headers[0].status !== 'draft' || headers[0].revision !== revision) throw httpError(409, 'Draft sudah berubah atau dikonfirmasi. Muat ulang dokumen.');
    const { rows } = await client.query('SELECT product_id, konv1, konv2 FROM stock_opname_items WHERE opname_id=$1 AND dist_id=$2 ORDER BY product_id', [req.params.id, req.user.distId]);
    if (rows.length !== counts.size || rows.some((row) => !counts.has(row.product_id))) throw httpError(400, 'Semua produk dalam draft harus disertakan.');
    for (const row of rows) {
      const values = counts.get(row.product_id);
      if (values.every((value) => value !== null)) {
        const total = values[0] * row.konv1 * row.konv2 + values[1] * row.konv2 + values[2];
        if (!Number.isSafeInteger(total) || total > MAX_INTEGER) throw httpError(400, 'Jumlah fisik setelah konversi melebihi batas yang didukung.');
      }
      await client.query(`UPDATE stock_opname_items SET counted_besar=$4, counted_tengah=$5, counted_kecil=$6
        WHERE opname_id=$1 AND dist_id=$2 AND product_id=$3`, [req.params.id, req.user.distId, row.product_id, ...values]);
    }
    await client.query('UPDATE stock_opnames SET note=$3, revision=revision+1 WHERE id=$1 AND dist_id=$2', [req.params.id, req.user.distId, cleanNote]);
    await client.query('COMMIT');
    res.json({ id: req.params.id, revision: revision + 1 });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

app.post('/api/stock-opnames/:id/confirm', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID stock opname tidak valid.');
  const revision = req.body?.revision;
  if (!Number.isSafeInteger(revision) || revision < 0) throw httpError(400, 'Revisi stock opname tidak valid.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: headers } = await client.query('SELECT status, revision FROM stock_opnames WHERE id=$1 AND dist_id=$2 FOR UPDATE', [req.params.id, req.user.distId]);
    if (!headers.length) throw httpError(404, 'Stock opname tidak ditemukan.');
    if (headers[0].status !== 'draft' || headers[0].revision !== revision) throw httpError(409, 'Draft sudah berubah atau dikonfirmasi. Muat ulang dokumen.');
    if (revision === 0) throw httpError(400, 'Periksa jumlah fisik dan simpan draft sebelum konfirmasi.');
    const { rows: items } = await client.query('SELECT * FROM stock_opname_items WHERE opname_id=$1 AND dist_id=$2 ORDER BY product_id', [req.params.id, req.user.distId]);
    if (!items.length || items.some((item) => item.counted_besar === null || item.counted_tengah === null || item.counted_kecil === null)) {
      throw httpError(400, 'Isi jumlah fisik untuk semua satuan dan semua produk sebelum konfirmasi.');
    }
    const { rows: products } = await client.query(`SELECT p.id, p.name, p.active, p.qty_besar, p.qty_tengah, p.qty_kecil,
        ps.satuan_besar, ps.satuan_tengah, ps.satuan_kecil, ps.konv1, ps.konv2
      FROM products p JOIN product_satuan ps ON ps.dist_id=p.dist_id AND ps.kode_product=p.sku
      WHERE p.dist_id=$1 AND p.id=ANY($2::uuid[]) ORDER BY p.id FOR UPDATE OF p, ps`,
    [req.user.distId, items.map((item) => item.product_id)]);
    if (products.length !== items.length) throw httpError(409, 'Data produk berubah. Buat draft stock opname baru.');
    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      const product = products[index];
      if (!product.active || stockInSmallest(product) !== item.system_small ||
        ['konv1', 'konv2', 'satuan_besar', 'satuan_tengah', 'satuan_kecil'].some((key) => product[key] !== item[key])) {
        throw httpError(409, `Stok atau satuan ${item.product_name} berubah sejak draft dibuat. Buat draft stock opname baru.`);
      }
      const total = item.counted_besar * item.konv1 * item.konv2 + item.counted_tengah * item.konv2 + item.counted_kecil;
      if (!Number.isSafeInteger(total) || total > MAX_INTEGER) throw httpError(400, `Jumlah fisik ${item.product_name} melebihi batas yang didukung.`);
    }
    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      const total = item.counted_besar * item.konv1 * item.konv2 + item.counted_tengah * item.konv2 + item.counted_kecil;
      await updateProductStock(client, products[index], total, req.user.distId);
    }
    await client.query(`UPDATE stock_opnames SET status='confirmed', confirmed_at=NOW(), confirmed_by=$3, revision=revision+1
      WHERE id=$1 AND dist_id=$2`, [req.params.id, req.user.distId, req.user.email]);
    await client.query('COMMIT');
    res.json({ id: req.params.id, status: 'confirmed' });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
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

function validateCustomerCoordinates(body) {
  const provided = body?.latitude !== undefined || body?.longitude !== undefined;
  if (!provided) return { provided: false, latitude: null, longitude: null };
  const parse = (value, label, limit) => {
    if (value === null || value === '') return null;
    if ((typeof value !== 'number' && typeof value !== 'string')
      || (typeof value === 'string' && !/^-?\d+(?:\.\d+)?$/.test(value.trim()))) {
      throw httpError(400, `${label} tidak valid.`);
    }
    const number = Number(value);
    if (!Number.isFinite(number) || Math.abs(number) > limit) throw httpError(400, `${label} tidak valid.`);
    return number;
  };
  const latitude = parse(body.latitude, 'Latitude', 90);
  const longitude = parse(body.longitude, 'Longitude', 180);
  if ((latitude === null) !== (longitude === null)) throw httpError(400, 'Latitude dan longitude harus diisi bersama.');
  return { provided: true, latitude, longitude };
}

async function createCustomer(distId, body, database = pool) {
  const values = validateDirectoryInput(body);
  const coordinates = validateCustomerCoordinates(body);
  const { rows } = await database.query(`
    INSERT INTO customers (id, dist_id, name, phone, address, latitude, longitude)
    VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *
  `, [crypto.randomUUID(), distId, values.name, values.phone || null,
    values.address || null, coordinates.latitude, coordinates.longitude]);
  return rows[0];
}

async function driverAttendanceStatus(user) {
  const { rows } = await pool.query(`
    SELECT to_char(work_date, 'YYYY-MM-DD') AS work_date, check_in_at, check_out_at
    FROM driver_attendance
    WHERE dist_id=$1 AND driver_id=$2
      AND (check_out_at IS NULL OR work_date=(NOW() AT TIME ZONE 'Asia/Jakarta')::date)
    ORDER BY (check_out_at IS NULL) DESC, work_date DESC LIMIT 1
  `, [user.distId, user.driverId]);
  const record = rows[0] || null;
  return { record, onDuty: Boolean(record && !record.check_out_at), canCheckIn: !record };
}

app.get('/api/driver/attendance', requireDriver, asyncRoute(async (req, res) => {
  await ensureSchema();
  res.json(await driverAttendanceStatus(req.user));
}));

app.post('/api/driver/attendance/check-in', requireDriver, asyncRoute(async (req, res) => {
  await ensureSchema();
  const result = await pool.query(`
    INSERT INTO driver_attendance (id, dist_id, driver_id)
    VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id
  `, [crypto.randomUUID(), req.user.distId, req.user.driverId]);
  if (!result.rowCount) throw httpError(409, 'Anda sudah absen hari ini atau belum absen pulang.');
  res.status(201).json(await driverAttendanceStatus(req.user));
}));

app.post('/api/driver/attendance/check-out', requireDriver, asyncRoute(async (req, res) => {
  await ensureSchema();
  const result = await pool.query(`
    UPDATE driver_attendance SET check_out_at=NOW()
    WHERE dist_id=$1 AND driver_id=$2 AND check_out_at IS NULL RETURNING id
  `, [req.user.distId, req.user.driverId]);
  if (!result.rowCount) throw httpError(409, 'Tidak ada absensi masuk yang belum ditutup.');
  res.json(await driverAttendanceStatus(req.user));
}));

app.get('/api/tracking-stores', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`
    SELECT t.*, d.name AS supervisor_name, d.code AS supervisor_code
    FROM tracking_stores t JOIN drivers d ON d.id=t.supervisor_id AND d.dist_id=t.dist_id
    WHERE t.dist_id=$1 ORDER BY t.created_at DESC, t.id
  `, [req.user.distId]);
  res.json(rows);
}));

async function saveTrackingStore(req, res) {
  await ensureSchema();
  const editing = req.method === 'PUT';
  if (editing && !validId(req.params.id)) throw httpError(400, 'ID toko tidak valid.');
  const supervisorId = req.body?.supervisorId;
  if (!validId(supervisorId)) throw httpError(400, 'Pilih supervisor yang valid.');
  const customerId = req.body?.customerId;
  if (!editing && !validId(customerId)) throw httpError(400, 'Pilih customer yang valid.');
  const id = editing ? req.params.id : crypto.randomUUID();
  let result;
  try {
    result = editing
      ? await pool.query(`UPDATE tracking_stores t SET supervisor_id=$3
      FROM drivers d WHERE t.id=$1 AND t.dist_id=$2 AND t.visited_at IS NULL
        AND d.id=$3 AND d.dist_id=t.dist_id AND d.active RETURNING t.*`, [id, req.user.distId, supervisorId])
      : await pool.query(`INSERT INTO tracking_stores (id,dist_id,customer_id,supervisor_id,name,phone,address,latitude,longitude)
      SELECT $1,$2,c.id,d.id,c.name,c.phone,c.address,c.latitude,c.longitude
      FROM customers c JOIN drivers d ON d.dist_id=c.dist_id
      WHERE c.id=$4 AND c.dist_id=$2 AND d.id=$3 AND d.active RETURNING *`,
      [id, req.user.distId, supervisorId, customerId]);
  } catch (error) {
    if (error.code === '23505' && error.constraint === 'tracking_stores_pending_customer_uidx') {
      throw httpError(409, 'Customer masih memiliki audit yang belum dikunjungi.');
    }
    throw error;
  }
  if (!result.rowCount) {
    if (editing) {
      const current = await pool.query('SELECT visited_at FROM tracking_stores WHERE id=$1 AND dist_id=$2', [id, req.user.distId]);
      if (!current.rowCount) throw httpError(404, 'Toko tidak ditemukan.');
      if (current.rows[0].visited_at) throw httpError(409, 'Toko yang sudah dikunjungi tidak dapat diubah.');
    }
    throw httpError(400, editing ? 'Supervisor tidak ditemukan atau tidak aktif.' : 'Customer atau supervisor aktif tidak ditemukan.');
  }
  res.status(editing ? 200 : 201).json(result.rows[0]);
}

app.post('/api/tracking-stores', requireAdmin, asyncRoute(saveTrackingStore));
app.put('/api/tracking-stores/:id', requireAdmin, asyncRoute(saveTrackingStore));

app.get('/api/driver/tracking-stores', requireDriver, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`
    SELECT id, name, phone, address, latitude, longitude, created_at, visited_at
    FROM tracking_stores WHERE dist_id=$1 AND supervisor_id=$2 ORDER BY created_at DESC, id
  `, [req.user.distId, req.user.driverId]);
  res.json(rows);
}));

app.post('/api/driver/tracking-stores/:id/visit', requireDriver, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID toko tidak valid.');
  const result = await pool.query(`
    UPDATE tracking_stores SET visited_at=NOW(), visited_by=$3
    WHERE id=$1 AND dist_id=$2 AND supervisor_id=$3 AND visited_at IS NULL
    RETURNING id, visited_at
  `, [req.params.id, req.user.distId, req.user.driverId]);
  if (!result.rowCount) {
    const current = await pool.query('SELECT 1 FROM tracking_stores WHERE id=$1 AND dist_id=$2 AND supervisor_id=$3',
      [req.params.id, req.user.distId, req.user.driverId]);
    if (!current.rowCount) throw httpError(404, 'Toko tidak ditemukan.');
    throw httpError(409, 'Toko sudah ditandai dikunjungi.');
  }
  res.json(result.rows[0]);
}));

async function salesmanAttendanceStatus(user) {
  const { rows } = await pool.query(`
    SELECT to_char(work_date, 'YYYY-MM-DD') AS work_date, check_in_at, check_out_at
    FROM salesman_attendance
    WHERE dist_id=$1 AND salesman_id=$2
      AND (check_out_at IS NULL OR work_date=(NOW() AT TIME ZONE 'Asia/Jakarta')::date)
    ORDER BY (check_out_at IS NULL) DESC, work_date DESC LIMIT 1
  `, [user.distId, user.salesmanId]);
  const record = rows[0] || null;
  return { record, onDuty: Boolean(record && !record.check_out_at), canCheckIn: !record };
}

app.get('/api/salesman/attendance', requireSalesman, asyncRoute(async (req, res) => {
  await ensureSchema();
  res.json(await salesmanAttendanceStatus(req.user));
}));

app.post('/api/salesman/attendance/check-in', requireSalesman, asyncRoute(async (req, res) => {
  await ensureSchema();
  const result = await pool.query(`
    INSERT INTO salesman_attendance (id, dist_id, salesman_id)
    VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id
  `, [crypto.randomUUID(), req.user.distId, req.user.salesmanId]);
  if (!result.rowCount) throw httpError(409, 'Anda sudah absen masuk hari ini atau belum absen pulang.');
  res.status(201).json(await salesmanAttendanceStatus(req.user));
}));

app.post('/api/salesman/attendance/check-out', requireSalesman, asyncRoute(async (req, res) => {
  await ensureSchema();
  const result = await pool.query(`
    UPDATE salesman_attendance SET check_out_at=NOW()
    WHERE dist_id=$1 AND salesman_id=$2 AND check_out_at IS NULL RETURNING id
  `, [req.user.distId, req.user.salesmanId]);
  if (!result.rowCount) throw httpError(409, 'Tidak ada absensi masuk yang belum ditutup.');
  res.json(await salesmanAttendanceStatus(req.user));
}));

app.get('/api/salesman/routes', requireSalesman, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`
    WITH routes AS (
      SELECT r.id, r.dist_id, r.salesman_id, r.customer_id, r.visit_date
      FROM salesman_visit_routes r
      WHERE r.dist_id=$1 AND r.salesman_id=$2 AND r.visit_date=(NOW() AT TIME ZONE 'Asia/Jakarta')::date
      UNION ALL
      SELECT m.id, m.dist_id, m.salesman_id, m.customer_id, (NOW() AT TIME ZONE 'Asia/Jakarta')::date
      FROM salesman_route_mappings m
      WHERE m.dist_id=$1 AND m.salesman_id=$2
        AND EXTRACT(ISODOW FROM NOW() AT TIME ZONE 'Asia/Jakarta')::smallint=ANY(m.weekdays)
        AND NOT EXISTS (SELECT 1 FROM salesman_visit_routes r WHERE r.dist_id=m.dist_id
          AND r.salesman_id=m.salesman_id AND r.customer_id=m.customer_id
          AND r.visit_date=(NOW() AT TIME ZONE 'Asia/Jakarta')::date)
    )
    SELECT r.id, r.visit_date, c.id AS customer_id, c.name, c.phone, c.address, c.latitude, c.longitude,
      v.visited_at, COALESCE(v.out_of_route, FALSE) AS out_of_route
    FROM routes r
    JOIN customers c ON c.id=r.customer_id AND c.dist_id=r.dist_id
    LEFT JOIN salesman_customer_visits v
      ON v.dist_id=r.dist_id AND v.salesman_id=r.salesman_id
      AND v.customer_id=r.customer_id AND v.visit_date=r.visit_date
    ORDER BY c.name, r.id
  `, [req.user.distId, req.user.salesmanId]);
  res.json(rows);
}));

app.get('/api/salesman/customers', requireSalesman, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`
    SELECT c.id, c.name, c.phone, c.address, (r.id IS NOT NULL OR m.id IS NOT NULL) AS on_route,
      v.visited_at,
      CASE WHEN v.id IS NOT NULL THEN v.out_of_route ELSE r.id IS NULL AND m.id IS NULL END AS out_of_route
    FROM customers c
    LEFT JOIN salesman_visit_routes r
      ON r.dist_id=c.dist_id AND r.customer_id=c.id AND r.salesman_id=$2
      AND r.visit_date=(NOW() AT TIME ZONE 'Asia/Jakarta')::date
    LEFT JOIN salesman_route_mappings m
      ON m.dist_id=c.dist_id AND m.customer_id=c.id AND m.salesman_id=$2
      AND EXTRACT(ISODOW FROM NOW() AT TIME ZONE 'Asia/Jakarta')::smallint=ANY(m.weekdays)
    LEFT JOIN salesman_customer_visits v
      ON v.dist_id=c.dist_id AND v.customer_id=c.id AND v.salesman_id=$2
      AND v.visit_date=(NOW() AT TIME ZONE 'Asia/Jakarta')::date
    WHERE c.dist_id=$1
    ORDER BY (r.id IS NOT NULL OR m.id IS NOT NULL) DESC, c.name, c.id
  `, [req.user.distId, req.user.salesmanId]);
  res.json(rows);
}));

app.get('/api/salesman/out-of-route-customers', requireSalesman, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`
    SELECT c.id, c.name, c.phone, c.address, v.visited_at, v.out_of_route
    FROM salesman_route_mappings m
    JOIN customers c ON c.id=m.customer_id AND c.dist_id=m.dist_id
    LEFT JOIN salesman_customer_visits v
      ON v.dist_id=m.dist_id AND v.customer_id=m.customer_id AND v.salesman_id=m.salesman_id
      AND v.visit_date=(NOW() AT TIME ZONE 'Asia/Jakarta')::date
    WHERE m.dist_id=$1 AND m.salesman_id=$2
      AND NOT (EXTRACT(ISODOW FROM NOW() AT TIME ZONE 'Asia/Jakarta')::smallint=ANY(m.weekdays))
      AND NOT EXISTS (
        SELECT 1 FROM salesman_visit_routes r
        WHERE r.dist_id=m.dist_id AND r.salesman_id=m.salesman_id AND r.customer_id=m.customer_id
          AND r.visit_date=(NOW() AT TIME ZONE 'Asia/Jakarta')::date
      )
    ORDER BY c.name, c.id
  `, [req.user.distId, req.user.salesmanId]);
  res.json(rows);
}));

app.post('/api/salesman/customers', requireSalesman, asyncRoute(async (req, res) => {
  await ensureSchema();
  res.status(201).json(await createCustomer(req.user.distId, req.body));
}));

app.put('/api/salesman/customers/:id', requireSalesman, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID customer tidak valid.');
  const values = validateDirectoryInput(req.body);
  const { rows } = await pool.query(`
    UPDATE customers SET name=$2, phone=$3, address=$4
    WHERE id=$1 AND dist_id=$5
    RETURNING id, name, phone, address
  `, [req.params.id, values.name, values.phone || null, values.address || null, req.user.distId]);
  if (!rows.length) throw httpError(404, 'Customer tidak ditemukan.');
  res.json(rows[0]);
}));

app.post('/api/salesman/visits', requireSalesman, requireSalesmanOnDuty, asyncRoute(async (req, res) => {
  await ensureSchema();
  const customerId = req.body?.customerId;
  if (!validId(customerId)) throw httpError(400, 'Customer tidak valid.');
  const { rows } = await pool.query(`
    INSERT INTO salesman_customer_visits (id, dist_id, salesman_id, customer_id, out_of_route)
    SELECT $1, c.dist_id, $2, c.id, NOT EXISTS (
      SELECT 1 FROM salesman_visit_routes r
      WHERE r.dist_id=c.dist_id AND r.salesman_id=$2 AND r.customer_id=c.id
        AND r.visit_date=(NOW() AT TIME ZONE 'Asia/Jakarta')::date
    ) AND NOT EXISTS (
      SELECT 1 FROM salesman_route_mappings m
      WHERE m.dist_id=c.dist_id AND m.salesman_id=$2 AND m.customer_id=c.id
        AND EXTRACT(ISODOW FROM NOW() AT TIME ZONE 'Asia/Jakarta')::smallint=ANY(m.weekdays)
    )
    FROM customers c WHERE c.id=$3 AND c.dist_id=$4
    ON CONFLICT (dist_id, salesman_id, customer_id, visit_date) DO NOTHING
    RETURNING id, customer_id, visited_at, out_of_route
  `, [crypto.randomUUID(), req.user.salesmanId, customerId, req.user.distId]);
  if (!rows.length) {
    const customer = await pool.query(
      'SELECT 1 FROM customers WHERE id=$1 AND dist_id=$2',
      [customerId, req.user.distId]
    );
    if (!customer.rowCount) throw httpError(404, 'Customer tidak ditemukan.');
    throw httpError(409, 'Customer sudah dicatat dikunjungi hari ini.');
  }
  res.status(201).json(rows[0]);
}));

app.get('/api/salesman/visits', requireSalesman, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`
    SELECT v.id, v.visit_date, v.visited_at, v.out_of_route,
      c.id AS customer_id, c.name AS customer_name, c.phone AS customer_phone,
      c.address AS customer_address
    FROM salesman_customer_visits v
    JOIN customers c ON c.id=v.customer_id AND c.dist_id=v.dist_id
    WHERE v.dist_id=$1 AND v.salesman_id=$2
    ORDER BY v.visited_at DESC, v.id DESC LIMIT 200
  `, [req.user.distId, req.user.salesmanId]);
  res.json(rows);
}));

for (const [resource, table, isCustomer] of [
  ['customers', 'customers', true],
  ['suppliers', 'suppliers', false]
]) {
  if (isCustomer) {
    app.get(`/api/${resource}/export`, requireAdmin, asyncRoute(async (req, res) => {
      await ensureSchema();
      const customers = await listDirectory(table, req.user.distId);
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'WS Distribusi';
      const sheet = workbook.addWorksheet('Customer');
      sheet.addRow(['Nama Customer', 'Telepon', 'Alamat', 'Latitude', 'Longitude']);
      customers.forEach((customer) => sheet.addRow([
        customer.name, customer.phone || '', customer.address || '',
        customer.latitude == null ? '' : Number(customer.latitude),
        customer.longitude == null ? '' : Number(customer.longitude)
      ]));
      sheet.getRow(1).font = { bold: true };
      sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7F2EB' } };
      sheet.getRow(1).alignment = { horizontal: 'center' };
      sheet.columns.forEach((column) => { column.width = 24; });
      sheet.autoFilter = { from: 'A1', to: 'E1' };

      const buffer = await workbook.xlsx.writeBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="data-customer.xlsx"');
      res.send(Buffer.from(buffer));
    }));
  } else {
    app.get(`/api/${resource}/export`, requireAdmin, asyncRoute(async (req, res) => {
      await ensureSchema();
      const suppliers = await listDirectory(table, req.user.distId);
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'WS Distribusi';
      const sheet = workbook.addWorksheet('Supplier');
      sheet.addRow(['Nama Supplier', 'Nama Kontak', 'Telepon', 'Alamat']);
      suppliers.forEach((supplier) => sheet.addRow([
        supplier.name, supplier.contact_name || '', supplier.phone || '', supplier.address || ''
      ]));
      sheet.getRow(1).font = { bold: true };
      sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7F2EB' } };
      sheet.getRow(1).alignment = { horizontal: 'center' };
      sheet.columns = [{ width: 32 }, { width: 28 }, { width: 20 }, { width: 48 }];
      sheet.autoFilter = { from: 'A1', to: 'D1' };
      await sendXlsx(res, workbook, 'data-supplier.xlsx');
    }));
  }
  app.get(`/api/${resource}`, requireAdmin, asyncRoute(async (req, res) => {
    await ensureSchema();
    res.json(await listDirectory(table, req.user.distId));
  }));
  app.post(`/api/${resource}`, requireAdmin, asyncRoute(async (req, res) => {
    await ensureSchema();
    if (isCustomer) {
      return res.status(201).json(await createCustomer(req.user.distId, req.body));
    }
    const values = validateDirectoryInput(req.body);
    const columns = 'id, dist_id, name, contact_name, phone, address';
    const parameters = [crypto.randomUUID(), req.user.distId, values.name, values.contactName || null, values.phone || null, values.address || null];
    const placeholders = parameters.map((_, index) => `$${index + 1}`).join(', ');
    const { rows } = await pool.query(`INSERT INTO ${table} (${columns}) VALUES (${placeholders}) RETURNING *`, parameters);
    res.status(201).json(rows[0]);
  }));
  app.put(`/api/${resource}/:id`, requireAdmin, asyncRoute(async (req, res) => {
    await ensureSchema();
    if (!validId(req.params.id)) throw httpError(400, 'ID data tidak valid.');
    const values = validateDirectoryInput(req.body);
    const coordinates = isCustomer ? validateCustomerCoordinates(req.body) : null;
    const sql = isCustomer
      ? 'UPDATE customers SET name=$2, phone=$3, address=$4, latitude=CASE WHEN $6 THEN $7 ELSE latitude END, longitude=CASE WHEN $6 THEN $8 ELSE longitude END WHERE id=$1 AND dist_id=$5 RETURNING *'
      : 'UPDATE suppliers SET name=$2, contact_name=$3, phone=$4, address=$5 WHERE id=$1 AND dist_id=$6 RETURNING *';
    const parameters = isCustomer
      ? [req.params.id, values.name, values.phone || null, values.address || null, req.user.distId,
        coordinates.provided, coordinates.latitude, coordinates.longitude]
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
      COALESCE(pay.paid_amount, 0) AS paid_amount, p.total - COALESCE(pay.paid_amount, 0) AS due,
      COALESCE(i.line_count, 0) AS line_count,
      CASE WHEN i.line_count > 0 AND i.complete THEN 'received'
        WHEN i.started THEN 'partial' ELSE 'pending' END AS receipt_status
    FROM purchases p JOIN suppliers s ON s.id=p.supplier_id AND s.dist_id=p.dist_id
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::INTEGER AS line_count, BOOL_AND(received_quantity=quantity) AS complete,
        BOOL_OR(received_quantity>0) AS started
      FROM purchase_items WHERE dist_id=p.dist_id AND purchase_id=p.id
    ) i ON TRUE
    LEFT JOIN LATERAL (
      SELECT SUM(amount) AS paid_amount FROM purchase_payments WHERE dist_id=p.dist_id AND purchase_id=p.id
    ) pay ON TRUE
    WHERE p.dist_id=$1 AND (NOT $2::boolean OR EXISTS (
      SELECT 1 FROM purchase_items pending
      WHERE pending.dist_id=p.dist_id AND pending.purchase_id=p.id AND pending.received_quantity<pending.quantity
    ))
      AND (NOT $3::boolean OR p.total > COALESCE(pay.paid_amount, 0))
    ORDER BY p.created_at DESC LIMIT CASE WHEN $2::boolean OR $3::boolean OR $4::boolean THEN NULL ELSE 200 END
  `, [req.user.distId, req.query.pending === '1', req.query.payable === '1', req.query.balances === '1']);
  res.json(rows);
}));

app.get('/api/purchases/:id/payments', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID pembelian tidak valid.');
  const { rows } = await pool.query(`
    SELECT p.id, p.reference, s.name AS supplier_name, p.total,
      COALESCE(SUM(pay.amount), 0) AS paid_amount, p.total - COALESCE(SUM(pay.amount), 0) AS due,
      COALESCE(jsonb_agg(jsonb_build_object('id', pay.id, 'amount', pay.amount::text,
        'payment_date', to_char(pay.payment_date, 'YYYY-MM-DD'), 'note', pay.note)
        ORDER BY pay.payment_date DESC, pay.created_at DESC, pay.id DESC) FILTER (WHERE pay.id IS NOT NULL), '[]'::jsonb) AS payments
    FROM purchases p JOIN suppliers s ON s.id=p.supplier_id AND s.dist_id=p.dist_id
    LEFT JOIN purchase_payments pay ON pay.purchase_id=p.id AND pay.dist_id=p.dist_id
    WHERE p.id=$1 AND p.dist_id=$2 GROUP BY p.id, s.name
  `, [req.params.id, req.user.distId]);
  if (!rows.length) throw httpError(404, 'Pembelian tidak ditemukan.');
  res.json(rows[0]);
}));

app.post('/api/purchases/:id/payments', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID pembelian tidak valid.');
  const amountCents = strictPositiveAmount(req.body?.amount, 'Nominal pembayaran');
  const paymentDate = validateOptionalDate(req.body?.paymentDate, 'Tanggal pembayaran');
  if (!paymentDate) throw httpError(400, 'Tanggal pembayaran wajib diisi.');
  const note = validateText(req.body?.note || '', 'Catatan', 300, false);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT total FROM purchases WHERE id=$1 AND dist_id=$2 FOR UPDATE',
      [req.params.id, req.user.distId]);
    if (!rows.length) throw httpError(404, 'Pembelian tidak ditemukan.');
    const paid = await client.query('SELECT COALESCE(SUM(amount), 0) AS amount FROM purchase_payments WHERE purchase_id=$1 AND dist_id=$2',
      [req.params.id, req.user.distId]);
    const paidCents = toCents(paid.rows[0].amount, 'Pembayaran');
    const dueCents = toCents(rows[0].total, 'Total PO') - paidCents;
    if (amountCents > dueCents) throw httpError(400, 'Nominal pembayaran melebihi sisa hutang.');
    await client.query(`INSERT INTO purchase_payments (id, dist_id, purchase_id, amount, payment_date, note)
      VALUES ($1,$2,$3,$4,$5,$6)`, [crypto.randomUUID(), req.user.distId, req.params.id,
      centsToAmount(amountCents), paymentDate, note || null]);
    await client.query('COMMIT');
    res.status(201).json({ paidAmount: centsToAmount(paidCents + amountCents), due: centsToAmount(dueCents - amountCents) });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/purchases/:id/items', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID pembelian tidak valid.');
  const purchase = await pool.query('SELECT id FROM purchases WHERE id=$1 AND dist_id=$2', [req.params.id, req.user.distId]);
  if (!purchase.rowCount) throw httpError(404, 'Pembelian tidak ditemukan.');
  const { rows } = await pool.query(`
    SELECT id, product_name, quantity, received_quantity, uom_label, unit_cost
    FROM purchase_items WHERE purchase_id=$1 AND dist_id=$2 ORDER BY product_name, id
  `, [req.params.id, req.user.distId]);
  res.json(rows);
}));

app.get('/api/purchase-receipts', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`
    SELECT r.id, r.purchase_id, r.received_at, p.reference, s.name AS supplier_name,
      (SELECT COUNT(*)::INTEGER FROM purchase_receipt_items i WHERE i.dist_id=r.dist_id AND i.receipt_id=r.id) AS line_count
    FROM purchase_receipts r JOIN purchases p ON p.dist_id=r.dist_id AND p.id=r.purchase_id
    JOIN suppliers s ON s.dist_id=p.dist_id AND s.id=p.supplier_id
    WHERE r.dist_id=$1 ORDER BY r.received_at DESC, r.id DESC LIMIT 200
  `, [req.user.distId]);
  res.json(rows);
}));

app.get('/api/purchase-receipts/:id/items', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID penerimaan tidak valid.');
  const receipt = await pool.query('SELECT id FROM purchase_receipts WHERE id=$1 AND dist_id=$2', [req.params.id, req.user.distId]);
  if (!receipt.rowCount) throw httpError(404, 'Penerimaan tidak ditemukan.');
  const { rows } = await pool.query(`
    SELECT i.product_name, i.uom_label, i.unit_cost, ri.quantity
    FROM purchase_receipt_items ri
    JOIN purchase_items i ON i.dist_id=ri.dist_id AND i.purchase_id=ri.purchase_id AND i.id=ri.purchase_item_id
    WHERE ri.dist_id=$1 AND ri.receipt_id=$2 ORDER BY i.product_name, i.id
  `, [req.user.distId, req.params.id]);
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
      const { rows } = await client.query(`
        SELECT p.id, p.name, p.qty_besar, p.qty_tengah, p.qty_kecil, p.cost,
          ps.satuan_besar, ps.satuan_tengah, ps.satuan_kecil, ps.konv1, ps.konv2
        FROM products p JOIN product_satuan ps ON ps.dist_id=p.dist_id AND ps.kode_product=p.sku
        WHERE p.id=$1 AND p.dist_id=$2 AND p.active FOR UPDATE OF p, ps
      `, [line.productId, req.user.distId]);
      if (!rows.length) throw httpError(400, 'Produk tidak ditemukan atau sudah dinonaktifkan.');
      const product = rows[0];
      const unit = unitFactor(product, line.unitLevel);
      if (unit.factor > MAX_INTEGER) throw httpError(400, `Konversi satuan ${product.name} melebihi batas yang didukung.`);
      totalCents = addLineAmount(totalCents, line.quantity, line.unitAmount);
      lineData.push({ ...line, product, unit });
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
      await client.query(
        `INSERT INTO purchase_items (id, dist_id, purchase_id, product_id, product_name, quantity, unit_cost, subtotal, uom_level, uom_label, qty_small_per_unit)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [itemId, req.user.distId, purchaseId, line.productId, line.product.name, line.quantity, centsToAmount(line.unitAmount), centsToAmount(subtotalCents), line.unitLevel, line.unit.label, line.unit.factor]
      );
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

app.post('/api/purchases/:id/receipts', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID pembelian tidak valid.');
  if (!Array.isArray(req.body?.items) || !req.body.items.length || req.body.items.length > 100) {
    throw httpError(400, 'Tambahkan 1 sampai 100 baris penerimaan.');
  }
  const quantities = new Map();
  for (const item of req.body.items) {
    if (!item || !validId(item.purchaseItemId)) throw httpError(400, 'Produk pembelian tidak valid.');
    const id = item.purchaseItemId.toLowerCase();
    if (quantities.has(id)) throw httpError(400, 'Produk pembelian dipilih lebih dari sekali.');
    quantities.set(id, positiveInteger(item.quantity, 'Jumlah penerimaan'));
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const purchase = await client.query('SELECT id FROM purchases WHERE id=$1 AND dist_id=$2 FOR UPDATE', [req.params.id, req.user.distId]);
    if (!purchase.rowCount) throw httpError(404, 'Pembelian tidak ditemukan.');
    const { rows } = await client.query(`
      SELECT i.id AS item_id, i.quantity, i.received_quantity, i.qty_small_per_unit, i.unit_cost,
        p.id, p.name, p.active, p.qty_besar, p.qty_tengah, p.qty_kecil, p.cost,
        ps.konv1, ps.konv2
      FROM purchase_items i JOIN products p ON p.dist_id=i.dist_id AND p.id=i.product_id
      JOIN product_satuan ps ON ps.dist_id=p.dist_id AND ps.kode_product=p.sku
      WHERE i.dist_id=$1 AND i.purchase_id=$2 AND i.id=ANY($3::uuid[])
      ORDER BY p.id FOR UPDATE OF i, p, ps
    `, [req.user.distId, req.params.id, [...quantities.keys()]]);
    if (rows.length !== quantities.size) throw httpError(400, 'Produk pembelian tidak ditemukan.');
    for (const product of rows) {
      const quantity = quantities.get(product.item_id);
      if (!product.active) throw httpError(400, `Produk ${product.name} sudah diarsipkan.`);
      if (quantity > product.quantity - product.received_quantity) throw httpError(409, `Jumlah penerimaan ${product.name} melebihi sisa pesanan.`);
      const added = quantity * Number(product.qty_small_per_unit);
      const current = stockInSmallest(product);
      if (!Number.isSafeInteger(added) || added > MAX_INTEGER - current) throw httpError(400, `Stok ${product.name} melebihi batas yang didukung.`);
    }
    const receiptId = crypto.randomUUID();
    await client.query('INSERT INTO purchase_receipts (id, dist_id, purchase_id) VALUES ($1, $2, $3)', [receiptId, req.user.distId, req.params.id]);
    for (const product of rows) {
      const quantity = quantities.get(product.item_id);
      const current = stockInSmallest(product);
      const updated = current + quantity * Number(product.qty_small_per_unit);
      const subtotal = addLineAmount(0, quantity, toCents(product.unit_cost, 'Harga beli'));
      await client.query(
        'INSERT INTO purchase_receipt_items (id, dist_id, receipt_id, purchase_id, purchase_item_id, quantity) VALUES ($1, $2, $3, $4, $5, $6)',
        [crypto.randomUUID(), req.user.distId, receiptId, req.params.id, product.item_id, quantity]
      );
      await client.query('UPDATE purchase_items SET received_quantity=received_quantity+$1 WHERE id=$2 AND dist_id=$3', [quantity, product.item_id, req.user.distId]);
      await updateProductStock(client, product, updated, req.user.distId);
      await client.query(
        'UPDATE products SET cost=ROUND((cost * $2::numeric + $3::numeric) / $4::numeric, 6) WHERE id=$1 AND dist_id=$5',
        [product.id, current, centsToAmount(subtotal), updated, req.user.distId]
      );
    }
    await client.query('COMMIT');
    res.status(201).json({ id: receiptId });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/sales-returns', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (req.query.search !== undefined && typeof req.query.search !== 'string') throw httpError(400, 'Pencarian tidak valid.');
  const search = validateText(req.query.search || '', 'Pencarian', 100, false);
  const params = [req.user.distId, search];
  const [sales, returns] = await Promise.all([
    pool.query(`
      SELECT s.id, s.invoice_number, COALESCE(c.name, 'Customer umum') AS customer_name, s.created_at
      FROM sales s LEFT JOIN customers c ON c.id=s.customer_id AND c.dist_id=s.dist_id
      WHERE s.dist_id=$1 AND (STRPOS(LOWER(s.invoice_number), LOWER($2)) > 0 OR STRPOS(LOWER(COALESCE(c.name, 'Customer umum')), LOWER($2)) > 0)
        AND EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id=s.id AND si.dist_id=s.dist_id AND si.returned_quantity < si.quantity)
      ORDER BY s.created_at DESC, s.id DESC LIMIT 100
    `, params),
    pool.query(`
      SELECT r.id, r.created_at, r.reason, r.total, s.invoice_number, COALESCE(c.name, 'Customer umum') AS customer_name,
        (SELECT COALESCE(json_agg(json_build_object(
          'product_name', ri.product_name, 'quantity', ri.quantity,
          'unit', COALESCE(NULLIF(si.uom_label, ''), p.unit), 'subtotal', ri.subtotal::text
        ) ORDER BY ri.product_name, ri.id), '[]'::json)
        FROM return_items ri
        JOIN sale_items si ON si.id=ri.sale_item_id AND si.dist_id=ri.dist_id
        JOIN products p ON p.id=ri.product_id AND p.dist_id=ri.dist_id
        WHERE ri.return_id=r.id AND ri.dist_id=r.dist_id) AS items
      FROM sales_returns r JOIN sales s ON s.id=r.sale_id AND s.dist_id=r.dist_id
      LEFT JOIN customers c ON c.id=s.customer_id AND c.dist_id=s.dist_id
      WHERE r.dist_id=$1 AND (STRPOS(LOWER(s.invoice_number), LOWER($2)) > 0 OR STRPOS(LOWER(COALESCE(c.name, 'Customer umum')), LOWER($2)) > 0)
      ORDER BY r.created_at DESC, r.id DESC LIMIT 100
    `, params)
  ]);
  res.json({ sales: sales.rows, returns: returns.rows });
}));

app.get('/api/sales', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query(`
    SELECT s.id, s.invoice_number, COALESCE(c.name, 'Customer umum') AS customer_name,
      s.source, s.total, s.paid_amount, s.returned_total,
      GREATEST(0, s.total - s.returned_total - s.paid_amount) AS due,
      GREATEST(0, s.paid_amount - s.total + s.returned_total) AS refund_due,
      s.status, s.created_at
    FROM sales s LEFT JOIN customers c ON c.id=s.customer_id AND c.dist_id=s.dist_id
    WHERE s.dist_id=$1
    ORDER BY s.created_at DESC LIMIT 300
  `, [req.user.distId]);
  res.json(rows);
}));

app.get('/api/sales/:id/document', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID transaksi tidak valid.');
  const { rows } = await pool.query(`
    SELECT s.invoice_number, s.created_at, s.total, s.paid_amount, s.returned_total,
      GREATEST(0, s.total - s.returned_total - s.paid_amount) AS due,
      GREATEST(0, s.paid_amount - s.total + s.returned_total) AS refund_due,
      COALESCE(c.name, 'Customer umum') AS customer_name,
      d.nama_dist AS distributor_name, d.alamat AS distributor_address, d.no_telp AS distributor_phone,
      detail.subtotal, detail.order_discount, detail.items
    FROM sales s
    JOIN distributor d ON d.kode_dist=s.dist_id
    LEFT JOIN customers c ON c.id=s.customer_id AND c.dist_id=s.dist_id
    CROSS JOIN LATERAL (
      SELECT COALESCE(SUM(si.subtotal), 0)::text AS subtotal,
        COALESCE(SUM(si.order_discount), 0)::text AS order_discount,
        COALESCE(json_agg(json_build_object(
          'product_name', si.product_name, 'quantity', si.quantity, 'returned_quantity', si.returned_quantity,
          'unit', COALESCE(NULLIF(si.uom_label, ''), p.unit), 'unit_price', si.unit_price::text, 'subtotal', si.subtotal::text
        ) ORDER BY si.product_name, si.uom_level, si.id), '[]'::json) AS items
      FROM sale_items si JOIN products p ON p.id=si.product_id AND p.dist_id=si.dist_id
      WHERE si.sale_id=s.id AND si.dist_id=s.dist_id
    ) detail
    WHERE s.id=$1 AND s.dist_id=$2
  `, [req.params.id, req.user.distId]);
  if (!rows.length) throw httpError(404, 'Transaksi tidak ditemukan.');
  res.json(rows[0]);
}));

app.get('/api/sales/:id/items', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID transaksi tidak valid.');
  const { rows } = await pool.query(`
    SELECT si.id, si.product_id, si.product_name, si.quantity, si.returned_quantity, si.discount_percent,
      si.quantity - si.returned_quantity AS available_quantity, si.unit_price, COALESCE(NULLIF(si.uom_label, ''), p.unit) AS unit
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
  const lines = normalizeSaleLines(req.body?.items);
  const customerId = req.body?.customerId;
  const source = req.body?.source ?? 'admin';
  if (!['android', 'admin'].includes(source)) throw httpError(400, 'Asal order tidak valid.');
  if (!validId(customerId)) throw httpError(400, 'Pilih customer yang valid.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const customer = await client.query('SELECT id FROM customers WHERE id=$1 AND dist_id=$2 FOR SHARE', [customerId, req.user.distId]);
    if (!customer.rowCount) throw httpError(400, 'Customer tidak ditemukan.');
    const lineData = [];
    const stockUpdates = [];
    let grossCents = 0;
    const groups = new Map();
    for (const line of lines) {
      if (!groups.has(line.productId)) groups.set(line.productId, []);
      groups.get(line.productId).push(line);
    }
    for (const [productId, productLines] of groups) {
      const { rows } = await client.query(`
        SELECT p.id, p.name, p.qty_besar, p.qty_tengah, p.qty_kecil, p.price, p.cost,
          ps.satuan_besar, ps.satuan_tengah, ps.satuan_kecil, ps.konv1, ps.konv2
        FROM products p JOIN product_satuan ps ON ps.dist_id=p.dist_id AND ps.kode_product=p.sku
        WHERE p.id=$1 AND p.dist_id=$2 AND p.active FOR UPDATE OF p, ps
      `, [productId, req.user.distId]);
      if (!rows.length) throw httpError(400, 'Produk tidak ditemukan atau sudah dinonaktifkan.');
      const product = rows[0];
      let quantitySmall = 0;
      const entries = productLines.map((line) => {
        const unit = unitFactor(product, line.unitLevel);
        const converted = line.quantity * unit.factor;
        if (!Number.isSafeInteger(converted) || converted > MAX_INTEGER - quantitySmall) {
          throw httpError(400, `Jumlah ${product.name} setelah konversi melebihi batas yang didukung.`);
        }
        quantitySmall += converted;
        return { ...line, unit };
      });
      const stockSmall = stockInSmallest(product);
      if (stockSmall < quantitySmall) throw httpError(409, `Stok ${product.name} tidak mencukupi. Stok saat ini: ${product.qty_besar} ${product.satuan_besar} · ${product.qty_tengah} ${product.satuan_tengah} · ${product.qty_kecil} ${product.satuan_kecil} (total ${stockSmall} ${product.satuan_kecil}).`);
      const tiers = await client.query(`SELECT unit_level, minimum_quantity, discount_percent, discount_amount FROM product_discount_tiers
        WHERE dist_id=$1 AND product_id=$2
          AND (start_date IS NULL OR start_date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date)
          AND (end_date IS NULL OR end_date >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date)`, [req.user.distId, productId]);
      const pricedEntries = entries.map((line) => ({
        ...line, factor: line.unit.factor, baseCents: scaledAmountCents(product.price, line.unit.factor, 'Harga jual')
      }));
      for (const line of pricedEntries) grossCents = addLineAmount(grossCents, line.quantity, line.baseCents);
      const factors = Object.fromEntries(['besar', 'tengah', 'kecil'].map((level) => [level, unitFactor(product, level).factor]));
      const pricing = discountCalculation.product(pricedEntries, tiers.rows, quantitySmall, factors);
      for (let i = 0; i < pricedEntries.length; i++) {
        const line = pricedEntries[i];
        const costCents = saleCostCents(product.cost, line.quantity * line.unit.factor);
        let allocatedQuantity = 0;
        for (const part of pricing.parts[i]) {
          const partCostCents = discountCalculation.returnedShare(costCents, line.quantity, allocatedQuantity, part.quantity);
          lineData.push({ ...line, quantity: part.quantity, product, costCents: partCostCents, unitPriceCents: part.price, points: pricing.tier?.discount_percent ? discountBasisPoints(pricing.tier.discount_percent) : 0 });
          allocatedQuantity += part.quantity;
        }
      }
      stockUpdates.push({ product, remaining: stockSmall - quantitySmall });
    }
    const totalTiers = await client.query(`SELECT minimum_amount, discount_percent, discount_amount FROM total_discount_tiers
      WHERE dist_id=$1
        AND (start_date IS NULL OR start_date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date)
        AND (end_date IS NULL OR end_date >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date)`, [req.user.distId]);
    const orderPricing = discountCalculation.order(grossCents, lineData.map((line) => line.quantity * line.unitPriceCents), totalTiers.rows);
    const totalCents = orderPricing.total;
    const paidCents = toCents(req.body?.paidAmount ?? 0, 'Pembayaran awal');
    if (paidCents > totalCents) throw httpError(400, 'Pembayaran awal melebihi total penjualan.');
    const saleId = crypto.randomUUID();
    const invoiceNumber = `PJ-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const status = totalCents === 0 || paidCents === totalCents ? 'paid' : paidCents === 0 ? 'unpaid' : 'partial';
    await client.query(
      'INSERT INTO sales (id, dist_id, invoice_number, customer_id, source, total, paid_amount, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [saleId, req.user.distId, invoiceNumber, customerId, source, centsToAmount(totalCents), centsToAmount(paidCents), status]
    );
    for (const [index, line] of lineData.entries()) {
      const subtotalCents = line.quantity * line.unitPriceCents;
      await client.query(
        `INSERT INTO sale_items (id, dist_id, sale_id, product_id, product_name, quantity, unit_price, subtotal, uom_level, uom_label, qty_small_per_unit, discount_percent, order_discount, cost_total)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [crypto.randomUUID(), req.user.distId, saleId, line.productId, line.product.name, line.quantity, centsToAmount(line.unitPriceCents), centsToAmount(subtotalCents), line.unitLevel, line.unit.label, line.unit.factor, (line.points / 100).toFixed(2), centsToAmount(orderPricing.shares[index]), centsToAmount(line.costCents)]
      );
    }
    for (const stock of stockUpdates) await updateProductStock(client, stock.product, stock.remaining, req.user.distId);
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
    SELECT s.id, s.invoice_number, COALESCE(c.name, 'Customer umum') AS customer_name,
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
        'SELECT id, product_id, product_name, quantity, returned_quantity, unit_price, order_discount, qty_small_per_unit, cost_total FROM sale_items WHERE id=$1 AND sale_id=$2 AND dist_id=$3 FOR UPDATE',
        [item.saleItemId, sale.id, req.user.distId]
      );
      if (!rows.length) throw httpError(400, 'Barang tidak ditemukan pada transaksi.');
      const line = rows[0];
      if (line.returned_quantity + quantity > line.quantity) throw httpError(400, `Jumlah retur melebihi barang terjual untuk ${line.product_name}.`);
      const unitPriceCents = toCents(line.unit_price, 'Harga barang');
      const share = discountCalculation.returnedShare(toCents(line.order_discount, 'Diskon transaksi'), line.quantity, line.returned_quantity, quantity);
      const subtotalCents = unitPriceCents * quantity - share;
      returnCents = addLineAmount(returnCents, 1, subtotalCents);
      const costCents = line.cost_total === null ? null : discountCalculation.returnedShare(
        Math.round(Number(line.cost_total) * 100), line.quantity, line.returned_quantity, quantity
      );
      returnLines.push({ ...line, quantity, unitPriceCents, subtotalCents, costCents });
    }
    const returnId = crypto.randomUUID();
    await client.query('INSERT INTO sales_returns (id, dist_id, sale_id, reason, total) VALUES ($1, $2, $3, $4, $5)', [returnId, req.user.distId, sale.id, reason, centsToAmount(returnCents)]);
    let returnedUnits = 0;
    for (const line of returnLines.sort((a, b) => a.product_id.localeCompare(b.product_id))) {
      const { rows: products } = await client.query(`
        SELECT p.id, p.name, p.qty_besar, p.qty_tengah, p.qty_kecil,
          ps.konv1, ps.konv2
        FROM products p JOIN product_satuan ps ON ps.dist_id=p.dist_id AND ps.kode_product=p.sku
        WHERE p.id=$1 AND p.dist_id=$2 FOR UPDATE OF p, ps
      `, [line.product_id, req.user.distId]);
      if (!products.length) throw httpError(400, `Produk ${line.product_name} tidak ditemukan.`);
      const product = products[0];
      const stockSmall = stockInSmallest(product);
      const quantitySmall = line.quantity * line.qty_small_per_unit;
      if (!Number.isSafeInteger(quantitySmall) || quantitySmall > MAX_INTEGER - stockSmall) {
        throw httpError(400, `Stok ${product.name} melebihi batas yang didukung.`);
      }
      await client.query(
        'INSERT INTO return_items (id, dist_id, return_id, sale_item_id, product_id, product_name, quantity, unit_price, subtotal, cost_total) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
        [crypto.randomUUID(), req.user.distId, returnId, line.id, line.product_id, line.product_name, line.quantity, centsToAmount(line.unitPriceCents), centsToAmount(line.subtotalCents), line.costCents === null ? null : centsToAmount(line.costCents)]
      );
      await client.query('UPDATE sale_items SET returned_quantity=returned_quantity+$2 WHERE id=$1 AND dist_id=$3', [line.id, line.quantity, req.user.distId]);
      await updateProductStock(client, product, stockSmall + quantitySmall, req.user.distId);
      returnedUnits += line.quantity;
    }
    const { rows: totals } = await client.query(
      'SELECT COALESCE(SUM(quantity), 0)::BIGINT AS sold, COALESCE(SUM(returned_quantity), 0)::BIGINT AS returned FROM sale_items WHERE sale_id=$1 AND dist_id=$2',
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

function reportPeriod(query) {
  const today = new Date().toISOString().slice(0, 10);
  const from = typeof query.from === 'string' ? query.from : today.slice(0, 8) + '01';
  const to = typeof query.to === 'string' ? query.to : today;
  const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!isDate(from) || !isDate(to) || from > to) {
    throw httpError(400, 'Periode laporan tidak valid.');
  }
  return { from, to };
}

app.get('/api/expense-types/export', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query('SELECT name FROM expense_types WHERE dist_id=$1 ORDER BY LOWER(name), id', [req.user.distId]);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'WS Distribusi';
  const sheet = workbook.addWorksheet('Master Biaya');
  sheet.addRow(['Jenis Biaya']);
  rows.forEach((row) => sheet.addRow([row.name]));
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7F2EB' } };
  sheet.getRow(1).alignment = { horizontal: 'center' };
  sheet.getColumn(1).width = 40;
  sheet.autoFilter = { from: 'A1', to: 'A1' };
  await sendXlsx(res, workbook, 'master-biaya.xlsx');
}));

app.get('/api/expense-types', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { rows } = await pool.query('SELECT id, name FROM expense_types WHERE dist_id=$1 ORDER BY LOWER(name), id', [req.user.distId]);
  res.json(rows);
}));

async function saveExpenseType(req, res) {
  await ensureSchema();
  const name = validateText(req.body?.name, 'Nama jenis biaya', 100);
  const editing = req.method === 'PUT';
  if (editing && !validId(req.params.id)) throw httpError(400, 'ID jenis biaya tidak valid.');
  const result = editing
    ? await pool.query('UPDATE expense_types SET name=$3 WHERE id=$1 AND dist_id=$2 RETURNING id, name', [req.params.id, req.user.distId, name])
    : await pool.query('INSERT INTO expense_types (id, dist_id, name) VALUES ($1, $2, $3) RETURNING id, name', [crypto.randomUUID(), req.user.distId, name]);
  if (!result.rowCount) throw httpError(404, 'Jenis biaya tidak ditemukan.');
  res.status(editing ? 200 : 201).json(result.rows[0]);
}

app.post('/api/expense-types', requireAdmin, asyncRoute(saveExpenseType));
app.put('/api/expense-types/:id', requireAdmin, asyncRoute(saveExpenseType));
app.delete('/api/expense-types/:id', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID jenis biaya tidak valid.');
  try {
    const result = await pool.query('DELETE FROM expense_types WHERE id=$1 AND dist_id=$2', [req.params.id, req.user.distId]);
    if (!result.rowCount) throw httpError(404, 'Jenis biaya tidak ditemukan.');
  } catch (error) {
    if (error.code === '23503' && error.constraint === 'operating_expenses_type_fk') {
      throw httpError(409, 'Jenis biaya sudah digunakan dan tidak dapat dihapus.');
    }
    throw error;
  }
  res.sendStatus(204);
}));

app.get('/api/expenses', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { from, to } = reportPeriod(req.query);
  const { rows } = await pool.query(`
    SELECT e.id, TO_CHAR(e.expense_date, 'YYYY-MM-DD') AS expense_date, e.description, e.amount,
      e.expense_type_id, t.name AS expense_type_name
    FROM operating_expenses e LEFT JOIN expense_types t ON t.id=e.expense_type_id AND t.dist_id=e.dist_id
    WHERE e.dist_id=$1 AND e.expense_date BETWEEN $2::date AND $3::date
    ORDER BY e.expense_date DESC, e.created_at DESC, e.id
  `, [req.user.distId, from, to]);
  res.json(rows);
}));

async function saveExpense(req, res) {
  await ensureSchema();
  const expenseDate = validateOptionalDate(req.body?.expenseDate, 'Tanggal biaya');
  if (!expenseDate) throw httpError(400, 'Tanggal biaya wajib diisi.');
  if (req.body?.description !== undefined && typeof req.body.description !== 'string') throw httpError(400, 'Keterangan tidak valid.');
  const description = req.body?.description === undefined ? null : validateText(req.body.description, 'Keterangan', 200, false);
  const amount = centsToAmount(strictPositiveAmount(req.body?.amount, 'Nominal biaya'));
  const typeProvided = req.body?.expenseTypeId !== undefined;
  const typeId = req.body?.expenseTypeId;
  if (typeProvided && !validId(typeId)) throw httpError(400, 'Pilih jenis biaya yang valid.');
  if (typeProvided) {
    const type = await pool.query('SELECT id FROM expense_types WHERE id=$1 AND dist_id=$2', [typeId, req.user.distId]);
    if (!type.rowCount) throw httpError(400, 'Jenis biaya tidak ditemukan.');
  }
  const editing = req.method === 'PUT';
  if (editing && !validId(req.params.id)) throw httpError(400, 'ID biaya tidak valid.');
  const result = editing
    ? await pool.query(`UPDATE operating_expenses SET expense_date=$3, description=COALESCE($4, description), amount=$5,
        expense_type_id=CASE WHEN $6::boolean THEN $7::uuid ELSE expense_type_id END
        WHERE id=$1 AND dist_id=$2 RETURNING id`, [req.params.id, req.user.distId, expenseDate, description, amount, typeProvided, typeId || null])
    : await pool.query(`INSERT INTO operating_expenses (id, dist_id, expense_date, description, amount, expense_type_id)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [crypto.randomUUID(), req.user.distId, expenseDate, description || '', amount, typeId || null]);
  if (!result.rowCount) throw httpError(404, 'Biaya tidak ditemukan.');
  res.status(editing ? 200 : 201).json({ id: result.rows[0].id });
}

app.post('/api/expenses', requireAdmin, asyncRoute(saveExpense));
app.put('/api/expenses/:id', requireAdmin, asyncRoute(saveExpense));
app.delete('/api/expenses/:id', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  if (!validId(req.params.id)) throw httpError(400, 'ID biaya tidak valid.');
  const result = await pool.query('DELETE FROM operating_expenses WHERE id=$1 AND dist_id=$2', [req.params.id, req.user.distId]);
  if (!result.rowCount) throw httpError(404, 'Biaya tidak ditemukan.');
  res.sendStatus(204);
}));

app.get('/api/reports/profit-loss', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { from, to } = reportPeriod(req.query);
  const { rows } = await pool.query(`
    WITH sale_values AS (
      SELECT COALESCE(SUM(total), 0) AS revenue FROM sales
      WHERE dist_id=$3 AND created_at >= $1::date AND created_at < $2::date + INTERVAL '1 day'
    ), sale_cost AS (
      SELECT COALESCE(SUM(ROUND(p.cost * si.quantity * si.qty_small_per_unit, 2)), 0) AS cost
      FROM sale_items si JOIN sales s ON s.id=si.sale_id AND s.dist_id=si.dist_id
      JOIN products p ON p.id=si.product_id AND p.dist_id=si.dist_id
      WHERE si.dist_id=$3 AND s.created_at >= $1::date AND s.created_at < $2::date + INTERVAL '1 day'
    ), return_values AS (
      SELECT COALESCE(SUM(total), 0) AS revenue FROM sales_returns
      WHERE dist_id=$3 AND created_at >= $1::date AND created_at < $2::date + INTERVAL '1 day'
    ), return_cost AS (
      SELECT COALESCE(SUM(ROUND(p.cost * ri.quantity * si.qty_small_per_unit, 2)), 0) AS cost
      FROM return_items ri JOIN sales_returns sr ON sr.id=ri.return_id AND sr.dist_id=ri.dist_id
      JOIN sale_items si ON si.id=ri.sale_item_id AND si.dist_id=ri.dist_id
      JOIN products p ON p.id=ri.product_id AND p.dist_id=ri.dist_id
      WHERE ri.dist_id=$3 AND sr.created_at >= $1::date AND sr.created_at < $2::date + INTERVAL '1 day'
    ), expenses AS (
      SELECT COALESCE(SUM(amount), 0) AS total FROM operating_expenses
      WHERE dist_id=$3 AND expense_date BETWEEN $1::date AND $2::date
    ), days AS (
      SELECT d::date AS date
      FROM generate_series($1::date, $2::date, INTERVAL '1 day') d
    ), daily_sales AS (
      SELECT created_at::date AS date, COALESCE(SUM(total), 0) AS revenue
      FROM sales
      WHERE dist_id=$3 AND created_at >= $1::date AND created_at < $2::date + INTERVAL '1 day'
      GROUP BY created_at::date
    ), daily_sale_cost AS (
      SELECT s.created_at::date AS date,
        COALESCE(SUM(ROUND(p.cost * si.quantity * si.qty_small_per_unit, 2)), 0) AS cost
      FROM sale_items si JOIN sales s ON s.id=si.sale_id AND s.dist_id=si.dist_id
      JOIN products p ON p.id=si.product_id AND p.dist_id=si.dist_id
      WHERE si.dist_id=$3 AND s.created_at >= $1::date AND s.created_at < $2::date + INTERVAL '1 day'
      GROUP BY s.created_at::date
    ), daily_returns AS (
      SELECT created_at::date AS date, COALESCE(SUM(total), 0) AS revenue
      FROM sales_returns
      WHERE dist_id=$3 AND created_at >= $1::date AND created_at < $2::date + INTERVAL '1 day'
      GROUP BY created_at::date
    ), daily_return_cost AS (
      SELECT sr.created_at::date AS date,
        COALESCE(SUM(ROUND(p.cost * ri.quantity * si.qty_small_per_unit, 2)), 0) AS cost
      FROM return_items ri JOIN sales_returns sr ON sr.id=ri.return_id AND sr.dist_id=ri.dist_id
      JOIN sale_items si ON si.id=ri.sale_item_id AND si.dist_id=ri.dist_id
      JOIN products p ON p.id=ri.product_id AND p.dist_id=ri.dist_id
      WHERE ri.dist_id=$3 AND sr.created_at >= $1::date AND sr.created_at < $2::date + INTERVAL '1 day'
      GROUP BY sr.created_at::date
    ), daily_expenses AS (
      SELECT expense_date AS date, COALESCE(SUM(amount), 0) AS total
      FROM operating_expenses
      WHERE dist_id=$3 AND expense_date BETWEEN $1::date AND $2::date
      GROUP BY expense_date
    ), daily AS (
      SELECT d.date,
        COALESCE(ds.revenue, 0) AS sales,
        COALESCE(dr.revenue, 0) AS returns,
        COALESCE(ds.revenue, 0)-COALESCE(dr.revenue, 0) AS net_sales,
        COALESCE(dsc.cost, 0) AS sale_cost,
        COALESCE(drc.cost, 0) AS return_cost,
        COALESCE(dsc.cost, 0)-COALESCE(drc.cost, 0) AS cost_of_sales,
        COALESCE(de.total, 0) AS expenses,
        (ds.date IS NOT NULL OR dr.date IS NOT NULL OR de.date IS NOT NULL) AS active
      FROM days d
      LEFT JOIN daily_sales ds ON ds.date=d.date
      LEFT JOIN daily_returns dr ON dr.date=d.date
      LEFT JOIN daily_sale_cost dsc ON dsc.date=d.date
      LEFT JOIN daily_return_cost drc ON drc.date=d.date
      LEFT JOIN daily_expenses de ON de.date=d.date
    )
    SELECT sv.revenue::text AS sales, rv.revenue::text AS returns,
      (sv.revenue-rv.revenue)::text AS net_sales, e.total::text AS expenses,
      (sc.cost-rc.cost)::text AS cost_of_sales,
      (sv.revenue-rv.revenue-sc.cost+rc.cost)::text AS gross_profit,
      (sv.revenue-rv.revenue-sc.cost+rc.cost-e.total)::text AS net_profit,
      (SELECT COUNT(*)::integer FROM daily WHERE active) AS active_days,
      (SELECT ROUND(SUM(sales) / NULLIF(COUNT(*) FILTER (WHERE active), 0), 2)::text FROM daily) AS average_sales_per_day,
      (SELECT ROUND(SUM(net_sales-cost_of_sales-expenses) / NULLIF(COUNT(*) FILTER (WHERE active), 0), 2)::text FROM daily) AS average_net_profit_per_day,
      COALESCE((
        SELECT json_agg(json_build_object(
          'date', to_char(daily.date, 'YYYY-MM-DD'),
          'sales', daily.sales,
          'returns', daily.returns,
          'net_sales', daily.net_sales,
          'cost_of_sales', daily.cost_of_sales,
          'gross_profit', daily.net_sales-daily.cost_of_sales,
          'expenses', daily.expenses,
          'net_profit', daily.net_sales-daily.cost_of_sales-daily.expenses
        ) ORDER BY daily.date)
        FROM daily
      ), '[]'::json) AS daily
    FROM sale_values sv, sale_cost sc, return_values rv, return_cost rc, expenses e
  `, [from, to, req.user.distId]);
  res.json({ from, to, ...rows[0] });
}));

app.get('/api/reports/profit-loss/export', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const format = String(req.query.format || '').toLowerCase();
  if (!['csv', 'xlsx'].includes(format)) throw httpError(400, 'Format ekspor tidak valid.');
  const { from, to } = reportPeriod(req.query);
  const { rows } = await pool.query(`
    WITH days AS (
      SELECT d::date AS date FROM generate_series($1::date, $2::date, INTERVAL '1 day') d
    ), daily_sales AS (
      SELECT created_at::date AS date, COALESCE(SUM(total), 0) AS revenue
      FROM sales WHERE dist_id=$3 AND created_at >= $1::date AND created_at < $2::date + INTERVAL '1 day'
      GROUP BY created_at::date
    ), daily_sale_cost AS (
      SELECT s.created_at::date AS date,
        COALESCE(SUM(ROUND(p.cost * si.quantity * si.qty_small_per_unit, 2)), 0) AS cost
      FROM sale_items si JOIN sales s ON s.id=si.sale_id AND s.dist_id=si.dist_id
      JOIN products p ON p.id=si.product_id AND p.dist_id=si.dist_id
      WHERE si.dist_id=$3 AND s.created_at >= $1::date AND s.created_at < $2::date + INTERVAL '1 day'
      GROUP BY s.created_at::date
    ), daily_returns AS (
      SELECT created_at::date AS date, COALESCE(SUM(total), 0) AS revenue
      FROM sales_returns WHERE dist_id=$3 AND created_at >= $1::date AND created_at < $2::date + INTERVAL '1 day'
      GROUP BY created_at::date
    ), daily_return_cost AS (
      SELECT sr.created_at::date AS date,
        COALESCE(SUM(ROUND(p.cost * ri.quantity * si.qty_small_per_unit, 2)), 0) AS cost
      FROM return_items ri JOIN sales_returns sr ON sr.id=ri.return_id AND sr.dist_id=ri.dist_id
      JOIN sale_items si ON si.id=ri.sale_item_id AND si.dist_id=ri.dist_id
      JOIN products p ON p.id=ri.product_id AND p.dist_id=ri.dist_id
      WHERE ri.dist_id=$3 AND sr.created_at >= $1::date AND sr.created_at < $2::date + INTERVAL '1 day'
      GROUP BY sr.created_at::date
    ), daily_expenses AS (
      SELECT expense_date AS date, COALESCE(SUM(amount), 0) AS total
      FROM operating_expenses WHERE dist_id=$3 AND expense_date BETWEEN $1::date AND $2::date
      GROUP BY expense_date
    )
    SELECT d.date,
      COALESCE(ds.revenue, 0) AS sales,
      COALESCE(dr.revenue, 0) AS returns,
      COALESCE(ds.revenue, 0)-COALESCE(dr.revenue, 0) AS net_sales,
      COALESCE(dsc.cost, 0)-COALESCE(drc.cost, 0) AS cost_of_sales,
      COALESCE(ds.revenue, 0)-COALESCE(dr.revenue, 0)-COALESCE(dsc.cost, 0)+COALESCE(drc.cost, 0) AS gross_profit,
      COALESCE(de.total, 0) AS expenses,
      COALESCE(ds.revenue, 0)-COALESCE(dr.revenue, 0)-COALESCE(dsc.cost, 0)+COALESCE(drc.cost, 0)-COALESCE(de.total, 0) AS net_profit,
      COUNT(*) FILTER (WHERE ds.date IS NOT NULL OR dr.date IS NOT NULL OR de.date IS NOT NULL) OVER ()::integer AS active_days,
      ROUND(SUM(COALESCE(ds.revenue, 0)) OVER () /
        NULLIF(COUNT(*) FILTER (WHERE ds.date IS NOT NULL OR dr.date IS NOT NULL OR de.date IS NOT NULL) OVER (), 0), 2)::text AS average_sales_per_day,
      ROUND(SUM(COALESCE(ds.revenue, 0)-COALESCE(dr.revenue, 0)-COALESCE(dsc.cost, 0)+COALESCE(drc.cost, 0)-COALESCE(de.total, 0)) OVER () /
        NULLIF(COUNT(*) FILTER (WHERE ds.date IS NOT NULL OR dr.date IS NOT NULL OR de.date IS NOT NULL) OVER (), 0), 2)::text AS average_net_profit_per_day
    FROM days d
    LEFT JOIN daily_sales ds ON ds.date=d.date
    LEFT JOIN daily_sale_cost dsc ON dsc.date=d.date
    LEFT JOIN daily_returns dr ON dr.date=d.date
    LEFT JOIN daily_return_cost drc ON drc.date=d.date
    LEFT JOIN daily_expenses de ON de.date=d.date
    ORDER BY d.date
  `, [from, to, req.user.distId]);

  const headers = ['Tanggal', 'Penjualan', 'Retur penjualan', 'Penjualan bersih', 'HPP bersih', 'Laba kotor', 'Biaya operasional', 'Laba / rugi bersih'];
  const data = rows.map((row) => [
    row.date instanceof Date ? row.date.toISOString().slice(0, 10) : String(row.date).slice(0, 10),
    Number(row.sales), Number(row.returns), Number(row.net_sales), Number(row.cost_of_sales),
    Number(row.gross_profit), Number(row.expenses), Number(row.net_profit)
  ]);
  const averages = [
    ['Hari aktif', rows[0].active_days],
    ['Rata-rata penjualan per hari aktif', rows[0].average_sales_per_day === null ? 'Tidak tersedia' : Number(rows[0].average_sales_per_day)],
    ['Rata-rata laba / rugi bersih per hari aktif', rows[0].average_net_profit_per_day === null ? 'Tidak tersedia' : Number(rows[0].average_net_profit_per_day)]
  ];
  const filename = `laporan-rugi-laba-${from}-${to}.${format}`;

  if (format === 'csv') {
    const csvEscape = (value) => {
      const text = String(value ?? '');
      return /[",;\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const summary = [
      ['Periode', from, 'sampai', to],
      ['Ringkasan', 'Nilai'],
      ['Penjualan', data.reduce((sum, row) => sum + row[1], 0)],
      ['Retur penjualan', data.reduce((sum, row) => sum + row[2], 0)],
      ['Penjualan bersih', data.reduce((sum, row) => sum + row[3], 0)],
      ['HPP bersih', data.reduce((sum, row) => sum + row[4], 0)],
      ['Laba kotor', data.reduce((sum, row) => sum + row[5], 0)],
      ['Biaya operasional', data.reduce((sum, row) => sum + row[6], 0)],
      ['Laba / rugi bersih', data.reduce((sum, row) => sum + row[7], 0)],
      ...averages,
      [],
      headers,
      ...data
    ];
    const csv = '\uFEFF' + summary.map((row) => row.map(csvEscape).join(',')).join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(csv);
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'WS Distribusi';
  const detail = workbook.addWorksheet('Rugi Laba Harian');
  detail.addRow([`Laporan Rugi Laba (${from} sampai ${to})`]);
  detail.mergeCells('A1:H1');
  detail.getRow(1).font = { bold: true, size: 14 };
  detail.addRow(headers);
  detail.addRow([]);
  data.forEach((row) => detail.addRow(row));
  detail.getRow(2).font = { bold: true };
  detail.getRow(2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7F2EB' } };
  detail.getRow(2).alignment = { horizontal: 'center' };
  detail.columns.forEach((column) => { column.width = 22; });
  detail.columns.slice(1).forEach((column) => {
    column.numFmt = '#,##0.00';
  });
  detail.autoFilter = { from: 'A2', to: 'H2' };
  detail.eachRow((row) => row.eachCell((cell) => { cell.border = { bottom: { style: 'thin', color: { argb: 'FFDDE5DF' } } }; }));

  const summary = workbook.addWorksheet('Ringkasan');
  summary.addRow(['Periode', `${from} sampai ${to}`]);
  summary.addRow(['Keterangan', 'Nilai']);
  [
    ['Penjualan', data.reduce((sum, row) => sum + row[1], 0)],
    ['Retur penjualan', data.reduce((sum, row) => sum + row[2], 0)],
    ['Penjualan bersih', data.reduce((sum, row) => sum + row[3], 0)],
    ['HPP bersih', data.reduce((sum, row) => sum + row[4], 0)],
    ['Laba kotor', data.reduce((sum, row) => sum + row[5], 0)],
    ['Biaya operasional', data.reduce((sum, row) => sum + row[6], 0)],
    ['Laba / rugi bersih', data.reduce((sum, row) => sum + row[7], 0)],
    ...averages
  ].forEach((row) => summary.addRow(row));
  summary.getRow(2).font = { bold: true };
  summary.getColumn(1).width = 24;
  summary.getColumn(2).width = 20;
  summary.getColumn(2).numFmt = '#,##0.00';

  const buffer = await workbook.xlsx.writeBuffer();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(Buffer.from(buffer));
}));

app.get('/api/reports', requireAdmin, asyncRoute(async (req, res) => {
  await ensureSchema();
  const { from, to } = reportPeriod(req.query);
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
      SUM((quantity-returned_quantity)*unit_price - order_discount + TRUNC(order_discount * returned_quantity / quantity, 2)) AS revenue FROM sale_items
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

const financialReportDefinitions = {
  sales: {
    worksheet: 'Penjualan',
    filename: 'laporan-penjualan.xlsx',
    headers: ['Tanggal', 'No. faktur', 'Customer', 'Penjualan', 'Retur', 'Dibayar', 'Sisa piutang', 'Status', 'Sumber'],
    moneyColumns: [4, 5, 6, 7],
    values: (row) => [row.date, row.invoice_number, row.customer_name, Number(row.total), Number(row.returned_total),
      Number(row.paid_amount), Number(row.due), row.status, row.source],
    query: (distId, from, to) => pool.query(`SELECT to_char(s.created_at, 'YYYY-MM-DD') AS date, s.invoice_number,
      COALESCE(c.name, 'Customer umum') AS customer_name, s.total, s.returned_total, s.paid_amount,
      GREATEST(0, s.total - s.returned_total - s.paid_amount) AS due,
      CASE s.status WHEN 'unpaid' THEN 'Belum lunas' WHEN 'partial' THEN 'Sebagian dibayar'
        WHEN 'paid' THEN 'Lunas' WHEN 'partially_returned' THEN 'Sebagian retur' WHEN 'returned' THEN 'Diretur'
        ELSE s.status END AS status,
      CASE s.source WHEN 'android' THEN 'Aplikasi SFA' ELSE 'Admin' END AS source
      FROM sales s LEFT JOIN customers c ON c.id=s.customer_id AND c.dist_id=s.dist_id
      WHERE s.dist_id=$3 AND s.created_at >= $1::date AND s.created_at < $2::date + INTERVAL '1 day'
      ORDER BY s.created_at DESC, s.id DESC`, [from, to, distId])
  },
  receivables: {
    worksheet: 'Piutang',
    filename: 'laporan-piutang.xlsx',
    headers: ['Tanggal', 'No. faktur', 'Customer', 'Penjualan', 'Retur', 'Dibayar', 'Sisa piutang'],
    moneyColumns: [4, 5, 6, 7],
    values: (row) => [row.date, row.invoice_number, row.customer_name, Number(row.total), Number(row.returned_total),
      Number(row.paid_amount), Number(row.due)],
    query: (distId, from, to) => pool.query(`SELECT to_char(s.created_at, 'YYYY-MM-DD') AS date, s.invoice_number,
      COALESCE(c.name, 'Customer umum') AS customer_name, s.total, s.returned_total, s.paid_amount,
      GREATEST(0, s.total - s.returned_total - s.paid_amount) AS due
      FROM sales s LEFT JOIN customers c ON c.id=s.customer_id AND c.dist_id=s.dist_id
      WHERE s.dist_id=$3 AND s.created_at >= $1::date AND s.created_at < $2::date + INTERVAL '1 day'
        AND GREATEST(0, s.total - s.returned_total - s.paid_amount) > 0
      ORDER BY s.created_at DESC, s.id DESC`, [from, to, distId])
  },
  payables: {
    worksheet: 'Hutang',
    filename: 'laporan-hutang.xlsx',
    headers: ['Tanggal PO', 'No. PO', 'Supplier', 'Total PO', 'Penerimaan barang', 'Dibayar', 'Saldo hutang'],
    moneyColumns: [4, 6, 7],
    values: (row) => [row.date, row.reference, row.supplier_name, Number(row.total), row.receipt_status, Number(row.paid_amount), Number(row.debt)],
    query: (distId, from, to) => pool.query(`SELECT to_char(p.created_at, 'YYYY-MM-DD') AS date, p.reference,
      s.name AS supplier_name, p.total, COALESCE(pay.paid_amount, 0) AS paid_amount,
      p.total - COALESCE(pay.paid_amount, 0) AS debt,
      CASE WHEN BOOL_AND(i.received_quantity=i.quantity) THEN 'Lengkap'
        WHEN BOOL_OR(i.received_quantity > 0) THEN 'Sebagian' ELSE 'Belum diterima' END AS receipt_status
      FROM purchases p JOIN suppliers s ON s.id=p.supplier_id AND s.dist_id=p.dist_id
      LEFT JOIN purchase_items i ON i.purchase_id=p.id AND i.dist_id=p.dist_id
      LEFT JOIN LATERAL (
        SELECT SUM(amount) AS paid_amount FROM purchase_payments WHERE dist_id=p.dist_id AND purchase_id=p.id
      ) pay ON TRUE
      WHERE p.dist_id=$3 AND p.created_at >= $1::date AND p.created_at < $2::date + INTERVAL '1 day'
      GROUP BY p.id, p.reference, s.name, pay.paid_amount
      ORDER BY p.created_at DESC, p.id DESC`, [from, to, distId])
  }
};

for (const [type, definition] of Object.entries(financialReportDefinitions)) {
  app.get(`/api/reports/${type}`, requireAdmin, asyncRoute(async (req, res) => {
    await ensureSchema();
    const { from, to } = reportPeriod(req.query);
    const { rows } = await definition.query(req.user.distId, from, to);
    res.json({ from, to, rows });
  }));
  app.get(`/api/reports/${type}/export`, requireAdmin, asyncRoute(async (req, res) => {
    await ensureSchema();
    const { from, to } = reportPeriod(req.query);
    const { rows } = await definition.query(req.user.distId, from, to);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'WS Distribusi';
    const sheet = workbook.addWorksheet(definition.worksheet);
    sheet.addRow(definition.headers);
    rows.forEach((row) => sheet.addRow(definition.values(row)));
    sheet.getRow(1).font = { bold: true };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7F2EB' } };
    sheet.getRow(1).alignment = { horizontal: 'center' };
    sheet.columns = definition.headers.map((header, index) => ({
      width: Math.max(14, Math.min(32, header.length + 4)),
      ...(definition.moneyColumns.includes(index + 1) ? { style: { numFmt: '#,##0.00' } } : {})
    }));
    sheet.autoFilter = { from: 'A1', to: `${String.fromCharCode(64 + definition.headers.length)}1` };
    await sendXlsx(res, workbook, definition.filename);
  }));
}

app.use((error, req, res, next) => {
  if (!res.headersSent) {
    if (error.code === '23503' && error.constraint === 'operating_expenses_type_fk') {
      res.status(409).json({ error: 'Jenis biaya tidak tersedia atau sudah digunakan.' });
      return;
    }
    if (error.code !== '23505') console.error(error);
    const status = error.status || (error.code === '23505' ? 409 : 500);
    const message = error.code === '23505'
      ? error.constraint === 'users_email_lower_unique' ? 'Email sudah terdaftar.'
        : error.constraint === 'expense_types_dist_name_uidx' ? 'Jenis biaya sudah tersedia.'
        : error.constraint === 'uom_pkey' ? 'UOM sudah digunakan.'
        : ['products_sku_key', 'products_dist_id_sku_uidx'].includes(error.constraint) ? 'SKU sudah digunakan.'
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
