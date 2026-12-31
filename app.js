import { MOTIONS } from "./motions.js";
import {
  BACKGROUNDS,
  BRAND_ANCHOR_COLORS,
  FORMATS,
  loadSceneAssets,
  prepareArtwork,
  renderScene,
} from "./scene.js";
import { BRUSH_SIZES, DRAW_COLORS, createDrawingPad } from "./draw.js";
import { encodeGifAsync } from "./gif.js";

export const GIF_FRAME_COUNT = 30;
export const GIF_LOOP_MS = 2000;
export const MAX_GIF_BYTES = 5 * 1024 * 1024;
export const REDUCED_MAX_COLORS = 64;
export const MAX_IMAGE_SIDE = 1024;

// 30 格依 [7, 7, 6] 百分之一秒交替，總長正好 200 cs（2.00 秒，15 fps）。
const frameDelayCs = (i) => (i % 3 === 2 ? 6 : 7);

function createAbortError() {
  const err = new Error("已取消製作 GIF");
  err.name = "AbortError";
  return err;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw createAbortError();
}

// --- 大圖解碼前讀取圖片尺寸與 EXIF 方向（不完整解碼像素） ---
function readAscii(bytes, start, length) {
  if (start < 0 || start + length > bytes.length) return "";
  let out = "";
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(bytes[start + i]);
  }
  return out;
}

function parseTiffOrientation(bytes, view, tiffStart, limitEnd) {
  if (tiffStart + 8 > limitEnd) return 1;
  const b0 = bytes[tiffStart];
  const b1 = bytes[tiffStart + 1];
  let little;
  if (b0 === 0x49 && b1 === 0x49) {
    little = true;
  } else if (b0 === 0x4d && b1 === 0x4d) {
    little = false;
  } else {
    return 1;
  }
  if (view.getUint16(tiffStart + 2, little) !== 42) return 1;
  const ifdOffset = view.getUint32(tiffStart + 4, little);
  const ifdPos = tiffStart + ifdOffset;
  if (ifdPos + 2 > limitEnd) return 1;

  const entryCount = view.getUint16(ifdPos, little);
  for (let i = 0; i < entryCount; i++) {
    const entryPos = ifdPos + 2 + i * 12;
    if (entryPos + 12 > limitEnd) break;
    if (view.getUint16(entryPos, little) === 0x0112) {
      const value = view.getUint16(entryPos + 8, little);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

/** 從檔案前段位元組讀取 PNG、JPEG、WebP、GIF 的原始尺寸與 EXIF 方向。 */
export function parseImageHeader(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 10) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // PNG
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a &&
    readAscii(bytes, 12, 4) === "IHDR"
  ) {
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    return width > 0 && height > 0 ? { width, height, orientation: 1 } : null;
  }

  // GIF
  const gifSig = readAscii(bytes, 0, 6);
  if (gifSig === "GIF87a" || gifSig === "GIF89a") {
    const width = view.getUint16(6, true);
    const height = view.getUint16(8, true);
    return width > 0 && height > 0 ? { width, height, orientation: 1 } : null;
  }

  // WebP
  if (
    bytes.length >= 30 &&
    readAscii(bytes, 0, 4) === "RIFF" &&
    readAscii(bytes, 8, 4) === "WEBP"
  ) {
    const chunk = readAscii(bytes, 12, 4);
    if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = view.getUint16(26, true) & 0x3fff;
      const height = view.getUint16(28, true) & 0x3fff;
      return width > 0 && height > 0 ? { width, height, orientation: 1 } : null;
    }
    if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      return width > 0 && height > 0 ? { width, height, orientation: 1 } : null;
    }
    if (chunk === "VP8X") {
      const flags = bytes[20];
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      if (width <= 0 || height <= 0) return null;
      let orientation = 1;
      // 若 WebP 帶有 EXIF 區塊，嘗試讀取方向；若超過前段緩衝區則回退原解碼方式。
      if ((flags & 0x08) !== 0) {
        let pos = 12;
        let foundExif = false;
        while (pos + 8 <= bytes.length) {
          const id = readAscii(bytes, pos, 4);
          const size = view.getUint32(pos + 4, true);
          const dataStart = pos + 8;
          const dataEnd = dataStart + size;
          if (id === "EXIF") {
            if (dataEnd > bytes.length) return null;
            const tiffStart =
              readAscii(bytes, dataStart, 6) === "Exif\0\0" ? dataStart + 6 : dataStart;
            orientation = parseTiffOrientation(bytes, view, tiffStart, dataEnd);
            foundExif = true;
            break;
          }
          pos = dataEnd + (size & 1);
        }
        if (!foundExif) return null;
      }
      return { width, height, orientation };
    }
    return null;
  }

  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let pos = 2;
    let width = 0;
    let height = 0;
    let orientation = 1;

    while (pos + 1 < bytes.length) {
      if (bytes[pos] !== 0xff) break;
      while (pos < bytes.length && bytes[pos] === 0xff) pos++;
      if (pos >= bytes.length) break;

      const marker = bytes[pos++];
      if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;

      if (pos + 2 > bytes.length) break;
      const segLen = view.getUint16(pos, false);
      const segEnd = pos + segLen;
      if (segLen < 2 || segEnd > bytes.length) break;

      if (marker === 0xe1 && orientation === 1 && readAscii(bytes, pos + 2, 6) === "Exif\0\0") {
        orientation = parseTiffOrientation(bytes, view, pos + 8, segEnd);
      } else if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc &&
        segLen >= 7
      ) {
        height = view.getUint16(pos + 3, false);
        width = view.getUint16(pos + 5, false);
      }

      pos = segEnd;
    }

    return width > 0 && height > 0 ? { width, height, orientation } : null;
  }

  return null;
}

