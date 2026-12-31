// 純 JS GIF89a 編碼器（不碰 DOM），支援全域調色盤量化、LZW（含 4096 重置）、無限循環與影格差異壓縮。
// gif-worker.js 用同步版，app.js 在 Worker 無法使用時改用非同步版。

// 目錄｜位元組寫入 → LZW 壓縮 → 建立調色盤 → 對照顏色 → 畫格編碼 → 同步與非同步入口
const MAX_LZW_CODES = 4096;
const HASH_SIZE = 5003; // 質數，大於 4096 保持低碰撞率

// 依序寫入 GIF 資料，空間不足時加倍。最後只取出已寫入的部分。
class ByteBuilder {
  constructor(initialSize = 16384) {
    this.buf = new Uint8Array(initialSize);
    this.pos = 0;
  }
  ensure(extra) {
    if (this.pos + extra <= this.buf.length) return;
    let next = this.buf.length * 2;
    while (next < this.pos + extra) next *= 2;
    const grown = new Uint8Array(next);
    grown.set(this.buf.subarray(0, this.pos));
    this.buf = grown;
  }
  writeByte(b) {
    this.ensure(1);
    this.buf[this.pos++] = b & 0xff;
  }
  writeU16(v) {
    this.ensure(2);
    this.buf[this.pos++] = v & 0xff;
    this.buf[this.pos++] = (v >> 8) & 0xff;
  }
  writeAscii(str) {
    this.ensure(str.length);
    for (let i = 0; i < str.length; i++) {
      this.buf[this.pos++] = str.charCodeAt(i) & 0xff;
    }
  }
  writeBytes(arr) {
    this.ensure(arr.length);
    this.buf.set(arr, this.pos);
    this.pos += arr.length;
  }
  toUint8Array() {
    return this.buf.slice(0, this.pos);
  }
}

/** 將索引陣列壓縮成 GIF LZW 子區塊位元組（含尾端 0x00 終止符）。 */
export function lzwEncode(indices, minCodeSize) {
  const minSize = Math.max(2, minCodeSize | 0);
  const clearCode = 1 << minSize;
  const eoiCode = clearCode + 1;

  const out = new ByteBuilder(Math.max(256, Math.ceil(indices.length * 0.6)));
  // 每個子區塊用一個位元組記長度，最多裝 255 個位元組。
  const block = new Uint8Array(255);
  let blockLen = 0;

  let bitBuf = 0;
  let bitCount = 0;

  const flushBlock = () => {
    if (blockLen === 0) return;
    out.writeByte(blockLen);
    out.writeBytes(block.subarray(0, blockLen));
    blockLen = 0;
  };

  const pushByte = (b) => {
    block[blockLen++] = b & 0xff;
    if (blockLen === 255) flushBlock();
  };

  // 代碼可能跨越位元組。先寫低位元，湊滿 8 位元才送出。
  const writeCode = (code, size) => {
    bitBuf |= code << bitCount;
    bitCount += size;
    while (bitCount >= 8) {
      pushByte(bitBuf & 0xff);
      bitBuf >>>= 8;
      bitCount -= 8;
    }
  };

  const keys = new Int32Array(HASH_SIZE);
  const vals = new Uint16Array(HASH_SIZE);
  const gens = new Uint32Array(HASH_SIZE);
  let gen = 1;

  let codeSize = minSize + 1;
  let nextCode = eoiCode + 1;

  // 換代號就能讓舊字典失效。只有代號快用完時，才需要清整張表。
  const resetTable = () => {
    gen++;
    if (gen === 0xffffffff) {
      gens.fill(0);
      gen = 1;
    }
    codeSize = minSize + 1;
    nextCode = eoiCode + 1;
  };

  const findSlot = (key) => {
    let slot = ((key * 2654435761) >>> 0) % HASH_SIZE;
    while (gens[slot] === gen) {
      if (keys[slot] === key) return slot;
      slot++;
      if (slot === HASH_SIZE) slot = 0;
    }
    return -slot - 1; // 負值表示空槽位置
  };

  writeCode(clearCode, codeSize);

  if (indices.length > 0) {
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      // 低 8 位放下一個顏色索引，高位放前綴代碼，兩者合起來查字典。
      const key = (prefix << 8) | k;
      const slot = findSlot(key);
      if (slot >= 0) {
        prefix = vals[slot];
      } else {
        writeCode(prefix, codeSize);
        // GIF 的代碼最多 12 位元，共 4096 個。字典滿了就送出清除碼，讓解碼端一起重來。
        if (nextCode < MAX_LZW_CODES) {
          if (nextCode === (1 << codeSize)) {
            codeSize++;
          }
          const empty = -slot - 1;
          keys[empty] = key;
          vals[empty] = nextCode++;
          gens[empty] = gen;
        } else {
          writeCode(clearCode, codeSize);
          resetTable();
        }
        prefix = k;
      }
    }
    writeCode(prefix, codeSize);
    // 補齊解碼端在讀完最後一碼後若剛好跨位元寬度的同步條件。
    if (nextCode === (1 << codeSize) && codeSize < 12) {
      codeSize++;
    }
  }

  writeCode(eoiCode, codeSize);
  if (bitCount > 0) {
    pushByte(bitBuf & 0xff);
  }
  flushBlock();
  out.writeByte(0); // 區塊終止符
  return out.toUint8Array();
}

