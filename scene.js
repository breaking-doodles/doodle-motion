// 預覽與 GIF 輸出共用的場景繪圖、圖片整理與安全區計算。
// app.js 傳入作品和版型，這裡再向 motions.js 取得每個角色的位置和動作。
import { sampleMotion } from "./motions.js";

// 目錄｜版型與素材 → 裁邊與貼紙 → 安全區配置 → 背景 → 繪製畫格
export const FORMATS = {
  post: {
    id: "post",
    name: "貼文",
    ratioLabel: "1:1",
    width: 480,
    height: 480,
    safeTop: 18,
    safeBottom: 462,
  },
  story: {
    id: "story",
    name: "限動",
    ratioLabel: "9:16",
    width: 405,
    height: 720,
    // 避開 IG 限動上下各 13%（93.6 px），取整保留 96 px 安全距。
    safeTop: 96,
    safeBottom: 624,
  },
};

export const BACKGROUNDS = [
  { id: "mist", name: "霧白", color: "#f6f8f7" },
  { id: "gradient", name: "青白漸層", color: "#8ad8d8" },
  { id: "pink", name: "粉紅", color: "#e35097" },
  { id: "charcoal", name: "炭灰", color: "#414141" },
];

// app.js 把這些 RGB 值交給 gif.js，減色時優先保留取樣中有接近色的品牌色。
export const BRAND_ANCHOR_COLORS = [
  [64, 194, 194],   // --teal #40c2c2
  [246, 248, 247],  // --mist #f6f8f7
  [65, 65, 65],     // --charcoal #414141
  [167, 169, 170],  // --grey #a7a9aa
  [227, 80, 151],   // --pink #e35097
  [20, 127, 131],   // --deep-teal #147f83
  [164, 224, 223],  // --pale-teal #a4e0df
  [138, 216, 216],  // 漸層上緣 #8ad8d8
  [0, 111, 115],    // --teal-ink #006f73
  [239, 48, 132],   // --logo-stroke #ef3084
  [255, 255, 255],  // --white #ffffff
];

// 字標和兩隻吉祥物的寬高比。排版時指定一邊，另一邊依比例換算。
export const WORDMARK_RATIO = 413 / 151;
export const BEZIER_RATIO = 171 / 149;
export const CLIPDROP_RATIO = 277 / 124;

const ASSET_PATHS = {
  wordmark: "assets/logo/wordmark-zh.svg",
  bezier: "assets/mascots/bezier-sticker.svg",
  clipdrop: "assets/mascots/clipdrop-sticker.svg",
  starburst: "assets/shapes/starburst.svg",
};

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("素材載入失敗：" + src));
    img.src = src;
  });
}

export async function loadSceneAssets() {
  const entries = await Promise.all(
    Object.entries(ASSET_PATHS).map(async ([key, src]) => [key, await loadImage(src)])
  );
  return Object.fromEntries(entries);
}

/** 找出非透明像素的最小邊界框；整張透明時回傳 null。 */
export function findOpaqueBounds(data, width, height, alphaThreshold = 8) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (data[row + x * 4 + 3] > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** 判斷是否為不透明照片（幾乎沒有透明像素）。 */
export function detectOpaquePhoto(data, width, height) {
  const total = width * height;
  if (total === 0) return false;
  let transparent = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 245) transparent++;
  }
  return transparent / total < 0.02;
}

/** 繪製圓角矩形路徑；不支援 ctx.roundRect 時改用 arcTo 畫圓角。 */
export function traceRoundedRect(ctx, x, y, width, height, radius = 0) {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, width, height, r);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

