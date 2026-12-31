import { test } from "node:test";
import assert from "node:assert/strict";
import { BRUSH_SIZES, DRAW_COLORS, createDrawingPad } from "../draw.js";

function createMockCanvas(width = 64, height = 64) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  const listeners = new Map();
  let mode = "source-over";

  const paintDot = (x, y) => {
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

  let lastX = 0;
  let lastY = 0;
  const ctx = {
    get globalCompositeOperation() { return mode; },
    set globalCompositeOperation(v) { mode = v; },
    save() {},
    restore() {},
    beginPath() {},
    clearRect() { pixels.fill(0); },
    arc(x, y) { lastX = x; lastY = y; },
    fill() { paintDot(lastX, lastY); },
    moveTo(x, y) { lastX = x; lastY = y; },
    lineTo(x, y) { paintDot(x, y); lastX = x; lastY = y; },
    quadraticCurveTo(cx, cy, x, y) { paintDot(cx, cy); paintDot(x, y); lastX = x; lastY = y; },
    stroke() { paintDot(lastX, lastY); },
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

  return { canvas, pixels };
}

test("畫圖板支援繪圖、橡皮擦擦淨偵測、復原、切色與清空", () => {
  const { canvas } = createMockCanvas();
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
