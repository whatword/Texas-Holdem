'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Table } = require('../src/game/table');
const { createDeck, shuffle } = require('../src/game/cards');

/**
 * 建立指定牌序：holes 依「從小盲開始的發牌順序」給每位玩家兩張，
 * board 為 [flop1,flop2,flop3,turn,river]。
 */
function stackedDeck(holes, board) {
  const top = [...holes.map((h) => h[0]), ...holes.map((h) => h[1]),
    'Xb', board[0], board[1], board[2], 'Xb', board[3], 'Xb', board[4]];
  const used = new Set(top);
  const rest = createDeck().filter((c) => !used.has(c));
  return [...top, ...rest];
}

/** holes 依玩家索引 (p0, p1, ...) 給定；第一手 dealer 為 p0，發牌從小盲開始 */
function setup(chips, holes, board, opts = {}) {
  const sb = chips.length === 2 ? 0 : 1;
  const dealOrder = holes.map((_, i) => holes[(sb + i) % holes.length]);
  const t = new Table({ smallBlind: 10, bigBlind: 20, shuffle: () => stackedDeck(dealOrder, board), ...opts });
  chips.forEach((c, i) => t.addPlayer('p' + i, 'P' + i, { chips: c }));
  return t;
}
const total = (t) => t.players.reduce((s, p) => s + p.chips, 0);

test('三人桌：盲注位置與第一位行動者', () => {
  const t = setup([1000, 1000, 1000], [['As', 'Ad'], ['Ks', 'Kd'], ['Qs', 'Qd']],
    ['2c', '3d', '9h', '5s', '7c']);
  t.startHand();
  // 第一手：dealer = seat0, SB = seat1, BB = seat2, UTG = seat0
  assert.equal(t.dealer, 0);
  assert.equal(t.getPlayer('p1').bet, 10);
  assert.equal(t.getPlayer('p2').bet, 20);
  assert.equal(t.toAct, 0);
  assert.equal(t.view('p0').pot, 30);
});

test('單挑：莊家是小盲且翻牌前先行動，翻牌後後行動', () => {
  const t = setup([1000, 1000], [['As', 'Ad'], ['Ks', 'Kd']], ['2c', '3d', '9h', '5s', '7c']);
  t.startHand();
  assert.equal(t.dealer, 0);
  assert.equal(t.getPlayer('p0').bet, 10);
  assert.equal(t.toAct, 0);
  t.act('p0', 'call');
  assert.equal(t.toAct, 1, '大盲仍有機會加注');
  t.act('p1', 'check');
  assert.equal(t.phase, 'flop');
  assert.equal(t.toAct, 1, '翻牌後大盲先行動');
});

test('所有人棄牌，剩下的人不攤牌直接贏得底池', () => {
  const t = setup([1000, 1000, 1000], [['As', 'Ad'], ['Ks', 'Kd'], ['Qs', 'Qd']],
    ['2c', '3d', '9h', '5s', '7c']);
  t.startHand();
  t.act('p0', 'raise', 60);
  t.act('p1', 'fold');
  t.act('p2', 'fold');
  assert.equal(t.phase, 'showdown');
  assert.equal(t.result.showdown, false);
  assert.equal(t.getPlayer('p0').chips, 1030);
  assert.equal(t.getPlayer('p1').chips, 990);
  assert.equal(t.getPlayer('p2').chips, 980);
  // 未攤牌時不會公開任何人的底牌
  assert.deepEqual(t.view('p1').seats[0].hole, [null, null]);
});

test('完整一手牌到攤牌，最好的牌贏，且他人底牌在攤牌前保密', () => {
  const t = setup([1000, 1000], [['As', 'Ad'], ['Ks', 'Kd']], ['2c', '3d', '9h', '5s', '7c']);
  t.startHand();
  t.act('p0', 'call');
  t.act('p1', 'check');
  assert.deepEqual(t.view('p0').seats[1].hole, [null, null]);
  assert.deepEqual(t.view('p0').seats[0].hole, ['As', 'Ad']);
  assert.equal(t.board.length, 3);
  t.act('p1', 'raise', 40);
  t.act('p0', 'call');
  assert.equal(t.board.length, 4);
  t.act('p1', 'check');
  t.act('p0', 'check');
  assert.equal(t.board.length, 5);
  t.act('p1', 'check');
  t.act('p0', 'check');
  assert.equal(t.phase, 'showdown');
  assert.equal(t.result.showdown, true);
  assert.deepEqual(t.result.winners, ['p0']);
  assert.equal(t.getPlayer('p0').chips, 1060);
  assert.equal(t.getPlayer('p1').chips, 940);
  assert.deepEqual(t.view('p1').seats[0].hole, ['As', 'Ad'], '攤牌後公開');
});

