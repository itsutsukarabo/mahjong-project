// 牌の効果の一覧の部品の言葉（src/tile-effects.ts の tileEffectLines。REPLAY_TILES_UI §3.1・§8 の R-4）
import { tileSetOf } from "@mj/table-model";
import { describe, expect, it } from "vitest";
import { css } from "../src/style";
import { tileEffectLines } from "../src/tile-effects";

// t4_set_log.rs と同じ形の行（見本の牌譜ができるまで手で置く［仮］。table-rules.test の tileSetOf と同じ）
const set = [
  { tile: "1m", color: "plain", count: 4, effects: [] },
  { tile: "5p", color: "plain", count: 2 },
  { tile: "5p", color: "gold", count: 2, effects: [[1, 1], [2, 2]] },
  { tile: "7s", color: "silver", count: 1, effects: [[7, 0]] },
  { tile: "P", color: "pocchi", count: 1, effects: [[6, 0]] },
  { tile: "N", color: "plain", count: 4, effects: [[99, 3]] },
];

describe("tileEffectLines", () => {
  it("効果のある行だけを、牌譜の並びのまま、色つきの名前・枚数・効果の言葉にする", () => {
    expect(tileEffectLines(tileSetOf({ tiles: { set } }).rows)).toEqual([
      { tile: "5pg", name: "金5筒", count: "2 枚", effects: ["ドラ ＋1", "祝儀 2 枚"] },
      { tile: "7sv", name: "銀7索", count: "1 枚", effects: ["祝儀を掛ける"] },
      { tile: "Pp", name: "白ポッチ", count: "1 枚", effects: ["自動ツモ"] },
      { tile: "N", name: "北", count: "4 枚", effects: ["効果 99 3"] },
    ]);
  });
  it("今の牌譜（tiles.set が空）と、効果のない行だけの時は空（欄を出さない）", () => {
    expect(tileEffectLines(tileSetOf({}).rows)).toEqual([]);
    expect(tileEffectLines(tileSetOf({ tiles: { set: [set[0], set[1]] } }).rows)).toEqual([]);
  });
});

describe("the look of the list", () => {
  // 部品は再生の右の欄と対戦のパネル（game.html の #rulesPanelBody）で共通。見た目は置き場ごとに書く。
  // 共通の css に .tile-effects を入れると、対戦のパネルの写しが変わる（2027-01-01 の run 53121278672、game-panel-tiles の 2 枚が赤）
  it("is not in the shared css of render-2d", () => {
    expect(css).not.toMatch(/\.tile-effects/);
  });
});
