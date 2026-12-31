/** 本機預覽：npm start，然後開 http://127.0.0.1:4192/doodle-motion/ 。只開給這台電腦。 */
// 從專案根目錄提供 index.html 和靜態檔案，沿用正式站的子路徑，方便檢查相對路徑。
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const base = "/doodle-motion/";
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2" };

createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, "http://local").pathname);
    if (!path.startsWith(base)) throw new Error("not found");
    const file = resolve(root, path.slice(base.length) || "index.html");
    // 先把路徑整理成絕對路徑，再連同目錄分隔符號一起比對，避免把同名前綴的其他目錄也算進來。
    if (!file.startsWith(root + sep)) throw new Error("not found");
    const body = await readFile(file);
    res.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" }).end(body);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("找不到檔案");
  }
}).listen(4192, "127.0.0.1", () => console.log("http://127.0.0.1:4192" + base));
