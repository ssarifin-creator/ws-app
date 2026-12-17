-- WS Distribusi Database Schema
-- Complete schema for distribution management system

-- Drop existing tables if they exist
DROP TABLE IF EXISTS ws_dist.return_items CASCADE;
DROP TABLE IF EXISTS ws_dist.sales_returns CASCADE;
DROP TABLE IF EXISTS ws_dist.payments CASCADE;
DROP TABLE IF EXISTS ws_dist.sale_items CASCADE;
DROP TABLE IF EXISTS ws_dist.sales CASCADE;
DROP TABLE IF EXISTS ws_dist.purchase_receipt_items CASCADE;
DROP TABLE IF EXISTS ws_dist.purchase_receipts CASCADE;
DROP TABLE IF EXISTS ws_dist.purchase_items CASCADE;
DROP TABLE IF EXISTS ws_dist.purchases CASCADE;
DROP TABLE IF EXISTS ws_dist.customers CASCADE;
DROP TABLE IF EXISTS ws_dist.suppliers CASCADE;
DROP TABLE IF EXISTS ws_dist.product_satuan CASCADE;
DROP TABLE IF EXISTS ws_dist.products CASCADE;
DROP TABLE IF EXISTS ws_dist.uom CASCADE;
DROP TABLE IF EXISTS ws_dist.password_reset_tokens CASCADE;
DROP TABLE IF EXISTS ws_dist.users CASCADE;
DROP TABLE IF EXISTS ws_dist.distributor CASCADE;

