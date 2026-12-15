// 今描いている卓の見せ方。決めるのは table-model の tableKind（牌譜の 1 行目のルール）だけで、抜きの言葉（labels.ts）と
// 牌の一枚絵（atlas.ts）はここを見る。切り替えるのは useTableRules（atlas.ts）
import { type TableKind, tableKind } from "@mj/table-model";

let now: TableKind = tableKind(null);
export const tableKindNow = (): TableKind => now;
export const setTableKind = (k: TableKind): void => {
  now = k;
};
