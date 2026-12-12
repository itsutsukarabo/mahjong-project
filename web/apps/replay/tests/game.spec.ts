// 対戦モード（段 G1、docs/spec/GAME_UI.md §7・GAME_PROTOCOL.md）：人が手前の席で RuleBot 2 人と打つ画面。
// 種と人の席を固定して決まった局面を作り（tests/game-scenarios.json：crates/mj-wasm の game.rs が作る。人は RuleBot と同じに打ち、
// 確かめたい行動が出たらそれを選んだときの人の行動の列）、その列を画面の操作（帯の区画・ボタン）で送って確かめる。
// PC の横画面（project pc）だけで回す（スマホの縦画面は後。GAME_UI §7）。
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
const SCENARIOS = JSON.parse(readFileSync(join(here, "game-scenarios.json"), "utf8")) as Scenario[];
const scenario = (name: string): Scenario => {
  const s = SCENARIOS.find((x) => x.name === name);
  if (!s) throw new Error(`no scenario ${name}`);
  return s;
};

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる（スマホの縦画面は後）");
});

/** 画面を開く。Worker から画面へ来たメッセージを全部記録する（見えてよい情報の確かめ） */
async function open(page: Page, query: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.addInitScript(() => {
    const seen: unknown[] = [];
    (window as unknown as { __workerMessages: unknown[] }).__workerMessages = seen;
    const times: number[] = [];
    (window as unknown as { __workerTimes: number[] }).__workerTimes = times;
    const W = window.Worker;
    window.Worker = class extends W {
      constructor(url: string | URL, opts?: WorkerOptions) {
        super(url, opts);
        this.addEventListener("message", (ev) => {
          seen.push(ev.data);
          times.push(performance.now());
        });
      }
    };
  });
  // 既定は相手を選ぶ窓を出す。テストは autostart=1（相手は URL の opp1・opp2、既定は RuleBot）
  await page.goto(`/game.html?${query}${query.includes("autostart=") ? "" : `${query ? "&" : ""}autostart=1`}`);
  await page.evaluate(() => window.__game.ready);
  return errors;
}

const choices = (page: Page) => page.evaluate(() => window.__game.choices());

/** 人の行動を 1 つ、画面の操作で送る（打牌は帯の区画、立直・北抜きはボタンの後に帯、ほかはボタン） */
async function perform(page: Page, action: string): Promise<void> {
  const before = await page.evaluate(() => window.__game.sent().length);
  const slot = (a: string) => page.locator(`#table .slot[data-action="${a}"][data-enabled="1"]`).first();
  if (action.startsWith("dahai:")) {
    await slot(action).click();
  } else if (action.startsWith("reach:")) {
    await page.locator('#controls button[data-mode="reach"]').click();
    expect(await page.evaluate(() => window.__game.bandMode())).toBe("reach");
    await slot(`dahai:${action.slice("reach:".length)}`).click();
  } else if (action === "kita" || action === "kita:tsumogiri") {
    const both = page.locator('#controls button[data-mode="kita"]');
    if ((await both.count()) > 0) {
      await both.click();
      await slot(action === "kita" ? "dahai:N" : "dahai:N:tsumogiri").click();
    } else {
      await page.locator(`#controls button[data-action="${action}"]`).click();
    }
  } else {
    await page.locator(`#controls button[data-action="${action}"]`).click();
  }
  await expect.poll(() => page.evaluate(() => window.__game.sent().length)).toBe(before + 1);
  expect(await page.evaluate(() => window.__game.sent().at(-1))).toBe(action);
}

/** 局面の人の行動の列を最後まで送る。each(行動, その時の選択肢) で途中を確かめる */
async function play(page: Page, s: Scenario, each?: (action: string, ch: string[]) => Promise<void>): Promise<void> {
  for (const a of s.actions) {
    await expect.poll(() => choices(page), { timeout: 20_000 }).not.toBeNull();
    const ch = (await choices(page))!;
    expect(ch, `${s.name}: ${a} is offered`).toContain(a);
    if (each) await each(a, ch);
    await perform(page, a);
  }
  await expect.poll(() => page.evaluate(() => window.__game.over()), { timeout: 20_000 }).toBe(true);
}

const q = (s: Scenario, extra = "") => `seed=${s.seed}&seat=${s.seat}&botdelay=0&anim=0&hideseed=1${extra}`;
type Line = Record<string, unknown> & { type: string; actor?: number; target?: number };
const lines = (page: Page) => page.evaluate(() => window.__game.lines()) as Promise<Line[]>;

