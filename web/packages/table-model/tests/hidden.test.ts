// 伏せた手牌の手がかり（GAME_UI §2・REPLAY_UI §5.5）と、ツモった牌を使ったかの受け取り（REPLAY_UI §5.4）
import { describe, expect, it } from "vitest";
import type { Meld, ReplayMeta, SeatView, TableView } from "@mj/log-types";
import { type DrawnUse, ReplayModel, checkDrawnUses, cuesBetween, hiddenPicks, placeKey } from "../src/index";

const seat = (s: number, hand: string[], drawn: string | null, extra: Partial<SeatView> = {}): SeatView => ({
  seat: s, name: `p${s}`, wind: "E", score: 35000, hand, drawn, river: [], melds: [], kita: [], riichi: false, ...extra,
});
const view = (event_idx: number, event_type: string, actor: number | null, seats: SeatView[]): TableView => ({
  kyoku_idx: 0, event_idx, event_type, actor, bakaze: "E", kyoku: 1, honba: 0, kyotaku: 0, oya: 0,
  dora_indicators: ["1p"], live_remaining: 40, junme: 3, seats, result: null,
});
const others = [seat(0, Array(13).fill("1m"), null), seat(2, Array(13).fill("9m"), null)];
const H = ["1p", "2p", "3p", "4p", "5p", "6p", "7p", "8p", "9p", "E", "E", "P", "N"];
const with1 = (s: SeatView) => [others[0]!, s, others[1]!];
const use = (u: Partial<DrawnUse>): DrawnUse => ({ kyoku_idx: 0, event_idx: 11, actor: 1, kind: "kita", used: "drawn", source: "inferred", tile: "N", meld_index: null, kita_index: 0, ...u });
const hidden = { hidden: (s: number) => s === 1, seed: 7 };
const keys = (c: ReturnType<typeof cuesBetween>) => c.moves.map((m) => `${placeKey(m.from)}>${placeKey(m.to)}${m.role === "main" ? "*" : ""}`);

describe("hiddenPicks", () => {
  it("is fixed by the seed and the key, distinct, and in range", () => {
    expect(hiddenPicks(7, 0, 11, 1, 13, 1)).toEqual(hiddenPicks(7, 0, 11, 1, 13, 1));
    expect(hiddenPicks(7, 0, 11, 1, 13, 4)).toEqual([1, 9, 7, 8]); // 種 7 で決まった位置（変えたらテストも直す）
    for (let e = 0; e < 200; e++) {
      const p = hiddenPicks(123, 2, e, 1, 10, 4);
      expect(new Set(p).size).toBe(4);
      expect(p.every((i) => i >= 0 && i < 10)).toBe(true);
    }
    // 位置は散らばる（13 か所のどれも 200 回のうちに出る）
    const seen = new Set(Array.from({ length: 200 }, (_, e) => hiddenPicks(5, 0, e, 2, 13, 1)[0]));
    expect(seen.size).toBe(13);
  });
});

