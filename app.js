/**
 * 塗鴉動起來的畫面流程：首頁 → 畫圖或選圖 → 選動作 → 成品。
 * 讀圖在 image-decode.js，做 GIF 的流程在 gif-export.js，返回鍵在 page-history.js。
 */
// 目錄｜初始化與切頁 → 畫圖板 → 動作與背景 → 讀圖 → 製作 GIF → 事件綁定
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
import { MAX_GIF_BYTES, REDUCED_MAX_COLORS, createAbortError, runGifExportPipeline, throwIfAborted } from "./gif-export.js";
import { MAX_IMAGE_SIDE, decodeImageWithResize } from "./image-decode.js";
import { createPageHistory } from "./page-history.js";

const GIF_FRAME_COUNT = 30;
const GIF_LOOP_MS = 2000;

// 乖乖彩蛋設定：首頁吉祥物區在時間窗內連點達標時載入零食包貼紙。
export const SNACK_ASSET_PATH = "assets/mascots/snack-bag.svg";
export const SNACK_FALLBACK_WIDTH = 168;
export const SNACK_FALLBACK_HEIGHT = 208;
export const SNACK_MIN_SIDE = 512;
export const SNACK_TAP_TARGET = 5;
export const SNACK_TAP_WINDOW_MS = 3000;
export const SNACK_READY_MESSAGE = "乖乖來了，手機要乖喔！";

// 30 格依 [7, 7, 6] 百分之一秒交替，總長正好 200 cs（2.00 秒，15 fps）。
const frameDelayCs = (i) => (i % 3 === 2 ? 6 : 7);

/** 記錄彩蛋連點時間：在時間窗內達目標次數就觸發並重設計數（不改動原陣列）。 */
export function recordSnackTap(
  taps,
  now,
  { target = SNACK_TAP_TARGET, windowMs = SNACK_TAP_WINDOW_MS } = {}
) {
  if (!Number.isFinite(now)) {
    return { taps: [...taps], triggered: false };
  }
  const recent = taps.filter((t) => Number.isFinite(t) && t <= now && now - t <= windowMs);
  recent.push(now);
  if (recent.length >= target) {
    return { taps: [], triggered: true };
  }
  return { taps: recent, triggered: false };
}

/** 計算 SVG 轉點陣畫布的目標尺寸：保留比例，長邊至少 minSide 且不超過 maxSide。 */
export function computeSnackCanvasSize(
  width,
  height,
  { minSide = SNACK_MIN_SIDE, maxSide = MAX_IMAGE_SIDE } = {}
) {
  const hasSize = width > 0 && height > 0;
  const srcW = hasSize ? width : SNACK_FALLBACK_WIDTH;
  const srcH = hasSize ? height : SNACK_FALLBACK_HEIGHT;
  const longSide = Math.max(srcW, srcH);
  let scale = 1;
  if (longSide < minSide) {
    // 優先取整數倍放大讓向量線條更銳利，超過上限才改用精準比例。
    const intScale = Math.ceil(minSide / longSide);
    scale = longSide * intScale <= maxSide ? intScale : minSide / longSide;
  } else if (longSide > maxSide) {
    scale = maxSide / longSide;
  }
  return {
    width: Math.max(1, Math.round(srcW * scale)),
    height: Math.max(1, Math.round(srcH * scale)),
  };
}

