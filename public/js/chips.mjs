// 下注金額的步進計算 (純函式，瀏覽器與測試共用)

/** 把目標值就近取成 1/2/5 × 10^n 的整齊數字 (至少 1) */
export function niceStep(target) {
  const t = Math.max(1, Number(target) || 1);
  const pow = 10 ** Math.floor(Math.log10(t));
  const m = t / pow;
  const nice = m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10;
  return nice * pow;
}


/** 牌桌上加注鈕的步進：約為買入的 2% (買入 2000 → 50)，且不小於籌碼最小單位 */
export function raiseStep(buyIn, unit = 1) { return Math.max(unit, niceStep(Number(buyIn) * 0.02)); }
/** 建立房間時：盲注的步進約為買入的 1% (買入 1000 → 10) */
export function blindStep(buyIn) { return niceStep(Number(buyIn) * 0.01); }

/** 建立房間時：買入金額本身的步進約為 10% (1000 → 100) */
export function buyInStep(buyIn) { return niceStep(Number(buyIn) * 0.1); }

/** 往上 / 往下對齊到下一個步進的整數倍，並限制在 [min, max] */
export function stepValue(current, dir, step, min, max) {
  const next = dir > 0
    ? (Math.floor(current / step) + 1) * step
    : (Math.ceil(current / step) - 1) * step;
  return Math.max(min, Math.min(max, next));
}
