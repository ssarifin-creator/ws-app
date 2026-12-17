# 📊 WS Distribusi Database Schema - Complete Documentation

**Database**: `ws_app`  
**Schema**: `ws_dist`  
**Total Tables**: 17  
**Total Columns**: 116  
**Created**: 2026-12-17  

---

## 📋 Table Summary

| # | Table Name | Purpose | Records | Primary Key |
|----|------------|---------|---------|------------|
| 1 | `distributor` | Master distributor/franchise data | - | kode_dist (UUID) |
| 2 | `users` | User accounts | - | id (UUID) |
| 3 | `password_reset_tokens` | Password recovery tokens | - | user_id (UUID FK) |
| 4 | `uom` | Units of Measure | 15 | uom (VARCHAR) |
| 5 | `products` | Product catalog | - | id (UUID) |
| 6 | `product_satuan` | Product units per distributor | - | (dist_id, kode_product) |
| 7 | `suppliers` | Supplier master | - | id (UUID) |
| 8 | `customers` | Customer master | - | id (UUID) |
| 9 | `purchases` | Purchase orders | - | id (UUID) |
| 10 | `purchase_items` | Line items in purchases | - | id (UUID) |
| 11 | `purchase_receipts` | Goods receipt records | - | id (UUID) |
| 12 | `purchase_receipt_items` | Items in receipt | - | id (UUID) |
| 13 | `sales` | Sales/Invoices | - | id (UUID) |
| 14 | `sale_items` | Line items in sales | - | id (UUID) |
| 15 | `payments` | Payment records | - | id (UUID) |
| 16 | `sales_returns` | Return records | - | id (UUID) |
| 17 | `return_items` | Items in returns | - | id (UUID) |

---

## 🏢 Core Master Tables

### 1. **distributor** (Distributor/Franchise Master)
- **kode_dist** (UUID): Primary key, unique distributor code
- **nama_dist** (TEXT): Distributor name
- **alamat** (TEXT): Address
- **owner** (TEXT): Owner name
- **no_telp** (TEXT): Phone number
- **created_at** (TIMESTAMPTZ): Creation timestamp

### 2. **users** (User Accounts)
- **id** (UUID): Primary key
- **email** (TEXT): Email (unique, case-insensitive)
- **password_hash** (TEXT): Hashed password
- **created_at** (TIMESTAMPTZ): Creation timestamp

### 3. **password_reset_tokens** (Password Recovery)
- **user_id** (UUID FK): References users.id
- **token_hash** (TEXT): Hash of reset token
- **created_at** (TIMESTAMPTZ): Token creation time
- **expires_at** (TIMESTAMPTZ): Token expiration time

### 4. **uom** (Units of Measure) - **PRE-POPULATED WITH 15 UNITS**
Examples: pcs, box, dus, pack, kg, gram, liter, ml, meter, cm, roll, bundle, set, pair, dozen

### 5. **products** (Product Catalog)
- **id** (UUID): Primary key
- **sku** (TEXT): Stock Keeping Unit (unique)
- **name** (TEXT): Product name
- **unit** (TEXT): Default unit (default: 'pcs')
- **qty_besar** (INTEGER): Stock - Large size
- **qty_tengah** (INTEGER): Stock - Medium size
- **qty_kecil** (INTEGER): Stock - Small size
- **cost** (NUMERIC): Unit cost
- **price** (NUMERIC): Selling price
- **reorder_level** (INTEGER): Minimum stock level (default: 5)
- **active** (BOOLEAN): Product active status (default: true)
- **created_at** (TIMESTAMPTZ): Creation timestamp

### 6. **product_satuan** (Product Units per Distributor)
- **dist_id** (UUID FK): References distributor.kode_dist
- **kode_product** (TEXT): Product code/SKU
- **satuan_besar** (TEXT): Large unit name
- **satuan_tengah** (TEXT): Medium unit name
- **satuan_kecil** (TEXT): Small unit name
- **konv1** (INTEGER): Conversion factor 1
- **konv2** (INTEGER): Conversion factor 2
- **created_at** (TIMESTAMPTZ): Creation timestamp
- **PK**: (dist_id, kode_product)

