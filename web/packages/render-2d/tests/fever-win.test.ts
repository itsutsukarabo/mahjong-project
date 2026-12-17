// フィーバーの和了の点の字・アリスの並びとめくり（REPLAY_UI §5.3、オーナー 2026-12-17）
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hora, TableView } from "@mj/log-types";
import { type AliceCell, AliceFlip, aliceCells, aliceCount, aliceFalls, aliceStepMs, hanLinearText, readHora, readScoring } from "../src/fever-win";
import { feverDouble } from "../src/index";

const sc = readScoring({ points: { scoring: "han_linear", ron_per_han: 2, tsumo_each_per_han: 1, ron_per_hit: 2, tsumo_each_per_hit: 2 }, alice: { enabled: true } });
const hora = (tsumo: boolean, han: number, points: number, hits: number | null, more: Partial<Hora> = {}): Hora => ({
  actor: 0, target: tsumo ? 0 : 1, pai: "7mr", hand: { tehai: [], melds: [] }, yaku: [], han, fu: 0, yakuman: 0, limit: "none", points, ura_indicators: [],
  deltas: tsumo ? [points, -points / 2, -points / 2] : [points, -points, 0], scores: [0, 0, 0],
  ...(hits !== null && { alice_flipped: ["7pr"], alice_hits: hits, alice_mode: "alice_alice", alice_steps: [{ hits, fall: false }] }), ...more,
});
const text = (h: Hora, s = sc) => hanLinearText(readHora(h), s);
const flips = (n: number): Partial<Hora> => ({ alice_flipped: Array.from({ length: n }, () => "7pr"), alice_steps: Array.from({ length: n }, (_, i) => ({ hits: 1, fall: i === n - 1 })), alice_hits: n });
const view = (h: Hora[], wins: number | null = h.length, kyoku = 0) => ({ kyoku_idx: kyoku, result: { horas: h, ryukyoku: null }, ...(wins !== null && { horas_in_kyoku: Array(wins).fill(h[0]) }) }) as unknown as TableView;

describe("the points text of han_linear", () => {
  it("ron, tsumo, and a win without the flipped tiles", () => {
    expect(text(hora(false, 13, 32, 3))).toBe("13 翻 × 2 点 ＋ ヒット 3 × 2 点 ＝ 32 点");
    expect(text(hora(true, 13, 38, 3))).toBe("13 翻 × 1 点 ＋ ヒット 3 × 2 点、2 人から ＝ 38 点");
    expect(text(hora(false, 4, 8, null))).toBe("4 翻 × 2 点 ＝ 8 点");
  });
  it("one han counted as ten: both numbers, so that the line adds up (hora.han is the value before it)", () => {
    expect(text(hora(false, 1, 20, null))).toBe("1 翻 → 10 翻 × 2 点 ＝ 20 点");
    expect(text(hora(true, 1, 28, 2))).toBe("1 翻 → 10 翻 × 1 点 ＋ ヒット 2 × 2 点、2 人から ＝ 28 点");
    expect(text(hora(false, 1, 4, 1))).toBe("1 翻 × 2 点 ＋ ヒット 1 × 2 点 ＝ 4 点"); // リーチのみ：昇格しない
  });
  it("yakuman: its han from the points; the hits are written only under the rule that pays them; pao only the points", () => {
    const y = { yakuman: 1, limit: "yakuman" };
    expect(text(hora(false, 0, 80, 2, y))).toBe("役満 40 翻 × 2 点 ＝ 80 点");
    expect(text(hora(true, 0, 60, null, y))).toBe("役満 30 翻 × 1 点、2 人から ＝ 60 点");
    expect(text(hora(false, 0, 84, 2, y), { ...sc, hitsOnYakuman: true })).toBe("役満 40 翻 × 2 点 ＋ ヒット 2 × 2 点 ＝ 84 点");
    expect(text(hora(true, 0, 80, null, { ...y, pao: 1, deltas: [80, -80, 0] }))).toBe("役満 ＝ 80 点");
  });
  it("no text under the rules with fu", () => expect(text(hora(false, 3, 3900, null), readScoring(null))).toBeNull());
});

describe("the flipped tiles", () => {
  const shape = (c: AliceCell[]) => c.map((x) => ("more" in x ? `+${x.more}` : "t")).join(" ");
  it("up to 7 tiles all of them; from 8, the first 3, the number left out and the last 3", () => {
    const cells = (n: number) => shape(aliceCells(readHora(hora(false, 1, 2, 0, flips(n))).alice!.steps));
    expect([0, 1, 7, 8, 15].map(cells)).toEqual(["", "t", "t t t t t t t", "t t t +2 t t t", "t t t +9 t t t"]);
  });
  it("any number of tiles is flipped within 1.2 s, each at most 0.35 s", () => {
    for (let n = 1; n <= 20; n++) {
      const c = aliceCount(view([hora(false, 1, 2, 0, flips(n))]));
      expect(aliceStepMs(c)).toBeLessThanOrEqual(350);
      expect(aliceStepMs(c) * c).toBeLessThanOrEqual(1200.001);
    }
  });
  it("the falls are counted from the marks of the log; unknown when a mark is missing", () => {
    expect(aliceFalls(readHora(hora(false, 1, 2, 0, flips(15))).alice!.steps)).toBe(1);
    expect(aliceFalls([{ tile: "E", hits: null, fall: null }])).toBeNull();
  });
});

describe("AliceFlip", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const root = { querySelector: () => null } as unknown as ParentNode;
  const a = view([hora(false, 1, 8, 3, flips(3))]);
  const draw = (f: AliceFlip, v: TableView, visible = true, play = true) => {
    const n = f.before(v, visible, play);
    f.after(root);
    return n;
  };
  it("goes on over a redraw of the same window, ends with everything shown, and does not start again", () => {
    const f = new AliceFlip();
    expect(draw(f, a)).toBe(0);
    vi.advanceTimersByTime(350);
    expect(draw(f, a, true, false)).toBe(1);
    vi.advanceTimersByTime(700);
    expect(draw(f, a)).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("another win starts anew; no window, a jump, or a win without the flipped tiles leave no timer", () => {
    const f = new AliceFlip();
    draw(f, a);
    expect(draw(f, view([hora(false, 1, 8, 3, flips(3))], 2))).toBe(0);
    expect(vi.getTimerCount()).toBe(1);
    expect(draw(f, a, false)).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    expect(draw(f, a, true, false)).toBeUndefined();
    expect(draw(f, view([hora(false, 3, 3900, null)], null))).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("one window at a time for a double ron (resultHora)", () => {
  const two = view([hora(false, 1, 8, 3, flips(3)), hora(false, 1, 8, 3, flips(9))]);
  it("counts the tiles of the chosen win; without it, of the last one; a number that is not there is an error", () => {
    expect([aliceCount(two, 0), aliceCount(two, 1), aliceCount(two)]).toEqual([3, 7, 7]);
    for (const n of [-1, 2, 0.5]) expect(() => aliceCount(two, n)).toThrow(RangeError);
  });
  it("wins at once during a fever are reported; before the fever and on other tables they are not", () => {
    const at = (n: number, fever: unknown) => ({ ...two, event_idx: 9, seats: [{ fever }, { fever: null }, {}], result: { horas: two.result!.horas.slice(0, n), ryukyoku: null } }) as unknown as TableView;
    expect(feverDouble(at(2, { double: false }))).toContain("event_idx 9・フィーバーの席 0・和了した席 0・0");
    expect([feverDouble(at(2, null)), feverDouble(at(2, undefined)), feverDouble(at(1, { double: false }))]).toEqual([null, null, null]);
  });
});