-- Create Distributor table (master data)
CREATE TABLE ws_dist.distributor (
  kode_dist UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  nama_dist TEXT NOT NULL,
  alamat TEXT,
  owner TEXT,
  no_telp TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Users management
CREATE TABLE ws_dist.users (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX users_email_lower_unique ON ws_dist.users (LOWER(email));

-- Password reset tokens
CREATE TABLE ws_dist.password_reset_tokens (
  user_id UUID PRIMARY KEY REFERENCES ws_dist.users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

-- Unit of Measure (UOM)
CREATE TABLE ws_dist.uom (
  uom VARCHAR(32) PRIMARY KEY,
  keterangan TEXT NOT NULL DEFAULT '',
  CHECK (BTRIM(uom) <> '')
);

-- Product Master
CREATE TABLE ws_dist.products (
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

-- Product Units per Distributor
CREATE TABLE ws_dist.product_satuan (
  dist_id UUID NOT NULL REFERENCES ws_dist.distributor(kode_dist) ON DELETE CASCADE,
  kode_product TEXT NOT NULL,
  satuan_besar TEXT NOT NULL,
  satuan_tengah TEXT NOT NULL,
  satuan_kecil TEXT NOT NULL,
  konv1 INTEGER NOT NULL CHECK (konv1 > 0),
  konv2 INTEGER NOT NULL CHECK (konv2 > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (dist_id, kode_product)
);

-- Supplier Master
CREATE TABLE ws_dist.suppliers (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  contact_name TEXT,
  phone TEXT,
  address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Customer Master
CREATE TABLE ws_dist.customers (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT,
  address TEXT,
  latitude DOUBLE PRECISION CHECK (latitude BETWEEN -90 AND 90),
  longitude DOUBLE PRECISION CHECK (longitude BETWEEN -180 AND 180),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Purchase Order
CREATE TABLE ws_dist.purchases (
  id UUID PRIMARY KEY,
  dist_id UUID NOT NULL REFERENCES ws_dist.distributor(kode_dist) ON DELETE CASCADE,
  reference TEXT NOT NULL UNIQUE,
  supplier_id UUID NOT NULL REFERENCES ws_dist.suppliers(id),
  total NUMERIC(14, 2) NOT NULL CHECK (total >= 0),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (dist_id, id)
);

-- Purchase Order Items
CREATE TABLE ws_dist.purchase_items (
  id UUID PRIMARY KEY,
  dist_id UUID NOT NULL REFERENCES ws_dist.distributor(kode_dist) ON DELETE CASCADE,
  purchase_id UUID NOT NULL REFERENCES ws_dist.purchases(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES ws_dist.products(id),
  product_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  received_quantity INTEGER NOT NULL DEFAULT 0,
  unit_cost NUMERIC(14, 2) NOT NULL CHECK (unit_cost >= 0),
  uom_level TEXT NOT NULL DEFAULT 'kecil',
  uom_label TEXT NOT NULL DEFAULT '',
  qty_small_per_unit INTEGER NOT NULL DEFAULT 1 CHECK (qty_small_per_unit > 0),
  subtotal NUMERIC(14, 2) NOT NULL CHECK (subtotal >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT purchase_items_received_quantity_check CHECK (received_quantity >= 0 AND received_quantity <= quantity),
  UNIQUE (dist_id, purchase_id, id)
);

-- Purchase Receipts (tracking received goods)
CREATE TABLE ws_dist.purchase_receipts (
  id UUID PRIMARY KEY,
  dist_id UUID NOT NULL REFERENCES ws_dist.distributor(kode_dist),
  purchase_id UUID NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (dist_id, id, purchase_id),
  FOREIGN KEY (dist_id, purchase_id) REFERENCES ws_dist.purchases (dist_id, id) ON DELETE CASCADE
);

-- Purchase Receipt Items
CREATE TABLE ws_dist.purchase_receipt_items (
  id UUID PRIMARY KEY,
  dist_id UUID NOT NULL REFERENCES ws_dist.distributor(kode_dist),
  receipt_id UUID NOT NULL,
  purchase_id UUID NOT NULL,
  purchase_item_id UUID NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (dist_id, receipt_id, purchase_id) REFERENCES ws_dist.purchase_receipts (dist_id, id, purchase_id),
  FOREIGN KEY (dist_id, purchase_id, purchase_item_id) REFERENCES ws_dist.purchase_items (dist_id, purchase_id, id),
  UNIQUE (receipt_id, purchase_item_id)
);

-- Sales/Invoice
CREATE TABLE ws_dist.sales (
  id UUID PRIMARY KEY,
  dist_id UUID NOT NULL REFERENCES ws_dist.distributor(kode_dist) ON DELETE CASCADE,
  invoice_number TEXT NOT NULL UNIQUE,
  customer_id UUID REFERENCES ws_dist.customers(id) ON DELETE SET NULL,
  total NUMERIC(14, 2) NOT NULL CHECK (total >= 0),
  paid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  returned_total NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (returned_total >= 0),
  status TEXT NOT NULL DEFAULT 'unpaid'
    CHECK (status IN ('unpaid', 'partial', 'paid', 'partially_returned', 'returned')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Sales Items
CREATE TABLE ws_dist.sale_items (
  id UUID PRIMARY KEY,
  sale_id UUID NOT NULL REFERENCES ws_dist.sales(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES ws_dist.products(id),
  product_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  returned_quantity INTEGER NOT NULL DEFAULT 0 CHECK (returned_quantity >= 0),
  unit_price NUMERIC(14, 2) NOT NULL CHECK (unit_price >= 0),
  uom_level TEXT NOT NULL DEFAULT 'kecil',
  uom_label TEXT NOT NULL DEFAULT '',
  qty_small_per_unit INTEGER NOT NULL DEFAULT 1 CHECK (qty_small_per_unit > 0),
  subtotal NUMERIC(14, 2) NOT NULL CHECK (subtotal >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Payments
CREATE TABLE ws_dist.payments (
  id UUID PRIMARY KEY,
  sale_id UUID NOT NULL REFERENCES ws_dist.sales(id),
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  note TEXT,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Sales Returns
CREATE TABLE ws_dist.sales_returns (
  id UUID PRIMARY KEY,
  sale_id UUID NOT NULL REFERENCES ws_dist.sales(id),
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Return Items
CREATE TABLE ws_dist.return_items (
  id UUID PRIMARY KEY,
  return_id UUID NOT NULL REFERENCES ws_dist.sales_returns(id) ON DELETE CASCADE,
  sale_item_id UUID NOT NULL REFERENCES ws_dist.sale_items(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Create Indexes for Performance
CREATE INDEX idx_purchase_items_dist_purchase ON ws_dist.purchase_items (dist_id, purchase_id);
CREATE INDEX idx_purchase_receipts_dist_purchase ON ws_dist.purchase_receipts (dist_id, purchase_id);
CREATE INDEX idx_purchase_receipt_items_dist_receipt ON ws_dist.purchase_receipt_items (dist_id, receipt_id);
CREATE INDEX idx_sales_dist_customer ON ws_dist.sales (dist_id, customer_id);
CREATE INDEX idx_sales_invoice ON ws_dist.sales (invoice_number);
CREATE INDEX idx_sale_items_sale_id ON ws_dist.sale_items (sale_id);
CREATE INDEX idx_payments_sale_id ON ws_dist.payments (sale_id);
CREATE INDEX idx_sales_returns_sale_id ON ws_dist.sales_returns (sale_id);
CREATE INDEX idx_return_items_return_id ON ws_dist.return_items (return_id);

-- Insert basic UOM data
INSERT INTO ws_dist.uom (uom, keterangan) VALUES
  ('pcs', 'Piece'),
  ('box', 'Box'),
  ('dus', 'Dus'),
  ('pack', 'Pack'),
  ('kg', 'Kilogram'),
  ('gram', 'Gram'),
  ('liter', 'Liter'),
  ('ml', 'Milliliter'),
  ('meter', 'Meter'),
  ('cm', 'Centimeter'),
  ('roll', 'Roll'),
  ('bundle', 'Bundle'),
  ('set', 'Set'),
  ('pair', 'Pair'),
  ('dozen', 'Dozen')
ON CONFLICT DO NOTHING;

-- Summary of tables created
-- Total: 16 tables
-- 1. distributor - Master distributor data
-- 2. users - User accounts
-- 3. password_reset_tokens - Password recovery
-- 4. uom - Units of measure
-- 5. products - Product master
-- 6. product_satuan - Product units per distributor
-- 7. suppliers - Supplier master
-- 8. customers - Customer master
-- 9. purchases - Purchase orders
-- 10. purchase_items - Items in purchase orders
-- 11. purchase_receipts - Goods receipt records
-- 12. purchase_receipt_items - Items in receipts
-- 13. sales - Sales/invoices
-- 14. sale_items - Items in sales
-- 15. payments - Payment records
-- 16. sales_returns - Return records
-- 17. return_items - Items in returns