function colorDistSq(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return 2 * dr * dr + 4 * dg * dg + 3 * db * db;
}

/** 由所有畫格取樣產生全域調色盤（最多 maxColors 色，保留出現過的品牌色）。 */
export function buildPalette(frames, maxColors = 256, preserveColors = []) {
  const limit = Math.max(2, Math.min(256, maxColors | 0));
  let totalPixels = 0;
  for (const frame of frames) totalPixels += frame.rgba.length >>> 2;

  // 小圖或低色數圖直接做精確取色，確保還原無誤差。
  if (totalPixels <= 400000) {
    const exact = new Map();
    let overflow = false;
    for (const frame of frames) {
      const data = frame.rgba;
      for (let i = 0; i < data.length; i += 4) {
        const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
        if (!exact.has(key)) {
          if (exact.size >= limit) {
            overflow = true;
            break;
          }
          exact.set(key, [data[i], data[i + 1], data[i + 2]]);
        }
      }
      if (overflow) break;
    }
    if (!overflow && exact.size > 0) {
      return { colors: [...exact.values()], exact: true };
    }
  }

  // 5-bit RGB 直方圖（32 × 32 × 32 = 32768 格），取樣涵蓋全部畫格。
  const histCount = new Uint32Array(32768);
  const histR = new Float64Array(32768);
  const histG = new Float64Array(32768);
  const histB = new Float64Array(32768);

  const targetSamples = 180000;
  const stride = Math.max(1, Math.floor(totalPixels / targetSamples));
  const anchorSeen = new Uint8Array(preserveColors.length);

  for (let f = 0; f < frames.length; f++) {
    const data = frames[f].rgba;
    const pixelCount = data.length >>> 2;
    // 讓各格的取樣起點錯開，減少每次都略過同一排像素的機會。
    const offset = (f * 7) % stride;
    for (let p = offset; p < pixelCount; p += stride) {
      const idx = p << 2;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      histCount[bin]++;
      histR[bin] += r;
      histG[bin] += g;
      histB[bin] += b;

      for (let a = 0; a < preserveColors.length; a++) {
        if (anchorSeen[a]) continue;
        const [ar, ag, ab] = preserveColors[a];
        const dr = r - ar;
        const dg = g - ag;
        const db = b - ab;
        if (dr * dr + dg * dg + db * db <= 144) {
          anchorSeen[a] = 1;
        }
      }
    }
  }

  // 先固定畫格中確實出現的品牌色，避免品牌色在量化後偏色。
  const colors = [];
  const seenKey = new Set();
  for (let a = 0; a < preserveColors.length; a++) {
    if (!anchorSeen[a] || colors.length >= limit) continue;
    const [r, g, b] = preserveColors[a];
    const key = (r << 16) | (g << 8) | b;
    if (!seenKey.has(key)) {
      seenKey.add(key);
      colors.push([r, g, b]);
    }
  }

  const bins = [];
  for (let i = 0; i < 32768; i++) {
    const c = histCount[i];
    if (c === 0) continue;
    bins.push({
      r: Math.round(histR[i] / c),
      g: Math.round(histG[i] / c),
      b: Math.round(histB[i] / c),
      count: c,
    });
  }

  if (bins.length === 0) {
    return { colors: colors.length ? colors : [[246, 248, 247]], exact: false };
  }

  // 把相近的色群放進同一盒。優先拆分色差大、取樣點多的盒子。
  const makeBox = (list) => {
    let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0;
    let total = 0;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (item.r < minR) minR = item.r;
      if (item.r > maxR) maxR = item.r;
      if (item.g < minG) minG = item.g;
      if (item.g > maxG) maxG = item.g;
      if (item.b < minB) minB = item.b;
      if (item.b > maxB) maxB = item.b;
      total += item.count;
    }
    const rRange = maxR - minR;
    const gRange = maxG - minG;
    const bRange = maxB - minB;
    const maxRange = Math.max(rRange, gRange, bRange);
    const channel = rRange >= gRange && rRange >= bRange ? "r" : gRange >= bRange ? "g" : "b";
    return {
      bins: list,
      total,
      channel,
      maxRange,
      priority: list.length > 1 ? maxRange * Math.pow(total, 0.35) : 0,
    };
  };

  const remaining = Math.max(0, limit - colors.length);
  const boxes = remaining > 0 ? [makeBox(bins)] : [];

  while (boxes.length < remaining) {
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].priority > bestScore) {
        bestScore = boxes[i].priority;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;

    const box = boxes[bestIdx];
    const ch = box.channel;
    box.bins.sort((a, b) => a[ch] - b[ch]);

    // 沿色差最大的色頻道排序，再按取樣次數分成兩半，讓常見的顏色佔較大比重。
    const half = box.total / 2;
    let acc = 0;
    let split = 1;
    for (let i = 0; i < box.bins.length - 1; i++) {
      acc += box.bins[i].count;
      split = i + 1;
      if (acc >= half) break;
    }

    const left = makeBox(box.bins.slice(0, split));
    const right = makeBox(box.bins.slice(split));
    boxes.splice(bestIdx, 1, left, right);
  }

  for (const box of boxes) {
    if (colors.length >= limit) break;
    let sumR = 0, sumG = 0, sumB = 0, count = 0;
    for (const item of box.bins) {
      sumR += item.r * item.count;
      sumG += item.g * item.count;
      sumB += item.b * item.count;
      count += item.count;
    }
    const r = Math.round(sumR / count);
    const g = Math.round(sumG / count);
    const b = Math.round(sumB / count);
    const key = (r << 16) | (g << 8) | b;
    if (!seenKey.has(key)) {
      seenKey.add(key);
      colors.push([r, g, b]);
    }
  }

  return { colors, exact: false };
}

