// 1 人の対局の結果の窓の知らせ（GAME_PROTOCOL §5.8、オーナー 2026-12-19）：窓ごとに、演出の間の 1 つと演出の後の 1 つ（open）だけ。残りの秒は来ない
import { expect } from "@playwright/test";

export function expectWindows(waits: readonly { event_idx: number; left: number | null; ok: boolean; open?: boolean }[], windows: number): void {
  const text = JSON.stringify(waits);
  expect(waits.length, text).toBe(2 * windows);
  for (let i = 0; i < waits.length; i += 2) {
    const [a, b] = [waits[i]!, waits[i + 1]!];
    expect([a.event_idx, a.ok, a.left, a.open === true], text).toEqual([b.event_idx, true, null, false]);
    expect([b.left, b.open], text).toEqual([null, true]);
  }
}
