window.renderDonationPage = function renderDonationPage() {
  return `<section class="panel donation-panel" aria-labelledby="donation-heading">
    <div class="donation-icon" aria-hidden="true">❤</div>
    <h2 id="donation-heading">Dukung Pengembangan WS POS</h2>
    <p>Donasi Anda membantu pengembangan fitur, pemeliharaan sistem, dan peningkatan kualitas layanan WS POS.</p>
    <div class="donation-options" aria-label="Pilihan nominal donasi">
      <button class="donation-option" type="button" data-donation="50000">Rp50.000</button>
      <button class="donation-option" type="button" data-donation="100000">Rp100.000</button>
      <button class="donation-option" type="button" data-donation="custom">Nominal lain</button>
    </div>
    <div class="donation-note" id="donation-message" role="status">Pilih nominal donasi, lalu transfer ke salah satu rekening berikut atas nama Syamsul Arifin.</div>
    <section class="donation-transfer" aria-labelledby="donation-transfer-title">
      <h3 id="donation-transfer-title">Transfer bank</h3>
      <dl class="donation-accounts">
        <div class="donation-account"><dt>BRI</dt><dd>213501015773506</dd></div>
        <div class="donation-account"><dt>BCA</dt><dd>6320677767</dd></div>
        <div class="donation-account"><dt>HIBANK</dt><dd>610109081</dd></div>
      </dl>
      <p class="donation-account-name">Atas nama <strong>Syamsul Arifin</strong></p>
    </section>
    <section class="donation-confirmation" aria-labelledby="donation-confirmation-title">
      <h3 id="donation-confirmation-title">Konfirmasi donasi</h3>
      <p>Outlook klasik akan dibuka dengan rincian donasi dan bukti transfer terlampir. Periksa draf lalu tekan Kirim di Outlook.</p>
      <form class="donation-confirmation-form" data-form="donation-confirmation">
        <input id="donation-amount" name="amount" type="hidden">
        <div class="donation-form-grid">
          <div class="field">
            <label for="donation-bank">Bank tujuan</label>
            <select id="donation-bank" name="bank" required>
              <option value="">Pilih bank</option>
              <option value="BRI">BRI</option>
              <option value="BCA">BCA</option>
              <option value="HIBANK">HIBANK</option>
            </select>
          </div>
          <div class="field donation-custom-field" id="donation-custom-field" hidden>
            <label for="donation-custom-amount">Nominal transfer (Rp)</label>
            <input id="donation-custom-amount" name="customAmount" type="number" min="1" max="1000000000" step="1">
          </div>
          <div class="field full">
            <label for="donation-proof">Bukti transfer</label>
            <input id="donation-proof" name="proof" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" required>
            <small class="donation-help">Format JPG, PNG, WebP, atau PDF; maksimal 4 MB.</small>
          </div>
        </div>
        <button class="btn btn-primary donation-send-button" type="submit">✉ Buka Outlook dengan lampiran</button>
        <div class="donation-send-status" id="donation-send-status" role="status" aria-live="polite"></div>
      </form>
    </section>
  </section>`;
};
