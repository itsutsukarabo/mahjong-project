// 持ち時間（GAME_UI §9.16）と考えた時間の記録（§9.18）、段 S1-1f
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test, hang } from "./guard";
import { onFailure, perform } from "./game-actions";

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

/** Worker から来た clock を、届いた時刻つきで残す */
const spy = (page: Page) =>
  page.addInitScript(() => {
    const seen: unknown[] = [];
    (window as unknown as { __clocks: unknown[] }).__clocks = seen;
    const W = window.Worker;
    window.Worker = class extends W {
      constructor(url: string | URL, opts?: WorkerOptions) {
        super(url, opts);
        this.addEventListener("message", (ev) => {
          if ((ev.data as { type: string }).type === "clock") seen.push({ ...ev.data, t: performance.now() });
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
type Clock = { decision: number | null; move: number | null; reserve: number; timed_out: boolean; t: number };
const clocks = (page: Page) => page.evaluate(() => (window as unknown as { __clocks: Clock[] }).__clocks) as Promise<Clock[]>;

test("the clock: 'move +reserve' at the right of the action row, counting down in tenths; only the reserve, dim, on the others' turns", async ({ page }) => {
  const s = scenario("reach_and_win");
  // 待ちあり（相手の番が見える長さ）。1 手は長めにして、予備に入らないように
  const errors = await open(page, `seed=${s.seed}&seat=${s.seat}&anim=0&hideseed=1&time=30.0,20.0`);
  await ready(page);
  await expect(page.locator("#clock")).toBeVisible();
  await expect(page.locator("#clock")).toHaveAttribute("data-state", "own");
  await expect.poll(() => clockText(page)).toMatch(/^[12]?\d\.\d \+20\.0$/);
  const first = (await clocks(page)).find((x) => x.decision !== null)!;
  expect(first).toMatchObject({ move: 300, reserve: 200, timed_out: false });
  // 場所：段の一番右（1426, 840, 170×52）。ボタン・手牌と重ならない
  const r = await page.locator("#clock").boundingBox();
  expect([r!.x, r!.y, r!.width, r!.height].map(Math.round)).toEqual([1426, 840, 170, 52]);
  // 0.1 秒ごとに減る。同じ値は 2 度来ない（きっちり 1 ずつは engine の vitest の偽の時計で見る。実時間ではタイマーが遅れて飛ぶことがある）
  await page.waitForTimeout(700);
  const c = (await clocks(page)).filter((x) => x.decision !== null);
  expect(c.length).toBeGreaterThanOrEqual(5);
  for (let i = 1; i < c.length; i++) expect(c[i - 1]!.move! - c[i]!.move!).toBeGreaterThanOrEqual(1);
  // 減った分は、届いた時刻の差と 0.2 秒より違わない
  expect(Math.abs((c[0]!.move! - c.at(-1)!.move!) * 100 - (c.at(-1)!.t - c[0]!.t))).toBeLessThan(200);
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
  await open(page, `seed=${s.seed}&seat=${s.seat}&botdelay=0&anim=0&hideseed=1&time=1.0,0.0`);
  // 立直のモードに入ったまま、時間を使い切る
  for (const a of s.actions) {
    await ready(page);
    const ch = (await page.evaluate(() => window.__game.choices()))!;
    if (ch.filter((c) => c.startsWith("reach:")).length > 1) break;
    await perform(page, a);
  }
  const human = s.seat;
  const n = (await page.evaluate(() => window.__game.lines())).length;
  await page.locator('#controls button[data-kind="reach"]').click();
  expect(await page.evaluate(() => window.__game.mode())).toBe("reach");
  await expect.poll(() => page.evaluate(() => window.__game.mode()), { timeout: hang(3000) }).toBeNull();
  const after = (await page.evaluate(() => window.__game.lines())).slice(n) as { type: string; actor?: number; tsumogiri?: boolean }[];
  const mine = after.find((l) => l.actor === human && (l.type === "dahai" || l.type === "reach"))!;
  // 立直せずにツモ切り
  expect(mine).toMatchObject({ type: "dahai", tsumogiri: true });
  const out = (await clocks(page)).filter((x) => x.timed_out);
  expect(out.length).toBeGreaterThanOrEqual(1);
  expect(out[0]).toMatchObject({ move: 0, reserve: 0 });
  // 遅れて届いた、前の判断の行動は拒まれる（次の判断に当たらない）
  await ready(page);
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

test("the setting before the game (in the settings window since S1-5): as the rules, none, or own values in tenths; both zero and out of range are refused; kept on this PC", async ({ page }) => {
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
  await expect(page.locator("#timeNow")).toHaveText("ルールのまま（天鳳三麻はなし）");
  // 相手を選ぶ窓の「設定で変える」から、設定の窓の持ち時間の欄
  await page.locator("#timeChange").click();
  await expect(page.locator("#prefs")).toBeVisible();
  await expect(page.locator("#time")).toHaveValue("rules");
  await expect(page.locator("#timePer")).toBeHidden();
  await page.locator("#time").selectOption("custom");
  await expect(page.locator("#timePer")).toBeVisible();
  for (const [per, reserve, why] of [
    ["0", "0", "両方を 0"],
    ["0.25", "20", "0.1 秒刻み"],
    ["600.1", "0", "600.0"],
  ]) {
    await page.locator("#timePer").fill(per!);
    await page.locator("#timeReserve").fill(reserve!);
    await page.locator("#timeReserve").dispatchEvent("change");
    await expect(page.locator("#timeNote")).toContainText(why!);
  }
  // 正しくない値のまま始めると、始めずに設定の窓へ戻る
  await page.locator("#prefsClose").click();
  await expect(page.locator("#timeNow")).toHaveText("（設定の値が正しくありません）");
  await page.locator("#startBtn").click();
  await expect(page.locator("#prefs")).toBeVisible();
  await expect(page.locator("#timeNote")).toContainText("600.0");
  expect(await page.evaluate(() => window.__game.config())).toBeNull();
  await page.locator("#timePer").fill("2.5");
  await page.locator("#timeReserve").fill("12.3");
  await page.locator("#timeReserve").dispatchEvent("change");
  await expect(page.locator("#timeNote")).toHaveText("");
  await page.keyboard.press("Escape");
  await expect(page.locator("#prefs")).toBeHidden();
  await expect(page.locator("#timeNow")).toHaveText("1 手 2.5 秒 ＋ 予備 12.3 秒");
  await page.locator("#startBtn").click();
  await expect(page.locator("#setup")).toBeHidden();
  await ready(page);
  await expect.poll(async () => (await clocks(page)).find((x) => x.decision !== null)).toMatchObject({ move: 25, reserve: 123 });
  expect((await clocks(page))[0]).toMatchObject({ decision: null, reserve: 123 });
  expect(await page.evaluate(() => window.__game.config()!.time)).toEqual({ enabled: true, per_action: 2.5, reserve: 12.3 });
  await expect(page.locator("#form")).toContainText("1 手 2.5 秒 ＋ 予備 12.3 秒");
  expect(await page.evaluate(() => [localStorage.getItem("game.time"), localStorage.getItem("game.timePer"), localStorage.getItem("game.timeReserve")])).toEqual(["custom", "2.5", "12.3"]);
  // 牌譜の game_start.rules に実際の値が残る
  const start = (await page.evaluate(() => window.__game.lines()))[0] as { rules: { time?: Record<string, unknown> } };
  expect(start.rules.time).toEqual({ enabled: true, per_action: 2.5, reserve: 12.3 });
  // 対局中は、持ち時間の欄は薄くて変えられず、この対局の値を出す
  await page.keyboard.press("Escape");
  await page.locator("#openPrefs").click();
  await expect(page.locator("#timeBox")).toHaveJSProperty("disabled", true);
  await expect(page.locator("#time")).toBeDisabled();
  await expect(page.locator("#timeNote")).toHaveText("この対局：1 手 2.5 秒 ＋ 予備 12.3 秒。変えると次の対局から");
});
