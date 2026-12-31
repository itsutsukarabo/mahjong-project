// 対局（src/match.ts・src/hub.ts）と、送る前の確かめ（src/guard.ts）：本物のエンジンで、受け口から最後まで打つ
import type { GameMessage, GameUpdate } from "@mj/engine/game-protocol";
import { DEFAULT_PACING, NO_PACING, type Pacing } from "@mj/engine/pacing";
import { ManualClock } from "@mj/engine/manual-clock";
import { RESULT_WAIT, showInputOf, showMs } from "@mj/table-model";
import type { TableEngine } from "@mj/engine/table-loop";
import { describe, expect, it } from "vitest";
import { tableSession } from "../src/engine.ts";
import { checkUpdate, LeakError } from "../src/guard.ts";
import { drawLots, Hub, type ServerMessage } from "../src/hub.ts";
import { Rooms, type SeatSpec } from "../src/rooms.ts";

import { AI, H, Player, standinsOfLog, stopAt, table, tick, TIME, told, type Update, until } from "./player.ts";

describe("a game over the connections", () => {
  it("2 people and an AI, 3 people: everyone plays to the end and gets every line of their own view, and nothing else", async () => {
    for (const seats of [[H, H, AI], [AI, H, H], [H, H, H]]) {
      const { ps, start } = table(seats);
      start();
      await Promise.all(ps.map((p) => p.ended));
      for (const p of ps) {
        expect(p.of("started")).toEqual([{ type: "started", seat: p.seat, rules: { base: "tenhou-sanma", edits: { "table.length": "single", "time.enabled": true, "time.per_action": 10, "time.reserve": 20 } } }]);
        const during = p.got.slice(0, p.got.findIndex((m) => m.type === "update" && m.over) + 1);
        const text = JSON.stringify(during);
        for (const bad of ['"pile"', "wall_salt", "game_seed", "pacing", "afterDiscard"]) expect(text).not.toContain(bad);
        for (const q of ps) if (q !== p) expect(text).not.toContain(q.key);
        expect(p.lines()[0]!.visibility).toBe(`seat:${p.seat}`);
        for (const e of p.lines()) if (e.type === "tsumo") expect(e.pai === "?").toBe(e.actor !== p.seat);
        expect(p.of("error")).toEqual([]);
        // 全情報版は終わってから
        p.lobby({ type: "log" });
        const full = p.of("log")[0]!.text.trim().split("\n");
        expect(full).toHaveLength(p.lines().length);
        expect(full[0]).not.toContain("standin");
        expect(JSON.parse(full[0]!).seed.game_seed).toBe("0x5");
      }
    }
  });

  it("hanchan: after every win and draw the window waits for every person's OK; there is no next-kyoku button", async () => {
    const waits = { result: { okMs: 60_000, gapMs: 0, spareMs: 0 }, fever: { okMs: 0, gapMs: 0, spareMs: 0 }, anim: false };
    const { ps, start } = table([H, H, AI], { length: "hanchan", pacing: { ...NO_PACING, win: 1 }, waits });
    ps[1]!.autoOk = false;
    start();
    const ok = () => ps[0]!.of("win_wait").filter((w) => "show_ms" in w && w.ok && w.left !== null);
    await until(() => ok().length === 1, "the first window");
    const n = ps[0]!.got.length;
    await new Promise((r) => setTimeout(r, 50));
    // 1 人が押していないので、行は増えない
    expect(ps[0]!.got.length).toBe(n);
    const w = ok()[0]!;
    ps[1]!.autoOk = true;
    ps[1]!.say({ type: "win_ok", seat_key: ps[1]!.key, kyoku_idx: w.kyoku_idx, event_idx: w.event_idx });
    await Promise.all(ps.map((p) => p.ended));
    const lines = ps[0]!.lines();
    expect(lines.filter((e) => e.type === "kyoku_end").length).toBeGreaterThan(3);
    // 窓は和了と流局の行ごとに 1 つ（窓の始めの left: null）、どの席にも同じもの
    const opened = ps[0]!.of("win_wait").filter((x) => x.left === null).map((x) => [x.kyoku_idx, x.event_idx]);
    expect(opened).toEqual(lines.filter((e) => e.type === "hora" || e.type === "ryukyoku").map((e) => [e.kyoku_idx, e.event_idx]));
    expect(ps[1]!.of("win_wait")).toEqual(ps[0]!.of("win_wait"));
    // だれも代わりの打ち手にならない
    expect(ps[0]!.of("room").every((r) => r.seats.every((x) => !x.standin))).toBe(true);
  });

  it("only the host starts, once, with every seat taken; the full log is refused before the end", async () => {
    const { hub, ps, room, start } = table([H, H, H]);
    ps[1]!.lobby({ type: "start" });
    expect(ps[1]!.of("rejected").at(-1)!.message).toBe("only the host starts the game");
    const open = table([H, H, AI]);
    const lone = new Player(open.hub);
    lone.say({ type: "create", name: "一人", player: lone.player });
    lone.lobby({ type: "sit", seat: 0 });
    lone.lobby({ type: "set_seat", seat: 2, spec: { kind: "ai", model: null } });
    lone.lobby({ type: "start" });
    expect(lone.of("rejected").at(-1)!.message).toBe("seats are still open");
    ps[0]!.pick = () => null;
    start();
    start();
    expect(ps[0]!.of("rejected").at(-1)!.message).toBe("started");
    ps[0]!.lobby({ type: "log" });
    expect(ps[0]!.of("rejected").at(-1)!.message).toMatch(/only after the game ends/);
    const late = new Player(hub);
    // 打っている間も部屋には入れる（見ているだけ：席には座れない）
    late.say({ type: "enter", room, name: "遅れた人", player: late.player });
    late.lobby({ type: "sit", seat: 2 });
    expect(late.of("rejected").at(-1)!.message).toBe("started");
    expect(late.of("update")).toEqual([]);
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
        expect(p.of("room").at(-1)!.seats.map((s) => s.name)).toEqual(order.map((i) => ["主", "友人1", null][i]));
      });
    }
  });
  it("a refused start puts the seats back, and drawLots gives every order", () => {
    const { hub, ps, room: code, start } = table([H, H, AI], { lots: () => [1, 2, 0] });
    // 確かめを通らないルール（set_rules では断る形）を、部屋に直に入れて、エンジンに始めるのを断らせる
    const room = hub.rooms.rejoin(code, ps[0]!.memberKey)!.room;
    room.rules = { base: "tenhou-sanma", edits: { "time.enabled": true, "time.per_action": 0, "time.reserve": 0 } };
    start();
    start();
    // 2 回目も「主だけ」ではなく同じ理由で断られる＝主の席が戻っている
    const why = ps[0]!.of("rejected").map((m) => m.message);
    expect(why).toHaveLength(2);
    expect(why[1]).toBe(why[0]);
    expect(why[0]).toMatch(/per_action|reserve/);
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
    p.say({ type: "create", name: "主", player: p.player });
    p.lobby({ type: "set_seat", seat: 2, spec: { kind: "ai", model: "s3c@u150" } });
    expect(p.of("rejected").at(-1)!.message).toMatch(/no such model/);
    expect(p.of("room").at(-1)!.seats[2]).toMatchObject({ kind: "open" });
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
          p.say({ type: "start", member_key: p.memberKey, pacing });
          p.say({ type: "pacing", seat_key: p.key, pacing });
        }
        expect(ps[0]!.of("rejected").map((m) => m.message)).toEqual(["unknown field pacing", 'unknown type "pacing"']);
        expect(ps[0]!.of("started")).toEqual([]);
      }
      start();
      await Promise.all(ps.map((p) => p.ended));
      const lines = ps[0]!.lines();
      const windows = ps[0]!.of("win_wait").flatMap((w) => ("show_ms" in w && w.left === null ? [{ show_ms: w.show_ms, line: lines.find((e) => e.kyoku_idx === w.kyoku_idx && e.event_idx === w.event_idx)! }] : []));
      return { slept, windows };
    };
    for (const send of [false, true]) {
      const { slept, windows } = await run(send);
      expect(slept.length).toBeGreaterThan(30);
      const max = DEFAULT_PACING.afterDiscard[1];
      // 結果の窓（友人戦の F2）も既定の長さ：演出（式のとおり。600 ms 以上）・1 秒ずつの残り・余り 7 秒。ほかは既定の範囲の待ち
      expect(windows.length).toBeGreaterThan(0);
      for (const w of windows) expect(w.show_ms).toBe(showMs(showInputOf(w.line)));
      const win = new Set([...windows.map((w) => w.show_ms), RESULT_WAIT.spareMs]);
      expect(slept.filter((x) => !win.has(x)).every((x) => x > 0 && x <= max)).toBe(true);
      // 打牌の後の待ち（0.7 秒より長いのは打牌の後だけ）も入っている
      expect(slept.some((x) => x > DEFAULT_PACING.turn[1])).toBe(true);
    }
  });
});

