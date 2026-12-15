// オンライン対戦のサーバーを起動する（GAME_UI §10.2.11）：node src/main.ts（設定は .env か環境変数：.env.example）。
// node がそのまま読めない部品（@mj/engine の TS）を使うので、vite で 1 つにまとめて動かす（pnpm serve）
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import buildInfo from "@mj/engine/build-info";
import { NO_PACING } from "@mj/engine/pacing";
import { loadConfig } from "./config.ts";
import { Hub } from "./hub.ts";
import { Budget, MESSAGE_MAX_BYTES } from "./messages.ts";
import { Rooms } from "./rooms.ts";

const cfg = loadConfig();
const rooms = new Rooms(Date.now, { maxRooms: 50, idleMs: cfg.roomIdleMs });
// 待ちなし・受け口の数の上限なし（Playwright のテスト用。待ちなしの対局は人よりずっと速く、上限に当たる）：この PC だけで待ち受けるときにだけ効く。画面からは変えられない
const noWait = process.env.MJ_GS_TEST_NO_WAIT === "1" && cfg.host === "127.0.0.1";
const hub = new Hub(rooms, { hostPassword: cfg.hostPassword, screen: process.env.MJ_GS_SCREEN ?? "dev", budget: noWait ? () => new Budget(1e6, 1e6) : undefined, match: { pacing: noWait ? NO_PACING : undefined, engineGit: buildInfo.sources_commit ?? "unknown", log: (l) => console.error(l) } });

const http = createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("ok\n");
    return;
  }
  res.writeHead(404);
  res.end();
});
// 中身の大きさの上限は ws の受け口でも掛ける（大きい中身を読む前に切る）
const wss = new WebSocketServer({ server: http, path: "/ws", maxPayload: MESSAGE_MAX_BYTES });
/** 生きているか：答えのない受け口（線が切れたまま）は切る。席は代わりの打ち手になる */
const PING_MS = 15_000;
wss.on("connection", (ws) => {
  let alive = true;
  ws.on("pong", () => (alive = true));
  const ping = setInterval(() => {
    if (!alive) return ws.terminate();
    alive = false;
    ws.ping();
  }, PING_MS);
  ws.on("close", () => clearInterval(ping));
  const c = hub.connect(
    (m) => ws.send(JSON.stringify(m)),
    () => ws.close(1008),
  );
  ws.on("message", (data, isBinary) => (isBinary ? ws.close(1003) : c.receive(Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data))));
  ws.on("close", () => c.gone());
  ws.on("error", () => c.gone());
});
http.listen(cfg.port, cfg.host, () => {
  const a = http.address();
  const port = typeof a === "object" && a ? a.port : cfg.port;
  console.log(`game-server: http://${cfg.host}:${port}/health, ws://${cfg.host}:${port}/ws (pid ${process.pid})`);
});
