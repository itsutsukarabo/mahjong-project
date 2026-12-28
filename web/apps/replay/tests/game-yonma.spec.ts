// 対戦モードの天鳳四麻（天鳳の段位戦 4 人打ち・東南戦、`rules/tenhou-yonma.toml`。YONMA_PLAN、GAME_UI §10.5・GAME_PROTOCOL §2）。
// 席の数・チーのキー・北抜きのボタンは、ルールの値（mj-wasm の rules_shape・牌譜の game_start.rules）で決まる：
// - 相手を選ぶ窓：天鳳四麻は半荘だけ（長さの欄は選べない）、相手の行に「対面」が増える（三麻は下家・上家のまま）
// - 卓：4 人の札と河、北抜きのボタンはない、設定の窓のキーの一覧に「チー」が出る
// - 人の選択肢にチーが出て、選ぶと牌譜にチーが残る。局の結果の窓は 4 人の点数の行、終局の窓は 4 行（順位・点数・精算は牌譜の game_end のまま）
// - Worker の中の RuleBot 同士の四麻の半荘（止まらない・例外が出ない）
// PC の横画面だけ
import type { Page } from "@playwright/test";
import { expect, test, hang } from "./guard";
import { onFailure, perform } from "./game-actions";

test.use(onFailure);
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
});

type Line = Record<string, unknown> & { type: string };
const signed = (v: number) => (v > 0 ? `+${v.toLocaleString("ja-JP")}` : v.toLocaleString("ja-JP"));

/** 人の手番・局を終える結果の窓（OK を押せる）・終局のどれかになるまで待つ */
async function next(page: Page): Promise<"choices" | "between" | "over"> {
  let r: "choices" | "between" | "over" | null = null;
  await expect
    .poll(
      async () => {
        r = await page.evaluate(() => (window.__game.resultWindow()?.open && document.querySelector("#winOk:not([disabled])") ? "between" : window.__game.over() ? "over" : window.__game.choices() ? "choices" : null));
        return r;
      },
      { timeout: hang(30_000) },
    )
    .not.toBeNull();
  return r!;
}

test("the setup window: two quick changes of the rules ask the engine twice at once, and each answer goes to its own question (the time is the one of the rules now: none for tenhou-sanma)", async ({ page }) => {
  await page.goto("/game.html");
  await page.evaluate(() => window.__game.ready);
  await page.evaluate(() => (document.querySelector("#setup") as HTMLElement).hidden = false);
  // フィーバー三麻 → 天鳳三麻を同じ一瞬に（返事を待たずに 2 つ聞く）。重い時に人が続けて替えたのと同じ（2026-12-26、game-yonma.spec の落ち）
  await page.evaluate(() => {
    const e = document.querySelector<HTMLSelectElement>("#rules")!;
    for (const x of ["fever-sanma", "tenhou-sanma"]) {
      e.value = x;
      e.dispatchEvent(new Event("change"));
    }
  });
  // 直す前は、両方の問い合わせが先に着いたフィーバー三麻の返事を受け、天鳳三麻の窓にフィーバー三麻の持ち時間が出た
  await expect(page.locator("#timeNow")).toHaveText("なし");
  await page.waitForTimeout(1_000);
  await expect(page.locator("#timeNow")).toHaveText("なし");
  await expect(page.locator("#length")).toBeEnabled();
});

