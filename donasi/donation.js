(function () {
  const form = document.getElementById('donation-confirmation-form');
  const amountInput = document.getElementById('donation-amount');
  const customField = document.getElementById('donation-custom-field');
  const customInput = document.getElementById('donation-custom-amount');
  const message = document.getElementById('donation-message');
  const status = document.getElementById('donation-send-status');

  document.querySelectorAll('[data-donation]').forEach((option) => {
    option.addEventListener('click', () => {
      const isCustom = option.dataset.donation === 'custom';
      document.querySelectorAll('[data-donation]').forEach((item) => item.classList.remove('selected'));
      option.classList.add('selected');
      amountInput.value = isCustom ? '' : option.dataset.donation;
      customField.hidden = !isCustom;
      customInput.required = isCustom;
      if (!isCustom) customInput.value = '';

      if (isCustom) {
        message.textContent = 'Silakan cantumkan nominal transfer. Transfer ke salah satu rekening berikut atas nama Syamsul Arifin.';
      } else {
        const amount = new Intl.NumberFormat('id-ID', {
          style: 'currency',
          currency: 'IDR',
          maximumFractionDigits: 0
        }).format(Number(option.dataset.donation));
        message.textContent = `${amount} dipilih. Transfer ke salah satu rekening berikut atas nama Syamsul Arifin.`;
      }
    });
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const amount = Number(amountInput.value || customInput.value);
    const bank = document.getElementById('donation-bank').value;
    const proof = document.getElementById('donation-proof').files[0];
    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000000000) {
      status.textContent = 'Pilih nominal donasi yang valid.';
      return;
    }
    if (!bank) {
      status.textContent = 'Pilih bank tujuan donasi.';
      return;
    }
    if (!proof || !allowedTypes.includes(proof.type)) {
      status.textContent = 'Pilih bukti transfer JPG, PNG, WebP, atau PDF.';
      return;
    }
    if (proof.size > 4 * 1024 * 1024) {
      status.textContent = 'Ukuran bukti transfer maksimal 4 MB.';
      return;
    }

    status.textContent = 'Membuka draf Outlook...';
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const response = await fetch('/api/donations/outlook-draft', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount,
            bank,
            proofName: proof.name,
            proofType: proof.type,
            proofData: reader.result
          })
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Gagal membuka draf Outlook.');
        status.textContent = 'Draf Outlook dibuka dengan bukti terlampir. Periksa draf lalu tekan Kirim.';
      } catch (error) {
        status.textContent = error.message;
      }
    };
    reader.onerror = () => {
      status.textContent = 'Bukti transfer gagal dibaca.';
    };
    reader.readAsDataURL(proof);
  });
})();
