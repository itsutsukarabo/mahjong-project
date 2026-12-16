// フィーバー三麻の対局（GAME_UI §10.1、段 A2）：種と人の行動を決めた 1 局（tests/game-fever-scenarios.json。
// crates/mj-wasm/tests/fever_session.rs が作る）を画面の操作で最後まで打つ。相手は RuleBot。値は卓の状態（エンジンから来た欄）と比べる。PC の横画面だけ
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";
import { perform } from "./game-actions";

interface Scenario {
  name: string;
  seed: string;
  seat: number;
  actions: string[];
}
const here = dirname(fileURLToPath(import.meta.url));
const LIST = JSON.parse(readFileSync(join(here, "game-fever-scenarios.json"), "utf8")) as Scenario[];
const scenario = (name: string) => LIST.find((x) => x.name === name)!;

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
});

const watch = (page: Page): string[] => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
};

async function play(page: Page, s: Scenario, extra = "anim=0", before: (action: string) => Promise<void> = async () => {}): Promise<void> {
  await page.goto(`/game.html?rules=fever-sanma&seed=${s.seed}&seat=${s.seat}&botdelay=0&hideseed=1&time=none&autostart=1&${extra}`);
  await page.evaluate(() => window.__game.ready);
  expect(await page.evaluate(() => window.__game.config()!.rules)).toBe("fever-sanma");
  for (const a of s.actions) {
    await page.waitForFunction(() => window.__game.choices() !== null, null, { timeout: 30_000 });
    await before(a);
    await perform(page, a);
  }
  await page.waitForFunction(() => window.__game.over(), null, { timeout: 60_000 });
}

interface Drawn {
  type: string;
  /** 卓の状態（エンジンから来た欄）：席ごとに、フィーバー中か・ダブルか・ツモ切りだけか */
  seats: (string | null)[];
  band: string | null;
  marks: (string | null)[];
}
/** 描くたびに、卓の状態の欄と、画面に見えている帯・席の印を控える（見えていない〔大きさがない〕ものは null） */
async function watchFever(page: Page): Promise<() => Promise<Drawn[]>> {
  await page.addInitScript(() => {
    const seen: unknown[] = [];
    (window as unknown as { __fever: unknown[] }).__fever = seen;
    let game: Window["__game"];
    Object.defineProperty(window, "__game", {
      configurable: true,
      get: () => game,
      set: (g: Window["__game"]) => {
        game = g;
        const text = (sel: string) => {
          const e = document.querySelector<HTMLElement>(sel);
          const b = e?.getBoundingClientRect();
          return e && b && b.width > 0 && b.height > 0 && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ? e.textContent : null;
        };
        g.onDraw = (v) =>
          seen.push({
            type: v.event_type,
            seats: v.seats.map((x) => (x.fever ? (x.fever.double ? "double" : "fever") : x.tsumogiri_only ? "tsumogiri" : null)),
            band: text("#table .fv-band"),
            marks: v.seats.map((x) => text(`#table .fv-mark[data-seat="${x.seat}"]`)),
          });
      },
    });
  });
  return () => page.evaluate(() => (window as unknown as { __fever: Drawn[] }).__fever);
}
const MARK: Record<string, string> = { fever: "フィーバー", double: "ダブル", tsumogiri: "ツモ切りだけ" };

