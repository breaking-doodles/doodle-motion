// 直接讀取 index.html、樣式和腳本，離線檢查站內資源、分享預覽圖與手機版面。
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";

const url = (name) => new URL(`../${name}`, import.meta.url);
const read = (name) => readFileSync(url(name), "utf8");
const html = read("index.html");

// 正規表示式會連註解一起掃描。說明檔案用途時，避免寫出完整的引用語法。
test("頁面引用的檔案都存在，沒有外部資源", () => {
  for (const [, ref] of html.matchAll(/\b(?:href|src)="([^"#][^"]*)"/g)) {
    if (ref.startsWith("/doodle-portal/") || /^https:\/\/www\.(instagram|facebook)\.com\/nyustdmd\/?$/i.test(ref)) continue; // 社群連結
    assert.doesNotMatch(ref, /^(?:https?:)?\/\//);
    assert.ok(existsSync(url(ref)), ref);
  }
  for (const [, ref] of read("styles/fonts.css").matchAll(/url\(([^)]+)\)/g)) {
    assert.ok(existsSync(url("styles/" + ref.replace(/['"]/g, ""))), ref);
  }
});

test("程式不連到外部網站", () => {
  for (const name of readdirSync(url(".")).filter((f) => f.endsWith(".js") && f !== "qrcode.js")) {
    assert.doesNotMatch(read(name), /fetch\(\s*["'`]https?:|import\(?\s*["']https?:|sendBeacon|XMLHttpRequest|WebSocket/, name);
  }
});

test("分享標籤和 1200 × 630 預覽圖都在", () => {
  assert.ok(html.includes('property="og:image" content="https://breaking-doodles.github.io/doodle-motion/assets/share.png"'));
  assert.ok(html.includes('property="og:title" content="亂入中塗鴉動起來"'));
  const png = readFileSync(url("assets/share.png"));
  assert.equal(png.toString("ascii", 1, 4), "PNG");
  // PNG 檔頭從第 16 和 20 個位元組偏移處分別記錄寬和高，各占四個位元組。
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
});

test("手機橫放時成品圖片有最低高度上限，不會縮到看不見", () => {
  const css = read("styles/tool.css");
  assert.match(css, /\.stage-frame\.is-result img\s*\{[^}]*max-height:\s*max\(180px,\s*calc\(var\(--vh\) - 320px\)\)/);
});

// 共用樣式每天自動同步並上線，新版多用一張圖而這裡沒有時，要在部署前擋下來。
test("樣式引用的圖片和字體都存在", () => {
  for (const css of ["styles/kit.css", "styles/tool.css"]) {
    const base = new URL(`../${css}`, import.meta.url);
    for (const [, ref] of readFileSync(base, "utf8").matchAll(/url\(["']?([^"')]+)["']?\)/g)) {
      if (ref.startsWith("data:") || ref.startsWith("%23")) continue; // 寫在樣式裡的圖
      assert.ok(existsSync(new URL(ref, base)), `${css}：${ref}`);
    }
  }
});

test("乖乖彩蛋圖檔存在、首頁吉祥物區可連點且不使用 fetch", () => {
  assert.ok(existsSync(url("assets/mascots/snack-bag.svg")));
  const css = read("styles/tool.css");
  const heroRule = css.match(/\.hero-motion\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.doesNotMatch(heroRule, /pointer-events:\s*none/);
  assert.match(heroRule, /user-select:\s*none/);
  assert.match(heroRule, /touch-action:\s*manipulation/);
  assert.doesNotMatch(read("app.js"), /\bfetch\s*\(/);
});
