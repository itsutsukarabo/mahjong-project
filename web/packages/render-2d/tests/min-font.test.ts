// 字の下限の口（GAME_UI §8.4-13）：頼まれた字の font-size が max(今の値, var(--mj-min-font, 0px)) になっていること。
// 変数を置かないときに大きさが変わらないこと・置いたときに上がることは、DOM で apps/replay の tests/fixed.spec.ts が確かめる
import { describe, expect, it } from "vitest";
import { MIN_FONT_VAR, css } from "../src/index";

/** セレクタの規則の中の font-size の値（最初の 1 つ） */
function fontSizeOf(selector: string): string | null {
  const i = css.indexOf(`${selector} {`);
  if (i < 0) return null;
  const body = css.slice(i, css.indexOf("}", i));
  return /font-size:\s*([^;]+);/.exec(body)?.[1]?.trim() ?? null;
}

const FLOOR = (v: string) => `max(${v}, var(${MIN_FONT_VAR}, 0px))`;

describe("font-floor hook (--mj-min-font)", () => {
  it("is named --mj-min-font and reads 0px when not set", () => {
    expect(MIN_FONT_VAR).toBe("--mj-min-font");
  });
  it("wraps every text the request lists, keeping its value as the first argument", () => {
    const want: Record<string, string> = {
      // .kita-count（北の枚数）は 2027-01-02 に抜いた牌の欄へ替えて、なくなった（REPLAY_UI §3.1.1）
      ".plate": "12px",
      ".plate-oya::after": "10px",
      ".plate-rank": "10px",
      ".plate-riichi": "10px",
      ".plate-arrow": "10px",
      ".dora": "11px",
      ".result-how": "13px",
      ".result-pao": "12px",
      ".pay-list": "13px",
      ".pay-extra": "13px",
      ".result-yaku": "13px",
      ".result-dora": "12px",
      ".result-indicators": "11px",
      ".ind-none": "11px",
      ".result-deltas": "13px",
      ".ryu-row": "13px",
      ".final-table": "14px",
      ".final-headrow": "11px",
      ".final-tobi": "11px",
      ".result-close": "14px",
      ".fx-overlay > .plate": "var(--plate-fs, 15px)",
      ".fx-overlay .plate-rank, .fx-overlay .plate-riichi": "13px",
      ".fx-overlay .plate-oya::after": "12px",
      ".fx-overlay > .dora": "13px",
    };
    for (const [sel, v] of Object.entries(want)) expect(fontSizeOf(sel), sel).toBe(FLOOR(v));
  });
});
