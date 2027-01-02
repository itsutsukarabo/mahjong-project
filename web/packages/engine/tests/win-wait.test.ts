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
import { phaseMsOf, resultLine, soloWindowOf, waitSoloWindow, WINDOW_WAITS, waitWindow, windowOf, winAt, type WinAt } from "../src/win-wait";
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
  /** 人の席が複数の卓の窓の決まり（演出フェーズの表を替えるテスト） */
  waits?: import("../src/win-wait").WindowWaits;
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
    await base.run(runGame(s as Engine, () => ({ name: "t", choose: async (i) => s.rulebot(i.seat) }), seats[0]!, pacer, { post: (m) => post(seats[0]!, m), human: () => answer(s, seats[0]!), shown: async () => clock.now(), winOk, alive: () => true }, clock));
    const log = s.finished_log();
    s.free();
    return { got, log, closed, opened };
  }
  const s = new TableSession(JSON.stringify({ ...cfg, time: o.time ?? null }), new Uint8Array(seats));
  // OK のない窓は約束を使わない（押しても早く進まない）。押す時間は OK のある窓だけで数える
  const windowOpen = (at: WinAt, ok: boolean) => (opened.push(ok), ok ? winOk(at) : new Promise<void>(() => {}));
  const windowClosed = (at: WinAt, pressed: boolean) => void closed.push({ at, pressed, t: base.t });
  await base.run(runTable(s as unknown as TableEngine, seats, () => ({ name: "t", choose: async (i) => s.rulebot(i.seat) }), pacer, { post, human: (seat) => answer(s, seat), cancelHuman: () => {}, shown: async () => clock.now(), windowOpen, windowClosed, alive: () => true, ...(o.waits ? { waits: o.waits } : {}) }, clock));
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
    // 窓の時刻は、演出フェーズ（和了の発声。表の長さ）の後から測る。窓の始めの win_wait は、和了の update からちょうどその長さの後
    const ph = phaseMsOf(hora as Record<string, unknown>);
    const ticks = rest.slice(0, n).map((y) => ({ t: y.t - x.t - ph, ...(y.m as GameMessage & { type: "win_wait" }) }));
    for (const k of ticks) expect([k.kyoku_idx, k.event_idx]).toEqual([hora.kyoku_idx, hora.event_idx]);
    if (ticks.length) expect(ticks[0]!.t).toBe(0);
    const first = ticks[0] as { show_ms?: number; ok?: boolean } | undefined;
    return [{ ticks: ticks.map((k) => [k.t, k.left]), next: rest[n]!.t - x.t - ph, phase: ph, continues: hora.continues === true, type: String(hora.type), line: hora as Record<string, unknown>, show: first?.show_ms ?? 0, ok: first?.ok ?? false, at: { kyoku_idx: Number(hora.kyoku_idx), event_idx: Number(hora.event_idx) } }];
  });
/** 窓の残りを除いた中身（時刻なし） */
const plain = (g: Got[]) => g.filter((x) => x.m.type !== "win_wait").map((x) => x.m);
/** 局が続く和了が 2 回以上ある局（8 は 2 回、18 は 3 回、41 は 4 回） */
const GOING_ON = [8, 18, 41];
/** 最後の和了で局が終わる局：2 人が同じ牌でロンする */
const DOUBLE_RON = 218;

// 1 人の対局の輪（Worker。オーナー 2026-12-19、GAME_FRIEND_FLOW §8 第4版）：どのルールでも和了・流局のたびに、オンラインと同じ演出の窓。
// 局を終える窓は OK まで（上限なし）、局が続くフィーバーの和了と同時のロンの 1 人目は 演出 ＋ 2 秒（OK で早く閉じる）。残りの秒は送らない
const PRESS_LATE = 30_000;