describe("cues for a hidden hand", () => {
  const drawn = seat(1, H, "S");
  it("tedashi comes from the random position, the rest close up and the drawn tile goes to the right end", () => {
    const next = seat(1, [...H.filter((_, i) => i !== 4), "S"].sort(), null, { river: [{ pai: "5p", tsumogiri: false, riichi: false, called: false, ron: false }] });
    const c = cuesBetween(view(10, "tsumo", 1, with1(drawn)), view(11, "dahai", 1, with1(next)), hidden);
    const [r] = hiddenPicks(7, 0, 11, 1, 13, 1);
    expect(keys(c)[0]).toBe(`h:1:${r}>r:1:0*`);
    // 抜けた所より右が 1 つ左へ、ツモ牌は右端（12）へ。牌の中身（5p の本当の位置 4）は使わない
    expect(keys(c)).toContain("d:1>h:1:12");
    expect(c.moves.filter((m) => m.role === "shift")).toHaveLength(13 - 1 - r! + 1);
    // 伏せていなければ本当の位置
    expect(keys(cuesBetween(view(10, "tsumo", 1, with1(drawn)), view(11, "dahai", 1, with1(next))))[0]).toBe("h:1:4>r:1:0*");
  });

  it("tsumogiri comes from the drawn tile, with nothing else moving", () => {
    const next = seat(1, H, null, { river: [{ pai: "S", tsumogiri: true, riichi: false, called: false, ron: false }] });
    expect(keys(cuesBetween(view(10, "tsumo", 1, with1(drawn)), view(11, "dahai", 1, with1(next)), hidden))).toEqual(["d:1>r:1:0*"]);
  });

  it("kita: from the drawn tile when it was used, else from a random position; unknown is drawn like the hand", () => {
    const prev = seat(1, H.slice(0, 12).concat("S"), "N");
    const next = seat(1, prev.hand, null, { kita: ["N"] });
    const a = cuesBetween(view(10, "tsumo", 1, with1(prev)), view(11, "kita", 1, with1(next)), { ...hidden, use: use({}) });
    expect(keys(a)).toEqual(["d:1>k:1:0*"]);
    expect(a.shout).toEqual({ seat: 1, kind: "kita" });
    const prevH = seat(1, H, "S");
    const nextH = seat(1, [...H.slice(0, 12), "S"], null, { kita: ["N"] });
    for (const used of ["hand", "unknown"] as const) {
      const b = cuesBetween(view(10, "tsumo", 1, with1(prevH)), view(11, "kita", 1, with1(nextH)), { ...hidden, use: use({ used }) });
      expect(keys(b)[0]).toBe(`h:1:${hiddenPicks(7, 0, 11, 1, 13, 1)[0]}>k:1:0*`);
      expect(keys(b)).toContain("d:1>h:1:12");
    }
  });

  it("ankan with the drawn tile: from the drawn slot and three random positions; with four in hand: four random positions", () => {
    const kan: Meld = { type: "ankan", consumed: ["E", "E", "E", "E"] };
    const prev = seat(1, ["1p", "2p", "3p", "4p", "5p", "6p", "7p", "8p", "9p", "E", "E", "E", "P"], "E");
    const next = seat(1, ["1p", "2p", "3p", "4p", "5p", "6p", "7p", "8p", "9p", "P"], null, { melds: [kan] });
    const a = cuesBetween(view(10, "tsumo", 1, with1(prev)), view(11, "ankan", 1, with1(next)), { ...hidden, use: use({ kind: "ankan", tile: "E", meld_index: 0, kita_index: null }) });
    expect(keys(a)[0]).toBe("d:1>m:1:0*");
    const three = hiddenPicks(7, 0, 11, 1, 13, 3);
    // 詰め直し：残りの 10 枚が 0〜9 に並ぶ（ツモ牌は槓に使ったので入らない）
    const kept = Array.from({ length: 13 }, (_, i) => i).filter((i) => !three.includes(i));
    expect(keys(a).slice(1)).toEqual(kept.flatMap((i, j) => (i === j ? [] : [`h:1:${i}>h:1:${j}`])));
    const prev4 = seat(1, ["1p", "2p", "3p", "4p", "5p", "6p", "7p", "8p", "9p", "E", "E", "E", "E"], "P");
    const b = cuesBetween(view(10, "tsumo", 1, with1(prev4)), view(11, "ankan", 1, with1(next)), { ...hidden, use: use({ kind: "ankan", used: "hand", tile: "E", meld_index: 0, kita_index: null }) });
    const four = hiddenPicks(7, 0, 11, 1, 13, 4);
    expect(keys(b)[0]).toBe(`h:1:${four[0]}>m:1:0*`);
    expect(keys(b)).toContain("d:1>h:1:9");
    expect(a.shout?.kind).toBe("kan");
  });

  it("kakan: to the added tile, from the drawn slot or from a random position", () => {
    const pon: Meld = { type: "pon", pai: "F", consumed: ["F", "F"], target: 0 };
    const kakan: Meld = { type: "kakan", pai: "F", consumed: ["F", "F", "F"], target: 0 };
    const prev = seat(1, H.slice(0, 10), "F", { melds: [pon] });
    const next = seat(1, H.slice(0, 10), null, { melds: [kakan] });
    const a = cuesBetween(view(10, "tsumo", 1, with1(prev)), view(11, "kakan", 1, with1(next)), { ...hidden, use: use({ kind: "kakan", tile: "F", meld_index: 0, kita_index: null }) });
    expect(keys(a)).toEqual(["d:1>ka:1:0*"]);
    const prevH = seat(1, [...H.slice(0, 9), "F"], "S", { melds: [pon] });
    const nextH = seat(1, [...H.slice(0, 9), "S"], null, { melds: [kakan] });
    const b = cuesBetween(view(10, "tsumo", 1, with1(prevH)), view(11, "kakan", 1, with1(nextH)), { ...hidden, use: use({ kind: "kakan", used: "hand", tile: "F", meld_index: 0, kita_index: null }) });
    expect(keys(b)[0]).toBe(`h:1:${hiddenPicks(7, 0, 11, 1, 10, 1)[0]}>ka:1:0*`);
    expect(keys(b)).toContain("d:1>h:1:9");
  });

  it("pon: the called tile flies from the river and the hand closes up at random positions", () => {
    const p0 = seat(0, Array(13).fill("1m"), null, { river: [{ pai: "P", tsumogiri: false, riichi: false, called: false, ron: false }] });
    const prev = seat(1, H, null);
    const next = seat(1, H.filter((_, i) => i !== 11 && i !== 10), null, { melds: [{ type: "pon", pai: "P", consumed: ["E", "E"], target: 0 }] });
    const c = cuesBetween(view(10, "dahai", 0, [p0, prev, others[1]!]), view(11, "pon", 1, [p0, next, others[1]!]), hidden);
    expect(keys(c)[0]).toBe("r:0:0>m:1:0*");
    const two = hiddenPicks(7, 0, 11, 1, 13, 2);
    const kept = Array.from({ length: 13 }, (_, i) => i).filter((i) => !two.includes(i));
    expect(keys(c).slice(1)).toEqual(kept.flatMap((i, j) => (i === j ? [] : [`h:1:${i}>h:1:${j}`])));
  });
});

