// 言葉の説明が 1 行に収まるかを測る（2026-12-18 オーナー：説明は全部 1 行、STREAM_UI §3.4）。
// 説明を 1 つずつ出し、同じ字の大きさで折り返さずに並べた幅を、説明の欄の中の幅と比べる。
// 欄が外されている（入りきらない間、§3.12）ときも、幅だけは一時的に出して測る
import type { Page } from "@playwright/test";

export interface TipWidths {
  texts: string[];
  /** 収まらなかった説明と、はみ出した幅（px） */
  over: [string, number][];
  /** 一番少ない余り（px） */
  spare: number;
}

export function tipWidths(page: Page): Promise<TipWidths> {
  return page.evaluate(() => {
    const tip = document.getElementById("tip")!;
    const texts: string[] = [];
    const over: [string, number][] = [];
    let spare = Infinity;
    const seen = new Set<string>();
    for (let i = 0; i < 100; i++) {
      window.__stream.tip(i);
      if (seen.has(tip.dataset.tip!)) break;
      seen.add(tip.dataset.tip!);
      const hidden = tip.hidden;
      tip.hidden = false;
      const cs = getComputedStyle(tip);
      const room = tip.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const s = document.createElement("div");
      s.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;left:0;top:0;font-size:${cs.fontSize};font-family:${cs.fontFamily}`;
      s.innerHTML = tip.innerHTML;
      tip.parentElement!.append(s);
      const w = s.getBoundingClientRect().width;
      s.remove();
      tip.hidden = hidden;
      const text = tip.textContent ?? "";
      texts.push(text);
      spare = Math.min(spare, room - w);
      if (w > room + 0.5) over.push([text, Math.round(w - room)]);
    }
    window.__stream.tip(0);
    return { texts, over, spare: Math.round(spare) };
  });
}
