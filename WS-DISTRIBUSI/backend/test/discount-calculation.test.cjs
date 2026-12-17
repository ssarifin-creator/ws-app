const test = require('node:test');
const assert = require('node:assert/strict');
const { product, order, returnedShare } = require('../../frontend/public/discount-calculation.js');

test('chooses the largest product saving across percent and nominal tiers', () => {
  const lines = [
    { quantity: 1, factor: 6, baseCents: 1874 },
    { quantity: 2, factor: 1, baseCents: 312 }
  ];
  const factors = { besar: 6, tengah: 3, kecil: 1 };
  const tiers = [
    { unit_level: 'besar', minimum_quantity: 1, discount_percent: '10.00', discount_amount: null },
    { unit_level: 'kecil', minimum_quantity: 8, discount_percent: null, discount_amount: '0.40' },
    { unit_level: 'kecil', minimum_quantity: 9, discount_percent: '100.00', discount_amount: null }
  ];
  const result = product(lines, tiers, 8, factors);
  assert.deepEqual(result.prices, [1634, 272]);
  assert.equal(result.total, 2178);
  assert.equal(result.gross, 2498);
});

test('uses gross threshold and caps order discounts after product discounts', () => {
  const tiers = [
    { minimum_amount: '10.00', discount_percent: '20.00', discount_amount: null },
    { minimum_amount: '9.00', discount_percent: null, discount_amount: '1.00' }
  ];
  assert.deepEqual(order(1000, [400, 200], tiers), { total: 480, discount: 120, shares: [80, 40] });
  assert.deepEqual(order(1000, [200], [{ minimum_amount: '1', discount_percent: null, discount_amount: '100' }]),
    { total: 0, discount: 200, shares: [200] });
});

test('allocates fractional cents and successive returns without losing money', () => {
  const result = order(300, [100, 100, 100], [{ minimum_amount: '1', discount_percent: null, discount_amount: '0.02' }]);
  assert.deepEqual(result.shares, [1, 1, 0]);
  assert.deepEqual([0, 1, 2].map((returned) => returnedShare(2, 3, returned, 1)), [0, 1, 1]);
});
