// 対戦の画面のテストで使う操作：人の行動 1 つを、画面のボタンと牌で送る（GAME_UI §9.3・§9.4）
import type { Page } from "@playwright/test";
import { expect } from "./guard";

/** 落ちたときだけ、trace（操作ごとの DOM・通信・console）と画面の写しを残す（配信の e2e と同じ形。CI では成果物の test-results/ に入る） */
export const onFailure = { trace: "retain-on-failure", screenshot: "only-on-failure" } as const;

const KIND: Record<string, string> = { ankan: "kan", kakan: "kan", daiminkan: "kan", kita: "nuki" };
export const kindOf = (a: string, marks?: Readonly<Record<string, { double: boolean }>> | null) => marks?.[a] ? (marks[a].double ? "doubleReach" : "feverReach") : KIND[a.split(":")[0]!] ?? a.split(":")[0]!;

/** 選ぶモードで押す牌（順に。牌の表記とツモ牌か）。drawn が null ならどちらでもよい */
export function tilesFor(action: string): { tile: string; drawn: boolean | null }[] {
  const [h, t, flag] = action.split(":");
  if (h === "reach") return [{ tile: t!, drawn: flag === "tsumogiri" }];
  // 北抜きは kita・kita:tsumogiri、フィーバーの抜きドラは kita:<牌>・kita:<牌>:tsumogiri
  if (h === "kita") return [{ tile: t && t !== "tsumogiri" ? t : "N", drawn: action.endsWith(":tsumogiri") }];
  return t!.split(",").map((tile) => ({ tile, drawn: null }));
}

/** 選ぶモードに入っているとき、牌を 1 枚押す */
export async function pickTile(page: Page, tile: string, drawn: boolean | null = null): Promise<void> {
  const sel = (a: string) => `#table .slot[data-action="${a}"][data-enabled="1"]:not([data-state="selected"])`;
  const hand = sel(`dahai:${tile}`);
  const tsumo = sel(`dahai:${tile}:tsumogiri`);
  await page.locator(drawn === null ? `${hand}, ${tsumo}` : drawn ? tsumo : hand).first().click();
}

/** 行動を 1 つ送る（道が 2 つ以上なら選ぶモードで牌を選ぶ）。送られた行動が同じことも確かめる */
export async function perform(page: Page, action: string): Promise<void> {
  const before = await page.evaluate(() => window.__game.sent().length);
  // まとめて抜く（GAME_PROTOCOL §5.2）：nuki:all は「全抜き」、nuki:<行動>+<行動> は抜きのモードで牌を選んで「抜き」
  if (action === "nuki:all") await page.locator('#controls button[data-kind="nukiAll"]').click();
  else if (action.startsWith("nuki:")) {
    await page.locator('#controls button[data-kind="nuki"]').click();
    for (const a of action.slice(5).split("+")) for (const t of tilesFor(a)) await pickTile(page, t.tile, t.drawn);
    await page.locator("#controls button[data-over]").click();
  } else if (action.startsWith("dahai:")) await page.locator(`#table .slot[data-action="${action}"][data-enabled="1"]`).first().click();
  else {
    // 立直は、エンジンの印で「フィーバーリーチ」のボタンに分かれる
    const kind = kindOf(action, await page.evaluate(() => window.__game.feverReaches()));
    const b = page.locator(`#controls button[data-kind="${kind}"]`);
    const direct = (await b.getAttribute("data-action")) !== null;
    await b.click();
    if (!direct) {
      expect(await page.evaluate(() => window.__game.mode())).toBe(kind);
      for (const t of tilesFor(action)) await pickTile(page, t.tile, t.drawn);
      if (kind === "nuki") await page.locator("#controls button[data-over]").click();
    }
  }
  await expect.poll(() => page.evaluate(() => window.__game.sent().length)).toBe(before + 1);
  expect(await page.evaluate(() => window.__game.sent().at(-1))).toBe(action);
}

/** 対局の終わりの窓のボタン（GAME_UI §9.22：前の手牌の上の段 #end をまとめた。並びもこのとおり） */
export const END_BUTTONS = ["もう 1 局", "相手を選び直す", "牌譜を保存", "牌譜再生で開く", "タイトルへ"];

/** 最後の局の結果の窓を閉じて、対局の終わりの窓（ボタンの並び）まで進める */
export async function toGameEnd(page: Page): Promise<void> {
  await expect(page.locator("#table .result").first()).toBeVisible();
  if (await page.locator("#table [data-part=game-end]").count() === 0) await page.locator("#table .result .result-close").first().click();
  await expect(page.locator("#table [data-part=game-end]")).toBeVisible();
  await expect(page.locator("#table [data-part=game-end] .result-buttons > button")).toHaveText(END_BUTTONS);
}
