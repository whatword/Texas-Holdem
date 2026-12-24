'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { createServer } = require('../src/server/server');

/** 測試用客戶端：收集訊息並可等待符合條件的訊息 */
class Client {
  constructor(port) {
    this.ws = new WebSocket(`ws://localhost:${port}/ws`);
    this.messages = [];
    this.waiters = [];
    this.ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      this.messages.push(m);
      if (m.type === 'joined') { this.id = m.id; this.token = m.token; }
      if (m.type === 'state') this.state = m.state;
      if (m.type === 'rooms') this.rooms = m.rooms;
      this.waiters = this.waiters.filter((w) => !w(m));
    });
    this.opened = new Promise((r) => this.ws.on('open', r));
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  /** 等待「之後收到的」符合條件的訊息 */
  waitNext(pred, ms = 3000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('等待逾時')), ms);
      this.waiters.push((m) => { if (pred(m)) { clearTimeout(t); resolve(m); return true; } return false; });
    });
  }
  waitFor(pred, ms = 3000) {
    const past = this.messages.find(pred);
    return past ? Promise.resolve(past) : this.waitNext(pred, ms);
  }
  waitState(pred) { return this.waitFor((m) => m.type === 'state' && pred(m.state)); }
  /** 送出請求並等待回應 (成功類型 ok 或 error) */
  async request(msg, okType) {
    const p = this.waitNext((m) => m.type === okType || m.type === 'error');
    this.send(msg);
    const r = await p;
    if (r.type === 'error') throw new Error(r.message);
    return r;
  }
  async login(name) { await this.opened; await this.request({ type: 'login', name }, 'loggedIn'); await this.waitFor((m) => m.type === 'rooms'); return this; }
  async create(room, name, extra = {}) {
    await this.login(name);
    await this.request({ type: 'createRoom', room, ...extra }, 'joined');
    return this;
  }
  async enter(room, name, token) {
    if (!this.userLoggedIn) { await this.login(name); this.userLoggedIn = true; }
    await this.request({ type: 'joinRoom', room, token }, 'joined');
    return this;
  }
  ready() { this.send({ type: 'ready' }); }
  close() { this.ws.close(); }
}

async function withServer(fn, roomOpts = {}) {
  const app = createServer({ room: { turnTimeMs: 60000, ...roomOpts } });
  const port = await app.listen(0);
  try { await fn(port, app); } finally { await app.close(); }
}

/** 兩人房：都登入、進房。回傳 [a, b] */
async function twoPlayers(port, room) {
  const a = await new Client(port).create(room, 'Alice');
  const b = new Client(port);
  await b.login('Bob');
  b.userLoggedIn = true;
  await b.enter(room, 'Bob');
  return [a, b];
}

test('HTTP 提供首頁與 three.js', async () => {
  await withServer(async (port) => {
    const html = await (await fetch(`http://localhost:${port}/`)).text();
    assert.match(html, /德州撲克/);
    const res = await fetch(`http://localhost:${port}/vendor/three/build/three.module.js`);
    assert.equal(res.status, 200);
  });
});

test('未登入不能建立或加入房間；暱稱與房間參數需合法', async () => {
  await withServer(async (port) => {
    const c = new Client(port);
    await c.opened;
    await assert.rejects(c.request({ type: 'createRoom', room: 'x' }, 'joined'), /請先登入/);
    await assert.rejects(c.request({ type: 'joinRoom', room: 'x' }, 'joined'), /請先登入/);
    await assert.rejects(c.request({ type: 'login', name: ' <> ' }, 'loggedIn'), /暱稱/);
    await c.login('Alice');
    await assert.rejects(c.request({ type: 'createRoom', room: '../x' }, 'joined'), /房間名稱/);
    await assert.rejects(c.request({ type: 'createRoom', room: 'ok', bigBlind: 1 }, 'joined'), /大盲/);
    await assert.rejects(c.request({ type: 'createRoom', room: 'ok', bigBlind: 20, smallBlind: 30 }, 'joined'), /小盲/);
    await assert.rejects(c.request({ type: 'createRoom', room: 'ok', buyIn: 10 }, 'joined'), /買入/);
    await assert.rejects(c.request({ type: 'joinRoom', room: 'nope' }, 'joined'), /不存在/);
    c.send({ type: 'action', action: 'fold' });
    await c.waitFor((m) => m.type === 'error' && /請先加入/.test(m.message));
    c.close();
  });
});

