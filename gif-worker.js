// 在背景執行緒編碼 GIF，避免手機畫面卡住。
// 接收 app.js 送來的畫格，交給 gif.js 編碼，再回報進度、成品或錯誤。
import { encodeGif } from "./gif.js";

self.onmessage = (event) => {
  const { width, height, frames, maxColors = 256, preserveColors = [] } = event.data;
  try {
    const decodedFrames = frames.map((f) => ({
      rgba: new Uint8Array(f.buffer),
      delay: f.delay,
    }));
    const bytes = encodeGif(decodedFrames, {
      width,
      height,
      maxColors,
      loop: 0,
      preserveColors,
      onProgress(progress) {
        self.postMessage({ type: "progress", progress });
      },
    });
    // 第二個參數把整塊記憶體交回主執行緒，送出後這裡就不能再讀它。
    self.postMessage({ type: "done", buffer: bytes.buffer }, [bytes.buffer]);
  } catch (error) {
    self.postMessage({
      type: "error",
      message: error?.message || "GIF 編碼失敗",
    });
  }
};
