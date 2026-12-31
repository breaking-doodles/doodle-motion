// 把 gif.js 的成品解碼後逐格比對，也用 scene.js 的品牌色檢查減色結果。
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeGif, encodeGifAsync, lzwEncode } from "../gif.js";
import { BRAND_ANCHOR_COLORS } from "../scene.js";

// 目錄｜解碼與合成 → 建立測試畫格 → 像素與字典重置 → 品牌色與檔案大小 → 非同步與取消 → 減色重編
/** 獨立實作的 GIF89a 解碼器，用來驗證編碼器輸出是否標準且像素正確。 */
function decodeGif(bytes) {
  let pos = 0;
  const readByte = () => bytes[pos++];
  const readU16 = () => {
    const v = bytes[pos] | (bytes[pos + 1] << 8);
    pos += 2;
    return v;
  };
  const readAscii = (n) => {
    let s = "";
    for (let i = 0; i < n; i++) s += String.fromCharCode(bytes[pos++]);
    return s;
  };
  // 子區塊開頭是長度，遇到 0 就結束。只串接中間的資料，讓跨區塊的代碼也能連續讀取。
  const readSubBlocks = () => {
    const chunks = [];
    let total = 0;
    while (true) {
      const len = readByte();
      if (len === 0) break;
      chunks.push(bytes.subarray(pos, pos + len));
      pos += len;
      total += len;
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    return merged;
  };

  const header = readAscii(6);
  assert.equal(header, "GIF89a");

  const width = readU16();
  const height = readU16();
  const packed = readByte();
  readByte(); // bgColorIndex
  readByte(); // pixelAspectRatio

  const hasGct = (packed & 0x80) !== 0;
  const gctSize = hasGct ? 1 << ((packed & 0x07) + 1) : 0;
  const gct = [];
  for (let i = 0; i < gctSize; i++) {
    gct.push([readByte(), readByte(), readByte()]);
  }

  let loopCount = null;
  let gce = { disposal: 0, delay: 0, hasTransparency: false, transparentIndex: 0 };
  const canvas = new Uint8Array(width * height * 4);
  const frames = [];
  let clearResetCount = 0;

  while (pos < bytes.length) {
    const introducer = readByte();
    if (introducer === 0x3b) break; // Trailer

    if (introducer === 0x21) {
      const label = readByte();
      if (label === 0xf9) {
        const size = readByte();
        assert.equal(size, 4);
        const gcePacked = readByte();
        const delay = readU16();
        const transparentIndex = readByte();
        const term = readByte();
        assert.equal(term, 0);
        gce = {
          disposal: (gcePacked >> 2) & 0x07,
          delay,
          hasTransparency: (gcePacked & 0x01) !== 0,
          transparentIndex,
        };
      } else if (label === 0xff) {
        const blockSize = readByte();
        const appId = readAscii(blockSize);
        const appData = readSubBlocks();
        if (appId === "NETSCAPE2.0" && appData.length >= 3 && appData[0] === 1) {
          loopCount = appData[1] | (appData[2] << 8);
        }
      } else {
        readSubBlocks();
      }
      continue;
    }

    if (introducer === 0x2c) {
      const left = readU16();
      const top = readU16();
      const w = readU16();
      const h = readU16();
      const imgPacked = readByte();
      const hasLct = (imgPacked & 0x80) !== 0;
      let palette = gct;
      if (hasLct) {
        const lctSize = 1 << ((imgPacked & 0x07) + 1);
        palette = [];
        for (let i = 0; i < lctSize; i++) {
          palette.push([readByte(), readByte(), readByte()]);
        }
      }

      const minCodeSize = readByte();
      const lzwData = readSubBlocks();

      // LZW 解碼
      const clearCode = 1 << minCodeSize;
      const eoiCode = clearCode + 1;
      let codeSize = minCodeSize + 1;
      let nextCode = eoiCode + 1;

      const prefix = new Int32Array(4096);
      const suffix = new Uint8Array(4096);
      const firstChar = new Uint8Array(4096);
      const stack = new Uint8Array(4096);

      for (let i = 0; i < clearCode; i++) {
        prefix[i] = -1;
        suffix[i] = i;
        firstChar[i] = i;
      }

      let bitPos = 0;
      const readCode = () => {
        let code = 0;
        for (let b = 0; b < codeSize; b++) {
          const byteIdx = bitPos >> 3;
          const bitIdx = bitPos & 7;
          if (byteIdx >= lzwData.length) return eoiCode;
          if ((lzwData[byteIdx] >> bitIdx) & 1) code |= 1 << b;
          bitPos++;
        }
        return code;
      };

      const pixels = new Uint8Array(w * h);
      let outPos = 0;
      let prevCode = -1;
      let seenInitialClear = false;

      while (true) {
        const code = readCode();
        if (code === eoiCode) break;
        if (code === clearCode) {
          // 每格開頭本來就有清除碼。只計算後續重置，才能確認大圖真的用滿字典。
          if (seenInitialClear) clearResetCount++;
          seenInitialClear = true;
          codeSize = minCodeSize + 1;
          nextCode = eoiCode + 1;
          prevCode = -1;
          continue;
        }

        let len = 0;
        let cur;
        if (code < nextCode) {
          cur = code;
        } else if (code === nextCode && prevCode !== -1) {
          // 解碼端剛好還沒建好這一碼時，用上一串加上它的第一個色號還原。
          stack[len++] = firstChar[prevCode];
          cur = prevCode;
        } else {
          throw new Error(`無效的 LZW 代碼：${code}（nextCode=${nextCode}）`);
        }

        // 從尾端沿著前綴往回找，得到的色號順序相反，所以稍後要倒著讀。
        while (cur >= clearCode) {
          stack[len++] = suffix[cur];
          cur = prefix[cur];
        }
        stack[len++] = cur;
        const first = cur;

        for (let i = len - 1; i >= 0; i--) {
          if (outPos < pixels.length) pixels[outPos++] = stack[i];
        }

        if (prevCode !== -1 && nextCode < 4096) {
          prefix[nextCode] = prevCode;
          suffix[nextCode] = first;
          firstChar[nextCode] = firstChar[prevCode];
          nextCode++;
          if (nextCode === (1 << codeSize) && codeSize < 12) {
            codeSize++;
          }
        }
        prevCode = code;
      }

      assert.equal(outPos, w * h, "解碼出的像素數量與區塊尺寸不符");

      // 透明色號沿用上一格的像素。每格合成後都要複製畫布，才不會改到先前的結果。
      // 合成到畫布
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const idx = pixels[y * w + x];
          if (gce.hasTransparency && idx === gce.transparentIndex) continue;
          const rgb = palette[idx];
          const dst = ((top + y) * width + (left + x)) * 4;
          canvas[dst] = rgb[0];
          canvas[dst + 1] = rgb[1];
          canvas[dst + 2] = rgb[2];
          canvas[dst + 3] = 255;
        }
      }

      frames.push({
        delay: gce.delay,
        rect: { left, top, w, h },
        rgba: new Uint8Array(canvas),
      });
    }
  }

  return { header, width, height, loopCount, paletteCount: gct.length, frames, clearResetCount };
}

