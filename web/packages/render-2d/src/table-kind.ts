// 今描いている卓の見せ方。決めるのは table-model の tableKind（牌譜の 1 行目のルール）だけで、抜きの言葉（labels.ts）と
// 牌の一枚絵（atlas.ts）はここを見る。切り替えるのは useTableRules（atlas.ts）
import { type TableKind, nukiCells, tableKind } from "@mj/table-model";
import { type FeverScoring, readScoring } from "./fever-win";

let now: TableKind = tableKind(null);
export const tableKindNow = (): TableKind => now;
export const setTableKind = (k: TableKind): void => {
  now = k;
};

/**
 * 抜いた牌の欄の枚数（table-model の nukiCells。0 は北抜きのない卓）。北抜きのある卓は、今のプリセットも含めて全部、始めから
 * この枚数の欄に抜いた順に 1 枚ずつ並べる（Q-配信-12 の答え、オーナー 2027-01-02 07:50）。切り替えるのは useTableRules（atlas.ts）
 */
let cells = nukiCells(null);
export const nukiCellsNow = (): number => cells;
export const setNukiCells = (n: number): void => {
  cells = n;
};
/** 抜いた牌の欄を出す卓か（北抜きのある卓） */
export const nukiTable = (): boolean => cells > 0;

/** 和了の窓の点の書き方（ルールの points.scoring など）。han_linear でないルールでは、窓は今までの形のまま */
let scoring: FeverScoring = readScoring(null);
export const scoringNow = (): FeverScoring => scoring;
export const setScoring = (rules: unknown): void => {
  scoring = readScoring(rules);
};
