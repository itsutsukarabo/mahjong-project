// 対戦モードの半荘（東南戦、天鳳三麻のプリセット。GAME_UI §7.3・GAME_PROTOCOL §2）。
// 種と人の席を固定した半荘（tests/game-scenarios.json の hanchan_west：game.rs のテストが作る。人は RuleBot と同じに打つ。
// 西入〔延長戦〕・連荘〔本場が 1 以上の局〕・荒牌流局がそろう）を、画面の操作で最後まで打つ。
// 局の間：その局の結果の窓（点数の移動・今の点数）と「次の局へ」で止まり、押すまで次の局へ進まない。
// 半荘の終わり：局の結果の窓を閉じると、順位・点数・精算（ウマ・オカを含む）の窓。値は牌譜の game_end のまま（画面で計算しない）。
// 牌譜の保存・牌譜再生で開く。Worker の中の RuleBot 同士の半荘 50 回。PC の横画面だけ
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";

interface Scenario {
  name: string;
  seed: string;
  seat: number;
  actions: string[];
}
const here = dirname(fileURLToPath(import.meta.url));
const S = (JSON.parse(readFileSync(join(here, "game-scenarios.json"), "utf8")) as Scenario[]).find((x) => x.name === "hanchan_west")!;
type Line = Record<string, unknown> & { type: string };

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
});

const signed = (v: number) => (v > 0 ? `+${v.toLocaleString("ja-JP")}` : v.toLocaleString("ja-JP"));

async function perform(page: Page, action: string): Promise<void> {
  const before = await page.evaluate(() => window.__game.sent().length);
  const slot = (a: string) => page.locator(`#table .slot[data-action="${a}"][data-enabled="1"]`).first();
  if (action.startsWith("dahai:")) await slot(action).click();
  else if (action.startsWith("reach:")) {
    await page.locator('#controls button[data-mode="reach"]').click();
    await slot(`dahai:${action.slice("reach:".length)}`).click();
  } else if (action === "kita" || action === "kita:tsumogiri") {
    const both = page.locator('#controls button[data-mode="kita"]');
    if ((await both.count()) > 0) {
      await both.click();
      await slot(action === "kita" ? "dahai:N" : "dahai:N:tsumogiri").click();
    } else await page.locator(`#controls button[data-action="${action}"]`).click();
  } else await page.locator(`#controls button[data-action="${action}"]`).click();
  await expect.poll(() => page.evaluate(() => window.__game.sent().length)).toBe(before + 1);
}

/** 人の手番・局の間・終局のどれかになるまで待つ */
async function next(page: Page): Promise<"choices" | "between" | "over"> {
  let r: "choices" | "between" | "over" | null = null;
  await expect
    .poll(
      async () => {
        r = await page.evaluate(() => (window.__game.over() ? "over" : window.__game.waitingNext() !== null ? "between" : window.__game.choices() ? "choices" : null));
        return r;
      },
      { timeout: 30_000 },
    )
    .not.toBeNull();
  return r!;
}