/** 依圖片尺寸與 EXIF 方向產生 createImageBitmap 的縮圖選項（只縮長邊、不放大）。 */
export function computeBitmapResizePlan(info, maxSide = MAX_IMAGE_SIDE) {
  if (!info || !info.width || !info.height) return null;
  const swapped = info.orientation >= 5 && info.orientation <= 8;
  const orientedW = swapped ? info.height : info.width;
  const orientedH = swapped ? info.width : info.height;

  if (Math.max(orientedW, orientedH) <= maxSide) {
    return {
      options: { imageOrientation: "from-image" },
      orientedW,
      orientedH,
      resized: false,
    };
  }

  // 只指定長邊，讓瀏覽器自動依原比例計算另一邊，避免旋轉時變形。
  const options = {
    imageOrientation: "from-image",
    resizeQuality: "high",
  };
  if (orientedW >= orientedH) {
    options.resizeWidth = maxSide;
  } else {
    options.resizeHeight = maxSide;
  }
  return { options, orientedW, orientedH, resized: true };
}

function isBitmapAspectValid(bitmap, expectedW, expectedH) {
  if (!bitmap || !bitmap.width || !bitmap.height) return false;
  const expectedRatio = expectedW / expectedH;
  const actualRatio = bitmap.width / bitmap.height;
  return Math.abs(actualRatio - expectedRatio) / expectedRatio <= 0.05;
}

/** 優先在解碼階段用 createImageBitmap resize 縮圖，不支援或比例異常時退回原做法。 */
export async function decodeImageWithResize(
  file,
  {
    maxSide = MAX_IMAGE_SIDE,
    createBitmap = typeof createImageBitmap === "function" ? createImageBitmap : null,
    loadImageFallback,
  } = {}
) {
  let plan = null;
  if (createBitmap && typeof file?.slice === "function") {
    try {
      const headerBuf = await file.slice(0, 262144).arrayBuffer();
      plan = computeBitmapResizePlan(parseImageHeader(headerBuf), maxSide);
    } catch {
      plan = null;
    }
  }

  if (createBitmap && plan?.resized) {
    let resizedBitmap = null;
    try {
      resizedBitmap = await createBitmap(file, plan.options);
      if (isBitmapAspectValid(resizedBitmap, plan.orientedW, plan.orientedH)) {
        return resizedBitmap;
      }
      resizedBitmap?.close?.();
    } catch {
      resizedBitmap?.close?.();
    }
  }

  if (createBitmap) {
    try {
      return await createBitmap(file, { imageOrientation: "from-image" });
    } catch {
      // 瀏覽器不支援 createImageBitmap 或選項時退回 Image 解碼。
    }
  }

  if (typeof loadImageFallback === "function") {
    return await loadImageFallback(file);
  }
  throw new Error("無法解碼圖片");
}

// --- GIF 產生管線（支援取消、零複製轉移與 >5 MB 自動減色重做一次） ---
function hasDetachedFrames(frames) {
  if (!Array.isArray(frames) || frames.length === 0) return true;
  return frames.some((f) => !f?.rgba || f.rgba.buffer.byteLength === 0);
}

