// 通算の列と、卓の真ん中の通算（GAME_UI §10.2.22）の写しの比べ（オーナー 2026-12-26：わざと変えた所なので、見た目が意図せず変わったら分かる形に）。
// 写しは配信の写しと同じく ubuntu の CI で撮って比べる（.github/workflows/web-snapshots.yml が撮る。手元の Windows では字の描き方が違うので比べない）。
// 写しの PNG がまだない間は比べを飛ばすが、字の値（通算の列・真ん中の点）はどこでも確かめる。
// テストがサーバーの役をする（fake-room.ts）：中身が一番多い成績（タブ 4・12 人・名前 16 字）と、フィーバーの部屋の 2 局目（前の対局の通算がある）
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { initSync, TableSession } from "@mj/engine/wasm";
import { createRequire } from "node:module";
import { expect, test } from "./guard";
import { onFailure } from "./game-actions";
import { fakeServer, finishedYonma, roomRules, tabOf } from "./fake-room";

test.use(onFailure);
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で撮る");
});

/** 写しの比べ（ubuntu の CI だけ。写しがまだなければ飛ばす：撮り直しの CI の UPDATE_SNAPSHOTS の時は撮る） */
const shot = (info: TestInfo, name: string): boolean => process.platform === "linux" && (existsSync(join(info.project.testDir, "__screenshots__", `${name}-${info.project.name}.png`)) || !!process.env.UPDATE_SNAPSHOTS);

async function room(page: Page, o: Parameters<typeof fakeServer>[1] = {}) {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const s = await fakeServer(page, o);
  await page.goto("/game.html?hideseed=1&anim=0&online=1");
  await page.evaluate(() => window.__game.ready);
  await page.locator("#titleOnline").click();
  await page.locator("#onName").fill("あなた");
  await page.locator("#onCreate").click();
  await expect(page.locator("#lobby")).toBeVisible();
  return s;
}

test("screenshot: the stats with the 通算 column, the most rows and the longest names, in the room and at the end of a game", async ({ page }, info) => {
  const s = await room(page);
  await expect(page.locator("#lobbyStats [role=tab]")).toHaveCount(4);
  // 通算の列は平均点の隣。値は total_score のまま（丸めない）
  await expect(page.locator("#lobbyStats thead th")).toHaveText(["名前", "対局", "1 位", "2 位", "3 位", "平均着順", "平均点", "通算", "代わり"]);
  const at = (await page.locator("#lobbyStats thead th").allTextContents()).indexOf("通算");
  await expect(page.locator(`#lobbyStats tbody tr td:nth-child(${at + 1})`)).toHaveText(Array<string>(12).fill("-1481460"));
  if (shot(info, "game-totals-room")) await expect(page.locator("#lobbyStats")).toHaveScreenshot("game-totals-room.png");
  s.ws().send(JSON.stringify({ type: "started", seat: 0, rules: roomRules("tenhou-yonma", "hanchan", { enabled: true, per_action: 5, reserve: 10 }).rules }));
  s.ws().send(JSON.stringify({ type: "update", ...finishedYonma() }));
  await expect(page.locator("#table [data-part=game-end] #endStats .stats-table tbody tr")).toHaveCount(12);
  await expect(page.locator("#endStats thead th")).toHaveText(["名前", "対局", "1 位", "2 位", "3 位", "4 位", "平均着順", "平均点", "通算", "代わり"]);
  if (shot(info, "game-totals-end")) await expect(page.locator("#endStats")).toHaveScreenshot("game-totals-end.png");
});

/** フィーバー三麻の 1 局戦を、席 0（人）と席 1（人）と席 2（AI）で、steps 回の行動まで打つ（どの席も RuleBot の手）。席 0 に見える update */
function feverUntil(steps: number): Record<string, unknown> {
  initSync({ module: readFileSync(createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
  const s = new TableSession(JSON.stringify({ rules: "fever-sanma", seed: "0x7", salt: "0".repeat(32), game_id: "totals", players: ["あなた", "友人", "AI"], engine_git: "test", length: "single", time: null }), new Uint8Array([0, 1]));
  try {
    for (let i = 0; i < steps && !s.is_over(); i++) {
      // 人の席の抜きは、ツモった牌なら選択肢の字が「:tsumogiri」付き（game-online.spec の fever の探し方と同じ）
      const people = (JSON.parse(s.humans()) as [number, string[]][]).map(([x, c]): [number, string] => {
        const a = s.rulebot(x);
        return [x, c.includes(`${a}:tsumogiri`) && a.startsWith("kita") ? `${a}:tsumogiri` : a];
      });
      const bots = (JSON.parse(s.opponents()) as [number, string[]][]).map(([x]): [number, string] => [x, s.rulebot(x)]);
      s.act(JSON.stringify([...people, ...bots]));
    }
    expect(s.is_over()).toBe(false);
    return JSON.parse(s.update(0, 0)) as Record<string, unknown>;
  } finally {
    s.free();
  }
}

test("screenshot: the center of the table in the second game of a fever room shows the totals, marked 点は通算", async ({ page }, info) => {
  // 部屋：席 0 はあなた（メンバー 0）、席 1 は友人（メンバー 1）、席 2 は AI。前の対局までの通算は 12,345 と −6,789
  const seats = [
    { seat: 0, kind: "human", member: 0, name: "あなた", connected: true, standin: false },
    { seat: 1, kind: "human", member: 1, name: "友人", connected: true, standin: false },
    { seat: 2, kind: "ai", member: null, name: null, connected: true, standin: false },
  ];
  const members = [
    { member: 0, name: "あなた", connected: true },
    { member: 1, name: "友人", connected: true },
  ];
  const row = (member: number, name: string, total: number) => ({ member, name, games: 1, ranks: [1, 0, 0], mean_rank: 1, mean_score: total, total_score: total, standin_games: 0 });
  const s = await room(page, {
    room: { members, seats, ...roomRules("fever-sanma", "single", { enabled: true, per_action: 3, reserve: 20 }), games: [] },
    tabs: [await tabOf({ base: "fever-sanma", edits: { "table.length": "single" } }, [row(0, "あなた", 12345), row(1, "友人", -6789)])],
  });
  await expect(page.locator("#lobbyStats .stats-table tbody tr")).toHaveCount(2);
  s.ws().send(JSON.stringify({ type: "started", seat: 0, rules: roomRules("fever-sanma", "single", { enabled: true, per_action: 3, reserve: 20 }).rules }));
  s.ws().send(JSON.stringify({ type: "update", ...feverUntil(15) }));
  await expect(page.locator("#table .center-total")).toHaveText("点は通算");
  // 真ん中の点：人の席は通算 ＋ 今の点、AI の席は今の点だけ
  const v = await page.evaluate(() => window.__game.view()!.seats.map((x) => x.score));
  const base = [12345, -6789, 0];
  for (const seat of [0, 1, 2]) await expect(page.locator(`#table .edge[data-seat="${seat}"] .edge-score`)).toHaveText((base[seat]! + v[seat]!).toLocaleString("ja-JP"));
  if (shot(info, "game-totals-center")) await expect(page.locator("#table .center")).toHaveScreenshot("game-totals-center.png");
});
