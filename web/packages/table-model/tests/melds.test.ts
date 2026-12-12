import { describe, expect, it } from "vitest";
import type { Meld } from "@mj/log-types";
import { calledFrom, meldLayout } from "../src/index";

/** 晒し方を短い文字列に：横 = 「_」、伏せ = 「#」、重ね = 「[上/下]」 */
const show = (m: Meld, seat: number, n: number) =>
  meldLayout(m, seat, n)
    .map((slot) => {
      const t = slot.map((x) => (x.faceDown ? `#${x.tile}` : x.sideways ? `_${x.tile}` : x.tile));
      return t.length > 1 ? `[${t.join("/")}]` : t[0];
    })
    .join(" ");

describe("meld layout (REPLAY_UI 2.4)", () => {
  it("tells where the called tile came from", () => {
    // 三麻：席0 から見て 席1 = 下家、席2 = 上家
    expect(calledFrom(0, 1, 3)).toBe("shimocha");
    expect(calledFrom(0, 2, 3)).toBe("kamicha");
    expect(calledFrom(2, 0, 3)).toBe("shimocha");
    // 四麻：席0 から見て 1 = 下家、2 = 対面、3 = 上家
    expect(calledFrom(0, 2, 4)).toBe("toimen");
    expect(calledFrom(1, 0, 4)).toBe("kamicha");
  });

  it("turns the called tile of a pon toward the player it came from", () => {
    const pon = (target: number): Meld => ({ type: "pon", pai: "5p", consumed: ["5p", "5p"], target });
    expect(show(pon(2), 0, 3)).toBe("_5p 5p 5p"); // 上家 → 左端
    expect(show(pon(1), 0, 3)).toBe("5p 5p _5p"); // 下家 → 右端
    expect(show(pon(2), 0, 4)).toBe("5p _5p 5p"); // 対面 → 真ん中
    expect(show(pon(3), 0, 4)).toBe("_5p 5p 5p");
  });

  it("puts the called tile of a chi on the left and sorts the rest", () => {
    expect(show({ type: "chi", pai: "4s", consumed: ["6s", "5s"], target: 3 }, 0, 4)).toBe("_4s 5s 6s");
  });

  it("turns the called tile of a daiminkan (toimen: second from the left, to be confirmed)", () => {
    const kan = (target: number): Meld => ({ type: "daiminkan", pai: "C", consumed: ["C", "C", "C"], target });
    expect(show(kan(2), 0, 3)).toBe("_C C C C");
    expect(show(kan(1), 0, 3)).toBe("C C C _C");
    expect(show(kan(2), 0, 4)).toBe("C _C C C");
  });

  it("keeps the pon shape for a kakan and stacks the added tile on the sideways one", () => {
    // 卓の状態の加槓：pai はもとのポンで鳴いた牌、consumed はもとの手の2枚 ＋ 加えた牌
    const k = (target: number): Meld => ({ type: "kakan", pai: "5m", consumed: ["5m", "5mr", "5m"], target });
    expect(show(k(2), 0, 3)).toBe("[_5m/_5m] 5m 5mr");
    expect(show(k(1), 0, 3)).toBe("5m 5mr [_5m/_5m]");
    expect(show(k(2), 0, 4)).toBe("5m [_5m/_5m] 5mr");
    // 加えた牌が赤5なら、上に重ねた横の牌が赤
    expect(show({ type: "kakan", pai: "5p", consumed: ["5p", "5p", "5pr"], target: 1 }, 0, 3)).toBe("5p 5p [_5pr/_5p]");
  });

  it("hides both ends of an ankan and keeps a red five face up", () => {
    expect(show({ type: "ankan", consumed: ["E", "E", "E", "E"] }, 0, 3)).toBe("#E E E #E");
    expect(show({ type: "ankan", consumed: ["5s", "5s", "5sr", "5s"] }, 0, 3)).toBe("#5s 5sr 5s #5s");
    expect(show({ type: "ankan", consumed: ["5p", "5pr", "5p", "5p"] }, 1, 4)).toBe("#5p 5pr 5p #5p");
  });

  // D-145 の判断 1：ツモった牌でした暗槓は、表の左の 1 枚をツモった牌に（*）。伏せた位置は変えない
  const drawnShow = (consumed: string[], drawn: string) =>
    meldLayout({ type: "ankan", consumed }, 0, 3, drawn)
      .map(([x]) => `${x!.faceDown ? "#" : ""}${x!.tile}${x!.drawn ? "*" : ""}`)
      .join(" ");
  it("shows the drawn tile face up on the left for an ankan with the drawn tile", () => {
    // 普通の牌
    expect(drawnShow(["E", "E", "E", "E"], "E")).toBe("#E E* E #E");
    // ツモった赤 5：表の左が赤 5（色を変える）、右は普通の 5
    expect(drawnShow(["5p", "5p", "5p", "5pr"], "5pr")).toBe("#5p 5pr* 5p #5p");
    // ツモった普通の 5 で手に赤 5：表の左がツモった普通の 5、右が赤 5（赤が見えるように）
    expect(drawnShow(["5s", "5sr", "5s", "5s"], "5s")).toBe("#5s 5s* 5sr #5s");
    // ツモった牌が見えない（公開版）：普通の 5 をツモった牌として見せ、赤 5 は表の右
    expect(drawnShow(["5s", "5sr", "5s", "5s"], "?")).toBe("#5s 5s* 5sr #5s");
    expect(drawnShow(["?", "?", "?", "?"], "?")).toBe("#? ?* ? #?");
    // 手の 4 枚（drawn なし）は今までどおりで、色を変える牌の印はない
    expect(meldLayout({ type: "ankan", consumed: ["5s", "5s", "5sr", "5s"] }, 0, 3).some(([x]) => x!.drawn)).toBe(false);
    // どの場合も伏せた牌は両端の 2 枚で、印は付かない
    for (const d of ["5s", "5sr", "?"]) {
      const l = meldLayout({ type: "ankan", consumed: ["5s", "5sr", "5s", "5s"] }, 0, 3, d);
      expect(l.map(([x]) => x!.faceDown)).toEqual([true, false, false, true]);
      expect(l.filter(([x]) => x!.faceDown && x!.drawn)).toHaveLength(0);
    }
  });
});

