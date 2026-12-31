// 在 Node.js 模擬瀏覽器，測試 gif-export.js 的取消與備援、image-decode.js 的縮圖和 page-history.js 的返回流程。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_GIF_BYTES, REDUCED_MAX_COLORS, runGifExportPipeline } from "../gif-export.js";
import { computeBitmapResizePlan, decodeImageWithResize, parseImageHeader } from "../image-decode.js";
import { createPageHistory } from "../page-history.js";
import {
  SNACK_ASSET_PATH,
  SNACK_MIN_SIDE,
  SNACK_READY_MESSAGE,
  computeSnackCanvasSize,
  loadSnackArtwork,
  recordSnackTap,
} from "../app.js";

// 目錄｜模擬畫格、檔頭與瀏覽紀錄 → 取消與備援 → 減色 → 照片方向 → 返回鍵
function makeFakeFrames(count = 4, byteLen = 64) {
  return Array.from({ length: count }, (_, i) => ({
    rgba: new Uint8ClampedArray(byteLen),
    delay: i % 3 === 2 ? 6 : 7,
  }));
}

// 真的轉移緩衝區，讓原本的畫格無法再讀取，模擬資料已交給 Worker 的情況。
function detachFrames(frames) {
  for (const f of frames) {
    if (f.rgba.buffer.byteLength > 0) {
      structuredClone(f.rgba.buffer, { transfer: [f.rgba.buffer] });
    }
  }
}

// PNG 和 JPEG 都只組出讀取尺寸與方向所需的檔頭，測試不需要完整照片。
function makePngHeader(width, height) {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13, false);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

function makeJpegWithExif(width, height, orientation) {
  // SOI + APP1(Exif little-endian TIFF with Orientation tag) + SOF0
  const buf = new Uint8Array(64);
  const view = new DataView(buf.buffer);
  let p = 0;
  // SOI
  buf[p++] = 0xff;
  buf[p++] = 0xd8;
  // APP1
  buf[p++] = 0xff;
  buf[p++] = 0xe1;
  const app1LenPos = p;
  p += 2;
  // "Exif\0\0"
  buf.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], p);
  p += 6;
  const tiffStart = p;
  buf.set([0x49, 0x49], p); // II (little-endian)
  p += 2;
  view.setUint16(p, 42, true);
  p += 2;
  view.setUint32(p, 8, true); // IFD0 offset
  p += 4;
  // IFD0: 1 entry
  view.setUint16(p, 1, true);
  p += 2;
  view.setUint16(p, 0x0112, true); // Orientation tag
  p += 2;
  view.setUint16(p, 3, true); // SHORT
  p += 2;
  view.setUint32(p, 1, true); // count
  p += 4;
  view.setUint16(p, orientation, true);
  p += 4;
  view.setUint32(p, 0, true); // next IFD
  p += 4;
  view.setUint16(app1LenPos, p - app1LenPos, false);

  // SOF0
  buf[p++] = 0xff;
  buf[p++] = 0xc0;
  view.setUint16(p, 11, false);
  p += 2;
  buf[p++] = 8; // precision
  view.setUint16(p, height, false);
  p += 2;
  view.setUint16(p, width, false);
  p += 2;
  buf[p++] = 3; // components
  return buf.slice(0, p + 3);
}

function makeFakeFile(bytes) {
  return {
    slice(start = 0, end = bytes.length) {
      const part = bytes.slice(start, end);
      return {
        async arrayBuffer() {
          return part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength);
        },
      };
    },
  };
}

