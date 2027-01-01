// アクションの選び方（GAME_UI §9.4・§9.5）の、DOM を使わない確かめ
import { describe, expect, test } from "vitest";
import type { TableView } from "@mj/log-types";
import { type HandTile, actionButtons, calledKey, matched, multiPick, pickable, pickedActions, routesOf, toggle } from "./pick";

/** 手牌（最後の 1 枚は、drawn があればツモ牌） */
const hand = (tiles: string[], drawn?: string): HandTile[] => [
  ...tiles.map((tile, i) => ({ key: `h:0:${i}`, tile, drawn: false })),
  ...(drawn ? [{ key: "d:0", tile: drawn, drawn: true }] : []),
];
const brief = (c: string[]) => actionButtons(c).map((b) => `${b.label}${b.mode ? "*" : `=${b.action}`}`);

describe("buttons", () => {
  test("the order of GAME_UI 9.3, one button per kind, and a mode only when there are two ways or more", () => {
    expect(brief(["dahai:1p", "dahai:N:tsumogiri", "reach:1p", "reach:N:tsumogiri", "tsumo", "ankan:5p", "kakan:C", "kita", "kita:tsumogiri", "kyushu"])).toEqual(["ツモ=tsumo", "立直*", "九種九牌=kyushu", "カン*", "抜き*"]);
    expect(brief(["pass", "ron", "pon:5p,5p", "pon:5pr,5p", "daiminkan"])).toEqual(["ロン=ron", "カン=daiminkan", "ポン*", "スキップ=pass"]);
    expect(brief(["dahai:1p", "reach:1p", "ankan:E", "kita"])).toEqual(["立直=reach:1p", "カン=ankan:E", "抜き=kita"]);
    expect(brief(["dahai:1p", "dahai:2p"])).toEqual([]);
  });
});

describe("fever reaches (GAME_UI 10.2.18): which is which comes only from the engine's marks", () => {
  const c = ["dahai:9s", "reach:9s", "reach:9s:tsumogiri", "reach:1p", "reach:E", "reach:7s"];
  const marks = { "reach:9s": { double: false }, "reach:1p": { double: false }, "reach:E": { double: true } };
  const show = (x: string[], m?: typeof marks | Record<string, never>) => actionButtons(x, m).map((b) => `${b.label}${b.mode ? `*${b.mode}` : `=${b.action}`}`);
  test("three buttons, each with its own tiles; the same tile from the hand and drawn can differ", () => {
    expect(show(c, marks)).toEqual(["リーチ*reach", "フィーバーリーチ*feverReach", "ダブルフィーバーリーチ=reach:E"]);
    expect(routesOf(c, "reach", marks).map((r) => r.action)).toEqual(["reach:9s:tsumogiri", "reach:7s"]);
    expect(routesOf(c, "feverReach", marks).map((r) => r.action)).toEqual(["reach:9s", "reach:1p"]);
    for (const b of actionButtons(c, marks)) expect(b.lines?.join("") ?? b.label).toBe(b.label);
  });
  test("no fever button without a mark, no plain button if every reach is a fever, and without the field (tenhou) all is as before", () => {
    expect(show(c, {})).toEqual(["リーチ*reach"]);
    expect(show(["reach:9s", "reach:1p"], marks)).toEqual(["フィーバーリーチ*feverReach"]);
    expect(show(c)).toEqual(["立直*reach"]);
  });
});

