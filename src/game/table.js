'use strict';
const { createDeck, shuffle } = require('./cards');
const { evaluate, compare } = require('./evaluator');

const STREETS = ['preflop', 'flop', 'turn', 'river'];

/**
 * 一張德州撲克牌桌的完整規則引擎 (無網路、無計時器，方便測試)。
 *
 * 座位以固定索引表示。一手牌的狀態機：
 *   waiting -> preflop -> flop -> turn -> river -> showdown(本手結束)
 * 下注金額一律以「本輪累計下注額 (raise to)」表示。
 */
class Table {
  constructor(opts = {}) {
    this.smallBlind = opts.smallBlind ?? 10;
    this.bigBlind = opts.bigBlind ?? 20;
    this.buyIn = opts.buyIn ?? 1000;
    this.chipUnit = opts.chipUnit ?? 1; // 籌碼最小單位：下注/加注必須是它的倍數 (全下除外)
    this.maxSeats = opts.maxSeats ?? 9;
    this.shuffle = opts.shuffle ?? ((deck) => shuffle(deck)); // 測試可注入固定牌序 (索引 0 為牌頂)
    this.seats = Array(this.maxSeats).fill(null);
    this.phase = 'waiting';
    this.dealer = -1;
    this.board = [];
    this.deck = [];
    this.currentBet = 0;
    this.minRaise = this.bigBlind;
    this.toAct = null;
    this.handNumber = 0;
    this.actionSeq = 0; // 每次有效動作 +1，供外部判斷計時器是否需重置
    this.result = null;
    this.log = [];
  }

  // ---------- 玩家管理 ----------

  get handActive() { return STREETS.includes(this.phase); }

  get players() { return this.seats.filter(Boolean); }

  getPlayer(id) { return this.players.find((p) => p.id === id) || null; }

  addPlayer(id, name, opts = {}) {
    if (this.getPlayer(id)) throw new Error('玩家已在牌桌中');
    const seat = this.seats.findIndex((s) => s === null);
    if (seat === -1) throw new Error('牌桌已滿');
    const p = {
      id, name, seat,
      chips: opts.chips ?? this.buyIn,
      hole: [], bet: 0, totalBet: 0,
      folded: true, allIn: false, hasActed: false, inHand: false,
      leaving: false, connected: true, ready: false, isBot: !!opts.isBot, lastAction: null, hand: null,
    };
    this.seats[seat] = p;
    this._log(`${name} 入座`);
    return p;
  }

  /** 離開牌桌。若正在牌局中，先棄牌，待本手結束後才移除座位。 */
  removePlayer(id) {
    const p = this.getPlayer(id);
    if (!p) return;
    if (this.handActive && p.inHand) {
      p.leaving = true;
      if (!p.folded) {
        p.folded = true;
        p.lastAction = 'fold';
        this._log(`${p.name} 離開並棄牌`);
        if (this.toAct === p.seat) this._progress(p.seat);
        else if (this._alive().length === 1) this._awardUncontested(this._alive()[0]);
      }
    } else {
      this.seats[p.seat] = null;
      this._log(`${p.name} 離席`);
    }
  }

  /** 籌碼歸零的玩家在兩手牌之間可重新買入 */
  rebuy(id) {
    const p = this.getPlayer(id);
    if (!p) throw new Error('玩家不在牌桌中');
    if (p.chips > 0) throw new Error('仍有籌碼，無法重新買入');
    if (this.handActive && p.inHand) throw new Error('牌局進行中無法重新買入');
    p.chips = this.buyIn;
    this._log(`${p.name} 重新買入 ${this.buyIn}`);
  }

  /** 設定準備狀態。牌局進行中，只有沒參與本手的玩家 (中途入座者) 可預先準備 */
  setReady(id, ready = true) {
    const p = this.getPlayer(id);
    if (!p) throw new Error('玩家不在牌桌中');
    if (this.handActive && p.inHand) throw new Error('牌局進行中，不需要準備');
    if (ready && p.chips <= 0) throw new Error('籌碼不足，請先重新買入');
    p.ready = !!ready;
  }

  /**
   * 桌上每位玩家都已準備，且至少兩人。
   * 籌碼用完的玩家必須先重新買入才能準備，因此會讓牌局等待他。
   */
  allReady() {
    const ps = this.players;
    return ps.length >= 2 && ps.every((p) => p.ready);
  }