test('大廳：登入後可看到房間列表，建立房間後所有人即時更新', async () => {
  await withServer(async (port) => {
    const watcher = await new Client(port).login('Watcher');
    assert.deepEqual(watcher.rooms, []);
    const next = watcher.waitNext((m) => m.type === 'rooms' && m.rooms.length === 1);
    const a = await new Client(port).create('桌一', 'Alice', { smallBlind: 5, bigBlind: 10, buyIn: 500 });
    const list = (await next).rooms;
    assert.deepEqual(list[0], { name: '桌一', players: 1, maxSeats: 9, smallBlind: 5, bigBlind: 10, buyIn: 500, bots: 0, status: 'waiting' });
    await assert.rejects(new Client(port).create('桌一', 'Bob'), /已被使用/);
    // 其他人從大廳加入
    const joined = watcher.waitNext((m) => m.type === 'rooms' && m.rooms[0] && m.rooms[0].players === 2);
    const b = new Client(port); await b.login('Bob');
    await b.request({ type: 'joinRoom', room: '桌一' }, 'joined');
    await joined;
    // 房間設定生效
    await b.waitState((s) => s.bigBlind === 10 && s.smallBlind === 5);
    assert.equal(b.state.seats.find((p) => p && p.id === b.id).chips, 500);
    a.close(); b.close(); watcher.close();
  });
});

test('離開房間回到大廳；房間空了就從列表消失；可再加入其他房間', async () => {
  await withServer(async (port) => {
    const a = await new Client(port).create('A房', 'Alice');
    const watcher = await new Client(port).login('Watcher');
    assert.equal(watcher.rooms.length, 1);
    const gone = watcher.waitNext((m) => m.type === 'rooms' && m.rooms.length === 0);
    await a.request({ type: 'leave' }, 'left');
    await gone;
    await a.request({ type: 'createRoom', room: 'B房' }, 'joined');
    assert.equal(a.state === undefined, false);
    a.close(); watcher.close();
  });
});

test('準備機制：全員準備才開局，每一手都要重新準備', async () => {
  await withServer(async (port) => {
    const [a, b] = await twoPlayers(port, 'r1');
    await a.waitState((s) => s.seats.filter(Boolean).length === 2);
    // 只有一人準備不會開局
    a.ready();
    await b.waitState((s) => s.seats.some((p) => p && p.ready));
    assert.equal(b.state.phase, 'waiting');
    // 取消準備
    a.send({ type: 'ready', ready: false });
    await b.waitState((s) => s.seats.every((p) => !p || !p.ready));
    a.ready();
    const started = b.waitNext((m) => m.type === 'state' && m.state.phase === 'preflop');
    b.ready();
    await started;
    assert.equal(b.state.handNumber, 1);
    // 底牌保密
    const meA = a.state.seats.find((p) => p.id === a.id);
    const meB = a.state.seats.find((p) => p.id === b.id);
    assert.ok(meA.hole.every(Boolean));
    assert.ok(meB.hole.every((c) => c === null));
    // 開局後準備狀態清除
    assert.ok(b.state.seats.every((p) => !p || !p.ready));
    // 牌局中不能準備
    b.ready();
    await b.waitFor((m) => m.type === 'error' && /不需要準備/.test(m.message));
    // 打完一手 (一人棄牌) 後不會自動開始下一手
    const [first, other] = a.state.you.myTurn ? [a, b] : [b, a];
    first.send({ type: 'action', action: 'fold' });
    await other.waitState((s) => s.phase === 'showdown');
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(other.state.phase, 'showdown');
    const second = other.waitNext((m) => m.type === 'state' && m.state.handNumber === 2);
    a.ready(); b.ready();
    await second;
    a.close(); b.close();
  });
});

test('玩家透過 WebSocket 下注，另一方即時收到更新', async () => {
  await withServer(async (port) => {
    const [a, b] = await twoPlayers(port, 'r2');
    a.ready(); b.ready();
    await a.waitState((s) => s.phase === 'preflop');
    await b.waitState((s) => s.phase === 'preflop');
    const first = a.state.you.myTurn ? a : b;
    const other = first === a ? b : a;
    first.send({ type: 'action', action: 'raise', amount: 100 });
    await other.waitState((s) => s.currentBet === 100 && s.you.myTurn);
    other.send({ type: 'action', action: 'fold' });
    await first.waitState((s) => s.phase === 'showdown');
    assert.equal(first.state.result.showdown, false);
    assert.equal(first.state.result.winners[0], first.id);
    a.close(); b.close();
  });
});