describe("drawn uses from the engine", () => {
  const states = [view(0, "kyoku_start", null, []), view(1, "tsumo", 1, []), view(2, "kita", 1, [])];
  it("checks the key, the kind and the actor against the table", () => {
    expect(checkDrawnUses([use({ event_idx: 2 })], states)).toHaveLength(1);
    expect(() => checkDrawnUses([use({ event_idx: 1 })], states)).toThrow(/does not match/);
    expect(() => checkDrawnUses([use({ event_idx: 2, actor: 0 })], states)).toThrow(/does not match/);
    expect(() => checkDrawnUses([{ ...use({ event_idx: 2 }), used: "maybe" }], states)).toThrow(/bad/);
  });

  it("the model gives the use at the current event", async () => {
    const meta: ReplayMeta = { game_id: "g", visibility: "full", num_players: 3, players: ["a", "b", "c"], game_end: null, kyokus: [{ kyoku_idx: 0, bakaze: "E", kyoku: 1, honba: 0, end: "hora", events: 3 }] };
    const m = await ReplayModel.open(meta, async () => states, async () => [use({ event_idx: 2 })]);
    expect(m.drawnUse).toBeNull();
    await m.next();
    await m.next();
    expect(m.drawnUse?.kind).toBe("kita");
  });

  it("gives the ankans made with the drawn tile up to now, with the tile hidden for hidden seats", async () => {
    const st = [view(0, "kyoku_start", null, []), view(1, "tsumo", 1, []), view(2, "ankan", 1, []), view(3, "tsumo", 2, []), view(4, "ankan", 2, [])];
    const meta: ReplayMeta = { game_id: "g", visibility: "full", num_players: 3, players: ["a", "b", "c"], game_end: null, kyokus: [{ kyoku_idx: 0, bakaze: "E", kyoku: 1, honba: 0, end: "hora", events: 5 }] };
    const list = [
      use({ event_idx: 2, kind: "ankan", tile: "5pr", meld_index: 0, kita_index: null }),
      use({ event_idx: 4, actor: 2, kind: "ankan", used: "hand", tile: "E", meld_index: 0, kita_index: null }),
    ];
    const m = await ReplayModel.open(meta, async () => st, async () => list);
    expect(m.ankanDrawn()).toEqual({});
    await m.next();
    await m.next();
    expect(m.ankanDrawn()).toEqual({ "1:0": "5pr" });
    expect(m.ankanDrawn((s) => s === 1)).toEqual({ "1:0": "?" });
    await m.next();
    await m.next();
    // 手の 4 枚の暗槓は入らない
    expect(m.ankanDrawn()).toEqual({ "1:0": "5pr" });
  });
});