// 回傳把 RGB 換成調色盤索引的函式。先查完全相同的顏色，再查近似色快取。
function createColorMapper(palette, exact) {
  const exactMap = new Map();
  for (let i = 0; i < palette.length; i++) {
    const [r, g, b] = palette[i];
    exactMap.set((r << 16) | (g << 8) | b, i);
  }

  const lut = new Int16Array(262144); // 6-bit RGB 快取
  lut.fill(-1);

  return (r, g, b) => {
    const exactKey = (r << 16) | (g << 8) | b;
    const hit = exactMap.get(exactKey);
    if (hit !== undefined) return hit;

    if (!exact) {
      const lutKey = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
      const cached = lut[lutKey];
      if (cached !== -1) return cached;

      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < palette.length; i++) {
        const [pr, pg, pb] = palette[i];
        const d = colorDistSq(r, g, b, pr, pg, pb);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      lut[lutKey] = bestIdx;
      return bestIdx;
    }

    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < palette.length; i++) {
      const [pr, pg, pb] = palette[i];
      const d = colorDistSq(r, g, b, pr, pg, pb);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  };
}

// 同步和非同步版共用這組編碼步驟。每格都要跟上一格比較，所以要依序呼叫 encodeFrame。
function prepareGifEncoder(frames, options = {}) {
  const { width, height, maxColors = 256, loop = 0, preserveColors = [] } = options;
  if (!frames || frames.length === 0) throw new Error("至少需要一張畫格");
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error("無效的 GIF 尺寸");
  }

  // 多格動畫留一個色號表示「沿用上一格」。輸入畫格已畫好背景，這裡只讀 RGB。
  const useTransparentDiff = frames.length > 1;
  const opaqueLimit = useTransparentDiff ? Math.min(255, Math.max(2, maxColors | 0)) : Math.min(256, Math.max(2, maxColors | 0));
  const { colors, exact } = buildPalette(frames, opaqueLimit, preserveColors);

  const transparentIndex = useTransparentDiff ? colors.length : -1;
  const totalSlotsNeeded = useTransparentDiff ? colors.length + 1 : colors.length;
  let colorTableBits = 1;
  while ((1 << colorTableBits) < totalSlotsNeeded && colorTableBits < 8) {
    colorTableBits++;
  }
  const tableSize = 1 << colorTableBits;
  const minCodeSize = Math.max(2, colorTableBits);

  const out = new ByteBuilder(Math.max(32768, width * height));
  // Header + Logical Screen Descriptor
  out.writeAscii("GIF89a");
  out.writeU16(width);
  out.writeU16(height);
  out.writeByte(0x80 | (7 << 4) | (colorTableBits - 1));
  out.writeByte(0); // background color index
  out.writeByte(0); // pixel aspect ratio

  // Global Color Table
  for (let i = 0; i < tableSize; i++) {
    if (i < colors.length) {
      out.writeByte(colors[i][0]);
      out.writeByte(colors[i][1]);
      out.writeByte(colors[i][2]);
    } else {
      out.writeByte(0);
      out.writeByte(0);
      out.writeByte(0);
    }
  }

  // Netscape 2.0 Application Extension（loop = 0 表示無限循環）
  if (loop !== null && loop !== undefined && loop >= 0) {
    out.writeByte(0x21);
    out.writeByte(0xff);
    out.writeByte(0x0b);
    out.writeAscii("NETSCAPE2.0");
    out.writeByte(0x03);
    out.writeByte(0x01);
    out.writeU16(loop);
    out.writeByte(0x00);
  }

  const mapColor = createColorMapper(colors, exact);
  const pixelCount = width * height;
  const prevIndices = new Uint8Array(pixelCount);
  const currIndices = new Uint8Array(pixelCount);

  const encodeFrame = (index) => {
    const frame = frames[index];
    const rgba = frame.rgba;
    const delay = Math.max(1, Math.round(frame.delay ?? 7));

    for (let p = 0; p < pixelCount; p++) {
      const i = p << 2;
      currIndices[p] = mapColor(rgba[i], rgba[i + 1], rgba[i + 2]);
    }

    let left = 0;
    let top = 0;
    let rectW = width;
    let rectH = height;
    let hasTransparency = false;
    let subIndices;

    if (index === 0) {
      subIndices = currIndices;
      prevIndices.set(currIndices);
    } else {
      // 只寫出包住所有變動像素的矩形。矩形內沒變的地方用透明色，保留上一格的內容。
      let minX = width;
      let minY = height;
      let maxX = -1;
      let maxY = -1;

      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let x = 0; x < width; x++) {
          const pos = row + x;
          if (currIndices[pos] !== prevIndices[pos]) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }

      if (maxX < minX) {
        // 整格無變化：寫入 1×1 透明格以維持延遲時間。
        left = 0;
        top = 0;
        rectW = 1;
        rectH = 1;
        hasTransparency = true;
        subIndices = new Uint8Array([transparentIndex]);
      } else {
        left = minX;
        top = minY;
        rectW = maxX - minX + 1;
        rectH = maxY - minY + 1;
        hasTransparency = true;
        subIndices = new Uint8Array(rectW * rectH);
        let dst = 0;
        for (let y = minY; y <= maxY; y++) {
          const row = y * width;
          for (let x = minX; x <= maxX; x++) {
            const pos = row + x;
            const c = currIndices[pos];
            subIndices[dst++] = c === prevIndices[pos] ? transparentIndex : c;
          }
        }
        prevIndices.set(currIndices);
      }
    }

    // Graphic Control Extension（disposal = 1：保留上一格）
    out.writeByte(0x21);
    out.writeByte(0xf9);
    out.writeByte(0x04);
    out.writeByte((1 << 2) | (hasTransparency ? 1 : 0));
    out.writeU16(delay);
    out.writeByte(hasTransparency ? transparentIndex : 0);
    out.writeByte(0x00);

    // Image Descriptor
    out.writeByte(0x2c);
    out.writeU16(left);
    out.writeU16(top);
    out.writeU16(rectW);
    out.writeU16(rectH);
    out.writeByte(0x00);

    // Image Data
    out.writeByte(minCodeSize);
    out.writeBytes(lzwEncode(subIndices, minCodeSize));
  };

  const finish = () => {
    out.writeByte(0x3b); // GIF Trailer
    return out.toUint8Array();
  };

  return { encodeFrame, finish, totalFrames: frames.length };
}

