// 自動の設定（GAME_UI §9.8）の、DOM を使わない確かめ
import { autoAction } from "@mj/table-model";
import { describe, expect, test } from "vitest";
import { type GameAuto, gameAuto } from "../src/auto";

const off: GameAuto = { autoWin: false, noCalls: false, autoDiscard: false, autoNuki: false };
const on = (...k: (keyof GameAuto)[]): GameAuto => ({ ...off, ...Object.fromEntries(k.map((x) => [x, true])) });
const OWN = ["dahai:1p", "dahai:N:tsumogiri", "kita", "kita:tsumogiri", "reach:1p"];

describe("auto nuki", () => {
  test("takes one north at a time, the drawn one first; a north drawn from the dead wall too", () => {
    expect(gameAuto(OWN, on("autoNuki"))).toBe("kita:tsumogiri");
    expect(gameAuto(["dahai:1p", "dahai:2p:tsumogiri", "kita"], on("autoNuki"))).toBe("kita");
    // 立直中（ツモった北だけ）
    expect(gameAuto(["dahai:N:tsumogiri", "kita:tsumogiri"], on("autoNuki"))).toBe("kita:tsumogiri");
    expect(gameAuto(["dahai:1p", "dahai:2p:tsumogiri"], on("autoNuki"))).toBeNull();
  });
  test("asks when a win or nine terminals is also possible, and for the rest of a turn where nuki all stopped", () => {
    expect(gameAuto([...OWN, "tsumo"], on("autoNuki"))).toBeNull();
    expect(gameAuto([...OWN, "kyushu"], on("autoNuki"))).toBeNull();
    expect(gameAuto(OWN, on("autoNuki"), { stopped: true, heldNuki: true })).toBeNull();
    expect(gameAuto(OWN, on("autoNuki"), { stopped: false, heldNuki: true })).toBeNull();
    // 自動和了がオンなら、止まった所でも和了る
    expect(gameAuto([...OWN, "tsumo"], on("autoNuki", "autoWin"), { stopped: true, heldNuki: true })).toBe("tsumo");
  });
  test("the order: win, then nuki, then no calls, then tsumogiri", () => {
    const all = on("autoWin", "noCalls", "autoDiscard", "autoNuki");
    expect(gameAuto([...OWN, "tsumo"], all)).toBe("tsumo");
    expect(gameAuto(OWN, all)).toBe("kita:tsumogiri");
    expect(gameAuto(OWN, on("autoDiscard"))).toBe("dahai:N:tsumogiri");
    expect(gameAuto(["pass", "pon:5p,5p"], all)).toBe("pass");
    expect(gameAuto(["pass", "ron"], on("noCalls", "autoNuki"))).toBeNull();
  });
});

describe("tsumogiri after nuki all stopped", () => {
  test("asks once, right where it stopped", () => {
    const ch = ["dahai:1p", "dahai:2p:tsumogiri", "kita"];
    expect(gameAuto(ch, on("autoDiscard"), { stopped: true, heldNuki: true })).toBeNull();
    expect(gameAuto(ch, on("autoDiscard"), { stopped: false, heldNuki: true })).toBe("dahai:2p:tsumogiri");
  });
});

test("without auto nuki, the same as the shared autoAction (the three settings it has)", () => {
  const lists = [OWN, [...OWN, "tsumo"], ["pass", "ron"], ["pass", "pon:5p,5p"], ["pass", "chi:1s,2s"], ["pass", "daiminkan"], ["dahai:1p", "dahai:2p:tsumogiri", "kyushu"], ["dahai:1p"], ["pass", "ron", "pon:N,N"]];
  for (const w of [false, true])
    for (const n of [false, true])
      for (const d of [false, true]) {
        const s = { autoWin: w, noCalls: n, autoDiscard: d };
        for (const c of lists) expect(gameAuto(c, { ...s, autoNuki: false }), `${JSON.stringify(s)} ${c}`).toBe(autoAction(c, s));
      }
});

describe("fever nuki tiles", () => {
  test("takes the drawn one first, then the hand", () => {
    expect(gameAuto(["kita:1m", "kita:Fm:tsumogiri", "dahai:1p"], on("autoNuki"))).toBe("kita:Fm:tsumogiri");
    expect(gameAuto(["kita:1m", "dahai:1p", "dahai:2p:tsumogiri"], on("autoNuki"))).toBe("kita:1m");
  });
});
