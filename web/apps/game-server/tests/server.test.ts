// HTTP と WebSocket の口（src/server.ts・pages.ts・origin.ts。GAME_UI §10.2.15）
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { soloFlow } from "./player.ts";
import { WebSocket } from "ws";
import { NO_PACING } from "@mj/engine/pacing";
import { ONLINE_PROTOCOL } from "@mj/engine/online";
import { originOk } from "../src/origin.ts";
import type { IncomingMessage } from "node:http";
import { type RunningServer, STOPPING, clientIp, startServer } from "../src/server.ts";
import { MESSAGE_MAX_BYTES, SET_RULES_MAX_BYTES } from "../src/messages.ts";
import { bigRules } from "./big-rules.ts";

const SITE = "https://mj.example";
const top = mkdtempSync(join(tmpdir(), "mj-gs-"));
const dir = join(top, "pages");
let s: RunningServer;
const boot = (o: { origin?: string | null; maxSockets?: number; maxPerIp?: number; selfOnly?: boolean; seed?: string; lots?: (n: number) => number[]; rooms?: string; logs?: string } = {}) =>
  startServer({ host: "127.0.0.1", port: 0, hostPassword: "", roomIdleMs: 60_000, origin: o.origin === undefined ? SITE : o.origin, pages: dir, models: null, logs: o.logs ?? null, rooms: o.rooms ?? null, selfOnly: o.selfOnly ?? false }, { release: "r1", maxSockets: o.maxSockets, maxPerIp: o.maxPerIp, hub: { lots: o.lots, match: { pacing: NO_PACING, seed: o.seed, engineGit: "test", log: () => {} } } });

beforeAll(async () => {
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(top, "secret.txt"), "secret");
  writeFileSync(join(dir, ".env"), "secret");
  writeFileSync(join(dir, "game.html"), "<!doctype html>game");
  writeFileSync(join(dir, "assets", "a-1234.js"), "1");
  writeFileSync(join(dir, "assets", "b.wasm"), "wasm");
  s = await boot();
});
afterAll(async () => {
  await s.stop();
  rmSync(top, { recursive: true, force: true });
});

/** 道を書き替えずにそのまま送る（fetch は .. を先に畳む） */
const get = (path: string, o: { method?: string; headers?: Record<string, string> } = {}, port = s.port) =>
  new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, path, method: o.method ?? "GET", headers: o.headers }, (res) => {
      let body = "";
      res.on("data", (d) => (body += String(d)));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    r.on("error", reject);
    r.end();
  });

/** つなぐ。断られたら HTTP の番号 */
const open = (origin: string | undefined, port = s.port, forwardedFor?: string) =>
  new Promise<WebSocket | number>((resolve, reject) => {
    const headers = forwardedFor === undefined ? undefined : { "x-forwarded-for": forwardedFor };
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { ...(origin === undefined ? {} : { origin }), headers });
    ws.on("open", () => resolve(ws));
    ws.on("unexpected-response", (_q, res) => {
      resolve(res.statusCode!);
      ws.on("error", () => {});
      ws.terminate();
    });
    ws.on("error", reject);
  });

