function renderSuppliers() {
  const rows = state.suppliers.map((record) => `
    <tr>
      <td><strong>${escapeHtml(record.name)}</strong></td>
      <td>${escapeHtml(record.contact_name || '-')}</td>
      <td>${escapeHtml(record.phone || '-')}</td><td>${escapeHtml(record.address || '-')}</td>
      <td><button class="button secondary small" data-action="edit" data-resource="suppliers" data-id="${record.id}">Edit</button></td>
    </tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('Supplier', 'Kelola data pemasok barang.', '<button class="button" data-action="add" data-resource="suppliers">+ Supplier</button>')}
    <section class="panel">${table(['Nama supplier', 'Kontak', 'Telepon', 'Alamat', 'Aksi'], rows, 'Belum ada supplier.')}</section>`;
}

function openSupplierForm(record = null) {
  const editing = Boolean(record?.id);
  const fields = `
      <div class="field"><label>Nama</label><input name="name" maxlength="200" value="${escapeHtml(record?.name || '')}" required></div>
      <div class="field"><label>Nama kontak</label><input name="contactName" maxlength="200" value="${escapeHtml(record?.contact_name || '')}"></div>
      <div class="field"><label>Telepon</label><input name="phone" maxlength="32" value="${escapeHtml(record?.phone || '')}"></div>
      <div class="field"><label>Alamat</label><textarea name="address" maxlength="500">${escapeHtml(record?.address || '')}</textarea></div>`;
  openModal(`${editing ? 'Edit' : 'Tambah'} supplier`, `<form class="form-grid" data-form="directory" data-resource="suppliers" data-id="${record?.id || ''}">${fields}${formFooter()}</form>`);
}
