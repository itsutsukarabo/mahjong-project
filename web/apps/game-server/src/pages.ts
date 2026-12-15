// 画面（replay の組み立てたもの）を、対戦と同じ所から配る（GAME_UI §10.2.15）。
// 配るのは、起動した時にフォルダの中で見つけたファイルだけ：頼まれた道をファイルの道に直さない（.. や別名で外を読まれない）
import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsonl": "application/x-ndjson; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ogg": "audio/ogg",
  ".woff2": "font/woff2",
};

/** 読み込めるのは自分の所のものだけ（アプリの CSP と同じ：desktop の main.mjs）。ほかの頁の枠の中にも出させない。
 * worker の `blob:` は音（Tone.js）の刻みのため：断ると、エラーの窓は出ないまま BGM だけが鳴らない */
export const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self'; connect-src 'self' blob: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

interface Page {
  path: string;
  type: string;
  size: number;
}

/** フォルダの中のファイル：「/assets/x.js」→ ファイル。記号リンク・点で始まる名前は入れない */
export function listPages(dir: string): Map<string, Page> {
  const out = new Map<string, Page>();
  const walk = (d: string, url: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const path = join(d, e.name);
      if (e.isDirectory()) walk(path, `${url}${e.name}/`);
      else if (e.isFile()) out.set(url + e.name, { path, type: TYPES[extname(e.name).toLowerCase()] ?? "application/octet-stream", size: statSync(path).size });
    }
  };
  if (!existsSync(join(dir, "game.html"))) throw new Error(`${dir} has no game.html: build the screen first`);
  walk(dir, "/");
  return out;
}

const COMMON = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "content-security-policy": CSP };
/** 入口。友人に渡す URL は「/」だけで足りる（招待の URL は game.html?online=1#room=…） */
const HOME = "/game.html?online=1";

export function servePages(pages: Map<string, Page>, req: IncomingMessage, res: ServerResponse): void {
  const plain = (status: number, headers: Record<string, string> = {}) => {
    res.writeHead(status, { ...COMMON, "content-length": "0", ...headers });
    res.end();
  };
  if (req.method !== "GET" && req.method !== "HEAD") return plain(405, { allow: "GET, HEAD" });
  let path: string;
  try {
    path = decodeURIComponent((req.url ?? "/").split("?")[0]!);
  } catch {
    return plain(400);
  }
  if (path === "/") return plain(302, { location: HOME });
  const p = pages.get(path);
  if (!p) return plain(404);
  // assets の名前には中身の hash が入っている。ほかは毎回取り直す（入れ替えた後に古い頁が残らない）
  res.writeHead(200, { ...COMMON, "content-type": p.type, "content-length": String(p.size), "cache-control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache" });
  if (req.method === "HEAD") return void res.end();
  const s = createReadStream(p.path);
  s.on("error", () => res.destroy());
  res.on("close", () => s.destroy());
  s.pipe(res);
}
