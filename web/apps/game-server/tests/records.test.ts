// 対局の記録（src/records.ts、GAME_UI §10.2.20）：終わった・止まった対局が残る・古い順に消える・知らないものは消さない・書きかけを残さない・秘密が入らない
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ONLINE_PROTOCOL } from "@mj/engine/online";
import { NO_PACING } from "@mj/engine/pacing";
import type { TableEngine } from "@mj/engine/table-loop";
import { check_full_log, Replay } from "@mj/engine/wasm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import type { ServerConfig } from "../src/config.ts";
import { InferError } from "../src/models.ts";
import type { MatchOptions } from "../src/match.ts";
import { type GameRecord, KEEP_DAYS, MAX_BYTES, Records } from "../src/records.ts";
import { startServer } from "../src/server.ts";
import { AI, H, type Player, soloFlow, stopAt, table, until } from "./player.ts";

let top: string;
let dir: string;
let logs: string[];
beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), "mj-rec-"));
  dir = join(top, "games");
  logs = [];
});
afterEach(() => rmSync(top, { recursive: true, force: true }));

const DAY = 86_400_000;
const T0 = Date.parse("2026-12-16T00:00:00Z");
const id = (n: number) => `online-20261216000000-${n.toString(16).padStart(8, "0")}`;
const game = (n: number, at = T0, o: Partial<GameRecord> = {}): GameRecord => ({ game_id: id(n), rules: { base: "tenhou-sanma", edits: { "table.length": "single" } }, started_at: new Date(at - 1000).toISOString(), ended_at: new Date(at).toISOString(), end: "finished", log: `${"x".repeat(500)}\n`, timing: "{}\n", ...o });
const open = (o: { now?: () => number; maxBytes?: number; pages?: string | null } = {}) => new Records(dir, { release: "r1", pages: o.pages ?? null, log: (l) => logs.push(l), clock: o.now ?? (() => T0), maxBytes: o.maxBytes });
const there = () => readdirSync(dir).sort();

