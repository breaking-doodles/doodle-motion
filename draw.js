// 透明底畫圖板（支援滑鼠、觸控、觸控筆、橡皮擦、復原與空白偵測）。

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

function drawStroke(ctx, stroke) {
  const { tool, color, width, points } = stroke;
  if (!points.length) return;

  ctx.save();
  ctx.globalCompositeOperation = tool === "erase" ? "destination-out" : "source-over";
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = tool === "erase" ? width * 1.45 : width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (points.length === 1) {
    ctx.beginPath();
    ctx.arc(points[0].x, points[0].y, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length - 1; i++) {
    const midX = (points[i].x + points[i + 1].x) / 2;
    const midY = (points[i].y + points[i + 1].y) / 2;
    ctx.quadraticCurveTo(points[i].x, points[i].y, midX, midY);
  }
  const last = points[points.length - 1];
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
  ctx.restore();
}

export function createDrawingPad(canvas, { onChange } = {}) {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const strokes = [];

  let color = DRAW_COLORS[0].hex;
  let size = BRUSH_SIZES[1].width;
  let tool = "draw";
  let activePointerId = null;
  let currentStroke = null;
  let inkCached = false;

  const notify = () => onChange?.(getState());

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

  const onPointerMove = (event) => {
    if (event.pointerId !== activePointerId || !currentStroke) return;
    event.preventDefault();

    const samples = event.getCoalescedEvents ? event.getCoalescedEvents() : [event];
    let added = false;
    for (const sample of samples) {
      const pt = getPoint(sample);
      const prev = currentStroke.points[currentStroke.points.length - 1];
      const dx = pt.x - prev.x;
      const dy = pt.y - prev.y;
      if (dx * dx + dy * dy < 2.25) continue;
      currentStroke.points.push(pt);
      added = true;
    }
    if (!added) return;

    // 畫單一增量線段以維持高幀率，橡皮擦或複雜筆畫仍保持滑順。
    const pts = currentStroke.points;
    const n = pts.length;
    ctx.save();
    ctx.globalCompositeOperation = currentStroke.tool === "erase" ? "destination-out" : "source-over";
    ctx.strokeStyle = currentStroke.color;
    ctx.lineWidth = currentStroke.tool === "erase" ? currentStroke.width * 1.45 : currentStroke.width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    if (n === 2) {
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[1].x, pts[1].y);
    } else {
      const p0 = pts[n - 3];
      const p1 = pts[n - 2];
      const p2 = pts[n - 1];
      const m1x = (p0.x + p1.x) / 2;
      const m1y = (p0.y + p1.y) / 2;
      const m2x = (p1.x + p2.x) / 2;
      const m2y = (p1.y + p2.y) / 2;
      ctx.moveTo(m1x, m1y);
      ctx.quadraticCurveTo(p1.x, p1.y, m2x, m2y);
    }
    ctx.stroke();
    ctx.restore();
  };

  const finishStroke = (event) => {
    if (event.pointerId !== activePointerId) return;
    activePointerId = null;
    currentStroke = null;
    if (canvas.hasPointerCapture?.(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }
    // 橡皮擦可能把畫面擦乾淨，結束筆畫時重新確認是否仍有筆跡。
    inkCached = computeHasInk();
    notify();
  };

  const preventTouchScroll = (event) => {
    event.preventDefault();
  };

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", finishStroke);
  canvas.addEventListener("pointercancel", finishStroke);
  canvas.addEventListener("lostpointercapture", finishStroke);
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
      canvas.removeEventListener("pointerup", finishStroke);
      canvas.removeEventListener("pointercancel", finishStroke);
      canvas.removeEventListener("lostpointercapture", finishStroke);
      canvas.removeEventListener("touchstart", preventTouchScroll);
      canvas.removeEventListener("touchmove", preventTouchScroll);
    },
  };
}