describe("the line of a window (GAME_PROTOCOL §5.8 第30版, S1-h A1)", () => {
  it("is the last hora or ryukyoku; with chips the update of the last window ends with kyoku_end, which is skipped", () => {
    const hora = { type: "hora", kyoku_idx: 2, event_idx: 40 };
    const draw = { type: "ryukyoku", kyoku_idx: 3, event_idx: 70 };
    const end = (k: number, i: number) => ({ type: "kyoku_end", kyoku_idx: k, event_idx: i });
    expect(resultLine([{ type: "dahai" }, hora])).toBe(hora);
    expect(resultLine([{ type: "dahai" }, hora, end(2, 41)])).toBe(hora);
    expect(resultLine([draw, end(3, 71)])).toBe(draw);
    expect(winAt([hora, end(2, 41)])).toEqual({ kyoku_idx: 2, event_idx: 40 });
    expect(winAt([draw])).toEqual({ kyoku_idx: 3, event_idx: 70 });
    // 窓は和了・流局の後だけ（kyoku_end の前がほかの行なら、送り方の誤り）
    expect(() => winAt([{ type: "dahai", kyoku_idx: 0, event_idx: 1 }, end(0, 2)])).toThrow("the wait of a win comes after dahai");
  });
});

describe("the windows of a game alone", () => {
  it("nobody presses: a fever win that goes on closes 2 s after the show; the win or the draw that ends the kyoku waits for OK (still open after 30 s)", async () => {
    for (const seed of [...GOING_ON, DOUBLE_RON]) {
      const { got } = await play({ seed, win: WIN_MS, press: () => PRESS_LATE });
      const w = windowsOf(got.get(0)!);
      expect(w.length).toBeGreaterThanOrEqual(2);
      for (const [i, k] of w.entries()) {
        const last = i === w.length - 1;
        // 窓の始め（演出の間：open なし）と演出の後（open）の 2 つだけ。残りの秒は来ない
        expect(k.ticks).toEqual([
          [0, null],
          [k.show, null],
        ]);
        expect(k.ok).toBe(true);
        expect(k.show).toBe(showMs(showInputOf(k.line)));
        if (k.continues || (seed === DOUBLE_RON && i === w.length - 2)) expect(k.next, `${seed} ${i}`).toBe(k.show + 2000);
        else {
          expect(last).toBe(true);
          expect(k.next, `${seed} ${i}`).toBe(PRESS_LATE);
        }
      }
      const opens = got.get(0)!.filter((g) => g.m.type === "win_wait").map((g) => (g.m as { open?: boolean }).open === true);
      expect(opens).toEqual(w.flatMap(() => [false, true]));
    }
  });

  it("OK ends a window at once, also one that goes on by itself, and the next window is whole again", async () => {
    const { got } = await play({ seed: 18, win: WIN_MS, press: (_, n) => (n === 0 ? 1500 + 300 : n === 1 ? 10_000 : PRESS_LATE) });
    const w = windowsOf(got.get(0)!);
    // 0：演出の後に押す。1：押す前に 演出 ＋ 2 秒 で閉じる
    expect(w[0]!.next).toBe(Math.max(1800, w[0]!.show));
    expect(w[1]!.next).toBe(w[1]!.show + 2000);
    expect(w[2]!.next).toBe(w[2]!.continues ? w[2]!.show + 2000 : PRESS_LATE);
  });

  it("two people win on one tile: the first window goes on after the show and 2 s, the last waits for OK; in the first nothing about the second has come", async () => {
    type U = GameUpdate & { type: "update" };
    const { got } = await play({ seed: DOUBLE_RON, win: WIN_MS, press: () => PRESS_LATE });
    const [one, two] = got.get(0)!.filter(isWin).slice(-2).map((g) => g.m as U) as [U, U];
    expect([one, two].map((u) => u.states.at(-1)!.result!.horas.length)).toEqual([1, 2]);
    expect([one.choices, one.over]).toEqual([null, false]);
    const w = windowsOf(got.get(0)!).slice(-2);
    expect(w[0]!.next).toBe(w[0]!.show + 2000);
    expect(w[1]!.next).toBe(PRESS_LATE);
  });

  it("a pause stops it, and the rest comes after", async () => {
    const w = windowsOf((await play({ seed: 8, win: WIN_MS, press: () => PRESS_LATE, pause: { window: 0, after: 400, ms: 5000 } })).got.get(0)!);
    expect(w[0]!.continues).toBe(true);
    expect(w[0]!.ticks).toEqual([
      [0, null],
      [w[0]!.show + 5000, null],
    ]);
    expect(w[0]!.next).toBe(w[0]!.show + 5000 + 2000);
  });

  it("changes nothing but the time: the same lines, choices, clocks and log with and without the windows, in both rules", async () => {
    const time = { enabled: true, per_action: 1, reserve: 3 };
    const kinds = new Set<string>();
    for (const rules of ["fever-sanma", "tenhou-sanma"] as const)
      for (const seed of rules === "fever-sanma" ? GOING_ON : [1, 2, 5, 11]) {
        const o = { seed, rules, time, think: 1250 };
        const [off, on] = [await play(o), await play({ ...o, win: WIN_MS, press: () => PRESS_LATE })];
        expect(on.log).toBe(off.log);
        expect(off.got.get(0)!.some((g) => g.m.type === "win_wait")).toBe(false);
        expect(plain(on.got.get(0)!)).toEqual(plain(off.got.get(0)!));
        // 天鳳三麻も、局を終える和了・流局で OK まで待つ窓（1 局戦なので 1 つ。どちらかは牌譜の行で決まる）
        if (rules === "tenhou-sanma") {
          const w = windowsOf(on.got.get(0)!);
          const ends = off.log.trim().split("\n").map((l) => (JSON.parse(l) as { type: string }).type).filter((t) => t === "hora" || t === "ryukyoku");
          expect(w.length).toBe(1);
          expect(w[0]!.next).toBe(PRESS_LATE);
          expect([w[0]!.type, ends.length]).toEqual([ends[0], 1]);
          kinds.add(w[0]!.type);
        }
      }
    // 天鳳三麻の種は、和了と流局の両方を含む
    expect([...kinds].sort()).toEqual(["hora", "ryukyoku"]);
  });

  it("a clock that wakes a little early: the window sends its two notices once each and closes on time", async () => {
    const c = new VirtualClock();
    const early = { now: c.now, sleep: (ms: number) => c.sleep(ms > 1 ? ms - 0.4 : ms) };
    const got: [number, boolean][] = [];
    await c.run(waitSoloWindow({ kyoku_idx: 0, event_idx: 9 }, { phaseMs: 0, showMs: 1500, closeMs: 2000 }, new Promise<void>(() => {}), early, (m) => void got.push([c.t, (m as { open?: boolean }).open === true]), () => true));
    expect(got.map(([, o]) => o)).toEqual([false, true]);
    expect(Math.round(c.t)).toBe(3500);
  });

  it("the plan of a window alone: the same show as online; the kyoku's end waits for OK; a fever win that goes on and the first of two rons have 2 s", () => {
    const fever = { type: "hora", continues: true, ura_indicators: ["1p"], alice_flipped: [] };
    const end = { type: "hora", continues: false, ura_indicators: [] };
    // 演出フェーズ：和了（ここは actor も target もない行なのでロン）は表の 1000 ms（オーナー 2027-01-02 15:35。前は 500 ms）、流局と演出なし（テスト）は 0
    expect(soloWindowOf(fever, false)).toEqual({ phaseMs: 1000, showMs: showMs(showInputOf(fever)), closeMs: 2000 });
    expect(soloWindowOf(end, true)).toEqual({ phaseMs: 1000, showMs: 600, closeMs: 2000 });
    expect(soloWindowOf(end, false)).toEqual({ phaseMs: 1000, showMs: 600, closeMs: null });
    expect(soloWindowOf({ type: "ryukyoku" }, false)).toEqual({ phaseMs: 0, showMs: 0, closeMs: null });
    expect(soloWindowOf(fever, false, { anim: false, gapMs: 600000 })).toEqual({ phaseMs: 0, showMs: 0, closeMs: 600000 });
    expect(windowOf(fever, false).showMs).toBe(soloWindowOf(fever, false).showMs);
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
    const r = await c.run(waitWindow({ kyoku_idx: 0, event_idx: 9 }, { phaseMs: 0, showMs: 700, ok: true, countMs: 3000, spareMs: 2000 }, new Promise<void>(() => {}), early, (m) => void lefts.push((m as { left: number | null }).left), () => true));
    expect(lefts).toEqual([null, 3, 2, 1, 0]);
    expect(r).toBe(false);
    expect(c.t).toBeGreaterThanOrEqual(5699);
  });
});

