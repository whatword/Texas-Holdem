import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const SEATS = 9;
const RX = 7.4;  // 牌桌橢圓半徑 (x)
const RZ = 4.4;  // 牌桌橢圓半徑 (z)
const CARD_W = 0.9;
const CARD_H = 1.26;
const DECK_POS = new THREE.Vector3(-3.6, 0.15, -0.2);
const SUIT_CHAR = { s: '♠', h: '♥', d: '♦', c: '♣' };
const ACTION_ZH = { fold: '棄牌', check: '過牌', call: '跟注', raise: '加注', allin: '全下' };
const CHIP_DENOMS = [[500, '#7a3bd0'], [100, '#222222'], [25, '#1a8a3a'], [5, '#c0262d'], [1, '#eeeeee']];

// ---------- 以 Canvas 繪製貼圖 ----------

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function canvasTexture(canvas) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

const faceCache = new Map();
function faceTexture(code) {
  if (faceCache.has(code)) return faceCache.get(code);
  const c = document.createElement('canvas');
  c.width = 256; c.height = 358;
  const g = c.getContext('2d');
  g.fillStyle = '#d9d6c8';
  roundRect(g, 4, 4, 248, 350, 22); g.fill();
  g.strokeStyle = '#555'; g.lineWidth = 3; g.stroke();
  const rank = code[0] === 'T' ? '10' : code[0];
  const suit = SUIT_CHAR[code[1]];
  g.fillStyle = code[1] === 'h' || code[1] === 'd' ? '#b3151f' : '#0a0a0e';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = 'bold 74px Georgia, serif';
  g.fillText(rank, 52, 58);
  g.font = '60px Georgia, serif';
  g.fillText(suit, 52, 118);
  g.font = '150px Georgia, serif';
  g.fillText(suit, 128, 215);
  const tex = canvasTexture(c);
  faceCache.set(code, tex);
  return tex;
}

let backTex = null;
function backTexture() {
  if (backTex) return backTex;
  const c = document.createElement('canvas');
  c.width = 256; c.height = 358;
  const g = c.getContext('2d');
  g.fillStyle = '#d9d6c8';
  roundRect(g, 4, 4, 248, 350, 22); g.fill();
  g.fillStyle = '#1d3f8f';
  roundRect(g, 16, 16, 224, 326, 14); g.fill();
  g.strokeStyle = '#8fb0ff'; g.lineWidth = 2;
  for (let i = -360; i < 360; i += 24) {
    g.beginPath(); g.moveTo(16 + i, 16); g.lineTo(16 + i + 330, 342); g.stroke();
    g.beginPath(); g.moveTo(240 + i, 16); g.lineTo(240 + i - 330, 342); g.stroke();
  }
  backTex = canvasTexture(c);
  return backTex;
}

function spriteFromCanvas(canvas, worldW, depthTest = false) {
  const mat = new THREE.SpriteMaterial({ map: canvasTexture(canvas), transparent: true, depthTest });
  const s = new THREE.Sprite(mat);
  s.scale.set(worldW, worldW * canvas.height / canvas.width, 1);
  s.renderOrder = 10;
  return s;
}

function drawLabel(canvas, lines, opts = {}) {
  const g = canvas.getContext('2d');
  g.clearRect(0, 0, canvas.width, canvas.height);
  g.globalAlpha = opts.dim ? 0.45 : 1;
  g.fillStyle = 'rgba(8,16,12,.82)';
  roundRect(g, 4, 4, canvas.width - 8, canvas.height - 8, 26); g.fill();
  g.lineWidth = opts.glow || opts.allin ? 8 : 4;
  g.strokeStyle = opts.winner ? '#ffd76a' : opts.allin ? '#ff4d3d' : opts.glow ? '#4cd38a' : '#3b5a4b';
  g.stroke();
  g.textAlign = 'center'; g.textBaseline = 'middle';
  lines.forEach((l, i) => {
    g.fillStyle = l.color || '#fff';
    g.font = `${l.bold ? 'bold ' : ''}${l.size}px -apple-system, "PingFang TC", "Microsoft JhengHei", sans-serif`;
    g.fillText(l.text, canvas.width / 2, l.y);
  });
  g.globalAlpha = 1;
}