test('錯誤的訊息回傳 error', async () => {
  await withServer(async (port) => {
    const a = await new Client(port).create('r3', 'Alice');
    a.send({ type: 'action', action: 'fold' });
    await a.waitFor((m) => m.type === 'error' && /沒有進行中/.test(m.message));
    a.send({ type: 'bogus' });
    await a.waitFor((m) => m.type === 'error' && /未知/.test(m.message));
    a.ws.send('not json');
    await a.waitFor((m) => m.type === 'error' && /格式/.test(m.message));
    a.close();
  });
});

test('房間滿 9 人後拒絕加入；房間彼此獨立', async () => {
  await withServer(async (port) => {
    const clients = [await new Client(port).create('full', 'P0')];
    for (let i = 1; i < 9; i++) {
      const c = new Client(port); await c.login('P' + i); c.userLoggedIn = true;
      await c.enter('full', 'P' + i);
      clients.push(c);
    }
    const extra = new Client(port); await extra.login('Late');
    await assert.rejects(extra.request({ type: 'joinRoom', room: 'full' }, 'joined'), /已滿/);
    const other = await new Client(port).create('other', 'Solo');
    assert.ok(other.id);
    [...clients, extra, other].forEach((c) => c.close());
  });
});

test('用 token 斷線重連可取回原本座位與籌碼', async () => {
  await withServer(async (port) => {
    const [a, b] = await twoPlayers(port, 'r4');
    const { id, token } = a;
    a.close();
    await b.waitState((s) => s.seats.some((p) => p && p.id === id && p.connected === false));
    const a2 = new Client(port); await a2.login('Alice'); a2.userLoggedIn = true;
    await a2.enter('r4', 'Alice', token);
    assert.equal(a2.id, id);
    await a2.waitState((s) => s.you && s.you.id === id);
    assert.equal(a2.state.seats.filter(Boolean).length, 2);
    a2.close(); b.close();
  });
});

test('行動逾時會自動過牌或棄牌', async () => {
  await withServer(async (port) => {
    const [a, b] = await twoPlayers(port, 'r5');
    a.ready(); b.ready();
    await a.waitState((s) => s.phase === 'showdown' && s.result);
    assert.equal(a.state.result.showdown, false);
    a.close(); b.close();
  }, { turnTimeMs: 150 });
});

test('房間數量上限為 4', async () => {
  await withServer(async (port) => {
    const hosts = [];
    for (let i = 1; i <= 4; i++) hosts.push(await new Client(port).create('房' + i, 'H' + i));
    const fifth = new Client(port); await fifth.login('H5');
    await assert.rejects(fifth.request({ type: 'createRoom', room: '房5' }, 'joined'), /上限/);
    // 有房間關閉後可再建立
    await hosts[0].request({ type: 'leave' }, 'left');
    await fifth.request({ type: 'createRoom', room: '房5' }, 'joined');
    [...hosts, fifth].forEach((c) => c.close());
  });
});

test('房主可新增/移除機器人；機器人自動準備並與真人對打', async () => {
  await withServer(async (port) => {
    const host = await new Client(port).create('bots', 'Host');
    await host.waitState((s) => s.hostId === host.id);
    host.send({ type: 'addBot' });
    await host.waitState((s) => s.seats.filter(Boolean).length === 2);
    const bot = host.state.seats.find((p) => p && p.isBot);
    assert.match(bot.name, /🤖/);
    assert.equal(bot.ready, true, '機器人自動準備');
    assert.equal(host.state.phase, 'waiting', '真人未準備前不會開局');
    host.ready();
    await host.waitState((s) => s.phase === 'preflop');
    // 真人輪到就棄牌，機器人會自己行動，最終這手會結束
    const done = host.waitNext((m) => m.type === 'state' && m.state.phase === 'showdown');
    const fold = (m) => { if (m.type === 'state' && m.state.you.myTurn) host.send({ type: 'action', action: 'fold' }); };
    const onMsg = (d) => fold(JSON.parse(d.toString()));
    host.ws.on('message', onMsg);
    fold({ type: 'state', state: host.state });
    await done;
    assert.equal(host.state.result.winners[0], bot.id);
    // 下一手：機器人已準備好，真人準備後即開始
    host.ws.off('message', onMsg);
    host.send({ type: 'removeBot' });
    await host.waitNext((m) => m.type === 'state' && m.state.seats.filter(Boolean).length === 1);
    host.close();
  }, { botDelayMs: 10 });
});