### 7. **suppliers** (Supplier Master)
- **id** (UUID): Primary key
- **name** (TEXT): Supplier name
- **contact_name** (TEXT): Contact person
- **phone** (TEXT): Phone number
- **address** (TEXT): Supplier address
- **created_at** (TIMESTAMPTZ): Creation timestamp

### 8. **customers** (Customer Master)
- **id** (UUID): Primary key
- **name** (TEXT): Customer name
- **phone** (TEXT): Phone number
- **address** (TEXT): Delivery address
- **latitude** (DOUBLE PRECISION): GPS latitude (-90 to 90)
- **longitude** (DOUBLE PRECISION): GPS longitude (-180 to 180)
- **created_at** (TIMESTAMPTZ): Creation timestamp

---

## 📦 Purchase/Procurement Tables

### 9. **purchases** (Purchase Orders)
- **id** (UUID): Primary key
- **dist_id** (UUID FK): References distributor.kode_dist
- **reference** (TEXT): PO reference number (unique)
- **supplier_id** (UUID FK): References suppliers.id
- **total** (NUMERIC): Total PO amount
- **note** (TEXT): Notes
- **created_at** (TIMESTAMPTZ): Creation timestamp
- **UK**: (dist_id, id)

### 10. **purchase_items** (PO Line Items)
- **id** (UUID): Primary key
- **dist_id** (UUID FK): References distributor.kode_dist
- **purchase_id** (UUID FK): References purchases.id
- **product_id** (UUID FK): References products.id
- **product_name** (TEXT): Product name snapshot
- **quantity** (INTEGER): Ordered quantity
- **received_quantity** (INTEGER): Received quantity (default: 0)
- **unit_cost** (NUMERIC): Cost per unit
- **uom_level** (TEXT): Unit of measure level (default: 'kecil')
- **uom_label** (TEXT): UOM label (default: '')
- **qty_small_per_unit** (INTEGER): Conversion to small unit (default: 1)
- **subtotal** (NUMERIC): Line subtotal
- **created_at** (TIMESTAMPTZ): Creation timestamp
- **UK**: (dist_id, purchase_id, id)
- **CK**: received_quantity >= 0 AND received_quantity <= quantity

### 11. **purchase_receipts** (Goods Receipts)
- **id** (UUID): Primary key
- **dist_id** (UUID FK): References distributor.kode_dist
- **purchase_id** (UUID): Purchase ID
- **received_at** (TIMESTAMPTZ): Receipt timestamp (default: NOW)
- **UK**: (dist_id, id, purchase_id)
- **FK**: (dist_id, purchase_id) → purchases(dist_id, id)

### 12. **purchase_receipt_items** (Receipt Line Items)
- **id** (UUID): Primary key
- **dist_id** (UUID FK): References distributor.kode_dist
- **receipt_id** (UUID): Receipt ID
- **purchase_id** (UUID): Purchase ID
- **purchase_item_id** (UUID): Purchase item ID
- **quantity** (INTEGER): Quantity received
- **created_at** (TIMESTAMPTZ): Creation timestamp
- **UK**: (receipt_id, purchase_item_id)
- **CK**: quantity > 0

---

## 💰 Sales/Invoice Tables

### 13. **sales** (Sales/Invoices)
- **id** (UUID): Primary key
- **dist_id** (UUID FK): References distributor.kode_dist
- **invoice_number** (TEXT): Invoice number (unique)
- **customer_id** (UUID FK): References customers.id (nullable)
- **total** (NUMERIC): Total invoice amount
- **paid_amount** (NUMERIC): Amount paid (default: 0)
- **returned_total** (NUMERIC): Returned amount (default: 0)
- **status** (TEXT): Status - unpaid, partial, paid, partially_returned, returned (default: 'unpaid')
- **created_at** (TIMESTAMPTZ): Creation timestamp

