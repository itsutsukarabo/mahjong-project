// フィーバーの帯と席の印が、描くたびに卓の状態（エンジンから来た欄）のとおりに見えているか（1 人の対局とオンラインの両方のテストで使う）
import { type Page, expect } from "@playwright/test";

export interface Drawn {
  type: string;
  /** 卓の状態（エンジンから来た欄）：席ごとに、フィーバー中か・ダブルか・ツモ切りだけか */
  seats: (string | null)[];
  band: string | null;
  marks: (string | null)[];
  /** 「フィーバーリーチ」の宣言：卓の状態（fever_reach。なければ null）と、見えている知らせの字 */
  declared: (boolean | null)[];
  notes: string[];
}
/** 描くたびに、卓の状態の欄と、画面に見えている帯・席の印を控える（見えていない〔大きさがない〕ものは null） */
export async function watchFever(page: Page): Promise<() => Promise<Drawn[]>> {
  await page.addInitScript(() => {
    const seen: unknown[] = [];
    (window as unknown as { __fever: unknown[] }).__fever = seen;
    let game: Window["__game"];
    Object.defineProperty(window, "__game", {
      configurable: true,
      get: () => game,
      set: (g: Window["__game"]) => {
        game = g;
        const text = (sel: string) => {
          const e = document.querySelector<HTMLElement>(sel);
          const b = e?.getBoundingClientRect();
          return e && b && b.width > 0 && b.height > 0 && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ? e.textContent : null;
        };
        g.onDraw = (v) =>
          seen.push({
            type: v.event_type,
            seats: v.seats.map((x) => (x.fever ? (x.fever.double ? "double" : "fever") : x.tsumogiri_only ? "tsumogiri" : null)),
            band: text("#table .fv-band"),
            declared: v.seats.map((x) => x.fever_reach?.double ?? null),
            notes: [...document.querySelectorAll("#table .fv-note[data-kind=reach]")].map((e) => e.textContent!),
            marks: v.seats.map((x) => text(`#table .fv-mark[data-seat="${x.seat}"]`)),
          });
      },
    });
  });
  return () => page.evaluate(() => (window as unknown as { __fever: Drawn[] }).__fever);
}
const MARK: Record<string, string> = { fever: "フィーバー", double: "ダブル", tsumogiri: "ツモ切りだけ" };

/** 描いたどの時点でも、帯と 3 席の印が卓の状態のとおりに見えているか。フィーバー中の時点を返す */
export function checkMarks(seen: Drawn[]): Drawn[] {
  const on = seen.filter((d) => d.seats.some((x) => x === "fever" || x === "double"));
  for (const d of seen) {
    expect(d.marks, d.type).toEqual(d.seats.map((x) => (x === null ? null : MARK[x])));
    expect(d.band, d.type).toBe(!on.includes(d) ? null : d.seats.includes("double") ? "ダブルフィーバー" : "フィーバー");
  }
  return on;
}
