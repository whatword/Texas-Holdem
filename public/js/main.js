import { TableScene } from './scene.js';
import { AXES, emptyTotal, trackAction, trackState, metrics } from './stats.mjs';
import { raiseStep, blindStep, stepValue } from './chips.mjs';

const $ = (id) => document.getElementById(id);
const PHASE_ZH = { waiting: '等待玩家', preflop: '翻牌前', flop: '翻牌', turn: '轉牌', river: '河牌', showdown: '本手結束' };
const HAND_ZH = ['高牌', '一對', '兩對', '三條', '順子', '同花', '葫蘆', '四條', '同花順', '皇家同花順'];

let ws = null;
let scene = null;
let user = null;     // 登入暱稱
let me = null;       // { id, token, room }
let state = null;
let rec = null;      // 個人戰績 { total, cur }
let clockSkew = 0;   // 伺服器時間 - 本機時間

// ---------- 連線 ----------

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2500);
}

function show(view) {
  $('loginView').hidden = view !== 'login';
  $('lobbyView').hidden = view !== 'lobby';
  $('hud').hidden = view !== 'game';
}

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => send({ type: 'login', name: user });
  ws.onmessage = (ev) => handleMessage(JSON.parse(ev.data));
  ws.onclose = (ev) => {
    if (!user) return;
    if (ev.code === 4000) { // 同一帳號在別處進入了同一個房間
      me = null; sessionStorage.removeItem('holdem'); show('lobby');
      $('lobbyMsg').textContent = '你已在其他視窗進入該房間';
      return;
    }
    toast('連線中斷，重新連線中…');
    setTimeout(connect, 1500);
  };
}

function handleMessage(msg) {
  switch (msg.type) {
    case 'loggedIn': {
      loadStats(msg.name);
      $('welcome').textContent = `歡迎，${msg.name}`;
      const saved = JSON.parse(sessionStorage.getItem('holdem') || 'null');
      if (saved) { // 重新整理或斷線後，以 token 回到原本的房間
        send({ type: 'joinRoom', room: saved.room, token: saved.token });
      }
      if (!me) show('lobby');
      break;
    }
    case 'rooms': renderRooms(msg.rooms); break;
    case 'joined':
      me = { id: msg.id, token: msg.token, room: msg.room };
      sessionStorage.setItem('holdem', JSON.stringify(me));
      $('roomLabel').textContent = `房間：${me.room}`;
      if (!scene) scene = new TableScene($('scene'));
      closeCreate();
      show('game');
      break;
    case 'left':
      me = null; state = null;
      sessionStorage.removeItem('holdem');
      if (scene) scene.reset();
      $('chatMsgs').replaceChildren(); closeChat();
      show('lobby');
      break;
    case 'state': render(msg.state); break;
    case 'hint': showHint(msg.hint); break;
    case 'chatHistory': $('chatMsgs').replaceChildren(); msg.messages.forEach((m) => addChat(m, false)); break;
    case 'chat': addChat(msg.message, true); break;
    case 'error':
      if (/房間不存在/.test(msg.message) && me) { // 原房間已消失
        me = null; state = null; sessionStorage.removeItem('holdem');
        if (scene) scene.reset();
        show('lobby');
      }
      if (!$('loginView').hidden) $('loginMsg').textContent = msg.message;
      else if (!$('createModal').hidden) $('createMsg').textContent = msg.message;
      else if (!$('lobbyView').hidden) {
        $('lobbyMsg').textContent = msg.message;
        // 保存的房間已不存在時，清掉避免一直重試
        if (/不存在|已滿/.test(msg.message)) sessionStorage.removeItem('holdem');
      } else toast(msg.message);
      break;
  }
}

