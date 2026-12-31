<p align="center">
  <img src="assets/logo/logo-mark.svg" alt="亂入中 Breaking Doodles" width="84" />
</p>

<h1 align="center">亂入中 Breaking Doodles｜塗鴉動起來</h1>

<p align="center">
  給展覽觀眾用手機開，畫一張塗鴉或選一張圖做成循環 GIF 發限動。<br />
  <strong>圖片只留在手機裡，不會上傳。</strong>
</p>

<p align="center">
  <img alt="No upload" src="https://img.shields.io/badge/Images-stay_on_device-40c2c2?style=flat-square" />
  <img alt="Vanilla JS" src="https://img.shields.io/badge/Frontend-ES_Modules-40c2c2?style=flat-square" />
  <img alt="Pure JS GIF" src="https://img.shields.io/badge/GIF89a-pure_JS-e35097?style=flat-square" />
  <img alt="No build" src="https://img.shields.io/badge/Build-not_needed-414141?style=flat-square" />
</p>

<p align="center">
  <a href="https://breaking-doodles.github.io/doodle-motion/"><strong>開啟塗鴉動起來</strong></a>　·　
  <a href="#能做什麼">能做什麼</a>　·　
  <a href="#快速開始">快速開始</a>　·　
  <a href="#專案結構">專案結構</a>　·　
  <a href="#維護">維護</a>
</p>

<img src="docs/images/animate.png" alt="塗鴉動起來：預覽動作和背景" />

---

## 能做什麼

打開首頁可選「畫一張」或「選一張圖」，即時預覽動作與背景，最後在手機本機直接產出循環 GIF。

| | 功能 | 說明 |
|---|---|---|
| ✏️ | **現場畫塗鴉** | 六種品牌色、三種筆刷粗細、橡皮擦、復原與確認清空，透明底輸出 |
| 🖼️ | **從相簿選圖** | 支援 PNG、JPEG、WebP，自動修正方向、裁掉透明邊，照片自動加圓角白邊貼紙 |
| 🎞️ | **六種循環動作** | 彈跳、搖晃、亂入、轉圈、心跳、分身，全部首尾相接不斷點 |
| 🎨 | **背景與裝飾** | 霧白、青白漸層網點、粉紅、炭灰四種背景，可開關「吉祥物一起亂入」與「亂入中」字標 |
| 📐 | **貼文／限動版型** | 支援貼文 1:1（480 × 480）與限動 9:16（405 × 720），限動自動避開上下 13% 介面區 |
| ⚡ | **本機純 JS 產 GIF** | 內建 GIF89a 編碼器與 Web Worker，顯示進度並可取消，不需伺服器 |
| 📤 | **存檔與分享** | 檔名 `breaking-doodles-<動作>.gif`，支援手機原生分享與長按儲存 |
| 🟢 | **乖乖彩蛋** | 在首頁吉祥物區 3 秒內連點 5 下，會叫出綠色乖乖零食包直接進入「動起來」畫面，可照常選動作與做成 GIF |
| 🟢 | **404 彩蛋** | 在 404 頁點中間的「0」，它會變成乖乖，再被兩隻吉祥物吃掉。再點一次復原 |

> [!IMPORTANT]
> LINE、Facebook、Instagram 的內建瀏覽器無法直接下載 GIF，請長按成品儲存，或改用 Safari、Chrome 開啟。若裝置設定「減少動態」，預覽會先停住並提供「播放」鈕。

## 運作方式

```mermaid
flowchart LR
  A[畫一張塗鴉] --> C[自動裁邊／貼紙化]
  B[從相簿選圖] --> C
  C --> D[即時預覽動作與背景]
  D --> E[Web Worker 編碼 GIF89a]
  E --> F[存 GIF 或分享]
```

所有繪圖與 GIF 編碼全程在瀏覽器內完成，頁面 CSP 設定 `connect-src 'none'`，程式無法將圖片送出裝置。

---

## 快速開始

線上版直接開 https://breaking-doodles.github.io/doodle-motion/ 。要在自己電腦上開發，需要 **Node.js 20 以上**，不用安裝套件。

```powershell
npm start    # 本機預覽，開啟 http://127.0.0.1:4192/doodle-motion/
npm test     # 執行全部單元與網站檢查
```

---

## 專案結構

有 ★ 的是最常改的檔案。

```text
doodle-motion/
├── motions.js           # ★ 六種循環動作純函式
├── scene.js             # ★ 場景繪圖、圖片裁邊與安全區計算
├── gif.js               # ★ 純 JS GIF89a 編碼器（不碰 DOM）
├── gif-worker.js        # Web Worker 背景編碼入口
├── draw.js              # 透明底畫圖板（滑鼠、觸控、觸控筆）
├── app.js               # 四步驟流程、進度、存檔與分享
├── image-decode.js      # 讀圖片尺寸與方向，大圖先縮小
├── gif-export.js        # 做 GIF 的流程：取消、備援、減色重做
├── page-history.js      # 返回鍵與步驟紀錄
├── index.html           # 頁面與連結分享 meta 標籤
├── 404.html             # 找不到頁面
├── styles/              # 共用元件 kit.css、本工具樣式 tool.css
├── assets/              # 從 doodle-brand 複製的素材，不要直接改
├── fonts/               # 字型與授權
├── tests/               # 動作、場景、GIF 解碼還原與網站檢查
├── tools/preview.mjs    # 本機預覽伺服器
└── docs/SPEC.md         # 規格說明
```

---

## 維護

> [!WARNING]
> 合併到 `main` 會直接更新線上。請先開分支，通過測試後再發 Pull Request。

- 上線前執行 `npm run brand:check`，確認素材與 `doodle-brand` 一致（兩個倉庫放在同一層）。
- 每天 09:27 GitHub Actions 會自動同步素材並部署。
- 開發規則見 [`AGENTS.md`](AGENTS.md)。

## 授權

字型 Sarasa Mono TC 與 GenSekiGothic TW 採 SIL Open Font License 1.1，授權檔位於 `fonts/`。
