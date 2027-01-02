// 対戦の画面の固定レイアウト（S1-1b。GAME_UI §9.3・§9.8・§9.10・§9.19）：本物の対局（RuleBot、種を固定）の画面で、
// 矩形が §9.10 の表のとおり・空席の 3 つの形 × 窓の大きさで崩れない・重ならない・重ねる表示が動かないことを確かめる。
// 共通の部品だけの確かめ（牌が枠の中にある・一枚絵の段など）は fixed.spec.ts。窓の大きさはテストの中で決めるので pc でだけ回す
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "./guard";
import { onFailure, perform, toGameEnd } from "./game-actions";
import type { Meld, TableView } from "@mj/log-types";

test.use(onFailure);

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "窓の大きさはテストの中で変える");
});

const here = dirname(fileURLToPath(import.meta.url));
type R = [x: number, y: number, w: number, h: number];
interface Scenario {
  name: string;
  seed: string;
  seat: number;
  actions: string[];
}
const scenario = (name: string) => (JSON.parse(readFileSync(join(here, "game-scenarios.json"), "utf8")) as Scenario[]).find((s) => s.name === name)!;

// §9.10 の矩形の表（重ねる）の行
const OVER: Record<string, R> = {
  dora: [55, 10, 264, 93],
  sticks: [55, 109, 264, 34],
  autoWin: [55, 151, 264, 52],
  noCalls: [55, 209, 264, 52],
  autoDiscard: [55, 267, 264, 52],
  autoNuki: [55, 325, 264, 52],
  // 左の人の札：この spec の卓（天鳳三麻）は北抜きのある卓なので、上の人の抜いた牌の欄に当たらないように左の人の帯の内側へ（§9.10 の
  // 「北抜きのある卓では」の断り。北抜きのない卓の表の値は 327, 10。Q-配信-14 の答え ア、オーナー 2027-01-02 11:10）
  "plate-left": [397, 84, 190, 56],
  "plate-top": [1329, 10, 190, 56],
  "plate-right": [1403, 740, 190, 56],
  "plate-self": [202, 840, 190, 52],
  // 右上の並び：表の設定・退出の 2 つの枠（1601〜1869）に、ルール・設定・退出の 3 つ（GAME_UI §9.27）
  rulesBtn: [1601, 10, 84, 48],
  settings: [1693, 10, 84, 48],
  exit: [1785, 10, 84, 48],
};
const CLOCK: R = [1426, 840, 170, 52];
/** 人の席（対局の始めの席）→ 席 0〜2 の場所。三麻は北の場所が空く */
const PLACES = [["self", "right", "top"], ["left", "self", "right"], ["top", "left", "self"]] as const;
const EMPTY = ["left", "top", "right"] as const;

async function open(page: Page, query: string, w = 1920, h = 1080): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.setViewportSize({ width: w, height: h });
  await page.goto(`/game.html?botdelay=0&anim=0&hideseed=1&${query}`);
  await page.evaluate(() => window.__game.ready);
  return errors;
}

/** 重ねる表示・対戦だけの部品・牌の矩形（1920×1080 の座標に戻す） */
const measure = (page: Page) =>
  page.evaluate((places) => {
    const o = document.getElementById("screen")!.getBoundingClientRect();
    const k = window.__game.scale();
    const r = (e: Element): [number, number, number, number] => {
      const b = e.getBoundingClientRect();
      return [(b.left - o.left) / k, (b.top - o.top) / k, b.width / k, b.height / k];
    };
    const seat = window.__game.config()!.human_seat;
    const over: Record<string, [number, number, number, number]> = {};
    for (const p of ["dora", "sticks"]) over[p] = r(document.querySelector(`#table .fx-overlay > [data-part=${p}]`)!);
    for (const e of document.querySelectorAll<HTMLElement>("#table .fx-overlay > .plate")) over[`plate-${places[seat]![Number(e.dataset.seat)]}`] = r(e);
    for (const id of ["autoWin", "noCalls", "autoDiscard", "autoNuki", "rulesBtn", "settings", "exit"]) over[id] = r(document.getElementById(id)!);
    return {
      over,
      buttons: [...document.querySelectorAll<HTMLElement>("#controls button")].map((e) => ({ label: e.textContent!, r: r(e), cut: e.scrollWidth > e.clientWidth })),
      tiles: [...document.querySelectorAll<HTMLElement>("#table .fx-table .tile, #table .fx-front .tile")].map((e) => ({ key: e.dataset.key ?? "", r: r(e) })),
      cut: [...document.querySelectorAll<HTMLElement>(".auto, #rulesBtn, #settings, #exit, #table .plate-name, #table .fx-overlay > .plate")].filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent),
    };
  }, PLACES);

