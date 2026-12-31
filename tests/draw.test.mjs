// 用模擬畫布測試 draw.js 的筆跡、橡皮擦與復原，並比對即時繪圖和重畫的結果。
import { test } from "node:test";
import assert from "node:assert/strict";
import { BRUSH_SIZES, DRAW_COLORS, createDrawingPad } from "../draw.js";

// 同時記錄繪圖指令和像素。只沿線條中心取樣，沒有模擬實際筆寬和邊緣柔化效果。
function createMockCanvas(width = 200, height = 100) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  const listeners = new Map();
  let mode = "source-over";
  let strokeStyle = "#414141";
  let fillStyle = "#414141";
  let lineWidth = 18;
  let segments = [];

  const paintPoint = (x, y) => {
    const ix = Math.max(0, Math.min(width - 1, Math.round(x)));
    const iy = Math.max(0, Math.min(height - 1, Math.round(y)));
    const idx = (iy * width + ix) * 4;
    if (mode === "destination-out") {
      pixels.fill(0, idx, idx + 4);
    } else {
      pixels[idx] = 65;
      pixels[idx + 1] = 65;
      pixels[idx + 2] = 65;
      pixels[idx + 3] = 255;
    }
  };

  const rasterizeLine = (x0, y0, x1, y1) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      paintPoint(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
    }
  };

  const rasterizeQuad = (x0, y0, cx, cy, x1, y1) => {
    const approxLen = Math.hypot(cx - x0, cy - y0) + Math.hypot(x1 - cx, y1 - cy);
    const steps = Math.max(1, Math.ceil(approxLen * 2));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const mt = 1 - t;
      const x = mt * mt * x0 + 2 * mt * t * cx + t * t * x1;
      const y = mt * mt * y0 + 2 * mt * t * cy + t * t * y1;
      paintPoint(x, y);
    }
  };

  let curX = 0;
  let curY = 0;
  let pathOps = [];

  const ctx = {
    get globalCompositeOperation() { return mode; },
    set globalCompositeOperation(v) { mode = v; },
    get strokeStyle() { return strokeStyle; },
    set strokeStyle(v) { strokeStyle = v; },
    get fillStyle() { return fillStyle; },
    set fillStyle(v) { fillStyle = v; },
    get lineWidth() { return lineWidth; },
    set lineWidth(v) { lineWidth = v; },
    save() {},
    restore() {},
    beginPath() { pathOps = []; },
    clearRect() {
      pixels.fill(0);
      segments = [];
    },
    arc(x, y) {
      curX = x;
      curY = y;
      pathOps.push({ type: "dot", x, y });
    },
    fill() {
      for (const op of pathOps) {
        if (op.type === "dot") {
          paintPoint(op.x, op.y);
          segments.push(op);
        }
      }
    },
    moveTo(x, y) {
      curX = x;
      curY = y;
    },
    lineTo(x, y) {
      pathOps.push({ type: "line", x0: curX, y0: curY, x1: x, y1: y });
      curX = x;
      curY = y;
    },
    quadraticCurveTo(cx, cy, x, y) {
      pathOps.push({ type: "quad", x0: curX, y0: curY, cx, cy, x1: x, y1: y });
      curX = x;
      curY = y;
    },
    stroke() {
      for (const op of pathOps) {
        if (op.type === "line") {
          rasterizeLine(op.x0, op.y0, op.x1, op.y1);
          segments.push(op);
        } else if (op.type === "quad") {
          rasterizeQuad(op.x0, op.y0, op.cx, op.cy, op.x1, op.y1);
          segments.push(op);
        }
      }
    },
    getImageData() { return { data: pixels }; },
  };

  const canvas = {
    width,
    height,
    getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height }),
    setPointerCapture() {},
    hasPointerCapture: () => false,
    releasePointerCapture() {},
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
    emit(type, evt) {
      listeners.get(type)?.({ preventDefault() {}, pointerId: 1, button: 0, pointerType: "mouse", ...evt });
    },
  };

  return {
    canvas,
    pixels,
    getSegments: () => segments.slice(),
    clearSegments: () => { segments = []; },
    alphaAt: (x, y) => pixels[(y * width + x) * 4 + 3],
  };
}

test("畫圖板支援繪圖、橡皮擦擦淨偵測、復原、切色與清空", () => {
  const { canvas } = createMockCanvas(64, 64);
  const history = [];
  const pad = createDrawingPad(canvas, { onChange: (s) => history.push(s) });

  assert.equal(pad.hasInk(), false);
  assert.equal(pad.canUndo(), false);

  // 畫一筆
  canvas.emit("pointerdown", { clientX: 20, clientY: 20 });
  assert.equal(pad.hasInk(), true, "落筆後應立即標記為有筆跡");
  canvas.emit("pointerup", { clientX: 20, clientY: 20 });
  assert.equal(pad.hasInk(), true);
  assert.equal(pad.canUndo(), true);

  // 切橡皮擦把同一點擦乾淨
  pad.setTool("erase");
  assert.equal(pad.getState().tool, "erase");
  canvas.emit("pointerdown", { clientX: 20, clientY: 20 });
  canvas.emit("pointerup", { clientX: 20, clientY: 20 });
  assert.equal(pad.hasInk(), false, "全部擦掉後應判定為空白畫布");

  // 復原擦除動作，筆跡回來
  pad.undo();
  assert.equal(pad.hasInk(), true);

  // 點選顏色自動切回畫筆
  pad.setTool("erase");
  pad.setColor(DRAW_COLORS[1].hex);
  assert.equal(pad.getState().tool, "draw");
  assert.equal(pad.getState().color, DRAW_COLORS[1].hex);

  // 切換粗細並清空
  pad.setSize(BRUSH_SIZES[2].width);
  assert.equal(pad.getState().size, BRUSH_SIZES[2].width);
  pad.clear();
  assert.equal(pad.hasInk(), false);
  assert.equal(pad.canUndo(), false);

  pad.destroy();
  assert.ok(history.length > 0);
});