function makeSolidFrame(width, height, rgb, delay = 7) {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = rgb[0];
    rgba[i * 4 + 1] = rgb[1];
    rgba[i * 4 + 2] = rgb[2];
    rgba[i * 4 + 3] = 255;
  }
  return { rgba, delay };
}

function paintRect(rgba, width, x0, y0, rw, rh, rgb) {
  for (let y = y0; y < y0 + rh; y++) {
    for (let x = x0; x < x0 + rw; x++) {
      const i = (y * width + x) * 4;
      rgba[i] = rgb[0];
      rgba[i + 1] = rgb[1];
      rgba[i + 2] = rgb[2];
      rgba[i + 3] = 255;
    }
  }
}

test("多格動畫還原後像素完全正確，且含無限循環與延遲", () => {
  const width = 48;
  const height = 36;
  const bg = [246, 248, 247];
  const teal = [64, 194, 194];
  const pink = [227, 80, 151];

  const f0 = makeSolidFrame(width, height, bg, 7);
  paintRect(f0.rgba, width, 4, 4, 12, 12, teal);

  const f1 = makeSolidFrame(width, height, bg, 7);
  paintRect(f1.rgba, width, 16, 10, 12, 12, pink);

  // 與上一格完全相同，驗證靜止格壓縮不破壞畫面或延遲
  const f2 = { rgba: new Uint8Array(f1.rgba), delay: 6 };

  const f3 = makeSolidFrame(width, height, bg, 7);
  paintRect(f3.rgba, width, 28, 18, 14, 12, [65, 65, 65]);

  const input = [f0, f1, f2, f3];
  const gif = encodeGif(input, { width, height });
  const decoded = decodeGif(gif);

  assert.equal(decoded.width, width);
  assert.equal(decoded.height, height);
  assert.equal(decoded.loopCount, 0);
  assert.equal(decoded.frames.length, 4);
  assert.deepEqual(decoded.frames.map((f) => f.delay), [7, 7, 6, 7]);

  for (let i = 0; i < input.length; i++) {
    assert.deepEqual(decoded.frames[i].rgba, input[i].rgba, `第 ${i} 格像素不一致`);
  }
});

