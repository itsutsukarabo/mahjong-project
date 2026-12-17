// 和了の窓の残りの秒（`win_wait` の left）の見方。テストが窓を何秒見ているかは、PC や CI の速さで変わるので、
// 秒の値そのものは決めず、並びの決まり（GAME_PROTOCOL §5.8）だけを見る
import { expect } from "./guard";

/** 窓ごとに：始めは full、同じ秒は 2 度来ずに減る一方、0 は終わりに 1 度だけ */
export function expectWindows(lefts: readonly number[], windows: number, full: number): void {
  const all: number[][] = [];
  let open = false;
  for (const l of lefts) {
    if (!open) all.push([]);
    all.at(-1)!.push(l);
    open = l !== 0;
  }
  const text = JSON.stringify(all);
  expect(all.length, text).toBe(windows);
  for (const w of all) {
    expect([w[0], w.at(-1)], text).toEqual([full, 0]);
    expect(w.every((l, i) => i === 0 || l < w[i - 1]!), text).toBe(true);
  }
}