### 14. **sale_items** (Invoice Line Items)
- **id** (UUID): Primary key
- **sale_id** (UUID FK): References sales.id
- **product_id** (UUID FK): References products.id
- **product_name** (TEXT): Product name snapshot
- **quantity** (INTEGER): Quantity sold
- **returned_quantity** (INTEGER): Quantity returned (default: 0)
- **unit_price** (NUMERIC): Selling price per unit
- **uom_level** (TEXT): Unit of measure level (default: 'kecil')
- **uom_label** (TEXT): UOM label (default: '')
- **qty_small_per_unit** (INTEGER): Conversion to small unit (default: 1)
- **subtotal** (NUMERIC): Line subtotal
- **created_at** (TIMESTAMPTZ): Creation timestamp
- **CK**: quantity > 0, returned_quantity >= 0

### 15. **payments** (Payment Records)
- **id** (UUID): Primary key
- **sale_id** (UUID FK): References sales.id
- **amount** (NUMERIC): Payment amount
- **note** (TEXT): Payment notes/reference
- **paid_at** (TIMESTAMPTZ): Payment date (default: NOW)
- **created_at** (TIMESTAMPTZ): Record creation timestamp

### 16. **sales_returns** (Return Records)
- **id** (UUID): Primary key
- **sale_id** (UUID FK): References sales.id
- **reason** (TEXT): Return reason
- **created_at** (TIMESTAMPTZ): Return timestamp

### 17. **return_items** (Return Line Items)
- **id** (UUID): Primary key
- **return_id** (UUID FK): References sales_returns.id
- **sale_item_id** (UUID FK): References sale_items.id
- **quantity** (INTEGER): Quantity returned
- **created_at** (TIMESTAMPTZ): Creation timestamp
- **CK**: quantity > 0

---

## 🔑 Relationships & Constraints

### Foreign Keys:
1. **purchase_items** → purchases, products, distributor
2. **purchase_receipts** → distributor, purchases
3. **purchase_receipt_items** → purchase_receipts, purchase_items
4. **sales** → distributor, customers
5. **sale_items** → sales, products
6. **payments** → sales
7. **sales_returns** → sales
8. **return_items** → sales_returns, sale_items
9. **password_reset_tokens** → users
10. **product_satuan** → distributor

### Unique Constraints:
- users.email (case-insensitive)
- products.sku
- suppliers (global)
- customers (global)
- purchases.reference (global)
- purchases.(dist_id, id)
- purchase_items.(dist_id, purchase_id, id)
- purchase_receipts.(dist_id, id, purchase_id)
- purchase_receipt_items.(receipt_id, purchase_item_id)
- sales.invoice_number (global)
- product_satuan.(dist_id, kode_product)

### Check Constraints:
- products: qty_* >= 0, cost >= 0, price >= 0, reorder_level >= 0
- purchase_items: quantity > 0, received_quantity: 0 <= x <= quantity, qty_small_per_unit > 0, subtotal >= 0
- purchase_receipt_items: quantity > 0
- sale_items: quantity > 0, returned_quantity >= 0, qty_small_per_unit > 0, subtotal >= 0
- sales: total >= 0, paid_amount >= 0, returned_total >= 0, status IN (...)
- payments: amount > 0
- return_items: quantity > 0
- uom: uom not empty
- product_satuan: konv1 > 0, konv2 > 0
- customers: latitude (-90 to 90), longitude (-180 to 180)

---

## 📈 Indexes Created

Performance indexes for common query patterns:
1. `purchase_items_dist_purchase` - Purchase lookup
2. `purchase_receipts_dist_purchase` - Receipt lookup
3. `purchase_receipt_items_dist_receipt` - Receipt items
4. `sales_dist_customer` - Sales by distributor and customer
5. `sales_invoice` - Invoice number lookup
6. `sale_items_sale_id` - Sales items
7. `payments_sale_id` - Payments
8. `sales_returns_sale_id` - Returns
9. `return_items_return_id` - Return items
10. `users_email_lower_unique` - Email uniqueness (case-insensitive)

---

## ✅ Schema Status

✅ **All 17 tables successfully created**
✅ **All foreign keys and constraints configured**
✅ **All indexes created for performance**
✅ **15 UOM units pre-populated**
✅ **Ready for application data loading**

---

## 🎯 Next Steps

1. **Backend Verification**: Backend `ensureSchema()` will auto-migrate schema on startup
2. **Data Loading**: Load master data (Distributors, Suppliers, Customers, Products)
3. **Application Testing**: Start using the API endpoints
4. **Performance Tuning**: Monitor query performance with created indexes

