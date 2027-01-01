// 対戦の画面の写しの比べ（オーナー 2026-12-27 の案、GAME_UI §9.26）：これからの変更で対戦の画面が崩れたら CI で気づけるように。
// - 比べる所：game.html のすべての窓（中身が一番多い形。開き方は game-windows.ts の OPEN、届くかのテストと同じ）を 3 つの大きさで、
//   2D の卓（天鳳三麻・フィーバー三麻・天鳳四麻の最初の人の判断）を 3 つの大きさで、天鳳三麻の 1 局戦の結果の窓と対局の終わりの窓
// - 比べ方：配信の写しと同じく ubuntu の CI でだけ（手元の Windows は字の描き方が違う）。許す幅は playwright.config.ts の maxDiffPixelRatio
//   （0.002）。写しの PNG がまだない間は比べを飛ばす（撮り直しの CI の UPDATE_SNAPSHOTS の時は撮る）
// - 毎回同じ絵に：ページの時刻は止める（page.clock.setFixedTime：覚えた部屋の時刻・牌譜の番号。動きの時計は止めない）、版の字（#version、
//   commit ごとに変わる）は決まった字に置き換えてから隠す（mask。帯の幅も変わらない）、種と席は URL、持ち時間はなし（time=none：持ち時間の帯を出さない）、待ちと動きは 0（botdelay=0・anim=0・winanim=0）、
//   種の字は隠す（hideseed=1）。相手を選ぶ窓はモデルの一覧の確かめが終わる（「始める」が押せる）まで待つ。友人戦の窓はテストがサーバーの役（fake-room.ts）
// - 手元で同じ絵になるかを確かめる時：MJ_SHOT_DIR にフォルダを渡すと、比べの代わりに PNG をそこへ書く（2 回回してバイトで比べる）
// テストの名前には「screenshot」と印 @game-shot（CI の組 game-shots が --grep で拾う。web-snapshots.yml の -g screenshot でも撮れる）
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, hang, test } from "./guard";
import { onFailure, perform } from "./game-actions";
import { OPEN, SIZES } from "./game-windows";

test.use(onFailure);
test.beforeEach(async ({ page }, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で撮る（大きさは SIZES の 3 つ）");
  await page.clock.setFixedTime(new Date("2026-12-27T01:00:00Z"));
});

/** 写しの比べ（ubuntu の CI だけ。写しがまだなければ飛ばす：撮り直しの CI の UPDATE_SNAPSHOTS の時は撮る） */
const compare = (info: TestInfo, name: string): boolean => process.platform === "linux" && (existsSync(join(info.project.testDir, "__screenshots__", `${name}-${info.project.name}.png`)) || !!process.env.UPDATE_SNAPSHOTS);