test('邊池：短碼全下者只能贏得自己有份的底池', () => {
  // p0 100, p1 300, p2 1000。p0 的牌最強、p1 次之、p2 最弱
  const t = setup([100, 300, 1000], [['As', 'Ad'], ['Ks', 'Kd'], ['Qs', 'Qd']],
    ['2c', '3d', '9h', '5s', '7c']);
  t.startHand();
  t.act('p0', 'allin');   // 100
  t.act('p1', 'allin');   // 300 (p1 為小盲)
  t.act('p2', 'call');    // 300
  assert.equal(t.phase, 'showdown', '剩一人可行動時自動發完公共牌');
  assert.equal(t.board.length, 5);
  // 主池 100*3=300 給 p0；邊池 200*2=400 給 p1；p2 多出的 700 退回
  assert.equal(t.getPlayer('p0').chips, 300);
  assert.equal(t.getPlayer('p1').chips, 400);
  assert.equal(t.getPlayer('p2').chips, 700);
  assert.equal(total(t), 1400);
});

test('平手平分底池', () => {
  // p1、p2 的最佳牌都是公共牌上的皇家同花順
  const t = setup([1000, 1000, 1000], [['2s', '3d'], ['2h', '3c'], ['4s', '4d']],
    ['As', 'Ks', 'Qs', 'Js', 'Ts']);
  t.startHand(); // dealer p0, SB p1, BB p2
  t.act('p0', 'call');
  t.act('p1', 'call');
  t.act('p2', 'raise', 40);
  t.act('p0', 'fold');      // p0 已投入 20
  t.act('p1', 'call');
  while (t.handActive) t.act(t.seats[t.toAct].id, 'check');
  assert.equal(total(t), 3000);
  assert.deepEqual([...t.result.winners].sort(), ['p1', 'p2']);
  // 底池 20 + 40 + 40 = 100，平分
  assert.equal(t.getPlayer('p0').chips, 980);
  assert.equal(t.getPlayer('p1').chips, 1010);
  assert.equal(t.getPlayer('p2').chips, 1010);
});

test('平手時無法整除的零頭，給莊家左手邊最近的贏家', () => {
  const t = setup([1000, 1000, 1000], [['2s', '3d'], ['5h', '6c'], ['4s', '4d']],
    ['As', 'Ks', 'Qs', 'Js', 'Ts'], { smallBlind: 5, bigBlind: 10 });
  t.startHand();             // dealer p0, SB p1(5), BB p2(10)
  t.act('p0', 'call');       // 10
  t.act('p1', 'fold');       // 已投入 5
  t.act('p2', 'check');
  while (t.handActive) t.act(t.seats[t.toAct].id, 'check');
  // 底池 25，p0 與 p2 平手。p2 在 dealer 左手邊 (距離較近) 多拿 1 個
  assert.equal(t.getPlayer('p2').chips, 1003);
  assert.equal(t.getPlayer('p0').chips, 1002);
  assert.equal(t.getPlayer('p1').chips, 995);
});

test('非法動作會被拒絕', () => {
  const t = setup([1000, 1000, 1000], [['As', 'Ad'], ['Ks', 'Kd'], ['Qs', 'Qd']],
    ['2c', '3d', '9h', '5s', '7c']);
  t.startHand();
  assert.throws(() => t.act('p1', 'call'), /還沒輪到/);
  assert.throws(() => t.act('p0', 'check'), /不能過牌/);
  assert.throws(() => t.act('p0', 'raise', 30), /最小加注到 40/);
  assert.throws(() => t.act('p0', 'raise', 5000), /籌碼不足/);
  assert.throws(() => t.act('p0', 'raise', 50.5), /整數/);
  assert.throws(() => t.act('p0', 'raise', '50'), /整數/);
  assert.throws(() => t.act('p0', 'dance'), /未知/);
  assert.throws(() => t.act('nobody', 'fold'), /不在牌桌/);
  t.act('p0', 'raise', 40);
  assert.throws(() => t.act('p1', 'raise', 50), /最小加注到 60/);
  t.act('p1', 'raise', 60);
});

