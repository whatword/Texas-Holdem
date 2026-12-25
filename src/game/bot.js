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

/** 翻牌後牌力 0~1，依最佳牌型與底牌是否參與成牌 */
function postflopStrength(hole, board) {
  const ev = evaluate([...hole, ...board]);
  const holeRanks = hole.map(rankOf);
  const base = [0, 0.42, 0.68, 0.78, 0.85, 0.88, 0.93, 0.98, 1, 1];
  if (ev.category === 0) return 0.1 + (Math.max(...holeRanks) / 14) * 0.1;
  if (ev.category === 1) {
    return holeRanks.includes(ev.score[1]) ? 0.35 + (ev.score[1] / 14) * 0.2 : 0.2; // 公共牌上的對子價值低
  }
  return base[ev.category];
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
  const strength = Math.max(0, Math.min(1,
    (view.board.length === 0 ? preflopStrength(hole) : postflopStrength(hole, view.board))
    + (rng() - 0.5) * 0.12));
  const pct = Math.round(strength * 100);
  const canRaise = maxRaiseTo > view.currentBet;
  const potOdds = toCall / (view.pot + toCall);
  const need = Math.round((potOdds + 0.15) * 100);
  const verb = view.currentBet === 0 ? '下注' : '加注到';

  const raise = (why) => {
    const size = Math.round(view.pot * (0.4 + 0.5 * rng()));
    const unit = view.chipUnit || 1;
    const raw = Math.round((view.currentBet + Math.max(size, view.bigBlind * 2)) / unit) * unit;
    const target = Math.max(minRaiseTo, Math.min(maxRaiseTo, raw));
    return target >= maxRaiseTo
      ? { action: 'allin', amount: maxRaiseTo, strength, potOdds, reason: `${why}，籌碼已不多，建議全下` }
      : { action: 'raise', amount: target, strength, potOdds, reason: `${why}，建議${verb} ${target}` };
  };

  if (canCheck) {
    if (canRaise && strength > 0.62 && rng() < 0.7) return raise(`牌力${strengthLabel(strength)} (${pct}%)，應該主動下注讓對手付費`);
    if (canRaise && strength < 0.25 && rng() < 0.05) return raise('偶爾用弱牌詐唬');
    return { action: 'check', strength, potOdds, reason: `沒有人下注，過牌可以免費看下一張牌 (牌力${strengthLabel(strength)}，${pct}%)` };
  }
  if (canRaise && strength > 0.85 && rng() < 0.6) return raise(`牌力${strengthLabel(strength)} (${pct}%)，領先對手的機率高`);
  if (strength >= potOdds + 0.15) {
    return { action: 'call', strength, potOdds,
      reason: `牌力 ${pct}% 高於所需的 ${need}% (依底池賠率)，跟注 ${toCall} 划算` };
  }
  if (toCall <= view.bigBlind && strength > 0.3) {
    return { action: 'call', strength, potOdds, reason: `跟注金額只有 ${toCall}，花小錢看下一張牌值得` };
  }
  if (rng() < 0.04) return { action: 'call', strength, potOdds, reason: '偶爾用弱牌跟注，混淆對手' };
  return { action: 'fold', strength, potOdds,
    reason: `牌力 ${pct}% 低於所需的 ${need}%，跟注 ${toCall} 不划算，建議棄牌` };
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

module.exports = { decide, advise, think, preflopStrength, postflopStrength, BOT_NAMES };
