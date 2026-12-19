// 和了のたびの結果の窓の待ち（GAME_PROTOCOL §5.8、src/win-wait.ts）：本物のエンジン（WASM）を仮の時計で進め、1 人の輪と人が複数の輪の両方で、
// 窓の残り・「確認」・一時停止・持ち時間・天鳳三麻を見る
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import init, { GameSession, TableSession } from "../pkg/mj_wasm.js";
import { type Engine, asHuman, runGame } from "../src/game-loop";
import type { GameMessage, GameRules, GameUpdate } from "../src/game-protocol";
import { DEFAULT_PACING, NO_PACING, Pacer, type Pacing, PausableClock, WIN_MS } from "../src/pacing";
import { runTable, type TableEngine } from "../src/table-loop";
import { RESULT_WAIT, resultWaitMs, showInputOf, showMs } from "@mj/table-model";
import { waitWin, WINDOW_WAITS, waitWindow, windowOf, type WinAt } from "../src/win-wait";
import { VirtualClock } from "./virtual-clock";

beforeAll(async () => {
  await init({ module_or_path: readFileSync(new URL("../pkg/mj_wasm_bg.wasm", import.meta.url)) });
});

interface Got {
  t: number;
  m: GameMessage;
}
interface Opts {
  seed: number;
  rules?: GameRules;
  win?: number;
  /** 人の席。1 つなら 1 人の対局の輪 */
  seats?: number[];
  /** 窓が出てから「確認」までの時間（ms）。なければ押さない */
  press?: (at: WinAt, n: number) => number | null;
  pause?: { window: number; after: number; ms: number };
  time?: { enabled: boolean; per_action: number; reserve: number };
  /** 人が考える時間（ms） */
  think?: number;
}
const WAITS: Pacing = { afterDiscard: [100, 100], turn: [50, 50], replacement: [20, 20] };

/** 和了できるなら和了、ほかは RuleBot。席ごとに届いたものと時刻を返す */
async function play(o: Opts): Promise<{ got: Map<number, Got[]>; log: string; closed: { at: WinAt; pressed: boolean; t: number }[]; opened: boolean[] }> {
  const seats = o.seats ?? [0];
  const base = new VirtualClock();
  const clock = new PausableClock(base);
  const pacer = new Pacer({ ...WAITS, ...(o.win === undefined ? {} : { win: o.win }) }, clock, () => 0);
  const got = new Map<number, Got[]>(seats.map((x) => [x, []]));
  const post = (seat: number, m: GameMessage) => void got.get(seat)!.push({ t: base.t, m });
  const cfg = { seed: `0x${o.seed.toString(16)}`, human_seat: seats[0], salt: "00112233445566778899aabbccddeeff", game_id: "w", players: ["a", "b", "c"], engine_git: "test", length: "single", rules: o.rules ?? "fever-sanma", time: o.time ?? { enabled: false, per_action: 0, reserve: 0 } };
  let windows = 0;
  const closed: { at: WinAt; pressed: boolean; t: number }[] = [];
  const opened: boolean[] = [];
  const winOk = (at: WinAt) => {
    const n = windows++;
    if (o.pause?.window === n) void base.sleep(o.pause.after).then(() => (clock.pause(), base.sleep(o.pause!.ms).then(() => clock.resume())));
    const ms = o.press?.(at, n) ?? null;
    return ms === null ? new Promise<void>(() => {}) : clock.sleep(ms);
  };
  const answer = async (s: { rulebot(x: number): string }, seat: number) => {
    await Promise.resolve();
    const u = got.get(seat)!.filter((g) => g.m.type === "update").at(-1)!.m as GameUpdate & { type: "update" };
    if (o.think) await clock.sleep(o.think);
    const win = u.choices!.find((a) => a === "tsumo" || a === "ron");
    return { action: win ?? asHuman(s.rulebot(seat), u.choices!), decision: u.decision!, at: clock.now() };
  };
  if (seats.length === 1) {
    const s = new GameSession(JSON.stringify(cfg));
    await base.run(runGame(s as Engine, () => ({ name: "t", choose: async (i) => s.rulebot(i.seat) }), seats[0]!, pacer, { post: (m) => post(seats[0]!, m), human: () => answer(s, seats[0]!), shown: async () => clock.now(), nextKyoku: async () => {}, winOk, alive: () => true }, clock));
    const log = s.finished_log();
    s.free();
    return { got, log, closed, opened };
  }
  const s = new TableSession(JSON.stringify({ ...cfg, time: o.time ?? null }), new Uint8Array(seats));
  // OK のない窓は約束を使わない（押しても早く進まない）。押す時間は OK のある窓だけで数える
  const windowOpen = (at: WinAt, ok: boolean) => (opened.push(ok), ok ? winOk(at) : new Promise<void>(() => {}));
  const windowClosed = (at: WinAt, pressed: boolean) => void closed.push({ at, pressed, t: base.t });
  await base.run(runTable(s as unknown as TableEngine, seats, () => ({ name: "t", choose: async (i) => s.rulebot(i.seat) }), pacer, { post, human: (seat) => answer(s, seat), cancelHuman: () => {}, shown: async () => clock.now(), windowOpen, windowClosed, alive: () => true }, clock));
  const log = s.finished_log();
  s.free();
  return { got, log, closed, opened };
}

