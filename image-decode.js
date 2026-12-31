/**
 * 讀取使用者的圖片：先看檔案開頭的尺寸和方向，太大的圖在解碼時就縮小，避免手機記憶體不足。
 * 不碰畫面，畫面在 app.js。
 */

/** 圖片長邊上限（像素）。 */
export const MAX_IMAGE_SIDE = 1024;

/** 讀一段 ASCII 文字，用來比對檔案格式的識別碼；超出範圍時回傳空字串。 */
function readAscii(bytes, start, length) {
  if (start < 0 || start + length > bytes.length) return "";
  let out = "";
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(bytes[start + i]);
  }
  return out;
}

/** 從 EXIF 的 TIFF 區塊找方向標籤（0x0112），回傳 1～8；讀不到就當作 1（不旋轉）。 */
function parseTiffOrientation(bytes, view, tiffStart, limitEnd) {
  if (tiffStart + 8 > limitEnd) return 1;
  const b0 = bytes[tiffStart];
  const b1 = bytes[tiffStart + 1];
  let little;
  if (b0 === 0x49 && b1 === 0x49) {
    little = true;
  } else if (b0 === 0x4d && b1 === 0x4d) {
    little = false;
  } else {
    return 1;
  }
  if (view.getUint16(tiffStart + 2, little) !== 42) return 1;
  // 目錄位置從 TIFF 區塊開頭算起。檔案可能只讀了一部分，每次取值前都要確認範圍。
  const ifdOffset = view.getUint32(tiffStart + 4, little);
  const ifdPos = tiffStart + ifdOffset;
  if (ifdPos + 2 > limitEnd) return 1;

  const entryCount = view.getUint16(ifdPos, little);
  for (let i = 0; i < entryCount; i++) {
    const entryPos = ifdPos + 2 + i * 12;
    if (entryPos + 12 > limitEnd) break;
    if (view.getUint16(entryPos, little) === 0x0112) {
      const value = view.getUint16(entryPos + 8, little);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

/** 從檔案前段位元組讀取 PNG、JPEG、WebP、GIF 的原始尺寸與 EXIF 方向。 */
export function parseImageHeader(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 10) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // PNG
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a &&
    readAscii(bytes, 12, 4) === "IHDR"
  ) {
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    return width > 0 && height > 0 ? { width, height, orientation: 1 } : null;
  }

  // GIF
  const gifSig = readAscii(bytes, 0, 6);
  if (gifSig === "GIF87a" || gifSig === "GIF89a") {
    const width = view.getUint16(6, true);
    const height = view.getUint16(8, true);
    return width > 0 && height > 0 ? { width, height, orientation: 1 } : null;
  }

  // WebP
  if (
    bytes.length >= 30 &&
    readAscii(bytes, 0, 4) === "RIFF" &&
    readAscii(bytes, 8, 4) === "WEBP"
  ) {
    const chunk = readAscii(bytes, 12, 4);
    if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = view.getUint16(26, true) & 0x3fff;
      const height = view.getUint16(28, true) & 0x3fff;
      return width > 0 && height > 0 ? { width, height, orientation: 1 } : null;
    }
    if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      return width > 0 && height > 0 ? { width, height, orientation: 1 } : null;
    }
    if (chunk === "VP8X") {
      const flags = bytes[20];
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      if (width <= 0 || height <= 0) return null;
      let orientation = 1;
      // 若 WebP 帶有 EXIF 區塊，嘗試讀取方向；若超過前段緩衝區則回退原解碼方式。
      if ((flags & 0x08) !== 0) {
        let pos = 12;
        let foundExif = false;
        while (pos + 8 <= bytes.length) {
          const id = readAscii(bytes, pos, 4);
          const size = view.getUint32(pos + 4, true);
          const dataStart = pos + 8;
          const dataEnd = dataStart + size;
          if (id === "EXIF") {
            if (dataEnd > bytes.length) return null;
            const tiffStart =
              readAscii(bytes, dataStart, 6) === "Exif\0\0" ? dataStart + 6 : dataStart;
            orientation = parseTiffOrientation(bytes, view, tiffStart, dataEnd);
            foundExif = true;
            break;
          }
          // WebP 區塊的資料長度若是奇數，後面會多補一個位元組。
          pos = dataEnd + (size & 1);
        }
        if (!foundExif) return null;
      }
      return { width, height, orientation };
    }
    return null;
  }

  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let pos = 2;
    let width = 0;
    let height = 0;
    let orientation = 1;

    while (pos + 1 < bytes.length) {
      if (bytes[pos] !== 0xff) break;
      while (pos < bytes.length && bytes[pos] === 0xff) pos++;
      if (pos >= bytes.length) break;

      const marker = bytes[pos++];
      if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;

      if (pos + 2 > bytes.length) break;
      const segLen = view.getUint16(pos, false);
      const segEnd = pos + segLen;
      if (segLen < 2 || segEnd > bytes.length) break;

      if (marker === 0xe1 && orientation === 1 && readAscii(bytes, pos + 2, 6) === "Exif\0\0") {
        orientation = parseTiffOrientation(bytes, view, pos + 8, segEnd);
      } else if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc &&
        segLen >= 7
      ) {
        height = view.getUint16(pos + 3, false);
        width = view.getUint16(pos + 5, false);
      }

      pos = segEnd;
    }

    return width > 0 && height > 0 ? { width, height, orientation } : null;
  }

  return null;
}