describe("picking", () => {
  test("riichi: a drawn tile and the same tile in the hand are different ways; red and plain fives too", () => {
    const h = hand(["5p", "5pr", "9s"], "5p");
    const r = routesOf(["reach:5p", "reach:5p:tsumogiri", "dahai:9s"], "reach");
    expect([...pickable(r, h, [])]).toEqual(["h:0:0", "d:0"]);
    expect(matched(r, h, toggle(r, h, [], "d:0"))).toBe("reach:5p:tsumogiri");
    expect(matched(r, h, ["h:0:0"])).toBe("reach:5p");
    expect(toggle(r, h, [], "h:0:2")).toEqual([]);
  });
  test("pon: waits for the second tile, only tiles of the ways left can be added, and a picked tile can be put back", () => {
    const h = hand(["5p", "5p", "5pr", "9s"]);
    const r = routesOf(["pon:5p,5p", "pon:5pr,5p", "pass"], "pon");
    expect([...pickable(r, h, [])]).toEqual(["h:0:0", "h:0:1", "h:0:2"]);
    let p = toggle(r, h, [], "h:0:2");
    expect(matched(r, h, p)).toBeNull();
    expect([...pickable(r, h, p)]).toEqual(["h:0:0", "h:0:1"]);
    expect(toggle(r, h, p, "h:0:2")).toEqual([]);
    p = toggle(r, h, p, "h:0:1");
    expect(matched(r, h, p)).toBe("pon:5pr,5p");
    expect(matched(r, h, ["h:0:0", "h:0:1"])).toBe("pon:5p,5p");
  });
  test("chi: after one tile, only the tiles that still make a way", () => {
    const h = hand(["2s", "3s", "5s", "6s"]);
    const r = routesOf(["chi:2s,3s", "chi:3s,5s", "chi:5s,6s"], "chi");
    expect([...pickable(r, h, ["h:0:0"])]).toEqual(["h:0:1"]);
    expect([...pickable(r, h, ["h:0:2"])]).toEqual(["h:0:1", "h:0:3"]);
  });
  test("kan: any of the four tiles (the red five as well) for a concealed kan, the added tile for an added one", () => {
    const h = hand(["5s", "5s", "5sr", "C"], "5s");
    const r = routesOf(["ankan:5s", "kakan:C", "dahai:C"], "kan");
    expect([...pickable(r, h, [])]).toEqual(["h:0:0", "h:0:1", "h:0:2", "h:0:3", "d:0"]);
    expect(matched(r, h, ["h:0:2"])).toBe("ankan:5s");
    expect(matched(r, h, ["h:0:3"])).toBe("kakan:C");
  });
  test("nuki: the drawn north or one in the hand; picking the other one moves the choice", () => {
    const h = hand(["N", "1p"], "N");
    const r = routesOf(["kita", "kita:tsumogiri", "dahai:1p"], "nuki");
    expect([...pickable(r, h, [])]).toEqual(["h:0:0", "d:0"]);
    const p = toggle(r, h, [], "h:0:0");
    expect(matched(r, h, p)).toBe("kita");
    expect(toggle(r, h, p, "d:0")).toEqual(["d:0"]);
    expect(matched(r, h, ["d:0"])).toBe("kita:tsumogiri");
    expect(matched(r, h, [])).toBeNull();
  });
  test("nuki with several tiles (GAME_UI 9.1 B): any north can be added, each picked north is one action", () => {
    const h = hand(["N", "N", "1p"], "N");
    const r = routesOf(["kita", "kita:tsumogiri", "dahai:1p"], "nuki");
    let p = toggle(r, h, [], "d:0", true);
    p = toggle(r, h, p, "h:0:1", true);
    expect(p).toEqual(["d:0", "h:0:1"]);
    expect([...pickable(r, h, p, true)]).toEqual(["h:0:0"]);
    expect(pickedActions(r, h, p)).toEqual(["kita:tsumogiri", "kita"]);
    p = toggle(r, h, p, "h:0:0", true);
    expect(pickedActions(r, h, p)).toEqual(["kita:tsumogiri", "kita", "kita"]);
    // 外す・抜けない牌は足せない
    p = toggle(r, h, p, "d:0", true);
    expect(toggle(r, h, p, "h:0:2", true)).toEqual(p);
    expect(pickedActions(r, h, p)).toEqual(["kita", "kita"]);
    expect(pickedActions(r, h, [])).toEqual([]);
    expect(multiPick("nuki") && !multiPick("pon") && !multiPick("reach")).toBe(true);
  });
});

test("the marked tile: the last discard, the last north, the added tile of that kan; never the human's own", () => {
  const seat = (n: number) => ({ seat: n, river: [{}, {}, {}], kita: ["N", "N"], melds: [{ type: "kakan", consumed: ["C", "C", "C"] }, { type: "pon", consumed: ["9s", "9s"] }, { type: "kakan", consumed: ["5pr", "5p", "5p"] }] });
  const v = (event_type: string, actor: number) => ({ event_type, actor, seats: [seat(0), seat(1), seat(2)] }) as unknown as TableView;
  expect(calledKey(v("dahai", 1), 0, "1p")).toBe("r:1:2");
  expect(calledKey(v("kita", 2), 0, "N")).toBe("k:2:1");
  expect(calledKey(v("kakan", 1), 0, "5p")).toBe("ka:1:2");
  expect(calledKey(v("kakan", 1), 0, "C")).toBe("ka:1:0");
  expect(calledKey(v("dahai", 0), 0, "1p")).toBeNull();
  expect(calledKey(v("tsumo", 1), 0, "?")).toBeNull();
});

describe("fever nuki tiles", () => {
  test("the same tile in the hand and drawn are told apart, and different tiles are different actions", () => {
    const r = routesOf(["kita:1m", "kita:Bm", "kita:1m:tsumogiri", "dahai:1p"], "nuki");
    const h = [{ key: "h:0", tile: "1m", drawn: false }, { key: "h:1", tile: "Bm", drawn: false }, { key: "h:2", tile: "1p", drawn: false }, { key: "d:0", tile: "1m", drawn: true }];
    expect(matched(r, h, ["h:0"])).toBe("kita:1m");
    expect(matched(r, h, ["h:1"])).toBe("kita:Bm");
    expect(matched(r, h, ["d:0"])).toBe("kita:1m:tsumogiri");
  });
});

describe("colored nuki tiles on a tile settings table (T4e, kita:<tile>)", () => {
  test("only the gold north is pulled: the plain north in the hand cannot be picked, the drawn and the hand gold norths are told apart, and 全抜き takes both", () => {
    const choices = ["kita:Ng", "kita:Ng:tsumogiri", "dahai:N", "dahai:Ng"];
    expect(actionButtons(choices).find((b) => b.kind === "nuki")).toMatchObject({ mode: "nuki" });
    const r = routesOf(choices, "nuki");
    const h = [{ key: "h:0", tile: "N", drawn: false }, { key: "h:1", tile: "Ng", drawn: false }, { key: "d:0", tile: "Ng", drawn: true }];
    expect([...pickable(r, h, [], multiPick("nuki"))].sort()).toEqual(["d:0", "h:1"]);
    expect(matched(r, h, ["h:1"])).toBe("kita:Ng");
    expect(matched(r, h, ["d:0"])).toBe("kita:Ng:tsumogiri");
    expect(matched(r, h, ["h:0"])).toBeNull();
    expect(pickedActions(r, h, ["d:0", "h:1"])).toEqual(["kita:Ng:tsumogiri", "kita:Ng"]);
  });
});
