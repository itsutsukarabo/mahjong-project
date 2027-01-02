// 選ぶモード（GAME_UI §9.1・§9.3・§9.4、段 S1-1c）：決まった局面の全部の判断で、ボタンの並び・選べる牌・キャンセルを確かめながら打つ
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test, hang } from "./guard";
import { kindOf, onFailure, perform, pickTile } from "./game-actions";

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
  test.setTimeout(hang(240_000));
  const seen: Record<string, number> = {};
  const count = (k: string) => (seen[k] = (seen[k] ?? 0) + 1);
  for (const s of ALL.filter((x) => !x.length)) {
    const errors = await open(page, s);
    for (const a of s.actions) {
      await ready(page);
      const before = await look(page);
      const ch = before.choices!;
      const kinds = ORDER.filter((k) => ch.some((c) => kindOf(c) === k));
      // 「全抜き」は抜ける牌が 2 枚以上のときだけ、「抜き」の右（エンジンの数えた nuki_all）
      const all = await page.evaluate(() => window.__game.nukiAll());
      if (all >= 2) kinds.splice(kinds.indexOf("nuki") + 1, 0, "nukiAll");
      expect(before.buttons.map((b) => b.kind), `${s.name} ${ch}`).toEqual(kinds);
      if (all >= 2) count("nuki all");
      // 鳴かれる牌の印は、応答を聞かれているときだけ 1 枚
      expect(before.called.length, `${s.name} ${ch}`).toBe(ch.includes("pass") ? 1 : 0);
      if (ch.includes("pass")) {
        expect(before.hand.every((t) => t.state === null && !t.on)).toBe(true);
        count(`called ${before.called[0]!.split(":")[0]}`);
      }
      for (const b of before.buttons) {
        if (b.kind === "nukiAll") continue;
        const ways = ch.filter((c) => kindOf(c) === b.kind);
        // 道が 1 つなら、押すとその行動。2 つ以上なら選ぶモード
        expect(b.action).toBe(ways.length === 1 ? ways[0] : null);
        count(`${b.kind} ${ways.length === 1 ? "at once" : "mode"}`);
        if (ways.length === 1) continue;
        await page.locator(`#controls button[data-kind="${b.kind}"]`).click();
        const m = await look(page);
        expect(m.buttons.map((x) => x.label)).toEqual(b.kind === "nuki" && all >= 2 ? ["全抜き", "キャンセル"] : ["キャンセル"]);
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
  for (const k of ["reach mode", "kan mode", "kan at once", "pon mode", "pon at once", "nuki mode", "nuki at once", "nuki all", "called r", "called k"]) expect(seen[k] ?? 0, k).toBeGreaterThan(0);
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

test("nuki: the button appears only over the picked norths, in the row of the buttons, clear of the others; picking both takes both", async ({ page }) => {
  const s = scenario("kita_drawn");
  await open(page, s);
  await until(page, s, (_, ch) => ch.includes("kita") && ch.includes("kita:tsumogiri"));
  // 手牌の北とツモった北：「全抜き」で 2 枚
  expect(await page.evaluate(() => window.__game.nukiAll())).toBe(2);
  await page.locator('#controls button[data-kind="nuki"]').click();
  await expect(page.locator("#hint")).toContainText("抜く北を選んで");
  const over = async (m: Awaited<ReturnType<typeof look>>) => {
    const picked = m.hand.filter((t) => t.state === "selected");
    const [x, y, w, h] = m.buttons[0]!.r as [number, number, number, number];
    const next = m.buttons[1]!.r as [number, number, number, number];
    expect([y, w, h]).toEqual([840, 132, 52]);
    // 選んだ牌たちの中心の真上。右に寄っていれば、「全抜き」の左（間 8px）で止まる
    const left = Math.min(...picked.map((t) => t.r[0]!));
    const right = Math.max(...picked.map((t) => t.r[0]! + t.r[2]!));
    expect(Math.abs(x - Math.min((left + right) / 2 - 66, next[0] - 8 - 132))).toBeLessThanOrEqual(1);
    return picked.length;
  };
  for (const [drawn, action] of [[true, "kita:tsumogiri"], [false, "kita"]] as const) {
    await pickTile(page, "N", drawn);
    await expect(page.locator("#hint")).toHaveText("");
    const m = await look(page);
    const both = action === "kita";
    expect(m.buttons.map((b) => [b.label, b.action])).toEqual([["抜き", both ? "kita:tsumogiri+kita" : action], ["全抜き", null], ["キャンセル", null]]);
    expect(await over(m)).toBe(both ? 2 : 1);
  }
  // 1 枚外すと、残りの 1 枚
  await page.locator('#table .slot[data-action="dahai:N:tsumogiri"]').click();
  expect((await look(page)).buttons[0]!.action).toBe("kita");
  await pickTile(page, "N", true);
  // 窓の大きさを変えても、選んだ牌とボタンは残る
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect.poll(() => page.evaluate(() => window.__game.scale())).toBeCloseTo(2 / 3, 9);
  await expect(page.locator('#table .slot[data-state="selected"]')).toHaveCount(2);
  await page.locator("#controls button[data-over]").click();
  await expect.poll(() => page.evaluate(() => window.__game.sent().at(-1))).toBe("nuki:kita+kita:tsumogiri");
  // 局を進める側が 1 枚ずつ抜く（ツモった北が先）。続けて抜く間は選択肢を出さない
  await page.waitForFunction(() => window.__game.choices() !== null || window.__game.over());
  const mine = (await page.evaluate(() => window.__game.lines())).filter((l) => l.type === "kita" && l.actor === s.seat);
  expect(mine.map((l) => l.tsumogiri)).toEqual([true, false]);
});

test("nuki on a tile-set table (T4e): a gold north and a plain north are picked by their own names, and the gold one is pulled as Ng", async ({ page }) => {
  // 天鳳四麻に北抜きと、効果 4（和了に使える抜き牌）の付いた北 黒 2・金 2（フィーバーの T4e-ii〔10f73225〕で北抜き × tiles.set が使える）。
  // 種 0xf は親（人）の配牌に金の北と黒の北が 1 枚ずつ（天鳳三麻は萬子の欄が固定なので牌の設定を使えない）
  const kinds = [..."mps"].flatMap((x) => [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}${x}`)).concat(["E", "S", "W", "N", "P", "F", "C"]);
  const set = kinds.map((t) => ({ tile: t, color: "plain", count: t === "N" ? 2 : 4, effects: t === "N" ? [[4, 1]] : ([] as number[][]) }));
  set.splice(kinds.indexOf("N") + 1, 0, { tile: "N", color: "gold", count: 2, effects: [[4, 1]] });
  const edits = { "kita.mode": "nukidora", "tiles.red_fives.m": 0, "tiles.red_fives.p": 0, "tiles.red_fives.s": 0, "tiles.set": set };
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript((e) => localStorage.setItem("game.ruleEdits", JSON.stringify({ base: "tenhou-yonma", edits: e })), edits);
  await page.goto("/game.html?autostart=1&seed=0xf&seat=0&botdelay=0&anim=0&hideseed=1&time=none&rules=tenhou-yonma");
  await ready(page);
  const choices = (await page.evaluate(() => window.__game.choices()))!;
  expect(choices.filter((c) => c.startsWith("kita"))).toEqual(["kita:Ng", "kita:N"]);
  // 金の北は金の絵、黒の北は黒の絵（render-2d の data-face、配信の 894a7c38：描いた絵のファイルの名前。色の違う絵・裏はここで落ちる）
  const faces = () => page.evaluate(() => Object.fromEntries(["Ng", "N"].map((t) => [t, [...document.querySelectorAll<HTMLElement>(`#table .slot[data-action="dahai:${t}"] .tile`)].map((e) => e.dataset.face ?? "")])));
  // 色の牌の一枚絵は卓のルールを読んでから作り直す（render-2d の useTableRules）ので、初めの一瞬は金の北が裏で描かれる。作り直した後を待つ
  await expect.poll(faces).toEqual({ Ng: ["Pei-Gold"], N: ["Pei"] });
  await page.locator('#controls button[data-kind="nuki"]').click();
  await expect(page.locator("#hint")).toContainText("抜く北を選んで");
  // 選んだ牌の名前のままの行動（金の北は kita:Ng、黒の北は kita:N）
  await pickTile(page, "Ng");
  expect((await look(page)).buttons[0]!.action).toBe("kita:Ng");
  await pickTile(page, "N");
  expect((await look(page)).buttons[0]!.action).toBe("kita:Ng+kita:N");
  await page.locator('#table .slot[data-action="dahai:N"]').click();
  expect((await look(page)).buttons[0]!.action).toBe("kita:Ng");
  await page.locator("#controls button[data-over]").click();
  await expect.poll(() => page.evaluate(() => window.__game.sent().at(-1))).toBe("kita:Ng");
  await page.waitForFunction(() => window.__game.choices() !== null || window.__game.over());
  const mine = (await page.evaluate(() => window.__game.lines())).filter((l) => l.type === "kita" && l.actor === 0);
  expect(mine.map((l) => (l as { pai?: string }).pai)).toEqual(["Ng"]);
  // 抜いた金の北は、人の席の抜き牌の所に金の絵で並ぶ（手牌の金の北はなくなる）
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('#table .tile[data-face="Pei-Gold"]')].map((e) => e.closest(".slot") === null))).toEqual([true]);
  await expect.poll(faces).toEqual({ Ng: [], N: ["Pei"] });
  // 抜いた後も、黒の北は選択肢に残る
  expect((await page.evaluate(() => window.__game.choices()))?.filter((c) => c.startsWith("kita"))).toContain("kita:N");
  expect(errors).toEqual([]);
});

test("nuki all: one press takes every north held, one by one, then asks again", async ({ page }) => {
  const s = scenario("kita_drawn");
  await open(page, s);
  await until(page, s, (_, ch) => ch.includes("kita") && ch.includes("kita:tsumogiri"));
  const seat = s.seat;
  const n = (await page.evaluate(() => window.__game.lines())).length;
  const b = page.locator('#controls button[data-kind="nukiAll"]');
  await expect(b).toHaveText("全抜き");
  // 並びは「抜き」の右、大きさはほかのボタンと同じ
  const r = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#controls button")].map((e) => [e.dataset.kind, e.getBoundingClientRect().width, e.getBoundingClientRect().height]));
  expect(r.map((x) => x[0])).toEqual(["nuki", "nukiAll"]);
  expect(r[1]!.slice(1)).toEqual([132, 52]);
  await b.click();
  await expect.poll(() => page.evaluate(() => window.__game.sent().at(-1))).toBe("nuki:all");
  await page.waitForFunction(() => window.__game.choices() !== null || window.__game.over());
  const after = (await page.evaluate(() => window.__game.lines())).slice(n) as { type: string; actor?: number; tsumogiri?: boolean; rinshan?: boolean }[];
  // 抜き → 嶺上のツモ → 抜き → 嶺上のツモ（カンドラがあれば間に入る）
  const own = after.filter((l) => l.actor === seat && (l.type === "kita" || l.type === "tsumo")).slice(0, 4);
  expect(own.map((l) => `${l.type}${l.type === "kita" ? (l.tsumogiri ? ":d" : ":h") : l.rinshan ? ":r" : ""}`)).toEqual(["kita:d", "tsumo:r", "kita:h", "tsumo:r"]);
  expect(await page.evaluate(() => window.__game.nukiStopped())).toBe(false);
  expect(await page.evaluate(() => window.__game.rejected())).toEqual([]);
});

test("nuki all that stops: the engine says only that it stopped, and the screen asks", async ({ page }) => {
  const s = scenario("nuki_all_stopped");
  await open(page, s);
  const i = s.actions.indexOf("nuki:all");
  await until(page, s, (a) => a === "nuki:all");
  expect(await page.evaluate(() => window.__game.nukiAll())).toBeGreaterThanOrEqual(2);
  await perform(page, "nuki:all");
  await page.waitForFunction(() => window.__game.choices() !== null || window.__game.over());
  expect(await page.evaluate(() => window.__game.nukiStopped())).toBe(true);
  await expect(page.locator("#status")).toHaveText("全抜きを止めました");
  // 止まった番の続き（局面の残りの行動）
  for (const a of s.actions.slice(i + 1)) {
    await ready(page);
    await perform(page, a);
  }
  await page.waitForFunction(() => window.__game.over());
});


test("auto tsumo by effect 6 (T6): after the riichi the human is not asked, the win swaps the drawn gold N and 8s, and the window says why (C7)", async ({ page }, info) => {
  test.setTimeout(hang(300_000));
  // 天鳳四麻の牌の設定：東南西北の 2 枚ずつを金・効果 6（自動ツモ）に。種 0x17 の半荘で、人（席 0）が立直の後に金の北を引いて 8s として和了る
  // （エンジンを手元で打って探した。人は和了・立直・ツモ切り・見送りの順で選ぶ）
  const kinds = [..."mps"].flatMap((x) => [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}${x}`)).concat(["E", "S", "W", "N", "P", "F", "C"]);
  const gold = ["E", "S", "W", "N"];
  const set = kinds.flatMap((t) => (gold.includes(t) ? [{ tile: t, color: "plain", count: 2, effects: [] as number[][] }, { tile: t, color: "gold", count: 2, effects: [[6, 0]] }] : [{ tile: t, color: "plain", count: 4, effects: [] as number[][] }]));
  const edits = { "tiles.red_fives.m": 0, "tiles.red_fives.p": 0, "tiles.red_fives.s": 0, "tiles.set": set };
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: [] } }));
  await page.addInitScript((e) => localStorage.setItem("game.ruleEdits", JSON.stringify({ base: "tenhou-yonma", edits: e })), edits);
  await page.goto("/game.html?seed=0x17&seat=0&botdelay=0&anim=0&winwait=600000&winanim=0&hideseed=1&time=none&autostart=1&rules=tenhou-yonma&length=hanchan");
  await page.evaluate(() => window.__game.ready);
  let reached = -1;
  for (let n = 0; n < 2000; n++) {
    const x = await page
      .waitForFunction(() => {
        const g = window.__game;
        if (g.resultWindow()?.open) return "win";
        if (g.over()) return "over";
        return g.choices() ? "choose" : null;
      }, null, { timeout: hang(60_000) })
      .then((h) => h.jsonValue());
    if (x === "over") break;
    if (x === "win") {
      const h = await page.evaluate(() => (window.__game.lines() as { type: string; actor?: number; pai?: string; drawn?: string; event_idx: number }[]).filter((l) => l.type === "hora").at(-1)!);
      if (h.actor === 0 && h.drawn !== undefined) {
        expect([h.pai, h.drawn]).toEqual(["8s", "Ng"]);
        // 立直した後、この和了までに人の決めは出ていない（選択肢はツモ和了だけなので、人に聞かない）
        expect(reached).toBeGreaterThan(-1);
        const asked = await page.evaluate((from) => (window.__game.lines() as { type: string; actor?: number; event_idx: number }[]).filter((l) => l.type === "reach_accepted" && l.actor === 0).at(-1)!.event_idx < from, h.event_idx);
        expect(asked).toBe(true);
        // 和了牌の所は、引いた金の北と 8s を入れ替える（共通の部品の win-swap、白ポッチと同じ形）
        await expect.poll(() => page.$$eval("#table .win-swap [data-face]", (es) => es.map((e) => (e as HTMLElement).dataset.face).sort())).toEqual(["Pei-Gold", "Sou8"]);
        await expect(page.locator("#table .result .result-note")).toHaveText("金北を引いて、8索として自動でツモ和了（自動ツモの牌）");
        await page.screenshot({ path: info.outputPath("auto-tsumo.png") });
        return;
      }
      if (await page.locator("#winOk:not([disabled])").count()) await page.locator("#winOk").click();
      await page.waitForFunction(() => !window.__game.resultWindow()?.open, null, { timeout: hang(30_000) });
      continue;
    }
    const ch = await page.evaluate(() => window.__game.choices()!);
    const pick = ch.find((a) => /^(tsumo|ron|hora)/.test(a)) ?? ch.find((a) => a.startsWith("reach")) ?? ch.find((a) => a.startsWith("dahai:") && a.endsWith(":tsumogiri")) ?? ch.find((a) => a === "pass") ?? ch[0]!;
    if (pick.startsWith("reach")) reached = n;
    await page.evaluate((a) => window.__game.act(a), pick);
  }
  throw new Error("the human did not win by the auto tsumo");
});

test("a tile-set table never paints a colored tile without its picture at the start: the own hand has the gold north's face from the first paint (C5)", async ({ page }) => {
  // 前は、局の始めに一枚絵の作り直し（useTableRules、色の牌を足す）の前に卓を描き、色の牌が絵のないまま（data-face なし）で一瞬出ていた。
  // 自分の手牌（.slot）の牌に絵の名前のない時が 1 度でもあれば落ちる（描くたびの DOM の変わり目を、ページを開く前から見張る）
  const kinds = [..."mps"].flatMap((x) => [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}${x}`)).concat(["E", "S", "W", "N", "P", "F", "C"]);
  const set = kinds.map((t) => ({ tile: t, color: "plain", count: t === "N" ? 2 : 4, effects: t === "N" ? [[4, 1]] : ([] as number[][]) }));
  set.splice(kinds.indexOf("N") + 1, 0, { tile: "N", color: "gold", count: 2, effects: [[4, 1]] });
  const edits = { "kita.mode": "nukidora", "tiles.red_fives.m": 0, "tiles.red_fives.p": 0, "tiles.red_fives.s": 0, "tiles.set": set };
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript((e) => {
    localStorage.setItem("game.ruleEdits", JSON.stringify({ base: "tenhou-yonma", edits: e }));
    const w = window as unknown as { faceless: string[]; painted: number };
    w.faceless = [];
    w.painted = 0;
    new MutationObserver(() => {
      const hand = [...document.querySelectorAll<HTMLElement>("#table .slot .tile")];
      if (hand.length === 0) return;
      w.painted++;
      for (const t of hand) if (!t.dataset.face) w.faceless.push(t.closest<HTMLElement>(".slot")?.dataset.action ?? t.className);
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-face", "class"] });
  }, edits);
  await page.goto("/game.html?autostart=1&seed=0xf&seat=0&botdelay=0&anim=0&hideseed=1&time=none&rules=tenhou-yonma");
  await ready(page);
  // 種 0xf は親（人）の配牌に金の北が 1 枚（上の T4e のテストと同じ卓）
  await expect.poll(() => page.evaluate(() => document.querySelectorAll('#table .slot .tile[data-face="Pei-Gold"]').length)).toBe(1);
  const seen = await page.evaluate(() => {
    const w = window as unknown as { faceless: string[]; painted: number };
    return { faceless: w.faceless, painted: w.painted > 0 };
  });
  expect(seen).toEqual({ faceless: [], painted: true });
});