test("discard from the band, riichi, and win; the result window and the end bar", async ({ page }) => {
  const s = scenario("reach_and_win");
  const errors = await open(page, q(s));
  // 人は手前の席
  expect(await page.evaluate(() => window.__game.config()!.human_seat)).toBe(s.seat);
  await play(page, s, async (a) => {
    // 打牌の区画のうち、押せるのは選択肢にある打牌だけ
    if (a.startsWith("dahai:")) {
      const enabled = await page.locator('#table .slot[data-enabled="1"]').evaluateAll((xs) => xs.map((x) => (x as HTMLElement).dataset.action));
      const ch = (await choices(page))!;
      for (const e of enabled) expect(ch).toContain(e);
    }
  });
  const ls = await lines(page);
  expect(ls.some((l) => l.type === "reach" && l.actor === s.seat)).toBe(true);
  expect(ls.some((l) => l.type === "hora" && l.actor === s.seat)).toBe(true);
  // 結果の窓と、終わりの帯（もう 1 局・牌譜を保存・牌譜再生で開く）
  await expect(page.locator('#table .result[data-kind="hora"]')).toBeVisible();
  await expect(page.locator("#end")).toBeVisible();
  await expect(page.locator("#endScores")).toContainText("位");
  expect(errors).toEqual([]);
});

for (const [name, check] of [
  ["tsumo", (ls: Line[], seat: number) => ls.some((l) => l.type === "hora" && l.actor === seat && l.target === seat)],
  ["ron", (ls: Line[], seat: number) => ls.some((l) => l.type === "hora" && l.actor === seat && l.target !== seat)],
  ["pon", (ls: Line[], seat: number) => ls.some((l) => l.type === "pon" && l.actor === seat)],
  ["ankan", (ls: Line[], seat: number) => ls.some((l) => l.type === "ankan" && l.actor === seat)],
  ["kakan", (ls: Line[], seat: number) => ls.some((l) => l.type === "kakan" && l.actor === seat)],
] as const) {
  test(`${name}: pressed on its button and logged`, async ({ page }) => {
    const s = scenario(name);
    const errors = await open(page, q(s));
    await play(page, s);
    expect(check(await lines(page), s.seat)).toBe(true);
    expect(errors).toEqual([]);
  });
}

test("pass: a pon is offered with a pass button, and passing does not pon", async ({ page }) => {
  const s = scenario("pass_on_pon");
  const errors = await open(page, q(s));
  let checked = false;
  await play(page, s, async (a, ch) => {
    if (a === "pass" && ch.some((c) => c.startsWith("pon:")) && !checked) {
      await expect(page.locator('#controls button[data-action^="pon:"]')).toBeVisible();
      await expect(page.locator('#controls button[data-action="pass"]')).toHaveText("見送り");
      checked = true;
    }
  });
  expect(checked).toBe(true);
  expect((await lines(page)).some((l) => l.type === "pon" && l.actor === s.seat)).toBe(false);
  expect(errors).toEqual([]);
});

for (const [name, tsumogiri] of [["kita_drawn", true], ["kita_hand", false]] as const) {
  test(`kita with both a drawn north and a north in hand: choose the ${tsumogiri ? "drawn" : "hand"} one on the band (GAME_UI 5)`, async ({ page }) => {
    const s = scenario(name);
    const errors = await open(page, q(s));
    let both = false;
    await play(page, s, async (a, ch) => {
      if (!both && ch.includes("kita") && ch.includes("kita:tsumogiri")) {
        await expect(page.locator('#controls button[data-mode="kita"]')).toHaveText("北抜き");
        both = true;
      }
    });
    expect(both).toBe(true);
    const k = (await lines(page)).find((l) => l.type === "kita" && l.actor === s.seat)!;
    expect(k.tsumogiri).toBe(tsumogiri);
    expect(errors).toEqual([]);
  });
}

test("nine terminals (kyushu) and the draw result window", async ({ page }) => {
  const s = scenario("kyushu");
  const errors = await open(page, q(s));
  await play(page, s);
  expect((await lines(page)).some((l) => l.type === "ryukyoku" && l.reason === "kyushu_kyuhai")).toBe(true);
  await expect(page.locator('#table .result[data-kind="ryukyoku"]')).toBeVisible();
  expect(errors).toEqual([]);
});

test("exhaustive draw ends the game with the result window", async ({ page }) => {
  const s = scenario("exhaustive_draw");
  const errors = await open(page, q(s));
  await play(page, s);
  expect((await lines(page)).some((l) => l.type === "ryukyoku" && l.reason === "exhaustive")).toBe(true);
  await expect(page.locator('#table .result[data-kind="ryukyoku"]')).toBeVisible();
  await expect(page.locator("#end")).toBeVisible();
  expect(errors).toEqual([]);
});

