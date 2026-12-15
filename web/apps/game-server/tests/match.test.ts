// 対局（src/match.ts・src/hub.ts）と、送る前の確かめ（src/guard.ts）：本物のエンジンで、受け口から最後まで打つ
import type { GameMessage, GameUpdate } from "@mj/engine/game-protocol";
import { DEFAULT_PACING, NO_PACING, type Pacing } from "@mj/engine/pacing";
import type { TableEngine } from "@mj/engine/table-loop";
import { ONLINE_PROTOCOL } from "@mj/engine/online";
import { describe, expect, it } from "vitest";
import { checkUpdate, LeakError } from "../src/guard.ts";
import { drawLots, Hub, type ServerMessage } from "../src/hub.ts";
import type { MatchOptions } from "../src/match.ts";
import { Budget } from "../src/messages.ts";
import { Rooms, type SeatSpec } from "../src/rooms.ts";

type Update = GameUpdate & { type: "update" };
type Kind<T extends ServerMessage["type"]> = Extract<ServerMessage, { type: T }>;
const H: SeatSpec = { kind: "human" };
const AI: SeatSpec = { kind: "ai", model: null };

/** 画面の代わり：選択肢が来たら答える */
class Player {
  got: ServerMessage[] = [];
  closed: string[] = [];
  key = "";
  seat = -1;
  /** 答え方（既定：ツモ切り・見送り・最初の選択肢）。null なら答えない */
  pick: (u: Update) => string | null = (u) => u.choices!.find((c) => c.endsWith(":tsumogiri") && c.startsWith("dahai:")) ?? u.choices!.find((c) => c === "pass") ?? u.choices![0]!;
  autoNext = true;
  readonly conn;
  readonly ended: Promise<void>;
  constructor(hub: Hub) {
    let end!: () => void;
    this.ended = new Promise((r) => (end = r));
    this.conn = hub.connect(
      (m) => {
        this.got.push(m);
        if (m.type === "created" || m.type === "joined") [this.key, this.seat] = [m.seat_key, m.seat];
        if (m.type === "started") this.seat = m.seat;
        if (m.type === "error" || (m.type === "update" && m.over)) end();
        if (m.type !== "update") return;
        const u = m as Update;
        const a = u.choices ? this.pick(u) : null;
        // 送り先の中から呼び返さない（本物の受け口と同じで、答えは後から届く）
        if (a !== null) setImmediate(() => this.say({ type: "act", seat_key: this.key, action: a, decision: u.decision }));
        if (this.autoNext && !u.over && u.events.some((e) => e.type === "kyoku_end")) setImmediate(() => this.say({ type: "next_kyoku", seat_key: this.key }));
      },
      (why) => this.closed.push(why),
    );
    this.say({ type: "hello", protocol: ONLINE_PROTOCOL, screen: "test" });
  }
  say(m: unknown): void {
    this.conn.receive(JSON.stringify(m));
  }
  of<T extends ServerMessage["type"]>(type: T): Kind<T>[] {
    return this.got.filter((m): m is Kind<T> => m.type === type);
  }
  lines(): Record<string, unknown>[] {
    return this.of("update").flatMap((u) => (u as Update).events);
  }
}

// 受け口の数の上限は外す：待ちなしの対局は人よりずっと速い（上限の動きは hub.test.ts）
function table(seats: SeatSpec[], o: Partial<MatchOptions> & { length?: "single" | "hanchan"; time?: unknown; lots?: (n: number) => number[] } = {}) {
  const { length = "single", time, lots = (n) => Array.from({ length: n }, (_, i) => i), ...match } = o;
  const logs: string[] = [];
  const hub = new Hub(new Rooms(), { hostPassword: "", screen: "test", lots, budget: () => new Budget(1e6, 1e6), match: { engineGit: "test", pacing: NO_PACING, seed: "0x5", log: (l) => logs.push(l), ...match } });
  const ps = seats.filter((s) => s.kind === "human").map(() => new Player(hub));
  ps[0]!.say({ type: "create", length, seats, name: "主", time });
  const room = ps[0]!.of("created")[0]!.room;
  ps.slice(1).forEach((p, i) => p.say({ type: "join", room, name: `友人${i + 1}` }));
  return { hub, ps, room, logs, start: () => ps[0]!.say({ type: "start", seat_key: ps[0]!.key }) };
}

