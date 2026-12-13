// 同梱の字体（GAME_UI §8.4-6、2026-12-14 オーナーの決定）：Noto Sans JP（SIL OFL 1.1）を、ネットにつながらない Electron のアプリでも使えるように
// リポジトリに入れて読み込む。出どころは files/SOURCE.md・docs/spec/ASSETS.md の font-noto-sans-jp。
// 読み込むのは useBundledFont() を呼んだ画面だけ。呼ばない画面（今の配信・牌譜再生・対戦）は今までどおり PC に入っている字体を使い、見た目は変わらない。
// 字体の名前は "Noto Sans JP"：画面の字体の並び（"Noto Sans CJK JP", "Noto Sans JP", "Yu Gothic UI", …）はそのままで、
// "Noto Sans CJK JP" が入っていない PC では、PC の Noto Sans JP の代わりに同梱の字で描く

/** 同梱の字体のファイル（Vite が dist/assets に写し、名前に中身のハッシュを付ける） */
export const FONT_URL = new URL("../files/NotoSansJP-wght400-900.woff2", import.meta.url).href;
export const FONT_FAMILY = "Noto Sans JP";
/** 入っている太さ（可変の字体の軸）。画面で使う太さ 400・600・700・800・900 */
export const FONT_WEIGHTS = [400, 900] as const;

/** @font-face の文（style 要素に入れる） */
export const fontFaceCss = (url = FONT_URL): string =>
  `@font-face { font-family: "${FONT_FAMILY}"; src: url("${url}") format("woff2"); font-weight: ${FONT_WEIGHTS[0]} ${FONT_WEIGHTS[1]}; font-style: normal; font-display: block; }`;

/**
 * 同梱の字体を使う（何度呼んでも 1 回だけ足す）。字体を読み終えたら解決する Promise を返す（読み終えてから描くと、字の幅が後から変わらない）。
 * 読めなかったときも解決する（PC の字体のまま描く）
 */
export function useBundledFont(doc: Document = document, url = FONT_URL): Promise<boolean> {
  if (!doc.getElementById("mj-bundled-font")) {
    const style = doc.createElement("style");
    style.id = "mj-bundled-font";
    style.textContent = fontFaceCss(url);
    doc.head.append(style);
  }
  return doc.fonts
    .load(`400 16px "${FONT_FAMILY}"`)
    .then((faces) => faces.length > 0)
    .catch(() => false);
}
