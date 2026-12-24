'use strict';
const crypto = require('node:crypto');
const { Table } = require('../game/table');
const { decide, advise, BOT_NAMES } = require('../game/bot');

const OPEN = 1; // WebSocket.OPEN

/**
 * 一個房間 = 一張牌桌 + 連線的玩家 + 計時器 (行動時限、斷線保留)。
 * 新的一手牌在所有玩家都按下「準備」後才會開始。
 */
class Room {
  constructor(name, opts = {}) {
    this.name = name;
    this.turnTimeMs = opts.turnTimeMs ?? 30000;
    this.reconnectGraceMs = opts.reconnectGraceMs ?? 30000;
    this.onChange = opts.onChange || (() => {});
    this.onEmpty = opts.onEmpty || (() => {});
    this.botDelayMs = opts.botDelayMs ?? 1000;
    this.botRng = opts.botRng;
    this.hostId = null;
    this.chatLog = [];
    this.chatTimes = new Map();
    this.botTimer = null;
    this.botKey = null;
    this.table = new Table(opts.table);
    this.sockets = new Map();   // playerId -> ws
    this.tokens = new Map();    // token -> playerId
    this.graceTimers = new Map();
    this.turnTimer = null;
    this.turnKey = null;
    this.turnDeadline = null;
    this.closed = false;
  }

  get size() { return this.table.players.length; }

  /** 仍在桌上的真人玩家 (不含機器人與已標記離開者) */
  get humans() { return this.table.players.filter((p) => !p.isBot && !p.leaving); }

  info() {
    const t = this.table;
    return {
      name: this.name, players: this.size, maxSeats: t.maxSeats,
      smallBlind: t.smallBlind, bigBlind: t.bigBlind, buyIn: t.buyIn,
      bots: t.players.filter((p) => p.isBot).length,
      status: t.handActive ? 'playing' : 'waiting',
    };
  }

  /** 加入或以 token 重新連線。回傳 { id, token } */
  join(ws, name, token) {
    let id = token ? this.tokens.get(token) : null;
    if (id && this.table.getPlayer(id)) {
      this._detach(id, true);
      clearTimeout(this.graceTimers.get(id));
      this.graceTimers.delete(id);
      this.table.getPlayer(id).connected = true;
    } else {
      id = crypto.randomUUID();
      token = crypto.randomBytes(16).toString('hex');
      this.table.addPlayer(id, name);
      this.tokens.set(token, id);
    }
    this.sockets.set(id, ws);
    ws.playerId = id;
    return { id, token };
  }

  /** 連線中斷：保留座位一段時間等待重連 */
  disconnect(ws) {
    const id = ws.playerId;
    if (!id || this.sockets.get(id) !== ws) return;
    this.sockets.delete(id);
    const p = this.table.getPlayer(id);
    if (!p) return;
    p.connected = false;
    this.graceTimers.set(id, setTimeout(() => this.leave(id), this.reconnectGraceMs).unref());
    this.update();
  }

  leave(id) {
    clearTimeout(this.graceTimers.get(id));
    this.graceTimers.delete(id);
    this._detach(id, false);
    this.table.removePlayer(id);
    for (const [t, pid] of this.tokens) if (pid === id) this.tokens.delete(t);
    if (this.hostId === id) { // 房主離開，由下一位真人接任
      const next = this.humans.find((p) => p.id !== id);
      this.hostId = next ? next.id : null;
    }
    this.table.tryStartIfReady(); // 剩下的人若都已準備，直接開始
    this.update();
  }

  _detach(id, closeSocket) {
    const old = this.sockets.get(id);
    this.sockets.delete(id);
    if (old) {
      old.playerId = null; old.room = null;
      if (closeSocket) { try { old.close(4000, 'replaced'); } catch { /* ignore */ } }
    }
  }

  handle(id, msg) {
    switch (msg.type) {
      case 'chat': this._chat(id, msg.text); return;
      case 'hint': { // 只回覆提出者，不會廣播，也不改變牌局
        const p = this.table.getPlayer(id);
        const ws = this.sockets.get(id);
        const inPlay = p && this.table.handActive && p.inHand && !p.folded;
        if (ws) ws.send(JSON.stringify({ type: 'hint', hint: inPlay ? advise(this.table.view(id)) : null }));
        return;
      }
      case 'action': this.table.act(id, msg.action, msg.amount); break;
      case 'ready': this.table.setReady(id, msg.ready !== false); this.table.tryStartIfReady(); break;
      case 'rebuy': this.table.rebuy(id); break;
      case 'addBot': this._requireHost(id); this._addBot(); break;
      case 'removeBot': this._requireHost(id); this._removeBot(msg.id); this.table.tryStartIfReady(); break;
      default: throw new Error('未知的訊息');
    }
    this.update();
  }