function send(obj) {
  if (obj.type === 'action' && rec) { trackAction(rec, obj.action); saveStats(); }
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

// ---------- 大廳 ----------

function renderRooms(rooms) {
  $('roomCount').textContent = `(${rooms.length}/4)`;
  $('noRooms').hidden = rooms.length > 0;
  $('roomTable').hidden = rooms.length === 0;
  $('roomRows').replaceChildren(...rooms.map((r) => {
    const tr = document.createElement('tr');
    const cell = (text, cls) => {
      const td = document.createElement('td');
      td.textContent = text;
      if (cls) td.className = cls;
      tr.appendChild(td);
      return td;
    };
    cell(r.name);
    cell(`${r.players}/${r.maxSeats}`, 'num');
    cell(`${r.smallBlind}/${r.bigBlind}`, 'num');
    cell(r.buyIn, 'num');
    cell(r.status === 'playing' ? '遊戲中' : '等待中');
    const actionTd = document.createElement('td');
    const btn = document.createElement('button');
    btn.className = 'small primary';
    btn.textContent = '加入';
    btn.disabled = r.players >= r.maxSeats;
    btn.onclick = () => { $('lobbyMsg').textContent = ''; send({ type: 'joinRoom', room: r.name }); };
    actionTd.appendChild(btn);
    tr.appendChild(actionTd);
    return tr;
  }));
}

// ---------- 個人戰績 ----------
const statsKey = () => `holdem-stats:${user}`;
function loadStats(name) {
  user = user || name;
  let total = emptyTotal();
  try { total = { ...total, ...JSON.parse(localStorage.getItem(`holdem-stats:${name}`) || '{}') }; } catch { /* 資料毀損就重來 */ }
  let cur = null;
  try { cur = JSON.parse(sessionStorage.getItem('holdem-cur') || 'null'); } catch { /* 同上 */ }
  rec = { total, cur };
}
function saveStats() {
  if (!rec) return;
  localStorage.setItem(statsKey(), JSON.stringify(rec.total));
  if (rec.cur) sessionStorage.setItem('holdem-cur', JSON.stringify(rec.cur)); else sessionStorage.removeItem('holdem-cur');
}
const SVGNS = 'http://www.w3.org/2000/svg';
function svgEl(name, attrs, text) {
  const e = document.createElementNS(SVGNS, name);
  for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}
function renderRadar(ms) {
  const size = 320; const c = size / 2; const R = 100;
  const pt = (i, r) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / ms.length;
    return [c + r * Math.cos(a), c + r * Math.sin(a)];
  };
  const svg = svgEl('svg', { viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': '個人六角圖' });
  for (const f of [0.25, 0.5, 0.75, 1]) {
    svg.appendChild(svgEl('polygon', { class: 'grid', points: ms.map((_, i) => pt(i, R * f).join(',')).join(' ') }));
  }
  ms.forEach((m, i) => {
    const [x, y] = pt(i, R);
    svg.appendChild(svgEl('line', { class: 'axis', x1: c, y1: c, x2: x, y2: y }));
    const [lx, ly] = pt(i, R + 26);
    svg.appendChild(svgEl('text', { x: lx, y: ly - 7 }, m.label));
    svg.appendChild(svgEl('text', { x: lx, y: ly + 8 }, `${m.value}%`));
  });
  svg.appendChild(svgEl('polygon', { class: 'shape', points: ms.map((m, i) => pt(i, (R * m.value) / 100).join(',')).join(' ') }));
  ms.forEach((m, i) => {
    const [x, y] = pt(i, (R * m.value) / 100);
    svg.appendChild(svgEl('circle', { class: 'dot', cx: x, cy: y, r: 3 }));
  });
  $('radar').replaceChildren(svg);
}
function renderProfile() {
  const t = rec ? rec.total : emptyTotal();
  $('profileTitle').textContent = `個人：${user || ''}`;
  $('profileHint').textContent = t.hands === 0 ? '還沒有牌局紀錄，打完一手牌後就會出現。' : `共 ${t.hands} 手（資料存在這個瀏覽器）`;
  const ms = metrics(t);
  renderRadar(ms);
  $('profileList').replaceChildren(...AXES.map((a, i) => {
    const li = document.createElement('li');
    const b = document.createElement('b');
    b.textContent = `${ms[i].value}%`;
    li.append(document.createTextNode(a.label), b);
    return li;
  }));
}
function selectTab(name) {
  const profile = name === 'profile';
  $('tabRooms').hidden = profile;
  $('tabProfile').hidden = !profile;
  for (const [id, on] of [['tabRoomsBtn', !profile], ['tabProfileBtn', profile]]) {
    $(id).classList.toggle('on', on);
    $(id).setAttribute('aria-selected', String(on));
  }
  if (profile) renderProfile();
}
$('tabRoomsBtn').onclick = () => selectTab('rooms');
$('tabProfileBtn').onclick = () => selectTab('profile');
// ---------- 畫面 ----------

const announcedAllIn = new Set(); // `${手數}:${座位}`，避免同一次全下重複提示
let allInTimer = null;
function announceAllIn(s, first) {
  for (const p of s.seats) {
    if (!p || !p.allIn || !p.inHand || p.folded) continue;
    const key = `${s.handNumber}:${p.seat}`;
    if (announcedAllIn.has(key)) continue;
    announcedAllIn.add(key);
    if (first || s.phase === 'showdown') continue; // 剛進房間時已存在的全下不彈出
    const el = $('allinFlash');
    el.textContent = `🔥 ${p.name}${s.you && p.id === s.you.id ? '（你）' : ''} 全下 ALL IN！`;
    el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
    clearTimeout(allInTimer);
    allInTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }
}
function render(s) {
  announceAllIn(s, state === null || state === undefined);
  state = s;
  if (rec && me && trackState(rec, s, me.room)) { saveStats(); if (!$('tabProfile').hidden) renderProfile(); }
  else if (rec) saveStats();
  clockSkew = s.serverTime - Date.now();
  scene.update(s);

  $('phaseLabel').textContent = `${PHASE_ZH[s.phase]}　盲注 ${s.smallBlind}/${s.bigBlind}`;
  $('potLabel').textContent = `底池：${s.pot}`;

  const log = $('log');
  log.replaceChildren(...s.log.slice(-8).map((l) => Object.assign(document.createElement('div'), { textContent: l })));

  $('banner').textContent = bannerText(s);

  const y = s.you;
  const myTurn = !!(y && y.myTurn);
  $('actions').hidden = !myTurn;
  if (myTurn) updateActions(s);
  updateReady(s);
  updateResult(s);
  requestHint(s);
}

const SUIT_SYM = { s: '♠', h: '♥', d: '♦', c: '♣' };
function cardEl(code, extra = '') {
  const el = document.createElement('span');
  if (!code) { el.className = 'rc back'; el.textContent = '?'; return el; }
  el.className = `rc${code[1] === 'h' || code[1] === 'd' ? ' red' : ''} ${extra}`.trim();
  el.textContent = (code[0] === 'T' ? '10' : code[0]) + SUIT_SYM[code[1]];
  return el;
}
let resultShownFor = '';
function updateResult(s) {
  const modal = $('resultModal');
  if (s.phase !== 'showdown' || !s.result || !s.result.players) {
    modal.hidden = true;
    return;
  }
  const resultKey = `${me && me.room}:${s.handNumber}`;
  if (resultShownFor === resultKey) return;
  resultShownFor = resultKey;
  const r = s.result;
  $('resultBoard').replaceChildren(...s.board.map((c) => cardEl(c)));
  const rows = r.players.map((pl) => {
    const seat = s.seats.find((p) => p && p.id === pl.id);
    const net = pl.won - pl.bet;
    const row = document.createElement('div');
    row.className = `r-row${pl.won > 0 ? ' win' : ''}`;
    const name = document.createElement('div');
    name.className = 'r-name';
    name.textContent = `${pl.won > 0 ? '🏆 ' : ''}${seat ? seat.name : '玩家'}${s.you && pl.id === s.you.id ? '（你）' : ''}`;
    const hand = document.createElement('div');
    hand.className = 'r-hand';
    const info = seat && seat.hand;
    if (seat && seat.folded) hand.textContent = '已棄牌';
    else if (info) {
      const best = new Set(info.cards);
      hand.append(...(seat.hole || []).map((c) => cardEl(c, best.has(c) ? '' : 'dim')),
        Object.assign(document.createElement('span'), { textContent: HAND_ZH[info.category] }));
    } else if (!r.showdown) hand.textContent = '其他人棄牌';
    const netEl = document.createElement('div');
    netEl.className = `r-net ${net > 0 ? 'plus' : net < 0 ? 'minus' : ''}`;
    netEl.textContent = net > 0 ? `+${net}` : `${net}`;
    const small = document.createElement('small');
    small.textContent = `投入 ${pl.bet}`;
    netEl.append(small);
    row.append(name, hand, netEl);
    return row;
  });
  // 棄牌且已投入籌碼的玩家排在最後
  $('resultRows').replaceChildren(...rows);
  modal.hidden = false;
}
$('resultOk').onclick = () => { $('resultModal').hidden = true; };
function readyCounts(s) {
  const all = s.seats.filter(Boolean);
  const broke = all.filter((p) => p.chips === 0);
  return { n: all.filter((p) => p.ready).length, total: all.length, broke };
}

function updateReady(s) {
  const y = s.you;
  const between = s.phase === 'waiting' || s.phase === 'showdown';
  const showBox = y && (between || y.canReady || y.canRebuy) && !y.myTurn;
  $('readyBox').hidden = !showBox;
  if (!showBox) return;
  const { n, total } = readyCounts(s);
  const { broke } = readyCounts(s);
  let info = total < 2 ? '等待其他玩家加入…' : `已準備 ${n}/${total}，全員準備後自動開始`;
  if (y.canRebuy) info = '籌碼用完了，請先重新買入再準備';
  else if (broke.length) info += `\n等待 ${broke.map((p) => p.name).join('、')} 重新買入`;
  $('readyInfo').textContent = info;
  $('readyBtn').hidden = !y.canReady;
  $('readyBtn').textContent = y.ready ? '取消準備' : '準備';
  $('readyBtn').classList.toggle('on', y.ready);
  $('rebuyBtn').hidden = !y.canRebuy;
  const isHost = s.hostId === y.id;
  const bots = s.seats.filter((p) => p && p.isBot).length;
  $('hostTools').hidden = !isHost;
  $('addBotBtn').disabled = s.seats.every(Boolean);
  $('removeBotBtn').disabled = bots === 0;
}

function bannerText(s) {
  if (s.phase === 'waiting') {
    const { n, total } = readyCounts(s);
    if (s.you && s.you.canRebuy) return '籌碼用完了，請先重新買入';
    return total < 2 ? '等待其他玩家加入…' : `請按「準備」 (${n}/${total})`;
  }
  if (s.phase === 'showdown' && s.result) {
    const names = s.result.winners.map((id) => s.seats.find((p) => p && p.id === id)?.name).filter(Boolean);
    const first = s.result.hands[s.result.winners[0]];
    const how = s.result.showdown && first ? `（${HAND_ZH[first.category]}）` : '（其他人棄牌）';
    const { n, total } = readyCounts(s);
    const next = s.you && s.you.canRebuy ? '下一手：請先重新買入再準備' : `下一手：請按「準備」 (${n}/${total})`;
    return `${names.join('、')} 獲勝 ${how}　${next}`;
  }
  if (s.you && s.you.myTurn) return '輪到你了';
  if (s.toAct !== null && s.seats[s.toAct]) return `等待 ${s.seats[s.toAct].name} 行動`;
  return '';
}

function updateActions(s) {
  const y = s.you;
  const mine = s.seats[y.seat];
  $('checkBtn').hidden = !y.canCheck;
  $('callBtn').hidden = y.canCheck;
  $('callBtn').textContent = y.toCall >= mine.chips ? `跟注全下 ${mine.chips}` : `跟注 ${y.toCall}`;
  const canRaise = y.maxRaiseTo > s.currentBet;
  $('allinBtn').textContent = `全下 ${y.maxRaiseTo}`;
  $('allinBtn').disabled = !canRaise && y.toCall === 0;
  for (const id of ['raiseRange', 'raiseInput', 'raiseBtn', 'halfBtn', 'potBtn', 'raiseMinus', 'raisePlus']) $(id).disabled = !canRaise;
  const range = $('raiseRange');
  range.min = y.minRaiseTo; range.max = y.maxRaiseTo; range.step = s.chipUnit;
  if (!range.dataset.hand || range.dataset.hand !== `${s.handNumber}:${s.phase}:${s.currentBet}`) {
    range.dataset.hand = `${s.handNumber}:${s.phase}:${s.currentBet}`;
    setRaise(y.minRaiseTo);
  }
  $('stepHint').textContent = `每次 ± ${raiseStep(s.buyIn, s.chipUnit)}`;
  $('raiseInput').min = y.minRaiseTo; $('raiseInput').max = y.maxRaiseTo;
  $('raiseBtn').textContent = s.currentBet === 0 ? '下注' : '加注到';
}

function setRaise(v) {
  const y = state.you;
  // 下注金額必須是籌碼最小單位的倍數；最小加注與全下額度不是整數倍時照原值
  const unit = state.chipUnit || 1;
  v = Math.max(y.minRaiseTo, Math.min(y.maxRaiseTo, Math.round(Math.round(Number(v) || 0) / unit) * unit));
  $('raiseRange').value = v;
  $('raiseInput').value = v;
}

function tickTimer() {
  const bar = $('timerBar');
  if (state && state.turnDeadline && state.you && state.you.myTurn) {
    const total = state.turnTimeMs || 30000;
    const left = state.turnDeadline - (Date.now() + clockSkew);
    const pct = Math.max(0, Math.min(100, (left / total) * 100));
    bar.style.width = pct + '%';
    bar.style.background = pct < 25 ? '#e0524f' : '#4cd38a';
  }
  requestAnimationFrame(tickTimer);
}

// ---------- 聊天室 ----------

let chatOpen = false;
let unread = 0;

function addChat(m, live) {
  const box = $('chatMsgs');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  const row = document.createElement('div');
  row.className = 'm' + (me && m.id === me.id ? ' me' : '');
  const who = document.createElement('b');
  who.textContent = m.name + '：';
  row.append(who, document.createTextNode(m.text)); // 一律當純文字，避免注入
  box.appendChild(row);
  while (box.children.length > 100) box.firstChild.remove();
  if (atBottom || !chatOpen) box.scrollTop = box.scrollHeight;
  if (live && !chatOpen && !(me && m.id === me.id)) {
    unread++;
    $('chatBadge').textContent = unread > 9 ? '9+' : unread;
    $('chatBadge').hidden = false;
  }
}

function openChat() {
  chatOpen = true; unread = 0;
  $('chatBadge').hidden = true;
  $('chatBox').hidden = false;
  $('chatBtn').classList.add('on');
  $('chatMsgs').scrollTop = $('chatMsgs').scrollHeight;
  $('chatInput').focus();
}
function closeChat() {
  chatOpen = false;
  $('chatBox').hidden = true;
  $('chatBtn').classList.remove('on');
}
$('chatBtn').onclick = () => (chatOpen ? closeChat() : openChat());
$('chatClose').onclick = closeChat;
$('chatForm').onsubmit = (e) => {
  e.preventDefault();
  const text = $('chatInput').value.trim();
  if (!text) return;
  send({ type: 'chat', text });
  $('chatInput').value = '';
};

// ---------- 操作提示 ----------

const ACTION_LABEL = { fold: '棄牌', check: '過牌', call: '跟注', raise: '加注', allin: '全下' };
let hintOn = localStorage.getItem('holdem-hint') === '1';
let hintKey = '';

/** 提示開啟時，在牌局變化時向伺服器要最新建議 */
function requestHint(s, force = false) {
  const me = s.you && s.seats[s.you.seat];
  const inPlay = hintOn && me && me.inHand && !me.folded &&
    s.phase !== 'waiting' && s.phase !== 'showdown';
  $('hintBox').hidden = !hintOn;
  if (!hintOn) return;
  if (!inPlay) { showHint(null); hintKey = ''; return; }
  const key = [s.handNumber, s.phase, s.currentBet, s.toAct, s.board.length].join(':');
  if (key === hintKey && !force) return;
  hintKey = key;
  send({ type: 'hint' });
}

function showHint(h) {
  const title = $('hintTitle');
  title.classList.toggle('wait', !h || !h.suggestion);
  if (!h) {
    title.textContent = '提示已開啟';
    $('hintReason').textContent = '牌局進行中輪到你時，這裡會告訴你該怎麼做。';
    $('hintMeta').textContent = '';
    return;
  }
  const sg = h.suggestion;
  if (sg) {
    const label = ACTION_LABEL[sg.action];
    const extra = sg.action === 'call' ? ` ${sg.toCall}` : sg.action === 'raise' ? ` 到 ${sg.amount}` : sg.action === 'allin' ? ` ${sg.amount}` : '';
    title.textContent = `建議：${label}${extra}`;
    $('hintReason').textContent = sg.reason;
  } else {
    title.textContent = '還沒輪到你';
    $('hintReason').textContent = '輪到你時會顯示建議動作。';
  }
  $('hintMeta').textContent = `你的牌：${h.hand}　牌力：${h.label} (${Math.round(h.strength * 100)}%)`;
}

$('hintBtn').classList.toggle('on', hintOn);
$('hintBtn').onclick = () => {
  hintOn = !hintOn;
  localStorage.setItem('holdem-hint', hintOn ? '1' : '0');
  $('hintBtn').classList.toggle('on', hintOn);
  hintKey = '';
  if (state) requestHint(state, true); else $('hintBox').hidden = !hintOn;
};

// ---------- 事件 ----------

function login() {
  const name = $('name').value.trim();
  if (!name) { $('loginMsg').textContent = '請輸入暱稱'; return; }
  $('loginMsg').textContent = '';
  user = name;
  sessionStorage.setItem('holdem-user', name);
  localStorage.setItem('holdem-name', name);
  connect();
}

function openCreate() {
  $('lobbyMsg').textContent = ''; $('createMsg').textContent = '';
  $('createModal').hidden = false;
  $('newRoom').focus();
}
function closeCreate() { $('createModal').hidden = true; }
function createRoom() {
  $('lobbyMsg').textContent = ''; $('createMsg').textContent = '';
  send({
    type: 'createRoom',
    room: $('newRoom').value.trim(),
    bigBlind: Number($('newBB').value),
  });
}

$('loginBtn').onclick = login;
$('name').onkeydown = (e) => { if (e.key === 'Enter') login(); };
$('name').value = localStorage.getItem('holdem-name') || '';
$('openCreateBtn').onclick = openCreate;
$('createClose').onclick = closeCreate;
$('cancelCreateBtn').onclick = closeCreate;
$('createModal').onclick = (e) => { if (e.target === $('createModal')) closeCreate(); };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('createModal').hidden) closeCreate(); });
$('createBtn').onclick = createRoom;
$('newRoom').onkeydown = (e) => { if (e.key === 'Enter') createRoom(); };
$('logoutBtn').onclick = () => {
  sessionStorage.clear();
  user = null;
  if (ws) ws.close();
  location.reload();
};
$('addBotBtn').onclick = () => send({ type: 'addBot' });
$('removeBotBtn').onclick = () => send({ type: 'removeBot' });
$('readyBtn').onclick = () => send({ type: 'ready', ready: !(state && state.you && state.you.ready) });

