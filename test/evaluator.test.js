'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluate, compare, CATEGORY } = require('../src/game/evaluator');
const { createDeck, shuffle } = require('../src/game/cards');

const ev = (s) => evaluate(s.split(' '));

test('辨識各種牌型', () => {
  const cases = [
    ['As Ks Qs Js Ts', CATEGORY.ROYAL_FLUSH],
    ['9h 8h 7h 6h 5h', CATEGORY.STRAIGHT_FLUSH],
    ['9h 9s 9d 9c 5h', CATEGORY.QUADS],
    ['9h 9s 9d 5c 5h', CATEGORY.FULL_HOUSE],
    ['2h 9h 4h 6h Kh', CATEGORY.FLUSH],
    ['5h 6s 7d 8c 9h', CATEGORY.STRAIGHT],
    ['9h 9s 9d 4c 5h', CATEGORY.TRIPS],
    ['9h 9s 4d 4c 5h', CATEGORY.TWO_PAIR],
    ['9h 9s 3d 4c 5h', CATEGORY.PAIR],
    ['Ah 9s 3d 4c 6h', CATEGORY.HIGH_CARD],
  ];
  for (const [hand, cat] of cases) assert.equal(ev(hand).category, cat, hand);
});

test('A-2-3-4-5 是最小的順子，且 A 不能環繞 (Q-K-A-2-3 不是順子)', () => {
  const wheel = ev('Ah 2s 3d 4c 5h');
  assert.equal(wheel.category, CATEGORY.STRAIGHT);
  assert.ok(compare(wheel.score, ev('2h 3s 4d 5c 6h').score) < 0);
  assert.equal(ev('Qh Ks Ad 2c 3h').category, CATEGORY.HIGH_CARD);
});

test('同牌型比較踢腳', () => {
  assert.ok(compare(ev('Ah Ad Ks 5c 3h').score, ev('Ac As Qh 5d 3d').score) > 0);
  assert.ok(compare(ev('Ah Ad Ks Kc 3h').score, ev('Ac As Kh Kd 2d').score) > 0);
  assert.ok(compare(ev('9h 9d 9s 2c 2h').score, ev('8c 8s 8h Ad Ah').score) > 0);
  assert.equal(compare(ev('Ah Ad Ks 5c 3h').score, ev('Ac As Kd 5d 3d').score), 0);
});

test('7 張牌選出最佳 5 張', () => {
  const r = ev('Ah Kh 2c 3d Qh Jh Th');
  assert.equal(r.category, CATEGORY.ROYAL_FLUSH);
  const r2 = ev('2h 2d 2c Ks Kd 9h 4s');
  assert.equal(r2.category, CATEGORY.FULL_HOUSE);
  // 公共牌是順子，但底牌讓同花勝出
  const r3 = ev('5h 6s 7d 8c 9h 2h Kh');
  assert.equal(r3.category, CATEGORY.STRAIGHT);
});

test('牌少於 5 張或多於 7 張會報錯', () => {
  assert.throws(() => evaluate(['As', 'Ks']));
  assert.throws(() => evaluate(createDeck().slice(0, 8)));
});

test('洗牌保留 52 張不重複的牌', () => {
  const d = shuffle(createDeck());
  assert.equal(d.length, 52);
  assert.equal(new Set(d).size, 52);
});
