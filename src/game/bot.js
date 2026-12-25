'use strict';
const { rankOf } = require('./cards');
const { evaluate } = require('./evaluator');

const BOT_NAMES = ['阿財', '小美', '老王', '阿龍', '翠花', '大雄', '靜香', '胖虎', '小夫', '哆啦'];

/** 翻牌前手牌強度 0~1 (簡單啟發式：對子、高牌、同花、連張) */
function preflopStrength(hole) {
  const [a, b] = hole.map(rankOf).sort((x, y) => y - x);
  let s;
  if (a === b) s = 0.5 + (a / 14) * 0.5;
  else {
    s = ((a + b) / 28) * 0.6;
    if (a - b === 1) s += 0.04;
  }
  if (hole[0][1] === hole[1][1]) s += 0.06;
  return Math.min(1, s);
}

const suitCounts = (cards) => cards.reduce((m, c) => ((m[c[1]] = (m[c[1]] || 0) + 1), m), {});

/** 點數集合中是否含五連張 (A 可當 1) */
function hasStraight(ranks) {
  const set = new Set(ranks);
  if (set.has(14)) set.add(1);
  for (let low = 1; low <= 10; low++) {
    let ok = true;
    for (let r = low; r < low + 5 && ok; r++) ok = set.has(r);
    if (ok) return true;
  }
  return false;
}

/** 公共牌中任一 5 點窗口內最多有幾張不同點數 (A 可當 1) */
function maxConnected(boardRanks) {
  const set = new Set(boardRanks);
  if (set.has(14)) set.add(1);
  let best = 0;
  for (let low = 1; low <= 10; low++) {
    let n = 0;
    for (let r = low; r < low + 5; r++) if (set.has(r)) n++;
    best = Math.max(best, n);
  }
  return best;
}

/**
 * 牌面危險程度：公共牌可能已有人成同花、順子或葫蘆時，
 * 還不到那個牌型的手牌要扣分。回傳要扣的牌力。
 */
function boardDanger(hole, board, category) {
  let pen = 0;
  const boardSuits = suitCounts(board);
  for (const [suit, n] of Object.entries(boardSuits)) {
    // 自己手上有該花色時是我的聽牌，不算威脅
    if (n >= 3 && category < 5 && !hole.some((c) => c[1] === suit)) pen += n === 3 ? 0.05 : n === 4 ? 0.1 : 0.12;
  }
  const boardRanks = board.map(rankOf);
  if (category < 4) {
    const k = maxConnected(boardRanks);
    if (k >= 4) pen += 0.08;
    else if (k === 3) pen += 0.03;
  }
  if ((category === 2 || category === 3) && new Set(boardRanks).size < boardRanks.length) pen += 0.04;
  return pen;
}

/** 一對的價值：看這對在公共牌中排第幾 (超對 > 頂對 > 中對 > 底對)，公共牌上的對子價值低 */
function pairStrength(hole, board, pairRank) {
  const holeRanks = hole.map(rankOf);
  if (!holeRanks.includes(pairRank)) return 0.2;
  const above = board.map(rankOf).filter((r) => r > pairRank).length;
  const kicker = holeRanks[0] === holeRanks[1] ? pairRank : Math.max(...holeRanks.filter((r) => r !== pairRank));
  if (above === 0) return holeRanks[0] === holeRanks[1] ? 0.62 + (pairRank / 14) * 0.12 : 0.52 + (kicker / 14) * 0.1 + (pairRank / 14) * 0.06;
  if (above === 1) return 0.38 + (pairRank / 14) * 0.14;
  return 0.28 + (pairRank / 14) * 0.1;
}

/** 翻牌後「已成牌」的牌力 0~1，依牌型、底牌是否參與，並扣掉牌面危險程度 */
function postflopStrength(hole, board) {
  const ev = evaluate([...hole, ...board]);
  const holeRanks = hole.map(rankOf);
  const base = [0, 0.42, 0.68, 0.78, 0.85, 0.88, 0.93, 0.98, 1, 1];
  let s;
  if (ev.category === 0) s = 0.1 + (Math.max(...holeRanks) / 14) * 0.1;
  else if (ev.category === 1) s = pairStrength(hole, board, ev.score[1]);
  else s = base[ev.category];
  return Math.max(0, s - boardDanger(hole, board, ev.category));
}