const isWin = (g: Got) => g.m.type === "update" && (g.m.events.at(-1)?.type === "hora" || g.m.events.at(-1)?.type === "ryukyoku");
/** 窓ごとの、残りとその時刻（窓を出す update から測る）・次に届いたものまで */
const windowsOf = (g: Got[]) =>
  g.flatMap((x, i) => {
    if (!isWin(x)) return [];
    const u = x.m as GameUpdate & { type: "update" };
    const hora = u.events.at(-1)!;
    const rest = g.slice(i + 1);
    const n = rest.findIndex((y) => y.m.type !== "win_wait");
    const ticks = rest.slice(0, n).map((y) => ({ t: y.t - x.t, ...(y.m as GameMessage & { type: "win_wait" }) }));
    for (const k of ticks) expect([k.kyoku_idx, k.event_idx]).toEqual([hora.kyoku_idx, hora.event_idx]);
    const first = ticks[0] as { show_ms?: number; ok?: boolean } | undefined;
    return [{ ticks: ticks.map((k) => [k.t, k.left]), next: rest[n]!.t - x.t, continues: hora.continues === true, type: String(hora.type), line: hora as Record<string, unknown>, show: first?.show_ms ?? 0, ok: first?.ok ?? false, at: { kyoku_idx: Number(hora.kyoku_idx), event_idx: Number(hora.event_idx) } }];
  });
/** 窓の残りを除いた中身（時刻なし） */
const plain = (g: Got[]) => g.filter((x) => x.m.type !== "win_wait").map((x) => x.m);
/** 局が続く和了が 2 回以上ある局（8 は 2 回、18 は 3 回、41 は 4 回） */
const GOING_ON = [8, 18, 41];
/** 最後の和了で局が終わる局：2 人が同じ牌でロンする */
const DOUBLE_RON = 218;