for (const name of ["own_fever", "other_fever", "plain_win"]) {
  test(`play a fever game on the screen: ${name}`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const errors = watch(page);
    const s = scenario(name);
    const drawn = await watchFever(page);
    await play(page, s);
    // 発動の後は、局が終わるまでずっと帯と 3 席の印が出ている。前は 1 つも出ていない
    const seen = await drawn();
    const on = seen.filter((d) => d.seats.some((x) => x === "fever" || x === "double"));
    for (const d of seen) {
      expect(d.marks, d.type).toEqual(d.seats.map((x) => (x === null ? null : MARK[x])));
      expect(d.band, d.type).toBe(!on.includes(d) ? null : d.seats.includes("double") ? "ダブルフィーバー" : "フィーバー");
    }
    if (name === "plain_win") expect(on).toEqual([]);
    else {
      expect(on[0]!.type).toBe("reach_accepted");
      expect(seen.indexOf(on[0]!)).toBeGreaterThan(0);
      for (const t of ["tsumo", "dahai", "hora"]) expect(on.map((d) => d.type)).toContain(t);
      // 記録の名前のとおり、自分かほかの人か。残りの 2 席はツモ切りだけ
      for (const d of on) {
        expect(d.seats[s.seat] !== "tsumogiri").toBe(name === "own_fever");
        expect(d.seats.filter((x) => x === "tsumogiri").length).toBe(2);
      }
    }
    // 局のまとめ：和了の行の数・レーキ・点の動き。共通の部品の結果の窓（N翻N符）は出ない
    const box = page.locator("#fever-summary");
    await expect(box).toBeVisible();
    await page.screenshot({ path: info.outputPath(`${name}.png`) });
    // 抜いた牌は 8 枚の欄に、卓の状態の順のまま（共通の部品、REPLAY_UI §3.1.1）
    const pulled = await page.$$eval("#table [data-part=nuki]", (es) => es.map((e) => [...e.querySelectorAll<HTMLElement>(".tile")].map((x) => x.dataset.tile).join(",")).sort());
    expect(pulled).toEqual((await page.evaluate(() => window.__game.view()!.seats.map((x) => x.kita.join(",")))).sort());
    const kinds = await box.locator("li").evaluateAll((es) => es.map((e) => (e as HTMLElement).dataset.kind));
    const horas = kinds.filter((k) => k === "hora").length;
    expect(horas).toBeGreaterThanOrEqual(name === "own_fever" ? 2 : 1);
    expect(kinds).toContain("rake");
    expect(kinds.filter((k) => k === "draw").length).toBe(name === "plain_win" ? 0 : 1);
    await expect(box).not.toContainText("符");
    // アリスのヒットの数は牌譜の欄（v0.7）から：「ヒット —」は残らない
    await expect(box).not.toContainText("—");
    if (name === "plain_win") {
      await expect(box).toContainText(/ヒット \d+ × \d+ 点/);
      expect(s.actions.some((a) => a.startsWith("ron"))).toBe(true);
    }
    // 役の多い和了の長い行も、窓の中で折り返して収まる
    const out = await box.evaluate((e) => {
      const b = e.getBoundingClientRect();
      const r = document.createRange();
      return [...e.querySelectorAll("li")].filter((li) => (r.selectNodeContents(li), r.getBoundingClientRect().right > b.right || r.getBoundingClientRect().bottom > b.bottom)).map((li) => li.textContent);
    });
    expect(out).toEqual([]);
    await expect(page.locator("#autoNuki")).toHaveText("自動抜き");
    await expect(page.locator("#table .result:not([data-part])")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test("ron on the tile of a fever declaration: the person is asked ron or pass (no pon), and neither the reach nor the fever comes to be", async ({ page }) => {
  const errors = watch(page);
  const s = scenario("declared_ron");
  const drawn = await watchFever(page);
  let asked = 0;
  await play(page, s, "anim=0", async (a) => {
    if (a !== "ron") return;
    asked++;
    expect(await page.evaluate(() => window.__game.choices())).toEqual(["ron", "pass"]);
    expect(await page.locator("#controls button").evaluateAll((es) => es.map((e) => (e as HTMLElement).dataset.kind))).toEqual(["ron", "pass"]);
  });
  expect(asked).toBe(1);
  expect(await page.evaluate(() => window.__game.lines().slice(-5).map((e) => e.type))).toEqual(["reach", "dahai", "hora", "kyoku_end", "game_end"]);
  const seen = await drawn();
  expect(seen.length).toBeGreaterThan(5);
  // 帯・席の印は、宣言の前も後も一度も出ない
  for (const d of seen) expect([d.band, ...d.seats, ...d.marks], d.type).toEqual(Array(7).fill(null));
  const kinds = await page.locator("#fever-summary li").evaluateAll((es) => es.map((e) => (e as HTMLElement).dataset.kind));
  expect(kinds.filter((k) => k === "hora")).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("with the moves on, the alice tiles of a win are flipped one by one before the summary", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = watch(page);
  const s = scenario("plain_win");
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __alice: string[] }).__alice = seen;
    new MutationObserver(() => {
      const steps = [...document.querySelectorAll<HTMLElement>(".fv-alice .fv-step")];
      const now = steps.length ? steps.map((e) => e.dataset.shown).join("") : document.querySelector("#fever-summary") ? "summary" : "";
      if (now && seen.at(-1) !== now) seen.push(now);
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
  await play(page, s, "anim=1");
  await expect(page.locator("#fever-summary")).toBeVisible();
  const seen = await page.evaluate(() => (window as unknown as { __alice: string[] }).__alice);
  const n = seen.find((x) => x !== "summary")!.length;
  expect(n).toBeGreaterThanOrEqual(2);
  // 1 枚ずつ増え、全部見せてから、まとめ
  const count = seen.slice(0, -1).map((x) => [...x].filter((c) => c === "1").length);
  expect(seen.at(-1)).toBe("summary");
  expect(count).toEqual([...count].sort((x, y) => x - y));
  expect(count.at(-1)).toBe(n);
  expect(errors).toEqual([]);
});

test("choosing fever: one kyoku only, models are not offered, the note, the rules' own time, and the credits of the fever tiles", async ({ page }) => {
  const errors = watch(page);
  await page.goto("/game.html");
  await page.evaluate(() => window.__game.ready);
  await page.evaluate(() => (document.querySelector("#setup") as HTMLElement).hidden = false);
  const pickRules = (v: string) => page.evaluate((x) => {
    const e = document.querySelector<HTMLSelectElement>("#rules")!;
    e.value = x;
    e.dispatchEvent(new Event("change"));
  }, v);
  await pickRules("fever-sanma");
  await expect(page.locator("#length")).toBeDisabled();
  await expect(page.locator("#modelsNote")).toContainText("フィーバー三麻の AI はまだ学習していません");
  await expect(page.locator("#timeNow")).toContainText("3.0");
  await expect(page.locator("#timeNow")).toContainText("20.0");
  // 出どころの窓：フィーバーを選んでいるときだけ、その牌の絵の項目が出る
  const credits = async () => {
    await page.evaluate(() => document.querySelector<HTMLElement>("#titleCredits")!.click());
    return page.locator("#creditList li").evaluateAll((ls) => ls.map((l) => (l as HTMLElement).dataset.id));
  };
  expect(await credits()).toContain("tiles-fever");
  await pickRules("tenhou-sanma");
  await expect(page.locator("#length")).toBeEnabled();
  await expect(page.locator("#timeNow")).toContainText("天鳳三麻はなし");
  expect(await credits()).not.toContain("tiles-fever");
  expect(errors).toEqual([]);
});

test("the tenhou game is untouched: no fever layer", async ({ page }) => {
  await page.goto("/game.html?seed=0x1&seat=0&botdelay=0&anim=0&autostart=1");
  await page.waitForFunction(() => window.__game?.choices() !== null, null, { timeout: 30_000 });
  await expect(page.locator(".fv-layer, .fv-band, #fever-summary")).toHaveCount(0);
  await expect(page.locator("#autoNuki")).toHaveText("自動北抜き");
  await expect(page.locator("#table [data-part=nuki]")).toHaveCount(0);
});

test("RuleBot games of fever in the worker all finish and pass the log check", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/game.html");
  await page.evaluate(() => window.__game.ready);
  const r = await page.evaluate(() => window.__game.selfplay(50, 5000, undefined, "single", "fever-sanma"));
  expect(r.games).toBe(50);
});