test("save the full log, open it in the replay screen, and play another game", async ({ page, context }) => {
  const s = scenario("tsumo");
  const errors = await open(page, q(s));
  await play(page, s);
  // 牌譜を保存：全情報版で、種が残り、同じ種と同じ行動の列で作り直した牌譜と同じ
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#save").click()]);
  const text = readFileSync((await download.path())!, "utf8");
  const first = JSON.parse(text.split("\n")[0]!) as { type: string; visibility: string; seed: { game_seed: string } };
  expect(first).toMatchObject({ type: "game_start", visibility: "full", seed: { game_seed: s.seed } });
  expect(download.suggestedFilename()).toMatch(/^game-\d{14}-[0-9a-f]{8}\.mjlog\.jsonl$/);
  // 同じ種・同じ人の席・同じ行動の列 → 同じ局（塩は対局ごとに変わるので、wall_salt・wall_commit・game_id を除いて比べる）
  const strip = (t: string) =>
    t
      .trim()
      .split("\n")
      .map((l) => {
        const o = JSON.parse(l) as Record<string, unknown>;
        delete o.wall_salt;
        delete o.wall_commit;
        delete o.game_id;
        return JSON.stringify(o);
      });
  const again = await context.newPage();
  await open(again, q(s));
  await play(again, s);
  expect(strip(await again.evaluate(() => window.__game.fullLog()))).toEqual(strip(text));
  await again.close();
  // 牌譜再生で開く
  const [replay] = await Promise.all([context.waitForEvent("page"), page.locator("#openReplay").click()]);
  await replay.waitForLoadState();
  await replay.evaluate(() => window.__replay.ready);
  await expect.poll(() => replay.evaluate(() => window.__replay.view()?.kyoku_idx ?? null)).toBe(0);
  expect(await replay.locator("#info").textContent()).toContain("full");
  await replay.close();
  // もう 1 局：新しい対局が始まる（game_id が変わり、終わりの帯が消える）
  const id1 = await page.evaluate(() => window.__game.config()!.game_id);
  await page.locator("#again").click();
  await expect(page.locator("#end")).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.__game.lines().length)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.__game.config()!.game_id)).not.toBe(id1);
  expect(errors).toEqual([]);
});

test("auto win, no calls and tsumogiri play a whole game without asking", async ({ page }) => {
  await page.addInitScript(() => {
    for (const k of ["autoWin", "noCalls", "autoDiscard"]) localStorage.setItem(`game.${k}`, "1");
  });
  const errors = await open(page, "seed=0x8&seat=2&botdelay=0&anim=0");
  await expect.poll(() => page.evaluate(() => window.__game.over()), { timeout: 30_000 }).toBe(true);
  const sent = await page.evaluate(() => window.__game.sent());
  expect(sent.length).toBeGreaterThan(0);
  // ツモ切り・和了・見送りだけ（立直・鳴き・手出しはしない）
  for (const a of sent) expect(a === "tsumo" || a === "ron" || a === "pass" || /^dahai:[^:]+:tsumogiri$/.test(a), a).toBe(true);
  expect(errors).toEqual([]);
});

test("a wrong action is refused and the game goes on", async ({ page }) => {
  const s = scenario("reach_and_win");
  await open(page, q(s));
  await expect.poll(() => choices(page)).not.toBeNull();
  // 三麻にない 5m の打牌（選択肢にない）と、読めない表記
  await page.evaluate(() => window.__game.rawAct("dahai:5m"));
  await page.evaluate(() => window.__game.rawAct("nonsense"));
  await expect.poll(() => page.evaluate(() => window.__game.rejected())).toEqual(["dahai:5m", "nonsense"]);
  await page.locator("#error").evaluate((e) => (e.textContent = ""));
  await play(page, s);
});

test("tsumogiri discards flash for 2 seconds and then return (GAME_UI 4)", async ({ page }) => {
  const s = scenario("exhaustive_draw");
  await open(page, `seed=${s.seed}&seat=${s.seat}&botdelay=0&hideseed=1`);
  // ツモ切りの打牌を 1 つ送る
  for (const a of s.actions) {
    await expect.poll(() => choices(page), { timeout: 20_000 }).not.toBeNull();
    await perform(page, a);
    if (a.endsWith(":tsumogiri") && a.startsWith("dahai:")) break;
  }
  // 河のツモ切りは、ずっと暗くはしない（class は river-tsumogiri-flash）
  expect(await page.locator("#table .river-tsumogiri").count()).toBe(0);
  await expect(page.locator("#table .river-tsumogiri-flash").first()).toBeAttached();
  await expect(page.locator('#table [data-flash="drawn"]').first()).toBeAttached();
  await expect(page.locator('#table .river-tsumogiri-flash[data-flash="drawn"]')).toHaveCount(0, { timeout: 6000 });
});