// 用陣列模擬瀏覽紀錄。這裡前進或後退會立刻觸發 popstate，測試可直接檢查目前頁面。
function createMockHistoryEnv() {
  const stack = [{ state: null }];
  let idx = 0;
  const listeners = new Map();

  const emitPopState = () => {
    const fn = listeners.get("popstate");
    fn?.({ state: stack[idx].state });
  };

  const historyObj = {
    get length() { return stack.length; },
    get state() { return stack[idx].state; },
    replaceState(state) {
      stack[idx] = { state };
    },
    pushState(state) {
      stack.splice(idx + 1);
      stack.push({ state });
      idx = stack.length - 1;
    },
    back() {
      if (idx > 0) {
        idx -= 1;
        emitPopState();
      }
    },
    forward() {
      if (idx < stack.length - 1) {
        idx += 1;
        emitPopState();
      }
    },
    go(delta) {
      const next = idx + delta;
      if (next >= 0 && next < stack.length) {
        idx = next;
        emitPopState();
      }
    },
  };

  const win = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };

  return { historyObj, win, getStack: () => stack.map((e) => e.state), getIndex: () => idx };
}

test("最後一格產生完畢瞬間取消，不會啟動 Worker 且丟出 AbortError", async () => {
  const controller = new AbortController();
  let workerCalls = 0;
  let fallbackCalls = 0;

  await assert.rejects(
    runGifExportPipeline({
      signal: controller.signal,
      async captureFrames(signal, onProgress) {
        const frames = [];
        for (let i = 0; i < 30; i++) {
          if (signal.aborted) {
            const err = new Error("aborted");
            err.name = "AbortError";
            throw err;
          }
          frames.push({ rgba: new Uint8ClampedArray(16), delay: 7 });
          onProgress((i + 1) / 30);
          // 模擬第 30 格讓出主執行緒時使用者剛好按取消
          if (i === 29) {
            await new Promise((r) => setTimeout(r, 0));
            controller.abort();
          }
        }
        return frames;
      },
      async encodeWorker() {
        workerCalls++;
        return new Uint8Array(100);
      },
      async encodeFallback() {
        fallbackCalls++;
        return new Uint8Array(100);
      },
    }),
    { name: "AbortError" }
  );

  assert.equal(workerCalls, 0, "最後一格取消後不可再建立 Worker");
  assert.equal(fallbackCalls, 0, "最後一格取消後不可進入備援編碼");
});

test("Worker 回傳完成瞬間剛好取消，依然會丟出 AbortError 不會卡住", async () => {
  const controller = new AbortController();
  await assert.rejects(
    runGifExportPipeline({
      signal: controller.signal,
      async captureFrames() {
        return makeFakeFrames(2);
      },
      async encodeWorker() {
        controller.abort();
        return new Uint8Array(32);
      },
      async encodeFallback() {
        throw new Error("不應進入備援");
      },
    }),
    { name: "AbortError" }
  );
});

test("直接轉移畫格 buffer；Worker 轉移後失敗才重新產生畫格走備援", async () => {
  let captureCount = 0;
  let fallbackReceivedValid = false;

  const result = await runGifExportPipeline({
    signal: new AbortController().signal,
    async captureFrames() {
      captureCount++;
      return makeFakeFrames(3, 32);
    },
    async encodeWorker(frames) {
      // 模擬轉移後原 buffer 被分離，接著 Worker 失敗
      detachFrames(frames);
      assert.equal(frames[0].rgba.buffer.byteLength, 0);
      throw new Error("WORKER_FAILED");
    },
    async encodeFallback(frames) {
      fallbackReceivedValid = frames.every((f) => f.rgba.buffer.byteLength === 32);
      return new Uint8Array([71, 73, 70]);
    },
  });

  assert.equal(captureCount, 2, "Worker 轉移後失敗應重新產生一次畫格");
  assert.equal(fallbackReceivedValid, true, "備援編碼應拿到未分離的有效畫格");
  assert.deepEqual(result, new Uint8Array([71, 73, 70]));

  // 若 Worker 啟動前就不支援（未轉移），則不需重複產生畫格
  let noWorkerCaptures = 0;
  await runGifExportPipeline({
    signal: new AbortController().signal,
    async captureFrames() {
      noWorkerCaptures++;
      return makeFakeFrames(2, 16);
    },
    async encodeWorker() {
      throw new Error("NO_WORKER");
    },
    async encodeFallback(frames) {
      assert.equal(frames[0].rgba.buffer.byteLength, 16);
      return new Uint8Array([1, 2, 3]);
    },
  });
  assert.equal(noWorkerCaptures, 1, "未轉移就失敗時應沿用現有畫格");
});

