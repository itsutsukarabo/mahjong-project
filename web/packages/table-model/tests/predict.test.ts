import { describe, expect, it } from "vitest";
import { type KyokuTruth, type PointTruth, describeReview, discardKind, parsePredictEntries, reviewAll, reviewPoint, seekReview } from "../src/index";

const row = (event_idx: number, seat: number, predict: unknown, decision = "dahai:5p") =>
  JSON.stringify({ game_id: "g", kyoku_idx: 0, event_idx, seat, decision, policy: [["dahai:5p", 0.7], ["dahai:E", 0.3]], predict });

const read = (seat_rel: number, extra: object = {}) => ({
  seat_rel, shanten: [0, 0.05, 0.6, 0.3, 0.05, 0, 0, 0, 0, 0], tenpai: 0.05, waits: [], yaku: [["riichi", 0.6]], hand: [["1p", 0.9], ["E", 1.2]], ...extra,
});
const cand = (action: string, deal_in: number) => ({ action, deal_in, winner: [0.3, 0.3, 0.3, 0.1], delta: [100, -50, -50], delta_given_winner: [[8000, -4000, -4000], [-4000, 8000, -4000], [-4000, -4000, 8000]] });

const truth = (opp: Partial<PointTruth["opponents"][number]>[], deal_in: string[] | null): PointTruth => ({
  kyoku_idx: 0, event_idx: 10, seat: 0, chosen: "dahai:5p", hidden: false,
  opponents: opp.map((o, i) => ({ seat_rel: i + 1, seat: i + 1, shanten: 1, tenpai: false, waits: [], tenpai_yaku: null, hand: [["1p", 1], ["E", 1]], tiles: 13, ...o })),
  unseen: [["1p", 3], ["E", 2]], unseen_total: 5, wall: [["1p", 1]], wall_total: 1, deal_in,
});
const kyoku: KyokuTruth = { kyoku_idx: 0, horas: [{ actor: 2, target: 0, yaku: ["riichi"] }], ryukyoku: null, delta: [-8000, 0, 8000] };

