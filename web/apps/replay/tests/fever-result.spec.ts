// フィーバーの和了の窓（REPLAY_UI §5.3、オーナー 2026-12-17）：点の書き方・アリスの並びとめくり。値は牌譜の hora と比べる
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Page, expect, test } from "@playwright/test";
import { SHOUT_PHASE_MS } from "../../../packages/table-model/src/shout-phase";

type Ev = Record<string, unknown> & { type: string; event_idx: number };
const LINES = readFileSync(new URL("../../../../docs/spec/samples/fever_full.jsonl", import.meta.url), "utf8").trim().split("\n");
const HORAS = LINES.map((l) => JSON.parse(l) as Ev).filter((e) => e.type === "hora");
/** 最初の和了の欄を替えた牌譜（窓は牌譜の値を並べるだけなので、卓の進み方は変わらない） */
const withHora = (more: object) => LINES.map((l) => ((e) => (e.type === "hora" && e.event_idx === HORAS[0]!.event_idx ? JSON.stringify({ ...e, ...more }) : l))(JSON.parse(l) as Ev)).join("\n");
const flips = (n: number) => ({ alice_flipped: Array.from({ length: n }, (_, i) => ["7pr", "9p", "Fm", "E", "7sn"][i % 5]), alice_steps: Array.from({ length: n }, (_, i) => ({ hits: i % 3, fall: i === n - 1 })), alice_hits: Array.from({ length: n }, (_, i) => i % 3).reduce((a, b) => a + b, 0) });

async function open(page: Page, log: string, query = ""): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("**/fixtures/fw.mjlog.jsonl", (r) => r.fulfill({ body: log, contentType: "text/plain" }));
  await page.goto(`/?log=fixtures/fw.mjlog.jsonl${query}`);
  await page.evaluate(() => window.__replay.ready);
  await expect(page.locator("#error")).toHaveText("");
  return errors;
}
/** event_idx の 1 つ前から 1 手進める（窓が出てめくりが始まる） */
const stepTo = (page: Page, idx: number) =>
  page.evaluate(async (idx) => {
    while (window.__replay.view()!.event_idx < idx && (await window.__replay.next()));
  }, idx);
const win = (page: Page) => page.locator("[data-part=result]");
const shot = async (page: Page, name: string) => {
  if (process.env.MJ_SHOTS) await page.screenshot({ path: join(process.env.MJ_SHOTS, `${name}.png`) });
};
/** 窓の中で切れている・窓の外・画面の外の要素 */
const cut = (page: Page) =>
  win(page).evaluate((w) => {
    const b = w.getBoundingClientRect();
    const out = [...w.querySelectorAll<HTMLElement>(".result-hora *, .result-close")].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && (r.left < b.left || r.right > b.right + 0.5 || r.top < b.top || r.bottom > b.bottom + 0.5 || (e.childElementCount === 0 && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline"));
    });
    return { out: out.map((e) => `${e.className}:${e.textContent}`), scroll: [w.scrollWidth > w.clientWidth, w.scrollHeight > w.clientHeight + 1], inside: b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight };
  });

test("a fever win: the order of the parts, the points text without fu, and the flipped tiles as in the log", async ({ page }, info) => {
  const errors = await open(page, LINES.join("\n"), "&anim=0");
  await stepTo(page, HORAS[0]!.event_idx);
  await expect(win(page)).toBeVisible();
  expect(await win(page).locator(".result-hora > *").evaluateAll((e) => e.map((x) => x.className.split(" ")[0]))).toEqual(["result-head", "result-hand", "result-indicators", "result-yaku", "result-dora", "result-alice", "result-sum", "result-value"]);
  await expect(win(page).locator(".result-linear")).toHaveText("13 翻 × 2 点 ＋ ヒット 3 × 2 点 ＝ 32 点");
  await expect(win(page).locator(".result-sum")).toHaveText("合計 13 翻");
  await expect(win(page)).not.toContainText("符");
  expect(await win(page).locator(".alice-cell").evaluateAll((e) => e.map((x) => [(x as HTMLElement).dataset.tile, x.textContent]))).toEqual([["7sn", "＋1"], ["4p", "＋0転落"], ["9p", "＋2"], ["N", "＋0転落"]]);
  await expect(win(page).locator(".alice-sum")).toHaveText("4 枚ヒット 3転落 2");
  await shot(page, `${info.project.name}-win`);
  expect(errors).toEqual([]);
});

