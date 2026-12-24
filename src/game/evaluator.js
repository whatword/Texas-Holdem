'use strict';
const { rankOf } = require('./cards');

// 牌型等級，數字越大越強
const CATEGORY = {
  HIGH_CARD: 0, PAIR: 1, TWO_PAIR: 2, TRIPS: 3, STRAIGHT: 4,
  FLUSH: 5, FULL_HOUSE: 6, QUADS: 7, STRAIGHT_FLUSH: 8, ROYAL_FLUSH: 9,
};
const CATEGORY_NAMES = [
  'High Card', 'Pair', 'Two Pair', 'Three of a Kind', 'Straight',
  'Flush', 'Full House', 'Four of a Kind', 'Straight Flush', 'Royal Flush',
];

/** 評估剛好 5 張牌，回傳可逐項比較的陣列 [等級, ...同等級下的比較值] */
function evaluate5(cards) {
  const ranks = cards.map(rankOf).sort((a, b) => b - a);
  const flush = cards.every((c) => c[1] === cards[0][1]);

  const counts = new Map();
  for (const r of ranks) counts.set(r, (counts.get(r) || 0) + 1);
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);

  let straightHigh = 0;
  if (counts.size === 5) {
    if (ranks[0] - ranks[4] === 4) straightHigh = ranks[0];
    else if (ranks.join() === '14,5,4,3,2') straightHigh = 5; // A-2-3-4-5
  }

  if (straightHigh && flush) {
    return [straightHigh === 14 ? CATEGORY.ROYAL_FLUSH : CATEGORY.STRAIGHT_FLUSH, straightHigh];
  }
  if (groups[0][1] === 4) return [CATEGORY.QUADS, groups[0][0], groups[1][0]];
  if (groups[0][1] === 3 && groups[1][1] === 2) return [CATEGORY.FULL_HOUSE, groups[0][0], groups[1][0]];
  if (flush) return [CATEGORY.FLUSH, ...ranks];
  if (straightHigh) return [CATEGORY.STRAIGHT, straightHigh];
  if (groups[0][1] === 3) return [CATEGORY.TRIPS, ...groups.map((g) => g[0])];
  if (groups[0][1] === 2 && groups[1][1] === 2) return [CATEGORY.TWO_PAIR, ...groups.map((g) => g[0])];
  if (groups[0][1] === 2) return [CATEGORY.PAIR, ...groups.map((g) => g[0])];
  return [CATEGORY.HIGH_CARD, ...ranks];
}

function* combinations(arr, k, start = 0, picked = []) {
  if (picked.length === k) { yield picked.slice(); return; }
  for (let i = start; i <= arr.length - (k - picked.length); i++) {
    picked.push(arr[i]);
    yield* combinations(arr, k, i + 1, picked);
    picked.pop();
  }
}

function compare(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

/** 從 5~7 張牌中選出最佳 5 張。回傳 { score, category, name, cards } */
function evaluate(cards) {
  if (cards.length < 5 || cards.length > 7) throw new Error('需要 5 到 7 張牌');
  let best = null;
  let bestCards = null;
  for (const combo of combinations(cards, 5)) {
    const score = evaluate5(combo);
    if (!best || compare(score, best) > 0) { best = score; bestCards = combo; }
  }
  return { score: best, category: best[0], name: CATEGORY_NAMES[best[0]], cards: bestCards };
}

module.exports = { CATEGORY, CATEGORY_NAMES, evaluate, evaluate5, compare };
