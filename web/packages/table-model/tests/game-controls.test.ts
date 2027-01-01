// 対戦モードの操作（GAME_UI §7）：選択肢 → ボタン・帯の区画、自動の切り替え
import { describe, expect, it } from "vitest";
import { autoAction, gameButtons, slotAction } from "../src/game-controls";
import { tileLabel } from "../src/tile-notation";

const off = { autoWin: false, noCalls: false, autoDiscard: false };

describe("gameButtons", () => {
  it("puts discards on the band and the rest on buttons in a fixed order", () => {
    const b = gameButtons(["tsumo", "ankan:5s", "kita", "kita:tsumogiri", "reach:1p", "dahai:1p", "dahai:N:tsumogiri"]);
    expect(b).toEqual([
      { label: "ツモ", action: "tsumo" },
      { label: "立直", mode: "reach" },
      { label: "暗槓 5索", action: "ankan:5s" },
      { label: "北抜き", mode: "kita" },
    ]);
  });
  it("one kind of north is pressed directly; both kinds choose on the band", () => {
    expect(gameButtons(["kita:tsumogiri", "dahai:1p"])).toEqual([{ label: "北抜き", action: "kita:tsumogiri" }]);
    expect(gameButtons(["kita", "dahai:1p"])).toEqual([{ label: "北抜き", action: "kita" }]);
  });
  it("pon with and without the red five are told apart", () => {
    expect(gameButtons(["pon:5p,5p", "pon:5pr,5p", "pass"]).map((x) => x.label)).toEqual(["ポン 5筒・5筒", "ポン 赤5筒・5筒", "見送り"]);
    expect(gameButtons(["ron", "pon:C,C", "pass"]).map((x) => x.label)).toEqual(["ロン", "ポン", "見送り"]);
  });
  it("names tiles", () => {
    expect(["1m", "9p", "5sr", "N", "P", "F", "C"].map(tileLabel)).toEqual(["1萬", "9筒", "赤5索", "北", "白", "發", "中"]);
  });
  it("names fever tiles on the buttons, and never turns an unknown word into another tile", () => {
    expect(gameButtons(["pon:P,P", "pon:Pp,P", "pass"]).map((x) => x.label)).toEqual(["ポン 白・白", "ポン 白ポッチ・白", "見送り"]);
    expect(gameButtons(["pon:7pr,7p", "pon:7p,7p", "pass"]).map((x) => x.label)).toEqual(["ポン 赤7筒・7筒", "ポン 7筒・7筒", "見送り"]);
    // 牌譜 v0.7 の表記（LOG_FORMAT §3）
    expect(["7mr", "7mn", "7pn", "7sn", "Pp", "Fm", "Bm"].map(tileLabel)).toEqual(["赤7萬", "虹7萬", "虹7筒", "虹7索", "白ポッチ", "フィ萬", "バ萬"]);
    // ない表記と、v0.7 より前の試しの表記（7mR）は、別の牌の名前にしない
    const unknown = ["3mr", "5mn", "Xm", "?", "7mnr", "7mR"];
    expect(unknown.map(tileLabel)).toEqual(unknown);
  });
});

describe("slotAction", () => {
  const ch = ["dahai:1p", "dahai:N", "dahai:N:tsumogiri", "reach:1p", "kita", "kita:tsumogiri"];
  it("discards only what the engine offers", () => {
    expect(slotAction(ch, "dahai:1p", "dahai")).toBe("dahai:1p");
    expect(slotAction(ch, "dahai:9s", "dahai")).toBeNull();
  });
  it("riichi turns the slot into the riichi discard", () => {
    expect(slotAction(ch, "dahai:1p", "reach")).toBe("reach:1p");
    expect(slotAction(ch, "dahai:N", "reach")).toBeNull();
  });
  it("kita: the drawn north is kita:tsumogiri, a north in hand is kita (GAME_UI 5)", () => {
    expect(slotAction(ch, "dahai:N:tsumogiri", "kita")).toBe("kita:tsumogiri");
    expect(slotAction(ch, "dahai:N", "kita")).toBe("kita");
    expect(slotAction(ch, "dahai:1p", "kita")).toBeNull();
  });
  it("kita on a tiles.set table: the engine names the tile (kita:<tile>, kita:<tile>:tsumogiri; T4e-i), and only what it offers", () => {
    const set = ["dahai:Ng", "dahai:Nv:tsumogiri", "dahai:N", "kita:Ng", "kita:Nv:tsumogiri"];
    expect(slotAction(set, "dahai:Ng", "kita")).toBe("kita:Ng");
    expect(slotAction(set, "dahai:Nv:tsumogiri", "kita")).toBe("kita:Nv:tsumogiri");
    // 黒の北は、その卓では抜く牌でない（選択肢にない）。今の形の「kita」にも落とさない
    expect(slotAction(set, "dahai:N", "kita")).toBeNull();
    expect(slotAction(set, "dahai:Nv", "kita")).toBeNull();
    expect(gameButtons(set)).toContainEqual({ label: "北抜き", mode: "kita" });
  });
});

describe("autoAction", () => {
  it("asks by default", () => {
    expect(autoAction(["tsumo", "dahai:1p", "dahai:2p:tsumogiri"], off)).toBeNull();
    expect(autoAction(["pon:C,C", "pass"], off)).toBeNull();
  });
  it("auto win takes tsumo and ron", () => {
    expect(autoAction(["tsumo", "dahai:1p"], { ...off, autoWin: true })).toBe("tsumo");
    expect(autoAction(["ron", "pon:C,C", "pass"], { ...off, autoWin: true })).toBe("ron");
  });
  it("no calls passes pon and kan, but still asks when ron is possible", () => {
    expect(autoAction(["daiminkan", "pon:C,C", "pass"], { ...off, noCalls: true })).toBe("pass");
    expect(autoAction(["ron", "pon:C,C", "pass"], { ...off, noCalls: true })).toBeNull();
    expect(autoAction(["ron", "pass"], { ...off, noCalls: true })).toBeNull();
  });
  it("tsumogiri discards the drawn tile unless a win is offered", () => {
    expect(autoAction(["reach:1p", "dahai:1p", "dahai:2p:tsumogiri"], { ...off, autoDiscard: true })).toBe("dahai:2p:tsumogiri");
    expect(autoAction(["tsumo", "dahai:2p:tsumogiri"], { ...off, autoDiscard: true })).toBeNull();
    // ポンの後（ツモった牌がない）は聞く
    expect(autoAction(["dahai:1p", "dahai:2p"], { ...off, autoDiscard: true })).toBeNull();
  });
});