test("the setup window: tenhou-yonma is hanchan only and adds the opposite seat; the sanma rules keep their rows", async ({ page }) => {
  await page.goto("/game.html");
  await page.evaluate(() => window.__game.ready);
  await page.evaluate(() => (document.querySelector("#setup") as HTMLElement).hidden = false);
  const pick = (v: string) =>
    page.evaluate((x) => {
      const e = document.querySelector<HTMLSelectElement>("#rules")!;
      e.value = x;
      e.dispatchEvent(new Event("change"));
    }, v);
  await pick("tenhou-yonma");
  await expect(page.locator("#length")).toBeDisabled();
  await expect(page.locator("#length")).toHaveAttribute("title", "天鳳四麻は半荘だけです");
  await expect(page.locator("#oppRow3")).toBeVisible();
  await expect(page.locator("#modelsNote")).toContainText("天鳳四麻の AI はまだ学習していません");
  await expect(page.locator("#timeNow")).toHaveText("なし");
  for (const r of ["tenhou-sanma", "fever-sanma"]) {
    await pick(r);
    await expect(page.locator("#oppRow3")).toBeHidden();
    await expect(page.locator("#oppRow1")).toBeVisible();
    await expect(page.locator("#oppRow2")).toBeVisible();
  }
  await expect(page.locator("#length")).toHaveAttribute("title", "フィーバー三麻は 1 局戦だけです");
  await pick("tenhou-sanma");
  await expect(page.locator("#length")).toBeEnabled();
  await expect(page.locator("#timeNow")).toHaveText("なし");
  // 設定の窓のキーの一覧：「チー」は選んでいるルールにチーがあるときだけ（GAME_UI 1014 行）
  const keyNames = async () => {
    await page.evaluate(() => document.querySelector<HTMLElement>("#titlePrefs")!.click());
    const names = await page.locator("#keyList .krow > span:first-child").allTextContents();
    await page.locator("#prefsClose").click();
    return names;
  };
  expect(await keyNames()).not.toContain("チー");
  await pick("tenhou-yonma");
  await expect(page.locator("#oppRow3")).toBeVisible();
  expect(await keyNames()).toContain("チー");
});

test("the setup window: a rule with one length shows that length in the field, and a rule with a choice gets back the length chosen before (owner 2026-12-27)", async ({ page }) => {
  await page.goto("/game.html");
  await page.evaluate(() => window.__game.ready);
  await page.evaluate(() => (document.querySelector("#setup") as HTMLElement).hidden = false);
  const set = (id: string, v: string) =>
    page.evaluate(([i, x]) => {
      const e = document.querySelector<HTMLSelectElement>(`#${i}`)!;
      e.value = x!;
      e.dispatchEvent(new Event("change"));
    }, [id, v]);
  const field = () => page.locator("#length option:checked");
  // 1 局戦を選んだ後に天鳳四麻（半荘だけ）：欄は「半荘」。直す前は「1 局戦」のまま残った
  await set("rules", "tenhou-sanma");
  await set("length", "single");
  await set("rules", "tenhou-yonma");
  await expect(page.locator("#length")).toBeDisabled();
  await expect(field()).toHaveText("半荘（東南戦）");
  await set("rules", "tenhou-sanma");
  await expect(page.locator("#length")).toBeEnabled();
  await expect(field()).toHaveText("1 局戦");
  // 半荘を選んだ後にフィーバー三麻（1 局戦だけ）：欄は「1 局戦」。天鳳三麻に戻すと半荘が戻る
  await set("length", "hanchan");
  await set("rules", "fever-sanma");
  await expect(page.locator("#length")).toBeDisabled();
  await expect(field()).toHaveText("1 局戦");
  await set("rules", "tenhou-sanma");
  await expect(page.locator("#length")).toBeEnabled();
  await expect(field()).toHaveText("半荘（東南戦）");
  // 天鳳四麻 → フィーバー三麻（どちらも長さは 1 つ）→ 天鳳三麻でも、選んであった半荘のまま
  await set("rules", "tenhou-yonma");
  await expect(field()).toHaveText("半荘（東南戦）");
  await set("rules", "fever-sanma");
  await expect(field()).toHaveText("1 局戦");
  await set("rules", "tenhou-sanma");
  await expect(field()).toHaveText("半荘（東南戦）");
  // 覚えるのも選んだ長さ：フィーバー三麻で始めても、覚えた長さは半荘のまま（前と同じ）
  await set("rules", "fever-sanma");
  await page.locator("#startBtn").click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("game.length"))).toBe("hanchan");
});