const hit = (a: R, b: R) => Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]) > 0.75 && Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]) > 0.75;

/** 選択肢が出るか、局が終わるまで待つ */
const settle = (page: Page) => page.waitForFunction(() => window.__game.over() || !!window.__game.resultWindow()?.open || window.__game.choices() !== null);

/** 今の選択肢を、画面の操作で 1 つ送る（ツモ切りか、見送りか、最初の押せる牌） */
async function step(page: Page): Promise<void> {
  const n = await page.evaluate(() => window.__game.sent().length);
  const pass = page.locator('#controls button[data-action="pass"]');
  if (await pass.count()) await pass.click();
  else await page.locator('#table .slot[data-enabled="1"]').last().click();
  await page.waitForFunction((k) => window.__game.sent().length > k, n);
  await settle(page);
}

for (const seat of [0, 1, 2]) {
  for (const [w, h] of [[1920, 1080], [1280, 720], [2560, 1440], [1920, 1200], [1536, 864]] as const) {
    test(`seat ${seat} (nobody on the ${EMPTY[seat]}), ${w}×${h}: the rectangles of GAME_UI §9.10, nothing overlaps or leaves the screen`, async ({ page }) => {
      const errors = await open(page, `autostart=1&seed=0x5&seat=${seat}`, w, h);
      await settle(page);
      const k = Math.min(w / 1920, h / 1080);
      expect(await page.evaluate(() => window.__game.scale())).toBeCloseTo(k, 9);
      // 画面は窓の真ん中
      const box = await page.locator("#screen").evaluate((e) => {
        const b = e.getBoundingClientRect();
        return [b.left, b.top, b.width, b.height];
      });
      [(w - 1920 * k) / 2, (h - 1080 * k) / 2, 1920 * k, 1080 * k].forEach((v, i) => expect(Math.abs(box[i]! - v)).toBeLessThanOrEqual(1));
      const want = Object.fromEntries(Object.entries(OVER).filter(([id]) => id !== `plate-${EMPTY[seat]}`));
      for (let i = 0; i < 12 && !(await page.evaluate(() => window.__game.over())); i++) {
        const m = await measure(page);
        expect(m.over[`plate-${EMPTY[seat]}`]).toBeUndefined();
        for (const [id, r] of Object.entries(want)) r.forEach((v, j) => expect(Math.abs(m.over[id]![j]! - v), `${id} ${j}: ${m.over[id]}`).toBeLessThanOrEqual(1 / k));
        // ボタンは段の中、持ち時間の場所（空けてある）の左に右づめ
        m.buttons.forEach((b, j) => {
          const x = CLOCK[0] - 140 * (m.buttons.length - j);
          [x, 840, 132, 52].forEach((v, q) => expect(Math.abs(b.r[q]! - v), `${b.label} ${b.r}`).toBeLessThanOrEqual(1 / k));
          expect(b.cut, b.label).toBe(false);
        });
        const boxes: [string, R][] = [...Object.entries(m.over), ...m.buttons.map((b): [string, R] => [b.label, b.r]), ["clock", CLOCK]];
        for (const [a, ra] of boxes) {
          for (const [b, rb] of boxes) if (a < b) expect(hit(ra, rb), `${a} × ${b}`).toBe(false);
          for (const t of m.tiles) expect(hit(ra, t.r), `${a} × ${t.key} ${t.r}`).toBe(false);
        }
        for (const t of m.tiles) expect(t.r[0] >= -1 && t.r[1] >= -1 && t.r[0] + t.r[2] <= 1921 && t.r[1] + t.r[3] <= 1081, `${t.key} ${t.r}`).toBe(true);
        expect(m.cut).toEqual([]);
        await step(page);
      }
      expect(await page.evaluate(() => window.__game.screen()!.pushed)).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
}

test("resizing the window only changes the scale; the choices stay", async ({ page }) => {
  const errors = await open(page, "autostart=1&seed=0x5&seat=0");
  await settle(page);
  const before = await measure(page);
  for (const [w, h] of [[1280, 720], [1920, 1200], [2560, 1440]] as const) {
    await page.setViewportSize({ width: w, height: h });
    const k = Math.min(w / 1920, h / 1080);
    await expect.poll(() => page.evaluate(() => window.__game.scale())).toBeCloseTo(k, 9);
    const now = await measure(page);
    expect(now.tiles.length).toBe(before.tiles.length);
    now.tiles.forEach((t, i) => t.r.forEach((v, j) => expect(Math.abs(v - before.tiles[i]!.r[j]!), `${t.key} ${t.r}`).toBeLessThanOrEqual(1.5 / k)));
    await expect(page.locator('#table .slot[data-enabled="1"]').first()).toBeVisible();
  }
  await step(page);
  expect(errors).toEqual([]);
});

test("riichi: choosing the tile dims the others and lights the line under the ones that can be cut; cancel goes back", async ({ page }) => {
  const s = scenario("reach_and_win");
  const errors = await open(page, `autostart=1&seed=${s.seed}&seat=${s.seat}`);
  for (const a of s.actions) {
    await settle(page);
    if (a.startsWith("reach:")) break;
    await perform(page, a);
  }
  await page.mouse.move(5, 1000); // 指を合わせた牌は浮くので、外してから測る
  const tiles = await measure(page);
  await page.locator('#controls button[data-mode="reach"]').click();
  await expect(page.locator("#hint")).toContainText("立直して切る牌");
  await expect(page.locator("#controls button")).toHaveText(["キャンセル"]);
  const marks = await page.locator("#table .slot").evaluateAll((xs) => xs.map((x) => [(x as HTMLElement).dataset.enabled === "1", (x as HTMLElement).dataset.state, getComputedStyle(x.querySelector(".fx-line")!).backgroundColor] as const));
  expect(marks.some(([on]) => on) && marks.some(([on]) => !on)).toBe(true);
  for (const [on, state] of marks) expect(state).toBe(on ? "selectable" : "dimmed");
  expect(marks.find(([on]) => on)![2]).not.toBe(marks.find(([on]) => !on)![2]);
  // 選ぶモードに入っても牌は動かない
  await page.mouse.move(5, 1000);
  expect((await measure(page)).tiles).toEqual(tiles.tiles);
  await page.locator("#controls button[data-cancel]").click();
  await expect(page.locator("#hint")).toHaveText("");
  await expect(page.locator('#controls button[data-mode="reach"]')).toHaveText("立直");
  expect(errors).toEqual([]);
});

test("the automatic settings: four named switches whose on and off differ by more than colour, kept on this PC", async ({ page }) => {
  const errors = await open(page, "autostart=1&seed=0x5&seat=0");
  await settle(page);
  await expect(page.locator("#own > .auto")).toHaveText(["自動和了", "鳴きなし", "ツモ切り", "自動北抜き"]);
  // 自動北抜きも押せる（S1-1e）。指を合わせるとキー（Shift+1〜4）が出る
  await expect(page.locator("#own > .auto")).toHaveCount(4);
  for (const [i, id] of ["autoWin", "noCalls", "autoDiscard", "autoNuki"].entries()) {
    await expect(page.locator(`#${id}`)).toBeEnabled();
    expect(await page.locator(`#${id}`).getAttribute("title")).toContain(`Shift+${i + 1}`);
  }
  const sw = page.locator("#noCalls");
  const look = () => sw.evaluate((e) => [getComputedStyle(e).borderTopWidth, getComputedStyle(e).fontWeight, getComputedStyle(e.querySelector(".dot")!, "::after").content]);
  expect(await sw.getAttribute("aria-checked")).toBe("false");
  const off = await look();
  await sw.click();
  expect(await sw.getAttribute("aria-checked")).toBe("true");
  const on = await look();
  on.forEach((v, i) => expect(v).not.toBe(off[i]));
  expect(await page.evaluate(() => localStorage.getItem("game.noCalls"))).toBe("1");
  // 別々に切り替わる。開き直しても残る
  expect(await page.locator("#autoWin").getAttribute("aria-checked")).toBe("false");
  await page.reload();
  await page.evaluate(() => window.__game.ready);
  expect(await sw.getAttribute("aria-checked")).toBe("true");
  expect(errors).toEqual([]);
});

test("settings pauses and shows the game and the opponents; leave asks first, then goes back to the title, and a new game starts clean", async ({ page }) => {
  const errors = await open(page, "autostart=1&seed=0x5&seat=1");
  await settle(page);
  await step(page);
  await page.locator("#settings").click();
  await expect(page.locator("#menu")).toBeVisible();
  expect(await page.evaluate(() => window.__game.paused())).toBe(true);
  await expect(page.locator("#form")).toHaveText("天鳳三麻・1 局戦");
  await expect(page.locator("#opponents")).toHaveText("下家 RuleBot・上家 RuleBot");
  await page.locator("#menuClose").click();
  await expect(page.locator("#menu")).toBeHidden();
  expect(await page.evaluate(() => window.__game.paused())).toBe(false);
  const lines = await page.evaluate(() => window.__game.lines().length);
  // 退出：聞いている間も止まり、「続ける」で戻る
  await page.locator("#exit").click();
  expect(await page.evaluate(() => window.__game.paused())).toBe(true);
  await page.locator("#stay").click();
  expect(await page.evaluate(() => window.__game.paused())).toBe(false);
  await expect(page.locator("#pauseCover")).toBeHidden();
  expect(await page.evaluate(() => window.__game.lines().length)).toBe(lines);
  await page.locator("#exit").click();
  await page.locator("#leaveOk").click();
  await expect(page.locator("#title")).toBeVisible();
  expect(await page.evaluate(() => [window.__game.lines().length, window.__game.choices(), document.querySelectorAll("#table .tile").length, window.__game.paused()])).toEqual([0, null, 0, false]);
  await page.locator("#titleStart").click();
  await page.locator("#startBtn").click();
  await settle(page);
  await step(page);
  expect(await page.locator("#error").textContent()).toBe("");
  expect(errors).toEqual([]);
});

test("the result window sits on the centre of the table, inside the screen; the game-end window's buttons fit in it", async ({ page }) => {
  for (const [w, h] of [[1920, 1080], [1280, 720]] as const) {
    const s = scenario("reach_and_win");
    const errors = await open(page, `autostart=1&seed=${s.seed}&seat=${s.seat}`, w, h);
    while (!(await page.evaluate(() => window.__game.over()))) {
      await settle(page);
      if (await page.evaluate(() => window.__game.over())) break;
      const i = await page.evaluate(() => window.__game.sent().length);
      await perform(page, s.actions[i]!);
    }
    const r = await page.evaluate(() => {
      const o = document.getElementById("screen")!.getBoundingClientRect();
      const k = window.__game.scale();
      const q = (s: string) => {
        const b = document.querySelector(s)!.getBoundingClientRect();
        return [(b.left - o.left) / k, (b.top - o.top) / k, b.width / k, b.height / k] as [number, number, number, number];
      };
      return { result: q("#table .result") };
    });
    expect(Math.abs(r.result[0] + r.result[2] / 2 - 960)).toBeLessThanOrEqual(2);
    expect(Math.abs(r.result[1] + r.result[3] / 2 - 456)).toBeLessThanOrEqual(2);
    expect(r.result[2]).toBeGreaterThan(700);
    expect(r.result[1]).toBeGreaterThanOrEqual(0);
    // 対局の終わりの窓：5 つのボタンが窓の中に 2 段までで入り、字が切れない
    await toGameEnd(page);
    const e = await page.evaluate(() => {
      const win = document.querySelector("#table [data-part=game-end]")!.closest(".result")!.getBoundingClientRect();
      const bs = [...document.querySelectorAll<HTMLElement>("#table [data-part=game-end] .result-buttons > button")];
      return { inside: bs.every((b) => { const x = b.getBoundingClientRect(); return x.left >= win.left - 0.5 && x.right <= win.right + 0.5 && x.bottom <= win.bottom + 0.5; }), rows: new Set(bs.map((b) => Math.round(b.getBoundingClientRect().top))).size, cut: bs.some((b) => b.scrollWidth > b.clientWidth) };
    });
    expect(e.inside).toBe(true);
    expect(e.cut).toBe(false);
    expect(e.rows).toBeLessThanOrEqual(2);
    expect(errors).toEqual([]);
  }
});

test("the code that places the overlay reads nothing of the table's DOM", () => {
  // 置き場所は手がかりの点と表だけから決める（§9.19-1）。偽の描き手・表だけの確かめは table-overlay・fixed.spec.ts
  const src = readFileSync(join(here, "..", "src", "game", "layout.ts"), "utf8");
  for (const bad of ["querySelector", "getElementsBy", "getBoundingClientRect", "classList", ".fx-"]) expect(src, bad).not.toContain(bad);
});

// 鳴いた牌の横向きは、鳴いた人から見て、出した人が座っている画面の場所で決める（§9.19-6、オーナーの決定 2026-12-13。
// 共通の部品の直しは 564848d。部品の全部の組の確かめは fixed.spec.ts）。ここでは対戦の見え方の 3 つの形で、鳴いた人ごとに確かめる
for (const view of [0, 1, 2]) {
  test(`called tiles are turned by where the discarder sits on the screen (nobody on the ${EMPTY[view]})`, async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(`/fixed.html?view=${view}&scene=start&own=0`);
    await page.waitForSelector("body[data-ready]");
    const ORDER = ["self", "right", "top", "left"];
    const spot = (s: number) => ORDER.indexOf(PLACES[view]![s]!);
    for (const type of ["pon", "kakan", "daiminkan"] as const) {
      for (const seat of [0, 1, 2]) {
        for (const target of [0, 1, 2].filter((x) => x !== seat)) {
          const own = type === "pon" ? 2 : 3;
          const meld = { type, pai: "E", consumed: Array.from({ length: own }, () => "E"), target } as Meld;
          const at = await page.evaluate(
            ([m, s]) => {
              const v: TableView = structuredClone(window.__fixed.view());
              for (const x of v.seats) x.melds = [];
              v.seats[s]!.melds = [m];
              v.seats[s]!.hand = v.seats[s]!.hand.slice(0, 10);
              window.__fixed.set(v);
              // 左から順の牌（加槓は横の牌と足した牌で 1 つ）
              const slots = [...document.querySelector(`#screen .seat[data-seat="${s}"] .meld`)!.children] as HTMLElement[];
              return slots.map((e) => e.dataset.meldTile === "side" || e.classList.contains("kakan-stack"));
            },
            [meld, seat] as const,
          );
          // 鳴いた人から見た、出した人の場所：1 = 右、2 = 上（向かい）、3 = 左
          const rel = (spot(target) - spot(seat) + 4) % 4;
          const want = rel === 3 ? 0 : rel === 2 ? 1 : type === "daiminkan" ? 3 : 2;
          expect(at.indexOf(true), `${type}: seat ${seat} from ${target} ${at}`).toBe(want);
        }
      }
    }
  });
}