  /** 全員準備就自動開始新的一手。回傳是否開局 */
  tryStartIfReady() {
    if (this.handActive || !this.allReady()) return false;
    return this.startHand();
  }

  canStartHand() {
    return !this.handActive && this.players.filter((p) => p.chips > 0).length >= 2;
  }

  // ---------- 開局 ----------

  startHand() {
    if (this.handActive) throw new Error('牌局進行中');
    if (!this.canStartHand()) { this.phase = 'waiting'; return false; }

    for (const p of this.players) {
      p.inHand = p.chips > 0;
      p.folded = !p.inHand;
      p.hole = []; p.bet = 0; p.totalBet = 0;
      p.allIn = false; p.hasActed = false; p.lastAction = null; p.hand = null;
      p.ready = false; // 每一手都需要重新準備
    }
    const inHand = this.players.filter((p) => p.inHand);

    this.handNumber++;
    this.result = null;
    this.board = [];
    this.deck = this.shuffle(createDeck()).slice();
    this.dealer = this._nextSeat(this.dealer, (p) => p.inHand);

    // 單挑時莊家同時是小盲
    const sbSeat = inHand.length === 2 ? this.dealer : this._nextSeat(this.dealer, (p) => p.inHand);
    const bbSeat = this._nextSeat(sbSeat, (p) => p.inHand);

    for (let round = 0; round < 2; round++) {
      let seat = sbSeat;
      for (let i = 0; i < inHand.length; i++) {
        this.seats[seat].hole.push(this.deck.shift());
        seat = this._nextSeat(seat, (p) => p.inHand);
      }
    }

    this._post(this.seats[sbSeat], this.smallBlind, '小盲');
    this._post(this.seats[bbSeat], this.bigBlind, '大盲');
    this.currentBet = Math.max(...inHand.map((p) => p.bet));
    this.minRaise = this.bigBlind;
    this.phase = 'preflop';
    this._log(`--- 第 ${this.handNumber} 手開始，莊家：${this.seats[this.dealer].name} ---`);
    this.actionSeq++;
    this._progress(bbSeat);
    return true;
  }

  // ---------- 玩家動作 ----------

  /**
   * @param {string} action 'fold' | 'check' | 'call' | 'raise' | 'allin'
   * @param {number} [amount] raise 時為「加注到」的總額
   */
  act(id, action, amount) {
    if (!this.handActive) throw new Error('目前沒有進行中的牌局');
    const p = this.getPlayer(id);
    if (!p) throw new Error('玩家不在牌桌中');
    if (this.toAct !== p.seat) throw new Error('還沒輪到你');

    const toCall = this.currentBet - p.bet;
    const maxTo = p.bet + p.chips;

    if (action === 'allin') {
      if (maxTo > this.currentBet) { action = 'raise'; amount = maxTo; } else action = 'call';
    }

    switch (action) {
      case 'fold':
        p.folded = true;
        p.lastAction = 'fold';
        this._log(`${p.name} 棄牌`);
        break;
      case 'check':
        if (toCall > 0) throw new Error('必須跟注或棄牌，不能過牌');
        p.lastAction = 'check';
        this._log(`${p.name} 過牌`);
        break;
      case 'call': {
        if (toCall <= 0) throw new Error('沒有需要跟注的金額，請過牌');
        const pay = Math.min(toCall, p.chips);
        this._put(p, pay);
        p.lastAction = p.allIn ? 'allin' : 'call';
        this._log(`${p.name} ${p.allIn ? '全下' : '跟注'} ${pay}`);
        break;
      }
      case 'raise': {
        if (!Number.isSafeInteger(amount)) throw new Error('金額必須是整數');
        if (amount > maxTo) throw new Error('籌碼不足');
        if (amount % this.chipUnit && amount < maxTo) throw new Error(`金額必須是 ${this.chipUnit} 的倍數`);
        if (amount <= this.currentBet) throw new Error('加注金額必須高於目前下注額');
        const inc = amount - this.currentBet;
        if (inc < this.minRaise && amount < maxTo) {
          throw new Error(`最小加注到 ${this.currentBet + this.minRaise}`);
        }
        const verb = this.currentBet === 0 ? '下注' : '加注到';
        this._put(p, amount - p.bet);
        if (inc >= this.minRaise) {
          this.minRaise = inc;
          // 完整加注會重新開放行動
          for (const o of this.players) if (o !== p) o.hasActed = false;
        }
        this.currentBet = amount;
        p.lastAction = p.allIn ? 'allin' : 'raise';
        this._log(`${p.name} ${p.allIn ? '全下到' : verb} ${amount}`);
        break;
      }
      default:
        throw new Error('未知的動作');
    }
    p.hasActed = true;
    this.actionSeq++;
    this._progress(p.seat);
  }

