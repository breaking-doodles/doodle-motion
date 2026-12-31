// 測試 scene.js 的裁邊、貼紙與安全區，也搭配 draw.js 的色票和 motions.js 的動作檢查場景。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BACKGROUNDS,
  FORMATS,
  WORDMARK_RATIO,
  computeSceneLayout,
  detectOpaquePhoto,
  findOpaqueBounds,
  prepareArtwork,
  renderScene,
  traceRoundedRect,
} from "../scene.js";
import { BRUSH_SIZES, DRAW_COLORS } from "../draw.js";
import { MOTIONS } from "../motions.js";

test("版型尺寸與限動上下 13% 安全區正確", () => {
  assert.equal(FORMATS.post.width, 480);
  assert.equal(FORMATS.post.height, 480);
  assert.equal(FORMATS.story.width, 405);
  assert.equal(FORMATS.story.height, 720);

  const story = FORMATS.story;
  const minSafeY = story.height * 0.13;
  const maxSafeY = story.height * 0.87;

  for (const showWordmark of [true, false]) {
    const layout = computeSceneLayout(story, showWordmark);
    assert.ok(layout.contentTop >= minSafeY, "內容頂部須避開上 13%");
    assert.ok(layout.contentBottom <= maxSafeY, "內容底部須避開下 13%");

    const wm = layout.wordmarkRect;
    assert.ok(wm.pillY >= minSafeY, "字標頂部須避開上 13%");
    assert.ok(wm.pillY + wm.pillH <= maxSafeY, "字標底部須避開下 13%");
    assert.ok(Math.abs(wm.width / wm.height - WORDMARK_RATIO) < 1e-9, "字標不可變形");

    // 吉祥物連同跳動幅度也留在安全區內
    const { bezier, clipdrop } = layout.mascots;
    assert.ok(bezier.y - bezier.height / 2 - 7 >= minSafeY);
    assert.ok(bezier.y + bezier.height / 2 <= maxSafeY);
    assert.ok(clipdrop.y - clipdrop.height / 2 - 6 >= minSafeY);
    assert.ok(clipdrop.y + clipdrop.height / 2 <= maxSafeY);
  }
});

test("畫筆六色與背景四色皆符合品牌規範（不含草綠與純黑）", () => {
  assert.equal(DRAW_COLORS.length, 6);
  const drawHex = DRAW_COLORS.map((c) => c.hex.toLowerCase());
  assert.ok(drawHex.includes("#40c2c2"), "須有品牌青");
  assert.ok(drawHex.includes("#e35097"), "須有品牌粉紅");
  assert.ok(drawHex.includes("#414141"), "須有品牌炭灰");
  assert.ok(!drawHex.includes("#45c64b"), "不可用草綠");
  assert.ok(!drawHex.includes("#000000"), "不可用純黑");
  assert.equal(new Set(drawHex).size, 6);

  assert.equal(BRUSH_SIZES.length, 3);
  assert.equal(BACKGROUNDS.length, 4);
  assert.deepEqual(BACKGROUNDS.map((b) => b.id), ["mist", "gradient", "pink", "charcoal"]);
});

test("自動裁切透明邊與不透明照片偵測正確", () => {
  const w = 10, h = 10;
  const blank = new Uint8ClampedArray(w * h * 4);
  assert.equal(findOpaqueBounds(blank, w, h), null);
  assert.equal(detectOpaquePhoto(blank, w, h), false);

  // 透明底中間放一塊 3×4 的筆跡
  const doodle = new Uint8ClampedArray(w * h * 4);
  for (let y = 2; y <= 5; y++) {
    for (let x = 4; x <= 6; x++) {
      const i = (y * w + x) * 4;
      doodle[i] = 64;
      doodle[i + 1] = 194;
      doodle[i + 2] = 194;
      doodle[i + 3] = 255;
    }
  }
  assert.deepEqual(findOpaqueBounds(doodle, w, h), { x: 4, y: 2, width: 3, height: 4 });
  assert.equal(detectOpaquePhoto(doodle, w, h), false);

  // 不透明照片
  const photo = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < photo.length; i += 4) {
    photo[i] = 200;
    photo[i + 1] = 150;
    photo[i + 2] = 100;
    photo[i + 3] = 255;
  }
  assert.deepEqual(findOpaqueBounds(photo, w, h), { x: 0, y: 0, width: 10, height: 10 });
  assert.equal(detectOpaquePhoto(photo, w, h), true);
});