describe("predict entries", () => {
  it("skips rows without predict.candidates / predict.reads (older annotations) and broken lines", () => {
    const text = [
      JSON.stringify({ game_id: "g", kyoku_idx: 0, event_idx: 1, seat: 0, decision: "pass" }),
      JSON.stringify({ game_id: "g", kyoku_idx: 0, event_idx: 2, seat: 0, decision: "pass", predict: { winner: [0.2, 0.3, 0.4, 0.1], deal_in: 0.1 } }),
      "not json",
      row(10, 0, { candidates: [cand("dahai:5p", 0.01), { action: 3 }], reads: [read(1), { seat_rel: "x" }] }),
      row(5, 1, { reads: [read(1)] }),
    ].join("\n");
    const e = parsePredictEntries(text);
    expect(e.map((x) => x.event_idx)).toEqual([5, 10]);
    expect(e[1]!.predict.candidates).toHaveLength(1);
    expect(e[1]!.predict.reads).toHaveLength(1);
    expect(e[1]!.policy.get("dahai:5p")).toBe(0.7);
  });

  it("keeps deal_in_by (per-opponent deal-in, D-151) when the annotation has it, and leaves it out otherwise", () => {
    const text = [
      row(10, 0, { candidates: [{ ...cand("dahai:5p", 0.0496), deal_in_by: [0.03, 0.02] }, cand("dahai:E", 0.01), { ...cand("dahai:1p", 0.1), deal_in_by: "x" }] }),
    ].join(String.fromCharCode(10));
    const [e] = parsePredictEntries(text);
    expect(e!.predict.candidates!.map((c) => c.deal_in_by)).toEqual([[0.03, 0.02], undefined, undefined]);
  });

  it("reads rank {probs, expected} (the final-rank prediction of a hanchan, LOG_FORMAT 6.1) and ignores other shapes", () => {
    const probs = [[0.5, 0.3, 0.2], [0.3, 0.4, 0.3], [0.2, 0.3, 0.5]];
    const text = [
      row(10, 0, { candidates: [{ ...cand("dahai:5p", 0.01), rank: { probs, expected: [1.7, 2.0, 2.3] } }, { ...cand("dahai:E", 0.02), rank: [[1, 0, 0]] }, cand("dahai:1p", 0.03)] }),
    ].join(String.fromCharCode(10));
    const [e] = parsePredictEntries(text);
    const c = e!.predict.candidates!;
    expect(c[0]!.rank).toEqual(probs);
    expect(c[0]!.rank_expected).toEqual([1.7, 2.0, 2.3]);
    expect([c[1]!.rank, c[1]!.rank_expected, c[2]!.rank]).toEqual([undefined, undefined, undefined]);
  });

  it("reads gap and value_outlook (LOG_FORMAT 6.1), ignoring other shapes", () => {
    const text = [row(10, 0, { candidates: [{ ...cand("dahai:5p", 0.01), gap: [1204, -121], value_outlook: { expected: -0.0198, change: -0.0282 } }, { ...cand("dahai:E", 0.02), gap: "x", value_outlook: { expected: 1 } }] })].join(String.fromCharCode(10));
    const c = parsePredictEntries(text)[0]!.predict.candidates!;
    expect([c[0]!.gap, c[0]!.value_outlook]).toEqual([[1204, -121], { expected: -0.0198, change: -0.0282 }]);
    expect([c[1]!.gap, c[1]!.value_outlook]).toEqual([undefined, undefined]);
  });

  it("reads value_outlook's preset, expected_pt and change_pt when present (LOG_FORMAT 6.1), and leaves them out otherwise", () => {
    const vo = { expected: 0.39, change: -0.0597, preset: "tenhou-sanma-7dan-tonnan", expected_pt: 52.6, change_pt: -8.1 };
    const text = [row(10, 0, { candidates: [{ ...cand("dahai:5p", 0.01), value_outlook: vo }, { ...cand("dahai:E", 0.02), value_outlook: { expected: 0.1, change: 0.02, expected_pt: "x" } }] })].join(String.fromCharCode(10));
    const c = parsePredictEntries(text)[0]!.predict.candidates!;
    expect(c[0]!.value_outlook).toEqual(vo);
    expect(c[1]!.value_outlook).toEqual({ expected: 0.1, change: 0.02 });
  });

  it("reads value_outlook.vs_chosen_pt (the gap to the chosen action's expected points, 2026-12-12) only when it is a number", () => {
    const text = [row(10, 0, { candidates: [
      { ...cand("dahai:5p", 0.01), value_outlook: { expected: 0.39, change: -0.05, change_pt: -8.1, vs_chosen_pt: 0 } },
      { ...cand("dahai:E", 0.02), value_outlook: { expected: 0.4, change: -0.04, change_pt: -6.8, vs_chosen_pt: 1.3 } },
      { ...cand("dahai:S", 0.03), value_outlook: { expected: 0.4, change: -0.04, vs_chosen_pt: "1.3" } },
    ] })].join(String.fromCharCode(10));
    const c = parsePredictEntries(text)[0]!.predict.candidates!;
    expect(c.map((x) => x.value_outlook?.vs_chosen_pt)).toEqual([0, 1.3, undefined]);
  });

  it("reads the points form of value_outlook (unit points, the fever stage 2, 2026-12-25): no expected/change, and value_points is left out", () => {
    const text = [row(10, 0, { candidates: [
      { ...cand("dahai:5p", 0.01), value_outlook: { unit: "points", expected_pt: -3.6, change_pt: -3.6, vs_chosen_pt: 0 } },
      { ...cand("dahai:E", 0.02), value_outlook: { unit: "points", expected_pt: -2.9, change_pt: null, vs_chosen_pt: 0.7, value_points: -4.7 } },
      // 点の行なのに見込みがない・単位の印がない ③ の形でない：読まない
      { ...cand("dahai:S", 0.03), value_outlook: { unit: "points", change_pt: 1 } },
      { ...cand("dahai:W", 0.04), value_outlook: { expected_pt: -2.9, change_pt: 1 } },
      { ...cand("dahai:N", 0.05), value_outlook: { unit: "pt", expected: 0.1, change: 0.02 } },
    ] })].join(String.fromCharCode(10));
    const c = parsePredictEntries(text)[0]!.predict.candidates!;
    expect(c.map((x) => x.value_outlook)).toEqual([
      { unit: "points", expected_pt: -3.6, change_pt: -3.6, vs_chosen_pt: 0 },
      { unit: "points", expected_pt: -2.9, vs_chosen_pt: 0.7 },
      undefined,
      undefined,
      { expected: 0.1, change: 0.02 },
    ]);
  });

  it("reads the discarded kind without the red mark", () => {
    expect(discardKind("dahai:5pr:tsumogiri")).toBe("5p");
    expect(discardKind("reach:E")).toBe("E");
    expect(discardKind("pon:F,F")).toBeNull();
  });
});

