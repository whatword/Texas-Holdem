'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { decide, advise, preflopStrength, postflopStrength } = require('../src/game/bot');
const { Table } = require('../src/game/table');
const { shuffle } = require('../src/game/cards');

test('翻牌前強度：AA > AKs > 72o', () => {
  assert.ok(preflopStrength(['As', 'Ad']) > preflopStrength(['As', 'Ks']));
  assert.ok(preflopStrength(['As', 'Ks']) > preflopStrength(['7c', '2d']));
  assert.ok(preflopStrength(['9s', '8s']) > preflopStrength(['9s', '8d']));
});

test('翻牌後強度：牌型越大越強，公共牌上的對子不算強', () => {
  const board = ['2c', '7d', '9h', 'Js', '3d'];
  assert.ok(postflopStrength(['Ah', 'Ad'], board) > postflopStrength(['Ah', 'Kd'], board));
  assert.ok(postflopStrength(['Jh', 'Kd'], board) > postflopStrength(['Ah', 'Kd'], ['2c', '2d', '9h', 'Js', '3d']));
  assert.ok(postflopStrength(['8h', '9d'], ['9s', 'Th', 'Jc', 'Qd', '2c']) > 0.8);
});

function fakeView({ hole, board = [], toCall = 0, pot = 30, currentBet = 0, chips = 1000 }) {
  return {
    board, pot, currentBet, bigBlind: 20,
    seats: [{ hole }],
    you: { seat: 0, toCall, canCheck: toCall === 0, minRaiseTo: Math.min(currentBet + 20, chips), maxRaiseTo: chips },
  };
}

test('強牌面對大注會跟注或加注，垃圾牌面對大注會棄牌，無人下注時不會棄牌', () => {
  const rng = () => 0.5;
  const strong = decide(fakeView({ hole: ['As', 'Ad'], toCall: 200, currentBet: 200, pot: 300 }), rng);
  assert.ok(['call', 'raise', 'allin'].includes(strong.action));
  const trash = decide(fakeView({ hole: ['7c', '2d'], toCall: 400, currentBet: 400, pot: 500 }), rng);
  assert.equal(trash.action, 'fold');
  const free = decide(fakeView({ hole: ['7c', '2d'] }), rng);
  assert.equal(free.action, 'check');
});

test('機器人互打 40 局：動作皆合法、不會卡住、籌碼守恆', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const randInt = (n) => Math.floor(rnd() * n);
  for (let game = 0; game < 40; game++) {
    const t = new Table({ shuffle: (d) => shuffle(d, randInt) });
    const n = 2 + randInt(6);
    for (let i = 0; i < n; i++) t.addPlayer('b' + i, 'B' + i, { chips: 100 + randInt(1500), isBot: true });
    let total = t.players.reduce((s, p) => s + p.chips, 0);
    for (let hand = 0; hand < 15; hand++) {
      t.players.forEach((p) => { if (p.chips === 0) { t.rebuy(p.id); total += t.buyIn; } t.setReady(p.id); });
      if (!t.tryStartIfReady()) break;
      let guard = 0;
      while (t.handActive) {
        assert.ok(++guard < 400, '牌局沒有結束');
        const p = t.seats[t.toAct];
        const d = decide(t.view(p.id), rnd);
        t.act(p.id, d.action, d.amount); // 若動作不合法會丟出例外
      }
      assert.equal(t.players.reduce((s, p) => s + p.chips, 0), total);
    }
  }
});

test('提示 advise：還沒輪到時只給牌力；輪到時給固定、合理的建議', () => {
  const base = fakeView({ hole: ['As', 'Ad'], toCall: 200, currentBet: 200, pot: 300 });
  base.you.myTurn = false;
  const wait = advise(base);
  assert.equal(wait.suggestion, null);
  assert.match(wait.hand, /口袋對子 A A/);
  assert.equal(wait.label, '極強');

  base.you.myTurn = true;
  const a = advise(base);
  assert.ok(['raise', 'allin'].includes(a.suggestion.action));
  assert.ok(a.suggestion.reason.length > 0);
  assert.deepEqual(advise(base), a, '相同局面每次建議都一致');

  const trash = fakeView({ hole: ['7c', '2d'], toCall: 400, currentBet: 400, pot: 500 });
  trash.you.myTurn = true;
  const f = advise(trash);
  assert.equal(f.suggestion.action, 'fold');
  assert.match(f.suggestion.reason, /不划算/);

  const free = fakeView({ hole: ['7c', '2d'], board: ['Ah', 'Kd', '9s'] });
  free.you.myTurn = true;
  const c = advise(free);
  assert.equal(c.suggestion.action, 'check');
  assert.equal(c.hand, '高牌');
  assert.equal(advise(fakeView({ hole: ['2d', 'Th'] })).hand, '2 10');
});

test('提示建議的動作一定合法 (多局隨機局面)', () => {
  let seed = 99;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const randInt = (n) => Math.floor(rnd() * n);
  for (let game = 0; game < 20; game++) {
    const t = new Table({ shuffle: (d) => shuffle(d, randInt) });
    for (let i = 0; i < 2 + randInt(5); i++) t.addPlayer('p' + i, 'P' + i, { chips: 80 + randInt(1500) });
    for (let hand = 0; hand < 8; hand++) {
      t.players.forEach((p) => { if (p.chips === 0) t.rebuy(p.id); t.setReady(p.id); });
      if (!t.tryStartIfReady()) break;
      while (t.handActive) {
        const p = t.seats[t.toAct];
        const s = advise(t.view(p.id)).suggestion;
        t.act(p.id, s.action, s.amount); // 建議不合法會丟例外
      }
    }
  }
});