/** 依圖片尺寸與 EXIF 方向產生 createImageBitmap 的縮圖選項（只縮長邊、不放大）。 */
export function computeBitmapResizePlan(info, maxSide = MAX_IMAGE_SIDE) {
  if (!info || !info.width || !info.height) return null;
  // EXIF 方向 5 到 8 會讓寬高對調，要照轉正後的尺寸判斷哪一邊比較長。
  const swapped = info.orientation >= 5 && info.orientation <= 8;
  const orientedW = swapped ? info.height : info.width;
  const orientedH = swapped ? info.width : info.height;

  if (Math.max(orientedW, orientedH) <= maxSide) {
    return {
      options: { imageOrientation: "from-image" },
      orientedW,
      orientedH,
      resized: false,
    };
  }

  // 只指定長邊，讓瀏覽器自動依原比例計算另一邊，避免旋轉時變形。
  const options = {
    imageOrientation: "from-image",
    resizeQuality: "high",
  };
  if (orientedW >= orientedH) {
    options.resizeWidth = maxSide;
  } else {
    options.resizeHeight = maxSide;
  }
  return { options, orientedW, orientedH, resized: true };
}

/** 有些瀏覽器縮圖時會把旋轉過的照片壓扁，比例差超過 5% 就不採用。 */
function isBitmapAspectValid(bitmap, expectedW, expectedH) {
  if (!bitmap || !bitmap.width || !bitmap.height) return false;
  const expectedRatio = expectedW / expectedH;
  const actualRatio = bitmap.width / bitmap.height;
  return Math.abs(actualRatio - expectedRatio) / expectedRatio <= 0.05;
}

/** 優先在解碼階段用 createImageBitmap resize 縮圖，不支援或比例異常時退回原做法。 */
export async function decodeImageWithResize(
  file,
  {
    maxSide = MAX_IMAGE_SIDE,
    createBitmap = typeof createImageBitmap === "function" ? createImageBitmap : null,
    loadImageFallback,
  } = {}
) {
  let plan = null;
  if (createBitmap && typeof file?.slice === "function") {
    try {
      // 先讀前 256 KiB。資料不夠判斷尺寸時，仍可交給瀏覽器解碼整張圖。
      const headerBuf = await file.slice(0, 262144).arrayBuffer();
      plan = computeBitmapResizePlan(parseImageHeader(headerBuf), maxSide);
    } catch {
      plan = null;
    }
  }

  if (createBitmap && plan?.resized) {
    let resizedBitmap = null;
    try {
      resizedBitmap = await createBitmap(file, plan.options);
      if (isBitmapAspectValid(resizedBitmap, plan.orientedW, plan.orientedH)) {
        return resizedBitmap;
      }
      resizedBitmap?.close?.();
    } catch {
      resizedBitmap?.close?.();
    }
  }

  if (createBitmap) {
    try {
      return await createBitmap(file, { imageOrientation: "from-image" });
    } catch {
      // 瀏覽器不支援 createImageBitmap 或選項時退回 Image 解碼。
    }
  }

  if (typeof loadImageFallback === "function") {
    return await loadImageFallback(file);
  }
  throw new Error("無法解碼圖片");
}