test("連續與合併的 pointermove 沒有缺口，且放開時會補到終點", () => {
  const { canvas, alphaAt } = createMockCanvas(200, 80);
  const pad = createDrawingPad(canvas);

  canvas.emit("pointerdown", { clientX: 10, clientY: 40 });
  // 單次 pointermove 帶有 5 個合併取樣點
  canvas.emit("pointermove", {
    clientX: 110,
    clientY: 40,
    getCoalescedEvents: () => [
      { clientX: 30, clientY: 40 },
      { clientX: 50, clientY: 40 },
      { clientX: 70, clientY: 40 },
      { clientX: 90, clientY: 40 },
      { clientX: 110, clientY: 40 },
    ],
  });
  // 接著連續觸發一般 pointermove
  canvas.emit("pointermove", { clientX: 130, clientY: 40 });
  canvas.emit("pointermove", { clientX: 150, clientY: 40 });
  // 放開時位置再往前推進，應補畫到終點 (170, 40)
  canvas.emit("pointerup", { clientX: 170, clientY: 40 });

  for (let x = 10; x <= 170; x++) {
    assert.equal(alphaAt(x, 40), 255, `x=${x} 出現斷線缺口`);
  }

  pad.destroy();
});

test("getCoalescedEvents 回傳空陣列時改用原事件座標", () => {
  const { canvas, alphaAt } = createMockCanvas(120, 60);
  const pad = createDrawingPad(canvas);

  canvas.emit("pointerdown", { clientX: 10, clientY: 25 });
  canvas.emit("pointermove", {
    clientX: 55,
    clientY: 25,
    getCoalescedEvents: () => [],
  });
  canvas.emit("pointerup", { clientX: 55, clientY: 25 });

  for (let x = 10; x <= 55; x++) {
    assert.equal(alphaAt(x, 25), 255, `空合併陣列退回原事件後 x=${x} 應有筆跡`);
  }

  pad.destroy();
});

test("即時繪圖與復原重畫的像素與繪圖指令完全一致", () => {
  const { canvas, pixels, getSegments } = createMockCanvas(180, 120);
  const pad = createDrawingPad(canvas);

  // 第一筆：同時包含合併取樣點、連續移動與放開補尾段
  canvas.emit("pointerdown", { clientX: 12, clientY: 20 });
  canvas.emit("pointermove", {
    clientX: 100,
    clientY: 45,
    getCoalescedEvents: () => [
      { clientX: 30, clientY: 75 },
      { clientX: 55, clientY: 25 },
      { clientX: 80, clientY: 90 },
      { clientX: 100, clientY: 45 },
    ],
  });
  canvas.emit("pointermove", { clientX: 125, clientY: 70 });
  canvas.emit("pointerup", { clientX: 150, clientY: 30 });

  // 重畫會改寫同一份像素陣列，先複製第一筆的結果才能在復原後比對。
  const pixelsAfterFirst = new Uint8ClampedArray(pixels);
  // 排除落筆當下的初始點（由首段 lineTo 的圓形端點覆蓋），比對所有線段與曲線指令。
  const liveCurveOps = getSegments().filter((op) => op.type !== "dot");
  assert.ok(liveCurveOps.length >= 6, "應包含全部取樣點對應的線段與曲線");

  // 畫第二筆再復原，強制觸發 redrawAll()
  canvas.emit("pointerdown", { clientX: 20, clientY: 100 });
  canvas.emit("pointermove", { clientX: 60, clientY: 100 });
  canvas.emit("pointerup", { clientX: 90, clientY: 100 });

  pad.undo();

  const pixelsAfterUndo = new Uint8ClampedArray(pixels);
  const redrawnOps = getSegments();

  assert.deepEqual(pixelsAfterUndo, pixelsAfterFirst, "復原重畫後的像素應與即時畫面完全一致");
  assert.deepEqual(redrawnOps, liveCurveOps, "復原重畫的線段與曲線指令應與即時繪圖完全一致");

  // 額外確認兩點快速滑動（pointerdown 直接接 pointerup）在即時與復原後也一致
  pad.clear();
  canvas.emit("pointerdown", { clientX: 15, clientY: 15 });
  canvas.emit("pointerup", { clientX: 45, clientY: 45 });
  const twoPtLivePixels = new Uint8ClampedArray(pixels);
  const twoPtLiveOps = getSegments().filter((op) => op.type !== "dot");

  canvas.emit("pointerdown", { clientX: 100, clientY: 100 });
  canvas.emit("pointerup", { clientX: 100, clientY: 100 });
  pad.undo();

  assert.deepEqual(pixels, twoPtLivePixels, "兩點筆畫復原前後像素應一致");
  assert.deepEqual(getSegments(), twoPtLiveOps, "兩點筆畫復原前後指令應一致");

  pad.destroy();
});
