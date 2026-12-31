// 透明底畫圖板（支援滑鼠、觸控、觸控筆、橡皮擦、復原與空白偵測）。
// app.js 用這裡的色票和筆刷建立按鈕，再把畫布交給 scene.js 裁邊。

export const DRAW_COLORS = [
  { id: "charcoal", name: "炭灰", hex: "#414141" },
  { id: "teal", name: "青", hex: "#40c2c2" },
  { id: "pink", name: "粉紅", hex: "#e35097" },
  { id: "teal-ink", name: "墨青", hex: "#006f73" },
  { id: "pale-teal", name: "淡青", hex: "#a4e0df" },
  { id: "grey", name: "淺灰", hex: "#a7a9aa" },
];

export const BRUSH_SIZES = [
  { id: "thin", name: "細", width: 8 },
  { id: "medium", name: "中", width: 18 },
  { id: "thick", name: "粗", width: 34 },
];

// 曲線接在相鄰兩點的中點。補畫時從上一段的中點接起，收筆才用 includeTail 連到終點。
function traceStrokePath(ctx, points, startIndex, includeTail) {
  const n = points.length;
  if (n < 2) return false;
  if (startIndex >= n && !includeTail) return false;

  ctx.beginPath();
  if (startIndex <= 1) {
    ctx.moveTo(points[0].x, points[0].y);
    const firstMidX = (points[0].x + points[1].x) / 2;
    const firstMidY = (points[0].y + points[1].y) / 2;
    ctx.lineTo(firstMidX, firstMidY);
    for (let i = 2; i < n; i++) {
      const midX = (points[i - 1].x + points[i].x) / 2;
      const midY = (points[i - 1].y + points[i].y) / 2;
      ctx.quadraticCurveTo(points[i - 1].x, points[i - 1].y, midX, midY);
    }
  } else if (startIndex < n) {
    const prevMidX = (points[startIndex - 2].x + points[startIndex - 1].x) / 2;
    const prevMidY = (points[startIndex - 2].y + points[startIndex - 1].y) / 2;
    ctx.moveTo(prevMidX, prevMidY);
    for (let i = startIndex; i < n; i++) {
      const midX = (points[i - 1].x + points[i].x) / 2;
      const midY = (points[i - 1].y + points[i].y) / 2;
      ctx.quadraticCurveTo(points[i - 1].x, points[i - 1].y, midX, midY);
    }
  } else {
    const lastMidX = (points[n - 2].x + points[n - 1].x) / 2;
    const lastMidY = (points[n - 2].y + points[n - 1].y) / 2;
    ctx.moveTo(lastMidX, lastMidY);
  }

  if (includeTail) {
    const last = points[n - 1];
    ctx.lineTo(last.x, last.y);
  }
  return true;
}

