// 牌の表記（mj-core の Tile の字）の意味を見る所は、対戦の画面ではこのファイルだけ。
// フィーバーの牌の表記（フィ萬・バ萬・虹 7）は、牌譜 v0.7 の文書（F1-5a の区切り 2）で見直す予定：決まったらここを直す
// （絵の側は配信の `tile-faces.ts`）。見本のページ（fever-gallery.ts）とテストの牌は、表記そのものを書いている
import { tileLabel } from "@mj/table-model";

/** 牌の名前（説明の字）。フィーバーの牌（虹 7・白ポッチ）は共通の部品の表（tileLabel）にないので、ここで足す */
export const tileName = (t: string): string => (t === "Pp" ? "白ポッチ" : t.endsWith("R") ? `虹${tileLabel(t.slice(0, -1))}` : tileLabel(t));

/** 抜く牌の名前。3m・5m を抜けるのはフィーバーだけで、そこではフィ萬・バ萬の枠（rules/fever-sanma.toml） */
export const nukiName = (tile: string): string => ({ "3m": "フィ萬", "5m": "バ萬" })[tile] ?? tileName(tile);

/** 同じ種類の牌（赤 5・赤 7・虹 7・白ポッチを、ふつうの牌の表記に） */
export const plain = (t: string): string => (t === "Pp" ? "P" : t.replace(/[rR]$/, ""));
