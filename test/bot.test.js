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
const { drawOuts, boardDanger, positionOf, think } = require('../src/game/bot');
test('聽牌：同花聽牌 9 張、兩頭順 8 張、卡順 4 張、已成順子或河牌為 0', () => {
  assert.equal(drawOuts(['Ah', '5h'], ['9h', '2h', 'Kc']), 9);
  assert.equal(drawOuts(['8c', '9d'], ['Th', 'Jc', '2s']), 8);
  assert.equal(drawOuts(['8c', '9d'], ['Th', 'Qc', '2s']), 4);
  assert.equal(drawOuts(['8c', '9d'], ['Th', 'Jc', 'Qs']), 0);
  assert.equal(drawOuts(['Ah', '5h'], ['9h', '2h', 'Kc', '3d', '7s']), 0);
});
test('牌面危險：公共牌三張同花時，沒有該花色的一對會被扣分', () => {
  const wet = ['9h', '5h', '2h'];
  const dry = ['9s', '5h', '2d'];
  assert.ok(postflopStrength(['Ks', 'Kd'], dry) > postflopStrength(['Ks', 'Kd'], wet));
  assert.ok(Math.abs(boardDanger(['As', 'Kd'], wet, 0) - 0.05) < 1e-9);
  assert.equal(boardDanger(['Ah', 'Kh'], wet, 5), 0);
});
test('一對的價值：超對 > 頂對 > 公共牌上有更大的牌的對子', () => {
  const board = ['2c', '7d', '9h'];
  assert.ok(postflopStrength(['Ks', 'Kd'], board) > postflopStrength(['9s', 'Kd'], board));
  assert.ok(postflopStrength(['9s', 'Kd'], board) > postflopStrength(['7s', 'Kd'], board));
  assert.ok(postflopStrength(['Ks', 'Kd'], ['Jh', 'As', '5h']) < postflopStrength(['Ks', 'Kd'], board));
});
function tableView(extra) {
  const mk = (seat, o = {}) => ({ seat, inHand: true, folded: false, lastAction: null, hole: [null, null], ...o });
  return {
    board: [], pot: 60, currentBet: 0, bigBlind: 20, dealer: 0,
    seats: [mk(0), mk(1), mk(2), mk(3)],
    you: { seat: 0, toCall: 0, canCheck: true, minRaiseTo: 20, maxRaiseTo: 1000 },
    ...extra,
  };
}
test('位置：莊家位 1，莊家左手第一位 0', () => {
  const v = tableView();
  assert.equal(positionOf(v), 1);
  v.you.seat = 1;
  assert.equal(positionOf(v), 0);
});
test('對手人數：同樣的牌，人越多越保守', () => {
  const rng = () => 0.5;
  const mk = (n) => {
    const v = tableView({ board: ['2c', '7d', 'Kh'], pot: 100, currentBet: 60, you: { seat: 0, toCall: 60, canCheck: false, minRaiseTo: 120, maxRaiseTo: 1000 } });
    v.seats[0].hole = ['Ks', '4d'];
    v.seats = v.seats.map((p, i) => (i === 0 || i <= n ? p : { ...p, folded: true }));
    return v;
  };
  assert.ok(think(mk(1), rng).strength > think(mk(3), rng).strength);
});
test('對手行為：面對加注比面對單純下注更保守', () => {
  const rng = () => 0.5;
  const mk = (lastAction) => {
    const v = tableView({ board: ['2c', '7d', 'Kh'], pot: 100, currentBet: 60, you: { seat: 0, toCall: 60, canCheck: false, minRaiseTo: 120, maxRaiseTo: 1000 } });
    v.seats[0].hole = ['Ks', '4d'];
    v.seats[1].lastAction = lastAction;
    return v;
  };
  assert.equal(think(mk('call'), rng).action, 'call');
  assert.equal(think(mk('raise'), rng).action, 'fold');
});
test('強聽牌：沒人下注時有機會半詐唬下注，並在原因中說明聽牌', () => {
  const v = tableView({ board: ['9h', '2h', 'Kc'], pot: 100 });
  v.seats[0].hole = ['Ah', '5h'];
  v.seats[2].folded = true; v.seats[3].folded = true;
  const r = think(v, () => 0.1);
  assert.equal(r.action, 'raise');
  assert.match(r.reason, /聽牌/);
});
