// 対局（src/match.ts・src/hub.ts）と、送る前の確かめ（src/guard.ts）：本物のエンジンで、受け口から最後まで打つ
import type { GameMessage, GameUpdate } from "@mj/engine/game-protocol";
import { DEFAULT_PACING, NO_PACING, type Pacing } from "@mj/engine/pacing";
import type { TableEngine } from "@mj/engine/table-loop";
import { ONLINE_PROTOCOL } from "@mj/engine/online";
import { check_full_log } from "@mj/engine/wasm";
import { describe, expect, it } from "vitest";
import { tableSession } from "../src/engine.ts";
import { checkUpdate, LeakError } from "../src/guard.ts";
import { drawLots, Hub, type ServerMessage } from "../src/hub.ts";
import type { MatchOptions } from "../src/match.ts";
import { Budget } from "../src/messages.ts";
import { Rooms, type SeatSpec } from "../src/rooms.ts";

type Update = GameUpdate & { type: "update" };
type Kind<T extends ServerMessage["type"]> = Extract<ServerMessage, { type: T }>;
const H: SeatSpec = { kind: "human" };
const AI: SeatSpec = { kind: "ai", model: null };

/** 持ち時間（オンラインには必ずある）。答える人は待たせない長さ */
const TIME = { enabled: true, per_action: 10, reserve: 20 };
const tick = (n = 1) => new Promise<void>((r) => { let i = 0; const f = () => (++i > n ? r() : void setImmediate(f)); f(); });
const until = async (f: () => boolean, what: string) => {
  for (let i = 0; i < 20_000 && !f(); i++) await new Promise((r) => setTimeout(r, 1));
  expect(f(), what).toBe(true);
};

