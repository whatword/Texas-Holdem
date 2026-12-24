'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('加減步進依買入金額縮放，且為 1/2/5 × 10^n 的整齊數字', async () => {
  const { raiseStep } = await import('../public/js/chips.mjs');
  assert.equal(raiseStep(1000), 20);
  assert.equal(raiseStep(500), 10);
  assert.equal(raiseStep(5000), 100);
  assert.equal(raiseStep(10000), 200);
  assert.equal(raiseStep(100000), 2000);
  assert.equal(raiseStep(50), 1);
  assert.equal(raiseStep(undefined), 1);
  // 買入越大，步進不會變小
  let prev = 0;
  for (const b of [40, 100, 400, 1000, 2500, 5000, 20000, 1e6]) {
    const s = raiseStep(b);
    assert.ok(s >= prev, `${b} -> ${s}`);
    assert.match(String(s), /^[125]0*$/);
    prev = s;
  }
});

test('stepValue 對齊整數倍並限制在上下限內', async () => {
  const { stepValue } = await import('../public/js/chips.mjs');
  assert.equal(stepValue(40, 1, 20, 40, 1000), 60);
  assert.equal(stepValue(45, 1, 20, 40, 1000), 60);   // 先對齊到整數倍
  assert.equal(stepValue(45, -1, 20, 40, 1000), 40);
  assert.equal(stepValue(60, -1, 20, 40, 1000), 40);
  assert.equal(stepValue(40, -1, 20, 40, 1000), 40, '不低於最小加注');
  assert.equal(stepValue(990, 1, 20, 40, 1000), 1000, '不超過全下上限');
  assert.equal(stepValue(1000, 1, 20, 40, 1000), 1000);
});

test('建立房間的步進：盲注約買入 1%、買入約 10%，皆為整齊數字', async () => {
  const { blindStep, buyInStep, niceStep } = await import('../public/js/chips.mjs');
  assert.equal(blindStep(1000), 10);
  assert.equal(blindStep(5000), 50);
  assert.equal(blindStep(100), 1);
  assert.equal(buyInStep(1000), 100);
  assert.equal(buyInStep(5000), 500);
  assert.equal(buyInStep(200), 20);
  assert.equal(niceStep(0), 1);
  assert.equal(niceStep(14), 10);
  assert.equal(niceStep(15), 20);
});
