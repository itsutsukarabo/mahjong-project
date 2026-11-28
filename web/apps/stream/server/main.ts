// 配信画面のサーバー（docs/spec/STREAM_UI.md §2）。学習の runs/<実験名>/ を読み取り専用で見張り、変わった分を
// WebSocket で画面に送る。画面（dist/）と牌譜も配る。この PC の中（127.0.0.1）からだけ受け付ける。
//
//   node server/main.ts --run <runs/<実験名> のフォルダ> [--port 5180] [--mode greedy|sample] [--poll 1000]
//   node server/main.ts --config <設定ファイル.json>   （{"run": "...", "port": 5180, "mode": "greedy", "poll": 1000}）
//
// 学習のフォルダの場所に既定値はない（指定がなければ止まる）。ファイルには書き込まない。
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import type { Mode } from "../shared/protocol.ts";
import { RunWatcher } from "./watch.ts";

interface Options {
  run: string;
  port: number;
  mode: Mode;
  poll: number;
  dist: string;
}

function usage(msg: string): never {
  console.error(`${msg}\nusage: node server/main.ts --run <runs/<実験名>> [--port 5180] [--mode greedy|sample] [--poll 1000]\n       node server/main.ts --config <file.json>`);
  process.exit(2);
}

function parseArgs(argv: string[]): Options {
  const a = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    if (k === "--") continue;
    if (!k.startsWith("--")) usage(`unknown argument: ${k}`);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) usage(`missing value for ${k}`);
    a.set(k.slice(2), v);
    i++;
  }
  let cfg: Record<string, unknown> = {};
  const cfgPath = a.get("config");
  if (cfgPath) {
    try {
      cfg = JSON.parse(readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
    } catch (e) {
      usage(`cannot read the config file: ${String(e)}`);
    }
  }
  const pick = (k: string) => a.get(k) ?? (cfg[k] === undefined ? undefined : String(cfg[k]));
  const run = pick("run");
  if (!run) usage("the training run folder (--run or \"run\" in the config file) is required");
  // 設定ファイルの中の相対パスは、設定ファイルの場所から
  const runDir = resolve(cfgPath && !a.has("run") ? dirname(resolve(cfgPath)) : process.cwd(), run);
  if (!existsSync(runDir) || !statSync(runDir).isDirectory()) usage(`not a folder: ${runDir}`);
  const mode = pick("mode") ?? "greedy";
  if (mode !== "greedy" && mode !== "sample") usage(`--mode must be greedy or sample (got ${mode})`);
  const port = Number(pick("port") ?? 5180);
  const poll = Number(pick("poll") ?? 1000);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) usage(`bad port: ${port}`);
  if (!(poll >= 100)) usage(`bad poll interval (ms, >= 100): ${poll}`);
  const here = dirname(fileURLToPath(import.meta.url));
  return { run: runDir, port, mode, poll, dist: resolve(pick("dist") ?? join(here, "..", "dist")) };
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

/** この PC の中から、この PC の名前（127.0.0.1・localhost）で来たものだけ（DNS の書き換えで外のページから読まれないように） */
function allowed(req: IncomingMessage, port: number): boolean {
  if (!LOOPBACK.has(req.socket.remoteAddress ?? "")) return false;
  const host = req.headers.host ?? "";
  if (![`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host)) return false;
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== "null" && ![`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`].includes(origin)) return false;
  return true;
}

function main(): void {
  const opt = parseArgs(process.argv.slice(2));
  if (!existsSync(join(opt.dist, "index.html"))) usage(`the page is not built (${opt.dist}): run "pnpm --filter @mj/stream build"`);
  const watcher = new RunWatcher(opt.run);
  const clients = new Set<WebSocket>();
  const send = (ws: WebSocket, msg: unknown) => ws.send(JSON.stringify(msg));

  const serveFile = (res: ServerResponse, path: string) => {
    res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" });
    res.end(readFileSync(path));
  };

  const server = createServer((req, res) => {
    if (!allowed(req, opt.port)) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const api = /^\/api\/(log|annot)$/.exec(url.pathname);
    if (api) {
      const text = watcher.readSample(url.searchParams.get("id") ?? "", api[1] as "log" | "annot");
      if (text === null) res.writeHead(404).end();
      else {
        res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
        res.end(text);
      }
      return;
    }
    // 画面（dist/ の中だけ）
    const rel = normalize(decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname)).replace(/^([/\\])+/, "");
    const path = resolve(opt.dist, rel);
    if (!path.startsWith(opt.dist + sep) || !existsSync(path) || !statSync(path).isFile()) {
      res.writeHead(404).end();
      return;
    }
    serveFile(res, path);
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    if (!allowed(req, opt.port) || new URL(req.url ?? "/", "http://127.0.0.1").pathname !== "/ws") {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      clients.add(ws);
      for (const m of watcher.snapshot(opt.mode)) send(ws, m);
      ws.on("close", () => clients.delete(ws));
    });
  });

  let lastName: string | null = null;
  const tick = () => {
    try {
      const msgs = watcher.poll();
      if (watcher.name !== lastName) {
        lastName = watcher.name;
        msgs.unshift({ type: "hello", name: watcher.name, defaultMode: opt.mode });
      }
      for (const ws of clients) for (const m of msgs) send(ws, m);
    } catch (e) {
      console.error("poll failed:", e);
    }
  };
  tick();
  setInterval(tick, opt.poll);
  server.listen(opt.port, "127.0.0.1", () => {
    console.log(`stream: http://127.0.0.1:${opt.port}/  (mode ${opt.mode}, poll ${opt.poll} ms)`);
  });
}

main();
