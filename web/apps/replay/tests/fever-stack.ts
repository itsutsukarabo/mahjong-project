// フィーバーの帯・札の印・知らせが、窓（局のまとめ・対局の終わり・アリス）の上に来ないか（GAME_UI §10.1.10）。
// z-index の数字ではなく、画面の上で一番上に見えている要素で確かめる
import { type Page, expect } from "@playwright/test";

/** 窓より下に隠れるもの */
const UNDER = ".fv-band, .fv-mark, .fv-notices, .shout-anchor";

/**
 * 窓 win と重なる帯・印・知らせのうち、窓の上に見えているもの。
 * drawn：描いたままの場所で重なっている所の全部（8px ごと）／moved：1 つずつ窓の真ん中へ動かしたとき（たまたま重ならない場所でも、重なりの順を確かめる）
 */
export async function aboveWindow(page: Page, win: string): Promise<{ overlaps: number; parts: number; drawn: string[]; moved: string[] }> {
  return page.evaluate(([win, under]) => {
    // 押せない（pointer-events: none）ものも elementFromPoint に入れる
    const style = document.createElement("style");
    style.textContent = "#screen * { pointer-events: auto !important; }";
    document.head.append(style);
    const w = document.querySelector<HTMLElement>(win!)!;
    const b = w.getBoundingClientRect();
    const parts = [...document.querySelectorAll<HTMLElement>(under!)];
    const name = (e: HTMLElement) => `${e.className}:${e.textContent}`;
    const covers = (e: HTMLElement, x: number, y: number) => e.contains(document.elementFromPoint(x, y));
    const drawn = new Set<string>();
    const moved: string[] = [];
    let overlaps = 0;
    for (const e of parts) {
      const r = e.getBoundingClientRect();
      const [l, t, rt, bt] = [Math.max(r.left, b.left), Math.max(r.top, b.top), Math.min(r.right, b.right), Math.min(r.bottom, b.bottom)];
      if (l < rt && t < bt) overlaps++;
      for (let x = l + 1; x < rt; x += 8) for (let y = t + 1; y < bt; y += 8) if (covers(e, x, y)) drawn.add(name(e));
      if (r.width === 0 || r.height === 0) continue;
      const k = r.width / e.offsetWidth;
      const [cx, cy] = [(b.left + b.right) / 2, (b.top + b.bottom) / 2];
      e.style.translate = `${(cx - (r.left + r.right) / 2) / k}px ${(cy - (r.top + r.bottom) / 2) / k}px`;
      const m = e.getBoundingClientRect();
      if (Math.abs((m.left + m.right) / 2 - cx) > 2 || Math.abs((m.top + m.bottom) / 2 - cy) > 2) moved.push(`not moved: ${name(e)}`);
      if (covers(e, cx, cy)) moved.push(name(e));
      e.style.translate = "";
    }
    style.remove();
    return { overlaps, parts: parts.length, drawn: [...drawn], moved };
  }, [win, UNDER]);
}

export async function expectUnder(page: Page, win: string, atLeast: { parts: number; overlaps: number }): Promise<void> {
  const r = await aboveWindow(page, win);
  expect(r.drawn, `${win}: above it as drawn`).toEqual([]);
  expect(r.moved, `${win}: above it when moved there`).toEqual([]);
  // 何も確かめていない、にならないように
  expect(r.parts, `${win}: parts`).toBeGreaterThanOrEqual(atLeast.parts);
  expect(r.overlaps, `${win}: overlaps`).toBeGreaterThanOrEqual(atLeast.overlaps);
}