test("the tiles are flipped one by one within 1.2 s, and the points and the moves of points come only after them", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-17T00:00:00Z") });
  const errors = await open(page, LINES.join("\n"), "&anim=1");
  await page.clock.pauseAt(new Date("2026-12-17T00:01:00Z"));
  await stepTo(page, HORAS[0]!.event_idx);
  // 先に演出フェーズ（発声を見せる間、窓は出ない。REPLAY_UI §5.2）。めくりは窓が出てから数える
  await expect(win(page)).toHaveCount(0);
  await page.clock.runFor(Math.max(SHOUT_PHASE_MS.ron!, SHOUT_PHASE_MS.tsumo!));
  const now = () => win(page).evaluate((w) => ({ shown: [...w.querySelectorAll<HTMLElement>(".alice-cell")].filter((e) => getComputedStyle(e).visibility === "visible").length, after: [...w.querySelectorAll(".after-flip")].map((e) => getComputedStyle(e).visibility) }));
  const h0 = (await win(page).boundingBox())!.height;
  expect(await now()).toEqual({ shown: 0, after: ["hidden", "hidden", "hidden"] });
  await page.clock.runFor(650);
  expect(await now()).toEqual({ shown: 2, after: ["hidden", "hidden", "hidden"] });
  await page.clock.runFor(600);
  expect(await now()).toEqual({ shown: 4, after: ["visible", "visible", "visible"] });
  expect((await win(page).boundingBox())!.height).toBe(h0); // 窓は動かない
  expect(errors).toEqual([]);
});

test("autoplay with a short window shows everything from the start", async ({ page }) => {
  await open(page, LINES.join("\n"), "&anim=1");
  await stepTo(page, HORAS[0]!.event_idx - 1);
  await page.locator("#speed").evaluate((e: HTMLSelectElement) => (e.value = [...e.options].map((o) => o.value).filter((v) => Number(v) * 8 < 2000).at(-1)!));
  await page.evaluate(() => document.getElementById("play")!.click());
  await expect(win(page)).toBeVisible();
  expect(await win(page).getAttribute("data-alice")).toBe("done");
});

/** 自動再生で出た窓（局:出ている和了の数:流局、出た順） */
const windows = async (page: Page): Promise<string[]> => {
  await page.evaluate(() => {
    const w = window as unknown as { __wins: string[] };
    w.__wins = [];
    let last = "";
    new MutationObserver(() => {
      const r = document.querySelector("[data-part=result]");
      const v = window.__replay.view()!;
      const now = r ? `${v.kyoku_idx}:${r.querySelectorAll(".result-hora").length}:${v.event_idx}` : "";
      if (now && now !== last) w.__wins.push(now);
      last = now;
    }).observe(document.getElementById("table")!, { childList: true });
    const s = document.getElementById("speed") as HTMLSelectElement;
    s.append(new Option("test", "1", true, true));
    document.getElementById("play")!.click();
  });
  await expect(page.locator("#play")).toHaveText("▶ 再生", { timeout: 120_000 });
  return page.evaluate(() => (window as unknown as { __wins: string[] }).__wins);
};

test("autoplay opens a window at every win of the fever kyoku, also the second and later ones", async ({ page }, info) => {
  test.skip(info.project.name !== "pc", "画面の大きさによらない");
  test.setTimeout(180_000);
  expect(HORAS.length).toBeGreaterThanOrEqual(3);
  await open(page, LINES.join("\n"), "&anim=0");
  const got = (await windows(page)).filter((x) => !x.split(":")[1]!.startsWith("0"));
  // 最後の和了の窓は kyoku_end でも出したまま（event だけが進む）ことがあるので、和了の行の窓だけを数える
  expect(got.filter((x) => HORAS.some((h) => x === `0:1:${h.event_idx}`))).toEqual(HORAS.map((h) => `0:1:${h.event_idx}`));
});