describe("a connection that goes, and comes back (GAME_PROTOCOL 5.6)", () => {
  /** 切れた席を待つ長さを短く（1 手 0.3 秒、予備なし） */
  const QUICK = { enabled: true, per_action: 0.3, reserve: 0 };

  it("back within the time of the decision: the same choices come again, the person's own answer counts, and no stand-in appears anywhere", async () => {
    // 時計はテストが進める（待っている間に、実時間で持ち時間が尽きない）
    const clock = new ManualClock();
    const { hub, ps, room, start } = table([H, H, AI], { clock, time: { enabled: true, per_action: 3, reserve: 10 } });
    const [a, b] = ps as [Player, Player];
    const stopped = stopAt(b, 3);
    start();
    await until(stopped, "the third decision");
    const asked = (b.of("update") as Update[]).filter((u) => u.decision !== null).at(-1)!;
    const seen = a.lines().length;
    b.conn.gone();
    // 1 手の分が過ぎて予備に入っても待つ。その間、ほかの人の画面は進まない
    await clock.advance(5500);
    expect(a.lines().length).toBe(seen);
    expect(a.of("room").at(-1)!.seats[1]).toMatchObject({ connected: false, standin: false });
    const b2 = new Player(hub);
    [b2.key, b2.seat] = [b.key, 1];
    b2.pick = () => null;
    b2.rejoinAs(b);
    const again = b2.of("update")[0] as Update;
    expect([again.from, again.choices, again.decision]).toEqual([0, asked.choices, asked.decision]);
    // 切れている間も時計は進んでいた
    expect(b2.of("clock")[0]!.reserve).toBeLessThanOrEqual(100);
    await clock.advance(100);
    await until(() => b2.of("clock").some((c) => c.decision === asked.decision), "the clock of the decision");
    expect(b2.of("clock").find((c) => c.decision === asked.decision)!.reserve).toBeLessThan(100);
    b2.pick = new Player(hub).pick;
    // 戻った時に新しい席の鍵が渡る（前の鍵は使えない）
    b2.say({ type: "act", seat_key: b2.key, action: b2.pick(again), decision: asked.decision });
    await Promise.all([a.ended, b2.ended]);
    expect(b2.of("rejected")).toEqual([]);
    expect(told(a, 1)).toEqual([false]);
    expect(standinsOfLog(a)).toBeUndefined();
  });

  it("the stand-in is told to the others like a timeout: only with that seat's next draw or the end of the kyoku", async () => {
    const { ps, start } = table([H, H, AI], { length: "hanchan", time: QUICK });
    const [a, b] = ps as [Player, Player];
    const stopped = stopAt(b, 3);
    start();
    await until(stopped, "the third decision");
    b.conn.gone();
    const n = a.lines().length;
    await until(() => told(a, 1).includes(true), "the others are told");
    const at = a.got.findIndex((m) => m.type === "room" && m.seats[1]!.standin);
    const next = a.got.slice(at).find((m) => m.type === "update") as Update;
    expect(next.from).toBeGreaterThan(n);
    expect(next.events.some((e) => e.type === "kyoku_end" || (e.type === "tsumo" && e.actor === 1))).toBe(true);
    a.conn.gone();
  });

  it("leaving by oneself: the stand-in takes the waiting decision at once, the others do not wait and are told at once; back gives the next decision", async () => {
    // 1 手 600 秒：代わりの番を待っていたら、テストの上限（300 秒）の中では進まない
    const { hub, ps, room, start } = table([H, H, AI], { length: "hanchan", time: { enabled: true, per_action: 600, reserve: 0 } });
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
    b.say({ type: "leave", seat_key: b.key });
    expect(b.closed).toEqual(["left"]);
    expect(a.of("room").at(-1)!.seats[1]).toMatchObject({ connected: false, standin: true });
    await until(stoppedA, "the others go on");
    const b2 = new Player(hub);
    [b2.key, b2.seat] = [b.key, 1];
    b2.rejoinAs(b);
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
  });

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
    expect(a.of("room").at(-1)!.seats[1]).toMatchObject({ connected: false, standin: true });
    const last = b.lines().at(-1)!;
    expect(standinsOfLog(a)).toEqual([{ seat: 1, from_decision: asked, after: [last.kyoku_idx, last.event_idx], until: null, by: "RuleBot", reason: "disconnected" }]);
  });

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
    b2.rejoinAs(b);
    expect(b2.of("resumed")).toEqual([{ type: "resumed", room, seat: 1, rules: { base: "tenhou-sanma", edits: { "time.enabled": true, "time.per_action": 0.3 } }, over: false }]);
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
  });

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
      q.rejoinAs(p);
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
  });

  it("a second screen with the same key takes the seat: the first is closed, the waiting decision stays, no stand-in", async () => {
    const { hub, ps, room, start } = table([H, H, AI]);
    const [a, b] = ps as [Player, Player];
    const stopped = stopAt(b, 2);
    start();
    await until(stopped, "the second decision");
    const b2 = new Player(hub);
    [b2.key, b2.seat] = [b.key, 1];
    b2.rejoinAs(b);
    expect(b.of("error").at(-1)!.fatal).toBe(true);
    expect(b.closed).toHaveLength(1);
    expect((b2.of("update")[0] as Update).choices).not.toBeNull();
    await Promise.all([a.ended, b2.ended]);
    expect(told(a, 1)).toEqual([false]);
    expect(standinsOfLog(a)).toBeUndefined();
  });

  it("a wrong key and a wrong room get the same words; after the end the person is back in the waiting room, and the new seat key gives the log", async () => {
    const { hub, ps, room, start } = table([H, H, AI]);
    const [a, b] = ps as [Player, Player];
    start();
    const x = new Player(hub);
    x.say({ type: "rejoin", room, member_key: "x".repeat(43) });
    x.say({ type: "rejoin", room: "0".repeat(16), member_key: b.memberKey });
    // 席の鍵は入室の鍵にならない
    x.say({ type: "rejoin", room, member_key: b.key });
    expect(x.of("rejected").map((m) => m.message)).toEqual(["no_room", "no_room", "no_room"]);
    await Promise.all([a.ended, b.ended]);
    a.conn.gone();
    b.conn.gone();
    await tick(5);
    const b2 = new Player(hub);
    b2.rejoinAs(b);
    expect(b2.of("resumed")).toEqual([]);
    expect(b2.of("update")).toEqual([]);
    expect(b2.of("room").at(-1)).toMatchObject({ state: "waiting" });
    expect(b2.of("seated")[0]!.seat).toBe(1);
    expect(standinsOfLog(b2)).toBeUndefined();
  });

  it("every person gone: a stand-in game for a while, then it stops and the room goes back to waiting (it is kept); someone back in time keeps the game", async () => {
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
        a2.rejoinAs(a);
        expect(a2.of("resumed")).toHaveLength(1);
        await new Promise((r) => setTimeout(r, 200));
        expect(a2.conn.room!.state).toBe("playing");
        a2.conn.gone();
      }
      const r = a.conn.room!;
      await until(() => r.state === "waiting", "the game stops");
      expect(hub.rooms.size).toBe(1);
    }
  });
});