test('不足最小加注的全下被允許，且其他人需補足差額', () => {
  const t = setup([1000, 1000, 50], [['As', 'Ad'], ['Ks', 'Kd'], ['Qs', 'Qd']],
    ['2c', '3d', '9h', '5s', '7c']);
  t.startHand();
  t.act('p0', 'raise', 40);
  t.act('p1', 'call');
  t.act('p2', 'allin'); // 50，只加 10，小於最小加注 20
  assert.equal(t.currentBet, 50);
  assert.equal(t.minRaise, 20, '短全下不改變最小加注額');
  assert.equal(t.toAct, 0);
  t.act('p0', 'call');
  t.act('p1', 'call');
  assert.equal(t.phase, 'flop');
});

test('重新買入只限籌碼為 0 且不在牌局中', () => {
  const t = setup([1000, 1000], [['2s', '3d'], ['As', 'Ad']], ['Kc', 'Qd', '9h', '5s', '7c']);
  assert.throws(() => t.rebuy('p0'), /仍有籌碼/);
  t.startHand();
  t.act('p0', 'allin');
  t.act('p1', 'call');
  assert.equal(t.getPlayer('p0').chips, 0);
  assert.equal(t.view('p0').you.canRebuy, true);
  t.rebuy('p0');
  assert.equal(t.getPlayer('p0').chips, 1000);
});

test('牌局中離開：自動棄牌，本手結束後移除座位', () => {
  const t = setup([1000, 1000, 1000], [['As', 'Ad'], ['Ks', 'Kd'], ['Qs', 'Qd']],
    ['2c', '3d', '9h', '5s', '7c']);
  t.startHand();
  t.removePlayer('p0'); // 輪到 p0 時離開
  assert.equal(t.toAct, 1);
  assert.ok(t.getPlayer('p0'), '仍保留座位直到本手結束');
  t.act('p1', 'fold');
  assert.equal(t.phase, 'showdown');
  assert.equal(t.getPlayer('p0'), null);
  assert.equal(total(t), 2000, 'p0 的籌碼已離桌');
  assert.equal(t.getPlayer('p2').chips, 1010);
});

test('桌上少於兩位有籌碼的玩家時不能開局', () => {
  const t = new Table();
  t.addPlayer('a', 'A');
  assert.equal(t.startHand(), false);
  assert.equal(t.phase, 'waiting');
});

test('隨機模擬：多手牌後籌碼總量守恆、狀態機不卡死', () => {
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const randInt = (n) => Math.floor(rnd() * n);
  for (let game = 0; game < 30; game++) {
    const t = new Table({ shuffle: (d) => shuffle(d, randInt) });
    const n = 2 + randInt(7);
    for (let i = 0; i < n; i++) t.addPlayer('p' + i, 'P' + i, { chips: 50 + randInt(1500) });
    const start = total(t);
    for (let hand = 0; hand < 25; hand++) {
      if (!t.startHand()) break;
      let guard = 0;
      while (t.handActive) {
        assert.ok(++guard < 500, '牌局沒有結束');
        const p = t.seats[t.toAct];
        const toCall = t.currentBet - p.bet;
        const r = rnd();
        if (r < 0.15) t.act(p.id, 'fold');
        else if (r < 0.25) t.act(p.id, 'allin');
        else if (r < 0.4 && p.bet + p.chips > t.currentBet + t.minRaise) {
          t.act(p.id, 'raise', t.currentBet + t.minRaise + randInt(Math.max(1, p.chips - toCall - t.minRaise)));
        } else t.act(p.id, toCall > 0 ? 'call' : 'check');
      }
      assert.equal(total(t), start, `第 ${game} 局第 ${hand} 手籌碼不守恆`);
      for (const p of t.players) assert.ok(p.chips >= 0);
    }
  }
});