test("a closed window of the fever stays closed, and the next win opens its own", async ({ page }) => {
  await open(page, LINES.join("\n"), "&anim=0");
  await stepTo(page, HORAS[0]!.event_idx);
  await win(page).locator(".result-close").click();
  await expect(win(page)).toHaveCount(0);
  await page.locator("#ai").evaluate((e) => e.dispatchEvent(new Event("change"))); // 描き直しても出ない
  await expect(win(page)).toHaveCount(0);
  await stepTo(page, HORAS[1]!.event_idx);
  await expect(win(page)).toBeVisible();
});

for (const n of [7, 8, 15])
  test(`${n} flipped tiles with the longest list of yaku are whole in the window`, async ({ page }, info) => {
    const ids = ["riichi", "ippatsu", "menzen_tsumo", "pinfu", "tanyao", "iipeikou", "haitei", "chiitoi_quads", "red_seven", "rainbow_seven", "dora", "aka", "ura", "kita"];
    const errors = await open(page, withHora({ ...flips(n), target: 0, yaku: ids.map((id) => ({ id, han: 4 })), han: 56, points: 2 * (56 + 2 * flips(n).alice_hits), deltas: [2 * (56 + 2 * flips(n).alice_hits), -56 - 2 * flips(n).alice_hits, -56 - 2 * flips(n).alice_hits] }), "&anim=0");
    await stepTo(page, HORAS[0]!.event_idx);
    await shot(page, `${info.project.name}-${n}`);
    expect(await win(page).locator(".alice-cell").count()).toBe(7);
    if (n > 7) await expect(win(page).locator(".alice-more")).toHaveText(`…ほか ${n - 6} 枚…`);
    await expect(win(page).locator(".alice-sum")).toHaveText(`${n} 枚ヒット ${flips(n).alice_hits}転落 1`);
    expect(await cut(page)).toEqual({ out: [], scroll: [false, false], inside: true });
    expect(errors).toEqual([]);
  });

test("one han counted as ten and a yakuman: the line adds up to the points of the log", async ({ page }) => {
  for (const [more, text, sum] of [
    [{ han: 1, points: 26, alice_hits: 3 }, "1 翻 → 10 翻 × 2 点 ＋ ヒット 3 × 2 点 ＝ 26 点", "合計 1 翻"],
    [{ han: 0, yakuman: 1, limit: "yakuman", points: 86, yaku: [{ id: "daisharin", yakuman: 1 }] }, "役満 40 翻 × 2 点 ＋ ヒット 3 × 2 点 ＝ 86 点", "合計 役満"],
  ] as const) {
    await open(page, withHora(more), "&anim=0");
    await stepTo(page, HORAS[0]!.event_idx);
    await expect(win(page).locator(".result-linear")).toHaveText(text);
    await expect(win(page).locator(".result-sum")).toHaveText(sum);
    await page.unroute("**/fixtures/fw.mjlog.jsonl");
  }
});

