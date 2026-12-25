// 配信画面のサーバー（docs/spec/STREAM_UI.md §2）。学習の runs/<実験名>/ を読み取り専用で見張り、変わった分を
// WebSocket で画面に送る。画面（dist/）と牌譜も配る。この PC の中（127.0.0.1）からだけ受け付ける。
//
//   node server/main.ts --run <runs/<実験名> のフォルダ> [--run <次の実験> ...] [--port 5180] [--mode greedy|sample] [--poll 1000] [--gen http://127.0.0.1:8790 | none]
//   node server/main.ts --config <設定ファイル.json>   （{"run": ["...", "..."], "port": 5180, "mode": "greedy", "poll": 1000}。run は1つなら文字列でもよい）
//
// --run は段の順に何度でも書ける（段を切り替えると新しい実験になるので、つなげて見せる）。最後が今の実験で、牌譜はそこから流す。
//
// 学習のフォルダの場所に既定値はない（指定がなければ止まる）。ファイルには書き込まない。
import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import type { Mode } from "../shared/protocol.ts";
import { DEFAULT_GEN, NotReady, fetchJson, resolveGen, slimGame, slimStatus } from "./gen.ts";
import { playingLine } from "./playing.ts";

import { checkRemoteMain, checkWasm, remoteMain } from "./wasm-check.ts";
import { RunWatcher, parseBehaviorMetrics } from "./watch.ts";

interface Options {
  runs: string[];
  /** 打ち方の指標で出す指標（設定ファイルの behavior_metrics：ルール → key の一覧。オーナー 2026-12-25）。null なら全部出す */
  behaviorMetrics: Record<string, string[]> | null;
  port: number;
  mode: Mode;
  poll: number;
  dist: string;
  /** 牌譜再生画面（apps/replay）の dist。/replay/ で配る（今の局面を牌譜再生画面で開くリンクのため。同じオリジンなので牌譜を読める） */
  replay: string;
  /** 配信用の牌譜を作るサーバー（http://127.0.0.1:<port>。既定は 127.0.0.1:8790。--gen none なら null で samples の牌譜だけを流す） */
  gen: string | null;
  /** 頼む先の決まり方：default（--gen なし）・arg（--gen <URL>）・none（--gen none） */
  genSource: "default" | "arg" | "none";
  /** そのサーバーに次の1局を頼むときに待つ時間（ms） */
  genTimeout: number;
  /** 画面の重さのまとめ（?perflog=1 の画面が送る）を1行ずつ書くファイル（STREAM_UI §3.10）。なければ受け取って捨てる */
  perfLog: string | null;
}

function usage(msg: string): never {
  console.error(`${msg}\nusage: node server/main.ts --run <runs/<実験名>> [--port 5180] [--mode greedy|sample] [--poll 1000]\n       node server/main.ts --config <file.json>`);
  process.exit(2);
}