test("play a tenhou-yonma hanchan on the screen: four seats, chi offered and taken, no north button, four rows in the results and the final standings", async ({ page }, info) => {
  test.setTimeout(hang(300_000));
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto("/game.html?seed=0x7&seat=1&botdelay=0&anim=0&winwait=2000&winanim=0&hideseed=1&rules=tenhou-yonma&length=hanchan&autostart=1");
  await page.evaluate(() => window.__game.ready);
  await expect.poll(() => page.evaluate(() => window.__game.config()?.rules)).toEqual({ base: "tenhou-yonma", edits: {} });
  expect(await page.evaluate(() => [window.__game.config()!.length, window.__game.config()!.players.length])).toEqual(["hanchan", 4]);
  // 相手の行は下家・対面・上家
  await expect(page.locator("#opponents")).toHaveText("下家 RuleBot・対面 RuleBot・上家 RuleBot");
  let chi = 0;
  let betweens = 0;
  let shot = false;
  for (let guard = 0; ; guard++) {
    expect(guard).toBeLessThan(3000);
    const state = await next(page);
    if (state === "over") break;
    if (state === "between") {
      const result = page.locator("#table .result");
      await expect(result).toBeVisible();
      await expect(result.locator("[data-part=deltas] .delta-row")).toHaveCount(4);
      if (!betweens) await page.screenshot({ path: info.outputPath("yonma-between.png") });
      betweens++;
      const w = (await page.evaluate(() => window.__game.resultWindow()))!;
      await page.locator("#winOk").click();
      await expect.poll(() => page.evaluate((at) => { const r = window.__game.resultWindow(); return r?.kyoku_idx === at.kyoku_idx && r.event_idx === at.event_idx; }, w)).toBe(false);
      continue;
    }
    if (!shot) {
      // 4 人の札、北抜きのボタンはない
      await expect(page.locator("#table .plate")).toHaveCount(4);
      await expect(page.locator("#autoNuki")).toBeHidden();
      await expect(page.locator("#autoWin")).toBeVisible();
      await page.screenshot({ path: info.outputPath("yonma-table.png") });
      shot = true;
    }
    const ch = (await page.evaluate(() => window.__game.choices()))!;
    // チーは 3 回まで選ぶ（ほかはツモ切り・見送り。和了・立直・ポン・カンは選ばない）
    const take = chi < 3 ? ch.find((c) => c.startsWith("chi:")) : undefined;
    if (take) chi++;
    const a = take ?? ch.find((c) => c.startsWith("dahai:") && c.endsWith(":tsumogiri")) ?? ch.find((c) => c === "pass") ?? ch.find((c) => c.startsWith("dahai:"))!;
    await perform(page, a);
  }
  const lines = (await page.evaluate(() => window.__game.lines())) as Line[];
  const seat = await page.evaluate(() => window.__game.config()!.human_seat);
  expect(chi).toBeGreaterThan(0);
  expect(lines.filter((l) => l.type === "chi" && l.actor === seat)).toHaveLength(chi);
  expect(betweens).toBe(lines.filter((l) => l.type === "kyoku_start").length);
  const fin = page.locator("#table [data-part=game-end]");
  await expect(fin).toBeVisible();
  const ge = lines.find((l) => l.type === "game_end") as unknown as { scores: number[]; ranks: number[]; settlement: number[] };
  await expect(fin.locator(".final-row[data-seat]")).toHaveCount(4);
  for (let s = 0; s < 4; s++) {
    const row = fin.locator(`.final-row[data-seat="${s}"]`);
    await expect(row.locator(".final-rank")).toHaveText(new RegExp(`^${ge.ranks[s]}位`));
    await expect(row.locator(".final-score")).toHaveText(ge.scores[s]!.toLocaleString("ja-JP"));
    await expect(row.locator(".delta")).toHaveText(signed(ge.settlement[s]!));
  }
  await page.screenshot({ path: info.outputPath("yonma-final.png") });
  expect(errors).toEqual([]);
});

test("RuleBot against RuleBot for 10 tenhou-yonma hanchan games inside the worker: never stuck, no exceptions", async ({ page }) => {
  test.setTimeout(hang(300_000));
  await page.goto("/game.html?botdelay=0&anim=0");
  await page.evaluate(() => window.__game.ready);
  const r = await page.evaluate(() => window.__game.selfplay(10, 4000, undefined, "hanchan", "tenhou-yonma"));
  console.log(`yonma selfplay: ${JSON.stringify(r)}`);
  expect(r.errors).toEqual([]);
  expect(r.games).toBe(10);
});