test("a double ron one win at a time (resultHora): each window has the whole hand and yaku of its win, whole at every size", async ({ page }, info) => {
  test.skip(info.project.name !== "pc", "大きさはこのテストの中で変える");
  const errors: string[] = [];
  const warns: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => void (m.type() === "warning" && m.text().startsWith("result") && warns.push(m.text())));
  const ids = ["riichi", "ippatsu", "pinfu", "tanyao", "iipeikou", "haitei", "chiitoi_quads", "red_seven", "rainbow_seven", "dora", "aka", "ura", "kita"];
  const win = (actor: number, n: number, yaku: string[], points: number) => ({ ...HORAS[0]!, ...flips(n), actor, target: 2, yaku: yaku.map((id) => ({ id, han: 4 })), han: 4 * yaku.length, points, deltas: [0, 1, 2].map((s) => (s === actor ? points : s === 2 ? -points : 0)), scores: [0, 1, 2].map((s) => 100 * s + points) });
  const horas = [win(0, 15, ids, 134), win(1, 7, ids.slice(1), 110)];
  const rules = (JSON.parse(LINES[0]!) as { rules: unknown }).rules;
  const look = (root: string) => page.locator(root).locator(".result").evaluate((w) => {
    const b = w.getBoundingClientRect();
    const text = (s: string) => [...w.querySelectorAll(s)].map((e) => e.textContent);
    return {
      actors: [...w.querySelectorAll<HTMLElement>(".result-hora")].map((e) => Number(e.dataset.actor)),
      full: [...w.querySelectorAll<HTMLElement>(".result-hora:has(.result-hand)")].map((e) => [Number(e.dataset.actor), e.querySelectorAll(".result-hand .tile").length, e.querySelectorAll(".yaku-row").length, e.querySelectorAll(".alice-cell").length]),
      points: text(".result-linear").map((x) => x!.split("＝ ")[1]),
      deltas: text(".result-deltas .delta"),
      // 窓の下の余白（12px）だけがはみ出すのは、字も牌も切れないのでよい
      over: [...w.querySelectorAll("*")].some((e) => ((r) => r.right > b.right + 0.5 || r.bottom > b.bottom + 0.5)(e.getBoundingClientRect())) || b.left < 0 || b.top < 0 || b.right > innerWidth + 0.5 || b.bottom > innerHeight + 0.5,
    };
  });
  const tiles = (HORAS[0]!.hand as { tehai: string[] }).tehai.length + 1 + (HORAS[0]!.hand as { melds: { consumed: string[]; pai?: string }[] }).melds.reduce((a, m) => a + m.consumed.length + (m.pai ? 1 : 0), 0);
  // 役の行に出るのはドラの類のほか（赤 7・虹 7 も「ドラ」に入る。オーナー 2026-12-31 の割り込みの 2）
  const plain = (xs: string[]) => xs.filter((x) => !["dora", "aka", "ura", "kita", "red_seven", "rainbow_seven"].includes(x)).length;
  const FIRST = { actors: [0], full: [[0, tiles, plain(ids), 7]], points: ["134 点"], deltas: ["+134", "±0", "-134"], over: false };
  const SECOND = { actors: [0, 1], full: [[1, tiles, plain(ids.slice(1)), 7]], points: ["134 点", "110 点"], deltas: ["+134", "+110", "-244"], over: false };
  const setup = async (w: number, h: number, fever = false) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/fixed.html?own=0");
    await page.waitForSelector("body[data-ready='1']");
    await page.evaluate(async ([horas, rules, fever]) => {
      await window.__fixed.rules(rules);
      const v = structuredClone(window.__fixed.view()) as unknown as { seats: object[]; result: unknown };
      if (fever) v.seats[0] = { ...v.seats[0], fever: { double: false, wins: 0, points: 0 } };
      v.result = { horas, ryukyoku: null };
      window.__fixed.set(v as never);
    }, [horas, rules, fever] as const);
  };
  // 固定レイアウト（対戦の PC の画面）
  for (const [w, h] of [[1920, 1080], [2560, 1440], [1280, 720]] as const) {
    await setup(w, h);
    expect(await look("#screen"), `${w}x${h} as before`).toEqual(SECOND);
    for (const [n, want] of [[0, FIRST], [1, SECOND]] as const) {
      await page.evaluate((n) => void window.__fixed.draw({ resultHora: n }), n);
      expect(await look("#screen"), `${w}x${h} hora ${n}`).toEqual(want);
      await shot(page, `double-${w}-${n}`);
    }
  }
  await setup(1920, 1080);
  // 今までの配置：配信 1920×1080・1280×720 の卓の場所の大きさで、配信と同じ窓の見せ方（拡大 1.3 倍・1 倍、「閉じる」なし。stream の index.html）
  for (const [w, h, zoom] of [[1296, 824, 1.3], [856, 564, 1]] as const)
    for (const [n, want] of [[0, FIRST], [1, SECOND]] as const) {
      await page.evaluate(([w, h, n, zoom]) => {
        document.getElementById("classic")?.remove();
        const d = document.createElement("div");
        d.id = "classic";
        d.style.cssText = `position:fixed;left:0;top:0;width:${w}px;height:${h}px;z-index:99`;
        document.body.append(d);
        window.__fixed.classic(d, w, h, { showResult: true, resultHora: n });
        d.querySelector<HTMLElement>(".result")!.style.setProperty("zoom", String(zoom));
        d.querySelector(".result-close")!.remove();
      }, [w, h, n, zoom] as const);
      expect(await look("#classic"), `classic ${w}x${h} hora ${n}`).toEqual(want);
    }
  // フィーバーに入る前のダブロンは記録に残さない。フィーバー中に並んだら、窓は出したまま 1 回だけ残す
  expect(warns).toEqual([]);
  await setup(1920, 1080, true);
  await page.evaluate(() => void window.__fixed.draw());
  expect(await look("#screen")).toEqual(SECOND);
  expect(warns).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("when the drawn tile differs from the win tile, the two swap at the win tile every WIN_SWAP_MS; swap= holds one; no swap when they are the same", async ({ page }, info) => {
  // オーナー 2026-12-31 の割り込みの 4（LOG_FORMAT の hora.drawn）：fever_full の 0 局 85 番目はツモの和了で、pai 7sr・drawn Pp
  test.skip(info.project.name !== "pc", "画面の大きさによらない");
  const h = HORAS.find((x) => x.kyoku_idx === 0 && x.event_idx === 85)!;
  expect([h.pai, h.drawn]).toEqual(["7sr", "Pp"]);
  const same = HORAS.find((x) => !x.drawn || x.drawn === x.pai)!;
  /** 和了牌の所の牌と、動きの時刻（ms）ごとに見えている牌 */
  const look = (times: number[]) =>
    win(page).evaluate((w, times) => {
      const box = w.querySelector<HTMLElement>(".result-hora:last-of-type .result-win")!;
      const tiles = [...box.querySelectorAll<HTMLElement>("[data-tile]")];
      const visible = () => tiles.filter((t) => getComputedStyle(t).visibility === "visible").map((t) => t.dataset.tile);
      const anims = box.getAnimations({ subtree: true });
      const at = times.map((ms) => {
        for (const a of anims) a.currentTime = ms;
        return visible();
      });
      return { tiles: tiles.map((t) => t.dataset.tile), swap: box.classList.contains("win-swap"), hold: box.dataset.hold ?? null, anims: anims.length, now: visible(), at };
    }, times);
  const goto = (k: number, e: number) => page.evaluate(([k, e]) => window.__replay.goto(k!, e!), [k, e]);
  await open(page, LINES.join("\n"));
  await goto(0, 85);
  await expect(win(page)).toBeVisible();
  expect(await look([0, 250, 499, 500, 750, 999, 1000, 1250])).toEqual({
    tiles: ["7sr", "Pp"], swap: true, hold: null, anims: 2, now: ["7sr"],
    at: [["7sr"], ["7sr"], ["7sr"], ["Pp"], ["Pp"], ["Pp"], ["7sr"], ["7sr"]],
  });
  // 写しのために決める：swap=drawn は引いた牌、swap=pai と anim=0 は和了牌のまま（動きなし）
  for (const [q, shown] of [["&swap=drawn", "Pp"], ["&swap=pai", "7sr"], ["&anim=0", "7sr"]] as const) {
    await open(page, LINES.join("\n"), q);
    await goto(0, 85);
    await expect(win(page)).toBeVisible();
    const r = await look([]);
    expect([r.hold, r.anims, r.now], q).toEqual([shown === "Pp" ? "drawn" : "pai", 0, [shown]]);
  }
  // 引いた牌が和了牌と同じ（欄がない）和了：1 枚だけで入れ替えない
  await open(page, LINES.join("\n"));
  await goto(same.kyoku_idx as number, same.event_idx);
  await expect(win(page)).toBeVisible();
  expect(await look([])).toEqual({ tiles: [same.pai], swap: false, hold: null, anims: 0, now: [same.pai], at: [] });
});