  /** 超時時的預設動作：能過牌就過牌，否則棄牌 */
  autoAct(id) {
    const p = this.getPlayer(id);
    if (!p || this.toAct !== p.seat) return;
    this.act(id, p.bet >= this.currentBet ? 'check' : 'fold');
  }

  // ---------- 內部流程 ----------

  _alive() { return this.players.filter((p) => p.inHand && !p.folded); }

  _nextSeat(from, pred) {
    for (let i = 1; i <= this.maxSeats; i++) {
      const s = (from + i + this.maxSeats) % this.maxSeats;
      const p = this.seats[s];
      if (p && pred(p)) return s;
    }
    return null;
  }

  _put(p, amount) {
    p.chips -= amount; p.bet += amount; p.totalBet += amount;
    if (p.chips === 0) p.allIn = true;
  }

  _post(p, amount, label) {
    const pay = Math.min(amount, p.chips);
    this._put(p, pay);
    this._log(`${p.name} 下${label} ${pay}`);
  }

  /** 決定下一位行動者；若本輪下注結束則進入下一階段 */
  _progress(from) {
    const alive = this._alive();
    if (alive.length === 1) { this._awardUncontested(alive[0]); return; }

    const canAct = alive.filter((p) => !p.allIn);
    let next = null;
    const nobodyToBetAgainst = canAct.length <= 1 && canAct.every((p) => p.bet >= this.currentBet);
    if (!nobodyToBetAgainst) {
      next = this._nextSeat(from, (p) =>
        p.inHand && !p.folded && !p.allIn && (!p.hasActed || p.bet < this.currentBet));
    }
    if (next === null) this._endStreet();
    else this.toAct = next;
  }

  _endStreet() {
    this.toAct = null;
    for (const p of this.players) { p.bet = 0; p.hasActed = false; }
    this.currentBet = 0;
    this.minRaise = this.bigBlind;

    const idx = STREETS.indexOf(this.phase);
    if (idx === STREETS.length - 1) { this._showdown(); return; }
    this.phase = STREETS[idx + 1];
    this.deck.shift(); // 燒牌
    const n = this.phase === 'flop' ? 3 : 1;
    for (let i = 0; i < n; i++) this.board.push(this.deck.shift());
    this._log(`發出${{ flop: '翻牌', turn: '轉牌', river: '河牌' }[this.phase]}：${this.board.slice(-n).join(' ')}`);
    for (const p of this.players) if (!p.folded && !p.allIn) p.lastAction = null;
    this.actionSeq++;
    this._progress(this.dealer);
  }

  /** 依各玩家總投入額拆分主池與邊池 */
  _buildPots() {
    const contributors = this.players.filter((p) => p.totalBet > 0);
    const alive = this._alive();
    const levels = [...new Set(alive.map((p) => p.totalBet))].sort((a, b) => a - b);
    const pots = [];
    let prev = 0;
    levels.forEach((level, i) => {
      const cap = i === levels.length - 1 ? Infinity : level; // 最高層吸收棄牌者多出的死錢
      let amount = 0;
      for (const p of contributors) amount += Math.max(0, Math.min(p.totalBet, cap) - prev);
      const eligible = alive.filter((p) => p.totalBet >= level);
      if (amount > 0) pots.push({ amount, eligible });
      prev = level;
    });
    return pots;
  }

  /** 從莊家左手邊開始的座位順序，用於分配無法整除的零頭 */
  _orderFromDealer(players) {
    const dist = (p) => (p.seat - this.dealer - 1 + this.maxSeats) % this.maxSeats;
    return players.slice().sort((a, b) => dist(a) - dist(b));
  }