test("the screen only receives what the human seat may see (no wall, no other hands, no other draws)", async ({ page }) => {
  for (const name of ["kakan", "kita_drawn", "exhaustive_draw"]) {
    const s = scenario(name);
    await open(page, q(s));
    await play(page, s);
    const msgs = (await page.evaluate(() => (window as unknown as { __workerMessages: Record<string, unknown>[] }).__workerMessages)).filter((m) => m.type === "update");
    expect(msgs.length).toBeGreaterThan(5);
    for (const m of msgs) {
      const text = JSON.stringify(m);
      // 相手の判断についての欄（前の waiting など）がなく、打牌は必ず最後の行（GAME_PROTOCOL §5.1）
      expect(Object.keys(m).sort()).toEqual(["choices", "events", "from", "over", "states", "type", "uses"]);
      const types = (m.events as Line[]).map((e) => e.type);
      if (types.includes("dahai")) expect(types.indexOf("dahai")).toBe(types.length - 1);
      for (const bad of ['"pile"', "wall_salt", "game_seed"]) expect(text, `${name}: ${bad}`).not.toContain(bad);
      for (const e of m.events as Line[]) {
        if (e.type === "kyoku_start") {
          expect(e.wall).toBeUndefined();
          (e.tehais as string[][]).forEach((h, i) => {
            if (i !== s.seat) expect(h.every((t) => t === "?")).toBe(true);
          });
        }
        if (e.type === "tsumo" && e.actor !== s.seat) expect(e.pai).toBe("?");
      }
      for (const st of m.states as { result: unknown; seats: { seat: number; hand: string[]; drawn: string | null }[] }[]) {
        if (st.result) continue;
        for (const x of st.seats) {
          if (x.seat === s.seat) continue;
          expect(x.hand.every((t) => t === "?")).toBe(true);
          expect(x.drawn === null || x.drawn === "?").toBe(true);
        }
      }
    }
  }
});

test("RuleBot against RuleBot for 200 games inside the worker: never stuck, no exceptions", async ({ page }) => {
  test.setTimeout(240_000);
  await open(page, "botdelay=0&anim=0");
  const r = await page.evaluate(() => window.__game.selfplay(200, 1000));
  expect(r.errors).toEqual([]);
  expect(r.games).toBe(200);
  expect(Object.values(r.ends).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(200);
  console.log(`selfplay: ${JSON.stringify(r)}`);
});

test("by default the next move comes 0.4-1.0 s after a discard and 0.3-0.7 s after an opponent's draw (GAME_UI 9.7)", async ({ page }) => {
  const s = scenario("exhaustive_draw");
  await open(page, `seed=${s.seed}&seat=${s.seat}&anim=0&hideseed=1`);
  for (const a of s.actions.slice(0, 5)) {
    await expect.poll(() => choices(page), { timeout: 20_000 }).not.toBeNull();
    await perform(page, a);
  }
  await expect.poll(() => choices(page), { timeout: 20_000 }).not.toBeNull();
  // 対局の途中では、判断の時間の記録を渡さない（相手が判断したことが分かるため）
  expect(await page.evaluate(() => window.__game.timing().then(() => "given", (e: unknown) => String(e)))).toContain("only after the game ends");
  const got = await page.evaluate(() => {
    const w = window as unknown as { __workerTimes: number[]; __workerMessages: { type: string; events: { type: string; actor?: number }[]; choices: string[] | null }[] };
    return w.__workerMessages.map((m, i) => ({ t: w.__workerTimes[i]!, type: m.type, last: m.events?.at(-1), asked: !!m.choices })).filter((m) => m.type === "update");
  });
  const gaps = { discard: [] as number[], turn: [] as number[] };
  got.slice(0, -1).forEach((m, i) => {
    if (m.asked) return;
    const kind = m.last!.type === "dahai" ? "discard" : m.last!.type === "tsumo" || m.last!.type === "pon" ? "turn" : null;
    if (kind) gaps[kind].push(got[i + 1]!.t - m.t);
  });
  console.log(`gaps: ${JSON.stringify(gaps)}`);
  expect(gaps.discard.length).toBeGreaterThanOrEqual(8);
  expect(gaps.turn.length).toBeGreaterThanOrEqual(5);
  // 下は待ちの最短（メッセージの受け取りのずれ 30 ms）。上は遅い機械でも落ちないようにゆるくする（分布は engine の vitest で確かめる）
  for (const g of gaps.discard) expect(g).toBeGreaterThanOrEqual(370);
  for (const g of gaps.turn) expect(g).toBeGreaterThanOrEqual(270);
  for (const g of [...gaps.discard, ...gaps.turn]) expect(g).toBeLessThan(2500);
});