test('準備：全員準備才開局，開局後重置', () => {
  const t = new Table({ shuffle: (d) => d });
  t.addPlayer('a', 'A'); t.addPlayer('b', 'B');
  t.setReady('a');
  assert.equal(t.tryStartIfReady(), false);
  t.setReady('b');
  assert.equal(t.tryStartIfReady(), true);
  assert.ok(t.handActive);
  assert.ok(t.players.every((p) => !p.ready));
  assert.throws(() => t.setReady('a'), /不需要準備/);
  // 結束一手後必須重新準備
  t.act(t.seats[t.toAct].id, 'fold');
  assert.equal(t.tryStartIfReady(), false);
  assert.equal(t.view('a').you.canReady, true);
});

test('籌碼用完的玩家必須重新買入並準備後，牌局才會繼續', () => {
  const t = setup([1000, 1000, 1000], [['As', 'Ad'], ['2s', '7d'], ['3s', '8d']],
    ['Kc', 'Qd', '9h', '5s', '7c'], { shuffle: undefined });
  t.shuffle = (d) => d; // 以下只關心籌碼歸零後的流程
  const broke = t.getPlayer('p1');
  broke.chips = 0; // 模擬 p1 已輸光
  t.setReady('p0'); t.setReady('p2');
  assert.equal(t.allReady(), false, '有玩家沒籌碼時不能開局');
  assert.equal(t.tryStartIfReady(), false);
  assert.throws(() => t.setReady('p1'), /籌碼不足/);
  assert.equal(t.view('p1').you.canRebuy, true);
  t.rebuy('p1');
  assert.equal(t.tryStartIfReady(), false, '重新買入後還要準備');
  t.setReady('p1');
  assert.equal(t.tryStartIfReady(), true);
  assert.equal(t.getPlayer('p1').chips + t.getPlayer('p1').bet, 1000);
});

test('輸光的玩家離開後，其餘已準備的玩家可繼續', () => {
  const t = new Table({ shuffle: (d) => d });
  t.addPlayer('a', 'A'); t.addPlayer('b', 'B'); t.addPlayer('c', 'C', { chips: 0 });
  t.setReady('a'); t.setReady('b');
  assert.equal(t.tryStartIfReady(), false);
  t.removePlayer('c');
  assert.equal(t.tryStartIfReady(), true);
});

test('只有一位玩家準備不會開局；中途入座者可預先準備', () => {
  const t = new Table({ shuffle: (d) => d });
  t.addPlayer('a', 'A'); t.addPlayer('b', 'B');
  t.setReady('a'); t.setReady('b');
  t.tryStartIfReady();
  t.addPlayer('late', 'L');
  t.setReady('late'); // 本手未參與，可預先準備
  assert.equal(t.getPlayer('late').ready, true);
  assert.equal(t.allReady(), false);
});

test('狀態視圖包含買入金額 (供前端決定下注步進)', () => {
  const t = new Table({ buyIn: 500 });
  t.addPlayer('a', 'A');
  assert.equal(t.view('a').buyIn, 500);
});
test('籌碼單位：加注必須是倍數 (全下除外)，平分底池後籌碼仍是單位的倍數', () => {
  const t = setup([2000, 2000, 2000], [['2s', '3d'], ['As', 'Ad'], ['Ah', 'Ac']],
    ['Kc', 'Kd', '9h', '5s', '7c'], { chipUnit: 10 });
  t.startHand();
  assert.throws(() => t.act('p0', 'raise', 65), /10 的倍數/);
  t.act('p0', 'raise', 60);
  t.act('p1', 'call');
  t.act('p2', 'call');
  for (let i = 0; i < 20 && t.handActive; i++) {
    const p = t.players.find((x) => x.seat === t.toAct);
    t.act(p.id, p.bet < t.currentBet ? 'call' : 'check');
  }
  assert.equal(t.handActive, false);
  assert.equal(total(t), 6000);
  assert.ok(t.players.every((p) => p.chips % 10 === 0));
});
