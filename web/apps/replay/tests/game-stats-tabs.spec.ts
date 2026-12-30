// 通算成績のタブ（GAME_RULES_EDIT §6.1・§6.2、GAME_PROTOCOL 第30版の stats、S1-h の B1・C1・D1。オーナー 2026-12-30）：
// 基本のままのルールは今の名前、基本から変えたルールは「3麻①」（部屋の中で初めて打った順）。見出しの下に基本から変えた項目（パネルと同じ短い言葉・長い文）。
// 祝儀のあるタブだけ祝儀の列（枚数、分からない人は「—」）。テストがサーバーの役をする（fake-room.ts）
import type { Page } from "@playwright/test";
import { fakeServer, tabOf } from "./fake-room";
import { onFailure } from "./game-actions";
import { expect, test } from "./guard";

test.use(onFailure);
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で見る（スマホの形は待機部屋の写しが見る）");
});

const row = (member: number, name: string) => ({ member, name, games: 2, ranks: [1, 1, 0], mean_rank: 1.5, mean_score: 100, total_score: 200, standin_games: 0 });
const ROWS = [row(0, "あなた"), row(1, "友人")];

async function lobby(page: Page) {
  // 初めて打った順：基本のまま（半荘）→ 祝儀あり → 持ち点を変えた三麻 → 持ち点を変えた四麻 → 基本のまま（1 局戦）→ フィーバー三麻
  const tabs = [
    await tabOf({ base: "tenhou-sanma", edits: { "table.length": "hanchan" } }, ROWS),
    await tabOf({ base: "tenhou-sanma", edits: { "table.length": "single", "chips.enabled": true, "chips.values.aka": 2 } }, ROWS, (r) => (r.member === 0 ? 7 : null)),
    await tabOf({ base: "tenhou-sanma", edits: { "table.length": "single", "points.starting": 30000 } }, ROWS),
    await tabOf({ base: "tenhou-yonma", edits: { "table.length": "hanchan", "points.starting": 30000 } }, ROWS.map((r) => ({ ...r, ranks: [1, 1, 0, 0] }))),
    await tabOf({ base: "tenhou-sanma", edits: { "table.length": "single" } }, ROWS),
    await tabOf({ base: "fever-sanma", edits: {} }, ROWS),
  ];
  await page.setViewportSize({ width: 1920, height: 1080 });
  await fakeServer(page, { tabs });
  await page.goto("/game.html?hideseed=1&anim=0&online=1");
  await page.evaluate(() => window.__game.ready);
  await page.locator("#titleOnline").click();
  await page.locator("#onName").fill("あなた");
  await page.locator("#onCreate").click();
  await expect(page.locator("#lobby")).toBeVisible();
  return tabs;
}

test("tab names: the preset rules keep their names, the changed rules are 3麻① 3麻② 4麻① in the order first played", async ({ page }) => {
  await lobby(page);
  await expect(page.locator("#lobbyStats [role=tab]")).toHaveText(["天鳳三麻・半荘", "3麻①", "3麻②", "4麻①", "天鳳三麻・1 局戦", "フィーバー三麻・1 局戦"]);
  // タブのルールの窓を読む間に、局を進める側の誤りが画面に出ない（web-snapshots 52795685600 の game-totals-room で
  // 「fever-sanma has no detailed settings」が出た：フィーバー三麻に変えた値を読ませていた）
  await page.locator("#lobbyStats [role=tab]").last().click();
  await expect(page.locator("#error")).toHaveText("");
  expect(await page.locator("#lobbyStats .stats-diff li").count()).toBe(0);
});

test("under a changed tab: the items changed from the base as name：value with the panel's short words and the long text on hover; no time; the preset tab has none", async ({ page }) => {
  await lobby(page);
  const stats = page.locator("#lobbyStats");
  await expect(stats.locator(".stats-diff")).toHaveCount(0);
  await stats.locator("[role=tab]", { hasText: "3麻②" }).click();
  // 天鳳三麻の基本は半荘なので、1 局戦も違いに出る（「3麻②」の名前には長さが出ないため）
  await expect(stats.locator(".stats-diff li")).toHaveText(["対局の長さ：1局戦", "配給原点：30000 点"]);
  await stats.locator("[role=tab]", { hasText: "3麻①" }).click();
  const items = stats.locator(".stats-diff li");
  await expect(items).toHaveCount(3);
  expect(await items.evaluateAll((es) => es.map((e) => (e as HTMLElement).dataset.key))).toEqual(["table.length", "chips.enabled", "chips.values.aka"]);
  // 言葉はパネル（S1-g）と同じ：エンジンの view の値と、短い言葉の表
  const want = await page.evaluate(async () => {
    const v = (await window.__game.rulesViewOf("tenhou-sanma", { "table.length": "single", "chips.enabled": true, "chips.values.aka": 2 }))!;
    const it = v.groups.flatMap((g) => g.items).find((x) => x.key === "chips.enabled")!;
    return { title: it.title, kind: it.kind };
  });
  const k = want.kind as { type: "bool"; on: string; on_short?: string };
  const enabled = items.nth(1);
  await expect(enabled).toHaveText(`${want.title}：${k.on_short ?? k.on}`);
  if (k.on_short && k.on_short !== k.on) await expect(enabled.locator("span")).toHaveAttribute("title", k.on);
  // 長さの短い言葉（1局戦）と長い文
  await expect(items.first().locator("span")).toHaveText("1局戦");
  await stats.locator("[role=tab]", { hasText: "天鳳三麻・1 局戦" }).click();
  await expect(stats.locator(".stats-diff")).toHaveCount(0);
});

test("the chips column only on a tab with chips: the count, or — when it is not known", async ({ page }) => {
  await lobby(page);
  const stats = page.locator("#lobbyStats");
  await expect(stats.locator("thead th")).not.toContainText(["祝儀"]);
  await stats.locator("[role=tab]", { hasText: "3麻①" }).click();
  await expect(stats.locator("thead th")).toHaveText(["名前", "対局", "1 位", "2 位", "3 位", "平均着順", "平均点", "通算", "祝儀", "代わり"]);
  const at = (await stats.locator("thead th").allTextContents()).indexOf("祝儀");
  await expect(stats.locator(`tbody tr td:nth-child(${at + 1})`)).toHaveText(["7", "—"]);
  await stats.locator("[role=tab]", { hasText: "3麻②" }).click();
  await expect(stats.locator("thead th")).toHaveText(["名前", "対局", "1 位", "2 位", "3 位", "平均着順", "平均点", "通算", "代わり"]);
});
