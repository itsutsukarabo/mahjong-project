// フィーバーの牌の絵（GAME_UI §10.1.7）の SVG の場所。FluffyStuff の riichi-mahjong-tiles（CC0）に手を加えたもの：
// scripts/gen-fever-tiles.mjs が作る。何をどう変えたかは assets/tiles/fever/SOURCE.md・docs/spec/ASSETS.md の tiles-fever。
// 牌の表記 → ファイルの名前は src/tile-faces.ts の tileFace（1 か所）。ここはファイルの名前 → URL だけ。
// 一枚絵に入れるのはフィーバーのとき（prepareTiles の fever）だけで、天鳳三麻・雀魂三麻ではこのファイルを読まない
export const FEVER_URLS: Record<string, string> = {
  "Man7-Red": new URL("../assets/tiles/fever/Man7-Red.svg", import.meta.url).href,
  "Pin7-Red": new URL("../assets/tiles/fever/Pin7-Red.svg", import.meta.url).href,
  "Sou7-Red": new URL("../assets/tiles/fever/Sou7-Red.svg", import.meta.url).href,
  "Man7-Rainbow": new URL("../assets/tiles/fever/Man7-Rainbow.svg", import.meta.url).href,
  "Pin7-Rainbow": new URL("../assets/tiles/fever/Pin7-Rainbow.svg", import.meta.url).href,
  "Sou7-Rainbow": new URL("../assets/tiles/fever/Sou7-Rainbow.svg", import.meta.url).href,
  "Haku-Pocchi": new URL("../assets/tiles/fever/Haku-Pocchi.svg", import.meta.url).href,
  "Man-Fi": new URL("../assets/tiles/fever/Man-Fi.svg", import.meta.url).href,
  "Man-Ba": new URL("../assets/tiles/fever/Man-Ba.svg", import.meta.url).href,
};
