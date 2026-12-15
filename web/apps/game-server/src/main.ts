// オンライン対戦のサーバーを起動する（GAME_UI §10.2.11）：node src/main.ts（設定は .env か環境変数：.env.example）。
// 今（O1 の準備）は部屋を作る・入る・席の一覧まで。局を進めるのは O1 の 1 段目
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { loadConfig } from "./config.ts";
import { Hub } from "./hub.ts";
import { MESSAGE_MAX_BYTES } from "./messages.ts";
import { Rooms } from "./rooms.ts";

const cfg = loadConfig();
const rooms = new Rooms(Date.now, { maxRooms: 50, idleMs: cfg.roomIdleMs });
const hub = new Hub(rooms, { hostPassword: cfg.hostPassword, screen: process.env.MJ_GS_SCREEN ?? "dev" });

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
wss.on("connection", (ws) => {
  const c = hub.connect(
    (m) => ws.send(JSON.stringify(m)),
    () => ws.close(1008),
  );
  ws.on("message", (data, isBinary) => (isBinary ? ws.close(1003) : c.receive(Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data))));
  ws.on("close", () => c.gone());
  ws.on("error", () => c.gone());
});
http.listen(cfg.port, cfg.host, () => console.log(`game-server: http://${cfg.host}:${cfg.port}/health, ws://${cfg.host}:${cfg.port}/ws (pid ${process.pid})`));