describe("the files", () => {
  it("one folder for a game with the three files, nothing else left beside it; a new start finds them again", async () => {
    const r = open();
    r.save(game(1));
    r.save(game(2, T0, { log: null, end: "error" }));
    await r.idle();
    expect(there()).toEqual([id(1), id(2)]);
    expect(readdirSync(join(dir, id(1))).sort()).toEqual(["info.json", `${id(1)}.mjlog.jsonl`, `${id(1)}.timing.jsonl`]);
    expect(readdirSync(join(dir, id(2))).sort()).toEqual(["info.json", `${id(2)}.timing.jsonl`]);
    expect(JSON.parse(readFileSync(join(dir, id(1), "info.json"), "utf8"))).toEqual({ format: "mj-online-game/1", release: "r1", game_id: id(1), rules: { base: "tenhou-sanma", edits: { "table.length": "single" } }, started_at: "2026-12-15T23:59:59.000Z", ended_at: "2026-12-16T00:00:00.000Z", end: "finished" });
    if (process.platform !== "win32") for (const f of [dir, join(dir, id(1)), join(dir, id(1), "info.json")]) expect(statSync(f).mode & 0o077, f).toBe(0);
    expect(r.summary()).toMatchObject({ games: 2, saved: 2, failed: 0 });
    expect(open().summary()).toMatchObject({ games: 2, saved: 0 });
    expect(logs).toEqual([]);
  });

  it("read gives the full log of a kept game, waiting for one that is being written; has says whether it is there (GAME_UI §10.2.21, the list of the room)", async () => {
    const r = open();
    r.save(game(1, T0, { log: "the log\n" }));
    // 書いている途中でも、あると答え、読むのは書き終わってから
    expect(r.has(id(1))).toBe(true);
    expect(await r.read(id(1))).toBe("the log\n");
    r.save(game(2, T0, { log: null, end: "error" }));
    await r.idle();
    expect([r.has(id(2)), await r.read(id(2))]).toEqual([false, null]);
    expect([r.has(id(3)), await r.read(id(3))]).toEqual([false, null]);
    // オーナーが消した記録は、ないと答える
    rmSync(join(dir, id(1)), { recursive: true });
    expect([r.has(id(1)), await r.read(id(1))]).toEqual([false, null]);
  });

  it("read never makes a path outside the records: a game_id not of the records' shape is refused before any file is looked at (owner 2026-12-20)", async () => {
    const r = open();
    r.save(game(1, T0, { log: "the log\n" }));
    await r.idle();
    // 記録のフォルダの外に、読まれてはいけないファイルを置く
    writeFileSync(join(top, "secret.mjlog.jsonl"), "secret\n");
    mkdirSync(join(top, "x"));
    writeFileSync(join(top, "x", "x.mjlog.jsonl"), "secret\n");
    for (const bad of ["..", "../secret", "../x", `../${id(1)}`, `${id(1)}/..`, `${id(1)}/../${id(1)}`, `..\\${id(1)}`, join(top, "x"), `${id(1)}\0`, ` ${id(1)}`, id(1).toUpperCase(), "online-2026121600000-00000001", "online-20261216000000-0000001g"]) {
      expect(r.has(bad), bad).toBe(false);
      expect(await r.read(bad), bad).toBeNull();
    }
    expect(await r.read(id(1))).toBe("the log\n");
  });

  it("goes after 30 days, oldest first, also while the server runs and at the next start", async () => {
    let now = T0;
    const r = open({ now: () => now });
    for (const n of [1, 2, 3]) r.save(game(n, T0 + n * DAY));
    now = T0 + 3 * DAY;
    await r.idle();
    now = T0 + (KEEP_DAYS + 1) * DAY - 1;
    r.sweep();
    await r.idle();
    expect(there()).toEqual([id(1), id(2), id(3)]);
    now++;
    r.sweep();
    await r.idle();
    expect(there()).toEqual([id(2), id(3)]);
    now += 2 * DAY;
    const next = open({ now: () => now });
    await next.idle();
    expect(there()).toEqual([]);
    expect(next.summary().games).toBe(0);
  });

  it("goes oldest first when all together are too big, by the time the game ended and not by the name", async () => {
    const r = open({ maxBytes: 2500 });
    // 1 つ 700 バイト余り：3 つまで入る
    for (const [n, day] of [[5, 1], [1, 2], [4, 3]] as const) r.save(game(n, T0 + day));
    await r.idle();
    expect(there()).toEqual([id(1), id(4), id(5)]);
    r.save(game(2, T0 + 4));
    await r.idle();
    expect(there()).toEqual([id(1), id(2), id(4)]);
    expect(MAX_BYTES).toBe(300_000_000);
  });

  it("a record written before GAME_PROTOCOL 29 (info.json with rules as a name, length, and a fever game with a changed time) is still found and served", async () => {
    const r = open();
    r.save(game(1));
    await r.idle();
    // 前の形の info.json（rules は名前、length の欄あり）。持ち時間は info.json には書いていなかった。フィーバーの持ち時間を変えた部屋の対局でも同じ
    const info = join(dir, id(1), "info.json");
    const old = { ...JSON.parse(readFileSync(info, "utf8")), rules: "fever-sanma", length: "single" };
    writeFileSync(info, JSON.stringify(old));
    const again = open();
    expect(again.summary().games).toBe(1);
    expect(again.has(id(1))).toBe(true);
    expect(JSON.parse(readFileSync(info, "utf8"))).toEqual(old);
  });

  it("removes only what this server wrote: other files, changed folders and links stay, and what a link points to", async () => {
    const r = open();
    for (const n of [1, 2, 3]) r.save(game(n));
    await r.idle();
    const outside = join(top, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "info.json"), JSON.stringify({ game_id: id(9), ended_at: "2020-01-01T00:00:00Z" }));
    symlinkSync(outside, join(dir, id(9)), "junction");
    writeFileSync(join(dir, id(1), "memo.txt"), "mine");
    writeFileSync(join(dir, id(2), "info.json"), JSON.stringify({ game_id: id(7), ended_at: "2020-01-01T00:00:00Z" }));
    mkdirSync(join(dir, "my-notes"));
    mkdirSync(join(dir, `.tmp-${id(8)}`));
    writeFileSync(join(dir, `.tmp-${id(8)}`, "memo.txt"), "mine");
    writeFileSync(join(dir, "list.txt"), "mine");
    // 動いている間に中身が変わっていたものも、起動し直した後も
    for (const s of [r, open({ now: () => T0 + 100 * DAY })]) {
      (s as unknown as { o: { clock: () => number } }).o.clock = () => T0 + 100 * DAY;
      s.sweep();
      await s.idle();
    }
    expect(there()).toEqual([`.tmp-${id(8)}`, "list.txt", "my-notes", id(1), id(2), id(9)].sort());
    expect(existsSync(join(outside, "info.json"))).toBe(true);
    expect(logs.join("\n")).toContain("left alone");
  });

  it("the owner may have taken a game away already", async () => {
    const r = open({ maxBytes: 800 });
    r.save(game(1));
    await r.idle();
    rmSync(join(dir, id(1)), { recursive: true });
    r.save(game(2, T0 + 1));
    await r.idle();
    expect([there(), logs]).toEqual([[id(2)], []]);
  });
});

