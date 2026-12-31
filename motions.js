// 六種首尾相接的循環動作（純函式）。輸入進度 t ∈ [0, 1]，回傳一組或多組變形參數。
// app.js 依清單順序建立按鈕。scene.js 把 x、y 乘上舞台寬高，旋轉角度用弧度。

const TWO_PI = Math.PI * 2;

// 把進度折回同一圈。JavaScript 的負數取餘數後可能仍是負數，所以要再加一圈取餘數。
function wrap(t) {
  if (!Number.isFinite(t)) return 0;
  return ((t % 1) + 1) % 1;
}

// 亂入時先衝過中心再回來，離場時用下方的 easeInBack 先往反方向退一點。
function easeOutBack(p) {
  const c1 = 1.35;
  const c3 = c1 + 1;
  const k = p - 1;
  return 1 + c3 * k * k * k + c1 * k * k;
}

function easeInBack(p) {
  const c1 = 1.35;
  const c3 = c1 + 1;
  return c3 * p * p * p - c1 * p * p;
}

// 心跳的單次脈搏。中心值是 1，離中心達到 half 就降到 0。
function bump(p, center, half) {
  const d = Math.abs(p - center);
  if (d >= half) return 0;
  return 0.5 * (1 + Math.cos((Math.PI * d) / half));
}

// 一次彈跳的前 24% 用來落地壓扁，其餘時間走拋物線。地面基準 0.13 也用在 scene.js 的影子。
function bounceWave(p) {
  const contact = 0.24;
  if (p < contact) {
    const q = p / contact;
    const squash = Math.sin(q * Math.PI);
    return {
      y: 0.13 + 0.08 * squash,
      scaleX: 1 + 0.24 * squash,
      scaleY: 1 - 0.22 * squash,
    };
  }
  const q = (p - contact) / (1 - contact);
  const arc = 4 * q * (1 - q);
  const stretch = 0.1 * Math.sin(q * Math.PI) * Math.abs(1 - 2 * q) * 2;
  return {
    y: 0.13 - 0.28 * arc,
    scaleX: 1 - stretch,
    scaleY: 1 + stretch,
  };
}

export function bounce(t) {
  const u = wrap(t);
  const p = (u * 2) % 1;
  const wave = bounceWave(p);
  return [{
    x: 0.02 * Math.sin(u * TWO_PI),
    y: wave.y,
    rotation: 0.06 * Math.sin(u * TWO_PI),
    scaleX: wave.scaleX,
    scaleY: wave.scaleY,
    opacity: 1,
  }];
}

export function wobble(t) {
  const u = wrap(t);
  const a = u * TWO_PI * 2;
  const s = Math.sin(a);
  return [{
    x: 0.07 * s,
    y: -0.02 * (1 - Math.cos(2 * a)),
    rotation: 0.28 * s,
    scaleX: 1 + 0.05 * Math.cos(2 * a),
    scaleY: 1 - 0.05 * Math.cos(2 * a),
    opacity: 1,
  }];
}

