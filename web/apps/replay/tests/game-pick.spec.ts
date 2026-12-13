// 選ぶモード（GAME_UI §9.1・§9.3・§9.4、段 S1-1c）：決まった局面の全部の判断で、ボタンの並び・選べる牌・キャンセルを確かめながら打つ
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";
import { kindOf, perform, pickTile } from "./game-actions";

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

async function open(page: Page, s: Scenario): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/game.html?autostart=1&seed=${s.seed}&seat=${s.seat}&botdelay=0&anim=0&hideseed=1`);
  await page.evaluate(() => window.__game.ready);
  return errors;
}

/** 今の画面：選択肢・ボタン・手牌（牌・押せるか・印・矩形）・鳴かれる牌の印 */
const look = async (page: Page) => {
  await page.mouse.move(5, 1000); // 指を合わせた牌は浮くので外す
  return page.evaluate(() => {
    const r = (e: Element) => {
      const b = e.getBoundingClientRect();
      return [b.x, b.y, b.width, b.height];
    };
    return {
      choices: window.__game.choices(),
      sent: window.__game.sent().length,
      buttons: [...document.querySelectorAll<HTMLElement>("#controls button")].map((e) => ({ label: e.textContent!, kind: e.dataset.kind ?? "", mode: e.dataset.mode ?? null, action: e.dataset.action ?? null, r: r(e) })),
      hand: [...document.querySelectorAll<HTMLElement>("#table .slot[data-action]")].map((e) => ({ action: e.dataset.action!, on: e.dataset.enabled === "1", state: e.dataset.state ?? null, r: r(e) })),
      called: [...document.querySelectorAll<HTMLElement>('#table [data-state="callable"]')].map((e) => e.dataset.key!),
    };
  });
};
const ready = (page: Page) => page.waitForFunction(() => window.__game.over() || window.__game.choices() !== null);
const ORDER = ["tsumo", "ron", "reach", "kyushu", "kan", "pon", "chi", "nuki", "pass"];

/** そのモードで選べるはずの手牌の区画（選択肢から、画面とは別に数える） */
function expected(choices: string[], kind: string, slot: string): boolean {
  const [, tile, flag] = slot.split(":");
  return choices
    .filter((c) => kindOf(c) === kind)
    .some((c) => {
      const [h, t, f] = c.split(":");
      if (h === "reach") return t === tile && (f === "tsumogiri") === (flag === "tsumogiri");
      if (h === "kita") return tile === "N" && (t === "tsumogiri") === (flag === "tsumogiri");
      if (h === "ankan") return tile!.replace("r", "") === t;
      return t!.split(",").includes(tile!);
    });
}

test("at every decision: one button per kind in the fixed order, a mode lights exactly the tiles of the engine's choices, cancel changes nothing", async ({ page }) => {
  test.setTimeout(240_000);
  const seen: Record<string, number> = {};
  const count = (k: string) => (seen[k] = (seen[k] ?? 0) + 1);
  for (const s of ALL.filter((x) => !x.length)) {
    const errors = await open(page, s);
    for (const a of s.actions) {
      await ready(page);
      const before = await look(page);
      const ch = before.choices!;
      const kinds = ORDER.filter((k) => ch.some((c) => kindOf(c) === k));
      expect(before.buttons.map((b) => b.kind), `${s.name} ${ch}`).toEqual(kinds);
      // 鳴かれる牌の印は、応答を聞かれているときだけ 1 枚
      expect(before.called.length, `${s.name} ${ch}`).toBe(ch.includes("pass") ? 1 : 0);
      if (ch.includes("pass")) {
        expect(before.hand.every((t) => t.state === null && !t.on)).toBe(true);
        count(`called ${before.called[0]!.split(":")[0]}`);
      }
      for (const b of before.buttons) {
        const ways = ch.filter((c) => kindOf(c) === b.kind);
        // 道が 1 つなら、押すとその行動。2 つ以上なら選ぶモード
        expect(b.action).toBe(ways.length === 1 ? ways[0] : null);
        count(`${b.kind} ${ways.length === 1 ? "at once" : "mode"}`);
        if (ways.length === 1) continue;
        await page.locator(`#controls button[data-kind="${b.kind}"]`).click();
        const m = await look(page);
        expect(m.buttons.map((x) => x.label)).toEqual(["キャンセル"]);
        for (const t of m.hand) {
          expect(t.on, `${s.name} ${b.kind} ${t.action}`).toBe(expected(ch, b.kind, t.action));
          expect(t.state).toBe(t.on ? "selectable" : "dimmed");
        }
        expect(m.hand.map((t) => t.r)).toEqual(before.hand.map((t) => t.r));
        await page.locator("#controls button[data-cancel]").click();
        expect(await look(page)).toEqual(before);
      }
      await perform(page, a);
    }
    await page.waitForFunction(() => window.__game.over());
    expect(errors).toEqual([]);
  }
  console.log(`decisions seen: ${JSON.stringify(seen)}`);
  for (const k of ["reach mode", "kan mode", "kan at once", "pon mode", "pon at once", "nuki mode", "nuki at once", "called r", "called k"]) expect(seen[k] ?? 0, k).toBeGreaterThan(0);
});

