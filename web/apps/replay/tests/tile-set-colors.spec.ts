// 牌の設定の卓（tiles.set）の色の牌が、卓の手牌・河と牌の効果の一覧で裏の絵にならず、色の絵で出る（オーナー 2027-01-01 12:25 の頼み、
// REPLAY_TILES_UI の R-5）。直す前（useTableRules が色の牌を一枚絵に入れない形）では、色の牌が「?」（裏）のマスで描かれて落ちる。
// 今のプリセットの写しが変わらないことは、fixed.spec・stream・game-shots の写しの確かめが見る。見本のページ fixed.html を使う（pc だけ）
import { expect, test } from "@playwright/test";

const SET = [
  { tile: "5p", color: "plain", count: 2, effects: [] },
  { tile: "5p", color: "gold", count: 2, effects: [[1, 1], [2, 2]] },
  { tile: "N", color: "silver", count: 1, effects: [[2, 1]] },
  { tile: "7s", color: "rainbow", count: 1, effects: [[7, 0]] },
  { tile: "E", color: "red", count: 1, effects: [[1, 2]] },
  { tile: "P", color: "pocchi", count: 1, effects: [[8, 0]] },
];
const COLORED = ["5pg", "Nv", "7sn", "Er", "Pp"];

test.beforeEach(({}, info) => test.skip(info.project.name !== "pc", "pc の窓だけ"));

test("the coloured tiles of a tiles.set table are drawn with their pictures, not the back, in the hand, the river and the effect list", async ({ page }) => {
  await page.goto("/fixed.html");
  await page.waitForSelector("body[data-ready]");
  await page.evaluate(async ({ set, colored }) => {
    await window.__fixed.rules({ tiles: { set } });
    const v = structuredClone(window.__fixed.view());
    const me = v.seats.find((s) => s.name === "あなた")!;
    me.hand = [...colored, ...me.hand.slice(colored.length)];
    me.river = colored.map((pai) => ({ pai, tsumogiri: false, riichi: false, called: false, ron: false }));
    window.__fixed.set(v);
    const host = document.createElement("div");
    host.id = "effectsHost";
    document.body.append(host);
    window.__fixed.effects(host, { tiles: { set } });
  }, { set: SET, colored: COLORED });
  for (const t of COLORED) {
    const onTable = page.locator(`#screen .tile[data-tile="${t}"]`);
    expect(await onTable.count(), t).toBeGreaterThanOrEqual(2);
    for (const e of await onTable.all()) await expect(e, t).not.toHaveClass(/tile-back/);
  }
  const rows = page.locator("#effectsHost .tile-effects-row");
  await expect(rows).toHaveCount(SET.length - 1);
  for (const e of await page.locator("#effectsHost .tile-effects-pic .tile").all()) await expect(e).not.toHaveClass(/tile-back/);
  await expect(page.locator("#effectsHost .tile-effects-name")).toHaveText(["金5筒", "銀北", "虹7索", "赤東", "白ポッチ"]);
});
