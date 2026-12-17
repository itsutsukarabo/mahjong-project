// HTTP と WebSocket の口（src/server.ts・pages.ts・origin.ts。GAME_UI §10.2.15）
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { NO_PACING } from "@mj/engine/pacing";
import { ONLINE_PROTOCOL } from "@mj/engine/online";
import { originOk } from "../src/origin.ts";
import { type RunningServer, STOPPING, startServer } from "../src/server.ts";

const SITE = "https://mj.example";
const top = mkdtempSync(join(tmpdir(), "mj-gs-"));
const dir = join(top, "pages");
let s: RunningServer;
const boot = (o: { origin?: string | null; maxSockets?: number; selfOnly?: boolean; seed?: string; lots?: (n: number) => number[] } = {}) =>
  startServer({ host: "127.0.0.1", port: 0, hostPassword: "", roomIdleMs: 60_000, origin: o.origin === undefined ? SITE : o.origin, pages: dir, models: null, logs: null, selfOnly: o.selfOnly ?? false }, { release: "r1", maxSockets: o.maxSockets, hub: { lots: o.lots, match: { pacing: NO_PACING, seed: o.seed, engineGit: "test", log: () => {} } } });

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
const open = (origin: string | undefined, port = s.port) =>
  new Promise<WebSocket | number>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, origin === undefined ? {} : { origin });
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
    expect(JSON.parse((await get("/status")).body)).toEqual({ release: "r1", playing: 0, sockets: 0, rss_mb: expect.any(Number), ai_waits: null, records: null });
    expect((await get("/status", { headers: { "x-forwarded-for": "203.0.113.5" } })).status).toBe(404);
  });
  it("refuses a folder without the screen", async () => {
    await expect(startServer({ host: "127.0.0.1", port: 0, hostPassword: "", roomIdleMs: 1, origin: null, pages: join(dir, "assets"), models: null, logs: null, selfOnly: false }, { release: "r", hub: { match: { pacing: NO_PACING, engineGit: "t", log: () => {} } } })).rejects.toThrow(/game.html/);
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
});

it("stopping tells every screen and ends, with a game going on and a socket that does not answer", async () => {
  // 人はくじで親にする：必ず始めに聞かれて、そこで止まる。乱数の席だと、RuleBot の始めの九種九牌で局がすぐ終わり、対局中でなくなることがある
  // （CI 50066057252。種 0〜2999 で数えると、親は 0、席 1 は 57、席 2 は 83）
  const t = await boot({ lots: (n) => Array.from({ length: n }, (_, i) => i) });
  const ws = (await open(SITE, t.port)) as WebSocket;
  const got: { type: string; message?: string }[] = [];
  ws.on("message", (d) => got.push(JSON.parse(String(d))));
  const until = async (type: string) => {
    for (let i = 0; i < 500 && !got.some((m) => m.type === type); i++) await new Promise((r) => setTimeout(r, 10));
    expect(got.some((m) => m.type === type), `${type}: ${JSON.stringify(got).slice(0, 400)}`).toBe(true);
  };
  ws.send(JSON.stringify({ type: "hello", protocol: ONLINE_PROTOCOL, screen: "t" }));
  ws.send(JSON.stringify({ type: "create", rules: "tenhou-sanma", name: "a", length: "single", seats: [{ kind: "human" }, { kind: "ai" }, { kind: "ai" }], time: { enabled: true, per_action: 3, reserve: 20 } }));
  await until("created");
  ws.send(JSON.stringify({ type: "start", seat_key: (got.find((m) => m.type === "created") as unknown as { seat_key: string }).seat_key }));
  await until("started");
  expect(JSON.parse((await get("/status", {}, t.port)).body)).toMatchObject({ playing: 1, sockets: 1 });
  const dead = (await open(SITE, t.port)) as WebSocket;
  dead.pause();
  const from = Date.now();
  await t.stop();
  expect(Date.now() - from).toBeLessThan(5000);
  await until("error");
  expect(got.at(-1)).toEqual({ type: "error", message: STOPPING, fatal: true });
  dead.terminate();
});
