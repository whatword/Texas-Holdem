'use strict';
const test = require('node:test');
const assert = require('node:assert');

const load = () => import('../public/js/stats.mjs');
const mk = (o = {}) => ({
  phase: 'preflop', handNumber: 1, result: null,
  you: { id: 'me', seat: 0 },
  seats: [{ id: 'me', inHand: true, folded: false, allIn: false, ...o.me }, { id: 'b', inHand: true }],
  ...o.s,
});

test('完成一手後累計並以動作計算入池與加注', async () => {
  const { trackState, trackAction, emptyTotal, metrics } = await load();
  const rec = { total: emptyTotal(), cur: null };
  assert.equal(trackState(rec, mk(), 'r'), false);
  trackAction(rec, 'raise');
  const end = mk({ s: { phase: 'showdown', result: { winners: ['me'], showdown: true } } });
  assert.equal(trackState(rec, end, 'r'), true);
  assert.equal(trackState(rec, end, 'r'), false); // 不重複計算
  assert.deepEqual(rec.total, { hands: 1, vpip: 1, raise: 1, fold: 0, allin: 0, won: 1, showdowns: 1, showdownWins: 1 });
  assert.equal(metrics(rec.total).find((m) => m.key === 'win').value, 100);
});

test('棄牌的手不算攤牌，沒有資料時數值為 0', async () => {
  const { trackState, emptyTotal, metrics } = await load();
  const rec = { total: emptyTotal(), cur: null };
  assert.ok(metrics(rec.total).every((m) => m.value === 0));
  trackState(rec, mk(), 'r');
  trackState(rec, mk({ me: { folded: true }, s: { phase: 'showdown', result: { winners: ['b'], showdown: true } } }), 'r');
  assert.equal(rec.total.fold, 1);
  assert.equal(rec.total.showdowns, 0);
});

test('中途才入座的手不計入', async () => {
  const { trackState, emptyTotal } = await load();
  const rec = { total: emptyTotal(), cur: null };
  trackState(rec, mk({ me: { inHand: false } }), 'r');
  trackState(rec, mk({ s: { phase: 'showdown', result: { winners: ['b'], showdown: false } } }), 'r');
  assert.equal(rec.total.hands, 0);
});