/** 聽牌的補牌數：同花聽牌 9 張，兩頭順 8 張，卡順 4 張 (河牌後沒有聽牌) */
function drawOuts(hole, board) {
  if (board.length < 3 || board.length > 4) return 0;
  const all = [...hole, ...board];
  const allRanks = all.map(rankOf);
  let outs = 0;
  for (const [suit, n] of Object.entries(suitCounts(all))) {
    if (n === 4 && hole.some((c) => c[1] === suit)) outs += 9;
  }
  if (!hasStraight(allRanks)) {
    const boardRanks = board.map(rankOf);
    for (let r = 2; r <= 14; r++) {
      if (allRanks.includes(r)) continue;
      // 補上 r 後必須靠底牌才成順子 (只靠公共牌的順子大家都有)
      if (hasStraight([...allRanks, r]) && !hasStraight([...boardRanks, r])) outs += 4;
    }
  }
  return Math.min(outs, 15);
}

/** 聽牌價值：翻牌 (兩張牌) 每張補牌約 4%，轉牌約 2% */
function drawEquity(outs, board) {
  return outs * (board.length === 3 ? 0.04 : 0.02);
}

/** 位置 0~1：0 = 最先行動，1 = 莊家位 (翻牌後最後行動) */
function positionOf(view) {
  const n = view.seats.length;
  if (view.dealer === undefined || view.dealer < 0) return 0.5;
  const order = [];
  for (let i = 1; i <= n; i++) {
    const s = (view.dealer + i) % n;
    if (view.seats[s] && view.seats[s].inHand) order.push(s);
  }
  const idx = order.indexOf(view.you.seat);
  return idx < 0 || order.length < 2 ? 0.5 : idx / (order.length - 1);
}

const CATEGORY_ZH = ['高牌', '一對', '兩對', '三條', '順子', '同花', '葫蘆', '四條', '同花順', '皇家同花順'];
const RANK_ZH = { T: '10', J: 'J', Q: 'Q', K: 'K', A: 'A' };
const rankLabel = (c) => RANK_ZH[c[0]] || c[0];

/** 白話描述目前的牌 */
function describeHand(hole, board) {
  if (board.length >= 3) {
    const ev = evaluate([...hole, ...board]);
    return CATEGORY_ZH[ev.category];
  }
  const [a, b] = hole;
  const parts = [];
  if (a[0] === b[0]) parts.push(`口袋對子 ${rankLabel(a)} ${rankLabel(b)}`);
  else parts.push(`${rankLabel(a)} ${rankLabel(b)}`);
  if (a[1] === b[1]) parts.push('同花');
  if (a[0] !== b[0] && Math.abs(rankOf(a) - rankOf(b)) === 1) parts.push('連張');
  return parts.join('、');
}

function strengthLabel(s) {
  if (s >= 0.85) return '極強';
  if (s >= 0.62) return '強';
  if (s >= 0.4) return '中等';
  if (s >= 0.25) return '偏弱';
  return '很弱';
}

/**
 * 依「該玩家看得到的」牌桌視圖思考下一步。
 * rng 控制隨機性 (雜訊、詐唬、加注機率)；傳入固定值即得到確定的建議。
 * @returns {{action: string, amount?: number, strength: number, reason: string, potOdds: number}}
 */
