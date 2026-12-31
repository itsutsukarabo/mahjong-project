// キーボード（GAME_UI §9.9、段 S1-1e）と自動北抜き（§9.8）：キーだけで局面を打ち切る・番でないキーは捨てる・ボタンの隅のキー
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test, hang } from "./guard";
import { kindOf, onFailure, tilesFor } from "./game-actions";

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

async function open(page: Page, query: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/game.html?autostart=1&${query}`);
  await page.evaluate(() => window.__game.ready);
  return errors;
}
const q = (s: Scenario) => `seed=${s.seed}&seat=${s.seat}&botdelay=0&anim=0&hideseed=1`;
const ready = (page: Page) => page.waitForFunction(() => window.__game.over() || window.__game.choices() !== null);
const sentCount = (page: Page) => page.evaluate(() => window.__game.sent().length);

/** 押せる牌（区画のキーと行動）と、キーの印 */
const band = (page: Page) =>
  page.evaluate(() => ({
    live: [...document.querySelectorAll<HTMLElement>('#table .slot[data-enabled="1"]')].map((e) => ({ key: e.querySelector<HTMLElement>("[data-key]")!.dataset.key!, action: e.dataset.action!, selected: e.dataset.state === "selected" })),
    cursor: window.__game.cursor(),
  }));

/** ←／→ だけで、印をその牌（まだ選んでいないもの）へ動かす */
async function moveTo(page: Page, tile: string, drawn: boolean | null): Promise<void> {
  const fits = (a: string) => {
    const [, t, f] = a.split(":");
    return t === tile && (drawn === null || (f === "tsumogiri") === drawn);
  };
  let b = await band(page);
  if (b.cursor === null) {
    await page.keyboard.press("ArrowRight");
    b = await band(page);
  }
  const target = b.live.findIndex((t) => fits(t.action) && !t.selected);
  expect(target, `${tile} ${drawn}`).toBeGreaterThanOrEqual(0);
  const at = b.live.findIndex((t) => t.key === b.cursor);
  for (let i = 0; i < Math.abs(target - at); i++) await page.keyboard.press(target < at ? "ArrowLeft" : "ArrowRight");
  expect((await band(page)).cursor).toBe(b.live[target]!.key);
}

const KEY: Record<string, string> = { tsumo: "KeyA", ron: "KeyA", reach: "KeyR", kyushu: "KeyQ", kan: "KeyK", pon: "KeyP", chi: "KeyC", nuki: "KeyN", pass: "KeyS" };

/** 行動を 1 つ、キーだけで送る。送られた行動が同じことも確かめる */
async function byKeys(page: Page, action: string): Promise<void> {
  const before = await sentCount(page);
  if (action === "nuki:all") await page.keyboard.press("Shift+KeyN");
  else if (action.startsWith("dahai:")) {
    const [, tile, f] = action.split(":");
    await moveTo(page, tile!, f === "tsumogiri");
    await page.keyboard.press("Enter");
  } else {
    const kind = kindOf(action);
    await page.keyboard.press(KEY[kind]!);
    const mode = await page.evaluate(() => window.__game.mode());
    if (mode !== null) {
      expect(mode).toBe(kind);
      for (const t of tilesFor(action)) {
        await moveTo(page, t.tile, t.drawn);
        // 抜きは Space で選び、Enter で抜く。ほかは Enter で選ぶ（組が合ったら送る）
        await page.keyboard.press(kind === "nuki" ? "Space" : "Enter");
      }
      if (kind === "nuki") await page.keyboard.press("Enter");
    }
  }
  await expect.poll(() => sentCount(page)).toBe(before + 1);
  expect(await page.evaluate(() => window.__game.sent().at(-1))).toBe(action);
}

test("the keyboard alone plays every decision of the scenarios", async ({ page }) => {
  test.setTimeout(hang(300_000));
  const seen = new Set<string>();
  for (const s of ALL.filter((x) => !x.length)) {
    const errors = await open(page, q(s));
    for (const a of s.actions) {
      await ready(page);
      await byKeys(page, a);
      seen.add(a === "nuki:all" ? "nuki:all" : a.startsWith("dahai:") ? "dahai" : kindOf(a));
    }
    await page.waitForFunction(() => window.__game.over());
    expect(errors, s.name).toEqual([]);
  }
  expect([...seen].sort()).toEqual(["dahai", "kan", "kyushu", "nuki", "nuki:all", "pass", "pon", "reach", "ron", "tsumo"]);
});

test("keys: labels on the buttons, Esc cancels a mode or opens the menu, held keys and keys off turn do nothing", async ({ page }) => {
  const s = scenario("kita_drawn");
  // 待ちあり（相手の番が 0.3 秒より長い）で、番でない間に押す
  const errors = await open(page, `seed=${s.seed}&seat=${s.seat}&anim=0&hideseed=1`);
  for (const a of s.actions) {
    await ready(page);
    const ch = (await page.evaluate(() => window.__game.choices()))!;
    if (ch.includes("kita") && ch.includes("kita:tsumogiri")) break;
    await byKeys(page, a);
    // 番でない間のキーは捨てる（ためない）：次の番に何も送られていない
    const n = await sentCount(page);
    for (const k of ["KeyS", "Enter", "ArrowLeft", "KeyA", "Shift+KeyN"]) await page.keyboard.press(k);
    expect(await page.evaluate(() => window.__game.cursor())).toBeNull();
    await ready(page);
    expect(await sentCount(page)).toBe(n);
  }
  // ボタンの隅のキー（名前は変えない）
  const keys = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#controls button")].map((b) => [b.textContent, b.dataset.key, getComputedStyle(b, "::after").content]));
  expect(keys).toEqual([
    ["抜き", "N", '"N"'],
    ["全抜き", "⇧N", '"⇧N"'],
  ]);
  // 押しっぱなしの繰り返しは受けない
  await page.keyboard.press("ArrowRight");
  const n = await sentCount(page);
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { code: "Enter", key: "Enter", repeat: true, bubbles: true })));
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyN", key: "n", repeat: true, bubbles: true })));
  expect(await page.evaluate(() => window.__game.mode())).toBeNull();
  expect(await sentCount(page)).toBe(n);
  // 抜きのモード：Esc で戻る。キャンセルと「抜き」にもキー
  await page.keyboard.press("KeyN");
  expect(await page.evaluate(() => window.__game.mode())).toBe("nuki");
  await moveTo(page, "N", true);
  await page.keyboard.press("Space");
  const inMode = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#controls button")].map((b) => [b.textContent, b.dataset.key]));
  expect(inMode).toEqual([
    ["抜き", "Enter"],
    ["全抜き", "⇧N"],
    ["キャンセル", "Esc"],
  ]);
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => [window.__game.mode(), window.__game.picked()])).toEqual([null, []]);
  expect(await sentCount(page)).toBe(n);
  // モードの外の Esc は一時停止のメニュー（もう一度で続ける）
  await page.keyboard.press("Escape");
  await expect(page.locator("#menu")).toBeVisible();
  await page.keyboard.press("KeyN");
  expect(await page.evaluate(() => window.__game.mode())).toBeNull();
  await page.keyboard.press("Escape");
  await expect(page.locator("#menu")).toBeHidden();
  // 自動の設定は Shift+1〜4（日本語入力がオンでも、位置で見る）
  for (const [i, id] of ["autoWin", "noCalls", "autoDiscard", "autoNuki"].entries()) {
    await page.keyboard.press(`Shift+Digit${i + 1}`);
    await expect(page.locator(`#${id}`)).toHaveAttribute("aria-checked", "true");
    expect(await page.evaluate((k) => localStorage.getItem(`game.${k}`), id)).toBe("1");
    await page.keyboard.press(`Shift+Digit${i + 1}`);
    await expect(page.locator(`#${id}`)).toHaveAttribute("aria-checked", "false");
  }
  expect(errors).toEqual([]);
});