describe("a write that does not end", () => {
  it("killed at any file: no folder with the real name, and the next start clears the rest", async () => {
    // 本物のプロセスを、n 個目のファイルを書く所で落とす
    for (const n of [1, 2, 3]) {
      const tmp = join(dir, `.tmp-${id(n)}`);
      mkdirSync(tmp, { recursive: true });
      const names = [`${id(n)}.mjlog.jsonl`, `${id(n)}.timing.jsonl`, "info.json"].slice(0, n);
      const p = spawnSync(process.execPath, ["-e", `const fs=require("fs");${names.map((f, i) => `fs.writeFileSync(${JSON.stringify(join(tmp, f))}, ${i === n - 1 ? '"{\\"ga"' : '"whole"'});`).join("")}process.kill(process.pid,"SIGKILL")`]);
      expect(p.status).not.toBe(0);
      expect(readdirSync(tmp)).toHaveLength(n);
    }
    const r = open();
    await r.idle();
    expect([there(), r.summary().games, logs]).toEqual([[], 0, []]);
  });

  it("while it is written, the folder has its real name only when every file is whole", async () => {
    const r = open();
    const want = { [`${id(1)}.mjlog.jsonl`]: 5_000_000, [`${id(1)}.timing.jsonl`]: 3 };
    r.save(game(1, T0, { log: "x".repeat(5_000_000) }));
    let done = false;
    let before = 0;
    void r.idle().then(() => (done = true));
    while (!done) {
      if (existsSync(join(dir, id(1)))) {
        for (const [f, n] of Object.entries(want)) expect(statSync(join(dir, id(1), f)).size).toBe(n);
        JSON.parse(readFileSync(join(dir, id(1), "info.json"), "utf8"));
      } else before++;
      await new Promise((x) => setImmediate(x));
    }
    expect(before).toBeGreaterThan(0);
    expect(there()).toEqual([id(1)]);
  });

  it("a failed write is told and counted, leaves nothing, and the next game is written", async () => {
    const r = open();
    // 名前を変える先がふさがっている（中身のあるフォルダ）
    mkdirSync(join(dir, id(1)));
    writeFileSync(join(dir, id(1), "x"), "");
    r.save(game(1));
    r.save(game(2));
    await r.idle();
    expect(there()).toEqual([id(1), id(2)]);
    expect(r.summary()).toMatchObject({ games: 1, saved: 1, failed: 1 });
    expect(logs[0]).toMatch(new RegExp(`^record of ${id(1)} not saved: \\w+$`));
  });

  it("does not start where it cannot write, or where the screen is served from", () => {
    const pages = join(top, "pages");
    mkdirSync(join(pages, "assets"), { recursive: true });
    const at = (d: string) => () => new Records(d, { release: "r", pages, log: () => {} });
    for (const d of [pages, join(pages, "games"), join(pages, "assets", "a", "b"), top]) expect(at(d), d).toThrow(/overlaps/);
    expect(existsSync(join(pages, "games"))).toBe(false);
    // 記号リンクをたどった先が、配るフォルダの中
    symlinkSync(pages, join(top, "link"), "junction");
    expect(at(join(top, "link", "games"))).toThrow(/overlaps/);
    expect(at(join(top, "pages-of-records"))).not.toThrow();
    writeFileSync(join(top, "file"), "");
    expect(at(join(top, "file", "games"))).toThrow(/cannot be written/);
  });
});

/** 卓を 1 つ、記録を付けて */
function recorded(seats = [H, H, AI], o: Parameters<typeof table>[1] = {}) {
  const got: GameRecord[] = [];
  return { got, ...table(seats, { ...o, record: (g) => got.push(g) }) };
}
const rows = (text: string) => text.trim().split("\n").map((l) => JSON.parse(l) as Record<string, never>);
/** 再生の部品で、最後の卓まで読めること */
function readable(log: string): string {
  const r = new Replay(log);
  const meta = JSON.parse(r.meta()) as { kyokus: { kyoku_idx: number; end: string }[] };
  for (const k of meta.kyokus) expect((JSON.parse(r.kyoku_states(k.kyoku_idx)) as unknown[]).length).toBeGreaterThan(0);
  return meta.kyokus.at(-1)!.end;
}

