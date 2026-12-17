// 結果の窓を見分ける鍵（REPLAY_UI §5.3、オーナー 2026-12-17）：フィーバーは和了ごとに違い、天鳳三麻・雀魂三麻（同時のロンも）は今までと同じ
import { describe, expect, it } from "vitest";
import type { TableView } from "@mj/log-types";
import { resultKey } from "../src/index";

const view = (kyoku_idx: number, horas: number, ryukyoku: boolean, inKyoku?: number) =>
  ({ kyoku_idx, result: { horas: Array(horas).fill({}), ryukyoku: ryukyoku ? {} : null }, ...(inKyoku !== undefined && { horas_in_kyoku: Array(inKyoku).fill({}) }) }) as unknown as TableView;
/** 2026-12-17 までの鍵（牌譜再生・配信の main.ts にあった式） */
const before = (v: TableView) => (v.result ? `${v.kyoku_idx}:${v.result.horas.length}:${v.result.ryukyoku ? 1 : 0}` : null);

describe("resultKey", () => {
  it("is the same as before on tables without the fever: one win, the two steps of a double ron, a draw, no window", () => {
    for (const v of [view(0, 1, false), view(3, 1, false), view(3, 2, false), view(4, 0, true), { kyoku_idx: 1, result: null } as TableView]) expect(resultKey(v)).toBe(before(v));
  });
  it("is another one at each win of a fever kyoku, though the window lists one win again", () => {
    const wins = [view(0, 1, false, 1), view(0, 1, false, 2), view(0, 1, false, 3), view(0, 2, false, 4)];
    expect(new Set(wins.map(resultKey)).size).toBe(4);
    expect(new Set(wins.map(before)).size).toBe(2); // 前の式では 2 回目からが 1 回目と同じ
  });
});
