'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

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
test('加注步進依買入金額縮放，且不小於籌碼單位', async () => {
  const { raiseStep } = await import('../public/js/chips.mjs');
  assert.equal(raiseStep(2000, 10), 50);
  assert.equal(raiseStep(1000, 10), 20);
  assert.equal(raiseStep(100, 10), 10);
  assert.equal(raiseStep(undefined, 10), 10);
});