/** 画面の代わり：選択肢が来たら答える */
class Player {
  got: ServerMessage[] = [];
  closed: string[] = [];
  key = "";
  seat = -1;
  /** 答え方（既定：ツモ切り・見送り・最初の選択肢）。null なら答えない */
  pick: (u: Update) => string | null = (u) => u.choices!.find((c) => c.endsWith(":tsumogiri") && c.startsWith("dahai:")) ?? u.choices!.find((c) => c === "pass") ?? u.choices![0]!;
  autoNext = true;
  /** 届くたびに呼ぶ */
  on: (m: ServerMessage) => void = () => {};
  readonly conn;
  readonly ended: Promise<void>;
  constructor(hub: Hub) {
    let end!: () => void;
    this.ended = new Promise((r) => (end = r));
    this.conn = hub.connect(
      (m) => {
        this.got.push(m);
        this.on(m);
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
  /** この人の部屋の対局が終わっているか（部屋の帳面から） */
  over(): boolean {
    return this.conn.room?.state === "over";
  }
  lines(): Record<string, unknown>[] {
    return this.of("update").flatMap((u) => (u as Update).events);
  }
}

// 受け口の数の上限は外す：待ちなしの対局は人よりずっと速い（上限の動きは hub.test.ts）
function table(seats: SeatSpec[], o: Partial<MatchOptions> & { length?: "single" | "hanchan"; time?: unknown; lots?: (n: number) => number[] } = {}) {
  const { length = "single", time = TIME, lots = (n) => Array.from({ length: n }, (_, i) => i), ...match } = o;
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
        expect(p.of("started")).toEqual([{ type: "started", seat: p.seat, length: "single", time: TIME }]);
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
    lone.say({ type: "create", length: "single", seats: [H, H, AI], name: "一人", time: TIME });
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
    p.say({ type: "create", length: "single", seats: [H, H, { kind: "ai", model: "s3c@u150" }], name: "主", time: TIME });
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

/** 全情報版を取り、牌譜の検査に通して、standins を返す */
function standinsOfLog(p: Player): unknown[] | undefined {
  p.say({ type: "log", seat_key: p.key });
  const text = p.of("log").at(-1)!.text;
  expect(() => check_full_log(text)).not.toThrow();
  return JSON.parse(text.split("\n")[0]!).standins;
}
/** ほかの人に知らせた、席 x の「代わりの打ち手か」の移り変わり */
const told = (p: Player, x: number) => p.of("seats").map((m) => m.seats[x]!.standin).filter((v, i, a) => i === 0 || v !== a[i - 1]);
/** n 回目に聞かれたら止まる人 */
function stopAt(p: Player, n: number): () => boolean {
  const usual = p.pick;
  let k = 0;
  p.pick = (u) => (++k === n ? null : usual(u));
  return () => k >= n;
}

describe("a connection that goes, and comes back (GAME_PROTOCOL 5.6)", () => {
  /** 切れた席を待つ長さを短く（1 手 0.3 秒、予備なし） */
  const QUICK = { enabled: true, per_action: 0.3, reserve: 0 };

  it("back within the time of the decision: the same choices come again, the person's own answer counts, and no stand-in appears anywhere", async () => {
    const { hub, ps, room, start } = table([H, H, AI], { time: { enabled: true, per_action: 3, reserve: 10 } });
    const [a, b] = ps as [Player, Player];
    const stopped = stopAt(b, 3);
    start();
    await until(stopped, "the third decision");
    const asked = (b.of("update") as Update[]).filter((u) => u.decision !== null).at(-1)!;
    const seen = a.lines().length;
    b.conn.gone();
    // 1 手の分が過ぎて予備に入っても待つ。その間、ほかの人の画面は進まない
    await new Promise((r) => setTimeout(r, 5500));
    expect(a.lines().length).toBe(seen);
    expect(a.of("seats").at(-1)!.seats[1]).toMatchObject({ connected: false, standin: false });
    const b2 = new Player(hub);
    [b2.key, b2.seat] = [b.key, 1];
    b2.pick = () => null;
    b2.say({ type: "resume", room, seat_key: b.key });
    const again = b2.of("update")[0] as Update;
    expect([again.from, again.choices, again.decision]).toEqual([0, asked.choices, asked.decision]);
    // 切れている間も時計は進んでいた
    expect(b2.of("clock")[0]!.reserve).toBeLessThanOrEqual(100);
    await until(() => b2.of("clock").some((c) => c.decision === asked.decision), "the clock of the decision");
    expect(b2.of("clock").find((c) => c.decision === asked.decision)!.reserve).toBeLessThan(100);
    b2.pick = new Player(hub).pick;
    b2.say({ type: "act", seat_key: b.key, action: b2.pick(again), decision: asked.decision });
    await Promise.all([a.ended, b2.ended]);
    expect(b2.of("rejected")).toEqual([]);
    expect(told(a, 1)).toEqual([false]);
    expect(standinsOfLog(a)).toBeUndefined();
  }, 30_000);

  it("the stand-in is told to the others like a timeout: only with that seat's next draw or the end of the kyoku", async () => {
    const { ps, start } = table([H, H, AI], { length: "hanchan", time: QUICK });
    const [a, b] = ps as [Player, Player];
    const stopped = stopAt(b, 3);
    start();
    await until(stopped, "the third decision");
    b.conn.gone();
    const n = a.lines().length;
    await until(() => told(a, 1).includes(true), "the others are told");
    const at = a.got.findIndex((m) => m.type === "seats" && m.seats[1]!.standin);
    const next = a.got.slice(at).find((m) => m.type === "update") as Update;
    expect(next.from).toBeGreaterThan(n);
    expect(next.events.some((e) => e.type === "kyoku_end" || (e.type === "tsumo" && e.actor === 1))).toBe(true);
    a.conn.gone();
  }, 30_000);

  it("leaving by oneself: the stand-in takes the waiting decision at once, the others do not wait and are told at once; back gives the next decision", async () => {
    // 1 手 30 秒：待っていたら、この時間の中では終わらない
    const { hub, ps, room, start } = table([H, H, AI], { length: "hanchan", time: { enabled: true, per_action: 30, reserve: 0 } });
    const [a, b] = ps as [Player, Player];
    const stopped = stopAt(b, 3);
    start();
    await until(stopped, "the third decision");
    const asked = (b.of("update") as Update[]).filter((u) => u.decision !== null).at(-1)!.decision!;
    const stoppedA = stopAt(a, 5);
    // ほかの席の鍵・でたらめな鍵では、どの受け口からもやめさせられない
    for (const key of [b.key, "x".repeat(43)]) a.say({ type: "leave", seat_key: key });
    expect(a.of("rejected").map((m) => m.message)).toEqual(["not your seat", "not your seat"]);
    expect(told(a, 1)).toEqual([false]);
    const from = Date.now();
    b.say({ type: "leave", seat_key: b.key });
    expect(b.closed).toEqual(["left"]);
    expect(a.of("seats").at(-1)!.seats[1]).toMatchObject({ connected: false, standin: true });
    await until(stoppedA, "the others go on");
    expect(Date.now() - from).toBeLessThan(10_000);
    const b2 = new Player(hub);
    [b2.key, b2.seat] = [b.key, 1];
    b2.say({ type: "resume", room, seat_key: b.key });
    expect(b2.of("resumed")).toHaveLength(1);
    // 代わりが引き受けた判断は戻らない
    expect((b2.of("update")[0] as Update).choices).toBeNull();
    expect(told(a, 1)).toEqual([false, true, false]);
    a.pick = new Player(hub).pick;
    const w = (a.of("update") as Update[]).filter((u) => u.decision !== null).at(-1)!;
    a.say({ type: "act", seat_key: a.key, action: a.pick(w), decision: w.decision });
    await Promise.all([a.ended, b2.ended]);
    expect((b2.of("update") as Update[]).filter((u) => u.decision !== null).every((u) => u.decision! > asked)).toBe(true);
    const rows = standinsOfLog(a) as { seat: number; from_decision: number; reason: string; until: unknown }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ seat: 1, from_decision: asked, reason: "disconnected" });
    expect(rows[0]!.until).not.toBeNull();
  }, 60_000);

  it("gone past the time: a stand-in plays that decision and the rest to the end, the others are told, and the full log carries the row", async () => {
    const { ps, start } = table([H, H, H], { time: QUICK });
    const [a, b, c] = ps as [Player, Player, Player];
    const stopped = stopAt(b, 3);
    start();
    await until(stopped, "the third decision");
    const asked = (b.of("update") as Update[]).filter((u) => u.decision !== null).at(-1)!.decision;
    const sent = b.got.length;
    b.conn.gone();
    await Promise.all([a.ended, c.ended]);
    expect(b.got.length).toBe(sent);
    expect(a.of("seats").at(-1)!.seats[1]).toMatchObject({ connected: false, standin: true });
    const last = b.lines().at(-1)!;
    expect(standinsOfLog(a)).toEqual([{ seat: 1, from_decision: asked, after: [last.kyoku_idx, last.event_idx], until: null, by: "RuleBot", reason: "disconnected" }]);
  }, 30_000);

  it("comes back after the time: the same lines again from the first, no choices of a decision the stand-in took, and the next decisions are the person's", async () => {
    const { hub, ps, room, start } = table([H, H, AI], { length: "hanchan", time: QUICK });
    const [a, b] = ps as [Player, Player];
    const stopped = stopAt(b, 4);
    start();
    await until(stopped, "the fourth decision");
    b.conn.gone();
    const n = b.lines().length;
    await until(() => a.lines().length > n + 6, "the game goes on");
    const b2 = new Player(hub);
    b2.key = b.key;
    b2.say({ type: "resume", room, seat_key: b.key });
    expect(b2.of("resumed")).toEqual([{ type: "resumed", room, seat: 1, length: "hanchan", time: QUICK, over: false }]);
    b2.seat = 1;
    const first = b2.of("update")[0] as Update;
    expect([first.from, first.choices, first.decision]).toEqual([0, null, null]);
    expect(first.events.slice(0, n)).toEqual(b.lines().slice(0, n));
    expect(first.states.length).toBe(first.events.length - 1);
    await Promise.all([a.ended, b2.ended]);
    expect(b2.lines()).toHaveLength(a.lines().length);
    expect(told(a, 1)).toEqual([false, true, false]);
    const rows = standinsOfLog(a) as { seat: number; until: unknown; reason: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ seat: 1, reason: "disconnected" });
    expect(rows[0]!.until).not.toBeNull();
    // 戻った後は本人が答えている
    expect((b2.of("update") as Update[]).filter((u) => u.decision !== null).length).toBeGreaterThan(5);
  }, 60_000);

  it("the same seat twice, and another seat in between: one row each time, in order", async () => {
    const { hub, ps, room, start } = table([H, H, AI], { length: "hanchan", time: QUICK });
    const [a, b] = ps as [Player, Player];
    const leaveAndReturn = async (p: Player, other: Player, at: number): Promise<Player> => {
      const stopped = stopAt(p, at);
      await until(stopped, `decision ${at}`);
      const n = p.lines().length;
      p.conn.gone();
      await until(() => other.lines().length > n + 4, "the game goes on");
      const q = new Player(hub);
      [q.key, q.seat] = [p.key, p.seat];
      q.say({ type: "resume", room, seat_key: p.key });
      return q;
    };
    const first = leaveAndReturn(b, a, 3);
    start();
    const b2 = await first;
    const a2 = await leaveAndReturn(a, b2, 4);
    const b3 = await leaveAndReturn(b2, a2, 5);
    await Promise.all([a2.ended, b3.ended]);
    const rows = standinsOfLog(a2) as { seat: number; until: unknown }[];
    expect(rows.map((r) => r.seat)).toEqual([1, 0, 1]);
    expect(rows.every((r) => r.until !== null)).toBe(true);
  }, 60_000);

  it("a second screen with the same key takes the seat: the first is closed, the waiting decision stays, no stand-in", async () => {
    const { hub, ps, room, start } = table([H, H, AI]);
    const [a, b] = ps as [Player, Player];
    const stopped = stopAt(b, 2);
    start();
    await until(stopped, "the second decision");
    const b2 = new Player(hub);
    [b2.key, b2.seat] = [b.key, 1];
    b2.say({ type: "resume", room, seat_key: b.key });
    expect(b.of("error").at(-1)!.fatal).toBe(true);
    expect(b.closed).toHaveLength(1);
    expect((b2.of("update")[0] as Update).choices).not.toBeNull();
    await Promise.all([a.ended, b2.ended]);
    expect(told(a, 1)).toEqual([false]);
    expect(standinsOfLog(a)).toBeUndefined();
  });

  it("a wrong key and a wrong room get the same words; after the end the seat key still gives the log", async () => {
    const { hub, ps, room, start } = table([H, H, AI]);
    const [a, b] = ps as [Player, Player];
    start();
    const x = new Player(hub);
    x.say({ type: "resume", room, seat_key: "x".repeat(43) });
    x.say({ type: "resume", room: "0".repeat(16), seat_key: b.key });
    expect(x.of("rejected").map((m) => m.message)).toEqual(["no_seat", "no_seat"]);
    await Promise.all([a.ended, b.ended]);
    a.conn.gone();
    b.conn.gone();
    await tick(5);
    const b2 = new Player(hub);
    b2.key = b.key;
    b2.say({ type: "resume", room, seat_key: b.key });
    expect(b2.of("resumed")[0]).toMatchObject({ seat: 1, over: true });
    expect(b2.of("update")).toEqual([]);
    expect(standinsOfLog(b2)).toBeUndefined();
  });

  it("every person gone: a stand-in game for a while, then it stops and the room is forgotten; someone back in time keeps it", async () => {
    for (const back of [false, true]) {
      const { hub, ps, room, start } = table([H, H, AI], { length: "hanchan", time: { enabled: true, per_action: 0.1, reserve: 0 }, allGoneMs: 60, pacing: { ...NO_PACING, afterDiscard: [0.01, 0.01], turn: [0.01, 0.01] } });
      const [a, b] = ps as [Player, Player];
      const stopped = stopAt(a, 2);
      start();
      await until(stopped, "the second decision");
      a.conn.gone();
      b.conn.gone();
      if (back) {
        const a2 = new Player(hub);
        [a2.key, a2.seat] = [a.key, 0];
        a2.pick = () => null;
        a2.say({ type: "resume", room, seat_key: a.key });
        expect(a2.of("resumed")).toHaveLength(1);
        await new Promise((r) => setTimeout(r, 200));
        expect(hub.rooms.size).toBe(1);
        a2.conn.gone();
      }
      await until(() => hub.rooms.size === 0, "the room is forgotten");
    }
  }, 30_000);
});

describe("a game that only stand-ins play", () => {
  it("lets the server look at the other connections between the moves, even without waits", async () => {
    const { hub, ps, start, room } = table([H, H, AI], { length: "hanchan", time: { enabled: true, per_action: 0.1, reserve: 0 } });
    ps.forEach((p) => (p.pick = () => null));
    start();
    ps.forEach((p) => p.conn.gone());
    // どちらの席も 1 回ずつ持ち時間が過ぎて、代わりになるまで（席の鍵の外からは見えないので、部屋の帳面から対局を見る）
    const r = hub.rooms.seatOf(room, ps[0]!.key)!.room;
    await until(() => [0, 1].every((x) => hub.match(r)!.standingIn(x, x)), "both seats have stand-ins");
    let turns = 0;
    for (let done = false; !done && turns < 50; turns++) {
      await tick();
      const x = new Player(hub);
      done = x.of("hello").length !== 1;
      x.conn.gone();
    }
    // 半荘が終わる前に、ほかの受け口を何十回も見ている（まとめて打ち切ると、1 回目の前に終わってしまう）
    expect(turns).toBe(50);
    expect(r.state).toBe("playing");
  }, 30_000);
});

describe("three timeouts in a row (GAME_PROTOCOL 5.6)", () => {
  // 1 手 0.1 秒。描いた知らせをすぐ送るので、時間切れは 0.1 秒で来る
  const SHORT = { enabled: true, per_action: 0.1, reserve: 0 };
  const showAtOnce = (p: Player) => {
    const usual = p.pick;
    p.pick = (u) => (setImmediate(() => p.say({ type: "shown", seat_key: p.key, decision: u.decision })), usual(u));
  };

  it("the person is told at once, the others only with that seat's next draw or the end of the kyoku; back gives the seat from the next decision", async () => {
    const { ps, start } = table([H, H, AI], { length: "hanchan", time: SHORT });
    const [a, b] = ps as [Player, Player];
    const usual = b.pick;
    b.pick = () => null;
    showAtOnce(a);
    showAtOnce(b);
    // 本人に届いた、その時の、ほかの人の受け口
    let n = -1;
    b.on = (m) => {
      if (n >= 0 || m.type !== "seats" || !m.seats[1]!.standin) return;
      expect(b.of("clock").filter((c) => c.timed_out)).toHaveLength(3);
      expect(told(a, 1)).toEqual([false]);
      n = a.lines().length;
    };
    start();
    await until(() => n >= 0, "the person is told");
    await until(() => told(a, 1).includes(true), "the others are told");
    // 知らせの後に初めて届いた行に、その席のツモか局の終わりがある
    const at = a.got.findIndex((m) => m.type === "seats" && m.seats[1]!.standin);
    const next = a.got.slice(at).find((m) => m.type === "update") as Update;
    expect(next.from).toBeGreaterThanOrEqual(n);
    expect(next.events.some((e) => e.type === "kyoku_end" || (e.type === "tsumo" && e.actor === 1))).toBe(true);
    b.pick = usual;
    showAtOnce(b);
    b.say({ type: "back", seat_key: b.key });
    expect(told(a, 1)).toEqual([false, true, false]);
    b.say({ type: "back", seat_key: b.key });
    expect(b.of("rejected").at(-1)!.message).toBe("you are already playing");
    await Promise.all([a.ended, b.ended]);
    const rows = standinsOfLog(a) as { seat: number; reason: string; until: unknown }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ seat: 1, reason: "timeouts" });
    expect(rows[0]!.until).not.toBeNull();
  }, 60_000);