describe("the games", () => {
  it("a finished game: the same log the players get, and a timing line for every decision that agrees with it", async () => {
    for (const [rules, length] of [["tenhou-sanma", "hanchan"], ["fever-sanma", "single"]] as const) {
      const { got, ps, start, room } = recorded([H, H, AI], { rules, length });
      start();
      await Promise.all(ps.map((p) => p.ended));
      await until(() => got.length === 1, "recorded");
      const g = got[0]!;
      ps[0]!.lobby({ type: "log" });
      expect(g).toMatchObject({ rules: { base: rules }, end: "finished", log: ps[0]!.of("log")[0]!.text });
      expect(() => check_full_log(g.log!)).not.toThrow();
      const [head, ...timed] = rows(g.timing) as unknown as [Record<string, unknown>, ...{ type: string; decision: number; kyoku_idx: number | null; event_idx: number | null; seat: number; by: string; action: string; side_ms?: number; infer_ms?: number }[]];
      expect(head).toMatchObject({ type: "timing_start", format: "mj-timing/2", game_id: g.game_id, human_seats: [0, 1] });
      // 判断の行と、人の席の ping の行（配牌の時。GAME_PROTOCOL §5.6 第34版、2026-12-31）。ほかの形の行はない
      const lines = timed.filter((l) => l.type === "decision");
      const pings = timed.filter((l) => l.type === "ping") as unknown as { seat: number; kyoku_idx: number; ms: number }[];
      expect(lines.length + pings.length).toBe(timed.length);
      expect(new Set(pings.map((p) => p.seat))).toEqual(new Set([0, 1]));
      for (const p of pings) expect(p.ms).toBeGreaterThanOrEqual(0);
      // 番号は戻らず、人の判断には時間があり、打牌は牌譜の次の行と合う
      const events = rows(g.log!) as unknown as { type: string; kyoku_idx: number; event_idx: number; actor?: number; pai?: string }[];
      let last = 0;
      let cuts = 0;
      for (const l of lines) {
        expect(l.decision).toBeGreaterThanOrEqual(last);
        last = l.decision;
        expect(l.by).toBe(l.seat === 2 ? "ai" : "human");
        expect(typeof (l.seat === 2 ? l.infer_ms : l.side_ms)).toBe("number");
        if (!l.action.startsWith("dahai:")) continue;
        const e = events.find((x) => x.kyoku_idx === l.kyoku_idx && x.event_idx === l.event_idx! + 1);
        expect(e).toMatchObject({ type: "dahai", actor: l.seat, pai: l.action.split(":")[1] });
        cuts++;
      }
      expect(cuts).toBeGreaterThan(3);
      // 秘密：招待の符号・席の鍵とそのハッシュ
      const all = JSON.stringify(g);
      for (const s of [room, ...ps.map((p) => p.key)]) for (const bad of [s, createHash("sha256").update(s).digest("hex"), createHash("sha256").update(s).digest("base64url")]) expect(all).not.toContain(bad);
      // 時間の記録は、途中も終わった後も、だれにも送らない
      for (const p of ps) expect(JSON.stringify(p.got)).not.toMatch(/mj-timing|side_ms|infer_ms/);
    }
  });

  it("everybody left: what was played, with the stand-in marked", async () => {
    const { got, ps, start } = recorded([H, H, AI], { length: "hanchan", allGoneMs: 30, time: { enabled: true, per_action: 0.1, reserve: 0 } });
    const stopped = stopAt(ps[0]!, 3);
    start();
    await until(stopped, "third decision");
    for (const p of ps) p.conn.gone();
    await until(() => got.length === 1, "recorded");
    expect(got[0]!.end).toBe("abandoned");
    expect(rows(got[0]!.log!).at(-1)!.type).not.toBe("game_end");
    readable(got[0]!.log!);
    await new Promise((r) => setTimeout(r, 50));
    expect(got).toHaveLength(1);
  });

  it("stopped by the check before sending, by a model that fails, and by another error: up to there, and told apart", async () => {
    let n = 0;
    const failing = (e: () => Error): MatchOptions["models"] => ({ list: [], refusal: () => null, problems: () => [], fits: () => [], waits: { add() {} } as never, opponent: () => ({ name: "m", choose: () => (++n % 4 === 0 ? Promise.reject(e()) : Promise.resolve("")) }) });
    const leak = (e: TableEngine): TableEngine =>
      new Proxy(e, {
        get: (t, k) => {
          const v = Reflect.get(t, k) as unknown;
          if (typeof v !== "function") return v;
          if (k !== "update") return v.bind(t);
          return (...a: [number, number, number]) => {
            const u = JSON.parse(t.update(...a)) as { events: { type: string }[]; wall_salt?: string };
            if (u.events.some((x) => x.type === "dahai")) (u as Record<string, unknown>).wall_salt = "x";
            return JSON.stringify(u);
          };
        },
      });
    const model = { kind: "ai" as const, model: "m" };
    for (const [end, seats, o] of [
      ["leak", [H, H, AI], { wrap: leak }],
      ["model_error", [H, H, model], { models: failing(() => new InferError("boom")) }],
      ["error", [H, H, model], { models: failing(() => new Error("boom")) }],
    ] as const) {
      n = 3; // 始めの判断で失敗する
      const { got, ps, start, logs: told } = recorded([...seats], o);
      start();
      await Promise.all(ps.map((p) => p.ended));
      expect(got.map((g) => g.end), end).toEqual([end]);
      const log = rows(got[0]!.log!);
      expect([log[0]!.type, log.at(-1)!.type === "game_end"], end).toEqual(["game_start", false]);
      expect(log.length, end).toBeGreaterThan(2);
      readable(got[0]!.log!);
      // サーバーの記録の行と、番号で突き合わせられる。だれにも全情報版は渡らない
      expect(told.join(), end).toContain(`match ${got[0]!.game_id} stopped`);
      for (const p of ps as Player[]) {
        expect(JSON.stringify(p.got)).not.toMatch(/wall_salt|mj-timing/);
        p.lobby({ type: "log" });
        expect(p.of("log")).toEqual([]);
      }
    }
  });

  it("an engine that cannot give the log any more: the record is kept without it, and the players are told as ever", async () => {
    const { got, ps, start, logs: told } = recorded([H, H, AI], { wrap: (e) => new Proxy(e, { get: (t, k) => (k === "act" ? () => { (t as unknown as { free(): void }).free(); throw new Error("trap"); } : typeof Reflect.get(t, k) === "function" ? (Reflect.get(t, k) as () => void).bind(t) : Reflect.get(t, k)) }) });
    start();
    await Promise.all(ps.map((p) => p.ended));
    expect(got).toMatchObject([{ end: "error", log: null }]);
    expect(told.join()).toContain("no log");
    for (const p of ps) expect(p.of("error")).toHaveLength(1);
  });
});