/** 裁掉透明邊並縮到長邊不超過 maxSide；照片加上圓角白邊貼紙效果。 */
export function prepareArtwork(source, { isDrawing = false, maxSide = 1024 } = {}) {
  const srcW = source.naturalWidth || source.width;
  const srcH = source.naturalHeight || source.height;
  if (!srcW || !srcH) return null;

  const scale = Math.min(1, maxSide / Math.max(srcW, srcH));
  const scaledW = Math.max(1, Math.round(srcW * scale));
  const scaledH = Math.max(1, Math.round(srcH * scale));

  const work = document.createElement("canvas");
  work.width = scaledW;
  work.height = scaledH;
  const wctx = work.getContext("2d", { willReadFrequently: true });
  wctx.imageSmoothingQuality = "high";
  wctx.drawImage(source, 0, 0, scaledW, scaledH);

  const imgData = wctx.getImageData(0, 0, scaledW, scaledH);
  const bounds = findOpaqueBounds(imgData.data, scaledW, scaledH);
  if (!bounds) return null;

  // 先用裁邊前的整張圖判斷，才看得到原本的透明區。手繪作品一律保留透明底。
  const isSticker = !isDrawing && detectOpaquePhoto(imgData.data, scaledW, scaledH);
  const pad = isSticker ? 0 : 2;
  const cx = Math.max(0, bounds.x - pad);
  const cy = Math.max(0, bounds.y - pad);
  const cw = Math.min(scaledW - cx, bounds.width + pad * 2);
  const ch = Math.min(scaledH - cy, bounds.height + pad * 2);

  if (!isSticker) {
    const out = document.createElement("canvas");
    out.width = cw;
    out.height = ch;
    out.getContext("2d").drawImage(work, cx, cy, cw, ch, 0, 0, cw, ch);
    return { canvas: out, width: cw, height: ch, isSticker: false };
  }

  // 照片加上圓角白邊，像裁切好的貼紙。
  const shortSide = Math.min(cw, ch);
  const border = Math.max(10, Math.round(shortSide * 0.055));
  const innerRadius = Math.max(12, Math.round(shortSide * 0.1));
  const outerRadius = innerRadius + border;
  const outW = cw + border * 2;
  const outH = ch + border * 2;

  const out = document.createElement("canvas");
  out.width = outW;
  out.height = outH;
  const octx = out.getContext("2d");

  octx.fillStyle = "#ffffff";
  octx.beginPath();
  traceRoundedRect(octx, 0, 0, outW, outH, outerRadius);
  octx.fill();

  octx.save();
  octx.beginPath();
  traceRoundedRect(octx, border, border, cw, ch, innerRadius);
  octx.clip();
  octx.drawImage(work, cx, cy, cw, ch, border, border, cw, ch);
  octx.restore();

  octx.strokeStyle = "rgba(65, 65, 65, 0.14)";
  octx.lineWidth = Math.max(2, Math.round(border * 0.12));
  octx.beginPath();
  traceRoundedRect(
    octx,
    octx.lineWidth / 2,
    octx.lineWidth / 2,
    outW - octx.lineWidth,
    outH - octx.lineWidth,
    outerRadius - octx.lineWidth / 2
  );
  octx.stroke();

  return { canvas: out, width: outW, height: outH, isSticker: true };
}

/** 計算安全區內的主角範圍、字標底板與吉祥物定位（供繪圖與測試共用）。 */
export function computeSceneLayout(format, showWordmark = true) {
  const { width, height, safeTop, safeBottom } = format;
  const isStory = format.id === "story";

  // 字標高度與安全留白：四周留白 >= 字標高度 1/4，不變形不旋轉。
  const wmH = isStory ? 26 : 28;
  const wmW = wmH * WORDMARK_RATIO;
  const padX = Math.round(wmH * 0.55);
  const padY = Math.round(wmH * 0.32);
  const pillW = Math.round(wmW + padX * 2);
  const pillH = Math.round(wmH + padY * 2);
  const pillX = Math.round((width - pillW) / 2);
  const pillY = Math.round(safeBottom - pillH - (isStory ? 6 : 2));

  const wordmarkRect = {
    pillX,
    pillY,
    pillW,
    pillH,
    pillRadius: Math.round(pillH / 2),
    x: pillX + (pillW - wmW) / 2,
    y: pillY + (pillH - wmH) / 2,
    width: wmW,
    height: wmH,
  };

  const contentTop = safeTop;
  // 開啟字標時，主角區域到字標底板上方 12 像素為止。關閉時可用到安全區底部。
  const contentBottom = showWordmark ? pillY - 12 : safeBottom;
  const contentHeight = contentBottom - contentTop;

  const centerX = width / 2;
  const centerY = contentTop + contentHeight * 0.5;
  const stageW = width;
  // 垂直位移最多以畫面寬度為基準，避免同一個動作換到直式限動後跳得太高。
  const stageH = Math.min(contentHeight, width);
  const subjectMaxSize = Math.round(Math.min(width * 0.54, contentHeight * 0.54));

  const bezierW = isStory ? 96 : 104;
  const bezierH = bezierW / BEZIER_RATIO;
  const clipW = isStory ? 124 : 132;
  const clipH = clipW / CLIPDROP_RATIO;

  const mascots = {
    bezier: {
      x: isStory ? 62 : 68,
      y: Math.min(contentBottom - bezierH * 0.5 - 6, safeBottom - bezierH * 0.5 - 8),
      width: bezierW,
      height: bezierH,
      baseAngle: -0.12,
    },
    clipdrop: {
      x: width - (isStory ? 72 : 76),
      y: isStory ? safeTop + clipH * 0.5 + 14 : Math.max(safeTop + clipH * 0.5 + 10, 52),
      width: clipW,
      height: clipH,
      baseAngle: 0.1,
    },
    starburst: {
      x: width - (isStory ? 68 : 74),
      y: Math.min(contentBottom - 44, safeBottom - 48),
      size: isStory ? 60 : 66,
    },
  };

  return {
    centerX,
    centerY,
    stageW,
    stageH,
    subjectMaxSize,
    contentTop,
    contentBottom,
    wordmarkRect,
    mascots,
  };
}