test("超過 4096 個 LZW 代碼的大圖能正確重置字典並還原全部像素", () => {
  const width = 200;
  const height = 200;
  // 產生 120 個精確顏色與高亂度圖樣，確保字典填滿超過 4096 次並觸發多次 clearCode 重置。
  const palette = [];
  for (let i = 0; i < 120; i++) {
    palette.push([(i * 53) % 256, (i * 97 + 40) % 256, (i * 151 + 80) % 256]);
  }

  const rgba = new Uint8Array(width * height * 4);
  let seed = 0x12345678;
  for (let p = 0; p < width * height; p++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const c = palette[seed % palette.length];
    const i = p * 4;
    rgba[i] = c[0];
    rgba[i + 1] = c[1];
    rgba[i + 2] = c[2];
    rgba[i + 3] = 255;
  }

  const gif = encodeGif([{ rgba, delay: 10 }], { width, height, maxColors: 256 });
  const decoded = decodeGif(gif);

  assert.ok(decoded.clearResetCount >= 3, `預期多次超過 4096 代碼重置，實際 ${decoded.clearResetCount}`);
  assert.deepEqual(decoded.frames[0].rgba, rgba);
});

test("LZW 在 2 色最小位元寬度與精準邊界長度都能正確解碼", () => {
  // 測試 2 色圖（minCodeSize = 2）以及多個會剛好碰到 2^k 代碼邊界的長度
  for (const len of [1, 2, 16, 255, 256, 600, 1500]) {
    const rgba = new Uint8Array(len * 4);
    for (let i = 0; i < len; i++) {
      const bit = ((i * 7 + (i >> 2)) & 1);
      const v = bit ? 64 : 246;
      rgba[i * 4] = v;
      rgba[i * 4 + 1] = v;
      rgba[i * 4 + 2] = v;
      rgba[i * 4 + 3] = 255;
    }
    const gif = encodeGif([{ rgba, delay: 5 }], { width: len, height: 1, maxColors: 2 });
    const decoded = decodeGif(gif);
    assert.deepEqual(decoded.frames[0].rgba, rgba, `長度 ${len} 還原錯誤`);
  }
  assert.ok(lzwEncode(new Uint8Array([0, 1, 0, 1]), 2).length > 2);
});

test("多色量化時品牌色不偏色", () => {
  const width = 120;
  const height = 120;
  const frames = [];
  for (let f = 0; f < 6; f++) {
    const rgba = new Uint8Array(width * height * 4);
    // 鋪滿平滑漸層（超過 10000 種顏色，強制啟用 256 色量化）
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        rgba[i] = Math.round((x / width) * 255);
        rgba[i + 1] = Math.round((y / height) * 255);
        rgba[i + 2] = Math.round(((x + y + f * 15) % 255));
        rgba[i + 3] = 255;
      }
    }
    // 疊上四塊品牌色色塊
    paintRect(rgba, width, 5, 5, 24, 24, [64, 194, 194]);    // 青
    paintRect(rgba, width, 35, 5, 24, 24, [227, 80, 151]);   // 粉紅
    paintRect(rgba, width, 65, 5, 24, 24, [65, 65, 65]);     // 炭灰
    paintRect(rgba, width, 95, 5, 20, 24, [246, 248, 247]);  // 霧白
    frames.push({ rgba, delay: 7 });
  }

  const gif = encodeGif(frames, { width, height, maxColors: 256, preserveColors: BRAND_ANCHOR_COLORS });
  const decoded = decodeGif(gif);

  const samplePoints = [
    { x: 15, y: 15, expected: [64, 194, 194], name: "青" },
    { x: 45, y: 15, expected: [227, 80, 151], name: "粉紅" },
    { x: 75, y: 15, expected: [65, 65, 65], name: "炭灰" },
    { x: 105, y: 15, expected: [246, 248, 247], name: "霧白" },
  ];

  const out = decoded.frames[0].rgba;
  for (const pt of samplePoints) {
    const idx = (pt.y * width + pt.x) * 4;
    for (let c = 0; c < 3; c++) {
      assert.ok(Math.abs(out[idx + c] - pt.expected[c]) <= 2, `品牌色 ${pt.name} 偏色過大`);
    }
  }
});