test("場景繪圖支援全部動作與背景，字標不旋轉不變形", () => {
  const wordmarkAsset = { tag: "wordmark" };
  const bezierAsset = { tag: "bezier" };
  const clipAsset = { tag: "clipdrop" };
  const starAsset = { tag: "starburst" };
  const fakeArtwork = { canvas: { tag: "art" }, width: 200, height: 160 };

  // 模擬畫布儲存和還原角度的過程，檢查畫字標時是否還留著角色的旋轉。
  let rotateCount = 0;
  const wordmarkDraws = [];
  const ctx = {
    save() { this._rotStack = [...(this._rotStack || []), rotateCount]; },
    restore() { rotateCount = (this._rotStack || []).pop() ?? 0; },
    translate() {},
    rotate(a) { if (a !== 0) rotateCount++; },
    scale() {},
    beginPath() {},
    moveTo() {},
    quadraticCurveTo() {},
    ellipse() {},
    roundRect() {},
    fill() {},
    stroke() {},
    fillRect() {},
    createLinearGradient() { return { addColorStop() {} }; },
    drawImage(img, x, y, w, h) {
      if (img === wordmarkAsset) {
        wordmarkDraws.push({ x, y, w, h, rotated: rotateCount > 0 });
      }
    },
  };

  for (const format of Object.values(FORMATS)) {
    for (const bg of BACKGROUNDS) {
      for (const motion of MOTIONS) {
        renderScene(ctx, {
          artwork: fakeArtwork,
          motion: motion.id,
          t: 0.3,
          background: bg.id,
          format,
          showMascots: true,
          showWordmark: true,
          assets: {
            wordmark: wordmarkAsset,
            bezier: bezierAsset,
            clipdrop: clipAsset,
            starburst: starAsset,
          },
        });
      }
    }
  }

  assert.equal(wordmarkDraws.length, 2 * 4 * 6);
  for (const draw of wordmarkDraws) {
    assert.equal(draw.rotated, false, "字標不可旋轉");
    assert.ok(Math.abs(draw.w / draw.h - WORDMARK_RATIO) < 1e-9, "字標不可變形");
  }
});

test("不支援 roundRect 時自動改用 arcTo，字標與照片貼紙皆可繪製", () => {
  const ops = [];
  const legacyCtx = {
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    beginPath() {},
    moveTo(x, y) { ops.push(["moveTo", x, y]); },
    arcTo(x1, y1, x2, y2, r) { ops.push(["arcTo", x1, y1, x2, y2, r]); },
    closePath() { ops.push(["closePath"]); },
    quadraticCurveTo() {},
    ellipse() {},
    fill() {},
    stroke() {},
    clip() {},
    fillRect() {},
    drawImage() {},
    createLinearGradient() { return { addColorStop() {} }; },
  };

  traceRoundedRect(legacyCtx, 10, 20, 100, 40, 30);
  assert.equal(ops[0][0], "moveTo");
  assert.equal(ops.filter((o) => o[0] === "arcTo").length, 4);
  assert.equal(ops[ops.length - 1][0], "closePath");
  // 半徑過大時應被限縮在短邊的一半（20）
  assert.equal(ops.find((o) => o[0] === "arcTo")[5], 20);

  ops.length = 0;
  renderScene(legacyCtx, {
    artwork: { canvas: {}, width: 100, height: 100 },
    motion: "bounce",
    t: 0.2,
    background: "mist",
    format: FORMATS.post,
    showMascots: false,
    showWordmark: true,
    assets: { wordmark: { tag: "wm" } },
  });
  assert.equal(ops.filter((o) => o[0] === "arcTo").length, 4, "字標底板應改用 arcTo 畫圓角");

  // 模擬沒有 roundRect 的畫布建立照片貼紙
  // 暫時替換建立畫布的介面。即使測試失敗，也要在 finally 還原，避免影響其他測試。
  const prevDoc = globalThis.document;
  let stickerArcToCalls = 0;
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, "canvas");
      const el = {
        width: 0,
        height: 0,
        getContext() {
          return {
            imageSmoothingQuality: "high",
            save() {},
            restore() {},
            beginPath() {},
            moveTo() {},
            arcTo() { stickerArcToCalls++; },
            closePath() {},
            clip() {},
            fill() {},
            stroke() {},
            drawImage() {},
            getImageData(_x, _y, w, h) {
              const data = new Uint8ClampedArray(w * h * 4);
              for (let i = 0; i < data.length; i += 4) {
                data[i] = 180;
                data[i + 1] = 120;
                data[i + 2] = 90;
                data[i + 3] = 255;
              }
              return { data };
            },
          };
        },
      };
      return el;
    },
  };
  try {
    const art = prepareArtwork({ width: 200, height: 160 }, { isDrawing: false, maxSide: 1024 });
    assert.ok(art);
    assert.equal(art.isSticker, true);
    assert.equal(stickerArcToCalls, 12, "白底、裁切與外框共三組圓角應皆走 arcTo");
  } finally {
    globalThis.document = prevDoc;
  }
});