  _showdown() {
    this.phase = 'showdown';
    const alive = this._alive();
    for (const p of alive) p.hand = evaluate([...p.hole, ...this.board]);

    const won = new Map();
    const pots = this._buildPots().map((pot) => {
      let best = null;
      let winners = [];
      for (const p of pot.eligible) {
        const c = best ? compare(p.hand.score, best) : 1;
        if (c > 0) { best = p.hand.score; winners = [p]; } else if (c === 0) winners.push(p);
      }
      winners = this._orderFromDealer(winners);
      const u = this.chipUnit;
      const share = Math.floor(pot.amount / u / winners.length) * u;
      let rem = pot.amount - share * winners.length;
      for (const w of winners) {
        const extra = Math.min(rem, u);
        rem -= extra;
        won.set(w.id, (won.get(w.id) || 0) + share + extra);
      }
      return { amount: pot.amount, winners: winners.map((w) => w.id) };
    });

    for (const [id, amt] of won) this.getPlayer(id).chips += amt;
    this.result = {
      showdown: true,
      pots,
      winners: [...won.keys()],
      hands: Object.fromEntries(alive.map((p) => [p.id, {
        category: p.hand.category, name: p.hand.name, cards: p.hand.cards, won: won.get(p.id) || 0,
      }])),
    };
    for (const [id, amt] of won) {
      const p = this.getPlayer(id);
      this._log(`${p.name} 以「${p.hand.name}」贏得 ${amt}`);
    }
    this._finishHand();
  }

  _awardUncontested(winner) {
    const total = this.players.reduce((s, p) => s + p.totalBet, 0);
    winner.chips += total;
    this.phase = 'showdown';
    this.result = {
      showdown: false,
      pots: [{ amount: total, winners: [winner.id] }],
      winners: [winner.id],
      hands: { [winner.id]: { category: null, name: null, cards: [], won: total } },
    };
    this._log(`${winner.name} 贏得 ${total} (其他人皆棄牌)`);
    this._finishHand();
  }

  _finishHand() {
    if (this.result) {
      // 結算明細：每位參與本手的玩家投入與贏得的籌碼
      this.result.players = this.players.filter((p) => p.totalBet > 0 || (this.result.hands[p.id] && this.result.hands[p.id].won > 0))
        .map((p) => ({ id: p.id, bet: p.totalBet, won: (this.result.hands[p.id] && this.result.hands[p.id].won) || 0 }));
    }
    this.toAct = null;
    this.actionSeq++;
    for (const p of this.players) if (p.leaving) this.seats[p.seat] = null;
  }

  _log(msg) {
    this.log.push(msg);
    if (this.log.length > 50) this.log.shift();
  }

  // ---------- 給客戶端的視圖 ----------

  /** 產生特定玩家看得到的狀態 (隱藏他人底牌) */
  view(forId) {
    const revealAll = this.phase === 'showdown' && this.result && this.result.showdown;
    const me = this.getPlayer(forId);
    const pot = this.players.reduce((s, p) => s + p.totalBet, 0);

    const seats = this.seats.map((p) => {
      if (!p) return null;
      let hole = [];
      if (p.hole.length) {
        const visible = p.id === forId || (revealAll && !p.folded);
        hole = visible ? p.hole.slice() : p.hole.map(() => null);
      }
      const h = revealAll && p.hand ? p.hand : null;
      return {
        id: p.id, name: p.name, seat: p.seat, chips: p.chips, bet: p.bet,
        folded: p.folded, allIn: p.allIn, inHand: p.inHand, connected: p.connected,
        lastAction: p.lastAction, ready: p.ready, isBot: p.isBot, hole,
        hand: h ? { category: h.category, name: h.name, cards: h.cards } : null,
      };
    });

    let you = null;
    if (me) {
      const toCall = Math.max(0, this.currentBet - me.bet);
      const myTurn = this.handActive && this.toAct === me.seat;
      you = {
        id: me.id, seat: me.seat, myTurn, toCall: Math.min(toCall, me.chips),
        canCheck: toCall === 0,
        minRaiseTo: Math.min(this.currentBet + this.minRaise, me.bet + me.chips),
        maxRaiseTo: me.bet + me.chips,
        ready: me.ready,
        canReady: me.chips > 0 && !(this.handActive && me.inHand),
        canRebuy: me.chips === 0 && !(this.handActive && me.inHand),
      };
    }

    return {
      phase: this.phase, handNumber: this.handNumber, dealer: this.dealer,
      board: this.board.slice(), pot, currentBet: this.currentBet, minRaise: this.minRaise,
      toAct: this.toAct, smallBlind: this.smallBlind, bigBlind: this.bigBlind, buyIn: this.buyIn, chipUnit: this.chipUnit,
      seats, you,
      result: this.result,
      log: this.log.slice(-30),
    };
  }
}

module.exports = { Table, STREETS };