describe("review", () => {
  const [entry] = parsePredictEntries(row(10, 0, { candidates: [cand("dahai:5p", 0.02), cand("dahai:E", 0.6)], reads: [read(1), read(2)] }));

  it("flags a low deal-in read on a real winning tile, and a tenpai opponent read as far from tenpai", () => {
    const r = reviewPoint(entry!, truth([{ shanten: 0, tenpai: true, waits: ["5p"] }, {}], ["5p"]), kyoku, 3);
    const big = r.flags.filter((f) => f.level === "big").map((f) => f.where);
    expect(big).toContain("cand:dahai:5p:deal_in");
    expect(big).toContain("read:1:tenpai");
    // 放銃 60% と読んだ E は当たり牌でない（小）
    expect(r.flags.find((f) => f.where === "cand:dahai:E:deal_in")?.level).toBe("minor");
    expect(r.cands.find((c) => c.action === "dahai:5p")?.dealIn).toBe(true);
    // 和了した人・点数の移動は判断した席から見た並び
    expect(r.winnersRel).toEqual([2]);
    expect(r.deltaRel).toEqual([-8000, 0, 8000]);
    // 山の残りの予測 = 見えない枚数 − 予測の所持牌の合計（0 未満は 0）
    expect(r.wall.find((w) => w.kind === "1p")).toEqual({ kind: "1p", pred: 3 - 1.8, truth: 1 });
    expect(r.wall.find((w) => w.kind === "E")?.pred).toBe(0);
  });

  it("does not flag when the reads match", () => {
    const r = reviewPoint(entry!, truth([{}, {}], []), kyoku, 3);
    expect(r.flags.filter((f) => f.level === "big")).toEqual([]);
  });

  it("works without truth (public log) and rejects a truth for another key", () => {
    const r = reviewPoint(entry!, null, null, 3);
    expect(r.flags).toEqual([]);
    expect(r.reads[0]!.truth).toBeNull();
    expect(() => reviewPoint(entry!, { ...truth([], null), event_idx: 11 }, null, 3)).toThrow(/differs|!=/);
  });

  it("steps through big misses in order", () => {
    const e = parsePredictEntries([row(3, 0, { reads: [read(1)] }), row(10, 0, { reads: [read(1)] }), row(20, 0, { reads: [read(1)] })].join("\n"));
    const t = { points: [3, 10, 20].map((ev) => ({ ...truth([ev === 10 ? {} : { shanten: 0, tenpai: true, waits: ["1p"] }], null), event_idx: ev })), kyokus: [kyoku] };
    const list = reviewAll(e, t, 3);
    const big = (x: (typeof list)[number]) => x.flags.some((f) => f.level === "big");
    expect(seekReview(list, 0, 3, 0, 1, big)).toBe(2);
    expect(seekReview(list, 0, 20, 0, -1, big)).toBe(0);
    expect(seekReview(list, 0, 20, 0, 1, big)).toBeNull();
    const text = describeReview(list[2]!, { log: "a.mjlog.jsonl", annot: null, url: null, round: "東1局 0本場" });
    expect(text).toContain("event_idx=20");
    expect(text).toContain("[大]");
  });
});
