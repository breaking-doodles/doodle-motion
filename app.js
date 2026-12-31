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

const GIF_FRAME_COUNT = 30;
const GIF_LOOP_MS = 2000;
// 30 格依 [7, 7, 6] 百分之一秒交替，總長正好 200 cs（2.00 秒，15 fps）。
const frameDelayCs = (i) => (i % 3 === 2 ? 6 : 7);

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

let activeWorker = null;
let activeAbort = null;
let encoding = false;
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

function stopEncoding() {
  if (activeWorker) {
    activeWorker.terminate();
    activeWorker = null;
  }
  if (activeAbort) {
    activeAbort.abort();
    activeAbort = null;
  }
  encoding = false;
  progressBox.hidden = true;
  makeGifBtn.disabled = false;
  setAnimateControlsDisabled(false);
}

function setAnimateControlsDisabled(disabled) {
  for (const el of document.querySelectorAll("#animate-view button:not(#cancel-encode)")) {
    el.disabled = disabled;
  }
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

function showPage(next, message = "") {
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
}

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
    try {
      img = await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      img = new Image();
      url = URL.createObjectURL(file);
      img.src = url;
      await img.decode();
    }
    return prepareArtwork(img, { isDrawing: false, maxSide: 1024 });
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
    if (signal.aborted) {
      const err = new Error("已取消製作 GIF");
      err.name = "AbortError";
      throw err;
    }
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
    if (i % 5 === 4) await yieldFrame();
  }
  return frames;
}

function encodeInWorker(frames, width, height, signal, onProgress) {
  return new Promise((resolve, reject) => {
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

    activeWorker = worker;
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
      if (activeWorker === worker) activeWorker = null;
      worker.terminate();
    };

    const onAbort = () => {
      cleanup();
      const err = new Error("已取消製作 GIF");
      err.name = "AbortError";
      reject(err);
    };
    signal.addEventListener("abort", onAbort, { once: true });

    worker.onmessage = (event) => {
      const msg = event.data;
      if (msg.type === "progress") {
        onProgress(msg.progress);
      } else if (msg.type === "done") {
        cleanup();
        resolve(new Uint8Array(msg.buffer));
      } else if (msg.type === "error") {
        cleanup();
        reject(new Error(msg.message || "GIF 編碼失敗"));
      }
    };

    worker.onerror = () => {
      cleanup();
      reject(new Error("WORKER_FAILED"));
    };

    const payloadFrames = frames.map((f) => {
      const copy = new Uint8Array(f.rgba);
      return { buffer: copy.buffer, delay: f.delay };
    });
    const transfers = payloadFrames.map((f) => f.buffer);

    worker.postMessage(
      {
        width,
        height,
        frames: payloadFrames,
        maxColors: 256,
        preserveColors: BRAND_ANCHOR_COLORS,
      },
      transfers
    );
  });
}

function updateEncodingProgress(ratio) {
  const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
  progressBar.value = pct;
  progressText.textContent = `正在做成 GIF… ${pct}%`;
}

async function generateGif() {
  if (!artwork || encoding) return;
  const current = revision;
  encoding = true;
  stopPreviewLoop();

  const controller = new AbortController();
  activeAbort = controller;
  setAnimateControlsDisabled(true);
  makeGifBtn.disabled = true;
  progressBox.hidden = false;
  updateEncodingProgress(0);
  setStatus("正在產生畫格…");

  try {
    const frames = await captureFrames(controller.signal, (p) => {
      updateEncodingProgress(p * 0.2);
    });

    if (current !== revision) return;
    setStatus("正在編碼 GIF…");

    let gifBytes;
    try {
      gifBytes = await encodeInWorker(frames, format.width, format.height, controller.signal, (p) => {
        updateEncodingProgress(0.2 + p * 0.8);
      });
    } catch (workerErr) {
      if (workerErr?.name === "AbortError") throw workerErr;
      // Worker 無法使用時退回主執行緒分段讓出，畫面仍可操作與取消。
      gifBytes = await encodeGifAsync(frames, {
        width: format.width,
        height: format.height,
        maxColors: 256,
        loop: 0,
        preserveColors: BRAND_ANCHOR_COLORS,
        signal: controller.signal,
        onProgress(p) {
          updateEncodingProgress(0.2 + p * 0.8);
        },
      });
    }

    if (current !== revision || controller.signal.aborted) return;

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

    showPage("result", inApp ? "請長按 GIF 儲存。" : "做好了！也可以長按 GIF 儲存。");
    const nextFocus = saveLink.hidden ? $("#edit-again") : saveLink;
    nextFocus.focus({ preventScroll: true });
  } catch (error) {
    if (current !== revision) return;
    stopEncoding();
    if (error?.name === "AbortError") {
      setStatus("已取消製作 GIF。");
    } else {
      setStatus("製作 GIF 失敗，請再試一次。");
    }
    startPreviewLoop();
  }
}

// --- 事件綁定 ---
$("#start-draw").onclick = () => {
  showPage("draw");
  $("#draw-back").focus({ preventScroll: true });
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
    showPage("animate");
  } catch {
    setStatus("這不是圖片或檔案已損壞，請換一張 PNG、JPG 或 WebP。");
  } finally {
    setHomeBusy(!assetsReady);
  }
};

$("#draw-back").onclick = () => {
  showPage("home");
  $("#start-draw").focus({ preventScroll: true });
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
  const prepared = prepareArtwork(pad.getCanvas(), { isDrawing: true, maxSide: 1024 });
  if (!prepared) {
    setStatus("畫布是空的，先畫幾筆吧。");
    return;
  }
  artwork = prepared;
  sourceType = "draw";
  showPage("animate");
};

$("#animate-back").onclick = () => {
  if (sourceType === "draw") {
    showPage("draw");
    $("#draw-next").focus({ preventScroll: true });
  } else {
    showPage("home");
    $("#start-upload").focus({ preventScroll: true });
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
  if (activeAbort) {
    activeAbort.abort();
  } else {
    stopEncoding();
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
  showPage("animate");
};

$("#start-over").onclick = () => {
  pad.clear();
  artwork = null;
  sourceType = null;
  showPage("home");
  $("#start-draw").focus({ preventScroll: true });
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

// 切到背景時停止動畫，回到前景才恢復；離開頁面時釋放資源。
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopPreviewLoop();
  } else if (page === "animate" && !previewPaused && !encoding) {
    startPreviewLoop();
  }
});

window.addEventListener("pagehide", () => {
  stopPreviewLoop();
  stopEncoding();
  revokeResultUrl();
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
