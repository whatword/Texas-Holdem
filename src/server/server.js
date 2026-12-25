'use strict';
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const { WebSocketServer } = require('ws');
const { Room } = require('./room');

const ROOM_NAME_RE = /^[\p{L}\p{N}_ -]{1,20}$/u;
const MAX_ROOMS = 4;

function sanitizeName(name) {
  return String(name ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16);
}

function intIn(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${label}必須是 ${min} 到 ${max} 的整數`);
  }
  return value;
}

/** 建立 HTTP + WebSocket 伺服器。port 傳 0 會自動挑選可用埠。 */
function createServer(opts = {}) {
  const app = express();
  const root = path.join(__dirname, '..', '..');
  app.disable('x-powered-by');
  app.use(express.static(path.join(root, 'public')));
  app.use('/vendor/three', express.static(path.join(root, 'node_modules', 'three')));

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
  const rooms = new Map();

  function send(ws, obj) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); }
  const roomList = () => [...rooms.values()].map((r) => r.info());

  /** 把房間列表推給所有在大廳的玩家 */
  let lobbyTimer = null;
  function broadcastLobby() {
    if (lobbyTimer) return;
    lobbyTimer = setTimeout(() => { // 合併短時間內的多次變動
      lobbyTimer = null;
      const msg = JSON.stringify({ type: 'rooms', rooms: roomList() });
      for (const c of wss.clients) if (c.userName && !c.room && c.readyState === 1) c.send(msg);
    }, 50);
    lobbyTimer.unref();
  }

  function makeRoom(name, tableOpts) {
    const room = new Room(name, {
      ...opts.room,
      table: { ...(opts.room && opts.room.table), ...tableOpts },
      onChange: broadcastLobby,
      onEmpty: (r) => { if (rooms.get(r.name) === r) rooms.delete(r.name); broadcastLobby(); },
    });
    rooms.set(name, room);
    return room;
  }

  function enter(ws, room, token, asHost = false) {
    const joined = room.join(ws, ws.userName, token);
    if (asHost) room.hostId = joined.id;
    ws.room = room;
    send(ws, { type: 'joined', id: joined.id, token: joined.token, room: room.name });
    room.sendChatHistory(ws);
    room.update();
  }

  const handlers = {
    login(ws, msg) {
      const name = sanitizeName(msg.name);
      if (!name) throw new Error('請輸入暱稱');
      ws.userName = name;
      send(ws, { type: 'loggedIn', name });
      send(ws, { type: 'rooms', rooms: roomList() });
    },

    createRoom(ws, msg) {
      requireLobby(ws);
      const name = String(msg.room ?? '').trim();
      if (!ROOM_NAME_RE.test(name)) throw new Error('房間名稱需為 1-20 字 (文字、數字、空白、底線、連字號)');
      if (rooms.has(name)) throw new Error('房間名稱已被使用');
      if (rooms.size >= MAX_ROOMS) throw new Error('房間數量已達上限');
      // 小盲 = 大盲的一半，買入 = 100 個大盲；只由大盲決定，忽略客戶端傳來的其他值
      // 籌碼最小單位為 10，大盲至少 20 且為 20 的倍數，小盲才不會低於 10 或出現零頭
      const bigBlind = intIn(msg.bigBlind ?? 20, 20, 100000, '大盲');
      if (bigBlind % 20) throw new Error('大盲需為 20 的倍數 (籌碼最小單位 10，小盲為大盲的一半)');
      const smallBlind = bigBlind / 2;
      const buyIn = bigBlind * 100;
      const room = makeRoom(name, { smallBlind, bigBlind, buyIn, chipUnit: 10 });
      try { enter(ws, room, null, true); } catch (e) { rooms.delete(name); room.close(); throw e; }
      broadcastLobby();
    },

    joinRoom(ws, msg) {
      requireLobby(ws);
      const room = rooms.get(String(msg.room ?? ''));
      if (!room) throw new Error('房間不存在');
      enter(ws, room, typeof msg.token === 'string' ? msg.token : null);
      broadcastLobby();
    },

    leave(ws) {
      if (!ws.room) return;
      const room = ws.room;
      const id = ws.playerId;
      ws.room = null; ws.playerId = null;
      room.leave(id);
      send(ws, { type: 'left' });
      send(ws, { type: 'rooms', rooms: roomList() });
      broadcastLobby();
    },
  };

  function requireLobby(ws) {
    if (!ws.userName) throw new Error('請先登入');
    if (ws.room) throw new Error('已在房間中');
  }

  wss.on('connection', (ws) => {
    ws.room = null;
    ws.userName = null;
    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return send(ws, { type: 'error', message: '訊息格式錯誤' }); }
      if (!msg || typeof msg !== 'object') return send(ws, { type: 'error', message: '訊息格式錯誤' });
      try {
        if (Object.hasOwn(handlers, msg.type)) {
          if (msg.type !== 'login' && !ws.userName) throw new Error('請先登入');
          handlers[msg.type](ws, msg);
        } else {
          if (!ws.room || !ws.playerId) throw new Error('請先加入房間');
          ws.room.handle(ws.playerId, msg);
        }
      } catch (e) {
        send(ws, { type: 'error', message: e.message });
      }
    });
    ws.on('close', () => { if (ws.room) ws.room.disconnect(ws); });
    ws.on('error', () => {});
  });

  return {
    server, rooms,
    listen(port = 3000) {
      return new Promise((resolve) => server.listen(port, () => resolve(server.address().port)));
    },
    close() {
      for (const r of rooms.values()) r.close();
      for (const c of wss.clients) c.terminate();
      return new Promise((resolve) => wss.close(() => server.close(() => resolve())));
    },
  };
}

module.exports = { createServer };