/** 写しを比べる（手元で MJ_SHOT_DIR があれば、比べずに PNG を書く） */
async function shoot(page: Page, info: TestInfo, name: string): Promise<void> {
  // 版の字は commit ごとに中身も幅も変わる（CI は浅い取り出しなので、どの commit でも HEAD の番号になる）。隠す帯の幅が字の幅で
  // 変わらないよう、撮る前に決まった字（同じ形・同じ桁）に置き換えてから隠す（2026-12-27：帯の右の端の 2 画素の列が commit ごとに違った）。
  // 版の字そのものの確かめは game-menu.spec.ts
  await page.locator("#version").evaluate((e) => (e.textContent = "画面 0000000・エンジン 0000000"));
  const mask: Locator[] = [page.locator("#version")];
  const dir = process.env.MJ_SHOT_DIR;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${name}.png`), await page.screenshot({ animations: "disabled", caret: "hide", mask }));
    return;
  }
  if (compare(info, name)) await expect(page).toHaveScreenshot(`${name}.png`, { mask });
}

/** 窓の中身が落ち着くまで：相手を選ぶ窓はモデルの一覧の確かめが終わるまで（「始める」が押せる） */
async function settle(page: Page, id: string): Promise<void> {
  if (id === "setup") await expect(page.locator("#startBtn")).toBeEnabled();
  await page.evaluate(() => document.fonts.ready);
}

for (const [w, h] of SIZES) {
  for (const id of Object.keys(OPEN)) {
    test(`screenshot @game-shot: the window ${id} at ${w}×${h}`, async ({ page }, info) => {
      await page.setViewportSize({ width: w, height: h });
      const root = await OPEN[id]!(page, "&time=none");
      await expect(page.locator(root)).toBeVisible();
      await settle(page, id);
      await shoot(page, info, `game-window-${id}-${w}x${h}`);
    });
  }

  for (const rules of ["tenhou-sanma", "fever-sanma", "tenhou-yonma"] as const) {
    test(`screenshot @game-shot: the 2D table of ${rules} at the first decision at ${w}×${h}`, async ({ page }, info) => {
      await page.setViewportSize({ width: w, height: h });
      const length = rules === "tenhou-yonma" ? "hanchan" : "single";
      await page.goto(`/game.html?seed=0x7&seat=0&botdelay=0&anim=0&winanim=0&hideseed=1&time=none&rules=${rules}&length=${length}&autostart=1`);
      await expect.poll(() => page.evaluate(() => window.__game.choices() !== null), { timeout: hang(30_000) }).toBe(true);
      await settle(page, "table");
      await shoot(page, info, `game-table-${rules}-${w}x${h}`);
    });
  }
}

test("screenshot @game-shot: the result window and the end of a tenhou-sanma single game", async ({ page }, info) => {
  test.setTimeout(hang(180_000));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/game.html?seed=0x7&seat=0&botdelay=0&anim=0&winwait=2000&winanim=0&hideseed=1&time=none&rules=tenhou-sanma&length=single&autostart=1");
  let result = false;
  for (let i = 0; i < 2000; i++) {
    const state = await page.evaluate(() => (window.__game.over() ? "over" : window.__game.resultWindow()?.open && document.querySelector("#winOk:not([disabled])") ? "between" : window.__game.choices() ? "choices" : "wait"));
    if (state === "over") break;
    if (state === "between") {
      if (!result) {
        result = true;
        await settle(page, "result");
        await shoot(page, info, "game-result-tenhou-sanma");
      }
      await page.locator("#winOk").click();
    } else if (state === "choices") {
      const c = (await page.evaluate(() => window.__game.choices()))!;
      // ツモ切りを続ける（決まった種で、毎回同じ局になる）
      await perform(page, c.find((a) => a.endsWith(":tsumogiri")) ?? c.find((a) => a.startsWith("dahai:")) ?? c.find((a) => a === "pass") ?? c[0]!);
    } else await page.waitForTimeout(50);
  }
  expect(result).toBe(true);
  await expect(page.locator("#table [data-part=game-end]")).toBeVisible();
  await settle(page, "end");
  await shoot(page, info, "game-end-tenhou-sanma");
});

test("screenshot @game-shot: the tile settings group in use (tenhou-yonma, GAME_TILES_UI §1)", async ({ page }, info) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: [] } }));
  await page.goto("/game.html?botdelay=0&anim=0&time=none&rules=tenhou-yonma");
  await page.evaluate(() => window.__game.ready);
  await page.locator("#titleStart").click();
  await page.locator("#rulesOpen").click();
  await page.locator("#tilesGroup .fold").click();
  await page.locator("#tilesUse").click();
  await expect(page.locator("#rulesNoticeList li")).toHaveCount(3);
  await page.keyboard.press("Escape");
  await expect(page.locator("#tilesGroup .tilesNow")).toContainText("牌の設定を使っています");
  // 効果の札と色の行が見えるように、赤の 5p にドラを 2 にして、5s の金を足す
  await page.locator('#tilesGroup .tileRow[data-tile="5p"][data-color="red"] .chip input').fill("2");
  await page.locator('#tilesGroup .tileRow[data-tile="5p"][data-color="red"] .chip input').dispatchEvent("change");
  await expect(page.locator('#tilesGroup .tileRow[data-tile="5p"][data-color="red"] .chip')).toHaveAttribute("title", "ドラ ＋2");
  // 窓は変えるたびに描き直す（前の変更の後の描き直しが遅れて来ることもある）ので、4p の行が窓の上に来て止まったのを見てから撮る
  // （前は描き直しとスクロールの順で、撮るたびに位置が違った：CI 53076134275 で 23528 画素の違い）
  const top = page.locator('#tilesGroup .tileRow[data-tile="4p"][data-color="plain"]');
  await expect(async () => {
    await top.evaluate((e) => e.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(300);
    const d = await top.evaluate((e) => e.getBoundingClientRect().top - document.getElementById("rulesGroups")!.getBoundingClientRect().top);
    expect(Math.abs(d)).toBeLessThan(1);
  }).toPass();
  await settle(page, "rulesEdit");
  await shoot(page, info, "game-tiles-group-tenhou-yonma");
});

test("screenshot @game-shot: the rules panel with the tiles of this game (tenhou-yonma, GAME_TILES_UI §4)", async ({ page }, info) => {
  // 今の牌のキーから作った行（赤 5 の 3 つ）。色の絵（金など）は共通の一枚絵がまだ tiles.set の卓の色を持たないので、写しに入れない
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: [] } }));
  await page.goto("/game.html?seed=0x7&seat=0&botdelay=0&anim=0&winanim=0&hideseed=1&time=none&autostart=1&rules=tenhou-yonma");
  await expect.poll(() => page.evaluate(() => window.__game.choices() !== null), { timeout: hang(30_000) }).toBe(true);
  await page.locator("#rulesBtn").click();
  await expect(page.locator("#rulesPanelBody > section[data-group=tiles] .tile-effects-row")).toHaveCount(3);
  await settle(page, "table");
  await shoot(page, info, "game-panel-tiles-tenhou-yonma");
});

test("screenshot @game-shot: the rules panel with colored tiles of this game (tenhou-yonma with tiles.set: red and gold 5p and silver N, GAME_TILES_UI §4)", async ({ page }, info) => {
  // 色の牌の絵は、共通の一枚絵が tiles.set の色の牌を足す形（配信の cf25c641、Q-対戦-12）から。
  // 赤 5（5pr）も入れる：fluffy/ の絵の置き場を配信が直した（7050b527。前は一枚絵の作り直しごと落ちた。Q-対戦-12 の答え a）
  const kinds = [..."mps"].flatMap((x) => [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}${x}`)).concat(["E", "S", "W", "N", "P", "F", "C"]);
  const set = kinds.map((t) => ({ tile: t, color: "plain", count: t === "5p" ? 1 : 4, effects: [] as number[][] }));
  set.splice(kinds.indexOf("5p") + 1, 0, { tile: "5p", color: "red", count: 1, effects: [[1, 1]] }, { tile: "5p", color: "gold", count: 2, effects: [[1, 2]] });
  set.splice(kinds.indexOf("N") + 3, 0, { tile: "N", color: "silver", count: 1, effects: [[1, 1]] });
  set[kinds.indexOf("N") + 2]!.count = 3;
  const edits = { "tiles.red_fives.m": 0, "tiles.red_fives.p": 0, "tiles.red_fives.s": 0, "tiles.set": set };
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: [] } }));
  await page.addInitScript((e) => localStorage.setItem("game.ruleEdits", JSON.stringify({ base: "tenhou-yonma", edits: e })), edits);
  await page.goto("/game.html?seed=0x7&seat=0&botdelay=0&anim=0&winanim=0&hideseed=1&time=none&autostart=1&rules=tenhou-yonma");
  await expect.poll(() => page.evaluate(() => window.__game.choices() !== null), { timeout: hang(30_000) }).toBe(true);
  await page.locator("#rulesBtn").click();
  const rows = page.locator("#rulesPanelBody > section[data-group=tiles] .tile-effects-row");
  await expect(rows).toHaveCount(3);
  // 赤・金の 5 筒、銀の北も裏の絵でない（パネルも卓も。卓の手牌は、一枚絵を作り直した後に描き直す。前は配った時の裏のままだった：銀の北）
  await expect(rows.locator(".tile-effects-pic .tile-back")).toHaveCount(0);
  await expect(page.locator("#table .tile-back[data-tile]:not([data-tile='?'])")).toHaveCount(0);
  await settle(page, "table");
  await shoot(page, info, "game-panel-tiles-colors-tenhou-yonma");
});