function think(view, rng = Math.random) {
  const me = view.seats[view.you.seat];
  const hole = me.hole;
  const { toCall, canCheck, minRaiseTo, maxRaiseTo } = view.you;
  const tags = [];

  // --- 場面資訊：對手人數、位置、對手這條街的動作 ---
  const opps = view.seats.filter((p, i) => p && i !== view.you.seat && p.inHand && !p.folded);
  const nOpp = Math.max(1, opps.length);
  const pos = positionOf(view);
  const raisers = opps.filter((p) => p.lastAction === 'raise' || p.lastAction === 'allin').length;

  // --- 牌力：已成牌 + 聽牌 + 雜訊，再依位置與人數調整 ---
  const postflop = view.board.length > 0;
  let strength = postflop ? postflopStrength(hole, view.board) : preflopStrength(hole);
  const outs = postflop ? drawOuts(hole, view.board) : 0;
  if (outs > 0) {
    strength += drawEquity(outs, view.board) * 0.8 * (1 - strength);
    tags.push(`有${outs >= 8 ? '強' : ''}聽牌，約 ${outs} 張補牌`);
  }
  strength += (rng() - 0.5) * 0.12;
  strength += (pos - 0.5) * 0.06;
  if (pos >= 0.99 && nOpp > 0) tags.push('後位有利');
  else if (pos <= 0.01 && opps.length > 0) tags.push('前位不利');
  if (nOpp >= 2) {
    strength = Math.pow(Math.max(0, Math.min(1, strength)), 1 + 0.2 * (nOpp - 1));
    tags.push(`${nOpp} 位對手，牌力打折`);
  }
  strength = Math.max(0, Math.min(1, strength));

  const pct = Math.round(strength * 100);
  const canRaise = maxRaiseTo > view.currentBet;
  const potOdds = toCall / (view.pot + toCall);
  // 對手加注代表牌較強：加注者越多、下注相對底池越大，要求越高
  const pressure = toCall > 0 && raisers > 0 ? Math.min(0.15, 0.04 * raisers + 0.1 * (toCall / (view.pot + toCall))) : 0;
  if (pressure > 0) tags.push('對手加注，保守一點');
  const need = Math.round((potOdds + 0.15 + pressure) * 100);
  const verb = view.currentBet === 0 ? '下注' : '加注到';
  const suffix = () => (tags.length ? `（${tags.join('、')}）` : '');

  const raise = (why) => {
    const size = Math.round(view.pot * (0.4 + 0.5 * rng()));
    const unit = view.chipUnit || 1;
    const raw = Math.round((view.currentBet + Math.max(size, view.bigBlind * 2)) / unit) * unit;
    const target = Math.max(minRaiseTo, Math.min(maxRaiseTo, raw));
    return target >= maxRaiseTo
      ? { action: 'allin', amount: maxRaiseTo, strength, potOdds, reason: `${why}，籌碼已不多，建議全下${suffix()}` }
      : { action: 'raise', amount: target, strength, potOdds, reason: `${why}，建議${verb} ${target}${suffix()}` };
  };
  const done = (r) => ({ ...r, reason: r.reason + (r.action === 'raise' || r.action === 'allin' ? '' : suffix()) });

  if (canCheck) {
    if (canRaise && strength > 0.62 && rng() < 0.7) return raise(`牌力${strengthLabel(strength)} (${pct}%)，應該主動下注讓對手付費`);
    // 半詐唬：強聽牌即使沒成牌也有機會下注逼退對手，對手少時才做
    if (canRaise && outs >= 8 && nOpp <= 2 && rng() < 0.35) return raise('強聽牌，用半詐唬下注');
    // 大家都過牌代表對手偏弱：後位、對手少時偷池
    const stealChance = pos >= 0.99 && nOpp === 1 ? 0.12 : nOpp <= 2 ? 0.05 : 0;
    if (canRaise && strength < 0.25 && rng() < stealChance) return raise('對手都過牌，用弱牌詐唬偷池');
    return done({ action: 'check', strength, potOdds, reason: `沒有人下注，過牌可以免費看下一張牌 (牌力${strengthLabel(strength)}，${pct}%)` });
  }
  if (canRaise && strength > 0.85 && rng() < 0.6) return raise(`牌力${strengthLabel(strength)} (${pct}%)，領先對手的機率高`);
  if (strength >= potOdds + 0.15 + pressure) {
    return done({ action: 'call', strength, potOdds,
      reason: `牌力 ${pct}% 高於所需的 ${need}% (依底池賠率)，跟注 ${toCall} 划算` });
  }
  if (toCall <= view.bigBlind && strength > 0.3 && pressure === 0) {
    return done({ action: 'call', strength, potOdds, reason: `跟注金額只有 ${toCall}，花小錢看下一張牌值得` });
  }
  if (nOpp <= 2 && pressure === 0 && rng() < 0.04) return done({ action: 'call', strength, potOdds, reason: '偶爾用弱牌跟注，混淆對手' });
  return done({ action: 'fold', strength, potOdds,
    reason: `牌力 ${pct}% 低於所需的 ${need}%，跟注 ${toCall} 不划算，建議棄牌` });
}

/** 機器人實際採用的動作 */
function decide(view, rng = Math.random) {
  const { action, amount } = think(view, rng);
  return amount === undefined || action === 'allin' ? { action } : { action, amount };
}

/**
 * 給真人玩家的建議：與機器人相同的判斷，但不加隨機，結果固定。
 * 還沒輪到時只回傳牌力資訊 (suggestion 為 null)。
 */
function advise(view) {
  const me = view.seats[view.you.seat];
  const strength = view.board.length === 0 ? preflopStrength(me.hole) : postflopStrength(me.hole, view.board);
  const info = { hand: describeHand(me.hole, view.board), strength, label: strengthLabel(strength), suggestion: null };
  if (!view.you.myTurn) return info;
  const t = think(view, () => 0.5);
  info.suggestion = { action: t.action, amount: t.amount, toCall: view.you.toCall, reason: t.reason };
  return info;
}

module.exports = { decide, advise, think, preflopStrength, postflopStrength, drawOuts, boardDanger, positionOf, BOT_NAMES };