describe("a game that only stand-ins play", () => {
  it("lets the server look at the other connections between the moves, even without waits", async () => {
    const { hub, ps, start, room } = table([H, H, AI], { length: "hanchan", time: { enabled: true, per_action: 0.1, reserve: 0 } });
    ps.forEach((p) => (p.pick = () => null));
    start();
    ps.forEach((p) => p.conn.gone());
    // どちらの席も 1 回ずつ持ち時間が過ぎて、代わりになるまで（席の鍵の外からは見えないので、部屋の帳面から対局を見る）
    const r = ps[0]!.conn.room!;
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
  });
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
      if (n >= 0 || m.type !== "room" || !m.seats[1]!.standin) return;
      expect(b.of("clock").filter((c) => c.timed_out)).toHaveLength(3);
      expect(told(a, 1)).toEqual([false]);
      n = a.lines().length;
    };
    start();
    await until(() => n >= 0, "the person is told");
    await until(() => told(a, 1).includes(true), "the others are told");
    // 知らせの後に初めて届いた行に、その席のツモか局の終わりがある
    const at = a.got.findIndex((m) => m.type === "room" && m.seats[1]!.standin);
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
  });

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
  });
  it("fever games: every update of every seat passes, also while the kyoku goes on after a win; a draw or a tile not shown at the win is refused", async () => {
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
      // 局と局の間で event loop に手を戻す（戻さずに 30 局を打つと vitest の worker が止まったままになる。slots.test.ts と同じ形、2026-12-26）
      await new Promise<void>((r) => setImmediate(r));
    }
    expect(after).toBeGreaterThan(20);
    expect(caught).toBe(after * 2);
  });
  it("a skipped or repeated line is refused too", () => {
    const u = { from: 3, events: [], states: [], uses: [], choices: null, nuki_all: 0, nuki_stopped: false, decision: null, over: false } as GameUpdate;
    expect(() => checkUpdate(0, u, null, 2)).toThrow(LeakError);
    expect(() => checkUpdate(0, u, null, 3)).not.toThrow();
  });
});