/** 局面の列を、その行動の直前まで送る */
async function until(page: Page, s: Scenario, stop: (a: string, ch: string[]) => boolean): Promise<string> {
  for (const a of s.actions) {
    await ready(page);
    if (stop(a, (await page.evaluate(() => window.__game.choices()))!)) return a;
    await perform(page, a);
  }
  throw new Error("not reached");
}

test("calling: one tile is not enough, a picked tile can be put back, and the second tile calls by itself", async ({ page }) => {
  const s = scenario("pon_choice");
  await open(page, s);
  const a = await until(page, s, (_, ch) => ch.filter((c) => c.startsWith("pon:")).length > 1);
  const before = (await look(page)).sent;
  await page.locator('#controls button[data-kind="pon"]').click();
  await pickTile(page, "5pr");
  let m = await look(page);
  expect(m.sent).toBe(before);
  const red = () => m.hand.find((t) => t.action === "dahai:5pr")!;
  expect(red()).toMatchObject({ state: "selected", on: true });
  expect(m.buttons.map((x) => x.label)).toEqual(["キャンセル"]);
  // 外す
  await page.locator('#table .slot[data-state="selected"]').click();
  m = await look(page);
  expect(red().state).toBe("selectable");
  await pickTile(page, "5pr");
  await pickTile(page, "5p");
  await expect.poll(() => page.evaluate(() => window.__game.sent().at(-1))).toBe(a);
});

test("nuki: the button appears only over the picked north, in the row of the buttons, clear of the others", async ({ page }) => {
  const s = scenario("kita_drawn");
  await open(page, s);
  await until(page, s, (_, ch) => ch.includes("kita") && ch.includes("kita:tsumogiri"));
  await page.locator('#controls button[data-kind="nuki"]').click();
  await expect(page.locator("#hint")).toContainText("抜く北を選んで");
  for (const [drawn, action] of [[true, "kita:tsumogiri"], [false, "kita"]] as const) {
    await pickTile(page, "N", drawn);
    await expect(page.locator("#hint")).toHaveText("");
    const m = await look(page);
    expect(m.buttons.map((b) => [b.label, b.action])).toEqual([["抜き", action], ["キャンセル", null]]);
    const picked = m.hand.filter((t) => t.state === "selected");
    expect(picked.length).toBe(1);
    const [x, y, w, h] = m.buttons[0]!.r as [number, number, number, number];
    const cancel = m.buttons[1]!.r as [number, number, number, number];
    expect([y, w, h]).toEqual([840, 132, 52]);
    // 選んだ牌の真上。右に寄っていれば、キャンセルの左（間 8px）で止まる
    const mid = picked[0]!.r[0]! + picked[0]!.r[2]! / 2;
    expect(Math.abs(x - Math.min(mid - 66, cancel[0] - 8 - 132))).toBeLessThanOrEqual(1);
  }
  // 窓の大きさを変えても、選んだ牌とボタンは残る
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect.poll(() => page.evaluate(() => window.__game.scale())).toBeCloseTo(2 / 3, 9);
  await expect(page.locator('#table .slot[data-state="selected"]')).toHaveCount(1);
  await page.locator("#controls button[data-over]").click();
  await expect.poll(() => page.evaluate(() => window.__game.sent().at(-1))).toBe("kita");
});