test('只有房主能管理機器人；房主離開後由其他真人接任', async () => {
  await withServer(async (port) => {
    const [a, b] = await twoPlayers(port, 'hostroom');
    await b.waitState((s) => s.hostId === a.id);
    b.send({ type: 'addBot' });
    await b.waitFor((m) => m.type === 'error' && /房主/.test(m.message));
    const changed = b.waitNext((m) => m.type === 'state' && m.state.hostId === b.id);
    await a.request({ type: 'leave' }, 'left');
    await changed;
    b.close(); a.close();
  });
});

test('只剩機器人時房間自動關閉', async () => {
  await withServer(async (port, app) => {
    const host = await new Client(port).create('solo', 'Host');
    host.send({ type: 'addBot' });
    await host.waitState((s) => s.seats.filter(Boolean).length === 2);
    await host.request({ type: 'leave' }, 'left');
    assert.equal(app.rooms.size, 0);
    host.close();
  });
});

test('提示：只回覆提出者；牌局外回 null，輪到時有建議', async () => {
  await withServer(async (port) => {
    const [a, b] = await twoPlayers(port, 'hint');
    a.send({ type: 'hint' });
    assert.equal((await a.waitNext((m) => m.type === 'hint')).hint, null, '牌局外沒有提示');
    a.ready(); b.ready();
    await a.waitState((s) => s.phase === 'preflop');
    const turn = a.state.you.myTurn ? a : b;
    const other = turn === a ? b : a;
    let leaked = false;
    other.ws.on('message', (d) => { if (JSON.parse(d.toString()).type === 'hint') leaked = true; });
    const r = turn.waitNext((m) => m.type === 'hint');
    turn.send({ type: 'hint' });
    const h = (await r).hint;
    assert.ok(h.suggestion && h.suggestion.reason);
    assert.ok(['fold', 'call', 'check', 'raise', 'allin'].includes(h.suggestion.action));
    // 不影響牌局：仍輪到同一人
    await new Promise((r2) => setTimeout(r2, 100));
    assert.equal(leaked, false);
    // 沒輪到的人只拿到牌力資訊
    const r2 = other.waitNext((m) => m.type === 'hint');
    other.send({ type: 'hint' });
    assert.equal((await r2).hint.suggestion, null);
    a.close(); b.close();
  });
});

test('聊天：房內廣播、清理內容、限制長度與頻率；新加入者收到歷史紀錄', async () => {
  await withServer(async (port) => {
    const [a, b] = await twoPlayers(port, 'chat');
    const got = b.waitNext((m) => m.type === 'chat');
    a.send({ type: 'chat', text: '  大家好  ' });
    const m = (await got).message;
    assert.equal(m.text, '大家好');
    assert.equal(m.name, 'Alice');
    assert.equal(m.id, a.id);
    // 自己也會收到 (用來顯示在自己的畫面)
    await a.waitFor((x) => x.type === 'chat' && x.message.text === '大家好');

    a.send({ type: 'chat', text: '   ' });
    await a.waitFor((x) => x.type === 'error' && /不能是空/.test(x.message));
    const long = b.waitNext((x) => x.type === 'chat' && x.message.text.length > 10);
    a.send({ type: 'chat', text: 'x'.repeat(500) });
    assert.equal((await long).message.text.length, 200);

    // 他房間的人收不到
    const other = await new Client(port).create('别桌', 'Eve');
    let leaked = false;
    other.ws.on('message', (d) => { if (JSON.parse(d.toString()).type === 'chat') leaked = true; });
    // 頻率限制：5 秒內最多 5 則 (前面已送 2 則成功)
    for (let i = 0; i < 6; i++) a.send({ type: 'chat', text: 'spam' + i });
    await a.waitFor((x) => x.type === 'error' && /太快/.test(x.message));
    assert.equal(leaked, false);

    // 新加入者拿到歷史
    const c = new Client(port); await c.login('Carol');
    await c.request({ type: 'joinRoom', room: 'chat' }, 'joined');
    const hist = await c.waitFor((x) => x.type === 'chatHistory');
    assert.equal(hist.messages[0].text, '大家好');
    // 未加入房間不能聊天
    const d = new Client(port); await d.login('Dan');
    d.send({ type: 'chat', text: 'hi' });
    await d.waitFor((x) => x.type === 'error' && /請先加入/.test(x.message));
    [a, b, c, d, other].forEach((x) => x.close());
  });
});
