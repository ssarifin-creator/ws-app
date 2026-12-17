function renderProducts() {
  const rows = state.products.map((product) => `
    <tr>
      <td>${escapeHtml(product.sku)}</td><td><strong>${escapeHtml(product.name)}</strong></td>
      <td>${product.qty_besar} ${escapeHtml(product.satuan_besar)}</td>
      <td>${product.qty_tengah} ${escapeHtml(product.satuan_tengah)}</td>
      <td>${product.qty_kecil} ${escapeHtml(product.satuan_kecil)}</td>
      <td>${money(product.cost)}</td><td>${money(product.price)}</td>
      <td>${escapeHtml(product.qty_besar)} ${escapeHtml(product.satuan_besar)} · ${escapeHtml(product.qty_tengah)} ${escapeHtml(product.satuan_tengah)} · ${escapeHtml(product.qty_kecil)} ${escapeHtml(product.satuan_kecil)}</td>
      <td><span class="badge ${Number(product.stock_small) <= product.reorder_level ? 'warning' : ''}">${Number(product.stock_small)} ${escapeHtml(product.satuan_kecil)}</span></td>
      <td><div class="table-actions"><button class="button secondary small" data-action="edit" data-resource="products" data-id="${product.id}">Edit</button><button class="button danger small" data-action="archive-product" data-id="${product.id}">Arsipkan</button></div></td>
    </tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('Produk & stok', 'Stok ditampilkan dalam satuan besar, tengah, dan kecil.', '<button class="button secondary" data-action="public-products">+ Product umum</button> <button class="button" data-action="add" data-resource="products">+ Product lokal</button>')}
    <section class="panel">${table(['SKU', 'Nama produk', 'Qty besar', 'Qty tengah', 'Qty kecil', 'Modal / satuan kecil', 'Harga / satuan kecil', 'Stock Current', 'Total stok', 'Aksi'], rows, 'Belum ada produk. Tambahkan produk sebelum mencatat pembelian atau penjualan.')}</section>`;
}

function renderPublicProductRows(filter = '') {
  const term = filter.trim().toLowerCase();
  const rows = state.publicProducts
    .map((product, index) => ({ product, index }))
    .filter(({ product }) => !term || `${product.name} ${product.sku} ${product.barcode || ''}`.toLowerCase().includes(term))
    .slice(0, 200)
    .map(({ product, index }) => `
      <tr>
        <td>${product.image_url ? `<img class="product-photo" src="${escapeHtml(product.image_url)}" alt="Foto ${escapeHtml(product.name)}" loading="lazy">` : '<div class="product-photo-placeholder" aria-label="Tidak ada foto">—</div>'}</td>
        <td>${escapeHtml(product.sku)}</td><td><strong>${escapeHtml(product.name)}</strong></td><td>${escapeHtml(product.barcode || '-')}</td>
        <td><button class="button small" type="button" data-action="pick-public-product" data-index="${index}" aria-label="Pilih ${escapeHtml(product.name)}">Pilih</button></td>
      </tr>`);
  return table(['Foto', 'SKU', 'Nama produk', 'Barcode', 'Aksi'], rows, 'Product umum tidak ditemukan.');
}

async function openPublicProducts() {
  state.publicProducts = await api('/api/public-products');
  openModal('Product umum', `
    <div class="field"><input id="public-product-search" type="search" placeholder="Cari nama, SKU, atau barcode"></div>
    <div id="public-product-error" class="form-error" role="alert" hidden></div>
    <div id="public-product-list">${renderPublicProductRows()}</div>`, true);
}

function openProductForm(record = null) {
  const editing = Boolean(record?.id);
  const name = editing ? (record?.name || '') : (record?.name || '').toUpperCase();
  const fields = `
      <div class="field"><label for="product-sku">Kode produk (SKU)</label><input id="product-sku" name="sku" maxlength="64" value="${escapeHtml(record?.sku || '')}" readonly aria-readonly="true" required><small>Kode produk tidak dapat diubah.</small></div>
      <div class="field"><label for="product-name">Nama produk *</label><input id="product-name" name="name" maxlength="200" value="${escapeHtml(name)}" required></div>
      <div class="field"><label for="product-category">Kategori</label><input id="product-category" name="category" maxlength="200" value="${escapeHtml(record?.category || '')}"></div>
      <div class="field"><label for="product-supplier">Supplier</label><select id="product-supplier" name="supplierId"><option value="">Tanpa supplier</option>${state.suppliers.map((supplier) => `<option value="${escapeHtml(supplier.id)}" ${supplier.id === record?.supplier_id ? 'selected' : ''}>${escapeHtml(supplier.name)}</option>`).join('')}</select></div>
      <div class="field"><label for="product-cost">Modal per satuan kecil *</label><input id="product-cost" name="cost" type="number" min="0" step="0.000001" value="${escapeHtml(record?.cost ?? 0)}" required></div>
      <div class="field"><label for="product-price">Harga jual per satuan kecil *</label><input id="product-price" name="price" type="number" min="0" step="0.000001" value="${escapeHtml(record?.price ?? 0)}" required></div>
      <div class="field"><label for="product-unit-large">Satuan besar *</label><input id="product-unit-large" name="satuanBesar" list="product-uom-options" maxlength="32" value="${escapeHtml(record?.satuan_besar || '')}" required></div>
      <div class="field product-unit-medium"><label for="product-unit-medium">Satuan tengah *</label><input id="product-unit-medium" name="satuanTengah" list="product-uom-options" maxlength="32" value="${escapeHtml(record?.satuan_tengah || '')}" required></div>
      <div class="field"><label for="product-conversion-1">Konv. 1 (tengah per besar) *</label><input id="product-conversion-1" name="konv1" type="number" min="1" step="1" value="${escapeHtml(record?.konv1 ?? 1)}" required></div>
      <div class="field"><label for="product-unit-small">Satuan kecil *</label><input id="product-unit-small" name="satuanKecil" list="product-uom-options" maxlength="32" value="${escapeHtml(record?.satuan_kecil || '')}" required></div>
      <div class="field"><label for="product-conversion-2">Konv. 2 (kecil per tengah) *</label><input id="product-conversion-2" name="konv2" type="number" min="1" step="1" value="${escapeHtml(record?.konv2 ?? 1)}" required></div>
      <div class="field"><label for="product-reorder-level">Batas stok minimum (satuan kecil) *</label><input id="product-reorder-level" name="reorderLevel" type="number" min="0" step="1" value="${escapeHtml(record?.reorder_level ?? 5)}" required></div>
      <section class="product-current-stock" aria-label="Stock Current">
        <strong>Stock Current</strong>
        <div class="product-current-stock-values">
          <span>Besar: <b>${editing ? escapeHtml(record.qty_besar) : '0'}</b></span>
          <span>Tengah: <b>${editing ? escapeHtml(record.qty_tengah) : '0'}</b></span>
          <span>Kecil: <b>${editing ? escapeHtml(record.qty_kecil) : '0'}</b></span>
        </div>
        ${editing ? '' : '<small>Stok awal nol dan dicatat melalui pembelian.</small>'}
      </section>
      <div class="product-photo-field">
        <div id="product-photo-preview">${record?.image_url ? `<img src="${escapeHtml(record.image_url)}" alt="Pratinjau foto produk">` : '<div>Belum ada foto</div>'}</div>
        <div class="field"><label for="product-photo-input">Foto produk</label><input id="product-photo-input" type="file" accept="image/jpeg,image/png,image/webp"><small>JPG, PNG, atau WebP, maksimal 2 MB.</small><input type="hidden" name="imageUrl" value="${escapeHtml(record?.image_url || '')}"><button type="button" class="text-button" data-action="remove-product-photo">Hapus foto</button></div>
      </div>
      <datalist id="product-uom-options">${state.uom.map((unit) => `<option value="${escapeHtml(unit.uom)}" label="${escapeHtml(unit.keterangan || '')}"></option>`).join('')}</datalist>
      <div class="form-error product-form-error" role="alert" hidden></div>`;
  openModal(`${editing ? 'Edit' : 'Tambah'} produk`, `<form class="form-grid product-form-grid" data-form="directory" data-resource="products" data-id="${record?.id || ''}">${fields}${formFooter()}</form>`, true);
  if (!editing && name.length > 200) document.getElementById('product-name').setCustomValidity('Nama produk maksimal 200 karakter.');
}

function readProductPhoto(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Foto harus JPG, PNG, atau WebP.');
  if (!file.size || file.size > 2 * 1024 * 1024) throw new Error('Foto harus berukuran maksimal 2 MB dan tidak kosong.');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Foto tidak dapat dibaca.'));
    reader.onabort = () => reject(new Error('Pembacaan foto dibatalkan.'));
    reader.readAsDataURL(file);
  });
}