function parseArgs(argv: string[]): Options {
  const a = new Map<string, string>();
  const runArgs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    if (k === "--") continue;
    if (!k.startsWith("--")) usage(`unknown argument: ${k}`);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) usage(`missing value for ${k}`);
    if (k === "--run") runArgs.push(v);
    else a.set(k.slice(2), v);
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
  // 実験のフォルダ：引数の --run（書いた順）、なければ設定ファイルの run（文字列か配列）。設定ファイルの中の相対パスは設定ファイルの場所から
  const cfgRun = cfg.run;
  const fromCfg = typeof cfgRun === "string" ? [cfgRun] : Array.isArray(cfgRun) ? cfgRun.filter((x): x is string => typeof x === "string") : [];
  const base = runArgs.length > 0 || !cfgPath ? process.cwd() : dirname(resolve(cfgPath));
  const runs = (runArgs.length > 0 ? runArgs : fromCfg).map((r) => resolve(base, r));
  if (runs.length === 0) usage("the training run folder (--run or \"run\" in the config file) is required");
  for (const r of runs) if (!existsSync(r) || !statSync(r).isDirectory()) usage(`not a folder: ${r}`);
  if (new Set(runs).size !== runs.length) usage("the same run folder is given twice");
  const mode = pick("mode") ?? "greedy";
  if (mode !== "greedy" && mode !== "sample") usage(`--mode must be greedy or sample (got ${mode})`);
  const port = Number(pick("port") ?? 5180);
  const poll = Number(pick("poll") ?? 1000);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) usage(`bad port: ${port}`);
  if (!(poll >= 100)) usage(`bad poll interval (ms, >= 100): ${poll}`);
  const here = dirname(fileURLToPath(import.meta.url));
  // 牌譜を作るサーバー：既定で 127.0.0.1:8790 に頼む。--gen none で頼まない。--gen <URL> はこの PC の中（127.0.0.1・localhost）だけ
  const g = resolveGen(pick("gen"), process.env.MJ_STREAM_DEFAULT_GEN);
  if ("error" in g) usage(g.error);
  const gen = g.gen;
  const genSource = g.source;
  const genTimeout = Number(pick("gen-timeout") ?? 10000);
  if (!(genTimeout >= 100)) usage(`bad --gen-timeout (ms): ${genTimeout}`);
  const perfLog = pick("perf-log") ?? null;
  // 打ち方の指標で出す指標（設定ファイルだけ。起動し直すと読み直す）。知らない名前は出さないだけで、起動は止めない
  const bm = parseBehaviorMetrics(cfg.behavior_metrics);
  if ("error" in bm) usage(`bad config file: ${bm.error}`);
  if (bm.unknown.length > 0) console.warn(`behavior_metrics: unknown metric names (not shown): ${bm.unknown.join(", ")}`);
  if (bm.map) console.log(`behavior_metrics: ${Object.entries(bm.map).map(([k, v]) => `${k} → ${v.join(", ") || "(none)"}`).join(" / ")}`);
  return { behaviorMetrics: bm.map, perfLog: perfLog ? resolve(perfLog) : null, gen, genSource, genTimeout, runs, port, mode, poll, dist: resolve(pick("dist") ?? join(here, "..", "dist")), replay: resolve(pick("replay") ?? join(here, "..", "..", "replay", "dist")) };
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
  // BGM の楽器の録音（@mj/audio の sounds/。Vite が dist/assets/ に写す。STREAM_UI §3.9）
  ".ogg": "audio/ogg",
  // 同梱の字体（@mj/fonts。STREAM_UI §3.14）
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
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
  // WASM を作ったときの mj-core などのコミットと、今のコミットを比べる（違えば知らせるだけで、起動は続ける）
  {
    const here = dirname(fileURLToPath(import.meta.url));
    const root = resolve(here, "..", "..", "..", "..");
    const pkg = join(root, "web", "packages", "engine", "pkg");
    const warn = (xs: string[]) => xs.forEach((w) => console.warn(`注意：${w}`));
    warn(checkWasm(root, pkg, opt.dist));
    // 手元の origin/main は古いことがあるので、GitHub の main の先頭も裏で聞く（起動は待たせない）。牌譜を作るサーバーを使わない
    // ときは聞かない（--gen none。テストのたびにネットに出ないため）
    if (opt.gen !== null) void remoteMain(root).then((tip) => warn(checkRemoteMain(root, pkg, tip)));
  }
  // 実験ごとに見張る。牌譜は今の実験（最後）からだけ
  const watchers = opt.runs.map((r, i) => new RunWatcher(r, i, i === opt.runs.length - 1, opt.behaviorMetrics));
  const watcher = watchers[watchers.length - 1]!;
  // 牌譜を作るサーバーから受け取った局を、直近 30 局だけ覚える（牌譜再生画面のリンク・局面の写しで、もう一度読めるように）
  const live = new Map<string, { log: string; annot: string }>();
  let liveCount = 0;
  const hello = () => ({ type: "hello", runs: watchers.map((w) => w.name), defaultMode: opt.mode, gen: opt.gen !== null });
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
    // 画面の重さのまとめ（?perflog=1）。どのブラウザか（OBS・Chrome）は User-Agent で分ける。1 件は 4 KB まで
    if (url.pathname === "/api/perf" && req.method === "POST") {
      let body = "";
      req.on("data", (d: Buffer) => {
        if (body.length < 4096) body += String(d);
      });
      req.on("end", () => {
        try {
          const v = JSON.parse(body) as Record<string, unknown>;
          if (opt.perfLog) appendFileSync(opt.perfLog, `${JSON.stringify({ ...v, ua: String(req.headers["user-agent"] ?? "").slice(0, 200) })}\n`);
          res.writeHead(204).end();
        } catch {
          res.writeHead(400).end();
        }
      });
      return;
    }
    // 画面が局を流し始めた：コンソールに 1 行（どこから取ったか・モデル名・更新の番号。server/playing.ts）
    if (url.pathname === "/api/playing" && req.method === "POST") {
      let body = "";
      req.on("data", (d: Buffer) => {
        if (body.length < 2048) body += String(d);
      });
      req.on("end", () => {
        let line: string | null = null;
        try {
          line = playingLine(JSON.parse(body));
        } catch {
          line = null;
        }
        if (line) console.log(line);
        res.writeHead(line ? 204 : 400).end();
      });
      return;
    }
    // 牌譜を作るサーバーへの取り次ぎ（時間を区切る。つながらない・遅い・エラーは 502／504、作り置きがないときは 503 で返し、画面は予備の牌譜を流す）
    const genApi = /^\/api\/gen\/(next|status)$/.exec(url.pathname);
    if (genApi) {
      const json = (code: number, body: unknown) => {
        res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify(body));
      };
      if (!opt.gen) return json(404, { error: "no generator (--gen)" });
      const which = genApi[1]!;
      fetchJson(`${opt.gen}/api/${which}`, which === "next" ? opt.genTimeout : Math.min(3000, opt.genTimeout))
        .then((v) => {
          if (which === "status") return json(200, slimStatus(v));
          const g = slimGame(v);
          if (!g) return json(502, { error: "bad response from the generator" });
          const key = `live-${++liveCount}`;
          live.set(key, { log: g.log, annot: g.annot });
          for (const k of live.keys()) if (live.size > 30) live.delete(k);
          return json(200, { ...g, key });
        })
        .catch((e: unknown) => {
          // 作り置きがない：503 と、いつ頼み直せばよいか（retry_after 秒）をそのまま返す
          if (e instanceof NotReady) return json(503, { error: "not_ready", retryAfter: e.retryAfter });
          const timeout = (e as Error)?.name === "AbortError";
          return json(timeout ? 504 : 502, { error: timeout ? "timeout" : "unavailable" });
        });
      return;
    }
    const api = /^\/api\/(log|annot)$/.exec(url.pathname);
    if (api) {
      const id = url.searchParams.get("id") ?? "";
      const l = live.get(id);
      const text = l ? (api[1] === "log" ? l.log : l.annot) : watcher.readSample(id, api[1] as "log" | "annot");
      if (text === null) res.writeHead(404).end();
      else {
        res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
        res.end(text);
      }
      return;
    }
    // 画面（dist/ の中だけ）。/replay/ の下は牌譜再生画面の dist の中だけ
    const isReplay = url.pathname === "/replay" || url.pathname.startsWith("/replay/");
    const baseDir = isReplay ? opt.replay : opt.dist;
    const sub = isReplay ? url.pathname.slice("/replay".length) : url.pathname;
    const rel = normalize(decodeURIComponent(sub === "" || sub === "/" ? "/index.html" : sub)).replace(/^([/\\])+/, "");
    const path = resolve(baseDir, rel);
    if (!path.startsWith(baseDir + sep) || !existsSync(path) || !statSync(path).isFile()) {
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
      send(ws, hello());
      for (const w of watchers) for (const m of w.snapshot()) send(ws, m);
      ws.on("close", () => clients.delete(ws));
    });
  });

  let lastNames = "";
  const tick = () => {
    try {
      const msgs: unknown[] = watchers.flatMap((w) => w.poll());
      const names = JSON.stringify(watchers.map((w) => w.name));
      if (names !== lastNames) {
        lastNames = names;
        msgs.unshift(hello());
      }
      for (const ws of clients) for (const m of msgs) send(ws, m);
    } catch (e) {
      console.error("poll failed:", e);
    }
  };
  tick();
  setInterval(tick, opt.poll);
  server.listen(opt.port, "127.0.0.1", () => {
    console.log(`stream: http://127.0.0.1:${opt.port}/  (runs ${opt.runs.length}, mode ${opt.mode}, poll ${opt.poll} ms${opt.gen ? `, gen ${opt.gen}` : ""})`);
    if (!opt.gen) {
      // --gen none：保存した牌譜（新しい更新のもの）だけを流すことを知らせる
      console.warn(`注意：--gen none。保存した牌譜（samples/ の新しい更新のもの）だけを流します。最新のモデルで今打った局を流すには --gen を外すか --gen ${DEFAULT_GEN}`);
    } else if (opt.genSource === "default") {
      console.log(`gen: ${opt.gen} (default; --gen none to turn off). 牌譜を作るサーバーが動いていなければ保存した牌譜を流し、動き出したら今打った局に戻ります`);
    }
  });
}

main();
