import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BACKGROUNDS,
  FORMATS,
  WORDMARK_RATIO,
  computeSceneLayout,
  detectOpaquePhoto,
  findOpaqueBounds,
  renderScene,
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