// 型の確かめ：受け口に渡る局の中身は、この 4 種類だけ
const _kinds: Extract<GameMessage, { type: "update" | "clock" | "log" | "error" }>["type"][] = ["update", "clock", "log", "error"];
void _kinds;

describe("the four switches are held by the server (GAME_PROTOCOL 5.6, owner 2026-12-31)", () => {
  it("a seat that sends its switches is not asked what they decide: the update carries the answer, the game goes on without the screen's answer, and the timing says auto", async () => {
    let timing = "";
    const { ps, start } = table([H, H, AI], { record: (r) => void (timing = r.timing) });
    const [a, b] = ps as [Player, Player];
    const ON = { autoWin: true, noCalls: true, autoDiscard: true, autoNuki: true };
    // 窓が来たら切り替えを送る（画面と同じ）。auto の付いた判断には答えない
    const usual = a.pick;
    a.on = (m) => {
      if (m.type === "start_check") a.say({ type: "auto", seat_key: a.key, auto: ON });
    };
    a.pick = (u) => (u.auto !== undefined ? null : usual(u));
    start();
    await Promise.all(ps.map((p) => p.ended));
    const ups = a.of("update") as Update[];
    const decided = ups.filter((u) => u.auto !== undefined);
    expect(decided.length).toBeGreaterThan(5);
    for (const u of decided) expect(u.choices).toContain(u.auto);
    // もう 1 人には auto が付かない（切り替えを送っていない）
    expect((b.of("update") as Update[]).some((u) => u.auto !== undefined)).toBe(false);
    for (const p of ps) expect(p.of("error")).toEqual([]);
    expect(a.of("rejected")).toEqual([]);
    expect(a.over()).toBe(true);
    // 考えた時間の記録：切り替えで答えた判断は by: "auto"・used 0（サーバーの中の記録）
    await until(() => timing !== "", "the record");
    const rows = timing.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.type === "decision" && l.seat === a.seat && l.by === "auto");
    expect(rows.length).toBe(decided.length);
    for (const r of rows) expect(r.used).toBe(0);
  });

  it("a switch sent without a game is dropped quietly", () => {
    const { ps } = table([H, AI, AI]);
    ps[0]!.say({ type: "auto", seat_key: ps[0]!.key, auto: { autoWin: true, noCalls: false, autoDiscard: false, autoNuki: false } });
    expect(ps[0]!.of("rejected")).toEqual([]);
    expect(ps[0]!.of("error")).toEqual([]);
  });
});

