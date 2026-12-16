// 牌の表記（LOG_FORMAT §3）の意味を見る所は、対戦の画面ではこのファイルだけ。表記そのものと牌の名前（tileLabel）は
// 共通の @mj/table-model の表（tile-notation.ts）から。見本のページ（fever-gallery.ts）とテストの牌は、表記そのものを書いている
import { FEVER_NOTATION } from "@mj/table-model";

/** ふつうの牌の枠に印を付けたフィーバーの牌 → 印を除いた牌 */
const MARKED: Record<string, string> = { [FEVER_NOTATION.pocchi]: "P", [FEVER_NOTATION.fi]: "3m", [FEVER_NOTATION.ba]: "5m" };
/** 赤 5・赤 7（r）・虹 7 */
const COLORED = new RegExp(`^([1-9][mps])(r|${FEVER_NOTATION.rainbow})$`);

/** 同じ種類の牌（赤 5・赤 7・虹 7・白ポッチ・フィ萬・バ萬を、ふつうの牌の表記に） */
export const plain = (t: string): string => MARKED[t] ?? t.replace(COLORED, "$1");