test("auto nuki: with every switch on, norths are taken one by one (the drawn one first) and nothing is asked", async ({ page }) => {
  await page.addInitScript(() => {
    for (const k of ["autoWin", "noCalls", "autoDiscard", "autoNuki"]) localStorage.setItem(`game.${k}`, "1");
  });
  let kitas = 0;
  let both = 0;
  for (const s of [scenario("kita_drawn"), scenario("kita_hand"), scenario("nuki_all_stopped")]) {
    const errors = await open(page, q(s));
    await expect.poll(() => page.evaluate(() => window.__game.over()), { timeout: hang(30_000) }).toBe(true);
    // 4 つの切り替えは局を進める側が持つ（GAME_PROTOCOL §5.6 第32版、2026-12-31）：画面は手を送らず、答えた手が update の auto で届く
    expect(await page.evaluate(() => window.__game.sent())).toEqual([]);
    const autos = await page.evaluate(() => window.__game.autos());
    const sent = autos.map((x) => x.action);
    for (const a of sent) expect(a === "tsumo" || a === "ron" || a === "pass" || a.startsWith("kita") || /^dahai:[^:]+:tsumogiri$/.test(a), a).toBe(true);
    // 人には聞いていない。抜けるときはいつも抜く（ツモった北を切るのは、抜きが選択肢にないとき〔海底〕だけ）
    for (const x of autos) if (x.choices.some((c) => c.startsWith("kita")) && !x.choices.includes("tsumo")) expect(x.action, `${x.choices}`).toBe(x.choices.includes("kita:tsumogiri") ? "kita:tsumogiri" : "kita");
    kitas += sent.filter((a) => a.startsWith("kita")).length;
    const lines = await page.evaluate(() => window.__game.lines());
    // 両方の北があった所では、ツモった北が先
    lines.forEach((l, i) => {
      if (l.type === "kita" && l.actor === s.seat && l.tsumogiri === false && lines[i - 1]?.type === "tsumo" && lines[i - 1]?.pai === "N") throw new Error(`${s.name}: the hand north before the drawn one at ${i}`);
      if (l.type === "kita" && l.actor === s.seat && l.tsumogiri === true) both++;
    });
    expect(errors).toEqual([]);
  }
  console.log(`auto nuki: ${kitas} norths, ${both} of them drawn`);
  expect(kitas).toBeGreaterThanOrEqual(3);
});
