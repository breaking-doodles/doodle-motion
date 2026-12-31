// 在背景執行緒編碼 GIF，避免手機畫面卡住。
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
    self.postMessage({ type: "done", buffer: bytes.buffer }, [bytes.buffer]);
  } catch (error) {
    self.postMessage({
      type: "error",
      message: error?.message || "GIF 編碼失敗",
    });
  }
};
