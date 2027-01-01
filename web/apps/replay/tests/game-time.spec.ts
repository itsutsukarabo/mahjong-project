// 持ち時間（GAME_UI §9.16）と考えた時間の記録（§9.18）、段 S1-1f
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test, hang } from "./guard";
import { onFailure, perform } from "./game-actions";
import { advance, toAsked } from "./test-clock";

test.use(onFailure);

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
});

interface Scenario {
  name: string;
  seed: string;
  seat: number;
  actions: string[];
  length?: string;
}
const ALL = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "game-scenarios.json"), "utf8")) as Scenario[];
const scenario = (name: string) => ALL.find((s) => s.name === name)!;

/** Worker から来た clock を残す */
const spy = (page: Page) =>
  page.addInitScript(() => {
    const seen: unknown[] = [];
    (window as unknown as { __clocks: unknown[] }).__clocks = seen;
    const W = window.Worker;
    window.Worker = class extends W {
      constructor(url: string | URL, opts?: WorkerOptions) {
        super(url, opts);
        this.addEventListener("message", (ev) => {
          if ((ev.data as { type: string }).type === "clock") seen.push(ev.data);
        });
      }
    };
  });

async function open(page: Page, query: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await spy(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/game.html?autostart=1&${query}`);
  await page.evaluate(() => window.__game.ready);
  return errors;
}
const ready = (page: Page) => page.waitForFunction(() => window.__game.over() || window.__game.choices() !== null);
const clockText = (page: Page) => page.locator("#clock .t").textContent();
type Clock = { decision: number | null; move: number | null; reserve: number; timed_out: boolean };
const clocks = (page: Page) => page.evaluate(() => (window as unknown as { __clocks: Clock[] }).__clocks) as Promise<Clock[]>;

test("the clock: 'move +reserve' at the right of the action row, counting down in tenths; only the reserve, dim, on the others' turns", async ({ page }) => {
  const s = scenario("reach_and_win");
  // 待ちあり（相手の番が見える）。時計はテストが進める
  const errors = await open(page, `seed=${s.seed}&seat=${s.seat}&anim=0&hideseed=1&time=30.0,20.0&testclock=1`);
  await toAsked(page);
  await expect(page.locator("#clock")).toBeVisible();
  await expect(page.locator("#clock")).toHaveAttribute("data-state", "own");
  await expect.poll(() => clockText(page)).toBe("30.0 +20.0");
  // 場所：段の一番右（1426, 840, 170×52）。ボタン・手牌と重ならない
  const r = await page.locator("#clock").boundingBox();
  expect([r!.x, r!.y, r!.width, r!.height].map(Math.round)).toEqual([1426, 840, 170, 52]);
  // 0.7 秒で、0.1 秒ごとに 1 ずつ減る（同じ値は 2 度来ない）
  await advance(page, 700);
  const c = (await clocks(page)).filter((x) => x.decision !== null);
  expect(c.map((x) => [x.move, x.reserve, x.timed_out])).toEqual([300, 299, 298, 297, 296, 295, 294, 293].map((m) => [m, 200, false]));
  expect(await clockText(page)).toBe("29.3 +20.0");
  // 答えると、相手の番は予備だけを薄く
  await perform(page, s.actions[0]!);
  await expect(page.locator("#clock")).toHaveAttribute("data-state", "others");
  await expect(page.locator("#clock .t")).toHaveText("+20.0");
  expect(await page.locator("#clock").evaluate((e) => getComputedStyle(e).opacity)).toBe("0.5");
  expect(errors).toEqual([]);
});

test("into the reserve: bold, a bar, and the reserve goes down and is carried to the next move", async ({ page }) => {
  const s = scenario("reach_and_win");
  const from = Date.now();
  // 予備は長くして、見ている間に尽きないようにする（5 秒だと、忙しい PC では太さを読む前に時間切れになり、枠が元に戻っていた）
  const FULL = 6000;
  await open(page, `seed=${s.seed}&seat=${s.seat}&botdelay=0&anim=0&hideseed=1&time=0.3,600.0`);
  await ready(page);
  // 色のほかに：字が太い・枠が太い・線が出る
  const clock = page.locator("#clock");
  await expect(clock).toHaveAttribute("data-state", "reserve");
  await expect(clock).toHaveCSS("font-weight", "800");
  await expect(clock).toHaveCSS("border-top-width", "3px");
  await expect(clock.locator(".bar")).toHaveCSS("display", "block");
  await page.waitForTimeout(600);
  await perform(page, s.actions[0]!);
  await ready(page);
  const c = await clocks(page);
  const reserve = c.filter((x) => x.decision === null).at(-1)!.reserve;
  // 減った分は、待った 0.6 秒より少なくなく、テストが始まってからの時間より多くない。どちらも、PC が遅くても成り立つ
  // （きっちりの値は engine の vitest の偽の時計で見る）
  expect(FULL - reserve).toBeGreaterThanOrEqual(5);
  expect(FULL - reserve).toBeLessThanOrEqual((Date.now() - from) / 100);
  // 判断の間は減る一方で、その続きが決まった値
  const own = c.filter((x) => x.decision === 0).map((x) => x.reserve);
  for (let i = 1; i < own.length; i++) expect(own[i]!).toBeLessThanOrEqual(own[i - 1]!);
  expect(reserve).toBeLessThanOrEqual(own.at(-1)!);
  // 次の手は 1 手が満タン、予備は続き
  await expect.poll(async () => (await clocks(page)).filter((x) => x.decision === 1).at(0)).toMatchObject({ move: 3, reserve });
});

test("timeout: the engine discards the drawn tile, a mode in use closes, and the late press is refused", async ({ page }) => {
  const s = scenario("reach_and_win");
  await open(page, `seed=${s.seed}&seat=${s.seat}&botdelay=0&anim=0&hideseed=1&time=1.0,0.0&testclock=1`);
  // 立直のモードに入ったまま、時間を使い切る
  for (const a of s.actions) {
    await toAsked(page);
    const ch = (await page.evaluate(() => window.__game.choices()))!;
    if (ch.filter((c) => c.startsWith("reach:")).length > 1) break;
    await perform(page, a);
  }
  const human = s.seat;
  const n = (await page.evaluate(() => window.__game.lines())).length;
  await page.locator('#controls button[data-kind="reach"]').click();
  expect(await page.evaluate(() => window.__game.mode())).toBe("reach");
  // 1.0 秒の手前まではモードのまま、ちょうど 1.0 秒で閉じる
  await advance(page, 999);
  expect(await page.evaluate(() => window.__game.mode())).toBe("reach");
  await advance(page, 1);
  expect(await page.evaluate(() => window.__game.mode())).toBeNull();
  const after = (await page.evaluate(() => window.__game.lines())).slice(n) as { type: string; actor?: number; tsumogiri?: boolean }[];
  const mine = after.find((l) => l.actor === human && (l.type === "dahai" || l.type === "reach"))!;
  // 立直せずにツモ切り
  expect(mine).toMatchObject({ type: "dahai", tsumogiri: true });
  const out = (await clocks(page)).filter((x) => x.timed_out);
  expect(out).toHaveLength(1);
  expect(out[0]).toMatchObject({ move: 0, reserve: 0 });
  // 遅れて届いた、前の判断の行動は拒まれる（次の判断に当たらない）
  await toAsked(page);
  await page.evaluate((d) => window.__game.rawAct("dahai:1p", d!), out[0]!.decision);
  await expect.poll(() => page.evaluate(() => window.__game.rejected().length)).toBe(1);
  await expect(page.locator("#error")).toContainText(/is over|no decision/);
  expect(await page.evaluate(() => window.__game.sent())).not.toContain("dahai:1p");
});

test("without time (the Tenhou rules), no clock comes and nothing is shown; the decisions are still recorded after the game", async ({ page }) => {
  const s = scenario("reach_and_win");
  const errors = await open(page, `seed=${s.seed}&seat=${s.seat}&botdelay=0&anim=0&hideseed=1`);
  // 途中では記録を渡さない（AI の行で、相手に判断があったと分かるため）
  await ready(page);
  await expect(page.evaluate(() => window.__game.timingLog())).rejects.toThrow(/only after the game/);
  await page.locator("#error").evaluate((e) => (e.textContent = ""));
  // 選ぶモードに入ってキャンセルした時間も数える
  let modeIn = -1;
  for (const a of s.actions) {
    await ready(page);
    const ch = (await page.evaluate(() => window.__game.choices()))!;
    if (modeIn < 0 && ch.filter((c) => c.startsWith("reach:")).length > 1) {
      // 立直のボタンでモードに入り、0.3 秒いてキャンセル
      const b = page.locator('#controls button[data-kind="reach"][data-mode]');
      if (await b.count()) {
        await b.click();
        await page.waitForTimeout(300);
        await page.locator("#controls button[data-cancel]").click();
        modeIn = await page.evaluate(() => window.__game.sent().length);
      }
    }
    await perform(page, a);
  }
  await page.waitForFunction(() => window.__game.over());
  expect(await clocks(page)).toEqual([]);
  await expect(page.locator("#clock")).toBeHidden();
  const text = await page.evaluate(() => window.__game.timingLog());
  const rows = text.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
  expect(rows[0]).toMatchObject({ type: "timing_start", format: "mj-timing/1", game_id: (await page.evaluate(() => window.__game.config()!.game_id)), human_seat: s.seat, time: { enabled: false } });
  expect(String(rows[0]!.started_at)).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
  const mine = rows.filter((r) => r.by === "human" || r.by === "auto");
  expect(mine.map((r) => r.action)).toEqual(s.actions);
  const lines = await page.evaluate(() => window.__game.lines());
  for (const r of mine) {
    expect(r.screen_ms as number).toBeLessThanOrEqual((r.side_ms as number) + 1);
    expect([r.used, r.reserve_after, r.timed_out]).toEqual([null, null, false]);
    // 牌譜の位置：その判断の直前のイベント
    expect(lines.some((l) => l.kyoku_idx === r.kyoku_idx && l.event_idx === r.event_idx)).toBe(true);
  }
  expect(modeIn).toBeGreaterThanOrEqual(0);
  expect(mine[modeIn]!.mode_ms as number).toBeGreaterThanOrEqual(250);
  for (const [i, r] of mine.entries()) if (i !== modeIn) expect(r.mode_ms).toBe(0);
  const ai = rows.filter((r) => r.by === "ai");
  expect(ai.length).toBeGreaterThan(5);
  for (const r of ai) expect(typeof r.infer_ms).toBe("number");
  // 判断の番号は増えていく
  const d = rows.slice(1).map((r) => r.decision as number);
  for (let i = 1; i < d.length; i++) expect(d[i]!).toBeGreaterThanOrEqual(d[i - 1]!);
  // 牌譜には時間の欄がない
  const log = await page.evaluate(() => window.__game.fullLog());
  for (const k of ["screen_ms", "side_ms", "reserve_after", "timed_out"]) expect(log).not.toContain(k);
  expect(errors).toEqual([]);
});

test("the time is a rule (GAME_PROTOCOL 29, Q13): changed in the detailed settings; enabling with both zero and out of range are refused; the game and the log use it", async ({ page }) => {
  await spy(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  // 種・席・相手を決める：乱数の配牌だと、RuleBot の九種九牌で、人が 1 度も聞かれずに（時計が始まらずに）局が終わることがある（CI 49814785958）。
  // 相手を決めないと、モデルの写しのある PC だけモデルになり、CI と違う対局になる
  const s = scenario("reach_and_win");
  await page.goto(`/game.html?seed=${s.seed}&seat=${s.seat}`);
  await page.evaluate(() => window.__game.ready);
  await page.locator("#titleStart").click();
  await expect(page.locator("#setup")).toBeVisible();
  for (const o of ["#opp1", "#opp2"]) await page.locator(o).selectOption("rulebot");
  await expect(page.locator("#timeNow")).toHaveText("なし");
  // PC ごとの持ち時間の設定はない（設定の窓・待機部屋の「持ち時間」）
  await expect(page.locator("#time, #timeBox, #timeChange, #lobbyTime")).toHaveCount(0);
  await page.locator("#rulesOpen").click();
  await expect(page.locator("#rulesEdit")).toBeVisible();
  const row = (k: string) => page.locator(`#rulesGroups .row[data-key="${k}"]`);
  const set = async (k: string, v: string) => {
    await row(k).locator("input").fill(v);
    await row(k).locator("input").dispatchEvent("change");
  };
  // 1 手も予備も 0 のまま持ち時間を入れる・範囲の外は、エンジンが断る（何も変えない）
  await row("time.enabled").locator("button").click();
  await expect(page.locator("#rulesEditNote")).toContainText("変えられませんでした");
  await expect(row("time.enabled").locator("button")).toHaveAttribute("aria-checked", "false");
  await set("time.per_action", "600.1");
  await expect(page.locator("#rulesEditNote")).toContainText("変えられませんでした");
  await expect(row("time.per_action").locator("input")).toHaveValue("0");
  // 1 つ変えるごとに窓を描き直すので、エンジンの答えが窓に出てから次の欄へ。断った後の描き直しが遅れて来ると、入れた欄ごと
  // 替わって変更が届かない（CI 53087490189、1/1 13:18 JST）ので、エンジンに届いた印（変えた項目の数）が出るまで入れ直す
  await expect(async () => {
    await set("time.per_action", "2.5");
    await expect(page.locator("#rulesNow")).toHaveText("詳細設定で 1 個の項目を基本の値から変えています", { timeout: 2_000 });
  }).toPass();
  await expect(row("time.per_action").locator("input")).toHaveValue("2.5");
  await expect(async () => {
    await set("time.reserve", "12.3");
    await expect(page.locator("#rulesNow")).toHaveText("詳細設定で 2 個の項目を基本の値から変えています", { timeout: 2_000 });
  }).toPass();
  await expect(page.locator("#rulesEditNote")).toHaveText("");
  await row("time.enabled").locator("button").click();
  await expect(row("time.enabled").locator("button")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(page.locator("#rulesEdit")).toBeHidden();
  await expect(page.locator("#timeNow")).toHaveText("1 手 2.5 秒 ＋ 予備 12.3 秒");
  await page.locator("#startBtn").click();
  await expect(page.locator("#setup")).toBeHidden();
  await ready(page);
  await expect.poll(async () => (await clocks(page)).find((x) => x.decision !== null)).toMatchObject({ move: 25, reserve: 123 });
  expect((await clocks(page))[0]).toMatchObject({ decision: null, reserve: 123 });
  // 対局に渡したのは {base, edits}（古い time の欄は使わない）。最後に始めた詳細設定を 1 つ覚える（Q16）
  const c = await page.evaluate(() => window.__game.config()!);
  expect(c.time).toBeUndefined();
  expect(c.rules).toEqual({ base: "tenhou-sanma", edits: { "table.length": "single", "time.enabled": true, "time.per_action": 2.5, "time.reserve": 12.3 } });
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem("game.ruleEdits")))!)).toEqual(c.rules);
  await expect(page.locator("#form")).toContainText("1 手 2.5 秒 ＋ 予備 12.3 秒");
  // 牌譜の game_start.rules に実際の値が残る
  const start = (await page.evaluate(() => window.__game.lines()))[0] as { rules: { time?: Record<string, unknown> } };
  expect(start.rules.time).toEqual({ enabled: true, per_action: 2.5, reserve: 12.3 });
});
