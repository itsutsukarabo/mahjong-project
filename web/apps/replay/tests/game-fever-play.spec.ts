// フィーバー三麻の対局（GAME_UI §10.1、段 A2）：種と人の行動を決めた 1 局（tests/game-fever-scenarios.json。
// crates/mj-wasm/tests/fever_session.rs が作る）を画面の操作で最後まで打つ。相手は RuleBot。値は卓の状態（エンジンから来た欄）と比べる。PC の横画面だけ
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, hang, test } from "./guard";
import { expectWindows } from "./win-window";
import { expectUnder } from "./fever-stack";
import { checkMarks, watchFever } from "./fever-watch";
import { kindOf, onFailure, perform } from "./game-actions";
import { advance, toAsked } from "./test-clock";

test.use(onFailure);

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
    await page.waitForFunction(() => window.__game.choices() !== null, null, { timeout: hang(30_000) });
    // 出ているボタンは、エンジンの選択肢と印のとおりの種類だけ
    const at = await page.evaluate(() => ({
      choices: window.__game.choices()!,
      marks: window.__game.feverReaches(),
      buttons: [...document.querySelectorAll<HTMLElement>("#controls button")].map((e) => e.dataset.kind!),
    }));
    expect(at.marks).not.toBeNull();
    expect([...at.buttons.filter((k) => k !== "nukiAll")].sort()).toEqual([...new Set(at.choices.filter((c) => !c.startsWith("dahai:")).map((c) => kindOf(c, at.marks)))].sort());
    await before(a);
    await perform(page, a);
  }
  await page.waitForFunction(() => window.__game.over(), null, { timeout: hang(60_000) });
}

