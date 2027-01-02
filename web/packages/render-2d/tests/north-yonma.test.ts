// 四麻の北抜き（オーナー 2026-12-28、CUSTOM_RULES_PLAN §2.7）：北の置き場を前もって取るか・抜いた牌の欄を出すかは、三麻か四麻かではなく
// ルール（table-model の tableKind：nukiDora は kita.mode、nukiMany は kita.tiles）で決める。天鳳三麻（nukidora）・天鳳四麻（none）は前と同じ答え。
// 描いた DOM の確かめは、四麻の北抜きのルールが validate を通るようになってから（フィーバーの R15）、エンジンの自己対戦の牌譜で
import { afterEach, describe, expect, it } from "vitest";
import type { Meld, SeatView } from "@mj/log-types";
import { type LogRules, nukiCells, tableKind } from "@mj/table-model";
import { nukiPlace } from "@mj/table-overlay";
import { computeMetrics, slotMeldW, tileH } from "../src/layout";
import { keepsNorth, stripLength } from "../src/table";
import { setNukiCells, setTableKind } from "../src/table-kind";

const seat = (hand: number, melds: Meld[] = [], kita: string[] = []): SeatView =>
  ({ seat: 1, name: "", wind: "S", score: 25000, hand: Array.from({ length: hand }, () => "1p"), drawn: null, river: [], melds, kita, riichi: false }) as SeatView;
const pon: Meld = { type: "pon", pai: "E", consumed: ["E", "E"], target: 0 };
/** 描く卓のルールを替える（atlas.ts の useTableRules と同じ 2 つ：見せ方と抜いた牌の欄の枚数） */
const rules = (kita: Record<string, unknown>): LogRules => ({ kita });
const setTable = (r: LogRules | null) => {
  setTableKind(tableKind(r));
  setNukiCells(nukiCells(r));
};
const SANMA = rules({ mode: "nukidora", tiles: ["N"] });
const YONMA = rules({ mode: "none" });
const YONMA_NORTH = rules({ mode: "nukidora", tiles: ["N"] });
const YONMA_MANY = rules({ mode: "nukidora", tiles: ["N", "1m"] });
// 北の置き場の分（table.ts の stripLength の数え方。帯は「北 1 枚と×枚数」、かたまりは副露の牌の幅と 29px）
const NORTH = (w: number) => w * 0.3 + w + 2 + 3 + 24;

afterEach(() => setTable(null));

describe("the north slot is kept by the rule (kita.mode), not by the number of players", () => {
  it("tenhou sanma keeps it and tenhou yonma does not, as before", () => {
    const w = 24;
    setTable(SANMA);
    expect(keepsNorth()).toBe(true);
    const sanma = stripLength(seat(13), 3, w);
    setTable(YONMA);
    expect(keepsNorth()).toBe(false);
    // 四麻は北の置き場の分だけ短い（前と同じ：13 枚＋ツモ牌の分＋手牌と副露の間）
    expect(stripLength(seat(13), 4, w)).toBeCloseTo(13 * w + 12 + 1 + 1.35 * w + 0.3 * w, 5);
    expect(sanma - stripLength(seat(13), 4, w)).toBeCloseTo(NORTH(w), 5);
  });

  it("yonma with north pulling keeps the slot before the first north, so the hand and the melds do not move when it is pulled (2026-12-10)", () => {
    const w = 24;
    setTable(YONMA_NORTH);
    expect(keepsNorth()).toBe(true);
    for (const melds of [[], [pon]]) {
      const hand = 13 - 3 * melds.length;
      const before = stripLength(seat(hand, melds), 4, w);
      for (const k of [1, 2, 4]) expect(stripLength(seat(hand, melds, Array(k).fill("N")), 4, w), `${melds.length} melds, ${k} north`).toBe(before);
      // 一つのかたまりの形（配信・牌譜再生の既定）も同じ
      const block = stripLength(seat(hand, melds), 4, w, "center", "pon");
      for (const k of [1, 3]) expect(stripLength(seat(hand, melds, Array(k).fill("N")), 4, w, "center", "pon")).toBe(block);
    }
    // 北抜きのない四麻（天鳳四麻）では、1 枚目を抜いた時に初めて置き場ができていた。北抜きのある四麻は最初からその長さ
    setTable(YONMA);
    expect(stripLength(seat(13, [], ["N"]), 4, w)).toBe(stripLength(seat(13), 4, w) + NORTH(w));
    setTable(YONMA_NORTH);
    expect(stripLength(seat(13), 4, w)).toBe(stripLength(seat(13, [], ["N"]), 4, w));
  });

  it("a sanma rule without north pulling keeps no slot either", () => {
    setTable(rules({ mode: "none" }));
    expect(stripLength(seat(13), 3, 24)).toBeCloseTo(13 * 24 + 12 + 1 + 1.35 * 24 + 0.3 * 24, 5);
  });
});

describe("the 8-cell box of pulled tiles (nukiMany) in four-player games", () => {
  it("the top seat, which only four-player games have, puts the box after the strip, so the board keeps its height", () => {
    expect(nukiPlace("today-opponent-top")).toEqual({ cols: 8, at: "row" });
    // 左右の席は三麻と同じ帯の外の側
    expect(nukiPlace("today-opponent").at).toBe("beside-outer");
  });

  it("leaves room beside the board for the left and right boxes in yonma too; yonma without it and sanma are as before", () => {
    const sizes = [[1280, 720], [1440, 900], [1920, 1080], [2560, 1440]] as const;
    for (const [w, h] of sizes) {
      setTable(YONMA);
      const plain = computeMetrics(w, h, 4);
      setTable(YONMA_NORTH);
      // 北だけを抜く四麻も、北以外も抜く四麻と同じ欄を出すので、盤の大きさは同じ（Q-配信-12 の答え、2027-01-02。前は天鳳四麻と同じだった）
      const north = computeMetrics(w, h, 4);
      setTable(YONMA_MANY);
      const many = computeMetrics(w, h, 4);
      expect(north, `${w}×${h}`).toEqual(many);
      // 欄の分の余白（欄の牌の高さと帯との間）を盤の左右に残す（layout.ts の beside）。盤は同じか小さい。
      // 高さには足さない（上の席は帯の続き）ので、上の腕は四麻のまま
      const room = (m: typeof many) => tileH(slotMeldW(3 * (m.ow + 1), m.meldFit)) + (nukiPlace("today-opponent").gap ?? 0);
      expect(many.boardW + 2 * room(many), `${w}×${h}`).toBeLessThanOrEqual(w);
      expect(many.rw, `${w}×${h}`).toBeLessThanOrEqual(plain.rw);
      expect(many.topArm, `${w}×${h}`).toBe(many.gap + many.riverH);
    }
    // 四麻の横画面は盤の大きさが高さで決まり、左右には元から欄の入る余白がある（800〜2600px・16:9／16:10／4:3／21:9 で、余白で盤が
    // 小さくなる大きさはなかった。2026-12-28 に測った）。なので、ここで確かめるのは「欄が画面に入る」こと
    // 三麻の北以外も抜く卓（フィーバー三麻）は、前と同じ決まり（左右に余白）
    setTable(rules({ mode: "nukidora", tiles: ["N", "1m"] }));
    const fever = computeMetrics(1920, 1080, 3);
    setTable(SANMA);
    // 天鳳三麻も同じ欄を出すので、盤の大きさはフィーバー三麻と同じ（Q-配信-12 の答え。前は天鳳三麻の方が大きかった）
    expect(computeMetrics(1920, 1080, 3)).toEqual(fever);
  });
});
