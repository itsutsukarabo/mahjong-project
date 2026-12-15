// 牌の表記（LOG_FORMAT §3）の意味を見る所は、対戦の画面ではこのファイルだけ。
// 見本のページ（fever-gallery.ts）とテストの牌は、表記そのものを書いている
import { tileLabel } from "@mj/table-model";

/** フィーバーの牌のうち、ふつうの牌の枠に印を付けたもの（v0.7）：名前と、印を除いた牌 */
const MARKED: Record<string, { name: string; plain: string }> = {
  Pp: { name: "白ポッチ", plain: "P" },
  Fm: { name: "フィ萬", plain: "3m" },
  Bm: { name: "バ萬", plain: "5m" },
};
const RAINBOW = /^(7[mps])n$/;

/** 牌の名前（説明の字） */
export const tileName = (t: string): string => {
  const rainbow = RAINBOW.exec(t)?.[1];
  return MARKED[t]?.name ?? (rainbow ? `虹${tileLabel(rainbow)}` : tileLabel(t));
};

/** 同じ種類の牌（赤 5・赤 7・虹 7・白ポッチ・フィ萬・バ萬を、ふつうの牌の表記に） */
export const plain = (t: string): string => MARKED[t]?.plain ?? RAINBOW.exec(t)?.[1] ?? t.replace(/^([1-9][mps])r$/, "$1");
