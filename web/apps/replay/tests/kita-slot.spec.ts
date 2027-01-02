// 抜いた牌の置き場（REPLAY_UI §3.1.1、Q-配信-12 の答え、オーナー 2027-01-02 07:50）：北抜きのある卓は全部、始めから「その卓で抜ける牌の
// 一番多い数」の欄を取っておき、抜いた順に 1 枚ずつ並べる。天鳳三麻の牌譜（public/fixtures/rulebot.mjlog.jsonl）の 5 局目（kyoku_idx 4）で、
// 席 0 が北を 3 回抜く（event_idx 4・6・8）。前の形（最後の 1 枚と「×枚数」）は 1 枚しか描かなかった
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const SANMA = readFileSync(join(here, "..", "public", "fixtures", "rulebot.mjlog.jsonl"), "utf8");
const KITA = readFileSync(join(here, "tile-set", "tenhou-yonma-kita-set.mjlog.jsonl"), "utf8");
type Row = { type: string; kyoku_idx?: number; event_idx?: number; actor?: number; pai?: string };
const rows = (text: string) => text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Row);

async function open(page: Page, body: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("**/kita-slot-sample.mjlog.jsonl", (r) => r.fulfill({ body, contentType: "application/json" }));
  await page.goto("/?log=kita-slot-sample.mjlog.jsonl&kyoku=0&event=0&anim=0");
  await page.evaluate(() => window.__replay.ready);
  await expect(page.locator("#error")).toHaveText("");
  return errors;
}

/** 席の抜いた牌（置き場の牌の data-key は k:<席>:<順>）と、その欄のマスの数 */
const slotOf = (page: Page, seat: number) =>
  page.evaluate((seat) => {
    const tiles = [...document.querySelectorAll<HTMLElement>(`#table [data-key^="k:${seat}:"]`)].sort((a, b) => Number(a.dataset.key!.split(":")[2]) - Number(b.dataset.key!.split(":")[2]));
    const grid = tiles[0]?.closest<HTMLElement>('[data-part="nuki"]');
    return { tiles: tiles.map((t) => t.dataset.tile ?? "?"), cells: grid ? grid.querySelectorAll(".nuki-cell").length : null };
  }, seat);

test("tenhou sanma: every pulled north is shown in order, in a box of 4 cells kept from the start of the hand", async ({ page }) => {
  const pulls = rows(SANMA).filter((e) => e.type === "kita" && e.kyoku_idx === 4 && e.actor === 0);
  expect(pulls.map((e) => e.event_idx)).toEqual([4, 6, 8]);
  const errors = await open(page, SANMA);
  // 抜く前から 4 マスの欄がある（空のマスだけ）
  await page.evaluate(() => window.__replay.goto(4, 0));
  expect(await page.locator("#table .nuki").count()).toBeGreaterThan(0);
  expect(await page.locator("#table .nuki").first().locator(".nuki-cell").count()).toBe(4);
  const got = [];
  for (const e of pulls) {
    await page.evaluate((e) => window.__replay.goto(4, e), e.event_idx!);
    got.push(await slotOf(page, 0));
  }
  expect(got).toEqual([
    { tiles: ["N"], cells: 4 },
    { tiles: ["N", "N"], cells: 4 },
    { tiles: ["N", "N", "N"], cells: 4 },
  ]);
  expect(errors).toEqual([]);
});

// 局の始めから終わりまで、盤の寸法と名前の札の置き所が動かない（北を抜いても。Q-配信-12 の答えの ②）
for (const [name, body, kyoku] of [["tenhou sanma", SANMA, 4], ["the tiles.set sample with kita", KITA, 8]] as const)
  test(`${name}: the board and the name plates do not move while norths are pulled through a hand`, async ({ page }) => {
    const at = rows(body).filter((e) => e.type === "kita" && e.kyoku_idx === kyoku).map((e) => e.event_idx!);
    expect(at.length).toBeGreaterThan(1);
    const errors = await open(page, body);
    const boxes = async () =>
      page.evaluate(() => {
        const r = (e: Element) => {
          const b = e.getBoundingClientRect();
          return [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 10) / 10).join(",");
        };
        return [...document.querySelectorAll('#table [data-part="board"], #table .plate')].map(r);
      });
    await page.evaluate((k) => window.__replay.goto(k, 0), kyoku);
    const first = await boxes();
    expect(first.length).toBeGreaterThan(1);
    for (const e of at) {
      await page.evaluate(([k, e]) => window.__replay.goto(k, e), [kyoku, e] as const);
      expect(await boxes(), `event ${e}`).toEqual(first);
    }
    expect(errors).toEqual([]);
  });