describe("a game over the connections", () => {
  it("2 people and an AI, 3 people: everyone plays to the end and gets every line of their own view, and nothing else", async () => {
    for (const seats of [[H, H, AI], [AI, H, H], [H, H, H]]) {
      const { ps, start } = table(seats);
      start();
      await Promise.all(ps.map((p) => p.ended));
      for (const p of ps) {
        expect(p.of("started")).toEqual([{ type: "started", seat: p.seat, length: "single", time: null }]);
        const during = p.got.slice(0, p.got.findIndex((m) => m.type === "update" && m.over) + 1);
        const text = JSON.stringify(during);
        for (const bad of ['"pile"', "wall_salt", "game_seed", "pacing", "afterDiscard"]) expect(text).not.toContain(bad);
        for (const q of ps) if (q !== p) expect(text).not.toContain(q.key);
        expect(p.lines()[0]!.visibility).toBe(`seat:${p.seat}`);
        for (const e of p.lines()) if (e.type === "tsumo") expect(e.pai === "?").toBe(e.actor !== p.seat);
        expect(p.of("error")).toEqual([]);
        // 全情報版は終わってから
        p.say({ type: "log", seat_key: p.key });
        const full = p.of("log")[0]!.text.trim().split("\n");
        expect(full).toHaveLength(p.lines().length);
        expect(full[0]).not.toContain("standin");
        expect(JSON.parse(full[0]!).seed.game_seed).toBe("0x5");
      }
    }
  });

  it("hanchan: the next kyoku starts when every person has pressed", async () => {
    const { ps, start } = table([H, H, AI], { length: "hanchan" });
    ps[1]!.autoNext = false;
    start();
    const ended = () => ps[0]!.lines().filter((e) => e.type === "kyoku_end").length;
    for (let i = 0; i < 2000 && ended() === 0; i++) await new Promise((r) => setImmediate(r));
    for (let i = 0; i < 200; i++) await new Promise((r) => setImmediate(r));
    expect(ended()).toBe(1);
    const n = ps[0]!.got.length;
    await new Promise((r) => setTimeout(r, 50));
    expect(ps[0]!.got.length).toBe(n);
    ps[1]!.autoNext = true;
    ps[1]!.say({ type: "next_kyoku", seat_key: ps[1]!.key });
    await Promise.all(ps.map((p) => p.ended));
    expect(ended()).toBeGreaterThan(3);
  }, 60_000);

  it("only the host starts, once, with every seat taken; the full log is refused before the end", async () => {
    const { hub, ps, room, start } = table([H, H, H]);
    ps[1]!.say({ type: "start", seat_key: ps[1]!.key });
    expect(ps[1]!.of("rejected").at(-1)!.message).toBe("only the host starts the game");
    const open = table([H, H, AI]);
    const lone = new Player(open.hub);
    lone.say({ type: "create", length: "single", seats: [H, H, AI], name: "一人" });
    lone.say({ type: "start", seat_key: lone.key });
    expect(lone.of("rejected").at(-1)!.message).toBe("seats are still open");
    ps[0]!.pick = () => null;
    start();
    start();
    expect(ps[0]!.of("rejected").at(-1)!.message).toBe("already started");
    ps[0]!.say({ type: "log", seat_key: ps[0]!.key });
    expect(ps[0]!.of("rejected").at(-1)!.message).toMatch(/only after the game ends/);
    const late = new Player(hub);
    late.say({ type: "join", room, name: "遅れた人" });
    expect(late.of("rejected").at(-1)!.message).toBe("started");
    ps[0]!.conn.gone();
    ps[1]!.conn.gone();
  });
});

