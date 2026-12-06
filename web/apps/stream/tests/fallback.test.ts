// 予備の牌譜の選び方（STREAM_UI §2.3、src/fallback.ts）と、配信のサーバーのコンソールの 1 行（server/playing.ts）。
// 前は流した回数の少ない順で選んだため、新しい更新の局を流し終えると古い更新へ戻っていった（2026-12-06 の報告）
import { describe, expect, it } from "vitest";
import { playingLine } from "../server/playing";
import { FALLBACK_MIN_GAMES, chooseFallback, playingInfo, recentWindow } from "../src/fallback";
import type { SampleEntry } from "../shared/protocol";

const e = (update: number, game: string, mode: "greedy" | "sample" = "greedy", wall: "same" | "new" = "new"): SampleEntry => ({
  id: `u${String(update).padStart(7, "0")}/${game}.${mode}`,
  update,
  mode,
  game,
  time: 0,
  wall,
});

/** 更新 10〜420 に 2 局ずつ（最大確率・新しい牌山）、ほかに抽選の局と固定の牌山の局 */
const many = (): SampleEntry[] =>
  Array.from({ length: 42 }, (_, i) => (i + 1) * 10).flatMap((u) => [e(u, `g${u}a`), e(u, `g${u}b`), e(u, `g${u}s`, "sample"), e(u, `fixed${u}`, "greedy", "same")]);

/** 自動再生のように n 局続けて選ぶ */
function playN(list: SampleEntry[], n: number, count = new Map<string, number>()): SampleEntry[] {
  const out: SampleEntry[] = [];
  let cur: string | null = null;
  for (let i = 0; i < n; i++) {
    const x: SampleEntry = chooseFallback(list, { mode: "greedy", bad: () => false, playCount: (id) => count.get(id) ?? 0, currentId: cur })!;
    count.set(x.id, (count.get(x.id) ?? 0) + 1);
    cur = x.id;
    out.push(x);
  }
  return out;
}

describe("fallback samples (STREAM_UI 2.3)", () => {
  it("starts from the newest update and never walks back to old updates", () => {
    const got = playN(many(), 200);
    expect(got[0]!.update).toBe(420);
    // 候補は新しい 4 更新（8 局）だけ：何局流しても 390 より古い更新には戻らない
    expect(Math.min(...got.map((x) => x.update))).toBe(390);
    expect(new Set(got.map((x) => x.id)).size).toBe(FALLBACK_MIN_GAMES);
    // 最大確率・新しい牌山だけ
    expect(got.every((x) => x.mode === "greedy" && x.wall === "new")).toBe(true);
    // 同じ局を続けない・候補の中ではまんべんなく
    for (let i = 1; i < got.length; i++) expect(got[i]!.id).not.toBe(got[i - 1]!.id);
    const counts = [...new Set(got.map((x) => x.id))].map((id) => got.filter((x) => x.id === id).length);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
  });

  it("the old way (fewest plays first) walked back, as reported (400 → 260 → 250 …)", () => {
    // 前の並べ方を再現：流した回数が先なので、新しい局を 1 回ずつ流すと古い更新へ下がっていく
    const list = many().filter((x) => x.mode === "greedy" && x.wall === "new");
    const count = new Map<string, number>();
    const old: number[] = [];
    for (let i = 0; i < 20; i++) {
      const x = [...list].sort((a, b) => (count.get(a.id) ?? 0) - (count.get(b.id) ?? 0) || b.update - a.update || a.game.localeCompare(b.game))[0]!;
      count.set(x.id, 1);
      old.push(x.update);
    }
    expect(old.at(-1)).toBeLessThanOrEqual(330);
    // 新しい選び方では、同じだけ流しても新しい 4 更新から出ない
    expect(Math.min(...playN(many(), 20).map((x) => x.update))).toBeGreaterThanOrEqual(390);
  });

  it("a newer update comes first as soon as it appears", () => {
    const list = many();
    const count = new Map<string, number>();
    playN(list, 30, count);
    const next = [...list, e(430, "g430a"), e(430, "g430b")];
    const got = playN(next, 2, count);
    expect(got.map((x) => x.update)).toEqual([430, 430]);
  });

  it("uses the other mode only when there is none of the chosen one, and skips unreadable games", () => {
    const onlySample = [e(100, "a", "sample"), e(90, "b", "sample")];
    expect(chooseFallback(onlySample, { mode: "greedy", bad: () => false, playCount: () => 0 })?.id).toBe(onlySample[0]!.id);
    const list = [e(100, "a"), e(90, "b")];
    expect(chooseFallback(list, { mode: "greedy", bad: (id) => id === list[0]!.id, playCount: () => 0 })?.id).toBe(list[1]!.id);
    expect(chooseFallback([], { mode: "greedy", bad: () => false, playCount: () => 0 })).toBeNull();
    // 1 局しかなければ、今の局でもそれを流す
    expect(chooseFallback([list[0]!], { mode: "greedy", bad: () => false, playCount: () => 0, currentId: list[0]!.id })?.id).toBe(list[0]!.id);
  });

  it("takes whole updates into the window until it has enough games", () => {
    const w = recentWindow([e(30, "a"), e(30, "b"), e(30, "c"), e(20, "d"), e(10, "e")], 4);
    expect(w.map((x) => x.update)).toEqual([30, 30, 30, 20]);
  });
});

describe("one console line per game", () => {
  const now = new Date(2026, 11, 6, 9, 5, 7);
  it("says where the game came from, the model and the update", () => {
    const live = playingInfo({ id: "live-3", update: -1, mode: "greedy", game: "mjpy-9090-0", time: 0, live: true, model: "s2c@u419" }, ["s2c@u419"], true, "ok");
    expect(live).toEqual({ source: "gen", reason: null, model: "s2c@u419", update: 419, id: "mjpy-9090-0" });
    expect(playingLine(live, now)).toBe("play 2026-12-06 09:05:07 from=gen (latest model, just played) model=s2c@u419 update=419 game=mjpy-9090-0");
    const saved = playingInfo(e(400, "mjpy-777-1100000336"), ["s2c@u400", "s2c@u400", "s2c@u400"], false, "none");
    expect(saved).toEqual({ source: "samples", reason: "no-gen", model: "s2c@u400", update: 400, id: "u0000400/mjpy-777-1100000336.greedy" });
    expect(playingLine(saved, now)).toBe("play 2026-12-06 09:05:07 from=samples (--gen none) model=s2c@u400 update=400 game=u0000400/mjpy-777-1100000336.greedy");
    expect(playingInfo(e(400, "g"), ["a"], true, "down").reason).toBe("down");
    expect(playingInfo(e(400, "g"), ["a"], true, "busy").reason).toBe("busy");
  });

  it("refuses bad input and strips odd characters", () => {
    expect(playingLine(null)).toBeNull();
    expect(playingLine({ source: "x", id: "a" })).toBeNull();
    expect(playingLine({ source: "gen", id: "" })).toBeNull();
    expect(playingLine({ source: "samples", reason: "no-gen", id: "a\nb c", model: "m\r\n", update: 3 }, now)).toBe("play 2026-12-06 09:05:07 from=samples (--gen none) model=m__ update=3 game=a_b_c");
  });
});