describe("three players at the four places of a 4-player table (the fixed layout, REPLAY_UI 3.6)", () => {
  // [鳴いた人, 鳴いた相手] → 鳴いた人から見た場所。東（0）の右に南（1）、向かいに西（2）。南の左に東、右に西。西の左に南、向かいに東
  const PLACE = { "0,1": "right", "0,2": "across", "1,0": "left", "1,2": "right", "2,0": "across", "2,1": "left" } as const;
  const WANT = {
    left: { pon: "_P P P", daiminkan: "_P P P P", kakan: "[_P/_P] P P" },
    across: { pon: "P _P P", daiminkan: "P _P P P", kakan: "P [_P/_P] P" },
    right: { pon: "P P _P", daiminkan: "P P P _P", kakan: "P P [_P/_P]" },
  };
  for (const [k, place] of Object.entries(PLACE)) {
    it(`seat ${k.replace(",", " calling from seat ")}: ${place}`, () => {
      const [seat, target] = k.split(",").map(Number) as [number, number];
      expect(show({ type: "pon", pai: "P", consumed: ["P", "P"], target }, seat, 4)).toBe(WANT[place].pon);
      expect(show({ type: "daiminkan", pai: "P", consumed: ["P", "P", "P"], target }, seat, 4)).toBe(WANT[place].daiminkan);
      expect(show({ type: "kakan", pai: "P", consumed: ["P", "P", "P"], target }, seat, 4)).toBe(WANT[place].kakan);
    });
  }
});
