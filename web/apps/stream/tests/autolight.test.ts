// 重いときの手当ての判断（src/autolight.ts、STREAM_UI §3.10。オーナー 2026-12-21 の案 1）：
// そのページのふだんのコマの間隔（60 fps・30 fps）を基準にする。30 fps で描くページでは重くなければ入らず、本当に重くすれば入る。
// 60 fps では前の決め打ち（p95 25ms 超・50ms 超のコマ 3 つ以上で悪い、p95 18ms 以下・50ms 超なしで良い、2 回で入り 3 回で戻す）と同じ
import { describe, expect, it } from "vitest";
import { BASE_30, BASE_60, type LightInput, LightJudge } from "../src/autolight";

const w = (p50: number, p95: number, over50 = 0, over100 = 0, extra: Partial<LightInput> = {}): LightInput => ({ hidden: false, frames: 600, p50, p95, over50, over100, ...extra });

/** 判断を続けて流し、各区間の後に軽くしているかを返す */
const run = (judge: LightJudge, list: LightInput[]): boolean[] =>
  list.map((s) => {
    judge.next(s);
    return judge.light;
  });

/** 前の決め打ち（2026-12-05〜12-20 の main.ts そのまま） */
function oldRule(list: LightInput[]): boolean[] {
  let badRun = 0;
  let goodRun = 0;
  let light = false;
  return list.map((s) => {
    if (!s.hidden && s.frames > 0) {
      const bad = s.p95 > 25 || s.over50 >= 3;
      const good = s.p95 <= 18 && s.over50 === 0;
      badRun = bad ? badRun + 1 : 0;
      goodRun = good ? goodRun + 1 : 0;
      if (!light && badRun >= 2) light = true;
      else if (light && goodRun >= 3) light = false;
    }
    return light;
  });
}

/** 決まった種の乱数（テストを毎回同じにする） */
function rng(seed: number): () => number {
  let x = seed >>> 0;
  return () => {
    x = (x * 1664525 + 1013904223) >>> 0;
    return x / 2 ** 32;
  };
}

