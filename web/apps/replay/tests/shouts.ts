// 卓の上の掛け声（.shout）を、出た瞬間に控える（牌譜再生・対戦・配信の e2e で使う）。字と、一番大きい瞬間（1.08 倍、render-2d の anim.ts）の
// 枠がどこまで広がるかを、卓の枠・画面・配信の横のカードと比べられるように画面の px で返す
import type { Page } from "@playwright/test";

export interface Shout {
  text: string;
  seat: number;
  /** 一番大きい瞬間の左右と上下 */
  box: { left: number; right: number; top: number; bottom: number };
  /** 見えてよい範囲：卓（固定レイアウトは卓の層）。配信の固定レイアウトは横のカードの内側 */
  room: { left: number; right: number; top: number; bottom: number };
  font: number;
  /** 出た瞬間に、同じ席の置き場にほかの掛け声がいくつあったか（重なりの確かめ。消えた後に数えると、掛け声の短い時間と競争になる） */
  alongside: number;
}
/** ページを開く前に呼ぶ */
export async function watchShouts(page: Page): Promise<(clear?: boolean) => Promise<Shout[]>> {
  await page.addInitScript(() => {
    const seen: unknown[] = [];
    (window as unknown as { __shouts: unknown[] }).__shouts = seen;
    const look = (sh: HTMLElement) => {
      const anchor = sh.parentElement!;
      const a = anchor.getBoundingClientRect();
      const frame = anchor.closest<HTMLElement>(".fx-overlay, [data-part=board]")!.getBoundingClientRect();
      // 今のアニメーションのコマによらない大きさ：中身の幅（zoom の前）× zoom の倍率 × 1.08。中心は、掛け声の left の所
      const zoom = (sh as unknown as { currentCSSZoom: number }).currentCSSZoom;
      const w = sh.offsetWidth * zoom * 1.08;
      const h = sh.offsetHeight * zoom * 1.08;
      const x = a.left + Number.parseFloat(getComputedStyle(sh).left) * zoom;
      const cards = [...document.querySelectorAll<HTMLElement>("#fx .fxb[data-box^='card-'], #fx .fxb[data-box=learn]")].map((e) => e.getBoundingClientRect());
      const mid = frame.left + frame.width / 2;
      seen.push({
        text: sh.textContent,
        seat: Number(anchor.dataset.shout),
        box: { left: x - w / 2, right: x + w / 2, top: a.top - h / 2, bottom: a.top + h / 2 },
        room: {
          left: Math.max(0, frame.left, ...cards.filter((c) => c.right < mid).map((c) => c.right)),
          right: Math.min(innerWidth, frame.right, ...cards.filter((c) => c.left > mid).map((c) => c.left)),
          top: frame.top,
          bottom: frame.bottom,
        },
        font: Number.parseFloat(getComputedStyle(sh).fontSize) * zoom,
        alongside: anchor.querySelectorAll(".shout").length - 1,
      });
    };
    new MutationObserver((ms) => {
      for (const m of ms) for (const n of m.addedNodes) if (n instanceof HTMLElement && n.classList.contains("shout")) look(n);
    }).observe(document, { childList: true, subtree: true });
  });
  return (clear = false) =>
    page.evaluate((c) => {
      const s = (window as unknown as { __shouts: Shout[] }).__shouts;
      const out = [...s];
      if (c) s.length = 0;
      return out;
    }, clear);
}
/** 枠の外に出ている掛け声 */
export const outside = (list: Shout[]): string[] =>
  list
    .filter(({ box: b, room: r }) => b.left < r.left - 0.5 || b.right > r.right + 0.5 || b.top < r.top - 0.5 || b.bottom > r.bottom + 0.5)
    .map((s) => `${s.text} seat ${s.seat} ${JSON.stringify(s.box)} > ${JSON.stringify(s.room)}`);
