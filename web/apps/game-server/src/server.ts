// HTTP と WebSocket の口（GAME_UI §10.2.11・§10.2.15）：画面を配る・/ws・/health・/status。
// 待ち受けるのはこの PC の中（127.0.0.1）だけ。外からは、前に置いた Caddy が TLS を受けて渡す（家の LAN で試すときだけ、その住所 1 つ：config.ts）
import { createServer, type IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import { WebSocketServer } from "ws";
import type { ServerConfig } from "./config.ts";
import { Hub, type HubOptions } from "./hub.ts";
import { WIRE_MAX_BYTES } from "./messages.ts";
import { originOk } from "./origin.ts";
import { listPages, servePages } from "./pages.ts";
import { Records } from "./records.ts";
import { RoomStore } from "./room-store.ts";
import { Rooms } from "./rooms.ts";

/** 生きているか：答えのない受け口（線が切れたまま）は切る。席は代わりの打ち手になる */
const PING_MS = 15_000;
/** 同時の受け口の数の上限（友人の数卓には十分。部屋の上限は 50） */
const MAX_SOCKETS = 200;
/**
 * 1 つの IP からの同時の受け口の数の上限（オーナー 2027-01-02 14:20 の 2、GAME_SERVER_GUIDE §2.12 の「直した所」）。
 * 同じ家（同じ IP）から家族・友人が 2 卓（8 人）で入り、つなぎ直しで古い受け口が閉じる前に新しい受け口が開く（一時 2 本）ことを考えて 16 本、
 * それに別のタブの余りを足して 20 本。全体の上限（200）を 1 つの IP で使い切れないようにする（使い切るには 10 の IP が要る）
 */
const MAX_PER_IP = 20;
/** この機械（Caddy）からのつなぎか */
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * 受け口の出どころの IP：この機械（Caddy）から来た時だけ X-Forwarded-For を信じ、その最後の値（Caddy が付けた方。Caddyfile.example は
 * 外から来た見出しを上書きする）。ほかの機械から直に来た時（家の LAN の待ち受けなど）は、見出しを偽れるので信じず、受け口の住所
 */
export function clientIp(req: IncomingMessage): string {
  const own = req.socket.remoteAddress ?? "";
  const xff = req.headers["x-forwarded-for"];
  if (!LOOPBACK.has(own) || xff === undefined) return own;
  const last = (Array.isArray(xff) ? xff.join(",") : xff).split(",").at(-1)!.trim();
  return last === "" ? own : last;
}
/** 古い記録を片付ける間隔 */
const SWEEP_MS = 3_600_000;
/** 画面は止まった理由としてこの文を受ける（online.ts の onlineNote） */
export const STOPPING = "the server is stopping";

export interface RunningServer {
  port: number;
  stop(): Promise<void>;
}

export interface ServerOptions {
  hub: Omit<HubOptions, "hostPassword" | "screen">;
  /** 動いている版（/status と hello で返す。入れ替えの台本が、新しい版に替わったかを見る） */
  release: string;
  maxSockets?: number;
  /** 1 つの IP からの受け口の数の上限（既定 MAX_PER_IP） */
  maxPerIp?: number;
}

export async function startServer(cfg: ServerConfig, o: ServerOptions): Promise<RunningServer> {
  const rooms = new Rooms(Date.now, { maxRooms: 50, idleMs: cfg.roomIdleMs });
  const log = o.hub.match.log ?? (() => {});
  const records = cfg.logs !== null ? new Records(cfg.logs, { release: o.release, pages: cfg.pages, log }) : null;
  // 待機中の部屋と成績（GAME_UI §10.2.21 の F4）：起動の時に読み、24 時間を過ぎたものは消す
  const store = cfg.rooms !== null ? new RoomStore(cfg.rooms, { pages: cfg.pages, log, idleMs: cfg.roomIdleMs }) : null;
  const hub = new Hub(rooms, { ...o.hub, store: store ?? undefined, records: records ?? undefined, match: { ...o.hub.match, record: records ? (g) => records.save(g) : undefined }, hostPassword: cfg.hostPassword, screen: o.release });
  const pages = cfg.pages ? listPages(cfg.pages) : null;
  /** 同じ機械からのつなぎか（自分の住所へは、出どころの住所も同じになる） */
  const same = (x: Socket) => x.remoteAddress === x.localAddress;
  /** 外からの頼みか：ほかの機械から直に来たか、前の Caddy を通って来た（Caddy は必ずこの見出しを付ける） */
  const fromOutside = (req: IncomingMessage) => !same(req.socket) || req.headers["x-forwarded-for"] !== undefined;

  const http = createServer((req, res) => {
    const text = (status: number, body: string, type = "text/plain; charset=utf-8") => {
      res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
      res.end(body);
    };
    if (req.url === "/health") return text(200, "ok\n");
    // 対局の数はサーバーの中の台本だけが見る
    if (req.url === "/status" && !fromOutside(req)) return text(200, JSON.stringify({ release: o.release, playing: rooms.playing, sockets: wss.clients.size, rss_mb: Math.round(process.memoryUsage.rss() / 1048576), ai_waits: o.hub.match.models?.waits.summary() ?? null, infer: o.hub.match.models?.inferStatus?.() ?? null, pace: hub.paceStatus(), records: records?.summary() ?? null, rooms: store?.summary() ?? null }), "application/json; charset=utf-8");
    if (pages) return servePages(pages, req, res);
    res.writeHead(404);
    res.end();
  });
  if (cfg.selfOnly) http.on("connection", (x) => void (same(x) || x.destroy()));
  // 中身の大きさの上限は ws の受け口でも掛ける（大きい中身を読む前に切る）。受け口は一番大きい種類の上限（set_rules の 64 KB）で、
  // 種類ごとの上限（ほかは 16 KB）は読んだ後に messages.ts が見て、その中身だけを断る（接続は切らない）
  /** IP ごとの開いている受け口の数 */
  const perIp = new Map<string, number>();
  const wss = new WebSocketServer({
    server: http,
    path: "/ws",
    maxPayload: WIRE_MAX_BYTES,
    verifyClient: ({ origin, req }: { origin: string | undefined; req: IncomingMessage }, done: (ok: boolean, code?: number) => void) => {
      if (!originOk(req.headers.origin ?? origin, cfg.origin)) return done(false, 403);
      if (wss.clients.size >= (o.maxSockets ?? MAX_SOCKETS)) return done(false, 503);
      // IP ごとの上限を越えたら、新しい受け口だけを断る（今ある受け口は切らない）
      if ((perIp.get(clientIp(req)) ?? 0) >= (o.maxPerIp ?? MAX_PER_IP)) return done(false, 429);
      done(true);
    },
  });
  let stopping = false;
  wss.on("connection", (ws, req) => {
    const ip = clientIp(req);
    perIp.set(ip, (perIp.get(ip) ?? 0) + 1);
    ws.once("close", () => {
      const n = (perIp.get(ip) ?? 1) - 1;
      if (n > 0) perIp.set(ip, n);
      else perIp.delete(ip);
    });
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
    ws.on("message", (data, isBinary) => {
      if (stopping) return;
      if (isBinary) return ws.close(1003);
      c.receive(Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data));
    });
    ws.on("close", () => c.gone());
    ws.on("error", () => c.gone());
  });

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(cfg.port, cfg.host, () => resolve());
  });
  // 古い記録と、最後の入室から時間がたった部屋（とそのファイル）を片付ける
  const sweep = setInterval(() => (records?.sweep(), rooms.sweep()), SWEEP_MS);
  const a = http.address();
  return {
    port: typeof a === "object" && a ? a.port : cfg.port,
    async stop() {
      stopping = true;
      clearInterval(sweep);
      // 受け口を閉じる前に：打っている対局を、そこまでで残す
      hub.stop();
      const closed = new Promise<void>((r) => http.close(() => r()));
      for (const ws of wss.clients) {
        ws.send(JSON.stringify({ type: "error", message: STOPPING, fatal: true }));
        ws.close(1001);
      }
      // 閉じる返事をしない受け口を待ち続けない
      const kill = setTimeout(() => {
        for (const ws of wss.clients) ws.terminate();
        http.closeAllConnections();
      }, 2000);
      http.closeIdleConnections();
      await closed;
      clearTimeout(kill);
      await records?.idle();
      await store?.idle();
    },
  };
}