describe("through the server", () => {
  const PASS = "a-long-host-password-0123";
  const cfg = (o: Partial<ServerConfig> = {}): ServerConfig => ({ host: "127.0.0.1", port: 0, hostPassword: PASS, roomIdleMs: 60_000, origin: null, pages: join(top, "pages"), models: null, logs: dir, rooms: null, selfOnly: false, ...o });
  const boot = () => {
    mkdirSync(join(top, "pages"), { recursive: true });
    writeFileSync(join(top, "pages", "game.html"), "game");
    return startServer(cfg(), { release: "r1", hub: { lots: (n) => Array.from({ length: n }, (_, i) => i), match: { pacing: NO_PACING, engineGit: "test", log: (l) => logs.push(l) } } });
  };
  /** 1 人 ＋ RuleBot の卓。人はくじで親にしてあり、必ず始めに聞かれる。stopAfter 回答えたら黙る */
  async function person(port: number, stopAfter = Infinity) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const st = { ws, room: "", key: "", over: false, asked: false, answers: 0 };
    const keys: { seatKey?: string } = {};
    const say = (m: object) => ws.send(JSON.stringify({ ...m, ...(st.key ? { seat_key: st.key } : {}) }));
    ws.on("open", () => say({ type: "hello", protocol: ONLINE_PROTOCOL, screen: "t" }));
    ws.on("message", (d) => {
      const m = JSON.parse(String(d));
      soloFlow(m, say, { name: "友人", password: PASS, time: { enabled: true, per_action: 30, reserve: 0 } }, keys);
      if (m.type === "entered") st.room = m.room;
      if (m.type === "seated") st.key = m.seat_key;
      if (m.type !== "update") return;
      st.over = m.over;
      st.asked ||= m.choices !== null;
      // 1 秒に 20 までの決まりに当たらないように、間を空けて答える
      if (m.choices && st.answers < stopAfter) setTimeout(() => (st.answers++, say({ type: "act", decision: m.decision, action: m.choices.find((c: string) => c.startsWith("dahai:") && c.endsWith(":tsumogiri")) ?? m.choices.find((c: string) => c === "pass") ?? m.choices[0] })), 60);
    });
    return st;
  }
  const get = (port: number, path: string) => new Promise<number>((r, x) => request({ host: "127.0.0.1", port, path }, (res) => (res.resume(), r(res.statusCode!))).on("error", x).end());

  it("a game played over the line and one cut by stopping the server are both on the disk, without secrets and out of reach of the browser", async () => {
    const s = await boot();
    const a = await person(s.port);
    await until(() => a.over, "the game ends");
    await until(() => existsSync(dir) && there().some((x) => x.startsWith("online-")), "written");
    const done = there()[0]!;
    for (const p of [`/${done}/info.json`, `/games/${done}/info.json`, `/../games/${done}/info.json`, `/..%2fgames%2f${done}%2finfo.json`, `/${done}/${done}.mjlog.jsonl`]) expect(await get(s.port, p), p).toBe(404);
    const status = (await (await fetch(`http://127.0.0.1:${s.port}/status`)).json()) as { records: unknown };
    expect(status.records).toMatchObject({ games: 1, saved: 1, failed: 0 });
    // 始めに聞かれて止まっている所で、サーバーを止める
    const b = await person(s.port, 0);
    await until(() => b.asked, "asked");
    await s.stop();
    const ends = there().map((x) => (JSON.parse(readFileSync(join(dir, x, "info.json"), "utf8")) as { end: string }).end);
    expect(there()).toHaveLength(2);
    expect(ends[there().indexOf(done)]).toBe("finished");
    const cut = there().find((x) => x !== done)!;
    expect(ends[there().indexOf(cut)]).toBe("server_stopped");
    readable(readFileSync(join(dir, cut, `${cut}.mjlog.jsonl`), "utf8"));
    const all = there().flatMap((x) => readdirSync(join(dir, x)).map((f) => `${x}/${f}\n${readFileSync(join(dir, x, f), "utf8")}`)).join("\n");
    expect(all).toContain("友人");
    for (const secret of [PASS, a.room, b.room, a.key, b.key, "127.0.0.1"]) {
      expect(secret.length).toBeGreaterThan(8);
      for (const bad of [secret, createHash("sha256").update(secret).digest("hex"), createHash("sha256").update(secret).digest("base64url")]) expect(all).not.toContain(bad);
    }
    for (const x of there()) expect(Object.keys(JSON.parse(readFileSync(join(dir, x, "info.json"), "utf8"))).sort()).toEqual(["end", "ended_at", "format", "game_id", "release", "rules", "started_at"]);
    expect(logs).toEqual([]);
  });

  it("a folder that went away in the middle does not stop the game", async () => {
    const s = await boot();
    const a = await person(s.port);
    await until(() => a.key !== "", "seated");
    rmSync(dir, { recursive: true });
    await until(() => a.over, "the game ends");
    await until(() => logs.some((l) => l.includes("not saved")), "told");
    await s.stop();
  });
});

it("the unit file gives one place to write, and the screen says the same number of days as the server keeps", () => {
  const unit = readFileSync(new URL("../deploy/mj-game.service", import.meta.url), "utf8").split(/\r?\n/);
  for (const l of ["ProtectSystem=strict", "StateDirectory=mj-game", "StateDirectoryMode=0700", "UMask=0077", "Environment=MJ_GS_LOGS=/var/lib/mj-game/games", "Environment=MJ_GS_ROOMS=/var/lib/mj-game/rooms"]) expect(unit).toContain(l);
  expect(unit.filter((l) => /^(ReadWritePaths|StateDirectory|LogsDirectory|CacheDirectory)=/.test(l))).toEqual(["StateDirectory=mj-game"]);
  const html = readFileSync(new URL("../../replay/game.html", import.meta.url), "utf8");
  expect(html.split(`対局はサーバーに記録され、不具合を調べるのに使い、${KEEP_DAYS} 日で消えます。`)).toHaveLength(3);
});
