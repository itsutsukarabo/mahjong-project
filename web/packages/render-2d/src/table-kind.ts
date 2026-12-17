// 今描いている卓の見せ方。決めるのは table-model の tableKind（牌譜の 1 行目のルール）だけで、抜きの言葉（labels.ts）と
// 牌の一枚絵（atlas.ts）はここを見る。切り替えるのは useTableRules（atlas.ts）
import { type TableKind, tableKind } from "@mj/table-model";
import { type FeverScoring, readScoring } from "./fever-win";

let now: TableKind = tableKind(null);
export const tableKindNow = (): TableKind => now;
export const setTableKind = (k: TableKind): void => {
  now = k;
};

/** 和了の窓の点の書き方（ルールの points.scoring など）。han_linear でないルールでは、窓は今までの形のまま */
let scoring: FeverScoring = readScoring(null);
export const scoringNow = (): FeverScoring => scoring;
export const setScoring = (rules: unknown): void => {
  scoring = readScoring(rules);
};