$('foldBtn').onclick = () => send({ type: 'action', action: 'fold' });
$('checkBtn').onclick = () => send({ type: 'action', action: 'check' });
$('callBtn').onclick = () => send({ type: 'action', action: 'call' });
$('allinBtn').onclick = () => send({ type: 'action', action: 'allin' });
$('raiseBtn').onclick = () => {
  const amount = Math.round(Number($('raiseInput').value));
  send({ type: 'action', action: amount >= state.you.maxRaiseTo ? 'allin' : 'raise', amount });
};
/** 依買入金額的步進增減下注額 (至少一個籌碼單位)，並對齊整齊的數字 */
function nudge(dir) {
  if (!state || !state.you) return;
  const y = state.you;
  const cur = Math.round(Number($('raiseInput').value)) || y.minRaiseTo;
  setRaise(stepValue(cur, dir, raiseStep(state.buyIn, state.chipUnit), y.minRaiseTo, y.maxRaiseTo));
}

/** 按住按鈕約 0.4 秒後連續觸發 action */
function holdToRepeat(btn, action) {
  let delay = null; let timer = null;
  const stop = () => { clearTimeout(delay); clearInterval(timer); };
  btn.onpointerdown = (e) => {
    e.preventDefault();
    if (btn.disabled) return;
    action();
    delay = setTimeout(() => { timer = setInterval(action, 90); }, 400);
  };
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) btn.addEventListener(ev, stop);
}
holdToRepeat($('raiseMinus'), () => nudge(-1));
holdToRepeat($('raisePlus'), () => nudge(1));

