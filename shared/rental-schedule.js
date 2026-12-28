(function (root, factory) {
  const schedule = factory();
  if (typeof module === 'object' && module.exports) module.exports = schedule;
  else root.rentalSchedule = schedule;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  function invalid(message) { throw Object.assign(new Error(message), { status:400 }); }
  function shiftMonth(value, offset, includeDay = false) {
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1 + offset, 1));
    if (date.getUTCFullYear() > 9999) invalid('Jadwal pembayaran melewati tahun 9999.');
    if (includeDay) {
      const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
      date.setUTCDate(Math.min(day, lastDay));
    }
    return date.toISOString().slice(0, includeDay ? 10 : 7);
  }
  function build({ amount, paymentDate, period, durationMonths = 1 }) {
    if (!['1','12'].includes(String(durationMonths))) invalid('Pilih durasi 1 bulan atau 1 tahun.');
    if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(String(amount))) invalid('Nominal pembayaran harus positif dan maksimal dua desimal.');
    if (typeof paymentDate !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(paymentDate) ||
        !Number.isFinite(Date.parse(paymentDate)) || new Date(paymentDate).toISOString().slice(0,10) !== paymentDate) {
      invalid('Tanggal pembayaran tidak valid.');
    }
    if (typeof period !== 'string' || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(period)) invalid('Periode sewa tidak valid.');
    const months = Number(durationMonths);
    const [whole, fraction = ''] = String(amount).split('.');
    const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2,'0'));
    if (cents < BigInt(months)) invalid(months === 12 ? 'Nominal 1 tahun minimal 0,12 agar setiap bulan bernilai positif.' : 'Nominal pembayaran harus positif.');
    const base = cents / BigInt(months), remainder = cents % BigInt(months);
    return Array.from({ length:months }, (_,index) => {
      const value = base + (BigInt(index) < remainder ? 1n : 0n);
      return {
        amount:`${value / 100n}.${String(value % 100n).padStart(2,'0')}`,
        paymentDate:shiftMonth(paymentDate,index,true),period:shiftMonth(period,index)
      };
    });
  }
  return { build };
});