describe("pages", () => {
  it("serves the screen with its types, the CSP and the cache rules; / leads to the online entrance", async () => {
    const g = await get("/game.html?online=1");
    expect([g.status, g.body, g.headers["content-type"], g.headers["cache-control"]]).toEqual([200, "<!doctype html>game", "text/html; charset=utf-8", "no-cache"]);
    expect(g.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect([g.headers["x-content-type-options"], g.headers["referrer-policy"]]).toEqual(["nosniff", "no-referrer"]);
    expect((await get("/assets/b.wasm")).headers).toMatchObject({ "content-type": "application/wasm", "cache-control": "public, max-age=31536000, immutable" });
    const r = await get("/");
    expect([r.status, r.headers.location]).toEqual([302, "/game.html?online=1"]);
    expect(await get("/game.html", { method: "HEAD" })).toMatchObject({ status: 200, body: "", headers: { "content-length": "19" } });
  });
  it("gives nothing but the listed files, however the path is written", async () => {
    for (const p of ["/../secret.txt", "/..%2fsecret.txt", "/assets/../../secret.txt", "/%2e%2e/secret.txt", "/..%5csecret.txt", "/.env", "/assets", "/assets/", "//game.html", "/game.html%00", "/__proto__", "/constructor"]) {
      const r = await get(p);
      expect([r.status, r.body], p).toEqual([404, ""]);
    }
    expect((await get("/%E0%A4%A")).status).toBe(400);
    expect((await get("/game.html", { method: "POST" })).status).toBe(405);
  });
  it("shows the number of games only inside the server, not through Caddy", async () => {
    expect(JSON.parse((await get("/status")).body)).toEqual({ release: "r1", playing: 0, sockets: 0, rss_mb: expect.any(Number), ai_waits: null, infer: null, pace: { playing: [], done: [] }, records: null, rooms: null });
    expect((await get("/status", { headers: { "x-forwarded-for": "203.0.113.5" } })).status).toBe(404);
  });
  it("refuses a folder without the screen", async () => {
    await expect(startServer({ host: "127.0.0.1", port: 0, hostPassword: "", roomIdleMs: 1, origin: null, pages: join(dir, "assets"), models: null, logs: null, rooms: null, selfOnly: false }, { release: "r", hub: { match: { pacing: NO_PACING, engineGit: "t", log: () => {} } } })).rejects.toThrow(/game.html/);
  });
});

describe("from another machine", () => {
  // 127.0.0.2 から 127.0.0.1 へ：同じ機械でも、出どころの住所が違うつなぎ
  const from = (port: number, path: string) =>
    new Promise<number | string>((resolve) => {
      const r = request({ host: "127.0.0.1", port, path, localAddress: "127.0.0.2" }, (res) => (res.resume(), resolve(res.statusCode!)));
      r.on("error", (e) => resolve((e as NodeJS.ErrnoException).code ?? "error"));
      r.end();
    });
  it("gets the screen but not the number of games; with selfOnly, nothing at all", async () => {
    expect([await from(s.port, "/game.html"), await from(s.port, "/status")]).toEqual([200, 404]);
    const t = await boot({ selfOnly: true });
    expect((await get("/game.html", {}, t.port)).status).toBe(200);
    expect(await from(t.port, "/game.html")).toBe("ECONNRESET");
    await t.stop();
  });
});

describe("origin", () => {
  it("open to the internet: only the page of this very site may connect", async () => {
    for (const o of [undefined, "null", "https://evil.example", "https://mj.example.evil.example", "http://mj.example", "https://mj.example:8443", "http://127.0.0.1:8800"]) expect(await open(o), String(o)).toBe(403);
    const ws = (await open(SITE)) as WebSocket;
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });
  it("this PC only: pages of this PC on any port, and tools without an origin", () => {
    expect([undefined, "http://127.0.0.1:4173", "http://localhost:5173", "https://evil.example", "http://127.0.0.1.evil.example", "null", "app://mj"].map((o) => originOk(o, null))).toEqual([true, true, true, false, false, false, false]);
  });
  it("refuses sockets beyond the limit", async () => {
    const t = await boot({ maxSockets: 2 });
    const [a, b] = [await open(SITE, t.port), await open(SITE, t.port)];
    expect([typeof a, typeof b]).toEqual(["object", "object"]);
    expect(await open(SITE, t.port)).toBe(503);
    await t.stop();
  });
  // IP ごとの上限（オーナー 2027-01-02 14:20 の 2）。前は全体の上限だけで、1 つの IP が全体を使い切れた（Caddy の後ろではどのつなぎも 127.0.0.1 から来る）
  it("refuses a new socket from an IP over its own limit (the ones it has stay), while another IP still connects", async () => {
    const t = await boot({ maxSockets: 6, maxPerIp: 3 });
    const mine: (WebSocket | number)[] = [];
    for (let i = 0; i < 3; i++) mine.push(await open(SITE, t.port, "203.0.113.5"));
    expect(mine.map((x) => typeof x)).toEqual(["object", "object", "object"]);
    expect(await open(SITE, t.port, "203.0.113.5")).toBe(429);
    // 断った後も、前の 3 本は開いたまま
    expect(mine.map((x) => (x as WebSocket).readyState)).toEqual([WebSocket.OPEN, WebSocket.OPEN, WebSocket.OPEN]);
    expect(typeof (await open(SITE, t.port, "203.0.113.6"))).toBe("object");
    // 1 本閉じれば、同じ IP からまたつなげる
    (mine[0] as WebSocket).close();
    await new Promise((r) => (mine[0] as WebSocket).once("close", r));
    await expect.poll(async () => {
      const x = await open(SITE, t.port, "203.0.113.5");
      if (typeof x === "object") x.close();
      return typeof x;
    }).toBe("object");
    await t.stop();
  });
  it("the IP of a socket: X-Forwarded-For only from this machine (Caddy), the last value; from elsewhere the socket's own address", () => {
    const req = (remoteAddress: string, xff?: string) => ({ socket: { remoteAddress }, headers: xff === undefined ? {} : { "x-forwarded-for": xff } }) as unknown as IncomingMessage;
    expect(clientIp(req("127.0.0.1", "203.0.113.5"))).toBe("203.0.113.5");
    expect(clientIp(req("::1", "203.0.113.5"))).toBe("203.0.113.5");
    expect(clientIp(req("::ffff:127.0.0.1", "203.0.113.5"))).toBe("203.0.113.5");
    // Caddy は外から来た見出しを上書きする（Caddyfile.example）。付け足した形でも、最後の値（Caddy が付けた方）
    expect(clientIp(req("127.0.0.1", "198.51.100.1, 203.0.113.5"))).toBe("203.0.113.5");
    // 127.0.0.1 以外から来た見出しは信じない（家の LAN の待ち受けなど：見出しを偽れば上限を逃げられる）
    expect(clientIp(req("192.168.1.20", "203.0.113.5"))).toBe("192.168.1.20");
    expect(clientIp(req("127.0.0.1"))).toBe("127.0.0.1");
    expect(clientIp(req("127.0.0.1", " "))).toBe("127.0.0.1");
  });
});

it("stopping tells every screen and ends, with a game going on and a socket that does not answer", async () => {
  // 人はくじで親にする：必ず始めに聞かれて、そこで止まる。乱数の席だと、RuleBot の始めの九種九牌で局がすぐ終わり、対局中でなくなることがある
  // （CI 50066057252。種 0〜2999 で数えると、親は 0、席 1 は 57、席 2 は 83）
  const t = await boot({ lots: (n) => Array.from({ length: n }, (_, i) => i) });
  const ws = (await open(SITE, t.port)) as WebSocket;
  const got: { type: string; message?: string }[] = [];
  ws.on("message", (d) => got.push(JSON.parse(String(d))));
  const until = async (type: string) => {
    for (let i = 0; i < 20_000 && !got.some((m) => m.type === type); i++) await new Promise((r) => setTimeout(r, 10));
    expect(got.some((m) => m.type === type), `${type}: ${JSON.stringify(got).slice(0, 400)}`).toBe(true);
  };
  const keys = {};
  ws.on("message", (d) => soloFlow(JSON.parse(String(d)), (x) => ws.send(JSON.stringify(x)), { time: { enabled: true, per_action: 3, reserve: 20 } }, keys));
  ws.send(JSON.stringify({ type: "hello", protocol: ONLINE_PROTOCOL, screen: "t" }));
  await until("started");
  expect(JSON.parse((await get("/status", {}, t.port)).body)).toMatchObject({ playing: 1, sockets: 1 });
  const dead = (await open(SITE, t.port)) as WebSocket;
  dead.pause();
  // 返事をしない受け口は、打ち切らなければいつまでも閉じない：stop が終わることが、その確かめ
  await t.stop();
  await until("error");
  expect(got.at(-1)).toEqual({ type: "error", message: STOPPING, fatal: true });
  dead.terminate();
});

it("a waiting room is still there after the server is stopped and started again on the same folder: rejoin with the member key (GAME_UI §10.2.21, F4)", async () => {
  const folders = { rooms: join(top, "rooms-restart"), logs: join(top, "games-restart") };
  /** つないで、届いたものを集める */
  const client = async (port: number) => {
    const ws = (await open(SITE, port)) as WebSocket;
    const got: Record<string, unknown>[] = [];
    ws.on("message", (d) => got.push(JSON.parse(String(d))));
    const send = (m: object) => ws.send(JSON.stringify(m));
    const wait = async (f: (m: Record<string, unknown>) => boolean, what: string) => {
      for (let i = 0; i < 2000 && !got.some(f); i++) await new Promise((r) => setTimeout(r, 5));
      expect(got.some(f), what).toBe(true);
      return got.filter(f).at(-1)!;
    };
    send({ type: "hello", protocol: ONLINE_PROTOCOL, screen: "t" });
    await wait((m) => m.type === "hello", "hello");
    return { ws, got, send, wait };
  };
  const t1 = await boot({ ...folders, origin: SITE });
  const a = await client(t1.port);
  a.send({ type: "create", name: "主", player: "a".repeat(32) });
  const entered = (await a.wait((m) => m.type === "entered", "entered")) as { room: string; member_key: string };
  a.send({ type: "set_rules", member_key: entered.member_key, rules: "tenhou-sanma", length: "hanchan", time: { enabled: true, per_action: 4, reserve: 25 } });
  a.send({ type: "sit", member_key: entered.member_key, seat: 2 });
  await a.wait((m) => m.type === "room" && (m.rules_full as { table: { length: string } }).table.length === "hanchan" && (m.seats as { member: number | null }[])[2]!.member === 0, "the room as set");
  const status = JSON.parse((await get("/status", {}, t1.port)).body) as { rooms: { rooms: number } };
  expect(status.rooms).toMatchObject({ rooms: 1, failed: 0 });
  await t1.stop();
  a.ws.terminate();

  const t2 = await boot({ ...folders, origin: SITE });
  const b = await client(t2.port);
  b.send({ type: "rejoin", room: entered.room, member_key: entered.member_key });
  await b.wait((m) => m.type === "entered", "entered again");
  await b.wait((m) => m.type === "seated" && m.seat === 2, "seated again");
  const room = await b.wait((m) => m.type === "room", "the room");
  expect(room).toMatchObject({ code: entered.room, host: 0, rules: { base: "tenhou-sanma", edits: { "time.enabled": true, "time.per_action": 4, "time.reserve": 25 } }, rules_full: { table: { length: "hanchan" }, time: { enabled: true, per_action: 4, reserve: 25 } }, state: "waiting", games: [] });
  // 違う鍵では戻れない（部屋がない・鍵が違うは言い分けない）
  const c = await client(t2.port);
  c.send({ type: "rejoin", room: entered.room, member_key: "x".repeat(43) });
  expect(await c.wait((m) => m.type === "rejected", "refused")).toEqual({ type: "rejected", message: "no_room" });
  await t2.stop();
  b.ws.terminate();
  c.ws.terminate();
});

describe("the size of a message (GAME_PROTOCOL 37, owner 2027-01-01 23:15)", () => {
  /** つないで、届いたものと閉じた番号を集める */
  const client = async () => {
    const ws = (await open(SITE)) as WebSocket;
    const got: Record<string, unknown>[] = [];
    const closed: number[] = [];
    ws.on("message", (d) => got.push(JSON.parse(String(d))));
    ws.on("close", (code) => closed.push(code));
    const send = (m: object) => ws.send(JSON.stringify(m));
    const wait = async (f: (m: Record<string, unknown>) => boolean, what: string) => {
      for (let i = 0; i < 2000 && !got.some(f) && closed.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
      expect(got.some(f), `${what} (closed: ${closed.join(",")})`).toBe(true);
      return got.filter(f).at(-1)!;
    };
    send({ type: "hello", protocol: ONLINE_PROTOCOL, screen: "t" });
    await wait((m) => m.type === "hello", "hello");
    return { ws, got, closed, send, wait };
  };

  it("a set_rules over 16 KB and within 64 KB is taken, and every member gets the same rules; another kind over 16 KB is refused alone, without closing", async () => {
    const a = await client();
    a.send({ type: "create", name: "主", player: "a".repeat(32) });
    const host = (await a.wait((m) => m.type === "entered", "entered")) as { room: string; member_key: string };
    const b = await client();
    b.send({ type: "enter", room: host.room, name: "友人", player: "b".repeat(32) });
    await b.wait((m) => m.type === "entered", "the friend entered");
    const rules = bigRules();
    const text = JSON.stringify({ type: "set_rules", member_key: host.member_key, rules });
    expect(Buffer.byteLength(text)).toBeGreaterThan(MESSAGE_MAX_BYTES);
    expect(Buffer.byteLength(text)).toBeLessThan(SET_RULES_MAX_BYTES);
    a.ws.send(text);
    const same = (m: Record<string, unknown>) => m.type === "room" && JSON.stringify(m.rules) === JSON.stringify(rules);
    for (const x of [a, b]) await x.wait(same, "the room with the big rules");
    expect(a.got.filter((m) => m.type === "rejected")).toEqual([]);
    // ほかの種類が 16 KB を越えた：その中身だけを理由つきで断り、切らない（次の操作は通る）
    const sit = JSON.stringify({ type: "sit", member_key: "k".repeat(MESSAGE_MAX_BYTES), seat: 0 });
    a.ws.send(sit);
    const no = await a.wait((m) => m.type === "rejected", "rejected");
    expect(no).toEqual({ type: "rejected", message: `sit too large (${Buffer.byteLength(sit)} > ${MESSAGE_MAX_BYTES} bytes)` });
    a.send({ type: "sit", member_key: host.member_key, seat: 1 });
    await b.wait((m) => m.type === "room" && (m.seats as { member: number | null }[])[1]!.member === 0, "the host sat after the refusal");
    expect([a.closed, b.closed]).toEqual([[], []]);
    // 64 KB を越えるものは、今までどおり受け口が読む前に切る（1009）
    a.ws.send(JSON.stringify({ type: "set_rules", member_key: host.member_key, rules: { base: "tenhou-yonma", edits: { pad: "x".repeat(SET_RULES_MAX_BYTES) } } }));
    for (let i = 0; i < 400 && a.closed.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(a.closed).toEqual([1009]);
    b.ws.close();
  });
});
