(function (root, factory) {
  const calculator = factory();
  if (typeof module === 'object' && module.exports) module.exports = calculator;
  else root.discountCalculation = calculator;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  const limit = 99999999999999;

  function add(total, quantity, price) {
    const result = total + quantity * price;
    if (!Number.isSafeInteger(result) || result > limit) throw new RangeError('Nilai transaksi melebihi batas yang didukung.');
    return result;
  }

  function percentPrice(price, points) {
    return Number((BigInt(price) * BigInt(10000 - points) + 5000n) / 10000n);
  }

  function product(lines, tiers, quantitySmall, factors) {
    let gross = 0;
    for (const line of lines) gross = add(gross, line.quantity, line.baseCents);
    let best = { total: gross, prices: lines.map((line) => line.baseCents), tier: null };
    for (const tier of tiers) {
      if (Number(tier.minimum_quantity) * factors[tier.unit_level] > quantitySmall) continue;
      const points = tier.discount_percent == null ? 0 : Math.round(Number(tier.discount_percent) * 100);
      const amount = tier.discount_amount == null ? 0 : Math.round(Number(tier.discount_amount) * 100);
      const prices = lines.map((line) => {
        if (tier.discount_amount == null) return percentPrice(line.baseCents, points);
        const deduction = BigInt(amount) * BigInt(line.factor);
        return deduction >= BigInt(line.baseCents) ? 0 : line.baseCents - Number(deduction);
      });
      let total = 0;
      for (let i = 0; i < lines.length; i++) total = add(total, lines[i].quantity, prices[i]);
      if (total < best.total) best = { total, prices, tier };
    }
    return { ...best, gross };
  }

  function order(gross, subtotals, tiers) {
    const subtotal = subtotals.reduce((sum, amount) => add(sum, 1, amount), 0);
    let discount = 0;
    for (const tier of tiers) {
      if (gross < Math.round(Number(tier.minimum_amount) * 100)) continue;
      const candidate = tier.discount_amount == null
        ? subtotal - percentPrice(subtotal, Math.round(Number(tier.discount_percent) * 100))
        : Math.round(Number(tier.discount_amount) * 100);
      discount = Math.max(discount, Math.min(subtotal, candidate));
    }
    const shares = subtotals.map(() => 0);
    if (discount && subtotal) {
      let allocated = 0;
      const remainders = subtotals.map((value, index) => {
        const numerator = BigInt(discount) * BigInt(value);
        shares[index] = Number(numerator / BigInt(subtotal));
        allocated += shares[index];
        return { index, remainder: numerator % BigInt(subtotal) };
      });
      remainders.sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
      for (let i = 0; i < discount - allocated; i++) shares[remainders[i].index]++;
    }
    return { total: subtotal - discount, discount, shares };
  }

  function returnedShare(share, quantity, returned, now) {
    const proportion = (count) => Number(BigInt(share) * BigInt(count) / BigInt(quantity));
    return proportion(returned + now) - proportion(returned);
  }

  return { product, order, returnedShare };
});
