// 他家の手牌の帯の長さと縮め方（REPLAY_UI §7.3、配信画面の 1280×720 で帯を太くしたとき）
import { describe, expect, it } from "vitest";
import type { Meld, SeatView } from "@mj/log-types";
import { fitStrip, stripLength } from "../src/table";
import { meldGapMin, slotMeldGap, slotMeldW, tileH } from "../src/layout";

const seat = (hand: number, drawn: boolean, melds: Meld[] = [], kita = 0): SeatView => ({
  seat: 1, name: "", wind: "S", score: 35000, hand: Array.from({ length: hand }, () => "1p"), drawn: drawn ? "2p" : null,
  river: [], melds, kita: Array.from({ length: kita }, () => "N"), riichi: false,
});
const pon: Meld = { type: "pon", pai: "E", consumed: ["E", "E"], target: 0 };
const kan: Meld = { type: "daiminkan", pai: "S", consumed: ["S", "S", "S"], target: 0 };
const kakan: Meld = { type: "kakan", pai: "E", consumed: ["E", "E", "E"], target: 0 };

describe("opponent strip", () => {
  it("does not change with a drawn tile or right after a call (the tile size stays while the hand moves)", () => {
    const w = 24;
    expect(stripLength(seat(13, true), 3, w)).toBe(stripLength(seat(13, false), 3, w));
    // ポンした直後（11 枚・ツモ牌なし）と、切った後（10 枚）・次のツモ（10 枚＋ツモ牌）は同じ長さ
    const after = [seat(11, false, [pon]), seat(10, false, [pon]), seat(10, true, [pon])].map((s) => stripLength(s, 3, w));
    expect(new Set(after).size).toBe(1);
    // 13 枚＋ツモ牌の分＋手牌と副露の間＋北の置き場（三麻は北を抜く前から取っておく：2026-12-10）
    expect(stripLength(seat(13, false), 3, w)).toBeCloseTo(13 * w + 12 + 1 + 1.35 * w + 0.3 * w + (0.3 * w + w + 29), 5);
    // 北を抜いても長さは変わらない（置き場は前から取ってある）
    expect(stripLength(seat(13, false, [], 2), 3, w)).toBeCloseTo(stripLength(seat(13, false), 3, w), 5);
    // 横向きの牌は高さの分（手牌から 3 枚減り、牌の間の 1px も 3 つ減る）
    expect(stripLength(seat(10, false, [pon]), 3, w) - stripLength(seat(13, false), 3, w)).toBeCloseTo(-3 * w - 3 + 2 * w + tileH(w), 5);
  });

  it("keeps the width when the strip is long enough, and shrinks until it fits otherwise", () => {
    const len = 18 * 23; // 配信画面の 1280×720 の帯（牌の幅 23 × 18 枚分）
    expect(fitStrip(seat(13, true, [], 1), 3, 23, len)).toBe(23);
    const busy = seat(4, true, [kan, kan, kan], 3);
    const w = fitStrip(busy, 3, 23, len);
    expect(w).toBeLessThan(23);
    expect(stripLength(busy, 3, w)).toBeLessThanOrEqual(len - 2);
    expect(stripLength(busy, 3, w + 1)).toBeGreaterThan(len - 2);
  });
});

// 1 つのかたまり（REPLAY_UI §3.1、2026-12-12）：面子は決まった隙間でくっつけ、枠の余りは手牌の後ろに（table.ts の meldBlock）
describe("one centred block", () => {
  it("fits the chosen meld shape and the gap exactly into a 3-tile slot", () => {
    for (const slot of [3 * 21, 3 * 25, 3 * 30, 3 * 48, 3 * 61]) {
      for (const fit of ["pon", "kan"] as const) {
        const mw = slotMeldW(slot, fit);
        const gap = slotMeldGap(slot, fit);
        // 隙間は下限以上で、牌を 1px 大きくすると下限が入らない（一番大きい牌）
        expect(gap).toBeGreaterThanOrEqual(meldGapMin(slot));
        const shape = (w: number) => (fit === "kan" ? 3 : 2) * w + tileH(w);
        expect(shape(mw) + gap).toBe(slot);
        expect(shape(mw + 1) + meldGapMin(slot)).toBeGreaterThan(slot);
        // 隙間は小さい（牌の幅の 3 分の 1 より狭い）
        expect(gap).toBeLessThan(mw / 3);
      }
    }
  });

  it("keeps the block length through draws, pon and kakan; only a kan wider than the slot (option B) lengthens it", () => {
    const w = 24;
    const L = (s: SeatView, fit: "pon" | "kan" = "pon") => stripLength(s, 3, w, "center", fit);
    const base = L(seat(13, false));
    for (const s of [seat(13, true), seat(13, false, [], 2), seat(10, false, [pon]), seat(10, true, [pon], 1), seat(7, true, [pon, pon], 3), seat(7, false, [kakan, pon])]) expect(L(s)).toBe(base);
    // 案 B の大明槓は枠からはみ出す。案 A（kan）は大明槓でも長さが変わらない
    expect(L(seat(10, false, [kan]))).toBeGreaterThan(base);
    expect(L(seat(10, false, [kan]), "kan")).toBe(L(seat(13, false), "kan"));
    expect(L(seat(7, false, [pon, kan]), "kan")).toBe(L(seat(13, false), "kan"));
  });
});
