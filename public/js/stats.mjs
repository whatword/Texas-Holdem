// 玩家個人戰績：只記錄本人的牌局，資料存在瀏覽器（以暱稱分開）。
export const AXES = [
  { key: 'vpip', label: '入池率', num: 'vpip', den: 'hands' },
  { key: 'raise', label: '加注率', num: 'raise', den: 'hands' },
  { key: 'fold', label: '棄牌率', num: 'fold', den: 'hands' },
  { key: 'allin', label: '全下率', num: 'allin', den: 'hands' },
  { key: 'sdwin', label: '攤牌勝率', num: 'showdownWins', den: 'showdowns' },
  { key: 'win', label: '總勝率', num: 'won', den: 'hands' },
];

export const emptyTotal = () => ({ hands: 0, vpip: 0, raise: 0, fold: 0, allin: 0, won: 0, showdowns: 0, showdownWins: 0 });
const emptyHand = (key) => ({ key, vpip: 0, raise: 0, fold: 0, allin: 0 });

/** 記錄本人送出的動作（只影響目前這一手） */
export function trackAction(rec, action) {
  const c = rec.cur;
  if (!c) return;
  if (action === 'fold') c.fold = 1;
  if (action === 'call' || action === 'raise' || action === 'allin') c.vpip = 1;
  if (action === 'raise') c.raise = 1;
  if (action === 'allin') c.allin = 1;
}

/**
 * 依伺服器狀態開始或結算一手牌。回傳 true 表示有新增一手紀錄。
 * roomKey 與 handNumber 組成每手牌的唯一鍵，避免重複計算。
 */
export function trackState(rec, s, roomKey) {
  const y = s.you;
  const mine = y && s.seats[y.seat];
  if (!mine) return false;
  const key = `${roomKey}:${s.handNumber}`;
  if (s.phase !== 'waiting' && s.phase !== 'showdown' && mine.inHand && (!rec.cur || rec.cur.key !== key)) {
    rec.cur = emptyHand(key);
  }
  if (s.phase === 'showdown' && s.result && rec.cur && rec.cur.key === key) {
    const c = rec.cur;
    const t = rec.total;
    if (mine.folded) c.fold = 1; // 逾時自動棄牌也算
    if (mine.allIn) { c.allin = 1; c.vpip = 1; }
    const won = s.result.winners.includes(y.id);
    t.hands++;
    t.vpip += c.vpip; t.raise += c.raise; t.fold += c.fold; t.allin += c.allin;
    if (won) t.won++;
    if (s.result.showdown && !mine.folded) { t.showdowns++; if (won) t.showdownWins++; }
    rec.cur = null;
    return true;
  }
  return false;
}

/** 轉成六角圖用的 0–100 數值 */
export function metrics(total) {
  return AXES.map((a) => {
    const den = total[a.den];
    const value = den > 0 ? Math.round((total[a.num] / den) * 100) : 0;
    return { key: a.key, label: a.label, value };
  });
}
