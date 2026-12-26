// 画面より高くなった窓だけを、窓の中で縦に送る（GAME_UI §9.25）。
// 高さの上限は CSS（.window の max-height、設定の窓の中身の段 #prefs .cols の max-height）。送り（overflow-y: auto）は、
// 中身が上限を越えた時だけ、ここで class "tall" を付けて入れる。収まる窓にも送りを付けると、送れる箱として描かれて字のふちの描き方が
// 変わり、見た目は同じでも写しのバイトが変わる（2026-12-26 に測った：つなぎ直しの窓の「タイトルへ」で 19〜41 画素）ため

/** 送りを入れる箱（上限を越えたら tall） */
const BOXES = ".window, #prefs .cols";

/** 今の中身で、上限を越えた箱にだけ tall を付ける（越えなくなったら外す） */
export function markTall(root: ParentNode = document): void {
  for (const e of root.querySelectorAll<HTMLElement>(BOXES)) {
    // 送りのない時（overflow: visible）も、scrollHeight は中身の高さ、clientHeight は上限で切った高さ
    const over = e.scrollHeight > e.clientHeight + 1;
    if (e.classList.contains("tall") !== over) e.classList.toggle("tall", over);
  }
}

/** 中身が変わるたび（行の出し入れ・字・窓の出し入れ）に確かめる */
export function watchTall(screen: HTMLElement): void {
  new MutationObserver(() => markTall(screen)).observe(screen, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
  markTall(screen);
}