// 1 人の対局の輪（Worker）：フィーバーのルールの和了だけ、2 秒と「確認」（今のまま。友人戦の F2 の Q1）
describe("the window after every win", () => {
  it("nobody presses: 2, 1 and the end after 2 s, for every win, also the last; then the game goes on at once", async () => {
    for (const seed of [...GOING_ON, DOUBLE_RON])
      for (const seats of [[0]]) {
        const { got } = await play({ seed, win: WIN_MS, seats });
        for (const x of seats) {
          const w = windowsOf(got.get(x)!);
          expect(w.length).toBeGreaterThanOrEqual(2);
          expect(w.at(-1)!.continues).toBe(seed !== DOUBLE_RON);
          for (const k of w) expect(k).toMatchObject({ ticks: [[0, 2], [1000, 1], [2000, 0]], next: 2000 });
        }
        // 窓の残りは、どの席にも同じ時に同じものが届く
        const all = seats.map((x) => got.get(x)!.filter((g) => g.m.type === "win_wait"));
        for (const a of all) expect(a).toEqual(all[0]);
      }
  });

  it("the press ends it at once, and the next window is whole again", async () => {
    const w = windowsOf((await play({ seed: 18, win: WIN_MS, press: (_, n) => (n === 0 ? 300 : n === 1 ? 1500 : null) })).got.get(0)!);
    expect(w.slice(0, 3).map((x) => [x.ticks, x.next])).toEqual([
      [[[0, 2], [300, 0]], 300],
      [[[0, 2], [1000, 1], [1500, 0]], 1500],
      [[[0, 2], [1000, 1], [2000, 0]], 2000],
    ]);
  });

  it("two people win on one tile: one window for each, with its own whole wait; in the first one nothing about the second has come", async () => {
    type U = GameUpdate & { type: "update" };
    for (const seats of [[0]])
      for (const press of [undefined, (_: WinAt, n: number) => (n === 0 ? 300 : null)]) {
        const { got } = await play({ seed: DOUBLE_RON, win: WIN_MS, seats, press });
        for (const x of seats) {
          const [one, two] = got.get(x)!.filter(isWin).slice(-2).map((g) => g.m as U) as [U, U];
          expect([one, two].map((u) => u.events.filter((e) => e.type === "hora").length)).toEqual([1, 1]);
          const [h1, h2] = [one, two].map((u) => u.events.at(-1)!) as [Record<string, unknown>, Record<string, unknown>];
          expect([h2.event_idx, h2.target, h2.pai]).toEqual([Number(h1.event_idx) + 1, h1.target, h1.pai]);
          expect(h2.actor).not.toBe(h1.actor);
          // 1 人目の窓の卓の状態には和了が 1 つだけ。選択肢も終わりの印もない
          expect([one, two].map((u) => u.states.at(-1)!.result!.horas.length)).toEqual([1, 2]);
          expect([one.choices, one.over]).toEqual([null, false]);
          const w = windowsOf(got.get(x)!).slice(-2);
          expect(w[0]).toMatchObject(press && seats.length === 1 ? { ticks: [[0, 2], [300, 0]], next: 300 } : { next: press ? 300 : 2000 });
          expect(w[1]).toMatchObject({ ticks: [[0, 2], [1000, 1], [2000, 0]], next: 2000 });
        }
      }
  });

  it("a pause stops it, and the rest comes after", async () => {
    const w = windowsOf((await play({ seed: 8, win: WIN_MS, pause: { window: 0, after: 400, ms: 5000 } })).got.get(0)!);
    expect(w[0]).toMatchObject({ ticks: [[0, 2], [6000, 1], [7000, 0]], next: 7000 });
  });

  it("changes nothing but the time: the same lines, choices, clocks and log with and without it; tenhou games have no window at all", async () => {
    const time = { enabled: true, per_action: 1, reserve: 3 };
    for (const rules of ["fever-sanma", "tenhou-sanma"] as const)
      for (const seed of rules === "fever-sanma" ? GOING_ON : [1, 2, 3])
        for (const seats of [[0]]) {
          const o = { seed, rules, seats, time, think: 1250 };
          const [off, on] = [await play(o), await play({ ...o, win: WIN_MS })];
          expect(on.log).toBe(off.log);
          for (const x of seats) {
            expect(off.got.get(x)!.some((g) => g.m.type === "win_wait")).toBe(false);
            expect(plain(on.got.get(x)!)).toEqual(plain(off.got.get(x)!));
            if (rules === "tenhou-sanma") expect(on.got.get(x)).toEqual(off.got.get(x));
          }
        }
  });

  it("a clock that wakes a little early: no second is sent twice", async () => {
    const c = new VirtualClock();
    // 本物の時計と同じで、頼んだ時間よりわずかに早く起きる（残りが 1 ms より多いときだけ）
    const early = { now: c.now, sleep: (ms: number) => c.sleep(ms > 1 ? ms - 0.4 : ms) };
    const lefts: number[] = [];
    await c.run(waitWin({ kyoku_idx: 0, event_idx: 9 }, 3000, new Promise<void>(() => {}), early, (m) => void lefts.push((m as { left: number }).left), () => true));
    expect(lefts).toEqual([3, 2, 1, 0]);
    expect(c.t).toBe(3000);
  });

  it("the default pacing has the window of 2 seconds; no pacing has none", () => {
    expect(NO_PACING.win ?? 0).toBe(0);
    expect(DEFAULT_PACING.win).toBe(2000);
  });
});