function productFormError(form, message) {
  const error = form.querySelector('.product-form-error');
  error.textContent = message;
  error.hidden = !message;
}

function isProductAction(button) {
  const action = button.dataset.action;
  return ['public-products', 'pick-public-product', 'archive-product', 'remove-product-photo'].includes(action)
    || (['add', 'edit'].includes(action) && button.dataset.resource === 'products');
}

async function handleProductAction(button) {
  const action = button.dataset.action;
  if (action === 'remove-product-photo') {
    const form = button.closest('form');
    form.elements.imageUrl.value = '';
    form.querySelector('#product-photo-input').value = '';
    form.querySelector('#product-photo-preview').innerHTML = '<div>Belum ada foto</div>';
    productFormError(form, '');
    return;
  }
  if (action === 'pick-public-product') {
    const product = state.publicProducts[Number(button.dataset.index)];
    if (!product) return;
    try {
      if (typeof product.sku !== 'string' || !product.sku.trim()) throw new Error('Kode Product umum tidak tersedia.');
      [state.suppliers, state.uom] = await Promise.all([api('/api/suppliers'), api('/api/uom')]);
      openProductForm({ sku: product.sku, name: product.name, image_url: product.image_url });
    } catch (error) {
      const notice = document.getElementById('public-product-error');
      notice.textContent = error.message;
      notice.hidden = false;
    }
    return;
  }
  if (action === 'archive-product' && !confirm('Arsipkan produk ini? Riwayat pembelian dan penjualan akan tetap tersimpan.')) return;
  try {
    if (action === 'public-products') {
      await openPublicProducts();
    } else if (action === 'archive-product') {
      await api(`/api/products/${button.dataset.id}`, { method: 'DELETE' });
      showNotice('Produk diarsipkan.');
      await loadPage();
    } else {
      const [suppliers, uom, generated] = await Promise.all([
        api('/api/suppliers'),
        api('/api/uom'),
        action === 'add' ? api('/api/products/new-sku') : Promise.resolve(null)
      ]);
      state.suppliers = suppliers;
      state.uom = uom;
      const record = action === 'edit' ? state.products.find((item) => item.id === button.dataset.id) : generated;
      if (!record || !record.sku) throw new Error('Kode produk tidak tersedia.');
      openProductForm(record);
    }
  } catch (error) {
    showNotice(error.message, true);
  }
}

document.addEventListener('input', (event) => {
  if (event.target.id === 'public-product-search') {
    document.getElementById('public-product-list').innerHTML = renderPublicProductRows(event.target.value);
  } else if (event.target.id === 'product-name' && !event.target.form.dataset.id && !event.isComposing) {
    uppercaseTextInput(event.target, 'Nama produk');
  }
});

document.addEventListener('compositionend', (event) => {
  if (event.target.id === 'product-name' && !event.target.form.dataset.id) uppercaseTextInput(event.target, 'Nama produk');
});

document.addEventListener('change', async (event) => {
  if (event.target.id !== 'product-photo-input') return;
  const input = event.target;
  const form = input.closest('form');
  const file = input.files[0];
  if (!file) return;
  try {
    const image = await readProductPhoto(file);
    if (input.files[0] !== file || !input.isConnected) return;
    form.querySelector('#product-photo-preview').innerHTML = `<img src="${escapeHtml(image)}" alt="Pratinjau foto produk">`;
    productFormError(form, '');
  } catch (error) {
    if (input.files[0] === file && input.isConnected) productFormError(form, error.message);
  }
});