  it("an answer starts the count again: two timeouts, an answer, two timeouts do not hand over the seat", async () => {
    const { ps, start } = table([H, H, AI], { time: SHORT });
    const [a, b] = ps as [Player, Player];
    const usual = b.pick;
    let n = 0;
    b.pick = (u) => (++n % 3 === 0 ? usual(u) : null);
    showAtOnce(a);
    showAtOnce(b);
    start();
    await Promise.all([a.ended, b.ended]);
    expect(b.of("clock").filter((c) => c.timed_out).length).toBeGreaterThan(3);
    expect(told(b, 1)).toEqual([false]);
    expect(standinsOfLog(a)).toBeUndefined();
  }, 60_000);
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
      ["代わりの打ち手の一覧", edit((u) => u.events.filter((e) => e.type === "game_start").forEach((e) => (e.standins = []))), /standins/],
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
  it("fever games (not yet played online): every update of every seat passes, also while the kyoku goes on after a win; a draw or a tile not shown at the win is refused", () => {
    let after = 0;
    let caught = 0;
    for (let seed = 0; seed < 30; seed++) {
      const s = tableSession({ rules: "fever-sanma", seed: `0x${seed.toString(16)}`, salt: "00112233445566778899aabbccddeeff", game_id: `f${seed}`, players: ["a", "b", "c"], engine_git: "test", length: "single", time: null }, [0, 1, 2]);
      const at = [0, 0, 0];
      for (;;) {
        const asked = new Map(JSON.parse(s.humans()) as [number, string[]][]);
        for (const seat of [0, 1, 2]) {
          const u = JSON.parse(s.update(seat, at[seat]!)) as GameUpdate;
          const mine = asked.get(seat) ?? null;
          checkUpdate(seat, u, mine, at[seat]!);
          at[seat]! += u.events.length;
          for (const st of u.states.filter((x) => !x.result)) {
            const won = st.seats.find((x) => x.seat !== seat && st.horas_in_kyoku!.some((h) => h.actor === x.seat));
            if (!won) continue;
            after++;
            const only = { ...u, events: [], states: [st], from: 0 };
            for (const spoil of [() => (won.drawn = "1p"), () => won.hand.push("9s", "9s", "9s", "9s", "9s")]) {
              const was: [string | null, string[]] = [won.drawn, [...won.hand]];
              spoil();
              expect(() => checkUpdate(seat, only, mine, 0)).toThrow(LeakError);
              [won.drawn, won.hand] = [was[0], was[1]];
              caught++;
            }
          }
        }
        if (s.is_over()) break;
        s.act(JSON.stringify([...asked].map(([seat, c]) => [seat, c.find((a) => a === "tsumo" || a.startsWith("ron")) ?? c.find((a) => a.startsWith("kita")) ?? c.find((a) => a.startsWith("reach")) ?? s.rulebot(seat)])));
      }
      s.free();
    }
    expect(after).toBeGreaterThan(20);
    expect(caught).toBe(after * 2);
  }, 60_000);
  it("a skipped or repeated line is refused too", () => {
    const u = { from: 3, events: [], states: [], uses: [], choices: null, nuki_all: 0, nuki_stopped: false, decision: null, over: false } as GameUpdate;
    expect(() => checkUpdate(0, u, null, 2)).toThrow(LeakError);
    expect(() => checkUpdate(0, u, null, 3)).not.toThrow();
  });
});

// 型の確かめ：受け口に渡る局の中身は、この 4 種類だけ
const _kinds: Extract<GameMessage, { type: "update" | "clock" | "log" | "error" }>["type"][] = ["update", "clock", "log", "error"];
void _kinds;