// 循環交界時主角會從右邊換到左邊。頭尾各留 5% 的時間完全透明，藏住換邊的瞬間。
export function intrude(t) {
  const u = wrap(t);
  if (u < 0.05) {
    return [{ x: -1.35, y: 0, rotation: 0.18, scaleX: 1.16, scaleY: 0.86, opacity: 0 }];
  }
  if (u < 0.25) {
    const p = (u - 0.05) / 0.2;
    const ease = easeOutBack(p);
    const pulse = Math.sin(p * Math.PI);
    return [{
      x: -1.35 * (1 - ease),
      y: -0.04 * pulse,
      rotation: 0.18 * (1 - p) - 0.08 * pulse,
      scaleX: 1 + 0.16 * (1 - p) - 0.08 * pulse,
      scaleY: 1 - 0.14 * (1 - p) + 0.08 * pulse,
      opacity: Math.min(1, p / 0.12),
    }];
  }
  if (u < 0.72) {
    const p = (u - 0.25) / 0.47;
    const env = Math.sin(p * Math.PI);
    const sway = Math.sin(p * TWO_PI) * env;
    return [{
      x: 0,
      y: -0.025 * sway,
      rotation: 0.06 * sway,
      scaleX: 1 + 0.04 * sway,
      scaleY: 1 - 0.04 * sway,
      opacity: 1,
    }];
  }
  if (u < 0.95) {
    const p = (u - 0.72) / 0.23;
    const ease = easeInBack(p);
    const pulse = Math.sin(p * Math.PI);
    return [{
      x: 1.35 * ease,
      y: -0.04 * pulse,
      rotation: 0.18 * p - 0.1 * pulse,
      scaleX: 1 + 0.16 * p - 0.08 * pulse,
      scaleY: 1 - 0.14 * p + 0.08 * pulse,
      opacity: p > 0.88 ? Math.max(0, (1 - p) / 0.12) : 1,
    }];
  }
  return [{ x: 1.35, y: 0, rotation: 0.18, scaleX: 1.16, scaleY: 0.86, opacity: 0 }];
}

export function spin(t) {
  const u = wrap(t);
  const theta = u * TWO_PI;
  const s = 1 + 0.06 * Math.sin(theta);
  return [{
    x: 0,
    y: -0.04 * Math.sin(theta),
    rotation: theta + 0.18 * Math.sin(theta),
    scaleX: s,
    scaleY: s,
    opacity: 1,
  }];
}

export function heartbeat(t) {
  const u = wrap(t);
  const p = (u * 2) % 1;
  const b1 = bump(p, 0.18, 0.14);
  const b2 = bump(p, 0.38, 0.12);
  const pulse = 0.24 * b1 + 0.16 * b2;
  return [{
    x: 0,
    y: -0.03 * pulse,
    rotation: 0.06 * (b1 - b2),
    scaleX: 1 + pulse,
    scaleY: 1 + pulse * 0.95,
    opacity: 1,
  }];
}

// 每個分身以 bx、by 為基準位置。phase 把進度錯開，讓分身輪流起跳。
const CLONE_LAYOUT = [
  { bx: -0.26, by: -0.15, scale: 0.38, phase: 0.0, tilt: -0.08 },
  { bx: 0.26, by: -0.15, scale: 0.38, phase: 0.5, tilt: 0.08 },
  { bx: 0.0, by: 0.02, scale: 0.45, phase: 0.25, tilt: 0.05 },
  { bx: -0.27, by: 0.18, scale: 0.4, phase: 0.75, tilt: 0.07 },
  { bx: 0.27, by: 0.18, scale: 0.4, phase: 0.35, tilt: -0.07 },
];

export function clones(t) {
  const u = wrap(t);
  return CLONE_LAYOUT.map(({ bx, by, scale, phase, tilt }) => {
    const cu = (u + phase) % 1;
    const p = (cu * 2) % 1;
    const wave = bounceWave(p);
    return {
      x: bx,
      y: by + (wave.y - 0.13) * 0.52,
      rotation: tilt * Math.sin(cu * TWO_PI),
      scaleX: scale * wave.scaleX,
      scaleY: scale * wave.scaleY,
      opacity: 1,
    };
  });
}

export const MOTIONS = [
  { id: "bounce", name: "彈跳", sample: bounce },
  { id: "wobble", name: "搖晃", sample: wobble },
  { id: "intrude", name: "亂入", sample: intrude },
  { id: "spin", name: "轉圈", sample: spin },
  { id: "heartbeat", name: "心跳", sample: heartbeat },
  { id: "clones", name: "分身", sample: clones },
];

export const MOTION_MAP = Object.fromEntries(MOTIONS.map((m) => [m.id, m]));

// 找不到動作時用清單第一項。單一主角也回傳陣列，讓場景能用同一個迴圈畫分身。
export function sampleMotion(id, t) {
  const motion = MOTION_MAP[id] ?? MOTIONS[0];
  return motion.sample(t);
}