// オンラインの卓（友人戦の F2、GAME_FRIEND_FLOW ③-3・③-4、GAME_PROTOCOL §5.9）：どのルールでも和了と流局のたびに窓。
// 演出の長さは @mj/table-model の式、OK のある窓は 演出 ＋ 5 秒 ＋ 余り 7 秒、OK のない窓（局が続くフィーバーの和了・同時のロンの 1 人目）は 演出 ＋ 2 秒
describe("the windows of a table with people", () => {
  const T = [0, 1, 2];
  const okTicks = (show: number) => [[0, null], [show, 5], [show + 1000, 4], [show + 2000, 3], [show + 3000, 2], [show + 4000, 1], [show + 5000, 0]];
  const gapTicks = (show: number) => [[0, null], [show, 2], [show + 1000, 1], [show + 2000, 0]];

  it("nobody presses: the show, then 5 seconds to the screen's own press, then 7 more; a continuing fever win has no OK and closes after the show and 2 seconds", async () => {
    for (const seed of [...GOING_ON, DOUBLE_RON]) {
      const { got, closed } = await play({ seed, win: WIN_MS, seats: T });
      const w = windowsOf(got.get(0)!);
      expect(w.length).toBeGreaterThanOrEqual(2);
      for (const [i, k] of w.entries()) {
        // 演出の長さは牌譜の行だけから（式は table-model の 1 か所）
        expect(k.show).toBe(showMs(showInputOf(k.line)));
        const following = k.type === "hora" && w[i + 1]?.type === "hora" && w[i + 1]!.at.event_idx === k.at.event_idx + 1 && w[i + 1]!.at.kyoku_idx === k.at.kyoku_idx;
        if (k.continues || following) expect(k).toMatchObject({ ok: false, ticks: gapTicks(k.show), next: k.show + 2000 });
        else expect(k).toMatchObject({ ok: true, ticks: okTicks(k.show), next: k.show + 12_000 });
      }
      // 局を終える和了と流局は OK のある窓で、だれも押さなければ「そろわなかった」と閉じる
      expect(closed.filter((c) => !c.pressed).length).toBe(w.filter((k) => k.ok).length);
      const all = T.map((x) => got.get(x)!.filter((g) => g.m.type === "win_wait"));
      for (const a of all) expect(a).toEqual(all[0]);
    }
  });

  it("everybody presses: the window closes at once, after the show at the earliest; a window with no OK does not close early", async () => {
    const { got, closed, opened } = await play({ seed: 8, win: WIN_MS, seats: T, press: () => 300 });
    const w = windowsOf(got.get(0)!);
    for (const k of w) {
      if (k.ok) expect(k).toMatchObject({ ticks: [[0, null], [k.show, 5]], next: k.show + 300 });
      else expect(k).toMatchObject({ ticks: gapTicks(k.show), next: k.show + 2000 });
    }
    expect(opened).toEqual(w.map((k) => k.ok));
    expect(closed.every((c) => c.pressed)).toBe(true);
  });

  it("two people win on one tile: the first window has no OK (the show and 2 seconds), the last one has", async () => {
    // 押すのは演出（1.3 秒ほど）の後（画面は演出の間は押せない）
    const { got } = await play({ seed: DOUBLE_RON, win: WIN_MS, seats: T, press: () => 5000 });
    const [one, two] = windowsOf(got.get(0)!).slice(-2) as [ReturnType<typeof windowsOf>[number], ReturnType<typeof windowsOf>[number]];
    expect([one.type, two.type, two.at.event_idx - one.at.event_idx]).toEqual(["hora", "hora", 1]);
    expect(one).toMatchObject({ ok: false, ticks: gapTicks(one.show), next: one.show + 2000 });
    expect(two.show).toBeLessThan(4000);
    expect(two).toMatchObject({ ok: true, next: 5000 });
  });

  it("tenhou sanma: a window with OK after every win and every draw; the lines, choices and log are the same as without the windows", async () => {
    const time = { enabled: true, per_action: 1, reserve: 3 };
    let draws = 0;
    // 種 5・11 は流局で終わる（7 は裏ドラ 1 枚の和了）
    for (const seed of [1, 5, 7, 11]) {
      const o = { seed, rules: "tenhou-sanma" as const, seats: T, time };
      const [off, on] = [await play(o), await play({ ...o, win: WIN_MS, press: () => 300 })];
      expect(on.log).toBe(off.log);
      const ends = on.log.trim().split("\n").map((l) => JSON.parse(l) as { type: string }).filter((e) => e.type === "hora" || e.type === "ryukyoku");
      for (const x of T) {
        expect(off.got.get(x)!.some((g) => g.m.type === "win_wait")).toBe(false);
        // 窓で切った分だけ update が分かれる。つなげた行・最後の選択肢は同じ
        const lines = (g: Got[]) => g.flatMap((y) => (y.m.type === "update" ? y.m.events : []));
        expect(lines(on.got.get(x)!)).toEqual(lines(off.got.get(x)!));
        const w = windowsOf(on.got.get(x)!);
        expect(w.map((k) => k.type)).toEqual(ends.map((e) => e.type));
        draws += w.filter((k) => k.type === "ryukyoku").length;
        for (const k of w.filter((y) => y.type === "ryukyoku")) expect([k.show, k.ok]).toEqual([0, true]);
      }
    }
    expect(draws).toBeGreaterThan(0);
  });

  it("no pacing has no window (the tests of the server)", async () => {
    const { got } = await play({ seed: 8, seats: T });
    expect(got.get(0)!.some((g) => g.m.type === "win_wait")).toBe(false);
  });

  it("the plan of one window follows the rules' formula: the same length as resultWaitMs", () => {
    const h = (o: Record<string, unknown>) => ({ type: "hora", ura_indicators: [], alice_flipped: [], ...o });
    const cases: [Record<string, unknown>, boolean][] = [
      [h({ ura_indicators: ["1m"], alice_flipped: new Array(15).fill("1p") }), false],
      [h({}), false],
      [h({ continues: true, alice_flipped: ["1p", "2p"] }), false],
      [h({ ura_indicators: ["1m", "2m"] }), true],
      [{ type: "ryukyoku", reason: "exhaustive", tenpai: [true, false, false] }, false],
    ];
    const got = cases.map(([l, f]) => windowOf(l, f));
    expect(got.map((w) => [w.showMs, w.ok, w.countMs, w.spareMs])).toEqual([
      [3400, true, 5000, 7000],
      [600, true, 5000, 7000],
      [600 + 2 * 160, false, 2000, 0],
      [1400, false, 2000, 0],
      [0, true, 5000, 7000],
    ]);
    // OK のある窓・同時のロンの 1 人目は ③-3 の式、局が続くフィーバーの和了は ③-4 の式と同じ長さ
    expect(got[0]!.showMs + got[0]!.countMs + got[0]!.spareMs).toBe(resultWaitMs([showInputOf(cases[0]![0])], RESULT_WAIT).total);
    expect(got[3]!.showMs + got[3]!.countMs).toBe(resultWaitMs([showInputOf(cases[3]![0]), null], RESULT_WAIT).windows[0]);
    expect(got[2]!.showMs + got[2]!.countMs).toBe(resultWaitMs([showInputOf(cases[2]![0])], WINDOW_WAITS.fever).total);
    expect(resultWaitMs([null], RESULT_WAIT).total).toBe(12_000);
  });

  it("a clock that wakes a little early: no second is sent twice in a window either", async () => {
    const c = new VirtualClock();
    const early = { now: c.now, sleep: (ms: number) => c.sleep(ms > 1 ? ms - 0.4 : ms) };
    const lefts: (number | null)[] = [];
    const r = await c.run(waitWindow({ kyoku_idx: 0, event_idx: 9 }, { showMs: 700, ok: true, countMs: 3000, spareMs: 2000 }, new Promise<void>(() => {}), early, (m) => void lefts.push((m as { left: number | null }).left), () => true));
    expect(lefts).toEqual([null, 3, 2, 1, 0]);
    expect(r).toBe(false);
    expect(c.t).toBeGreaterThanOrEqual(5699);
  });
});