// 演出フェーズ（オーナー 2026-12-31 の列の 1、GAME_PROTOCOL §5.8 第33版）：和了の後、表（@mj/table-model の SHOUT_PHASE_MS）の長さが過ぎてから
// 窓を開ける。窓の OK を待つ時間・局が続くフィーバーの和了のめくり直し（窓の演出）は、その後から。ほかの待ちは変えない
describe("the shout phase before a window (owner 2026-12-31)", () => {
  const T = [0, 1, 2];
  // 和了は 1000 ms（アクションごとの既定の値、オーナー 2027-01-02 15:35。前は 500 ms）
  it("the length is read from the table: a win is 1000 ms (ron and tsumo), a draw 0, and nothing with the show off", () => {
    expect(phaseMsOf({ type: "hora", actor: 1, target: 0 })).toBe(1000);
    expect(phaseMsOf({ type: "hora", actor: 1, target: 1 })).toBe(1000);
    expect(phaseMsOf({ type: "ryukyoku" })).toBe(0);
    expect(phaseMsOf({ type: "hora", actor: 1, target: 0 }, { anim: false })).toBe(0);
    expect(phaseMsOf({ type: "hora", actor: 1, target: 0 }, { phase: { ron: 1200 } })).toBe(1200);
    expect(phaseMsOf({ type: "hora", actor: 1, target: 1 }, { phase: { ron: 1200 } })).toBe(0);
  });

  it("during the phase no window comes and no OK counts; a longer table makes every window wait that much longer, and nothing else moves", async () => {
    for (const seed of [8, DOUBLE_RON]) {
      const base = await play({ seed, win: WIN_MS, seats: T, press: () => 300 });
      const long = await play({ seed, win: WIN_MS, seats: T, press: () => 300, waits: { ...WINDOW_WAITS, phase: { ron: 1700, tsumo: 1700 } } });
      expect(long.log).toBe(base.log);
      for (const me of T) {
        const g = long.got.get(me)!;
        const wins = g.flatMap((x, i) => (isWin(x) && (x.m as GameUpdate).events.at(-1)!.type === "hora" ? [i] : []));
        expect(wins.length).toBeGreaterThan(0);
        for (const i of wins) {
          // 和了の update の後、1.7 秒は何も来ない。その後に窓の始め（left: null）
          const next = g[i + 1]!;
          expect(next.m.type).toBe("win_wait");
          expect((next.m as { left: number | null }).left).toBeNull();
          expect(next.t - g[i]!.t).toBe(1700);
        }
        // 窓の中の時刻（窓の始めから測る）は表を替えても同じ：押す 0.3 秒・数えは窓の始めから。届く物の並びも同じ
        const rel = (r: typeof base) => r.got.get(me)!.flatMap((x, i, a) => (x.m.type === "win_wait" ? [[x.t - a.slice(0, i).filter((y) => y.m.type === "win_wait" && (y.m as { left: number | null }).left === null && (y.m as WinAt).event_idx === (x.m as WinAt).event_idx).concat(x.m.type === "win_wait" && (x.m as { left: number | null }).left === null ? [x] : []).at(0)!.t, (x.m as { left: number | null }).left]] : []));
        expect(rel(long)).toEqual(rel(base));
        expect(plain(long.got.get(me)!)).toEqual(plain(base.got.get(me)!));
      }
      // ほかの待ち（打牌の後・手番）は変わらない：和了の窓の外の update の間の長さが同じ
      const gaps = (r: typeof base) => {
        const us = r.got.get(0)!.filter((x) => x.m.type === "update");
        return us.slice(1).map((u, i) => [u.t - us[i]!.t, isWin(us[i]!)] as const).filter(([, w]) => !w).map(([d]) => d);
      };
      expect(gaps(long)).toEqual(gaps(base));
    }
  });
});