function drawFourPointStars(ctx, width, height) {
  const step = 22;
  // 上緣白底放青色星點，下緣青底放白色星點，呼應視覺規範 p8–p9。
  ctx.fillStyle = "#40c2c2";
  ctx.beginPath();
  for (let y = step / 2; y < height * 0.28; y += step) {
    const ratio = 1 - y / (height * 0.26);
    const r = Math.min(1, ratio) * 9.5;
    if (r < 1.5) continue;
    for (let x = step / 2; x < width; x += step) {
      const k = r * 0.18;
      ctx.moveTo(x, y - r);
      ctx.quadraticCurveTo(x + k, y - k, x + r, y);
      ctx.quadraticCurveTo(x + k, y + k, x, y + r);
      ctx.quadraticCurveTo(x - k, y + k, x - r, y);
      ctx.quadraticCurveTo(x - k, y - k, x, y - r);
    }
  }
  ctx.fill();

  ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
  ctx.beginPath();
  for (let y = height * 0.72; y < height; y += step) {
    const ratio = (y - height * 0.74) / (height * 0.26);
    const r = Math.min(1, ratio) * 9.5;
    if (r < 1.5) continue;
    for (let x = step / 2; x < width; x += step) {
      const k = r * 0.18;
      ctx.moveTo(x, y - r);
      ctx.quadraticCurveTo(x + k, y - k, x + r, y);
      ctx.quadraticCurveTo(x + k, y + k, x, y + r);
      ctx.quadraticCurveTo(x - k, y + k, x - r, y);
      ctx.quadraticCurveTo(x - k, y - k, x, y - r);
    }
  }
  ctx.fill();
}

function drawBackground(ctx, background, width, height) {
  if (background === "gradient") {
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, "#8ad8d8");
    grad.addColorStop(0.24, "#ffffff");
    grad.addColorStop(0.76, "#f6f8f7");
    grad.addColorStop(1, "#40c2c2");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
    drawFourPointStars(ctx, width, height);
    return;
  }

  const colors = {
    mist: "#f6f8f7",
    pink: "#e35097",
    charcoal: "#414141",
  };
  ctx.fillStyle = colors[background] ?? "#f6f8f7";
  ctx.fillRect(0, 0, width, height);
}

