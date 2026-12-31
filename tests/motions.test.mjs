// 檢查 motions.js 的六種動作，確認位置、旋轉和縮放在循環交界能接起來。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MOTIONS, bounce, wobble, intrude, spin, heartbeat, clones, sampleMotion } from "../motions.js";

const TWO_PI = Math.PI * 2;

// 相差一整圈時方向相同，所以只比較兩個角度之間的最短距離。
function angleDiff(a, b) {
  const d = ((a - b) % TWO_PI + TWO_PI + Math.PI) % TWO_PI - Math.PI;
  return Math.abs(d);
}

test("六種動作齊全且名稱不重複", () => {
  assert.equal(MOTIONS.length, 6);
  const ids = MOTIONS.map((m) => m.id);
  const names = MOTIONS.map((m) => m.name);
  assert.deepEqual(ids, ["bounce", "wobble", "intrude", "spin", "heartbeat", "clones"]);
  assert.equal(new Set(names).size, 6);
});

test("所有動作在任意進度下數值都有限且合理", () => {
  const samples = [-0.5, 0, 0.001, 0.125, 0.25, 0.5, 0.75, 0.999, 1, 1.37, Number.NaN];
  for (const motion of MOTIONS) {
    for (let i = 0; i <= 120; i++) {
      const items = motion.sample(i / 120);
      assert.ok(Array.isArray(items) && items.length >= 1, motion.id);
      for (const item of items) {
        for (const key of ["x", "y", "rotation", "scaleX", "scaleY", "opacity"]) {
          assert.ok(Number.isFinite(item[key]), `${motion.id}.${key} 非有限數值`);
        }
        assert.ok(item.scaleX > 0 && item.scaleY > 0, `${motion.id} 縮放應大於 0`);
        assert.ok(item.opacity >= 0 && item.opacity <= 1, `${motion.id} 透明度應在 0–1`);
      }
    }
    for (const t of samples) {
      const items = sampleMotion(motion.id, t);
      assert.ok(items.length >= 1);
      for (const item of items) {
        assert.ok(Number.isFinite(item.x) && Number.isFinite(item.y) && Number.isFinite(item.rotation));
      }
    }
  }
});

test("所有動作首尾相接，循環不跳一下", () => {
  const eps = 1e-4;
  for (const motion of MOTIONS) {
    const start = motion.sample(0);
    const end = motion.sample(1);
    // 進度 1 會直接回到 0。再往前取一點，才能抓到快結束時突然跳回起點的動作。
    const nearEnd = motion.sample(1 - eps);

    // t=0 與 t=1 必須完全相同
    assert.deepEqual(start, end, `${motion.id} t=0 與 t=1 不一致`);
    assert.equal(start.length, nearEnd.length);

    for (let i = 0; i < start.length; i++) {
      const a = start[i];
      const b = nearEnd[i];
      if (motion.id === "intrude") {
        // 亂入在循環接點處於畫面外且完全透明，視覺上不會跳動。
        assert.equal(a.opacity, 0);
        assert.equal(b.opacity, 0);
        assert.ok(Math.abs(a.x) > 1.2 && Math.abs(b.x) > 1.2);
      } else {
        assert.ok(Math.abs(a.x - b.x) < 0.01, `${motion.id} x 不連續`);
        assert.ok(Math.abs(a.y - b.y) < 0.01, `${motion.id} y 不連續`);
        assert.ok(Math.abs(a.scaleX - b.scaleX) < 0.02, `${motion.id} scaleX 不連續`);
        assert.ok(Math.abs(a.scaleY - b.scaleY) < 0.02, `${motion.id} scaleY 不連續`);
        assert.ok(Math.abs(a.opacity - b.opacity) < 0.01, `${motion.id} opacity 不連續`);
        assert.ok(angleDiff(a.rotation, b.rotation) < 0.02, `${motion.id} rotation 不連續`);
      }
    }
  }
});

test("各動作具備規格要求的動態特徵", () => {
  // 彈跳：落地壓扁（橫拉縱壓），升空 y 變小
  const bounceSamples = Array.from({ length: 100 }, (_, i) => bounce(i / 100)[0]);
  assert.ok(bounceSamples.some((s) => s.scaleX > 1.15 && s.scaleY < 0.85), "彈跳落地應壓扁");
  assert.ok(bounceSamples.some((s) => s.y < -0.05), "彈跳應跳離地面");

  // 搖晃：左右都有擺動角度
  const wobbleSamples = Array.from({ length: 100 }, (_, i) => wobble(i / 100)[0]);
  assert.ok(Math.min(...wobbleSamples.map((s) => s.rotation)) < -0.2);
  assert.ok(Math.max(...wobbleSamples.map((s) => s.rotation)) > 0.2);

  // 亂入：從左衝進、停在中央、往右衝出
  assert.ok(intrude(0)[0].x < -1);
  assert.equal(intrude(0.45)[0].x, 0);
  assert.equal(intrude(0.45)[0].opacity, 1);
  assert.ok(intrude(0.96)[0].x > 1);

  // 轉圈：走完一整圈（接近 2π）
  assert.equal(spin(0)[0].rotation, 0);
  assert.ok(spin(0.5)[0].rotation > 2.5 && spin(0.5)[0].rotation < 3.8);
  assert.ok(spin(0.999)[0].rotation > 6.2);

  // 心跳：有雙次放大峰值與回落
  const hb1 = heartbeat(0.09)[0].scaleX;
  const hb2 = heartbeat(0.19)[0].scaleX;
  const hbRest = heartbeat(0.4)[0].scaleX;
  assert.ok(hb1 > 1.15, "心跳第一拍應放大");
  assert.ok(hb2 > 1.1, "心跳第二拍應放大");
  assert.equal(hbRest, 1, "心跳間隙應回到原大小");

  // 分身：同時有多個縮小版本在彈跳
  const cloneItems = clones(0.3);
  assert.ok(cloneItems.length >= 4);
  assert.ok(cloneItems.every((c) => c.scaleX < 0.7 && c.scaleY < 0.7));
});