test("30 格 480×480 動畫 GIF 檔案小於 5 MB 且總時長為 2 秒", () => {
  const width = 480;
  const height = 480;
  const frames = [];

  for (let f = 0; f < 30; f++) {
    const rgba = new Uint8Array(width * height * 4);
    // 霧白底 + 移動中的品牌色塗鴉方塊
    for (let p = 0; p < width * height; p++) {
      const i = p * 4;
      rgba[i] = 246;
      rgba[i + 1] = 248;
      rgba[i + 2] = 247;
      rgba[i + 3] = 255;
    }
    const cx = Math.round(140 + Math.sin((f / 30) * Math.PI * 2) * 80);
    const cy = Math.round(140 + Math.cos((f / 30) * Math.PI * 2) * 60);
    paintRect(rgba, width, cx, cy, 160, 160, [64, 194, 194]);
    paintRect(rgba, width, cx + 30, cy + 30, 100, 100, [227, 80, 151]);
    frames.push({ rgba, delay: f % 3 === 2 ? 6 : 7 });
  }

  const gif = encodeGif(frames, { width, height, preserveColors: BRAND_ANCHOR_COLORS });
  assert.ok(gif.byteLength < 5 * 1024 * 1024, `GIF 超過 5MB：${gif.byteLength}`);

  const decoded = decodeGif(gif);
  assert.equal(decoded.frames.length, 30);
  const totalCs = decoded.frames.reduce((sum, f) => sum + f.delay, 0);
  assert.equal(totalCs, 200);
});

test("非同步編碼回報進度、結果一致，且可中途取消", async () => {
  const width = 32;
  const height = 32;
  const frames = [
    makeSolidFrame(width, height, [64, 194, 194], 7),
    makeSolidFrame(width, height, [227, 80, 151], 7),
    makeSolidFrame(width, height, [65, 65, 65], 6),
  ];

  const progress = [];
  const asyncBytes = await encodeGifAsync(frames, {
    width,
    height,
    onProgress: (p) => progress.push(p),
  });
  const syncBytes = encodeGif(frames, { width, height });

  assert.deepEqual(asyncBytes, syncBytes);
  assert.ok(progress.length >= 4 && progress[progress.length - 1] === 1);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    encodeGifAsync(frames, { width, height, signal: controller.signal }),
    { name: "AbortError" }
  );
});

test("非同步編碼在最後一格時取消會立即中斷並丟出 AbortError", async () => {
  const width = 32;
  const height = 32;
  const frames = [
    makeSolidFrame(width, height, [64, 194, 194], 7),
    makeSolidFrame(width, height, [227, 80, 151], 7),
    makeSolidFrame(width, height, [65, 65, 65], 6),
  ];

  const controller = new AbortController();
  await assert.rejects(
    encodeGifAsync(frames, {
      width,
      height,
      signal: controller.signal,
      onProgress(p) {
        if (p >= 1) controller.abort();
      },
    }),
    { name: "AbortError" }
  );
});

test("降低色數重編可縮小高細節動畫 GIF 檔案並維持正確解碼", () => {
  const width = 120;
  const height = 120;
  const frames = [];
  for (let f = 0; f < 8; f++) {
    const rgba = new Uint8Array(width * height * 4);
    let seed = (f + 1) * 0x9e3779b1;
    for (let p = 0; p < width * height; p++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const i = p * 4;
      rgba[i] = (seed >>> 16) & 0xff;
      rgba[i + 1] = (seed >>> 8) & 0xff;
      rgba[i + 2] = seed & 0xff;
      rgba[i + 3] = 255;
    }
    paintRect(rgba, width, 4, 4, 20, 20, [64, 194, 194]);
    frames.push({ rgba, delay: 7 });
  }

  const full = encodeGif(frames, { width, height, maxColors: 256, preserveColors: BRAND_ANCHOR_COLORS });
  const reduced = encodeGif(frames, { width, height, maxColors: 64, preserveColors: BRAND_ANCHOR_COLORS });

  assert.ok(reduced.byteLength < full.byteLength, `64 色（${reduced.byteLength}）應小於 256 色（${full.byteLength}）`);
  const decoded = decodeGif(reduced);
  assert.equal(decoded.frames.length, frames.length);
  const idx = (10 * width + 10) * 4;
  assert.ok(Math.abs(decoded.frames[0].rgba[idx] - 64) <= 2);
  assert.ok(Math.abs(decoded.frames[0].rgba[idx + 1] - 194) <= 2);
  assert.ok(Math.abs(decoded.frames[0].rgba[idx + 2] - 194) <= 2);
});