/** 同步編碼 GIF89a（給 Worker 與單元測試使用）。 */
export function encodeGif(frames, options = {}) {
  const { onProgress } = options;
  onProgress?.(0.05);
  const encoder = prepareGifEncoder(frames, options);
  onProgress?.(0.15);
  for (let i = 0; i < encoder.totalFrames; i++) {
    encoder.encodeFrame(i);
    onProgress?.(0.15 + ((i + 1) / encoder.totalFrames) * 0.85);
  }
  return encoder.finish();
}

function yieldTick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** 分段讓出主執行緒的非同步編碼（Worker 無法使用時的備援）。 */
export async function encodeGifAsync(frames, options = {}) {
  const { onProgress, signal } = options;
  const checkAbort = () => {
    if (signal?.aborted) {
      const err = new Error("已取消製作 GIF");
      err.name = "AbortError";
      throw err;
    }
  };

  checkAbort();
  onProgress?.(0.05);
  await yieldTick();
  checkAbort();

  const encoder = prepareGifEncoder(frames, options);
  onProgress?.(0.15);

  for (let i = 0; i < encoder.totalFrames; i++) {
    checkAbort();
    encoder.encodeFrame(i);
    onProgress?.(0.15 + ((i + 1) / encoder.totalFrames) * 0.85);
    await yieldTick();
  }

  checkAbort();
  return encoder.finish();
}