/** 繪製單一畫格（預覽與 GIF 編碼共用）。 */
export function renderScene(ctx, {
  artwork,
  motion = "bounce",
  t = 0,
  background = "mist",
  format = FORMATS.post,
  showMascots = false,
  showWordmark = true,
  assets = {},
}) {
  const { width, height } = format;
  const layout = computeSceneLayout(format, showWordmark);

  ctx.save();
  drawBackground(ctx, background, width, height);

  // 彈跳動作加一個柔和地面影子，凸顯落地壓扁感。
  const items = sampleMotion(motion, t);
  if (motion === "bounce" && items.length === 1) {
    const item = items[0];
    const heightAboveGround = Math.max(0, 0.13 - item.y);
    const shadowScale = Math.max(0.45, 1 - heightAboveGround * 1.6);
    const groundY = layout.centerY + layout.stageH * 0.13 + layout.subjectMaxSize * 0.48;
    ctx.save();
    ctx.fillStyle = background === "charcoal"
      ? "rgba(255, 255, 255, 0.16)"
      : background === "pink"
        ? "rgba(65, 65, 65, 0.22)"
        : "rgba(65, 65, 65, 0.12)";
    ctx.beginPath();
    ctx.ellipse(
      layout.centerX + item.x * layout.stageW,
      Math.min(groundY, layout.contentBottom - 6),
      layout.subjectMaxSize * 0.34 * shadowScale,
      8 * shadowScale,
      0,
      0,
      Math.PI * 2
    );
    ctx.fill();
    ctx.restore();
  }

  // 吉祥物底層星芒裝飾
  if (showMascots && assets.starburst) {
    const sb = layout.mascots.starburst;
    const pulse = 1 + 0.08 * Math.sin(t * Math.PI * 4);
    ctx.save();
    ctx.translate(sb.x, sb.y);
    ctx.rotate(0.12 * Math.sin(t * Math.PI * 2));
    ctx.scale(pulse, pulse);
    ctx.drawImage(assets.starburst, -sb.size / 2, -sb.size / 2, sb.size, sb.size);
    ctx.restore();
  }

  // 主角（支援單個或分身多個）
  if (artwork?.canvas) {
    const fitScale = layout.subjectMaxSize / Math.max(artwork.width, artwork.height);
    const drawW = artwork.width * fitScale;
    const drawH = artwork.height * fitScale;

    // 每個分身都要各自儲存和還原畫布狀態，才不會把旋轉、縮放或透明度帶到下一個角色。
    for (const item of items) {
      if (item.opacity <= 0.001) continue;
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, item.opacity));
      ctx.translate(
        layout.centerX + item.x * layout.stageW,
        layout.centerY + item.y * layout.stageH
      );
      ctx.rotate(item.rotation);
      ctx.scale(item.scaleX, item.scaleY);
      ctx.drawImage(artwork.canvas, -drawW / 2, -drawH / 2, drawW, drawH);
      ctx.restore();
    }
  }

  // 吉祥物一起亂入（週期與主循環對齊，首尾相接）
  if (showMascots) {
    const phase = t * Math.PI * 2;
    if (assets.bezier) {
      const m = layout.mascots.bezier;
      const bob = -7 * Math.abs(Math.sin(phase));
      const tilt = m.baseAngle + 0.09 * Math.sin(phase);
      ctx.save();
      ctx.translate(m.x, m.y + bob);
      ctx.rotate(tilt);
      ctx.drawImage(assets.bezier, -m.width / 2, -m.height / 2, m.width, m.height);
      ctx.restore();
    }
    if (assets.clipdrop) {
      const m = layout.mascots.clipdrop;
      const bob = -6 * Math.abs(Math.sin(phase + Math.PI / 2));
      const tilt = m.baseAngle - 0.08 * Math.sin(phase);
      ctx.save();
      ctx.translate(m.x, m.y + bob);
      ctx.rotate(tilt);
      ctx.drawImage(assets.clipdrop, -m.width / 2, -m.height / 2, m.width, m.height);
      ctx.restore();
    }
  }

  // 「亂入中」字標：維持原比例、原色、不旋轉，並加底板維持各種背景的清晰度。
  if (showWordmark && assets.wordmark) {
    const wm = layout.wordmarkRect;
    ctx.save();
    ctx.fillStyle = background === "mist" ? "#ffffff" : "#f6f8f7";
    ctx.beginPath();
    traceRoundedRect(ctx, wm.pillX, wm.pillY, wm.pillW, wm.pillH, wm.pillRadius);
    ctx.fill();
    if (background === "mist" || background === "gradient") {
      ctx.strokeStyle = "#d1e4e2";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.drawImage(assets.wordmark, wm.x, wm.y, wm.width, wm.height);
    ctx.restore();
  }

  ctx.restore();
}