// ---------- 場景 ----------

export class TableScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b1410);
    this.scene.fog = new THREE.Fog(0x0b1410, 22, 40);

    this.camera = new THREE.PerspectiveCamera(48, 1, 0.1, 100);
    this.camera.position.set(0, 10.5, 12.5);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, 0, 0.6);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.47;
    this.controls.minDistance = 7;
    this.controls.maxDistance = 24;
    this.controls.enablePan = false;

    this._buildLights();
    this._buildTable();

    this.cards = new Map();       // slot key -> { mesh, pos, quat, scale, code, faceUp }
    this.plates = new Map();      // seat -> { sprite, canvas, key }
    this.betGroups = [];
    this.potGroup = new THREE.Group();
    this.scene.add(this.potGroup);
    this.potLabel = null;
    this.chipGeo = new THREE.CylinderGeometry(0.26, 0.26, 0.09, 24);
    this.chipMats = new Map(CHIP_DENOMS.map(([v, col]) => [v, new THREE.MeshStandardMaterial({ color: col, roughness: 0.5 })]));
    this.lastHand = -1;
    this.mySeat = 0;

    this.dealerButton = new THREE.Mesh(
      new THREE.CylinderGeometry(0.34, 0.34, 0.08, 32),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 }));
    this.dealerButton.position.set(0, 0.1, 0);
    this.dealerButtonTarget = new THREE.Vector3();
    this.dealerButton.visible = false;
    this.scene.add(this.dealerButton);

    this._resize = () => this.resize();
    window.addEventListener('resize', this._resize);
    window.addEventListener('orientationchange', this._resize);
    this.resize();
    this._loop = this._loop.bind(this);
    this.renderer.setAnimationLoop(this._loop);
  }

  _buildLights() {
    this.scene.add(new THREE.HemisphereLight(0xcfe8ff, 0x203020, 0.7));
    const spot = new THREE.SpotLight(0xfff2d6, 900, 40, Math.PI / 4, 0.6, 1.6);
    spot.position.set(0, 14, 3);
    spot.target.position.set(0, 0, 0);
    spot.castShadow = true;
    spot.shadow.mapSize.set(1024, 1024);
    this.scene.add(spot, spot.target);
  }

  _buildTable() {
    const floor = new THREE.Mesh(new THREE.CircleGeometry(40, 48),
      new THREE.MeshStandardMaterial({ color: 0x15201a, roughness: 1 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -1.2;
    floor.receiveShadow = true;
    this.scene.add(floor);

    const ellipse = (rx, rz, h, mat, y) => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, h, 64), mat);
      m.scale.set(rx, 1, rz);
      m.position.y = y;
      m.receiveShadow = true; m.castShadow = true;
      this.scene.add(m);
      return m;
    };
    ellipse(RX + 1.5, RZ + 1.4, 0.5, new THREE.MeshStandardMaterial({ color: 0x4a2a16, roughness: 0.55 }), -0.25);
    ellipse(RX + 0.9, RZ + 0.8, 0.1, new THREE.MeshStandardMaterial({ color: 0x1b1b1f, roughness: 0.7 }), 0.0);
    const felt = ellipse(RX + 0.6, RZ + 0.5, 0.1, new THREE.MeshStandardMaterial({ color: 0x1b6b43, roughness: 0.95 }), 0.02);
    felt.castShadow = false;

    // 桌面上的橢圓線條
    const pts = [];
    for (let i = 0; i <= 96; i++) {
      const a = (i / 96) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.sin(a) * (RX - 1.0), 0.075, Math.cos(a) * (RZ - 0.8)));
    }
    this.scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: 0x2e9b66 })));
  }

  resize() {
    const w = window.innerWidth; const h = window.innerHeight;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // 窄螢幕時拉遠，確保整張桌子可見
    // 直向手機再依寬高比加大視角，橫向矮螢幕稍微放寬
    const a = w / h;
    this.camera.fov = a < 1 ? Math.min(95, 70 + (1 - a) * 40) : (h < 480 ? 55 : 48);
    this.camera.updateProjectionMatrix();
  }

  // ---------- 座位幾何 ----------

  /** 以自己的座位為正下方，回傳座位 s 在桌面上的角度 */
  _angle(seat) {
    return ((seat - this.mySeat + SEATS) % SEATS) / SEATS * Math.PI * 2;
  }

  _seatPoint(seat, k, y = 0.1) {
    const a = this._angle(seat);
    return new THREE.Vector3(Math.sin(a) * RX * k, y, Math.cos(a) * RZ * k);
  }

  // ---------- 狀態更新 ----------

  /** 離開房間後清空所有牌桌物件 */
  reset() {
    for (const c of this.cards.values()) this.scene.remove(c.mesh);
    this.cards.clear();
    for (const p of this.plates.values()) this.scene.remove(p.sprite);
    this.plates.clear();
    for (const g of this.betGroups) { this._clearGroup(g); this.scene.remove(g); }
    this.betGroups = [];
    this._clearGroup(this.potGroup);
    this.dealerButton.visible = false;
    this.lastHand = -1;
  }

  update(state) {
    this.mySeat = state.you ? state.you.seat : 0;
    if (state.handNumber !== this.lastHand) {
      for (const c of this.cards.values()) this.scene.remove(c.mesh);
      this.cards.clear();
      this.lastHand = state.handNumber;
    }
    this._updateCards(state);
    this._updatePlates(state);
    this._updateChips(state);
    this._updateDealer(state);
  }

  _setCard(key, code, faceUp, pos, rotY, scale = 1, tilt = 0) {
    let c = this.cards.get(key);
    if (!c) {
      const mats = [0, 1, 4, 5].map(() => new THREE.MeshStandardMaterial({ color: 0x999999 }));
      const top = new THREE.MeshStandardMaterial({ roughness: 0.8, color: 0xa8a8a8 });
      const bottom = new THREE.MeshStandardMaterial({ roughness: 0.8, color: 0xa8a8a8 });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(CARD_W, 0.02, CARD_H),
        [mats[0], mats[1], top, bottom, mats[2], mats[3]]);
      mesh.castShadow = true;
      mesh.position.copy(DECK_POS);
      mesh.rotation.set(0, 0, Math.PI);
      this.scene.add(mesh);
      c = { mesh, top, bottom, code: undefined };
      this.cards.set(key, c);
    }
    if (c.code !== code || c.faceUp !== faceUp) {
      c.top.map = faceUp && code ? faceTexture(code) : backTexture();
      c.bottom.map = backTexture();
      c.top.needsUpdate = true; c.bottom.needsUpdate = true;
      c.code = code; c.faceUp = faceUp;
    }
    // 面朝上：+y 面向上；面朝下：翻面讓背面朝上 (此時 top 材質仍是背面)
    c.targetPos = pos;
    c.targetQuat = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(tilt, rotY, faceUp ? 0 : Math.PI, 'YXZ'));
    c.targetScale = scale;
  }

  _updateCards(state) {
    const used = new Set();
    state.board.forEach((code, i) => {
      const key = `b${i}`;
      used.add(key);
      this._setCard(key, code, true, new THREE.Vector3((i - 2) * 1.1, 0.12, 0.2), 0);
    });

    for (const p of state.seats) {
      if (!p || !p.hole.length) continue;
      const a = this._angle(p.seat);
      const mine = state.you && p.id === state.you.id;
      const base = this._seatPoint(p.seat, mine ? 0.68 : 0.74, 0.12);
      const tangent = new THREE.Vector3(Math.cos(a), 0, -Math.sin(a));
      p.hole.forEach((code, i) => {
        const key = `h${p.seat}-${i}`;
        used.add(key);
        const off = (i - 0.5) * (mine ? 1.25 : 1.0);
        const pos = base.clone().addScaledVector(tangent, off);
        const faceUp = !!code;
        // 自己的牌略微立起，方便閱讀
        this._setCard(key, code, faceUp, pos, a, mine ? 1.25 : 0.95, 0);
      });
    }
    for (const [key, c] of this.cards) {
      if (!used.has(key)) { this.scene.remove(c.mesh); this.cards.delete(key); }
    }
  }

  _plateFor(seat) {
    let p = this.plates.get(seat);
    if (!p) {
      const canvas = document.createElement('canvas');
      canvas.width = 420; canvas.height = 190;
      const sprite = spriteFromCanvas(canvas, 2.6);
      this.scene.add(sprite);
      p = { sprite, canvas, key: '' };
      this.plates.set(seat, p);
    }
    return p;
  }

  _updatePlates(state) {
    const winners = new Set((state.result && state.result.winners) || []);
    const seen = new Set();
    for (const p of state.seats) {
      if (!p) continue;
      seen.add(p.seat);
      const plate = this._plateFor(p.seat);
      const myTurn = state.toAct === p.seat;
      const isWinner = winners.has(p.id);
      let status = '';
      if (isWinner) status = '🏆 贏家';
      else if (!p.connected) status = '離線';
      else if (p.chips === 0 && (state.phase === 'waiting' || state.phase === 'showdown')) status = '需重新買入';
      else if (p.ready && (state.phase === 'waiting' || state.phase === 'showdown')) status = '✔ 已準備';
      else if (!p.inHand && state.phase !== 'waiting') status = '等待下一手';
      else if (p.folded && p.inHand) status = '棄牌';
      else if (p.allIn && p.inHand) status = '🔥 全下 ALL IN';
      else if (p.lastAction) status = ACTION_ZH[p.lastAction] || '';
      const handName = p.hand && p.hand.name ? p.hand.name : '';
      const mine = state.you && state.you.id === p.id;
      const allin = !!(p.allIn && p.inHand && !p.folded && !isWinner);
      const key = JSON.stringify([p.name, p.chips, status, handName, myTurn, isWinner, mine, p.folded, p.connected, p.ready, allin]);
      if (key !== plate.key) {
        plate.key = key;
        drawLabel(plate.canvas, [
          { text: p.name + (mine ? ' (你)' : ''), size: 42, bold: true, y: 52 },
          { text: `$${p.chips}`, size: 46, color: '#ffd76a', bold: true, y: 108 },
          { text: handName ? `${handName}` : status, size: 30, color: isWinner ? '#ffd76a' : allin && !handName ? '#ff7a5c' : '#9fd8b8', bold: allin && !handName, y: 158 },
        ], { dim: p.folded && p.inHand, glow: myTurn, winner: isWinner, allin });
        plate.sprite.material.map.needsUpdate = true;
      }
      const pos = this._seatPoint(p.seat, 1.2, 0.9);
      plate.sprite.position.copy(pos);
    }
    for (const [seat, plate] of this.plates) {
      if (!seen.has(seat)) { this.scene.remove(plate.sprite); this.plates.delete(seat); }
    }
  }

  /** 下注籌碼的位置：從座位朝中心推進，但保持在公牌區 (中央) 之外 */
  _betPoint(seat) {
    for (let k = 0.45; k <= 0.95; k += 0.02) {
      const p = this._seatPoint(seat, k, 0);
      if (Math.abs(p.x) > 4.0 || p.z < -2.0 || p.z > 1.7) return p;
    }
    return this._seatPoint(seat, 0.95, 0);
  }

  /** dir：多欄籌碼堆的展開方向 (單位向量，預設 +x) */
  _stack(group, x, z, amount, dir = new THREE.Vector3(1, 0, 0)) {
    let rest = amount;
    let col = 0;
    for (const [value] of CHIP_DENOMS) {
      const n = Math.floor(rest / value);
      if (!n) continue;
      rest -= n * value;
      const h = Math.min(n, 10);
      for (let i = 0; i < h; i++) {
        const chip = new THREE.Mesh(this.chipGeo, this.chipMats.get(value));
        chip.position.set(x + col * 0.58 * dir.x, 0.13 + i * 0.095, z + col * 0.58 * dir.z);
        chip.castShadow = true;
        group.add(chip);
      }
      if (++col >= 4) break;
    }
  }

  _label(text, size = 1.1) {
    const c = document.createElement('canvas');
    c.width = 256; c.height = 96;
    const g = c.getContext('2d');
    g.fillStyle = 'rgba(0,0,0,.55)';
    roundRect(g, 4, 4, 248, 88, 20); g.fill();
    g.fillStyle = '#ffd76a'; g.font = 'bold 52px sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, 128, 50);
    return spriteFromCanvas(c, size, true); // 受深度測試，不會蓋在牌上
  }

  _clearGroup(group) {
    for (const child of [...group.children]) {
      group.remove(child);
      if (child.material && child.material.map) { child.material.map.dispose(); child.material.dispose(); }
    }
  }

  _updateChips(state) {
    for (const g of this.betGroups) { this._clearGroup(g); this.scene.remove(g); }
    this.betGroups = [];
    for (const p of state.seats) {
      if (!p || p.bet <= 0) continue;
      const g = new THREE.Group();
      const pos = this._betPoint(p.seat);
      const a = this._angle(p.seat);
      this._stack(g, 0, 0, p.bet, new THREE.Vector3(Math.cos(a), 0, -Math.sin(a))); // 沿座位切線展開，不朝公牌延伸
      const lab = this._label(`${p.bet}`, 0.9);
      lab.position.set(0.3, 0.6, 0.5);
      g.add(lab);
      g.position.copy(pos);
      this.scene.add(g);
      this.betGroups.push(g);
    }
    this._clearGroup(this.potGroup);
    // 本輪結束後各人下注額歸零，底池顯示累計總額
    const bets = state.seats.reduce((s, p) => s + (p ? p.bet : 0), 0);
    const settled = state.phase === 'showdown' ? 0 : state.pot - bets;
    if (settled > 0) {
      this._stack(this.potGroup, -0.9, -1.2, settled);
      const lab = this._label(`底池 ${state.pot}`, 1.7);
      lab.position.set(0, 0.6, -1.4);
      this.potGroup.add(lab);
    }
  }

  _updateDealer(state) {
    if (state.dealer < 0 || state.phase === 'waiting') { this.dealerButton.visible = false; return; }
    this.dealerButton.visible = true;
    const a = this._angle(state.dealer);
    const p = this._seatPoint(state.dealer, 0.9, 0.11);
    p.x += Math.cos(a) * 1.6; p.z -= Math.sin(a) * 1.6;
    this.dealerButtonTarget.copy(p);
  }

  // ---------- 動畫迴圈 ----------

  _loop() {
    for (const c of this.cards.values()) {
      c.mesh.position.lerp(c.targetPos, 0.14);
      c.mesh.quaternion.slerp(c.targetQuat, 0.14);
      const s = c.mesh.scale.x + (c.targetScale - c.mesh.scale.x) * 0.14;
      c.mesh.scale.set(s, s, s);
    }
    this.dealerButton.position.lerp(this.dealerButtonTarget, 0.1);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    window.removeEventListener('resize', this._resize);
    window.removeEventListener('orientationchange', this._resize);
    this.renderer.setAnimationLoop(null);
    this.renderer.dispose();
  }
}