describe("LightJudge (STREAM_UI §3.10)", () => {
  it("a page drawn at 30 fps that is not heavy never turns light (the OBS custom frame rate 30 on 2026-12-20)", () => {
    // 2026-12-20 07:00〜07:05 の OBS の中の値の形：読み込みの区間だけ 50ms 超 3 つ、その後は p50 33.3・p95 33.4
    const list = [w(33.3, 33.4, 3, 0), ...Array.from({ length: 100 }, () => w(33.3, 33.4))];
    const j = new LightJudge();
    expect(run(j, list).some(Boolean)).toBe(false);
    expect(j.base()).toBe(BASE_30);
    // 前の決め打ちでは 2 区間目で入って戻らなかった
    expect(oldRule(list).slice(1).every(Boolean)).toBe(true);
  });

  it("a page drawn at 30 fps that is really heavy turns light, and back after 3 good windows", () => {
    const j = new LightJudge();
    expect(run(j, [w(33.3, 33.4), w(33.3, 33.4), w(33.3, 33.4)])).toEqual([false, false, false]);
    // p95 が 1 コマの間隔の 1.5 倍（50ms）を超える
    expect(run(j, [w(33.3, 66.7), w(33.3, 66.7)])).toEqual([false, true]);
    expect(run(j, [w(33.3, 33.4), w(33.3, 33.4), w(33.3, 33.4)])).toEqual([true, true, false]);
    // 100ms を超えるコマが 3 つ以上（p95 は低いまま）
    expect(run(j, [w(33.3, 33.4, 3, 3), w(33.3, 33.4, 4, 4)])).toEqual([false, true]);
    // 50ms 超のコマ（30 fps では 1 コマ落ち）が多いだけでは入らない
    const k = new LightJudge();
    expect(run(k, [w(33.3, 33.4), ...Array.from({ length: 10 }, () => w(33.3, 33.4, 20, 0))]).some(Boolean)).toBe(false);
  });

  it("a page drawn at 60 fps turns light and back exactly as before (25ms, 18ms, 3 frames over 50ms)", () => {
    const j = new LightJudge();
    expect(run(j, [w(16.7, 16.8), w(16.7, 25.1), w(16.7, 25.1)])).toEqual([false, false, true]);
    expect(j.base()).toBe(BASE_60);
    expect(run(j, [w(16.7, 18), w(16.7, 18), w(16.7, 18)])).toEqual([true, true, false]);
    expect(run(j, [w(16.7, 16.8, 3), w(16.7, 16.8, 3)])).toEqual([false, true]);
    // 18ms を超えると良いに数えない・50ms 超が 1 つでもあると良いに数えない
    expect(run(j, [w(16.7, 18.1), w(16.7, 18.1), w(16.7, 18.1), w(16.7, 16.8, 1), w(16.7, 16.8, 1), w(16.7, 16.8, 1)]).every(Boolean)).toBe(true);
    // 25ms ちょうどは悪いに数えない
    const k = new LightJudge();
    expect(run(k, Array.from({ length: 5 }, () => w(16.7, 25))).some(Boolean)).toBe(false);
  });

  it("at 60 fps it gives the same answer as the old rule on 2,000 random sequences (when the first window is drawn at 60 fps)", () => {
    const r = rng(20261221);
    const p95s = [16.7, 16.8, 17.9, 18, 18.1, 20, 24.9, 25, 25.1, 33.4, 50, 66.7, 100];
    for (let n = 0; n < 2000; n++) {
      const len = 5 + Math.floor(r() * 40);
      const list = Array.from({ length: len }, (_, i) => {
        // 2 区間目からは、重くなって p50 が伸びた区間も混ぜる（60 fps と決めた後は 60 fps の基準のまま）
        const p50 = i === 0 || r() < 0.8 ? 16.7 : r() < 0.5 ? 33.3 : 50;
        const p95 = Math.max(p50, p95s[Math.floor(r() * p95s.length)]!);
        const over50 = r() < 0.6 ? 0 : Math.floor(r() * 8);
        return w(p50, p95, over50, Math.floor(over50 / 2), { hidden: r() < 0.05, frames: r() < 0.03 ? 0 : 600 });
      });
      // 最初の区間が隠れている・コマがない時は、次の数える区間が「最初の区間」になるので、そこも 60 fps にそろえる
      const firstCounted = list.findIndex((s) => !s.hidden && s.frames > 0);
      if (firstCounted >= 0) list[firstCounted] = { ...list[firstCounted]!, p50: 16.7, p95: Math.max(16.7, list[firstCounted]!.p95) };
      expect(run(new LightJudge(), list), JSON.stringify(list)).toEqual(oldRule(list));
    }
  });

  it("does not use the loading window to choose the base, and keeps 60 fps once seen", () => {
    // 読み込みの区間だけ重い 60 fps のページ：最初の区間は数えず（p50 が 25ms 超）、2 区間目で 60 fps と決まる
    const j = new LightJudge();
    expect(run(j, [w(33.3, 100, 30, 10), w(16.7, 30), w(16.7, 30)])).toEqual([false, false, true]);
    expect(j.base()).toBe(BASE_60);
    // 60 fps と決めた後に p50 が 33ms に伸びても（重くなった）、30 fps と取り違えずに悪いと数える
    const k = new LightJudge();
    expect(run(k, [w(16.7, 16.8), w(16.7, 16.8), w(33.3, 33.4), w(33.3, 33.4)])).toEqual([false, false, false, true]);
  });

  it("does not count hidden windows or windows without frames", () => {
    const j = new LightJudge();
    expect(run(j, [w(16.7, 16.8), w(16.7, 30), w(16.7, 99, 9, 9, { hidden: true }), w(16.7, 99, 9, 9, { frames: 0 }), w(16.7, 30)])).toEqual([false, false, false, false, true]);
  });

  it("follows a light mode set from outside (window.__light), counting good windows as the old rule did", () => {
    const j = new LightJudge();
    j.light = true;
    expect(run(j, [w(16.7, 16.8), w(16.7, 16.8)])).toEqual([true, true]);
    expect(j.next(w(16.7, 16.8))).toBe(false);
    // 前の決め打ちと同じく、良い区間は軽くする前から続けて数える（2 つ良い後に外から軽くすると、次の 1 つで戻す）
    const k = new LightJudge();
    run(k, [w(16.7, 16.8), w(16.7, 16.8)]);
    k.light = true;
    expect(k.next(w(16.7, 16.8))).toBe(false);
  });
});
