// 対戦の画面のテストの、待つ上限（GAME_UI §8.5）。**上限は止まったときの番だけ**で、速さを確かめるものではない。
// 手元では、テストは低い優先度で学習やほかのセッションの検査と並んで回るので、プロセスが何秒も進まないことがある
// （2026-12-17 の実測：ふだん 0.01 秒の page.evaluate が最長 16.5 秒。Playwright の既定の 5 秒で、正しい画面が落ちていた）。
// そのため手元では上限を 5 倍にする。CI ではそのまま（本当に止まったときに、早く分かるように）
import { test as base, expect as baseExpect } from "@playwright/test";

/** 待つ上限（ミリ秒）。書く値は CI での上限 */
export const hang = (ms: number): number => (process.env.CI ? ms : ms * 5);

/** 値が変わるのを待つ expect（toHaveText・poll など）の上限。既定の 5 秒は短すぎる */
export const expect = baseExpect.configure({ timeout: hang(15_000) });

/** テストの中で test.setTimeout を書かないときの上限（設定の timeout）にも hang を掛ける */
export const test = base.extend<{ hangLimit: void }>({
  hangLimit: [
    async ({}, use, info) => {
      info.setTimeout(hang(info.timeout));
      await use();
    },
    { auto: true },
  ],
});
