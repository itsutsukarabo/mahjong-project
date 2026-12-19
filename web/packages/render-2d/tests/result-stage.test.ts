// 結果の窓の演出の進み（GAME_FRIEND_FLOW §7.1・§7.2）：ResultShow は table-model の showSteps の時間割どおりに形を替える
// （対戦のサーバーが待ちを出す式と同じ）。DOM のない所で、描いた窓の代わりの root で確かめる。本物の窓は apps/replay の tests/result-show.spec.ts
import type { TableView } from "@mj/log-types";
import * as tm from "@mj/table-model";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALICE_ALL_MAX, ALICE_MIN_HOLD_MS, FEVER_FIELDS, aliceStepMs } from "../src/fever-win";
import { ResultShow } from "../src/result-stage";

type V = Pick<TableView, "result" | "kyoku_idx" | "horas_in_kyoku">;
const hora = (ura: number, alice: number) => ({ actor: 1, target: 0, ura_indicators: Array.from({ length: ura }, () => "3s"), ...(alice > 0 && { alice_flipped: Array.from({ length: alice }, () => "1p") }) });
const view = (horas: object[], kyoku = 0): V => ({ kyoku_idx: kyoku, result: { horas, ryukyoku: null } as never });
const draw = (): V => ({ kyoku_idx: 0, result: { horas: [], ryukyoku: { reason: "exhaustive", tenpai: [true, false, false] } } as never });
/** 描いた窓がない root（showStage は何もしない） */
const root = { querySelector: () => null } as unknown as ParentNode;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the numbers stay where the stream reads them", () => {
  it("render-2d gives the same values as table-model (moved, not changed)", () => {
    expect([ALICE_ALL_MAX, ALICE_MIN_HOLD_MS, aliceStepMs(4)]).toEqual([tm.ALICE_ALL_MAX, tm.ALICE_MIN_HOLD_MS, tm.aliceStepMs(4)]);
    expect([ALICE_ALL_MAX, ALICE_MIN_HOLD_MS, aliceStepMs(4)]).toEqual([7, 2000, 300]);
    // 式の既定のめくった牌の欄の名前は、FEVER_FIELDS と同じ
    expect(tm.showInputOf({ type: "hora", ura_indicators: [], [FEVER_FIELDS.aliceFlipped]: ["1p"] })).toEqual({ ura: 0, alice: 1 });
  });
});

describe("ResultShow follows showSteps", () => {
  it("goes through the timetable, keeps the stage over redraws, and calls onDone once at the end", () => {
    const done = vi.fn();
    const s = new ResultShow(done);
    const v = view([hora(1, 2)]);
    const steps = tm.showSteps({ ura: 1, alice: 2 });
    expect(s.before(v, true, true)).toEqual({ ura: 0, alice: 0, done: false });
    s.after(root);
    expect(s.playing).toBe(true);
    for (const st of steps.slice(1)) {
      vi.advanceTimersByTime(st.at - 1 - elapsed());
      expect(s.before(v, true, true)).not.toEqual(st.stage); // 1 ms 前はまだ前の形
      vi.advanceTimersByTime(1);
      expect(s.before(v, true, true)).toEqual(st.stage); // 描き直しても続く
      s.after(root); // 2 回目の after は時間割を始め直さない
    }
    expect(done).toHaveBeenCalledTimes(1);
    expect(s.playing).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("with play false shows the last form at once; a draw has no show", () => {
    const done = vi.fn();
    const s = new ResultShow(done);
    expect(s.before(view([hora(2, 15)]), true, false)).toEqual({ ura: 2, alice: 15, done: true });
    s.after(root);
    expect(done).toHaveBeenCalledTimes(1);
    const t = new ResultShow();
    expect(t.before(draw(), true, true)).toEqual({ ura: 0, alice: 0, done: true });
  });

  it("stops when the window goes away or another window comes, and starts again for the next window", () => {
    const s = new ResultShow();
    s.before(view([hora(1, 0)]), true, true);
    s.after(root);
    expect(s.before(view([hora(1, 0)]), false, true)).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    // ダブロンの 2 人目の窓（resultHora 1）は別の窓：はじめから
    const two = view([hora(0, 0), hora(1, 3)]);
    expect(s.before(two, true, true, 0)).toEqual({ ura: 0, alice: 0, done: false });
    s.after(root);
    vi.advanceTimersByTime(tm.showMs({ ura: 0, alice: 0 }));
    expect(s.before(two, true, true, 0)!.done).toBe(true);
    expect(s.before(two, true, true, 1)).toEqual({ ura: 0, alice: 0, done: false });
  });
});

let t0 = 0;
/** 最初の after からの経った時間（advanceTimersByTime で進めた分） */
function elapsed(): number {
  return Date.now() - t0;
}
beforeEach(() => {
  t0 = Date.now();
});