for (const name of ["own_fever", "other_fever", "plain_win"]) {
  test(`play a fever game on the screen: ${name}`, async ({ page }, info) => {
    test.setTimeout(hang(120_000));
    const errors = watch(page);
    const s = scenario(name);
    const drawn = await watchFever(page);
    await play(page, s);
    // 発動の後は、局が終わるまでずっと帯と 3 席の印が出ている。前は 1 つも出ていない
    const seen = await drawn();
    const on = checkMarks(seen);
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
    // 宣言の行から「フィーバーリーチ」の知らせ。まとめでは和了より前の行
    const said = seen.findIndex((d) => d.declared.some((x) => x !== null));
    const kinds = await box.locator("li").evaluateAll((es) => es.map((e) => (e as HTMLElement).dataset.kind));
    if (name === "plain_win") expect([said, kinds.includes("reach"), seen.some((d) => d.notes.length > 0)]).toEqual([-1, false, false]);
    else {
      expect(seen[said]!.type).toBe("reach");
      expect(seen.slice(0, said).flatMap((d) => d.notes)).toEqual([]);
      expect(seen[said]!.notes).toEqual([expect.stringMatching(seen[said]!.declared.includes(true) ? /ダブルフィーバーリーチ$/ : /[^ル]フィーバーリーチ$/)]);
      expect(kinds[0]).toBe("reach");
      expect(await box.locator("li").first().textContent()).toMatch(/ (ダブル)?フィーバーリーチ$/);
    }
    const horas = kinds.filter((k) => k === "hora").length;
    expect(horas).toBeGreaterThanOrEqual(name === "own_fever" ? 2 : 1);
    expect(kinds).toContain("rake");
    expect(kinds.filter((k) => k === "draw").length).toBe(name === "plain_win" ? 0 : 1);
    await expect(box).not.toContainText("符");
    // アリスのヒットの数は牌譜の欄（v0.7）から：「ヒット —」は残らない
    await expect(box).not.toContainText("—");
    if (name === "plain_win") {
      await expect(box).toContainText(/ヒット \d+ × \d+ 点/);
      // 立直の後の和了は自動（人は「ロン」「ツモ」を選ばない）。和了したのは人の席
      expect(s.actions.filter((a) => a === "ron" || a === "tsumo")).toEqual([]);
      expect(await page.evaluate(() => window.__game.lines().filter((e) => e.type === "hora").map((e) => e.actor))).toEqual([s.seat]);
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

for (const name of ["own_fever", "other_fever"]) {
  test(`the end is one screen (③-5): the summary is inside the end window with the ranks; the band and the seat marks stay under it: ${name}`, async ({ page }, info) => {
    test.setTimeout(hang(120_000));
    const errors = watch(page);
    await play(page, scenario(name));
    // 局のまとめは終わりの窓の中（見出し → まとめ → 順位の表 → ボタン）。別の窓・「閉じる」はない（GAME_FRIEND_FLOW §4 第5版）
    const end = page.locator("#table [data-part=game-end]");
    await expect(end).toBeVisible();
    await expect(end).toHaveClass(/result-final-parts/);
    await expect(end.locator("#fever-summary")).toBeVisible();
    await expect(page.locator("#fever-summary")).toHaveCount(1);
    await expect(page.locator("#fever-summary-close, .fv-summary")).toHaveCount(0);
    expect(await end.evaluate((e) => [...e.children].map((c) => (c as HTMLElement).dataset.part ?? c.className))).toEqual(["result-head", "fever-summary", expect.stringMatching(/^final-table/), "result-buttons"]);
    // 1 人用のボタンは今のまま。オンラインの通算成績の場所はない
    expect(await end.locator(".result-buttons button").evaluateAll((es) => es.map((e) => e.id))).toEqual(["again", "rechoose", "save", "openReplay", "endTitle"]);
    await expect(end.locator("#endStats")).toHaveCount(0);
    // 帯 1 つと 3 席の印は、窓が出ても消さずに残り、窓の下に隠れる
    await expectUnder(page, "#table [data-part=game-end]", { parts: 4, overlaps: 1 });
    await page.screenshot({ path: info.outputPath("end.png") });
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
  // 宣言の知らせは、宣言の行からロンまで出ている（帯・印とは別）。まとめにも宣言とロンが順に並ぶ
  const said = seen.findIndex((d) => d.type === "reach" && d.declared.some((x) => x !== null));
  expect(said).toBeGreaterThan(0);
  for (const [i, d] of seen.entries()) if (d.type !== "kyoku_end" && d.type !== "game_end") expect(d.notes.length, `${i} ${d.type}`).toBe(i >= said ? 1 : 0);
  expect(seen[said]!.notes[0]).toMatch(/フィーバーリーチ$/);
  expect(await page.locator("#fever-summary li").first().textContent()).toMatch(/フィーバーリーチ$/);
  const kinds = await page.locator("#fever-summary li").evaluateAll((es) => es.map((e) => (e as HTMLElement).dataset.kind));
  expect(kinds.slice(0, 2)).toEqual(["reach", "hora"]);
  expect(kinds.filter((k) => k === "hora")).toHaveLength(1);
  expect(errors).toEqual([]);
});

/**
 * 画面に届く選択肢を差し替える（ボタンの見た目だけの確かめ。局では起きにくい組を出すため）。手牌の牌から、ふつう 2・フィーバー 2・ダブル 1〜2 の立直を作る
 */
async function forge(page: Page, kinds: string[]): Promise<void> {
  await page.addInitScript((want) => {
    const data = Object.getOwnPropertyDescriptor(MessageEvent.prototype, "data")!;
    const done = new WeakSet<object>();
    Object.defineProperty(MessageEvent.prototype, "data", {
      configurable: true,
      get(this: MessageEvent) {
        const m = data.get!.call(this) as { type?: string; choices?: string[] | null; fever_reaches?: Record<string, { double: boolean }>; nuki_all?: number } | null;
        if (m?.type !== "update" || !m.choices?.some((c) => c.startsWith("dahai:")) || done.has(m)) return m;
        done.add(m);
        const dahai = m.choices.filter((c) => c.startsWith("dahai:"));
        const reach = [...new Set(dahai.filter((c) => !c.endsWith(":tsumogiri")))].map((c) => c.replace("dahai", "reach"));
        const use: string[] = [];
        const marks: Record<string, { double: boolean }> = {};
        if (want.includes("reach")) use.push(...reach.slice(0, 2));
        if (want.includes("feverReach")) for (const a of reach.slice(2, 4)) (use.push(a), (marks[a] = { double: false }));
        if (want.includes("doubleReach")) for (const a of reach.slice(4, 6)) (use.push(a), (marks[a] = { double: true }));
        if (want.includes("tsumo")) use.push("tsumo");
        if (want.includes("kan")) use.push("ankan:1s");
        if (want.includes("nuki")) use.push("kita:1m");
        m.choices = [...dahai, ...use];
        m.fever_reaches = marks;
        m.nuki_all = want.includes("nukiAll") ? 2 : 0;
        return m;
      },
    });
  }, kinds);
  await page.goto("/game.html?rules=fever-sanma&seed=0x10&seat=0&botdelay=0&hideseed=1&time=none&autostart=1&anim=0");
  await page.waitForFunction(() => window.__game?.choices()?.some((c) => c.startsWith("dahai:")), null, { timeout: hang(30_000) });
  expect(await page.locator("#controls button").evaluateAll((es) => es.map((e) => (e as HTMLElement).dataset.kind))).toEqual(kinds);
}
const ALL7 = ["tsumo", "reach", "feverReach", "doubleReach", "kan", "nuki", "nukiAll"];

for (const [w, h] of [[1920, 1080], [1280, 720]] as const) {
  test(`no button's name is cut or covered, also with all seven at once (${w}×${h})`, async ({ page }, info) => {
    const errors = watch(page);
    await page.setViewportSize({ width: w, height: h });
    for (const kinds of [ALL7, ALL7.slice(1), ["reach", "feverReach"], ["doubleReach", "nuki"]]) {
      await forge(page, kinds);
      if (kinds === ALL7) await page.screenshot({ path: info.outputPath("seven.png") });
      const got = await page.locator("#controls button").evaluateAll((es) =>
        es.map((e) => {
          const b = e.getBoundingClientRect();
          const k = b.width / (e as HTMLElement).offsetWidth;
          const edge = parseFloat(getComputedStyle(e).borderLeftWidth) * k;
          const r = document.createRange();
          r.selectNodeContents(e);
          // 縦は字そのものの高さ（字体の行の高さは字より広い）
          const em = parseFloat(getComputedStyle(e).fontSize) * k;
          const text = [...r.getClientRects()].filter((x) => x.width > 0).map((x) => ({ left: x.left, right: x.right, top: (x.top + x.bottom - em) / 2, bottom: (x.top + x.bottom + em) / 2 }));
          // 隅のキー：右下から 6・2px
          const key = getComputedStyle(e, "::after");
          const [kw, kh] = [parseFloat(key.width) * k, parseFloat(key.height) * k];
          const corner = { left: b.right - edge - 6 * k - kw, top: b.bottom - edge - 2 * k - kh };
          return {
            name: e.textContent,
            lines: new Set(text.map((x) => Math.round(x.top))).size,
            inside: text.every((x) => x.left >= b.left + edge - 0.5 && x.right <= b.right - edge + 0.5 && x.top >= b.top + edge - 0.5 && x.bottom <= b.bottom - edge + 0.5),
            underKey: text.some((x) => x.right > corner.left + 0.5 && x.bottom > corner.top + 2 * k),
            x: [b.left, b.right],
          };
        }),
      );
      const what = kinds.join("+");
      expect(got.filter((g) => !g.inside).map((g) => g.name), `${what}: cut`).toEqual([]);
      expect(got.filter((g) => g.underKey && g.lines === 2).map((g) => g.name), `${what}: under the key`).toEqual([]);
      expect(got.map((g) => [g.name, g.lines]), what).toEqual(
        kinds.map((k) => [{ tsumo: "ツモ", reach: "リーチ", feverReach: "フィーバーリーチ", doubleReach: "ダブルフィーバーリーチ", kan: "カン", nuki: "抜き", nukiAll: "全抜き" }[k], /fever|double/.test(k) ? 2 : 1]),
      );
      // 隣のボタン・自分の札・持ち時間に重ならない
      got.forEach((g, i) => i > 0 && expect(g.x[0]!, what).toBeGreaterThan(got[i - 1]!.x[1]!));
      const plate = await page.evaluate(() => {
        const s = window.__game.scale();
        const r = window.__game.screen()!.rects["plate-self"]!;
        return (r.x + r.w) * s + document.querySelector("#screen")!.getBoundingClientRect().left;
      });
      expect(got[0]!.x[0]!, what).toBeGreaterThanOrEqual(plate);
    }
    expect(errors).toEqual([]);
  });
}

test("R, F and Shift+F go to their own buttons, and each narrows the tiles to its own", async ({ page }) => {
  await forge(page, ["reach", "feverReach", "doubleReach"]);
  const { choices, marks } = await page.evaluate(() => ({ choices: window.__game.choices()!, marks: window.__game.feverReaches()! }));
  expect(await page.locator("#controls button").evaluateAll((es) => es.map((e) => (e as HTMLElement).dataset.key))).toEqual(["R", "F", "⇧F"]);
  for (const [key, kind, hint] of [["KeyR", "reach", "立直して切る牌"], ["KeyF", "feverReach", "フィーバーリーチで切る牌"], ["Shift+KeyF", "doubleReach", "ダブルフィーバーリーチで切る牌"]] as const) {
    await page.keyboard.press(key);
    expect(await page.evaluate(() => window.__game.mode())).toBe(kind);
    await expect(page.locator("#hint")).toContainText(hint);
    const on = await page.$$eval('#table .slot[data-enabled="1"]', (es) => [...new Set(es.map((e) => (e as HTMLElement).dataset.action!.replace("dahai", "reach")))].sort());
    expect(on).toEqual(choices.filter((c) => c.startsWith("reach:") && kindOf(c, marks) === kind).sort());
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => window.__game.mode())).toBeNull();
  }
});

test("without a fever reach there is no such button, and F does nothing", async ({ page }) => {
  await forge(page, ["reach"]);
  for (const key of ["KeyF", "Shift+KeyF"]) await page.keyboard.press(key);
  expect(await page.evaluate(() => [window.__game.mode(), window.__game.sent().length])).toEqual([null, 0]);
});

/** 局を進める側が開けた結果の窓が出て OK を押せるようになるまで、台本のとおりに打つ。出たらその和了、終われば null */
async function toWin(page: Page, actions: string[]): Promise<{ kyoku_idx: number; event_idx: number } | null> {
  for (;;) {
    const x = await page
      .waitForFunction(
        () => {
          const g = window.__game;
          const w = g.resultWindow();
          // 窓は、その和了まで描いてから出る。演出が終わって OK を押せるようになるまで待つ
          if (w) return w.open && document.querySelector("#winOk:not([disabled])") ? { kind: "win" as const, w } : null;
          if (g.over()) return { kind: "over" as const };
          return g.choices() ? { kind: "choose" as const } : null;
        },
        null,
        { timeout: hang(60_000) },
      )
      .then((h) => h.jsonValue());
    if (x!.kind === "over") return null;
    if (x!.kind === "win") return { kyoku_idx: x!.w.kyoku_idx, event_idx: x!.w.event_idx };
    await perform(page, actions.shift()!);
  }
}
const openFever = async (page: Page, s: Scenario, extra: string) => {
  await page.goto(`/game.html?rules=fever-sanma&seed=${s.seed}&seat=${s.seat}&botdelay=0&hideseed=1&time=none&autostart=1&${extra}`);
  await page.evaluate(() => window.__game.ready);
};

test("with the moves on, the alice tiles are flipped one by one in the window of the win; the points come after the last one", async ({ page }) => {
  test.setTimeout(hang(120_000));
  const errors = watch(page);
  const s = scenario("plain_win");
  await page.addInitScript(() => {
    const seen: { shown: string; points: boolean }[] = [];
    (window as unknown as { __alice: unknown[] }).__alice = seen;
    new MutationObserver(() => {
      const box = document.querySelector<HTMLElement>("#table .result[data-kind=hora]");
      if (!box) return;
      const shown = [...box.querySelectorAll<HTMLElement>(".alice-cell")].map((e) => e.dataset.shown).join("");
      const points = box.querySelector<HTMLElement>(".result-value")!.checkVisibility({ visibilityProperty: true });
      if (seen.at(-1)?.shown !== shown || seen.at(-1)?.points !== points) seen.push({ shown, points });
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
  // 局を終える和了の窓は OK でだけ進む（めくりが終わるまで待てる）
  await openFever(page, s, "anim=1&winwait=2000");
  const actions = [...s.actions];
  expect(await toWin(page, actions)).not.toBeNull();
  await expect(page.locator("#table .result")).toHaveAttribute("data-alice", "done");
  const seen = await page.evaluate(() => (window as unknown as { __alice: { shown: string; points: boolean }[] }).__alice);
  const n = seen[0]!.shown.length;
  expect(n).toBeGreaterThanOrEqual(2);
  // 1 枚ずつめくれ、点はめくり終わった後に出る（めくりの後に裏ドラなどの段があれば、その間は点がまだない）
  expect(seen.map((x) => x.shown).filter((x, i, a) => i === 0 || x !== a[i - 1])).toEqual(Array.from({ length: n + 1 }, (_, i) => "1".repeat(i) + "0".repeat(n - i)));
  expect(seen.filter((x) => x.points).every((x) => x.shown === "1".repeat(n))).toBe(true);
  expect(seen.at(-1)).toEqual({ shown: "1".repeat(n), points: true });
  // 決定のキー（Enter）で OK
  await page.keyboard.press("Enter");
  await expect(page.locator("#fever-summary")).toBeVisible();
  // 和了の窓は閉じ、残るのは終わりの画面（局のまとめはその中）だけ
  await expect(page.locator("#table .result:not([data-part=game-end])")).toHaveCount(0);
  await expect(page.locator("#table [data-part=game-end] #fever-summary")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a fever win that goes on closes 2 s after the show by itself; the window that ends the kyoku waits for OK, also after 30 s; no seconds are shown", async ({ page }) => {
  test.setTimeout(hang(120_000));
  const errors = watch(page);
  const s = scenario("own_fever");
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __labels: string[] }).__labels = seen;
    new MutationObserver(() => {
      const t = document.querySelector("#winOk")?.textContent ?? "";
      if (t !== (seen.at(-1) ?? "")) seen.push(t);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  // 局を進める側の時計はテストが進める。演出の待ちは 0（winanim=0）にして、演出の後の長さだけを測る（botdelay を決めたので、winwait で窓を出す）
  await openFever(page, s, "anim=0&winanim=0&winwait=2000&testclock=1");
  const actions = [...s.actions];
  const box = page.locator("#table .result");
  // 時計はテストが進めるので、窓が開くまで・選択肢が出るまで、待ちを 1 つずつ飛ばす（開いた窓の閉じる時刻へは飛ばさない）
  const toWindow = async () => {
    for (;;) {
      const st = await page.evaluate(() => (window.__game.resultWindow()?.open ? "win" : window.__game.choices() ? "choose" : window.__game.over() ? "over" : "wait"));
      if (st === "win") return;
      expect(st).not.toBe("over");
      if (st === "choose") await perform(page, actions.shift()!);
      else await advance(page, "next");
    }
  };
  let goingOn = 0;
  for (;;) {
    await toWindow();
    const hora = (await page.evaluate(() => window.__game.lines().at(-1)!)) as { type: string; continues?: boolean };
    await expect(page.locator("#winOk")).toHaveText("OK");
    if (hora.type !== "hora" || hora.continues !== true) break;
    goingOn++;
    // 局が続く和了：2 秒の手前までは出たまま、ちょうど 2 秒で閉じる
    const at = await page.evaluate(() => window.__game.resultWindow()!.event_idx);
    await advance(page, 1999);
    await expect(box).toHaveCount(1);
    expect(await page.evaluate(() => window.__game.resultWindow()?.event_idx)).toBe(at);
    await advance(page, 1);
    await expect.poll(() => page.evaluate(() => window.__game.resultWindow()?.event_idx ?? null)).not.toBe(at);
  }
  expect(goingOn).toBeGreaterThanOrEqual(1);
  // 局を終える和了・流局：30 秒たっても閉じない。OK で閉じる
  await advance(page, 30_000);
  await expect(box).toHaveCount(1);
  await expect(page.locator("#fever-summary")).toBeHidden();
  await page.locator("#winOk").click();
  await expect(page.locator("#fever-summary")).toBeVisible();
  // 出た字は「OK」だけ（数えはない）
  expect(new Set(await page.evaluate(() => (window as unknown as { __labels: string[] }).__labels.filter((x) => x !== "")))).toEqual(new Set(["OK"]));
  expect(actions).toEqual([]);
  expect(errors).toEqual([]);
});

test("choosing fever: one kyoku only, models are not offered, the note, the rules' own time, and the credits of the fever tiles", async ({ page }) => {
  const errors = watch(page);
  // 写しがなくても回る：天鳳三麻のモデル 1 つだけの一覧（フィーバー三麻では選べない。フィーバー ② のモデルは学習した：2026-12-31）
  const ok = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "model-manifest-ok.json"), "utf8"));
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: [{ id: "fit@u1", name: "fit@u1", role: "合う" }] } }));
  await page.route("**/models/fit@u1/manifest.json", (r) => r.fulfill({ json: ok }));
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
  await expect(page.locator("#modelsNote")).toHaveText("フィーバー三麻で使えるモデルがありません（相手は RuleBot です）");
  await expect(page.locator("#opp1 option[value='fit@u1']")).toBeDisabled();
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
  await expect(page.locator("#timeNow")).toHaveText("なし");
  // 天鳳三麻ではそのモデルを選べ、注意の文は出ない
  await expect(page.locator("#opp1 option[value='fit@u1']")).toBeEnabled();
  await expect(page.locator("#modelsNote")).toHaveText("");
  expect(await credits()).not.toContain("tiles-fever");
  expect(errors).toEqual([]);
});

test("the tenhou game is untouched: no fever layer", async ({ page }) => {
  await page.goto("/game.html?seed=0x1&seat=0&botdelay=0&anim=0&autostart=1");
  await page.waitForFunction(() => window.__game?.choices() !== null, null, { timeout: hang(30_000) });
  await expect(page.locator(".fv-layer, .fv-band, #fever-summary")).toHaveCount(0);
  await expect(page.locator("#autoNuki")).toHaveText("自動北抜き");
  // 北抜きのある卓は、天鳳三麻でも抜いた牌の欄がある（4 マス。Q-配信-12 の答え、オーナー 2027-01-02）
  await expect(page.locator("#table [data-part=nuki]")).toHaveCount(3);
  expect(await page.evaluate(() => window.__game.feverReaches())).toBeNull();
});

test("RuleBot games of fever in the worker all finish and pass the log check", async ({ page }) => {
  test.setTimeout(hang(120_000));
  await page.goto("/game.html");
  await page.evaluate(() => window.__game.ready);
  const r = await page.evaluate(() => window.__game.selfplay(50, 5000, undefined, "single", "fever-sanma"));
  expect(r.games).toBe(50);
});

// 和了のたびの結果の窓（GAME_UI §10.1.11、GAME_PROTOCOL §5.8）：Worker の中で待ち、OK で進む。
// 局が続く和了の待ちを 10 分にして、時間切れでは進まない形で見る（PC の忙しさに頼らない：GAME_UI §8.5）
test("a window after every win, over the band and the marks; only its own OK goes on, then the summary", async ({ page }, info) => {
  test.setTimeout(hang(120_000));
  const errors = watch(page);
  const s = scenario("own_fever");
  await openFever(page, s, "anim=0&winwait=600000");
  const actions = [...s.actions];
  const won: number[] = [];
  for (let at = await toWin(page, actions); at; at = await toWin(page, actions)) {
    const lines = await page.evaluate(() => window.__game.lines().length);
    const hora = (await page.evaluate(() => window.__game.lines().at(-1)!)) as { type: string; kyoku_idx: number; event_idx: number; actor: number; points: number };
    const box = page.locator("#table .result");
    await expect(box).toHaveCount(1);
    // フィーバーの局は、和了の後も続いて流局で終わることがある：その窓も OK まで
    if (hora.type === "ryukyoku") {
      expect([hora.kyoku_idx, hora.event_idx]).toEqual([at.kyoku_idx, at.event_idx]);
      await expect(box).toHaveAttribute("data-kind", "ryukyoku");
      await page.locator("#winOk").click();
      await page.waitForFunction((n) => window.__game.lines().length > n, lines);
      won.push(at.event_idx);
      continue;
    }
    expect([hora.type, hora.kyoku_idx, hora.event_idx]).toEqual(["hora", at.kyoku_idx, at.event_idx]);
    await expect(box.locator(".result-hora").last()).toHaveAttribute("data-actor", String(hora.actor));
    await expect(box.locator(".result-value").last()).toContainText(`＝ ${hora.points} 点`);
    await expect(box).not.toContainText("符");
    await expect(box.locator("button")).toHaveText(["OK"]);
    await page.screenshot({ path: info.outputPath(`win-${won.length}.png`) });
    await expectUnder(page, "#table .result", { parts: 4, overlaps: 0 });
    // 窓の間は、選択肢も押せる牌もない
    expect(await page.evaluate(() => [window.__game.choices(), document.querySelectorAll('#table .slot[data-enabled="1"]').length])).toEqual([null, 0]);
    // 前の和了への確認は捨てられる：局を進める側が次の頼み（断られる行動）に答えた後も、行は増えず、窓も出たまま
    const refused = await page.evaluate((w) => {
      window.__game.winOk({ ...w, event_idx: w.event_idx - 1 });
      window.__game.rawAct("pass");
      return window.__game.rejected().length;
    }, at);
    await page.waitForFunction((n) => window.__game.rejected().length > n, refused);
    expect(await page.evaluate(() => window.__game.lines().length)).toBe(lines);
    await expect(box).toHaveCount(1);
    // OK は、ボタンでも決定のキーでも
    if (won.length % 2 === 0) await page.locator("#winOk").click();
    else await page.keyboard.press("Enter");
    await page.waitForFunction((n) => window.__game.lines().length > n, lines);
    won.push(at.event_idx);
  }
  expect(actions).toEqual([]);
  expect(won.length).toBeGreaterThanOrEqual(2);
  expectWindows(await page.evaluate(() => window.__game.winWaits()), won.length);
  await expect(page.locator("#fever-summary")).toBeVisible();
  // 和了の窓は残らない（残るのは終わりの画面だけ）
  await expect(page.locator("#table .result:not([data-part=game-end])")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("two people win on one tile at a fever table: one window for each, in order, each with its own OK", async ({ page }, info) => {
  test.setTimeout(hang(120_000));
  const errors = watch(page);
  const s = scenario("double_ron");
  await openFever(page, s, "anim=0&winwait=600000");
  const actions = [...s.actions];
  type H = { type: string; event_idx: number; actor: number; target: number; points: number; deltas: number[] };
  const horas = () => page.evaluate(() => window.__game.lines().filter((l) => l.type === "hora")) as Promise<unknown> as Promise<H[]>;
  const box = page.locator("#table .result");
  const value = box.locator(".result-value");
  const shown = box.locator(".result-hora");

  // 1 人目：全部出る。2 人目のことは、行にも窓にもない
  expect(await toWin(page, actions)).not.toBeNull();
  const [one, ...none] = await horas();
  expect(none).toEqual([]);
  await expect(shown).toHaveCount(1);
  await expect(shown).toHaveAttribute("data-actor", String(one!.actor));
  await expect(value).toContainText(`＝ ${one!.points} 点`);
  await expect(page.locator("#winOk")).toHaveText("OK");
  await page.screenshot({ path: info.outputPath("win-0.png") });
  const first = (await box.locator(".result-deltas").innerText()).replace(/\s+/g, " ");
  await page.locator("#winOk").click();

  // 2 人目：1 人目は名前と点だけの行、2 人目が全部。点の移動は 2 人の合計。OK は押していない形に戻る
  await page.waitForFunction((n) => window.__game.winWaits().some((w) => w.event_idx === n && w.open) && document.querySelectorAll("#table .result .result-hora").length === 2 && !!document.querySelector("#winOk:not([disabled])"), one!.event_idx + 1);
  const two = (await horas())[1]!;
  expect([two.target, two.actor === one!.actor]).toEqual([one!.target, false]);
  await expect(shown.last()).toHaveAttribute("data-actor", String(two.actor));
  await expect(value).toHaveCount(1);
  await expect(value).toContainText(`＝ ${two.points} 点`);
  await expect(page.locator("#winOk")).toHaveText("OK");
  await page.screenshot({ path: info.outputPath("win-1.png") });
  expect((await box.locator(".result-deltas").innerText()).replace(/\s+/g, " ")).not.toBe(first);
  const paid = Math.abs(one!.deltas[one!.target]! + two.deltas[one!.target]!);
  await expect(box.locator(`.delta-row[data-seat="${one!.target}"] .delta-minus`)).toHaveText(new RegExp(`^\\D${paid}$`));
  await page.locator("#winOk").click();
  await expect(page.locator("#fever-summary")).toBeVisible();
  expect(actions).toEqual([]);
  expectWindows(await page.evaluate(() => window.__game.winWaits()), 2);
  expect(errors).toEqual([]);
});

test("a pause during the window stops the wait too; back to the same window", async ({ page }) => {
  const s = scenario("plain_win");
  await openFever(page, s, "anim=0&winwait=600000");
  const actions = [...s.actions];
  expect(await toWin(page, actions)).not.toBeNull();
  await page.keyboard.press("Escape");
  await expect(page.locator("#pauseCover")).toBeVisible();
  // 止めている間は、決定のキーは窓に届かない
  await page.locator("#menuClose").evaluate((e) => (e as HTMLElement).blur());
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(page.locator("#pauseCover")).toBeHidden();
  await expect(page.locator("#winOk")).toHaveText("OK");
  await page.locator("#winOk").click();
  await expect(page.locator("#fever-summary")).toBeVisible();
});

// ---- 聞かずに進む所（2026-12-18 の 3 つのキー、GAME_UI §9.8）：立直の後の抜き・和了、フィーバーの人の暗槓・抜き。
// エンジンが選択肢を 1 つにした所は人に聞かない：ボタンが出ず、判断の番号も持ち時間も使わない ----
interface Shot {
  /** 何が変わったときの控えか */
  what: "controls" | "clock";
  /** その時までに人が送った行動の数 */
  sent: number;
  /** 見えているボタンの種類 */
  kinds: string[];
  clock: string;
}
/** 操作の段（#controls）のボタンと持ち時間の表示（#clock）が変わるたびに控える */
async function watchControls(page: Page): Promise<() => Promise<Shot[]>> {
  await page.addInitScript(() => {
    const shots: unknown[] = [];
    (window as unknown as { __shots: unknown[] }).__shots = shots;
    document.addEventListener("DOMContentLoaded", () => {
      const controls = document.getElementById("controls")!;
      const clock = document.getElementById("clock")!;
      const shot = (what: string) => () =>
        shots.push({
          what,
          sent: window.__game?.sent().length ?? 0,
          kinds: [...controls.querySelectorAll<HTMLElement>("button")].filter((b) => !b.hidden && b.offsetParent !== null).map((b) => b.dataset.kind ?? ""),
          clock: clock.hidden ? "hidden" : (clock.dataset.state ?? ""),
        });
      new MutationObserver(shot("controls")).observe(controls, { childList: true, subtree: true, attributes: true });
      new MutationObserver(shot("clock")).observe(clock, { attributes: true, attributeFilter: ["data-state", "hidden"] });
    });
  });
  return () => page.evaluate(() => (window as unknown as { __shots: Shot[] }).__shots);
}
/** 持ち時間あり（1 手 30 秒・予備なし）で開き、台本の行動を最後まで画面から送る */
async function playTimed(page: Page, s: Scenario, extra = "anim=0", upTo = s.actions.length): Promise<void> {
  await page.goto(`/game.html?rules=fever-sanma&seed=${s.seed}&seat=${s.seat}&botdelay=0&hideseed=1&time=30.0,0.0&autostart=1&${extra}`);
  await page.evaluate(() => window.__game.ready);
  for (const a of s.actions.slice(0, upTo)) {
    await page.waitForFunction(() => window.__game.choices() !== null, null, { timeout: hang(30_000) });
    await perform(page, a);
  }
}
/**
 * 人が最後の行動を送った後：ボタンが 1 つも出ず、持ち時間の表示が自分の番（own・reserve）にならない。
 * 送った後でも、局を進める側が行動を受け取る前に出した最後の判断の時計（0.1 秒ごと、game-loop.ts）が遅れて届くことがある。
 * 局を進める側は行動を受け取ると必ず自分の番でない時計（decision null）を送るので、その表示より後だけを見る
 */
function expectNothingAsked(shots: Shot[], n: number): void {
  const sentNow = shots.filter((x) => x.sent >= n);
  const taken = sentNow.findIndex((x) => x.what === "clock" && x.clock === "others");
  expect(taken).toBeGreaterThanOrEqual(0);
  const late = sentNow.slice(0, taken);
  // 遅れて届くのは時計だけで、ボタンは送った時に消えている
  expect(late.filter((x) => x.what === "controls" && x.kinds.length > 0)).toEqual([]);
  const after = sentNow.slice(taken);
  expect(after.length).toBeGreaterThan(0);
  expect(after.filter((x) => x.what === "controls" && x.kinds.length > 0)).toEqual([]);
  expect(after.filter((x) => x.what === "clock" && (x.clock === "own" || x.clock === "reserve"))).toEqual([]);
}
type LogLine = { type: string; actor?: number; fever?: unknown; kyoku_idx: number; event_idx: number };

test("after a riichi, a tile to pull is pulled without asking: no 抜き nor 全抜き, no decision and no time; the description of 自動抜き says so", async ({ page }) => {
  test.setTimeout(hang(120_000));
  const errors = watch(page);
  const s = scenario("riichi_kita");
  const shots = await watchControls(page);
  await playTimed(page, s);
  await page.waitForFunction(() => window.__game.over(), null, { timeout: hang(60_000) });
  const lines = (await page.evaluate(() => window.__game.lines())) as LogLine[];
  const r = lines.findIndex((e) => e.type === "reach_accepted" && e.actor === s.seat);
  const pulls = lines.slice(r).filter((e) => e.type === "kita" && e.actor === s.seat);
  expect([r > 0, pulls.length > 0, pulls.every((e) => e.fever === undefined)]).toEqual([true, true, true]);
  // 人が送ったのは台本の行動だけ（立直の後の抜きは、エンジンが打った）
  expect(await page.evaluate(() => window.__game.sent())).toEqual(s.actions);
  expect(s.actions.at(-1)).toMatch(/^reach:/);
  expectNothingAsked(await shots(), s.actions.length);
  // 抜きドラの牌を切れない卓の説明の文（GAME_UI §9.8）。ツモ切りの説明は卓によらない
  await expect(page.locator("#autoNuki")).toHaveAttribute("title", "抜ける牌を引くたびに 1 枚ずつ抜く。立直の後は、この設定に関わらず必ず自動で抜く（Shift+4）");
  await expect(page.locator("#autoDiscard")).toHaveAttribute("title", "ツモった牌をそのまま切る。暗槓・抜きができる時も聞かずに切る（ツモ和了・ロンができるときは聞く）（Shift+3）");
  expect(errors).toEqual([]);
});

test("after a riichi, the win is not asked: it comes by itself and the window of the win is shown; the game goes on after OK", async ({ page }) => {
  test.setTimeout(hang(120_000));
  const errors = watch(page);
  const s = scenario("plain_win");
  const shots = await watchControls(page);
  await page.goto(`/game.html?rules=fever-sanma&seed=${s.seed}&seat=${s.seat}&botdelay=0&hideseed=1&time=30.0,0.0&autostart=1&anim=0&winwait=600000`);
  await page.evaluate(() => window.__game.ready);
  const actions = [...s.actions];
  const at = await toWin(page, actions);
  expect(actions).toEqual([]);
  expect(at).not.toBeNull();
  const hora = (await page.evaluate(() => window.__game.lines().at(-1)!)) as LogLine;
  expect([hora.type, hora.actor, hora.event_idx]).toEqual(["hora", s.seat, at!.event_idx]);
  await expect(page.locator("#table .result")).toHaveCount(1);
  expect(await page.evaluate(() => window.__game.choices())).toBeNull();
  expectNothingAsked(await shots(), s.actions.length);
  await page.locator("#winOk").click();
  await expect(page.locator("#fever-summary")).toBeVisible();
  expect(await page.evaluate(() => window.__game.sent())).toEqual(s.actions);
  expect(errors).toEqual([]);
});

test("a person in a riichi (not a fever) who can make a closed kan sees only カン, and clicking the drawn tile discards it", async ({ page }) => {
  test.setTimeout(hang(120_000));
  const errors = watch(page);
  const s = scenario("riichi_ankan");
  // 台本の最後は RuleBot の暗槓。その判断で、台本の代わりにツモ牌を押す（そこから先は台本と違う局になるので見ない）
  expect(s.actions.at(-1)).toMatch(/^ankan:/);
  await playTimed(page, s, "anim=0", s.actions.length - 1);
  await page.waitForFunction(() => window.__game.choices() !== null, null, { timeout: hang(30_000) });
  await expect(page.locator("#autoDiscard")).toHaveAttribute("aria-checked", "false");
  const choices = (await page.evaluate(() => window.__game.choices()))!;
  const discard = choices.filter((c) => c.startsWith("dahai:"));
  expect(choices.filter((c) => !c.startsWith("ankan:") && !c.startsWith("dahai:"))).toEqual([]);
  expect(discard).toHaveLength(1);
  expect(discard[0]).toMatch(/:tsumogiri$/);
  expect(await page.locator("#controls button").evaluateAll((es) => es.filter((e) => (e as HTMLElement).offsetParent !== null).map((e) => (e as HTMLElement).dataset.kind))).toEqual(["kan"]);
  // 押せる牌はツモ牌だけ
  await expect(page.locator('#table .slot[data-enabled="1"]')).toHaveCount(1);
  const n = await page.evaluate(() => window.__game.lines().length);
  await page.locator(`#table .slot[data-action="${discard[0]}"]`).click();
  await expect.poll(() => page.evaluate(() => window.__game.sent().at(-1))).toBe(discard[0]);
  // エンジンが受け取って、人のツモ切りの行が来る（断られない）
  await page.waitForFunction((d) => window.__game.lines().slice(d.n).some((e) => e.type === "dahai" && e.actor === d.seat && e.tsumogiri === true), { n, seat: s.seat }, { timeout: hang(30_000) });
  expect(await page.evaluate(() => window.__game.rejected())).toEqual([]);
  expect(errors).toEqual([]);
});

test("the person in fever is never asked: no buttons and no time, the tsumo, kan, pulls and wins come by themselves", async ({ page }) => {
  test.setTimeout(hang(120_000));
  const errors = watch(page);
  const s = scenario("own_fever");
  const shots = await watchControls(page);
  await playTimed(page, s);
  await page.waitForFunction(() => window.__game.over(), null, { timeout: hang(60_000) });
  const lines = (await page.evaluate(() => window.__game.lines())) as LogLine[];
  const on = lines.findIndex((e) => e.type === "reach_accepted" && e.actor === s.seat && typeof e.fever === "object" && e.fever !== null);
  expect(on).toBeGreaterThan(0);
  const mine = lines.slice(on + 1).filter((e) => e.actor === s.seat).map((e) => e.type);
  expect(mine.filter((t) => t === "hora").length).toBeGreaterThanOrEqual(2);
  expect(mine).toContain("dahai");
  expect(await page.evaluate(() => window.__game.sent())).toEqual(s.actions);
  expectNothingAsked(await shots(), s.actions.length);
  expect(errors).toEqual([]);
});

// ---- 牌譜 0.9 の表示（GAME_UI §10.1.12。絵は共通の部品：配信の 27ea3de・a0a693d）：抜きからの昇格の掛け声 2 つの順、
// 局が続く和了の後の手を表にする（hand_open）、ツモ和了の後にツモ切りした和了牌の赤い枠（tsumo_hora）、昇格の抜きへのロンの後 ----
interface Seen {
  kyoku: number;
  event: number;
  type: string;
  /** 席ごとに：描いた手牌の牌（裏は "?"）・卓の状態の手・hand_open・fever_reach・fever・tsumogiri_only */
  seats: { hand: string[]; state: string[]; open: boolean; reach: { double: boolean } | null; fever: boolean; only: boolean }[];
  /** 赤い枠の付いた河の牌（data-key）と、卓の状態の tsumo_hora の牌 */
  frames: string[];
  marked: string[];
  /** フィーバー中の表示（帯・席の印）が見えているか */
  shown: boolean;
}
interface Called {
  text: string;
  seat: number;
  /** 出た時に、同じ所に出ている掛け声の数（自分を含む） */
  together: number;
}
/** 描くたびの卓の状態と画面、出た掛け声を控える（ページを開く前に呼ぶ） */
async function watchV09(page: Page): Promise<{ seen: () => Promise<Seen[]>; called: () => Promise<Called[]> }> {
  await page.addInitScript(() => {
    const seen: unknown[] = [];
    const called: unknown[] = [];
    Object.assign(window, { __v09: seen, __called: called });
    new MutationObserver((ms) => {
      for (const m of ms)
        for (const n of m.addedNodes)
          if (n instanceof HTMLElement && n.classList.contains("shout")) {
            const anchor = n.parentElement!;
            called.push({ text: n.textContent, seat: Number(anchor.dataset.shout), together: anchor.querySelectorAll(".shout").length });
          }
    }).observe(document, { childList: true, subtree: true });
    let game: Window["__game"];
    Object.defineProperty(window, "__game", {
      configurable: true,
      get: () => game,
      set: (g: Window["__game"]) => {
        game = g;
        const visible = (sel: string) =>
          [...document.querySelectorAll<HTMLElement>(sel)].some((e) => {
            const b = e.getBoundingClientRect();
            return b.width > 0 && b.height > 0 && e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
          });
        g.onDraw = (v) =>
          seen.push({
            kyoku: v.kyoku_idx,
            event: v.event_idx,
            type: v.event_type,
            seats: v.seats.map((x) => ({
              hand: [...document.querySelectorAll<HTMLElement>(`#table [data-key^="h:${x.seat}:"]`)].map((e) => e.dataset.tile!),
              state: x.hand,
              open: x.hand_open ?? false,
              reach: (x.fever_reach as { double: boolean } | undefined) ?? null,
              fever: !!x.fever,
              only: !!x.tsumogiri_only,
            })),
            frames: [...document.querySelectorAll<HTMLElement>("#table .river-tsumo-hora")].map((e) => e.dataset.key!),
            marked: v.seats.flatMap((x) => x.river.flatMap((r, i) => (r.tsumo_hora ? [`r:${x.seat}:${i}`] : []))),
            shown: visible("#table .fv-band, #table .fv-mark"),
          });
      },
    });
  });
  return {
    seen: () => page.evaluate(() => (window as unknown as { __v09: Seen[] }).__v09),
    called: () => page.evaluate(() => (window as unknown as { __called: Called[] }).__called),
  };
}
/**
 * 牌の動きあり・相手は 0.3 秒ずつ（ふだんの速さに近く、掛け声が 2 つ目まで出る間に次の時点が何度も描かれる）・和了の窓はふだんの 2 秒で、台本のとおりに最後まで打つ。
 * botdelay を決めると窓が出ない（main.ts）ので winwait で決める。窓がないと、抜きへのロンの後の局と対局の終わりが 2 つ目の掛け声より前に描かれる
 */
async function playPaced(page: Page, s: Scenario): Promise<LogLine[]> {
  await page.goto(`/game.html?rules=fever-sanma&seed=${s.seed}&seat=${s.seat}&botdelay=300&winwait=2000&hideseed=1&time=none&autostart=1&anim=1`);
  await page.evaluate(() => window.__game.ready);
  // 結果の窓は OK を押して進める（局を終える窓は OK まで待つ）
  const ok = async (until: () => boolean) => {
    for (;;) {
      const st = await page.waitForFunction((u) => (window.__game.resultWindow()?.open && document.querySelector("#winOk:not([disabled])") ? "ok" : new Function(`return (${u})()`)() ? "go" : null), until.toString(), { timeout: hang(120_000) }).then((h) => h.jsonValue());
      if (st === "go") return;
      await page.locator("#winOk").click();
      await page.waitForFunction(() => !window.__game.resultWindow()?.open);
    }
  };
  for (const a of s.actions) {
    await ok(() => window.__game.choices() !== null);
    await perform(page, a);
  }
  await ok(() => window.__game.over() && !window.__game.resultWindow());
  expect(await page.evaluate(() => window.__game.sent())).toEqual(s.actions);
  return (await page.evaluate(() => window.__game.lines())) as LogLine[];
}
/** その席の掛け声で、抜きの後に出たもの（抜きから 2 つ） */
const callsAfterKita = (called: Called[], seat: number, nth: number) => {
  const mine = called.filter((c) => c.seat === seat);
  const at = mine.filter((c) => c.text === "抜き")[nth];
  return at ? mine.slice(mine.indexOf(at), mine.indexOf(at) + 2) : [];
};

/** 抜きでの昇格の行（kita.fever）と、それより前のその席の抜きの数 */
const promotions = (lines: LogLine[]) =>
  lines.flatMap((e, i) => (e.type === "kita" && typeof e.fever === "object" && e.fever !== null ? [{ k: e, nth: lines.slice(0, i).filter((x) => x.type === "kita" && x.actor === e.actor).length }] : []));

// 掛け声 2 つの順（「抜き」→「（ダブル）フィーバーリーチ」、2 つ目は 1 つ目が消えてから同じ所に）。昇格の抜きがロンされても 2 つとも出る（オーナー 2026-12-19）。
// 固定レイアウトは描くたびに掛け声の置き場を作り直し、対戦では抜きの後の嶺上のツモが 0.25 秒後に描かれる。2 つ目は、1 つ目が終わった時に
// その席の今の置き場を探し直して出す（render-2d の afterShout、配信の e0b2c2d）。相手 0.3 秒・牌の動きありで、置き場が何度も作り直される中で確かめる
for (const name of ["kita_fever", "kita_ron"]) {
  test(`v0.9: the kita that starts fever calls 抜き, then the fever reach in the same place after it is gone: ${name}`, async ({ page }) => {
    test.setTimeout(hang(240_000));
    const errors = watch(page);
    const s = scenario(name);
    const { called } = await watchV09(page);
    const lines = await playPaced(page, s);
    const all = await called();
    const list = promotions(lines);
    expect(list.length).toBeGreaterThan(0);
    for (const { k, nth } of list) {
      const word = (k.fever as { double: boolean }).double ? "ダブルフィーバーリーチ" : "フィーバーリーチ";
      expect(callsAfterKita(all, k.actor!, nth)).toEqual([
        { text: "抜き", seat: k.actor, together: 1 },
        { text: word, seat: k.actor, together: 1 },
      ]);
    }
    expect(errors).toEqual([]);
  });
}

test("v0.9: from the kita that starts fever, the seat's fever_reach and fever come in, and the band and the marks are shown", async ({ page }) => {
  test.setTimeout(hang(120_000));
  const errors = watch(page);
  const s = scenario("kita_fever");
  const { seen } = await watchV09(page);
  await play(page, s);
  const list = promotions((await page.evaluate(() => window.__game.lines())) as LogLine[]);
  expect(list.length).toBeGreaterThan(0);
  for (const { k } of list) {
    const at = (await seen()).find((d) => d.kyoku === k.kyoku_idx && d.event === k.event_idx)!;
    expect([at.seats[k.actor!]!.reach, at.seats[k.actor!]!.fever, at.shown]).toEqual([k.fever, true, true]);
  }
  expect(errors).toEqual([]);
});

test("v0.9: after another seat's continuing tsumo win its hand is drawn face up, and the tile it then discards keeps the red frame to the end of the kyoku", async ({ page }) => {
  test.setTimeout(hang(120_000));
  const errors = watch(page);
  const s = scenario("open_hand");
  const { seen } = await watchV09(page);
  await play(page, s);
  const lines = (await page.evaluate(() => window.__game.lines())) as (LogLine & { target?: number; continues?: boolean; pai?: string })[];
  const h = lines.find((e) => e.type === "hora" && e.continues && e.actor === e.target && e.actor !== s.seat)!;
  const w = h.actor!;
  const cut = lines.find((e) => e.kyoku_idx === h.kyoku_idx && e.event_idx > h.event_idx && e.actor === w && e.type !== "dora")!;
  expect(cut.type).toBe("dahai");
  const drawn = (await seen()).filter((d) => d.kyoku === h.kyoku_idx);
  // 手が表になるのは、その席の局が続く最初の和了（ロンでもよい）の時点から
  const i = drawn.findIndex((d) => d.seats[w]!.open);
  const first = lines.find((e) => e.kyoku_idx === h.kyoku_idx && e.type === "hora" && e.continues && e.actor === w)!;
  expect([drawn[i]?.type, drawn[i]?.event]).toEqual(["hora", first.event_idx]);
  const c = drawn.findIndex((d) => d.event === cut.event_idx);
  expect([i > 0, c > i]).toEqual([true, true]);
  for (const [n, d] of drawn.entries()) {
    const x = d.seats[w]!;
    // 描いた手は、いつも卓の状態の手のとおり（伏せていれば裏、hand_open の後は表）
    expect(x.hand, `${d.type} ${d.event}`).toEqual(x.state);
    expect(x.open, `${d.type} ${d.event}`).toBe(n >= i);
    expect(x.hand.includes("?"), `${d.type} ${d.event}`).toBe(n < i);
    // 赤い枠は tsumo_hora の牌だけ。ツモ切りした時から局の終わりまで、その 1 枚
    expect(d.frames, `${d.type} ${d.event}`).toEqual(d.marked);
    expect(d.marked.length, `${d.type} ${d.event}`).toBe(n >= c ? 1 : 0);
  }
  // 自分の手は前から表のまま（hand_open は和了者だけ）
  expect(drawn.every((d) => d.seats.every((x, k) => x.open === (k === w && drawn.indexOf(d) >= i)))).toBe(true);
  expect(errors).toEqual([]);
});

test("v0.9: the kita that would start fever is ronned: fever_reach stays, and no fever, no tsumogiri only, no band and no marks", async ({ page }) => {
  test.setTimeout(hang(120_000));
  const errors = watch(page);
  const s = scenario("kita_ron");
  const { seen } = await watchV09(page);
  await play(page, s);
  const lines = (await page.evaluate(() => window.__game.lines())) as LogLine[];
  const i = lines.findIndex((e) => e.type === "kita" && typeof e.fever === "object" && e.fever !== null);
  const k = lines[i]!;
  expect(lines[i + 1]).toMatchObject({ type: "hora", target: k.actor });
  const after = (await seen()).filter((d) => d.kyoku === k.kyoku_idx && d.event >= k.event_idx);
  expect(after.map((d) => d.type)).toContain("hora");
  for (const d of after) {
    // 掛け声の印 fever_reach は局の終わりまで残る。席の fever・ほかの席のツモ切りだけ・帯と印・手を表にすること・赤い枠はない（LOG_FORMAT §4.7 の 211・212 行）
    expect(d.seats[k.actor!]!.reach, `${d.type} ${d.event}`).toEqual({ double: false });
    expect([d.seats.some((x) => x.fever), d.seats.some((x) => x.only), d.shown, d.seats.some((x) => x.open), d.frames], `${d.type} ${d.event}`).toEqual([false, false, false, false, []]);
  }
  expect(errors).toEqual([]);
});