function drawStrokeRange(ctx, stroke, startIndex, includeTail) {
  const { tool, color, width, points } = stroke;
  if (!points.length) return;

  ctx.save();
  // 橡皮擦把筆跡擦成透明，換背景時才不會留下白線。
  ctx.globalCompositeOperation = tool === "erase" ? "destination-out" : "source-over";
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = tool === "erase" ? width * 1.45 : width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (points.length === 1) {
    if (startIndex === 0) {
      ctx.beginPath();
      ctx.arc(points[0].x, points[0].y, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    return;
  }

  if (traceStrokePath(ctx, points, startIndex, includeTail)) {
    ctx.stroke();
  }
  ctx.restore();
}

function drawStroke(ctx, stroke) {
  drawStrokeRange(ctx, stroke, stroke.points.length === 1 ? 0 : 1, true);
}

// 建立時就綁定畫布事件。回傳的物件可操作畫板，停用時呼叫 destroy 解除綁定。
export function createDrawingPad(canvas, { onChange } = {}) {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  // 橡皮擦也算一筆。復原時拿掉最後一筆，再照順序重畫，就能找回擦掉的線。
  const strokes = [];

  let color = DRAW_COLORS[0].hex;
  let size = BRUSH_SIZES[1].width;
  let tool = "draw";
  let activePointerId = null;
  let currentStroke = null;
  let inkCached = false;

  const notify = () => onChange?.(getState());

  // 每四個值的最後一個是透明度，門檻 8 和 scene.js 裁邊時一致。
  const computeHasInk = () => {
    if (strokes.length === 0) return false;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 8) return true;
    }
    return false;
  };

  const redrawAll = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const s of strokes) drawStroke(ctx, s);
    inkCached = computeHasInk();
  };

  // 畫布會隨螢幕縮放，先把觸控位置換算成畫布內的像素座標。
  const getPoint = (event) => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / (rect.width || 1);
    const scaleY = canvas.height / (rect.height || 1);
    return {
      x: (event.clientX - rect.left) * scaleX,
      y: (event.clientY - rect.top) * scaleY,
    };
  };

  const onPointerDown = (event) => {
    if (event.button !== undefined && event.button !== 0 && event.pointerType === "mouse") return;
    if (activePointerId !== null) return;
    event.preventDefault();
    activePointerId = event.pointerId;
    canvas.setPointerCapture?.(event.pointerId);

    const pt = getPoint(event);
    currentStroke = { tool, color, width: size, points: [pt] };
    strokes.push(currentStroke);
    drawStroke(ctx, currentStroke);
    if (tool === "draw" && !inkCached) {
      inkCached = true;
      notify();
    }
  };

  const appendPoint = (stroke, pt, minDistSq) => {
    const prev = stroke.points[stroke.points.length - 1];
    const dx = pt.x - prev.x;
    const dy = pt.y - prev.y;
    if (dx * dx + dy * dy < minDistSq) return false;
    stroke.points.push(pt);
    return true;
  };

  const onPointerMove = (event) => {
    if (event.pointerId !== activePointerId || !currentStroke) return;
    event.preventDefault();

    // 瀏覽器可能把多個移動點合成一次事件。取不到這些點時，仍要畫到事件本身的位置。
    const coalesced = typeof event.getCoalescedEvents === "function"
      ? event.getCoalescedEvents()
      : null;
    const samples = coalesced && coalesced.length > 0 ? coalesced : [event];
    const startIndex = currentStroke.points.length;

    for (const sample of samples) {
      // 這裡比的是距離平方，2.25 代表兩點至少相距 1.5 個畫布像素。
      appendPoint(currentStroke, getPoint(sample), 2.25);
    }
    if (currentStroke.points.length === startIndex) return;

    // 每個新增取樣點都逐段補畫，與復原重畫共用同一組曲線計算。
    drawStrokeRange(ctx, currentStroke, startIndex, false);
  };

  const finishStroke = (event, includeEventPoint) => {
    if (event.pointerId !== activePointerId) return;
    const stroke = currentStroke;
    activePointerId = null;
    currentStroke = null;
    if (canvas.hasPointerCapture?.(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }
    if (stroke) {
      const startIndex = stroke.points.length;
      if (
        includeEventPoint &&
        Number.isFinite(event.clientX) &&
        Number.isFinite(event.clientY)
      ) {
        // 放開時保留很短的尾段，避免筆跡停在手指離開的位置之前。
        appendPoint(stroke, getPoint(event), 1e-6);
      }
      if (stroke.points.length >= 2) {
        drawStrokeRange(ctx, stroke, startIndex, true);
      }
    }
    // 橡皮擦可能把畫面擦乾淨，結束筆畫時重新確認是否仍有筆跡。
    inkCached = computeHasInk();
    notify();
  };

  const onPointerUp = (event) => finishStroke(event, true);
  const onPointerCancel = (event) => finishStroke(event, false);

  const preventTouchScroll = (event) => {
    event.preventDefault();
  };

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerCancel);
  canvas.addEventListener("lostpointercapture", onPointerCancel);
  canvas.addEventListener("touchstart", preventTouchScroll, { passive: false });
  canvas.addEventListener("touchmove", preventTouchScroll, { passive: false });

  function getState() {
    return { color, size, tool, canUndo: strokes.length > 0, hasInk: inkCached };
  }

  return {
    setColor(hex) {
      color = hex;
      tool = "draw";
      notify();
    },
    setSize(width) {
      size = width;
      notify();
    },
    setTool(nextTool) {
      tool = nextTool === "erase" ? "erase" : "draw";
      notify();
    },
    undo() {
      if (strokes.length === 0) return;
      strokes.pop();
      redrawAll();
      notify();
    },
    clear() {
      strokes.length = 0;
      activePointerId = null;
      currentStroke = null;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      inkCached = false;
      notify();
    },
    hasInk() {
      return inkCached;
    },
    canUndo() {
      return strokes.length > 0;
    },
    getState,
    getCanvas() {
      return canvas;
    },
    destroy() {
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerCancel);
      canvas.removeEventListener("lostpointercapture", onPointerCancel);
      canvas.removeEventListener("touchstart", preventTouchScroll);
      canvas.removeEventListener("touchmove", preventTouchScroll);
    },
  };
}