export async function runGifExportPipeline({
  captureFrames,
  encodeWorker,
  encodeFallback,
  signal,
  onStage,
  onProgress,
  maxBytes = MAX_GIF_BYTES,
  primaryColors = 256,
  reducedColors = REDUCED_MAX_COLORS,
}) {
  const encodePass = async (maxColors, existingFrames, isRetry) => {
    throwIfAborted(signal);
    let frames = existingFrames;

    if (hasDetachedFrames(frames)) {
      onStage?.(isRetry ? "retrying" : "capturing");
      frames = await captureFrames(signal, (p) => onProgress?.(p * 0.2));
    }
    throwIfAborted(signal);

    onStage?.(isRetry ? "retrying" : "encoding");
    let bytes;
    try {
      bytes = await encodeWorker(frames, {
        maxColors,
        signal,
        onProgress: (p) => onProgress?.(0.2 + p * 0.8),
      });
    } catch (workerErr) {
      if (workerErr?.name === "AbortError" || signal?.aborted) {
        throw createAbortError();
      }
      // Worker 轉移 buffer 後才失敗時，重新產生畫格再走主執行緒備援。
      if (hasDetachedFrames(frames)) {
        onStage?.("fallback-capturing");
        frames = await captureFrames(signal, (p) => onProgress?.(p * 0.2));
        throwIfAborted(signal);
      }
      onStage?.("fallback-encoding");
      bytes = await encodeFallback(frames, {
        maxColors,
        signal,
        onProgress: (p) => onProgress?.(0.2 + p * 0.8),
      });
    }

    throwIfAborted(signal);
    return { bytes, frames };
  };

  let { bytes, frames } = await encodePass(primaryColors, null, false);

  if (bytes.byteLength > maxBytes && reducedColors < primaryColors) {
    throwIfAborted(signal);
    const retry = await encodePass(reducedColors, frames, true);
    if (retry.bytes.byteLength < bytes.byteLength) {
      bytes = retry.bytes;
    }
  }

  throwIfAborted(signal);
  return bytes;
}

// --- 步驟歷史紀錄控制（系統返回鍵與站內返回鍵一致，不重疊堆疊紀錄） ---
export function createPageHistory({
  historyObj = globalThis.history,
  win = globalThis.window,
  onShowPage,
  resolvePage = (p) => p,
}) {
  const session = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let currentPage = "home";
  let depth = 0;
  let pendingBack = false;
  let pendingFocus = "";

  const safeReplace = (pageName, targetDepth) => {
    try {
      historyObj?.replaceState?.(
        { doodleMotionPage: pageName, depth: targetDepth, session },
        ""
      );
    } catch {
      // 忽略不支援 History API 的環境
    }
  };

  const safePush = (pageName, targetDepth) => {
    try {
      historyObj?.pushState?.(
        { doodleMotionPage: pageName, depth: targetDepth, session },
        ""
      );
      return true;
    } catch {
      return false;
    }
  };

  safeReplace("home", 0);

  const onPopState = (event) => {
    const prevDepth = depth;
    const state = event?.state;
    const fromSession = state?.session === session;
    const requested = fromSession && typeof state.doodleMotionPage === "string"
      ? state.doodleMotionPage
      : "home";
    const nextDepth =
      fromSession && Number.isInteger(state.depth) && state.depth >= 0
        ? state.depth
        : 0;

    pendingBack = false;
    const focusSelector = pendingFocus;
    pendingFocus = "";

    const resolved = resolvePage(requested);

    // 若使用者按瀏覽器「下一頁」進到已失效的頁面（如已清掉的成品或作品），退回原紀錄避免多疊頁。
    if (resolved !== requested && nextDepth > prevDepth && historyObj?.back) {
      pendingBack = true;
      historyObj.back();
      return;
    }

    depth = nextDepth;
    if (resolved !== requested) {
      safeReplace(resolved, depth);
    }

    if (resolved === currentPage && !focusSelector) {
      return;
    }

    currentPage = resolved;
    onShowPage(resolved, { focusSelector });
  };

  win?.addEventListener?.("popstate", onPopState);

  return {
    push(nextPage, options = {}) {
      pendingBack = false;
      pendingFocus = "";
      if (nextPage !== currentPage) {
        if (safePush(nextPage, depth + 1)) {
          depth += 1;
        }
        currentPage = nextPage;
      }
      onShowPage(nextPage, options);
    },
    back(fallbackPage, focusSelector = "") {
      if (depth > 0 && typeof historyObj?.back === "function") {
        if (pendingBack) return;
        pendingBack = true;
        pendingFocus = focusSelector;
        historyObj.back();
        return;
      }
      currentPage = fallbackPage;
      onShowPage(fallbackPage, { focusSelector });
    },
    resetToHome(focusSelector = "") {
      if (depth > 0 && typeof historyObj?.go === "function") {
        if (pendingBack) return;
        pendingBack = true;
        pendingFocus = focusSelector;
        historyObj.go(-depth);
        return;
      }
      depth = 0;
      currentPage = "home";
      safeReplace("home", 0);
      onShowPage("home", { focusSelector });
    },
    getDepth() {
      return depth;
    },
    getPage() {
      return currentPage;
    },
    destroy() {
      win?.removeEventListener?.("popstate", onPopState);
    },
  };
}