// 大廳「建立房間」：小盲、大盲、買入三項可各自修改，其餘兩項依規則連動
// (小盲 = 大盲 / 2，買入 = 100 個大盲)。大盲一律取 20 的倍數 (小盲不低於 10)。
const num = (id, fallback) => Math.round(Number($(id).value)) || fallback;
const evenBB = (n) => Math.max(20, Math.min(100000, Math.round(n / 20) * 20));
// 由某一欄換算出大盲
const BB_FROM = { newBB: (v) => v, newSB: (v) => v * 2, newBuyIn: (v) => v / 100 };
function bbStep() {
  const step = Math.max(20, blindStep(num('newBB', 20) * 50));
  return step % 20 ? step * 2 : step;
}
const STEP = { newBB: () => bbStep(), newSB: () => bbStep() / 2, newBuyIn: () => bbStep() * 100 };
function fillFrom(source, bb, skipSource) {
  if (!(skipSource && source === 'newSB')) $('newSB').value = bb / 2;
  if (!(skipSource && source === 'newBB')) $('newBB').value = bb;
  if (!(skipSource && source === 'newBuyIn')) $('newBuyIn').value = bb * 100;
  for (const id of Object.keys(STEP)) $(`${id}Step`).textContent = `(每次 ± ${STEP[id]()})`;
}
for (const id of Object.keys(BB_FROM)) {
  // 輸入中只更新其他兩欄，離開欄位時才把自己也整理成合法值
  $(id).oninput = () => {
    const v = Number($(id).value);
    if (v > 0) fillFrom(id, BB_FROM[id](v), true);
  };
  $(id).onchange = () => fillFrom(id, evenBB(BB_FROM[id](num(id, 1))), false);
}
for (const btn of document.querySelectorAll('button.stepper[data-for]')) {
  holdToRepeat(btn, () => {
    const id = btn.dataset.for;
    const v = stepValue(num(id, 1), Number(btn.dataset.dir), STEP[id](), 1, 1e9);
    fillFrom(id, evenBB(BB_FROM[id](v)), false);
  });
}
fillFrom('newBB', 20, false);
$('raiseInput').onkeydown = (e) => {
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); nudge(e.key === 'ArrowUp' ? 1 : -1); }
  if (e.key === 'Enter') $('raiseBtn').click();
};
$('raiseRange').oninput = (e) => setRaise(e.target.value);
$('raiseInput').onchange = (e) => setRaise(e.target.value);
$('halfBtn').onclick = () => setRaise(state.currentBet + Math.round(state.pot / 2));
$('potBtn').onclick = () => setRaise(state.currentBet + state.pot);
$('rebuyBtn').onclick = () => send({ type: 'rebuy' });
$('leaveBtn').onclick = () => send({ type: 'leave' });
document.addEventListener('keydown', (e) => {
  if (!state || !state.you || !state.you.myTurn || e.target.tagName === 'INPUT') return;
  if (e.key === 'f') $('foldBtn').click();
  if (e.key === 'c') (state.you.canCheck ? $('checkBtn') : $('callBtn')).click();
});

// 重新整理頁面時自動登入，並以 token 回到原座位
const savedUser = sessionStorage.getItem('holdem-user');
if (savedUser) { user = savedUser; $('name').value = savedUser; connect(); }
tickTimer();
