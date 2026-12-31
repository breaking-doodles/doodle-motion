/**
 * 做 GIF 的流程：支援取消、Worker 失敗時改用主執行緒、檔案太大時減色重做。
 * 編碼器在 gif.js，畫面在 app.js。
 */

/** GIF 大小上限，超過就減少色數重做一次。 */
export const MAX_GIF_BYTES = 5 * 1024 * 1024;
/** 重做時使用的色數。 */
export const REDUCED_MAX_COLORS = 64;

/** 使用者按取消時丟出的錯誤；名稱固定是 AbortError，畫面靠它分辨「取消」和「失敗」。 */
export function createAbortError() {
  const err = new Error("已取消製作 GIF");
  err.name = "AbortError";
  return err;
}

/** 每個耗時步驟前後呼叫，已取消就立刻中斷。 */
export function throwIfAborted(signal) {
  if (signal?.aborted) throw createAbortError();
}

/** 畫格交給 Worker 後，原本的記憶體會被清空；清空就要重新產生。 */
function hasDetachedFrames(frames) {
  if (!Array.isArray(frames) || frames.length === 0) return true;
  return frames.some((f) => !f?.rgba || f.rgba.buffer.byteLength === 0);
}

/**
 * 產生畫格 → 編碼 → 太大就減色重做一次，回傳 GIF 的位元組。
 * captureFrames、encodeWorker、encodeFallback 由外面傳入，所以測試不需要瀏覽器。
 * 進度分配：產生畫格佔 20%，編碼佔 80%。
 */
export async function runGifExportPipeline({
  captureFrames,
  encodeWorker,
  encodeFallback,
  signal,
  onStage,
  onProgress,
  maxBytes = MAX_GIF_BYTES,
  primaryColors = 256,
  reducedColors = REDUCED_MAX_COLORS,
}) {
  const encodePass = async (maxColors, existingFrames, isRetry) => {
    throwIfAborted(signal);
    let frames = existingFrames;

    if (hasDetachedFrames(frames)) {
      onStage?.(isRetry ? "retrying" : "capturing");
      frames = await captureFrames(signal, (p) => onProgress?.(p * 0.2));
    }
    throwIfAborted(signal);

    onStage?.(isRetry ? "retrying" : "encoding");
    let bytes;
    try {
      bytes = await encodeWorker(frames, {
        maxColors,
        signal,
        onProgress: (p) => onProgress?.(0.2 + p * 0.8),
      });
    } catch (workerErr) {
      if (workerErr?.name === "AbortError" || signal?.aborted) {
        throw createAbortError();
      }
      // Worker 轉移 buffer 後才失敗時，重新產生畫格再走主執行緒備援。
      if (hasDetachedFrames(frames)) {
        onStage?.("fallback-capturing");
        frames = await captureFrames(signal, (p) => onProgress?.(p * 0.2));
        throwIfAborted(signal);
      }
      onStage?.("fallback-encoding");
      bytes = await encodeFallback(frames, {
        maxColors,
        signal,
        onProgress: (p) => onProgress?.(0.2 + p * 0.8),
      });
    }

    throwIfAborted(signal);
    return { bytes, frames };
  };

  let { bytes, frames } = await encodePass(primaryColors, null, false);

  if (bytes.byteLength > maxBytes && reducedColors < primaryColors) {
    throwIfAborted(signal);
    const retry = await encodePass(reducedColors, frames, true);
    // 減色後只採用較小的檔案。兩份都超過目標時，仍會回傳其中一份。
    if (retry.bytes.byteLength < bytes.byteLength) {
      bytes = retry.bytes;
    }
  }

  throwIfAborted(signal);
  return bytes;
}