  /** 聊天：清理文字、限制長度與頻率，廣播給房內所有人 */
  _chat(id, text) {
    const p = this.table.getPlayer(id);
    if (!p) throw new Error('玩家不在牌桌中');
    const clean = String(text ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
    if (!clean) throw new Error('訊息不能是空的');
    const now = Date.now();
    const recent = (this.chatTimes.get(id) || []).filter((t) => now - t < 5000);
    if (recent.length >= 5) throw new Error('發言太快了，請稍後再試');
    recent.push(now);
    this.chatTimes.set(id, recent);
    const m = { id, name: p.name, text: clean, time: now };
    this.chatLog.push(m);
    if (this.chatLog.length > 50) this.chatLog.shift();
    const payload = JSON.stringify({ type: 'chat', message: m });
    for (const ws of this.sockets.values()) if (ws.readyState === OPEN) ws.send(payload);
  }

  /** 新加入者先收到最近的聊天紀錄 */
  sendChatHistory(ws) {
    if (ws.readyState === OPEN) ws.send(JSON.stringify({ type: 'chatHistory', messages: this.chatLog }));
  }

  _requireHost(id) {
    if (id !== this.hostId) throw new Error('只有房主可以管理機器人');
  }

  _addBot() {
    const t = this.table;
    const used = new Set(t.players.map((p) => p.name));
    const base = BOT_NAMES.find((n) => !used.has(`🤖 ${n}`)) || `玩家${t.players.length + 1}`;
    t.addPlayer(`bot-${crypto.randomUUID()}`, `🤖 ${base}`, { isBot: true });
  }

  _removeBot(botId) {
    const bots = this.table.players.filter((p) => p.isBot);
    const target = botId ? bots.find((b) => b.id === botId) : bots[bots.length - 1];
    if (!target) throw new Error('沒有可移除的機器人');
    this.table.removePlayer(target.id);
  }

  /** 牌局之間：機器人自動重新買入並準備 */
  _prepareBots() {
    const t = this.table;
    if (t.handActive) return;
    for (const p of t.players) {
      if (!p.isBot) continue;
      if (p.chips === 0) t.rebuy(p.id);
      if (!p.ready) t.setReady(p.id, true);
    }
    t.tryStartIfReady();
  }

  /** 輪到機器人時，稍作停頓後行動 */
  _driveBots() {
    const t = this.table;
    if (!t.handActive) { clearTimeout(this.botTimer); this.botTimer = null; this.botKey = null; return; }
    const p = t.seats[t.toAct];
    const key = `${t.handNumber}:${t.actionSeq}`;
    if (!p || !p.isBot || key === this.botKey) return;
    clearTimeout(this.botTimer);
    this.botKey = key;
    this.botTimer = setTimeout(() => {
      this.botTimer = null;
      if (this.closed || t.seats[t.toAct] !== p) return;
      try {
        const d = decide(t.view(p.id), this.botRng);
        t.act(p.id, d.action, d.amount);
      } catch {
        try { t.autoAct(p.id); } catch { /* 狀態已變動 */ }
      }
      this.update();
    }, this.botDelayMs).unref();
  }

  /** 狀態變動後：推播並重新安排計時器 */
  update() {
    if (this.closed) return;
    if (this.humans.length === 0) { this.close(); this.onEmpty(this); return; }
    this._prepareBots();
    this._schedule();
    for (const [id, ws] of this.sockets) {
      if (ws.readyState !== OPEN) continue;
      const state = this.table.view(id);
      state.turnDeadline = this.turnDeadline;
      state.serverTime = Date.now();
      state.turnTimeMs = this.turnTimeMs;
      state.hostId = this.hostId;
      ws.send(JSON.stringify({ type: 'state', state }));
    }
    this._driveBots();
    this.onChange(this);
  }

  _schedule() {
    const t = this.table;
    if (!t.handActive) {
      clearTimeout(this.turnTimer);
      this.turnTimer = null; this.turnKey = null; this.turnDeadline = null;
      return;
    }
    const key = `${t.handNumber}:${t.actionSeq}`;
    if (key === this.turnKey) return;
    clearTimeout(this.turnTimer);
    this.turnKey = key;
    this.turnDeadline = Date.now() + this.turnTimeMs;
    const p = t.seats[t.toAct];
    this.turnTimer = setTimeout(() => {
      try { t.autoAct(p.id); } catch { /* 狀態已變動 */ }
      this.update();
    }, this.turnTimeMs).unref();
  }

  close() {
    this.closed = true;
    clearTimeout(this.turnTimer);
    clearTimeout(this.botTimer);
    for (const t of this.graceTimers.values()) clearTimeout(t);
  }
}

module.exports = { Room };