test("成品超過 5 MB 時自動減少色數重做一次", async () => {
  const seenMaxColors = [];
  const stages = [];

  const result = await runGifExportPipeline({
    signal: new AbortController().signal,
    maxBytes: MAX_GIF_BYTES,
    async captureFrames() {
      return makeFakeFrames(2, 16);
    },
    async encodeWorker(frames, { maxColors }) {
      seenMaxColors.push(maxColors);
      detachFrames(frames);
      if (maxColors === 256) {
        return new Uint8Array(MAX_GIF_BYTES + 128);
      }
      return new Uint8Array(2 * 1024 * 1024);
    },
    async encodeFallback() {
      throw new Error("不應進備援");
    },
    onStage(stage) {
      stages.push(stage);
    },
  });

  assert.deepEqual(seenMaxColors, [256, REDUCED_MAX_COLORS]);
  assert.equal(result.byteLength, 2 * 1024 * 1024);
  assert.ok(stages.includes("retrying"));
});

test("大照片解碼前依比例與 EXIF 方向計算 resize 選項，不支援或異常時走原做法", async () => {
  // PNG 橫圖 4000×3000 -> resizeWidth: 1024
  const pngInfo = parseImageHeader(makePngHeader(4000, 3000));
  assert.deepEqual(pngInfo, { width: 4000, height: 3000, orientation: 1 });
  const pngPlan = computeBitmapResizePlan(pngInfo, 1024);
  assert.equal(pngPlan.resized, true);
  assert.equal(pngPlan.options.resizeWidth, 1024);
  assert.equal(pngPlan.options.resizeHeight, undefined);

  // JPEG 4032×3024 但 EXIF orientation=6（直圖 3024×4032）-> resizeHeight: 1024
  const jpgBytes = makeJpegWithExif(4032, 3024, 6);
  const jpgInfo = parseImageHeader(jpgBytes);
  assert.deepEqual(jpgInfo, { width: 4032, height: 3024, orientation: 6 });
  const jpgPlan = computeBitmapResizePlan(jpgInfo, 1024);
  assert.equal(jpgPlan.resized, true);
  assert.equal(jpgPlan.orientedW, 3024);
  assert.equal(jpgPlan.orientedH, 4032);
  assert.equal(jpgPlan.options.resizeHeight, 1024);
  assert.equal(jpgPlan.options.resizeWidth, undefined);

  // 小圖不應放大
  const smallPlan = computeBitmapResizePlan({ width: 800, height: 600, orientation: 1 }, 1024);
  assert.equal(smallPlan.resized, false);
  assert.equal(smallPlan.options.resizeWidth, undefined);
  assert.equal(smallPlan.options.resizeHeight, undefined);

  // 正常支援 resize 的瀏覽器：應直接回傳縮圖後的 bitmap
  const calls = [];
  const bitmap = await decodeImageWithResize(makeFakeFile(jpgBytes), {
    maxSide: 1024,
    async createBitmap(_file, opts) {
      calls.push(opts);
      return { width: 768, height: 1024, closed: false, close() { this.closed = true; } };
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].resizeHeight, 1024);
  assert.equal(bitmap.width, 768);
  assert.equal(bitmap.height, 1024);

  // 若瀏覽器帶 resize 選項回傳比例錯誤（例如忽略方向），應關閉並退回原做法
  let wrongClosed = false;
  const fallbackCalls = [];
  const safeBitmap = await decodeImageWithResize(makeFakeFile(jpgBytes), {
    maxSide: 1024,
    async createBitmap(_file, opts) {
      fallbackCalls.push(opts);
      if (opts.resizeHeight) {
        return { width: 1024, height: 768, close() { wrongClosed = true; } };
      }
      return { width: 3024, height: 4032, close() {} };
    },
  });
  assert.equal(wrongClosed, true, "比例異常的縮圖 bitmap 應釋放");
  assert.equal(fallbackCalls.length, 2);
  assert.equal(fallbackCalls[1].resizeHeight, undefined);
  assert.equal(safeBitmap.width, 3024);
  assert.equal(safeBitmap.height, 4032);

  // 若完全不支援 createImageBitmap，應退回 loadImageFallback
  const imgFallback = await decodeImageWithResize(makeFakeFile(jpgBytes), {
    maxSide: 1024,
    createBitmap: null,
    async loadImageFallback() {
      return { naturalWidth: 3024, naturalHeight: 4032 };
    },
  });
  assert.equal(imgFallback.naturalWidth, 3024);
});

test("History API 讓系統返回與站內返回一致，且不會多疊紀錄", () => {
  const { historyObj, win, getStack, getIndex } = createMockHistoryEnv();
  const shown = [];
  let hasArtwork = false;
  let hasResult = false;

  const nav = createPageHistory({
    historyObj,
    win,
    onShowPage(next) {
      shown.push(next);
      if (next !== "result") hasResult = false;
    },
    resolvePage(requested) {
      if (requested === "result") {
        if (hasResult) return "result";
        return hasArtwork ? "animate" : "home";
      }
      if (requested === "animate" && !hasArtwork) return "home";
      return requested;
    },
  });

  // 首頁 -> 畫圖 -> 動起來 -> 完成
  assert.equal(nav.getDepth(), 0);
  nav.push("draw");
  hasArtwork = true;
  nav.push("animate");
  hasResult = true;
  nav.push("result");

  assert.equal(nav.getDepth(), 3);
  assert.equal(getStack().length, 4);
  assert.deepEqual(
    getStack().map((s) => s.doodleMotionPage),
    ["home", "draw", "animate", "result"]
  );

  // 站內「再改一下」與系統返回一致：退一步回動起來，不額外疊紀錄
  nav.back("animate");
  assert.equal(nav.getPage(), "animate");
  assert.equal(nav.getDepth(), 2);
  assert.equal(getIndex(), 2);

  // 瀏覽器「下一頁」回到已釋放的完成頁，應自動退回動起來不重疊
  historyObj.forward();
  assert.equal(nav.getPage(), "animate");
  assert.equal(getIndex(), 2);

  // 系統返回鍵再退兩步：動起來 -> 畫圖 -> 首頁
  historyObj.back();
  assert.equal(nav.getPage(), "draw");
  assert.equal(nav.getDepth(), 1);
  historyObj.back();
  assert.equal(nav.getPage(), "home");
  assert.equal(nav.getDepth(), 0);

  // 從完成頁按「重新開始」直接跳回首頁，不留下多餘步驟深度
  nav.push("draw");
  hasArtwork = true;
  nav.push("animate");
  hasResult = true;
  nav.push("result");
  assert.equal(nav.getDepth(), 3);

  hasArtwork = false;
  hasResult = false;
  nav.resetToHome("#start-draw");
  assert.equal(nav.getPage(), "home");
  assert.equal(nav.getDepth(), 0);
  assert.equal(getIndex(), 0);

  nav.destroy();
  assert.ok(shown.length > 0);
});

test("乖乖彩蛋連點計數：3 秒內連點 5 下才觸發並重設，不改動原陣列", () => {
  let taps = [];
  for (const t of [100, 600, 1200, 1800]) {
    const prev = taps;
    const res = recordSnackTap(taps, t);
    assert.equal(res.triggered, false);
    assert.equal(prev.length, res.taps.length - 1, "不可改動原陣列");
    taps = res.taps;
  }
  // 剛好第 5 下在 3000 ms 邊界內（3100 - 100 = 3000）會觸發並清空計數
  const fifth = recordSnackTap(taps, 3100);
  assert.equal(fifth.triggered, true);
  assert.deepEqual(fifth.taps, []);

  // 觸發後再點一下不會立刻重觸發
  const after = recordSnackTap(fifth.taps, 3200);
  assert.equal(after.triggered, false);
  assert.deepEqual(after.taps, [3200]);

  // 超過 3000 ms 的舊點擊會過期（3001 - 0 > 3000），滑動視窗再補一下即可觸發
  let win = [];
  for (const t of [0, 2200, 2400, 2600]) {
    win = recordSnackTap(win, t).taps;
  }
  const expired = recordSnackTap(win, 3001);
  assert.equal(expired.triggered, false);
  assert.deepEqual(expired.taps, [2200, 2400, 2600, 3001]);

  const triggered = recordSnackTap(expired.taps, 3200);
  assert.equal(triggered.triggered, true);
  assert.deepEqual(triggered.taps, []);

  // 非有限時間不觸發也不會弄壞陣列
  const bad = recordSnackTap([1000], Number.NaN);
  assert.equal(bad.triggered, false);
  assert.deepEqual(bad.taps, [1000]);
});

test("乖乖彩蛋尺寸換算與 Image() 繪製：長邊至少 512 px、保留透明底、不加照片白邊", async () => {
  assert.equal(SNACK_READY_MESSAGE, "乖乖來了，手機要乖喔！");

  // 168×208 放大後維持原比例且長邊 >= 512
  const normal = computeSnackCanvasSize(168, 208);
  assert.ok(Math.max(normal.width, normal.height) >= SNACK_MIN_SIDE);
  assert.ok(Math.max(normal.width, normal.height) <= 1024);
  assert.ok(Math.abs(normal.width / normal.height - 168 / 208) < 1e-9);

  // 部分瀏覽器讀無 width/height 的 SVG 時 naturalWidth 為 0，應退回預設比例並達 512 px 以上
  const fallback = computeSnackCanvasSize(0, 0);
  assert.deepEqual(fallback, normal);

  // 已足夠大不放大，過大則縮到上限
  assert.deepEqual(computeSnackCanvasSize(600, 800), { width: 600, height: 800 });
  assert.deepEqual(computeSnackCanvasSize(2048, 1024), { width: 1024, height: 512 });

  // 模擬 Image() 與 canvas，驗證不走 fetch、長邊 >= 512、且透過真實 prepareArtwork 不加照片圓角白邊
  let loadedSrc = "";
  let drawnRect = null;
  const makeMockCanvas = () => ({
    width: 0,
    height: 0,
    getContext() {
      return {
        imageSmoothingQuality: "high",
        drawImage(_img, x, y, w, h) {
          if (w && h && !drawnRect) drawnRect = { x, y, w, h };
        },
        getImageData(_x, _y, w, h) {
          // 刻意塞滿不透明像素，確認即便整張不透明也不會被加上照片圓角白邊。
          const data = new Uint8ClampedArray(w * h * 4);
          for (let i = 0; i < data.length; i += 4) {
            data[i] = 69;
            data[i + 1] = 198;
            data[i + 2] = 75;
            data[i + 3] = 255;
          }
          return { data };
        },
      };
    },
  });

  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, "canvas");
      return makeMockCanvas();
    },
  };
  try {
    const art = await loadSnackArtwork({
      createImage() {
        const el = {
          width: 0,
          height: 0,
          naturalWidth: 168,
          naturalHeight: 208,
          onload: null,
          onerror: null,
          set src(value) {
            loadedSrc = value;
            queueMicrotask(() => el.onload?.());
          },
        };
        return el;
      },
      createCanvas: makeMockCanvas,
    });
    assert.equal(loadedSrc, SNACK_ASSET_PATH);
    assert.ok(art);
    assert.equal(art.isSticker, false, "零食包是貼紙，不可再加照片的圓角白邊");
    assert.ok(Math.max(art.width, art.height) >= SNACK_MIN_SIDE, "長邊至少 512 px");
    assert.deepEqual(drawnRect, { x: 0, y: 0, w: normal.width, h: normal.height });

    // 載入失敗時應拋出錯誤，交給錯誤處理顯示提示
    await assert.rejects(
      loadSnackArtwork({
        createImage() {
          const el = {
            onload: null,
            onerror: null,
            set src(_value) {
              queueMicrotask(() => el.onerror?.());
            },
          };
          return el;
        },
        createCanvas: makeMockCanvas,
      })
    );
  } finally {
    globalThis.document = prevDoc;
  }
});