/** 用 Image() 讀取站內 SVG 並畫到透明畫布（不用 fetch，符合 connect-src 'none'）。 */
export async function loadSnackArtwork({
  src = SNACK_ASSET_PATH,
  minSide = SNACK_MIN_SIDE,
  maxSide = MAX_IMAGE_SIDE,
  createImage = () => new Image(),
  createCanvas = () => document.createElement("canvas"),
  prepare = prepareArtwork,
} = {}) {
  const fallbackSize = computeSnackCanvasSize(SNACK_FALLBACK_WIDTH, SNACK_FALLBACK_HEIGHT, {
    minSide,
    maxSide,
  });
  const img = await new Promise((resolve, reject) => {
    const el = createImage();
    // 先指定目標寬高，讓無 width/height 屬性的 SVG 在各瀏覽器都能以高解析度繪製。
    el.width = fallbackSize.width;
    el.height = fallbackSize.height;
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("乖乖圖檔載入失敗"));
    el.src = src;
  });

  const { width, height } = computeSnackCanvasSize(img.naturalWidth, img.naturalHeight, {
    minSide,
    maxSide,
  });
  const canvas = createCanvas();
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, width, height);

  // 零食包本身就是貼紙，設 isDrawing: true 保留透明底，不加照片的圓角白邊。
  return prepare(canvas, { isDrawing: true, maxSide });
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
  let homeBusy = false;
  let snackTaps = [];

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
  // 每次切頁都換一個編號。編碼或分享結束時，先核對編號，避免覆蓋新頁面的提示。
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

    // 從暫停進度倒推起點，讓預覽從原本那一格繼續播。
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

  // 切頁會停止編碼和預覽。離開完成頁也會釋放成品，但保留畫板上的筆跡。
  function showPage(next, { message = "", focusSelector = "" } = {}) {
    revision++;
    snackTaps = [];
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
    homeBusy = busy;
    $("#start-draw").disabled = busy;
    $("#start-upload").disabled = busy;
  }

  // 觸發乖乖彩蛋：流程比照「選一張圖」成功，但保留貼紙透明底不加照片白邊。
  async function openSnackEgg() {
    const current = revision;
    setHomeBusy(true);
    setStatus("正在讀取圖片…");
    try {
      const prepared = await loadSnackArtwork();
      if (current !== revision) return;
      if (!prepared) {
        setStatus("這張圖片是全透明的，請換一張有內容的圖。");
        return;
      }
      artwork = prepared;
      sourceType = "upload";
      pageHistory.push("animate", { message: SNACK_READY_MESSAGE });
    } catch {
      if (current === revision) {
        setStatus("無法載入乖乖圖檔，請再試一次。");
      }
    } finally {
      setHomeBusy(!assetsReady);
    }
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
      // 進度 1 和 0 是同一個姿勢。最後一格取 29/30，循環時才不會多停一格。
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
      // 每畫五格就讓瀏覽器處理按鍵。回來先檢查這段時間有沒有人按取消。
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

      // 取消、錯誤和完成可能接連送達，只讓第一個結果清理 Worker。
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

      // 先備好檔案，按下分享時才能趁瀏覽器還認定是使用者操作，直接開啟分享選單。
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
  const heroMotion = $(".hero-motion");
  if (heroMotion) {
    // 阻止連點時拖曳圖片或選取文字，避免干擾彩蛋觸發。
    heroMotion.addEventListener("dragstart", (event) => {
      event.preventDefault();
    });
    heroMotion.addEventListener("mousedown", (event) => {
      if (event.detail > 1) event.preventDefault();
    });
    heroMotion.addEventListener("click", () => {
      if (homeBusy || page !== "home") return;
      const result = recordSnackTap(snackTaps, performance.now());
      snackTaps = result.taps;
      if (result.triggered) {
        openSnackEgg();
      }
    });
  }

  $("#start-draw").onclick = () => {
    pageHistory.push("draw", { focusSelector: "#draw-back" });
  };

  $("#start-upload").onclick = () => {
    fileInput.click();
  };

  fileInput.onchange = async () => {
    const [file] = fileInput.files;
    // 清掉選取紀錄，下次再選同一張圖也能觸發變更事件。
    fileInput.value = "";
    if (!file) return;
    if (file.type && !file.type.startsWith("image/")) {
      setStatus("這不是圖片檔，請選擇 PNG、JPG 或 WebP。");
      return;
    }

    snackTaps = [];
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
