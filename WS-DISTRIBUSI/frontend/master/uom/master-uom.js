function renderUom() {
  const rows = state.uom.map((record) => `
    <tr>
      <td><strong>${escapeHtml(record.uom)}</strong></td>
      <td>${escapeHtml(record.keterangan || '-')}</td>
      <td><button class="button secondary small" data-action="edit-uom" data-code="${escapeHtml(record.uom)}">Edit</button></td>
    </tr>`);
  document.getElementById('page-content').innerHTML = `
    ${heading('UOM', 'Data satuan digunakan bersama oleh semua distributor.', '<button class="button" data-action="add-uom">+ UOM</button>')}
    <section class="panel">${table(['UOM', 'Keterangan', 'Aksi'], rows, 'Belum ada UOM.')}</section>`;
}

function openUomForm(record = null) {
  const editing = record !== null;
  openModal(`${editing ? 'Edit' : 'Tambah'} UOM`, `
    <form class="form-grid" data-form="uom" data-code="${escapeHtml(record?.uom || '')}">
      <div class="field"><label for="uom-code">UOM *</label><input id="uom-code" name="uom" maxlength="32" value="${escapeHtml(record?.uom || '')}" ${editing ? 'readonly aria-readonly="true"' : ''} required></div>
      <div class="field"><label for="uom-description">Keterangan</label><textarea id="uom-description" name="keterangan">${escapeHtml(record?.keterangan || '')}</textarea></div>
      <div class="form-error" data-uom-error role="alert" hidden></div>
      ${formFooter()}
    </form>`);
}

function uppercaseUomInput(input) {
  if (input.id !== 'uom-code' || input.readOnly) return;
  uppercaseTextInput(input, 'UOM');
}

document.addEventListener('input', (event) => {
  if (!event.isComposing) uppercaseUomInput(event.target);
});

document.addEventListener('compositionend', (event) => {
  uppercaseUomInput(event.target);
});