describe("the seats are drawn by the server at the start", () => {
  it("every order: each person plays the seat told in started, with that seat's view, name and key; the host stays the host", async () => {
    for (const order of [[0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      const { ps, start, logs } = table([H, H, AI], { lots: () => order });
      start();
      await Promise.all(ps.map((p) => p.ended));
      expect(logs).toEqual([]);
      ps.forEach((p, was) => {
        expect(p.seat).toBe(order.indexOf(was));
        expect(p.lines()[0]!.visibility).toBe(`seat:${p.seat}`);
        expect((p.lines()[0]!.players as { name: string }[])[p.seat]!.name).toBe(["主", "友人1"][was]);
        expect(p.of("seats").at(-1)!.seats.map((s) => s.name)).toEqual(order.map((i) => ["主", "友人1", null][i]));
      });
    }
  });
  it("a refused start puts the seats back, and drawLots gives every order", () => {
    const { ps, start } = table([H, H, AI], { lots: () => [1, 2, 0], time: { enabled: true, per_action: 0, reserve: 0 } });
    start();
    start();
    // 2 回目も「主だけ」ではなく同じ理由で断られる＝主の席が戻っている
    expect(ps[0]!.of("rejected").map((m) => m.message.includes("cannot both be 0"))).toEqual([true, true]);
    expect(new Set(Array.from({ length: 500 }, () => drawLots(3).join(""))).size).toBe(6);
  });
});

describe("actions the server refuses", () => {
  it("out of turn, not a choice, an old or future decision, another seat's key: refused only to the sender, and nothing changes", async () => {
    const { ps, start } = table([H, H, AI]);
    const [a, b] = ps as [Player, Player];
    a.pick = () => null;
    start();
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    const u = a.of("update").at(-1) as Update;
    expect(u.choices).not.toBeNull();
    const seen = [a.of("update").length, b.of("update").length];
    const why = (p: Player) => p.of("rejected").at(-1)!.message;
    const wait = () => new Promise((r) => setImmediate(() => setImmediate(r)));
    b.say({ type: "act", seat_key: b.key, action: u.choices![0], decision: 0 });
    expect(why(b)).toBe("no decision is waiting for you");
    b.say({ type: "act", seat_key: a.key, action: u.choices![0], decision: 0 });
    expect(why(b)).toBe("not your seat");
    a.say({ type: "act", seat_key: a.key, action: "ron", decision: 0 });
    await wait();
    expect(why(a)).toMatch(/not a choice/);
    for (const d of [1, 99]) {
      a.say({ type: "act", seat_key: a.key, action: u.choices![0], decision: d });
      await wait();
      expect(why(a)).toMatch(/is over/);
    }
    a.say({ type: "nuki", seat_key: a.key, tiles: ["kita", "kita", "kita", "kita", "kita"], decision: 0 });
    await wait();
    expect(why(a)).toMatch(/nuki/);
    expect([a.of("update").length, b.of("update").length]).toEqual(seen);
    expect(b.of("rejected")).toHaveLength(2);
    // その後の正しい行動は通る
    a.say({ type: "act", seat_key: a.key, action: u.choices!.find((c) => c.startsWith("dahai:")), decision: 0 });
    await wait();
    expect(a.of("update").length).toBeGreaterThan(seen[0]!);
    a.conn.gone();
    b.conn.gone();
  });

  it("an AI seat with a learned model is refused, not quietly replaced by RuleBot", () => {
    const p = new Player(table([H, H, AI]).hub);
    p.say({ type: "create", length: "single", seats: [H, H, { kind: "ai", model: "s3c@u150" }], name: "主" });
    expect(p.of("rejected").at(-1)!.message).toMatch(/models are not ready/);
    expect(p.of("created")).toEqual([]);
  });

  it("time settings the engine refuses do not start a game", () => {
    const { ps, start } = table([H, H, AI], { time: { enabled: true, per_action: 0, reserve: 0 } });
    start();
    expect(ps[0]!.of("rejected").at(-1)!.message).toContain("cannot both be 0");
    expect(ps[1]!.of("started")).toEqual([]);
  });
});

describe("the waits belong to the server (GAME_PROTOCOL 5.6)", () => {
  /** 時刻だけ進む時計：眠った長さを残す */
  const clock = () => {
    const slept: number[] = [];
    let t = 0;
    return { slept, c: { now: () => t, sleep: async (ms: number) => void (slept.push(ms), (t += ms)) } };
  };
  it("uses the default range of the one-person game, whatever a screen sends", async () => {
    const run = async (send: boolean) => {
      const { slept, c } = clock();
      const { ps, start } = table([H, H, AI], { pacing: undefined as unknown as Pacing, clock: c });
      if (send) {
        const pacing = { afterDiscard: [0, 0], turn: [0, 0], replacement: [0, 0] };
        for (const p of ps) {
          p.say({ type: "start", seat_key: p.key, pacing });
          p.say({ type: "pacing", seat_key: p.key, pacing });
        }
        expect(ps[0]!.of("rejected").map((m) => m.message)).toEqual(["unknown field pacing", 'unknown type "pacing"']);
        expect(ps[0]!.of("started")).toEqual([]);
      }
      start();
      await Promise.all(ps.map((p) => p.ended));
      return slept;
    };
    for (const send of [false, true]) {
      const slept = await run(send);
      expect(slept.length).toBeGreaterThan(30);
      const max = DEFAULT_PACING.afterDiscard[1];
      expect(slept.every((x) => x > 0 && x <= max)).toBe(true);
      // 打牌の後の待ち（0.7 秒より長いのは打牌の後だけ）も入っている
      expect(slept.some((x) => x > DEFAULT_PACING.turn[1])).toBe(true);
    }
  });
});

describe("a connection that goes", () => {
  it("a stand-in plays that seat to the end, the others see 'not connected', and the full log carries the mark", async () => {
    const { ps, start } = table([H, H, H]);
    const [a, b, c] = ps as [Player, Player, Player];
    let n = 0;
    const usual = b.pick;
    b.pick = (u) => (++n === 3 ? null : usual(u));
    start();
    for (let i = 0; i < 3000 && n < 3; i++) await new Promise((r) => setImmediate(r));
    expect(n).toBe(3);
    const sent = b.got.length;
    b.conn.gone();
    await Promise.all([a.ended, c.ended]);
    expect(b.got.length).toBe(sent);
    expect(a.of("seats").at(-1)!.seats[1]).toMatchObject({ connected: false });
    a.say({ type: "log", seat_key: a.key });
    const start0 = JSON.parse(a.of("log")[0]!.text.split("\n")[0]!);
    expect(start0.standin).toMatchObject({ seat: 1, by: "RuleBot", from_decision: 2 });
  });
  it("when every person is gone the game stops and the room is forgotten", async () => {
    const { hub, ps, start } = table([H, H, AI]);
    ps[0]!.pick = () => null;
    start();
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    ps[0]!.conn.gone();
    ps[1]!.conn.gone();
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    expect(hub.rooms.size).toBe(0);
  });
});

describe("the check before sending (guard.ts)", () => {
  it("stops the game without sending when a line is not that seat's view: the views of two seats swapped, an open hand, the wall, choices of another seat", async () => {
    const edit =
      (f: (u: GameUpdate, seat: number) => void) =>
      (e: TableEngine): TableEngine =>
        new Proxy(e, {
          get(t, k) {
            if (k !== "update") {
              const v = Reflect.get(t, k) as (...a: unknown[]) => unknown;
              return v.bind(t);
            }
            return (seat: number, from: number, to?: number) => {
              const u = JSON.parse(t.update(seat, from, to)) as GameUpdate;
              f(u, seat);
              return JSON.stringify(u);
            };
          },
        });
    const swap = (e: TableEngine): TableEngine =>
      new Proxy(e, {
        get(t, k) {
          const v = Reflect.get(t, k) as (...a: unknown[]) => unknown;
          return k === "update" ? (seat: number, from: number, to?: number) => t.update(seat === 0 ? 1 : 0, from, to) : v.bind(t);
        },
      });
    const cases: [string, (e: TableEngine) => TableEngine, RegExp][] = [
      ["席の取り違え", swap, /visibility/],
      ["開いた手牌", edit((u, seat) => u.events.filter((e) => e.type === "kyoku_start").forEach((e) => ((e.tehais as string[][])[(seat + 1) % 3]![0] = "1m"))), /the hand of seat/],
      ["牌山", edit((u) => u.events.filter((e) => e.type === "kyoku_start").forEach((e) => (e.wall = { pile: [] }))), /pile|wall/],
      ["他家のツモ", edit((u, seat) => u.events.filter((e) => e.type === "tsumo" && e.actor !== seat).forEach((e) => (e.pai = "1p"))), /the draw of seat/],
      ["卓の状態の手牌", edit((u, seat) => u.states.forEach((s) => s.seats.filter((x) => x.seat !== seat).forEach((x) => (x.hand[0] = "1p")))), /is open/],
      ["ほかの席の選択肢", edit((u, seat) => void (seat === 1 && ((u.choices = ["pass", "pon"]), (u.decision = 0)))), /the choices are not/],
    ];
    for (const [name, wrap, why] of cases) {
      const { ps, start, logs } = table([H, H, AI], { wrap });
      start();
      await Promise.all(ps.map((p) => p.ended));
      expect(logs.join(), name).toMatch(/LEAK/);
      expect(logs.join(), name).toMatch(why);
      for (const p of ps) {
        // 画面には理由を送らない。違反した中身はどちらの席にも届いていない
        expect(p.of("error"), name).toEqual([{ type: "error", message: "the game cannot go on", fatal: true, cause: "game" }]);
        for (const u of p.of("update") as Update[]) expect(() => checkUpdate(p.seat, u, u.choices, u.from), name).not.toThrow();
      }
    }
  });
  it("lets every real update through, for every seat of a whole hanchan (the check does not stop a fair game)", async () => {
    for (const seed of ["0x1"]) {
      const { ps, start, logs } = table([H, H, H], { length: "hanchan", seed });
      start();
      await Promise.all(ps.map((p) => p.ended));
      expect(logs).toEqual([]);
      for (const p of ps) expect(p.of("error")).toEqual([]);
    }
  }, 120_000);
  it("a skipped or repeated line is refused too", () => {
    const u = { from: 3, events: [], states: [], uses: [], choices: null, nuki_all: 0, nuki_stopped: false, decision: null, over: false } as GameUpdate;
    expect(() => checkUpdate(0, u, null, 2)).toThrow(LeakError);
    expect(() => checkUpdate(0, u, null, 3)).not.toThrow();
  });
});

// 型の確かめ：受け口に渡る局の中身は、この 4 種類だけ
const _kinds: Extract<GameMessage, { type: "update" | "clock" | "log" | "error" }>["type"][] = ["update", "clock", "log", "error"];
void _kinds;
