// 人の席ごとの ping と平均の秒数（src/pace.ts、オーナー 2026-12-31 の列の 4）：作った記録の値で、平均の数え方と、プレイヤーに見せる範囲を確かめる
import { describe, expect, it } from "vitest";
import type { TimingLine } from "../src/game-protocol";
import { paceAll, paceOf, paceView } from "../src/pace";

const start: TimingLine = { type: "timing_start", format: "mj-timing/2", game_id: "g", started_at: "x", human_seats: [0, 2], time: { enabled: true, per_action: 5, reserve: 10 } };
type D = Extract<TimingLine, { type: "decision" }>;
const d = (seat: number, o: Partial<D>): TimingLine => ({ type: "decision", decision: 0, kyoku_idx: 0, event_idx: 0, seat, by: "human", action: "dahai:1m", ...o });
const ping = (seat: number, ms: number): TimingLine => ({ type: "ping", seat, kyoku_idx: 0, ms });

const lines: TimingLine[] = [
  start,
  ping(0, 40),
  ping(0, 60),
  ping(2, 100),
  // 席 0：手番 2 回（画面 1000・3000、局を進める側 1200・3400）、鳴きの判断 1 回（画面 500、side は数えない）
  d(0, { scene: "turn", screen_ms: 1000, side_ms: 1200 }),
  d(0, { scene: "turn", screen_ms: 3000, side_ms: 3400 }),
  d(0, { scene: "call", action: "pass", screen_ms: 500, side_ms: 700 }),
  // 数えないもの：自動の設定・全抜きの続き・代わりの打ち手・時間切れ・AI
  d(0, { by: "auto", scene: "turn", screen_ms: null, side_ms: 0 }),
  d(0, { by: "nuki", action: "kita" }),
  d(0, { by: "standin" as D["by"], side_ms: 9999 }),
  d(0, { scene: "turn", timed_out: true, screen_ms: null, side_ms: 10_000 }),
  d(1, { by: "ai", infer_ms: 30 }),
  // 席 2：手番 1 回（画面 2000、side 2500）。古い記録の形（scene なし）：見送りでない判断は手番
  d(2, { screen_ms: 2000, side_ms: 2500 }),
  d(2, { action: "ron", screen_ms: 800, side_ms: 900 }),
];

describe("ping and average seconds per person", () => {
  it("averages each seat over its own choices only: the ping, the screen's time and the side's time of turn choices", () => {
    expect(paceOf(lines)).toEqual([
      { seat: 0, ping_ms: 50, pings: 2, screen_ms: 1500, screens: 3, side_ms: 2300, sides: 2 },
      { seat: 2, ping_ms: 100, pings: 1, screen_ms: 1400, screens: 2, side_ms: 2500, sides: 1 },
    ]);
  });

  it("the average of all players gives every person the same weight, and skips a value nobody has", () => {
    expect(paceAll(paceOf(lines))).toEqual({ ping_ms: 75, screen_ms: 1450, side_ms: 2400 });
    // 1 人の対局の記録（ping なし）：ping は null、ほかは数える
    const solo: TimingLine[] = [{ type: "timing_start", format: "mj-timing/1", game_id: "s", started_at: "x", human_seat: 1, time: { enabled: false, per_action: 0, reserve: 0 } }, d(1, { scene: "turn", screen_ms: 700, side_ms: 900 })];
    expect(paceOf(solo)).toEqual([{ seat: 1, ping_ms: null, pings: 0, screen_ms: 700, screens: 1, side_ms: 900, sides: 1 }]);
    expect(paceAll(paceOf(solo))).toEqual({ ping_ms: null, screen_ms: 700, side_ms: 900 });
  });

  it("a player sees only their own values and the average of all — never another person's", () => {
    const p = paceOf(lines);
    const v = paceView(p, 0);
    expect(v).toEqual({ mine: p[0], all: { ping_ms: 75, screen_ms: 1450, side_ms: 2400 } });
    // 席 2 の値（ping 100・画面 1400・side 2500）は、席 0 に渡す形のどこにも出ない
    const text = JSON.stringify(v);
    for (const x of ["100", "1400", "2500"]) expect(text).not.toContain(x);
    expect(Object.keys(v).sort()).toEqual(["all", "mine"]);
    // 座っていない人（観ている人）は、全部の平均だけ
    expect(paceView(p, 1)).toEqual({ mine: null, all: v.all });
  });
});
