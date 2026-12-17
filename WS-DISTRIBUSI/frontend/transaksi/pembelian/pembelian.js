let purchaseItems = [];
let purchaseCategory = '';
let purchaseSaving = false;

function renderPurchases(purchases) {
  const rows = purchases.map((purchase) => `
    <tr><td><strong>${escapeHtml(purchase.reference)}</strong></td><td>${escapeHtml(purchase.supplier_name)}</td>
      <td>${Number(purchase.line_count)} baris</td><td>${money(purchase.total)}</td><td>${purchaseReceiptStatus(purchase.receipt_status)}</td><td>${dateTime(purchase.created_at)}</td></tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('Pembelian', 'Buat pesanan pembelian. Stok diperbarui saat barang diterima.', '<button class="button" data-action="add" data-resource="purchases">+ Pembelian</button>')}
    <section class="panel">${table(['Referensi', 'Supplier', 'Produk', 'Total', 'Penerimaan', 'Tanggal'], rows, 'Belum ada pembelian.')}</section>`;
}

async function addPurchase() {
  [state.suppliers, state.products] = await Promise.all([api('/api/suppliers'), api('/api/products')]);
  openPurchaseForm();
}

function openPurchaseForm() {
  if (!state.suppliers.length || !state.products.length) {
    showNotice('Tambahkan minimal satu supplier dan satu produk sebelum mencatat pembelian.', true);
    return;
  }
  purchaseItems = [];
  purchaseCategory = '';
  openModal('Buat purchase order', `
    <p class="purchase-caption">Pilih produk yang akan dipesan dari supplier.</p>
    <form class="purchase-form" data-form="purchase">
      <div class="purchase-layout">
        <section class="purchase-catalog" aria-label="Katalog produk">
          <div class="purchase-details">
            <div class="field"><label for="purchase-supplier">Supplier</label><select id="purchase-supplier" name="supplierId" required><option value="">Pilih supplier</option>${state.suppliers.map((supplier) => `<option value="${escapeHtml(supplier.id)}">${escapeHtml(supplier.name)}</option>`).join('')}</select></div>
            <div class="field"><label for="purchase-note">Catatan (opsional)</label><input id="purchase-note" name="note" maxlength="500"></div>
          </div>
          <div class="purchase-catalog-heading"><div><h3>Daftar produk</h3><small>Pilih item untuk ditambahkan ke PO</small></div>
            <input id="purchase-search" type="search" placeholder="Cari produk atau SKU..." aria-label="Cari produk atau SKU" autocomplete="off"></div>
          <div id="purchase-categories" class="purchase-categories"></div>
          <div id="purchase-catalog" class="purchase-catalog-grid"></div>
        </section>
        <section class="purchase-checkout" aria-label="Pesanan pembelian">
          <div class="purchase-cart-heading"><strong>Daftar pesanan</strong><span id="purchase-count">0 unit</span></div>
          <div id="purchase-cart" class="purchase-cart" role="region" aria-label="Rincian pesanan" tabindex="0"></div>
          <div class="form-error" data-purchase-error role="alert" hidden></div>
          <div class="purchase-summary"><div><strong>Total PO</strong><strong id="purchase-total">Rp0</strong></div><small>Stok bertambah setelah barang diterima.</small></div>
          <div class="purchase-actions"><button class="button secondary" type="button" data-action="close-modal">Batal</button><button class="button secondary" type="submit" data-purchase-submit>Simpan PO</button><button class="button" type="submit" data-purchase-submit data-print-purchase="true">Simpan &amp; Cetak</button></div>
        </section>
      </div>
    </form>`);
  document.getElementById('modal-backdrop').classList.toggle('purchase-modal', true);
  renderPurchaseCatalog();
  renderPurchaseCart();
}

function renderPurchaseCatalog() {
  renderTransactionCatalog('purchase', purchaseCategory, 'cost');
}

function purchaseUnitCost(product, level) {
  const factor = level === 'besar' ? Number(product.konv1) * Number(product.konv2) : level === 'tengah' ? Number(product.konv2) : 1;
  return (Number(product.cost) * factor).toFixed(2);
}

function renderPurchaseCart() {
  renderTransactionCart('purchase', purchaseItems, 'Harga beli', (item, product, index) => `
    <input aria-label="Harga beli ${escapeHtml(product.name)}" data-purchase-cost data-index="${index}" type="number" min="0" max="999999999999" step="0.01" value="${escapeHtml(item.unitCost)}" required>`);
  updatePurchaseTotal();
}

function updatePurchaseTotal() {
  let total = 0;
  let count = 0;
  let valid = true;
  for (const item of purchaseItems) {
    const quantity = Number(item.quantity);
    const cost = Number(item.unitCost);
    if (item.quantity === '' || item.unitCost === '' || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 2147483647
      || !Number.isFinite(cost) || cost < 0 || cost > 999999999999) {
      valid = false;
      continue;
    }
    count += quantity;
    const subtotal = quantity * Math.round(cost * 100);
    total += subtotal;
    if (!Number.isSafeInteger(total) || total > 99999999999999) valid = false;
  }
  document.getElementById('purchase-count').textContent = valid ? `${count} unit` : 'Periksa jumlah';
  document.getElementById('purchase-total').textContent = valid ? transactionMoneyFormat.format(total / 100) : 'Periksa jumlah / harga';
}

function purchaseFormError(message) {
  const error = document.querySelector('[data-purchase-error]');
  error.textContent = message;
  error.hidden = !message;
}

function printPurchaseOrder(printWindow, order, supplier, note, items) {
  const rows = items.map((item) => {
    const product = state.products.find((row) => row.id === item.productId);
    const unit = { besar: product.satuan_besar, tengah: product.satuan_tengah, kecil: product.satuan_kecil }[item.unitLevel];
    const subtotal = Number(item.quantity) * Math.round(Number(item.unitCost) * 100) / 100;
    return `<tr><td>${escapeHtml(product.sku)}</td><td>${escapeHtml(product.name)}</td><td>${escapeHtml(item.quantity)} ${escapeHtml(unit)}</td><td>${transactionMoneyFormat.format(Number(item.unitCost))}</td><td>${transactionMoneyFormat.format(subtotal)}</td></tr>`;
  }).join('');
  printWindow.document.open();
  printWindow.document.write(`<!doctype html><html lang="id"><head><meta charset="utf-8"><title>Purchase Order ${escapeHtml(order.reference)}</title><style>
    @page { size: A4; margin: 15mm; } body { font: 12px Arial, sans-serif; color: #1c2924; } h1 { font-size: 20px; } table { width: 100%; border-collapse: collapse; margin-top: 20px; } th, td { padding: 8px; border: 1px solid #d6dfd8; text-align: left; } th { background: #f3f6f2; } .total { text-align: right; font-weight: bold; margin-top: 16px; } .note { white-space: pre-wrap; overflow-wrap: anywhere; }
    </style></head><body><h1>Purchase Order</h1><p><strong>Nomor:</strong> ${escapeHtml(order.reference)}<br><strong>Tanggal:</strong> ${escapeHtml(dateTime(new Date()))}<br><strong>Supplier:</strong> ${escapeHtml(supplier)}</p>
    <table><thead><tr><th>SKU</th><th>Produk</th><th>Jumlah</th><th>Harga beli</th><th>Subtotal</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="total">Total PO: ${transactionMoneyFormat.format(Number(order.total))}</p><p class="note">Catatan: ${escapeHtml(note || '-')}</p><p>Stok bertambah setelah barang diterima.</p></body></html>`);
  printWindow.document.close();
  printWindow.focus();
  printWindow.print();
}

async function submitPurchase(form, printRequested = false) {
  if (!purchaseItems.length) throw new Error('Pilih minimal satu produk untuk pembelian.');
  for (const item of purchaseItems) {
    const quantity = Number(item.quantity);
    const cost = Number(item.unitCost);
    if (item.quantity === '' || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 2147483647
      || item.unitCost === '' || !Number.isFinite(cost) || cost < 0 || cost > 999999999999) {
      throw new Error('Periksa jumlah dan harga beli setiap produk.');
    }
  }
  const items = purchaseItems.map((item) => ({ productId: item.productId, unitLevel: item.unitLevel, quantity: Number(item.quantity), unitCost: Number(item.unitCost) }));
  const supplier = state.suppliers.find((item) => item.id === form.elements.supplierId.value);
  if (!supplier) throw new Error('Pilih supplier yang valid.');
  const controls = [...form.querySelectorAll('input, select, button')].map((control) => ({ control, disabled: control.disabled }));
  controls.forEach(({ control }) => { control.disabled = true; });
  purchaseSaving = true;
  let printWindow = null;
  try {
    if (printRequested) {
      printWindow = window.open('', '_blank');
      if (!printWindow) throw new Error('Jendela cetak diblokir. Izinkan pop-up lalu coba lagi.');
    }
    const note = form.elements.note.value;
    let order;
    try {
      order = await api('/api/purchases', { method: 'POST', body: JSON.stringify({ supplierId: supplier.id, note, items }) });
    } catch (error) {
      if (printWindow) printWindow.close();
      throw error;
    }
    closeModal();
    showNotice('Pesanan pembelian dicatat. Terima barang untuk memperbarui stok.');
    if (printWindow) {
      try {
        printPurchaseOrder(printWindow, order, supplier.name, note, items);
      } catch (error) {
        printWindow.close();
        showNotice(`PO ${order.reference} tersimpan, tetapi gagal dicetak: ${error.message}`, true);
      }
    }
    await loadPage();
  } finally {
    controls.forEach(({ control, disabled }) => { control.disabled = disabled; });
    purchaseSaving = false;
  }
}

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action]');
  if (!button || !document.querySelector('[data-form="purchase"]')) return;
  const action = button.dataset.action;
  if (action === 'purchase-category') {
    purchaseCategory = button.dataset.category;
    renderPurchaseCatalog();
  } else if (action === 'purchase-select') {
    const product = state.products.find((row) => row.id === button.dataset.id);
    if (!product) {
      purchaseFormError('Produk tidak ditemukan. Buka kembali formulir.');
      return;
    }
    const item = purchaseItems.find((row) => row.productId === product.id);
    if (item) {
      const quantity = Number(item.quantity);
      if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity >= 2147483647) {
        purchaseFormError('Jumlah produk tidak valid atau telah mencapai batas.');
        return;
      }
      item.quantity = String(quantity + 1);
    } else {
      if (purchaseItems.length >= 100) {
        purchaseFormError('Maksimal 100 produk dalam satu pembelian.');
        return;
      }
      purchaseItems.push({ productId: product.id, unitLevel: 'kecil', quantity: '1', unitCost: purchaseUnitCost(product, 'kecil') });
    }
    purchaseFormError('');
    renderPurchaseCart();
  } else if (action === 'purchase-remove') {
    const index = Number(button.dataset.index);
    if (!Number.isInteger(index) || index < 0 || index >= purchaseItems.length) return;
    purchaseItems.splice(index, 1);
    purchaseFormError('');
    renderPurchaseCart();
  }
});

document.addEventListener('input', (event) => {
  const input = event.target;
  if (input.id === 'purchase-search') {
    renderPurchaseCatalog();
  } else if (input.matches('[data-purchase-quantity], [data-purchase-cost]')) {
    const item = purchaseItems[Number(input.dataset.index)];
    if (!item) return;
    if (input.hasAttribute('data-purchase-quantity')) item.quantity = input.value;
    else item.unitCost = input.value;
    updatePurchaseTotal();
  }
});

document.addEventListener('change', (event) => {
  const input = event.target;
  if (!input.matches('[data-purchase-unit]')) return;
  const item = purchaseItems[Number(input.dataset.index)];
  if (!item) return;
  const product = state.products.find((row) => row.id === item.productId);
  item.unitLevel = input.value;
  item.unitCost = purchaseUnitCost(product, item.unitLevel);
  renderPurchaseCart();
});
