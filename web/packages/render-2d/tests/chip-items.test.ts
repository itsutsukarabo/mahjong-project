// 祝儀の内訳の言葉（src/labels.ts の chipItemText。REPLAY_TILES_UI §8 の R-3：牌の設定の卓の tile・tile_mul・score_digit）
import type { ChipItem } from "@mj/log-types";
import { describe, expect, it } from "vitest";
import { chipItemText } from "../src/labels";

const item = (kind: string, count: number, more: Partial<ChipItem> = {}): ChipItem => ({ seat: 0, kind, count, ...more });

describe("chipItemText", () => {
  it("今の 4 つの内訳は前と同じ言葉", () => {
    expect(["ippatsu", "aka", "ura", "yakuman"].map((k) => chipItemText(item(k, 2)))).toEqual(["一発 2", "赤 2", "裏 2", "役満 2"]);
  });
  it("tile は効いた牌の色つきの名前", () => {
    expect(chipItemText(item("tile", 2, { pai: "5pg" }))).toBe("金5筒 2");
    expect(chipItemText(item("tile", 1, { pai: "Nv" }))).toBe("銀北 1");
    expect(chipItemText(item("tile", 1, { pai: "5m" }))).toBe("5萬 1");
    expect(chipItemText(item("tile", 1))).toBe("牌 1");
  });
  it("tile_mul は倍率と増えた分、score_digit は数字と枚数", () => {
    expect(chipItemText(item("tile_mul", 3, { mul: 2 }))).toBe("掛け ×2 ＋3");
    expect(chipItemText(item("score_digit", 4, { score: 38000, digit: 8 }))).toBe("点の数字 8 → 4");
    expect(chipItemText(item("tile_mul", 3))).toBe("掛け ＋3");
  });
  it("alice_hit は「アリス」（新しいアリスのヒット、T5。LOG_FORMAT §4.5）", () => {
    expect(chipItemText(item("alice_hit", 2))).toBe("アリス 2");
  });
  it("知らない kind はそのまま", () => {
    expect(chipItemText(item("new_kind", 1))).toBe("new_kind 1");
  });
});