describe("ping and the average seconds of each person (owner 2026-12-31)", () => {
  it("a ping after every deal to every person, kept in the record (timing) and the averages per seat in /status; another seat's number or a second pong counts nothing", async () => {
    let timing = "";
    const { ps, start, hub, logs } = table([H, H, AI], { length: "hanchan", record: (r) => void (timing = r.timing) });
    const [a, b] = ps as [Player, Player];
    // b は 1 回目の ping に、a の番号でも答える（ほかの席の番号は捨てる）・同じ番号を 2 度返す
    b.on = (m) => {
      if (m.type === "ping") {
        const other = a.of("ping").at(-1);
        if (other) b.say({ type: "pong", seat_key: b.key, n: other.n });
        b.say({ type: "pong", seat_key: b.key, n: m.n });
      }
    };
    start();
    await Promise.all(ps.map((p) => p.ended));
    await until(() => timing !== "", "the record");
    const lines = timing.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    const kyoku = a.lines().filter((e) => e.type === "kyoku_start").length;
    expect(kyoku).toBeGreaterThan(3);
    for (const p of ps) {
      expect(p.of("ping").length).toBe(kyoku);
      const mine = lines.filter((l) => l.type === "ping" && l.seat === p.seat);
      expect(mine.map((l) => l.kyoku_idx)).toEqual([...Array(kyoku).keys()]);
      for (const l of mine) expect(Number(l.ms)).toBeGreaterThanOrEqual(0);
    }
    // /status の pace（終わった対局）：人の席だけ、ping の回数は局の数
    const done = hub.paceStatus().done;
    expect(done).toHaveLength(1);
    expect(done[0]!.seats.map((x) => [x.seat, x.pings])).toEqual(ps.map((p) => [p.seat, kyoku]).sort((x, y) => x[0]! - y[0]!));
    for (const x of done[0]!.seats) expect(x.sides).toBeGreaterThan(0);
    expect(logs).toEqual([]);
    // 往復の測りは、ほかの席に何も足さない（ping は自分の席にだけ。中身は番号だけ）
    for (const p of ps) for (const m of p.of("ping")) expect(Object.keys(m).sort()).toEqual(["n", "type"]);
  });
});