// --- 瀏覽器介面初始化 ---
function initApp() {
  const $ = (selector) => document.querySelector(selector);

  const main = $("main");
  const statusEl = $("[role=status]");
  const fileInput = $("#file-input");

  const drawCanvas = $("#draw-canvas");
  const previewCanvas = $("#preview-canvas");
  const previewCtx = previewCanvas.getContext("2d");
  const previewStage = $("#preview-stage");

  const resultGif = $("#result-gif");
  const resultMeta = $("#result-meta");
  const saveLink = $("#save-gif");
  const shareBtn = $("#share-gif");

  const progressBox = $("#encoding-box");
  const progressBar = $("#encoding-bar");
  const progressText = $("#encoding-text");
  const cancelEncodeBtn = $("#cancel-encode");
  const makeGifBtn = $("#make-gif");

  const clearConfirm = $("#clear-confirm");
  const playToggleBtn = $("#toggle-play");

  // LINE、Facebook、Instagram 內建瀏覽器不支援直接下載檔案，改提示長按或開外部瀏覽器。
  const inApp = /\bLine\/|FBA[NV]|Instagram/i.test(navigator.userAgent);
  const reducedMotionQuery = matchMedia("(prefers-reduced-motion: reduce)");

  let page = "home";
  let sourceType = null; // "draw" | "upload"
  let artwork = null;
  let sceneAssets = {};
  let assetsReady = false;

  let motionId = MOTIONS[0].id;
  let backgroundId = BACKGROUNDS[0].id;
  let format = FORMATS.post;
  let showMascots = false;
  let showWordmark = true;

  let rafId = 0;
  let animStartTime = 0;
  let previewPaused = reducedMotionQuery.matches;
  let pausedProgress = 0;

  let activeJob = null;
  let resultUrl = "";
  let shareFiles = null;
  let canShare = false;
  let revision = 0;

  function setStatus(message = "") {
    statusEl.textContent = message;
  }

  function showHomeHint() {
    if (!inApp || statusEl.textContent) return;
    if (!/\bLine\//i.test(navigator.userAgent)) {
      setStatus("想直接分享或下載 GIF，請用 Safari、Chrome 開啟。");
      return;
    }
    const link = document.createElement("a");
    const url = new URL(location.href);
    url.searchParams.set("openExternalBrowser", "1");
    link.href = url.href;
    link.textContent = "用瀏覽器開啟，才能直接分享和存 GIF";
    statusEl.replaceChildren(link);
  }

  function setAnimateControlsDisabled(disabled) {
    for (const el of document.querySelectorAll("#animate-view button:not(#cancel-encode)")) {
      el.disabled = disabled;
    }
  }

  function cleanupJob(job) {
    if (!job) return;
    if (job.worker) {
      job.worker.terminate();
      job.worker = null;
    }
    if (activeJob === job) {
      activeJob = null;
      progressBox.hidden = true;
      makeGifBtn.disabled = false;
      setAnimateControlsDisabled(false);
    }
  }

  function stopEncoding() {
    const job = activeJob;
    if (!job) return;
    job.controller.abort();
    cleanupJob(job);
  }

  function revokeResultUrl() {
    if (resultUrl) {
      URL.revokeObjectURL(resultUrl);
      resultUrl = "";
    }
    saveLink.removeAttribute("href");
    resultGif.removeAttribute("src");
    shareFiles = null;
    canShare = false;
  }

  function stopPreviewLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function defaultPausedT() {
    // 亂入動作在 t=0 時主角在畫面外，靜止預覽停在中央較清楚。
    return motionId === "intrude" ? 0.45 : 0;
  }

  function renderPreviewAt(t) {
    renderScene(previewCtx, {
      artwork,
      motion: motionId,
      t,
      background: backgroundId,
      format,
      showMascots,
      showWordmark,
      assets: sceneAssets,
    });
  }

  function updatePlayButton() {
    playToggleBtn.setAttribute("aria-pressed", String(!previewPaused));
    playToggleBtn.textContent = previewPaused ? "播放" : "暫停";
  }

  function startPreviewLoop() {
    stopPreviewLoop();
    if (page !== "animate" || !artwork) return;

    updatePlayButton();
    if (previewPaused || document.hidden) {
      renderPreviewAt(pausedProgress);
      return;
    }

    animStartTime = performance.now() - pausedProgress * GIF_LOOP_MS;
    const tick = (now) => {
      if (page !== "animate" || previewPaused || document.hidden) {
        rafId = 0;
        return;
      }
      const elapsed = (now - animStartTime) % GIF_LOOP_MS;
      pausedProgress = elapsed / GIF_LOOP_MS;
      renderPreviewAt(pausedProgress);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  function applyFormatToPreview() {
    previewCanvas.width = format.width;
    previewCanvas.height = format.height;
    previewStage.style.setProperty("--ratio", String(format.width / format.height));
    for (const btn of document.querySelectorAll("#formats button")) {
      btn.setAttribute("aria-pressed", String(btn.value === format.id));
    }
  }

  function setClearConfirmOpen(open) {
    clearConfirm.hidden = !open;
    $("#clear-btn").setAttribute("aria-expanded", String(open));
  }

  function showPage(next, { message = "", focusSelector = "" } = {}) {
    revision++;
    stopEncoding();
    stopPreviewLoop();
    setClearConfirmOpen(false);

    if (next !== "result") {
      revokeResultUrl();
    }

    page = next;
    main.dataset.page = next;
    main.classList.toggle("kit-stage", next === "home");

    $("#home-view").hidden = next !== "home";
    $("#draw-view").hidden = next !== "draw";
    $("#animate-view").hidden = next !== "animate";
    $("#result-view").hidden = next !== "result";

    setStatus(message);
    if (next === "home") {
      showHomeHint();
    } else if (next === "animate") {
      applyFormatToPreview();
      previewPaused = reducedMotionQuery.matches;
      pausedProgress = previewPaused ? defaultPausedT() : 0;
      startPreviewLoop();
    }

    if (focusSelector) {
      const target = $(focusSelector);
      target?.focus?.({ preventScroll: true });
    }
  }

  const pageHistory = createPageHistory({
    onShowPage: showPage,
    resolvePage(requested) {
      if (requested === "result") {
        if (resultUrl) return "result";
        return artwork ? "animate" : "home";
      }
      if (requested === "animate" && !artwork) {
        return sourceType === "draw" ? "draw" : "home";
      }
      return requested;
    },
  });

  // --- 畫圖板 ---
  const pad = createDrawingPad(drawCanvas, {
    onChange(state) {
      drawCanvas.parentElement.dataset.hasInk = String(state.hasInk);
      for (const btn of document.querySelectorAll("#palette button")) {
        const selected = state.tool === "draw" && btn.dataset.color === state.color;
        btn.setAttribute("aria-pressed", String(selected));
      }
      for (const btn of document.querySelectorAll("#sizes button")) {
        btn.setAttribute("aria-pressed", String(Number(btn.dataset.size) === state.size));
      }
      $("#eraser-btn").setAttribute("aria-pressed", String(state.tool === "erase"));
      $("#undo-btn").disabled = !state.canUndo;
      $("#clear-btn").disabled = !state.canUndo;
      $("#draw-next").disabled = !state.hasInk;
    },
  });

  function buildDrawControls() {
    const paletteEl = $("#palette");
    paletteEl.append(
      ...DRAW_COLORS.map(({ name, hex }, index) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "swatch";
        btn.dataset.color = hex;
        btn.style.setProperty("--swatch", hex);
        btn.setAttribute("aria-label", name);
        btn.setAttribute("aria-pressed", String(index === 0));
        btn.title = name;
        btn.onclick = () => pad.setColor(hex);
        return btn;
      })
    );

    const sizesEl = $("#sizes");
    sizesEl.append(
      ...BRUSH_SIZES.map(({ name, width }, index) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "kit-option size-btn";
        btn.dataset.size = String(width);
        btn.setAttribute("aria-pressed", String(index === 1));
        btn.setAttribute("aria-label", `筆刷${name}`);
        const dot = document.createElement("span");
        dot.className = "size-dot";
        dot.style.setProperty("--dot", `${Math.round(width * 0.45 + 4)}px`);
        btn.append(dot, name);
        btn.onclick = () => pad.setSize(width);
        return btn;
      })
    );
  }

  // --- 動作與背景控制 ---
  function buildAnimateControls() {
    const motionsEl = $("#motions");
    motionsEl.append(
      ...MOTIONS.map(({ id, name }, index) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "kit-option";
        btn.value = id;
        btn.textContent = name;
        btn.setAttribute("aria-pressed", String(index === 0));
        btn.onclick = () => {
          if (motionId === id) return;
          motionId = id;
          for (const el of motionsEl.children) {
            el.setAttribute("aria-pressed", String(el.value === id));
          }
          if (previewPaused) {
            pausedProgress = defaultPausedT();
            renderPreviewAt(pausedProgress);
          }
        };
        return btn;
      })
    );

    const bgEl = $("#backgrounds");
    bgEl.append(
      ...BACKGROUNDS.map(({ id, name, color }, index) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "kit-option bg-option";
        btn.value = id;
        btn.setAttribute("aria-pressed", String(index === 0));
        const chip = document.createElement("span");
        chip.className = `bg-chip is-${id}`;
        chip.style.setProperty("--bg-chip", color);
        btn.append(chip, name);
        btn.onclick = () => {
          if (backgroundId === id) return;
          backgroundId = id;
          for (const el of bgEl.children) {
            el.setAttribute("aria-pressed", String(el.value === id));
          }
          if (previewPaused) renderPreviewAt(pausedProgress);
        };
        return btn;
      })
    );
  }

  // --- 讀取使用者圖片 ---
  async function readImageFile(file) {
    let img;
    let url;
    try {
      img = await decodeImageWithResize(file, {
        maxSide: MAX_IMAGE_SIDE,
        loadImageFallback: async (f) => {
          const el = new Image();
          url = URL.createObjectURL(f);
          el.src = url;
          await el.decode();
          return el;
        },
      });
      return prepareArtwork(img, { isDrawing: false, maxSide: MAX_IMAGE_SIDE });
    } finally {
      img?.close?.();
      if (url) URL.revokeObjectURL(url);
    }
  }

  function setHomeBusy(busy) {
    $("#start-draw").disabled = busy;
    $("#start-upload").disabled = busy;
  }

  // --- 製作 GIF（優先 Web Worker，不支援時退回主執行緒分段讓出） ---
  function yieldFrame() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  async function captureFrames(signal, onCaptureProgress) {
    const offscreen = document.createElement("canvas");
    offscreen.width = format.width;
    offscreen.height = format.height;
    const octx = offscreen.getContext("2d", { willReadFrequently: true });

    const frames = [];
    for (let i = 0; i < GIF_FRAME_COUNT; i++) {
      throwIfAborted(signal);
      const t = i / GIF_FRAME_COUNT;
      renderScene(octx, {
        artwork,
        motion: motionId,
        t,
        background: backgroundId,
        format,
        showMascots,
        showWordmark,
        assets: sceneAssets,
      });
      const imgData = octx.getImageData(0, 0, format.width, format.height);
      frames.push({ rgba: imgData.data, delay: frameDelayCs(i) });
      onCaptureProgress((i + 1) / GIF_FRAME_COUNT);
      if (i % 5 === 4) {
        await yieldFrame();
        throwIfAborted(signal);
      }
    }
    throwIfAborted(signal);
    return frames;
  }

  function encodeInWorker(frames, width, height, { maxColors = 256, signal, onProgress, job } = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(createAbortError());
        return;
      }
      if (typeof Worker === "undefined") {
        reject(new Error("NO_WORKER"));
        return;
      }

      let worker;
      try {
        worker = new Worker("./gif-worker.js", { type: "module" });
      } catch {
        reject(new Error("NO_WORKER"));
        return;
      }

      let settled = false;
      if (job) job.worker = worker;

      const cleanup = () => {
        signal?.removeEventListener("abort", onAbort);
        if (job && job.worker === worker) job.worker = null;
        worker.terminate();
      };

      const finishResolve = (bytes) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(bytes);
      };

      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const onAbort = () => {
        finishReject(createAbortError());
      };

      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });

      worker.onmessage = (event) => {
        const msg = event.data;
        if (msg.type === "progress") {
          onProgress?.(msg.progress);
        } else if (msg.type === "done") {
          finishResolve(new Uint8Array(msg.buffer));
        } else if (msg.type === "error") {
          finishReject(new Error(msg.message || "GIF 編碼失敗"));
        }
      };

      worker.onerror = () => {
        finishReject(new Error("WORKER_FAILED"));
      };

      // 直接轉移畫格 buffer，不整套複製；只有非完整底層 buffer 的檢視才切片。
      const payloadFrames = frames.map((f) => {
        const buf =
          f.rgba.byteOffset === 0 && f.rgba.byteLength === f.rgba.buffer.byteLength
            ? f.rgba.buffer
            : f.rgba.slice().buffer;
        return { buffer: buf, delay: f.delay };
      });
      const transfers = payloadFrames.map((f) => f.buffer);

      try {
        worker.postMessage(
          {
            width,
            height,
            frames: payloadFrames,
            maxColors,
            preserveColors: BRAND_ANCHOR_COLORS,
          },
          transfers
        );
      } catch {
        finishReject(new Error("WORKER_FAILED"));
      }
    });
  }

  function updateEncodingProgress(ratio) {
    const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
    progressBar.value = pct;
    progressText.textContent = `正在做成 GIF… ${pct}%`;
  }

  async function generateGif() {
    if (!artwork || activeJob) return;
    const current = revision;
    const controller = new AbortController();
    const job = { controller, worker: null, revision: current };
    activeJob = job;
    stopPreviewLoop();

    setAnimateControlsDisabled(true);
    makeGifBtn.disabled = true;
    progressBox.hidden = false;
    updateEncodingProgress(0);
    setStatus("正在產生畫格…");

    let succeeded = false;
    try {
      const gifBytes = await runGifExportPipeline({
        signal: controller.signal,
        maxBytes: MAX_GIF_BYTES,
        primaryColors: 256,
        reducedColors: REDUCED_MAX_COLORS,
        captureFrames: (sig, onProg) => captureFrames(sig, onProg),
        encodeWorker: (frames, opts) =>
          encodeInWorker(frames, format.width, format.height, { ...opts, job }),
        encodeFallback: (frames, opts) =>
          encodeGifAsync(frames, {
            width: format.width,
            height: format.height,
            maxColors: opts.maxColors,
            loop: 0,
            preserveColors: BRAND_ANCHOR_COLORS,
            signal: opts.signal,
            onProgress: opts.onProgress,
          }),
        onStage(stage) {
          if (activeJob !== job || current !== revision) return;
          if (stage === "capturing" || stage === "fallback-capturing") {
            setStatus("正在產生畫格…");
          } else if (stage === "encoding" || stage === "fallback-encoding") {
            setStatus("正在編碼 GIF…");
          } else if (stage === "retrying") {
            updateEncodingProgress(0);
            setStatus("檔案超過 5 MB，正在減少色數重做…");
          }
        },
        onProgress(ratio) {
          if (activeJob !== job || current !== revision) return;
          updateEncodingProgress(ratio);
        },
      });

      throwIfAborted(controller.signal);
      if (activeJob !== job || current !== revision) return;

      const blob = new Blob([gifBytes], { type: "image/gif" });
      const filename = `breaking-doodles-${motionId}.gif`;

      revokeResultUrl();
      resultUrl = URL.createObjectURL(blob);
      resultGif.src = resultUrl;
      saveLink.href = resultUrl;
      saveLink.download = filename;

      const sizeKB = Math.round(blob.size / 1024);
      const sizeLabel = sizeKB >= 1024 ? `${(sizeKB / 1024).toFixed(2)} MB` : `${sizeKB} KB`;
      resultMeta.textContent = `${format.width} × ${format.height} · ${sizeLabel}`;

      shareFiles = [new File([blob], filename, { type: "image/gif" })];
      canShare = Boolean(navigator.share && navigator.canShare?.({ files: shareFiles }));

      saveLink.hidden = inApp;
      shareBtn.hidden = !canShare && !inApp && !matchMedia("(pointer: coarse)").matches;

      succeeded = true;
      cleanupJob(job);
      pageHistory.push("result", {
        message: inApp ? "請長按 GIF 儲存。" : "做好了！也可以長按 GIF 儲存。",
        focusSelector: saveLink.hidden ? "#edit-again" : "#save-gif",
      });
    } catch (error) {
      if (activeJob === job && current === revision) {
        if (error?.name === "AbortError") {
          setStatus("已取消製作 GIF。");
        } else {
          setStatus("製作 GIF 失敗，請再試一次。");
        }
      }
    } finally {
      // 只清理這一次的工作，避免影響之後重新啟動的編碼。
      if (activeJob === job) {
        cleanupJob(job);
        if (!succeeded && current === revision && page === "animate") {
          startPreviewLoop();
        }
      }
    }
  }

  // --- 事件綁定 ---
  $("#start-draw").onclick = () => {
    pageHistory.push("draw", { focusSelector: "#draw-back" });
  };

  $("#start-upload").onclick = () => {
    fileInput.click();
  };

  fileInput.onchange = async () => {
    const [file] = fileInput.files;
    fileInput.value = "";
    if (!file) return;
    if (file.type && !file.type.startsWith("image/")) {
      setStatus("這不是圖片檔，請選擇 PNG、JPG 或 WebP。");
      return;
    }

    setHomeBusy(true);
    setStatus("正在讀取圖片…");
    try {
      const prepared = await readImageFile(file);
      if (!prepared) {
        setStatus("這張圖片是全透明的，請換一張有內容的圖。");
        return;
      }
      artwork = prepared;
      sourceType = "upload";
      pageHistory.push("animate");
    } catch (error) {
      if (error?.name === "RangeError") {
        setStatus("這張圖片太大，請換一張小一點的圖片。");
      } else {
        setStatus("這不是圖片或檔案已損壞，請換一張 PNG、JPG 或 WebP。");
      }
    } finally {
      setHomeBusy(!assetsReady);
    }
  };

  $("#draw-back").onclick = () => {
    pageHistory.back("home", "#start-draw");
  };

  $("#eraser-btn").onclick = () => {
    const next = pad.getState().tool === "erase" ? "draw" : "erase";
    pad.setTool(next);
  };

  $("#undo-btn").onclick = () => {
    setClearConfirmOpen(false);
    pad.undo();
  };

  $("#clear-btn").onclick = () => {
    if (!pad.canUndo()) return;
    setClearConfirmOpen(clearConfirm.hidden);
  };

  $("#clear-yes").onclick = () => {
    pad.clear();
    setClearConfirmOpen(false);
    setStatus("已清空畫布。");
  };

  $("#clear-no").onclick = () => {
    setClearConfirmOpen(false);
    $("#clear-btn").focus();
  };

  $("#draw-next").onclick = () => {
    if (!pad.hasInk()) {
      setStatus("先畫點東西才能進入下一步。");
      return;
    }
    const prepared = prepareArtwork(pad.getCanvas(), { isDrawing: true, maxSide: MAX_IMAGE_SIDE });
    if (!prepared) {
      setStatus("畫布是空的，先畫幾筆吧。");
      return;
    }
    artwork = prepared;
    sourceType = "draw";
    pageHistory.push("animate");
  };

  $("#animate-back").onclick = () => {
    if (sourceType === "draw") {
      pageHistory.back("draw", "#draw-next");
    } else {
      pageHistory.back("home", "#start-upload");
    }
  };

  for (const btn of document.querySelectorAll("#formats button")) {
    btn.onclick = () => {
      const next = FORMATS[btn.value];
      if (!next || next === format) return;
      format = next;
      applyFormatToPreview();
      if (previewPaused) renderPreviewAt(pausedProgress);
    };
  }

  $("#toggle-mascots").onclick = (event) => {
    showMascots = !showMascots;
    event.currentTarget.setAttribute("aria-pressed", String(showMascots));
    if (previewPaused) renderPreviewAt(pausedProgress);
  };

  $("#toggle-wordmark").onclick = (event) => {
    showWordmark = !showWordmark;
    event.currentTarget.setAttribute("aria-pressed", String(showWordmark));
    if (previewPaused) renderPreviewAt(pausedProgress);
  };

  playToggleBtn.onclick = () => {
    previewPaused = !previewPaused;
    if (previewPaused) {
      stopPreviewLoop();
      updatePlayButton();
    } else {
      startPreviewLoop();
    }
  };

  makeGifBtn.onclick = () => generateGif();

  cancelEncodeBtn.onclick = () => {
    if (activeJob) {
      activeJob.controller.abort();
    } else {
      progressBox.hidden = true;
      makeGifBtn.disabled = false;
      setAnimateControlsDisabled(false);
      setStatus("已取消製作 GIF。");
      startPreviewLoop();
    }
  };

  shareBtn.onclick = async () => {
    if (!canShare || !shareFiles) {
      setStatus(
        inApp
          ? "這裡不能直接分享，請長按 GIF 儲存，或用 Safari、Chrome 開啟這個網頁。"
          : "這個瀏覽器不能直接分享，請先存 GIF，再到 App 分享。"
      );
      return;
    }
    const current = revision;
    try {
      await navigator.share({ files: shareFiles });
    } catch (error) {
      if (current === revision && !["AbortError", "InvalidStateError"].includes(error?.name)) {
        setStatus("分享失敗，請先存 GIF。");
      }
    }
  };

  $("#edit-again").onclick = () => {
    pageHistory.back("animate");
  };

  $("#start-over").onclick = () => {
    pad.clear();
    artwork = null;
    sourceType = null;
    pageHistory.resetToHome("#start-draw");
  };

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !clearConfirm.hidden) {
      setClearConfirmOpen(false);
      $("#clear-btn").focus();
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && page === "draw") {
      event.preventDefault();
      pad.undo();
    }
  });

  // 切到背景時停止動畫，回到前景才恢復；進入 BFCache 時保留成品。
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopPreviewLoop();
    } else if (page === "animate" && !previewPaused && !activeJob) {
      startPreviewLoop();
    }
  });

  window.addEventListener("pagehide", (event) => {
    stopPreviewLoop();
    stopEncoding();
    if (!event.persisted) {
      revokeResultUrl();
    }
  });

  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    if (page === "animate" && artwork && !activeJob) {
      if (!previewPaused && !document.hidden) {
        startPreviewLoop();
      } else {
        renderPreviewAt(pausedProgress);
        updatePlayButton();
      }
    }
  });

  reducedMotionQuery.addEventListener("change", (event) => {
    if (page !== "animate") return;
    previewPaused = event.matches;
    if (previewPaused) {
      stopPreviewLoop();
      pausedProgress = defaultPausedT();
      renderPreviewAt(pausedProgress);
      updatePlayButton();
    } else {
      startPreviewLoop();
    }
  });

  // --- 初始化 ---
  buildDrawControls();
  buildAnimateControls();
  showHomeHint();
  setHomeBusy(true);

  loadSceneAssets()
    .then((loaded) => {
      sceneAssets = loaded;
      assetsReady = true;
      setHomeBusy(false);
    })
    .catch(() => {
      setStatus("無法載入展覽素材，請重新整理。");
    });
}

if (typeof document !== "undefined") {
  initApp();
}