test("play a whole hanchan with RuleBots: results between kyoku, renchan, an exhaustive draw, the west round, the final standings, and saving the log", async ({ page, context }, info) => {
  test.setTimeout(300_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(`/game.html?seed=${S.seed}&seat=${S.seat}&botdelay=0&anim=0&hideseed=1&length=hanchan&autostart=1`);
  await page.evaluate(() => window.__game.ready);
  expect(await page.evaluate(() => window.__game.config()!.length)).toBe("hanchan");
  let i = 0;
  const rounds: string[] = [];
  let betweens = 0;
  let drawShot = false;
  for (;;) {
    const state = await next(page);
    if (state === "over") break;
    if (state === "between") {
      // 局の間：結果の窓（点数の移動・今の点数）と「次の局へ」。押すまで次の局は始まらない
      const k = await page.evaluate(() => window.__game.waitingNext()!);
      const result = page.locator("#table .result");
      await expect(result).toBeVisible();
      await expect(result.locator("[data-part=deltas] .delta-row")).toHaveCount(3);
      const ends = (await page.evaluate(() => window.__game.lines())) as Line[];
      const end = ends.find((l) => l.kyoku_idx === k && (l.type === "hora" || l.type === "ryukyoku"))! as unknown as { scores: number[] };
      // 今の点数は牌譜の値のまま
      for (let s = 0; s < 3; s++) await expect(result.locator(`[data-part=deltas] .delta-row[data-seat="${s}"] .delta-after`)).toHaveText(end.scores[s]!.toLocaleString("ja-JP"));
      await expect(page.locator("#nextKyoku")).toHaveText("次の局へ");
      expect(await page.evaluate(() => window.__game.choices())).toBeNull();
      rounds.push((await page.locator("#round").textContent())!);
      if (betweens === 0) await page.screenshot({ path: info.outputPath("hanchan-between.png") });
      const kind = await result.getAttribute("data-kind");
      if (kind === "ryukyoku" && !drawShot) {
        await page.screenshot({ path: info.outputPath("hanchan-draw.png") });
        drawShot = true;
      }
      betweens++;
      await page.locator("#nextKyoku").click();
      await expect.poll(() => page.evaluate(() => window.__game.waitingNext())).toBeNull();
      continue;
    }
    await perform(page, S.actions[i]!);
    i++;
  }
  expect(i).toBe(S.actions.length);
  const lines = (await page.evaluate(() => window.__game.lines())) as Line[];
  const starts = lines.filter((l) => l.type === "kyoku_start") as (Line & { bakaze: string; honba: number })[];
  // 局の間は、最後の局を除いた局の数だけ
  expect(betweens).toBe(starts.length - 1);
  // 連荘（本場が 1 以上の局）・荒牌流局・西入（延長戦）が起きた
  expect(starts.some((s) => s.honba >= 1)).toBe(true);
  expect(lines.some((l) => l.type === "ryukyoku" && l.reason === "exhaustive")).toBe(true);
  expect(starts.some((s) => s.bakaze === "W")).toBe(true);
  expect(rounds.some((r) => r.startsWith("西"))).toBe(true);
  expect(rounds.some((r) => r.includes("本場"))).toBe(true);
  expect(drawShot).toBe(true);
  // 半荘の終わり：最後の局の結果の窓を閉じると、順位・点数・精算の窓（牌譜の game_end のまま）
  await expect(page.locator("#table .result").first()).toBeVisible();
  await page.locator("#table .result-close").first().click();
  const fin = page.locator("#table [data-part=game-end]");
  await expect(fin).toBeVisible();
  const ge = lines.find((l) => l.type === "game_end") as unknown as { scores: number[]; ranks: number[]; settlement: number[] };
  for (let s = 0; s < 3; s++) {
    const row = fin.locator(`.final-row[data-seat="${s}"]`);
    await expect(row.locator(".final-rank")).toHaveText(new RegExp(`^${ge.ranks[s]}位`));
    await expect(row.locator(".final-score")).toHaveText(ge.scores[s]!.toLocaleString("ja-JP"));
    await expect(row.locator(".delta")).toHaveText(signed(ge.settlement[s]!));
  }
  await expect(page.locator("#end")).toBeVisible();
  await page.screenshot({ path: info.outputPath("hanchan-final.png") });
  // 牌譜を保存：全情報版の半荘（局の数・終わり）
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#save").click()]);
  const saved = readFileSync((await download.path())!, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Line & { rules?: { table: { length: string } } });
  expect(saved[0]!.rules!.table.length).toBe("hanchan");
  expect(saved.filter((l) => l.type === "kyoku_start")).toHaveLength(starts.length);
  expect(saved.at(-1)).toMatchObject({ type: "game_end", scores: ge.scores, ranks: ge.ranks, settlement: ge.settlement });
  // 牌譜再生で開く：局が全部そろう
  const [replay] = await Promise.all([context.waitForEvent("page"), page.locator("#openReplay").click()]);
  await replay.waitForLoadState();
  await replay.evaluate(() => window.__replay.ready);
  await expect(replay.locator("#kyoku option")).toHaveCount(starts.length);
  await replay.close();
  expect(errors).toEqual([]);
});

test("RuleBot against RuleBot for 50 hanchan games inside the worker: never stuck, no exceptions", async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto("/game.html?botdelay=0&anim=0");
  await page.evaluate(() => window.__game.ready);
  const r = await page.evaluate(() => window.__game.selfplay(50, 3000, undefined, "hanchan"));
  // ends・wins は最後の局の終わり方（局ごとではない）
  console.log(`hanchan selfplay: ${JSON.stringify(r)}`);
  expect(r.errors).toEqual([]);
  expect(r.games).toBe(50);
});
