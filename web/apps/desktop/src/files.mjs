// app://mj/ の URL から、読んでよいファイルを決める（electron に依存しないので vitest で試せる）。
import { extname, resolve, sep } from "node:path";

/** 画面を出す独自のスキームと、その中のただ 1 つのホスト。origin は app://mj（localStorage・Worker・fetch がふつうの https と同じに動く） */
export const SCHEME = "app";
export const HOST = "mj";
export const ORIGIN = `${SCHEME}://${HOST}`;

/** @type {Record<string, string>} */
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsonl": "application/x-ndjson; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ogg": "audio/ogg",
  ".woff2": "font/woff2",
  ".onnx": "application/octet-stream",
};

/**
 * URL → ファイル。models/ の下はモデルの写しのフォルダ、ほかは組み立てた画面のフォルダから。外へ出る道（..）・知らないホストは null
 * @param {string} url
 * @param {{ web: string, models: string }} roots
 * @returns {{ path: string, type: string } | null}
 */
export function fileFor(url, roots) {
  let u;
  let path;
  try {
    u = new URL(url);
    path = decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
  if (u.protocol !== `${SCHEME}:` || u.host !== HOST || path.includes("\0") || path.includes("\\") || path.includes(":")) return null;
  const models = path.startsWith("/models/");
  const root = resolve(models ? roots.models : roots.web);
  const file = resolve(root, `.${models ? path.slice("/models".length) : path}`);
  if (!file.startsWith(root + sep)) return null;
  return { path: file, type: TYPES[extname(file).toLowerCase()] ?? "application/octet-stream" };
}
