// 局を進める側（Worker）の時計を、テストが進める（GAME_UI §8.5、@mj/engine の manual-clock.ts）。画面は URL に testclock=1 を付けて開く。
// 実時間では進まないので、PC がどれだけ忙しくても、待ち・持ち時間・和了の窓は決まった所でだけ進む。相手が RuleBot の対局だけで使う
// （モデルの推論は時計の外で進むので、進めた後に済んでいるとは限らない）
import type { Page } from "@playwright/test";

/** ms だけ進めるか、次に起きる所まで。戻った時には、その間に送られたものは全部画面に届いている */
export const advance = (page: Page, by: number | "next") => page.evaluate((x) => window.__game.testClock(x), by);

/** 人が聞かれて選択肢が出るか、対局が終わるまで、待ちを 1 つずつ飛ばす。聞かれた時刻から先へは進めない */
export async function toAsked(page: Page, each: (now: number) => Promise<void> = async () => {}): Promise<void> {
  for (;;) {
    const r = await advance(page, "next");
    await each(r.now);
    if (r.asked || (await page.evaluate(() => window.__game.over()))) break;
  }
  await page.waitForFunction(() => window.__game.over() || window.__game.choices() !== null);
}
