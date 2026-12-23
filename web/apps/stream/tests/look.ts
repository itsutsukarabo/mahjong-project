// 見えている字の確かめ（no-cut.spec.ts から移した。pillars.spec.ts でも使う）
import type { Page } from "./fixture";

/**
 * 見えている字を全部見る：min より小さい字と、切れている数字・「ツモ切り」。切れている ＝ 字の箱が、はみ出しを隠す祖先の外に出ている、
 * または自分か祖先の箱の中身が箱より広い（「…」になる）。席の名前（打ち手の名前）は長さの決まりがないので見ない
 */
export const look = (page: Page, root: string, min: number): Promise<{ small: string[]; cut: string[] }> =>
  page.evaluate(
    ([sel, m]) => {
      const small = new Set<string>();
      const cut = new Set<string>();
      const w = document.createTreeWalker(document.querySelector(sel as string)!, NodeFilter.SHOW_TEXT);
      for (let t = w.nextNode(); t; t = w.nextNode()) {
        const s = t.textContent!.trim();
        const e = t.parentElement!;
        if (!s || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const r = document.createRange();
        r.selectNodeContents(t);
        const b = r.getBoundingClientRect();
        if (b.width === 0) continue;
        const where = `${e.closest("[data-seat]")?.getAttribute("data-seat") ?? ""} ${e.id ? `#${e.id}` : `.${e.getAttribute("class") ?? e.parentElement?.getAttribute("class") ?? e.tagName}`}：${s.slice(0, 40)}`;
        const fs = Number.parseFloat(getComputedStyle(e).fontSize) * (e as unknown as { currentCSSZoom: number }).currentCSSZoom;
        if (fs < (m as number) - 0.01) small.add(`${fs.toFixed(1)}px ${where}`);
        const air = Math.max(0, (b.height - 0.8 * fs) / 2); // 字の箱の上下の余白（数字・仮名は箱より低い）
        if (!/[0-9]|ツモ切り/.test(s) || e.closest(".seatp-name, .plate-name")) continue;
        for (let x: Element | null = e; x && x !== document.body; x = x.parentElement) {
          const c = getComputedStyle(x);
          if (c.display === "contents") continue;
          if (c.overflowX === "visible" && c.overflowY === "visible") continue;
          const a = x.getBoundingClientRect();
          const out = Math.max(a.left - b.left, b.right - a.right, b.bottom - a.bottom - air, a.top - b.top - air);
          if (out > 0.6) cut.add(`${out.toFixed(1)}px ${where}`);
          else if (c.textOverflow === "ellipsis" && x.scrollWidth > x.clientWidth) cut.add(`… ${where}`);
        }
      }
      return { small: [...small], cut: [...cut] };
    },
    [root, min] as const,
  );