describe("the call of a reach", () => {
  const before = view(10, "tsumo", 1, with1(seat(1, H, "S", { fever: null, fever_reach: null })));
  const at = (extra: Partial<SeatView>) => view(11, "reach", 1, with1(seat(1, H, "S", extra)));
  it("takes the mark from the table's fever_reach of the one who declared, and from nothing else", () => {
    expect(cuesBetween(before, at({ fever: null, fever_reach: { double: true } })).shout).toEqual({ seat: 1, kind: "reach", fever: { double: true } });
    // 印なし（フィーバーにならない立直・0.7 の牌譜の宣言の行）、欄のない卓（天鳳三麻・古い牌譜）、ほかの席の印
    expect(cuesBetween(before, at({ fever: null, fever_reach: null })).shout).toEqual({ seat: 1, kind: "reach" });
    expect(cuesBetween(before, at({})).shout).toEqual({ seat: 1, kind: "reach" });
    const other = { ...others[0]!, fever_reach: { double: false } };
    expect(cuesBetween(before, view(11, "reach", 1, [other, seat(1, H, "S", { fever_reach: null }), others[1]!])).shout).toEqual({ seat: 1, kind: "reach" });
  });
  it("is the same for a hidden hand", () => {
    expect(cuesBetween(before, at({ fever_reach: { double: false } }), hidden).shout).toEqual({ seat: 1, kind: "reach", fever: { double: false } });
  });
});

describe("the kita that starts fever (log 0.9 kita.fever)", () => {
  const before = (fr: SeatView["fever_reach"]) => seat(1, H, "1m", { riichi: true, fever_reach: fr });
  const after = (fr: SeatView["fever_reach"]) => seat(1, H, null, { riichi: true, kita: ["1m"], fever_reach: fr });
  const cue = (p: SeatView, n: SeatView, opts = {}) => cuesBetween(view(10, "tsumo", 1, with1(p)), view(11, "kita", 1, with1(n)), opts).shout;
  it("calls 抜き and then the fever reach, in that order, when fever_reach comes in on the kita row", () => {
    expect(cue(before(null), after({ double: false }))).toEqual({ seat: 1, kind: "kita", then: { kind: "reach", fever: { double: false } } });
    // フィーバーの人の抜きでダブルに上がる
    expect(cue(before({ double: false }), after({ double: true }))).toEqual({ seat: 1, kind: "kita", then: { kind: "reach", fever: { double: true } } });
    // 伏せた手でも同じ
    expect(cue(before(null), after({ double: false }), hidden)?.then).toEqual({ kind: "reach", fever: { double: false } });
  });
  it("calls only 抜き when the mark does not change", () => {
    expect(cue(before(null), after(null))).toEqual({ seat: 1, kind: "kita" });
    expect(cue(before({ double: false }), after({ double: false }))).toEqual({ seat: 1, kind: "kita" });
    expect(cue(seat(1, H, "1m"), seat(1, H, null, { kita: ["1m"] }))).toEqual({ seat: 1, kind: "kita" });
  });
});
