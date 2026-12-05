// 北抜き・暗槓・加槓で「ツモった牌を使ったか」の色（REPLAY_UI §5.4）と、他家の手牌を伏せたときの見せ方（REPLAY_UI §5.5、GAME_UI §2）。
// 1. 試験用の牌譜の決まった場面で、ツモった牌を使ったときだけ、その牌（北抜きは抜いた北、加槓は加えた牌、暗槓は表の同じ牌）の色が変わる
// 2. 色は 2 秒そのまま、0.2 秒で元に戻る（アニメーションの時間を進めて確かめる）。1 手ごとに描き直しても続き、2.2 秒で消える
// 3. 他家の手牌を伏せると、手出しは種で決まるでたらめな位置から、ツモ切り・ツモった牌を使った北抜き・暗槓・加槓はツモ牌の位置から動く
// 4. 伏せているとき、他家の手牌の中身は画面にも DOM にも出ない（公開情報版の牌譜で描いたものと、自分の席の欄を除いて同じ）
import { type Page, expect, test } from "@playwright/test";
import { hiddenPicks } from "../../../packages/table-model/src/drawn";

async function open(page: Page, query: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(`/?${query}`);
  await page.evaluate(() => window.__replay.ready);
  await expect(page.locator("#error")).toHaveText("");
  return errors;
}

/** 1 つ前のイベントで止めてから、1 手進める（アニメーションつき） */
async function stepTo(page: Page, kyoku: number, event: number): Promise<void> {
  await page.evaluate(async ([k, e]) => {
    await window.__replay.goto(k!, e! - 1);
    await window.__replay.next();
  }, [kyoku, event]);
}

/** 色を変えている牌：[data-flash] の要素の、キー・牌・副露の中の置き方 */
const flashed = (page: Page) =>
  page.locator("[data-flash]").evaluateAll((els) =>
    els.map((e) => {
      const h = e as HTMLElement;
      const meld = h.closest<HTMLElement>("[data-meld]");
      return { key: h.dataset.key ?? meld?.dataset.key ?? null, tile: h.dataset.tile, meldTile: h.dataset.meldTile ?? null };
    }),
  );

// [牌譜, 局, event_idx, 席, 種類, 使った牌, 色の変わる牌（キー・牌・副露の中）]
const SCENES: [string, number, number, number, string, string, { key: string; tile: string; meldTile: string | null } | null][] = [
  ["rulebot", 0, 6, 1, "kita", "drawn", { key: "k:1:1", tile: "N", meldTile: null }],
  ["rulebot", 0, 4, 1, "kita", "hand", null],
  ["mjpy-selfplay", 7, 58, 1, "kita", "unknown", null],
  ["mjpy-selfplay", 3, 90, 1, "kakan", "drawn", { key: "ka:1:1", tile: "P", meldTile: "side" }],
  ["yonma", 0, 108, 3, "kakan", "hand", null],
  ["yonma", 5, 86, 1, "ankan", "drawn", { key: "m:1:1", tile: "5p", meldTile: "up" }],
  ["rl-ankan-normal5", 0, 42, 1, "ankan", "drawn", { key: "m:1:1", tile: "5s", meldTile: "up" }],
  ["v06-selfplay", 1, 89, 0, "ankan", "drawn", { key: "m:0:0", tile: "6s", meldTile: "up" }],
  ["rl-ankan-hand", 0, 54, 2, "ankan", "hand", null],
  ["rl-ankan-red", 0, 32, 1, "ankan", "drawn", { key: "m:1:0", tile: "5sr", meldTile: "up" }],
  ["rl-kakan-red", 0, 66, 1, "kakan", "hand", null],
  ["rl-ankan-riichi", 0, 54, 1, "ankan", "drawn", { key: "m:1:0", tile: "1p", meldTile: "up" }],
  ["rl-kita-riichi", 0, 38, 1, "kita", "drawn", { key: "k:1:0", tile: "N", meldTile: null }],
];

for (const [log, kyoku, event, seat, kind, used, tile] of SCENES) {
  test(`${kind} with the ${used} tile (${log} ${kyoku}:${event}) ${tile ? "darkens that tile" : "changes no colour"}`, async ({ page }) => {
    const errors = await open(page, `log=fixtures/${log}.mjlog.jsonl&kyoku=${kyoku}&event=0`);
    await stepTo(page, kyoku, event);
    const u = await page.evaluate(() => window.__replay.drawnUse());
    expect([u?.kind, u?.actor, u?.used]).toEqual([kind, seat, used]);
    expect(await flashed(page)).toEqual(tile ? [tile] : []);
    // 下の席を替えても（描き直しても）同じ牌のまま
    await page.locator("#viewSeat").selectOption(String((seat + 1) % (log === "yonma" ? 4 : 3)));
    expect(await flashed(page)).toEqual(tile ? [tile] : []);
    // 戻ると消える
    await page.evaluate(() => window.__replay.prev());
    expect(await flashed(page)).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("the colour holds for 2 s, comes back in 0.2 s, and goes on across redraws", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-06T00:00:00Z") });
  await open(page, "log=fixtures/rulebot.mjlog.jsonl&kyoku=0&event=0");
  await page.clock.pauseAt(new Date("2026-12-06T00:01:00Z"));
  await stepTo(page, 0, 6);
  // アニメーションの中身：filter だけ、2.2 秒、2 秒の所まで brightness(0.86)
  const timing = await page.locator("[data-flash]").evaluate((e) => {
    const a = e.getAnimations().find((x) => (x.effect as KeyframeEffect).getKeyframes().some((k) => "filter" in k))!;
    const kf = (a.effect as KeyframeEffect).getKeyframes();
    return { duration: a.effect!.getTiming().duration, props: [...new Set(kf.flatMap((k) => Object.keys(k).filter((x) => !["offset", "computedOffset", "easing", "composite"].includes(x))))], offsets: kf.map((k) => k.computedOffset), filters: kf.map((k) => k.filter) };
  });
  expect(timing).toEqual({ duration: 2200, props: ["filter"], offsets: [0, 2000 / 2200, 1], filters: ["brightness(0.86)", "brightness(0.86)", "brightness(1)"] });
  // アニメーションの時間を進めて、その時の色を読む
  const at = (ms: number) =>
    page.locator("[data-flash]").evaluate((e, t) => {
      const a = e.getAnimations().find((x) => (x.effect as KeyframeEffect).getKeyframes().some((k) => "filter" in k))!;
      a.pause();
      a.currentTime = t;
      const f = getComputedStyle(e).filter;
      return Number(/brightness\(([\d.]+)\)/.exec(f)?.[1] ?? 1);
    }, ms);
  expect(await at(0)).toBeCloseTo(0.86, 3);
  expect(await at(1000)).toBeCloseTo(0.86, 3);
  expect(await at(1999)).toBeCloseTo(0.86, 3);
  expect(await at(2100)).toBeCloseTo(0.93, 2);
  expect(await at(2199)).toBeGreaterThan(0.995);
  // 1 手進めて描き直しても、経った時間の所から続く。2.2 秒で消える
  await page.clock.runFor(1500);
  await page.evaluate(() => window.__replay.next());
  const t = await page.locator("[data-flash]").evaluate((e) => e.getAnimations().find((x) => (x.effect as KeyframeEffect).getKeyframes().some((k) => "filter" in k))!.currentTime);
  expect(Number(t)).toBeGreaterThanOrEqual(1500);
  expect(Number(t)).toBeLessThan(1600);
  await page.clock.runFor(800);
  await page.evaluate(() => window.__replay.next());
  await expect(page.locator("[data-flash]")).toHaveCount(0);
  expect(await page.evaluate(() => window.__replay.flashes.size)).toBe(0);
  // ツモ切りの牌と同じ明るさ（一枚絵の牌は要素に filter。前は SVG の牌にだけ付いていた）
  await page.evaluate(() => window.__replay.goto(0, 120));
  const river = await page.locator(".river-tsumogiri").first().evaluate((e) => getComputedStyle(e).filter);
  expect(river).toBe("brightness(0.86)");
});

// D-145 の判断 1：ツモった牌でした暗槓は表の左の 1 枚をツモった牌にして色を変える。ツモった普通の 5 で手に赤 5 があれば、表の右を赤 5。
// 伏せた牌の色はどの場合も変えない。手の 4 枚の暗槓は今までどおりの並びで、色を変えない
// [牌譜, 局, event_idx, 席, 副露の番号, 晒し方（# 伏せ、* ツモった牌として見せる牌）]
const ANKANS: [string, string, number, number, number, number, string][] = [
  ["ツモった普通の牌", "v06-selfplay", 1, 89, 0, 0, "#6s 6s* 6s #6s"],
  ["ツモった赤 5", "rl-ankan-red", 0, 32, 1, 0, "#5s 5sr* 5s #5s"],
  ["ツモった普通の 5・手に赤 5", "rl-ankan-normal5", 0, 42, 1, 1, "#5s 5s* 5sr #5s"],
  ["ツモった普通の 5・手に赤 5（四麻）", "yonma", 5, 86, 1, 1, "#5p 5p* 5pr #5p"],
  ["手の 4 枚（赤 5 を含む）", "rl-ankan-hand", 0, 54, 2, 0, "#5s 5sr 5s #5s"],
  ["立直中にツモった牌", "rl-ankan-riichi", 0, 54, 1, 0, "#1p 1p* 1p #1p"],
];

/** 副露の晒し方を短い文字列に */
const meldShape = (page: Page, key: string) =>
  page.locator(`[data-key="${key}"]`).evaluate((m) =>
    [...m.querySelectorAll<HTMLElement>(".tile")]
      .map((t) => (t.dataset.meldTile === "down" ? `#${t.dataset.hidden}` : `${t.dataset.tile}${t.dataset.drawnTile ? "*" : ""}`))
      .join(" "),
  );

for (const [title, log, kyoku, event, seat, meld, shape] of ANKANS) {
  test(`ankan layout and colour: ${title} (${log} ${kyoku}:${event})`, async ({ page }) => {
    await page.clock.install({ time: new Date("2026-12-06T00:00:00Z") });
    const errors = await open(page, `log=fixtures/${log}.mjlog.jsonl&kyoku=${kyoku}&event=0`);
    await page.clock.pauseAt(new Date("2026-12-06T00:01:00Z"));
    await stepTo(page, kyoku, event);
    const key = `m:${seat}:${meld}`;
    expect(await meldShape(page, key)).toBe(shape);
    const drawn = shape.includes("*");
    // 色が変わるのは「*」の牌だけ（伏せた牌は変えない）
    const marks = await page.locator(`[data-key="${key}"] .tile`).evaluateAll((ts) => ts.map((t) => `${(t as HTMLElement).dataset.meldTile}:${(t as HTMLElement).dataset.flash ?? ""}:${(t as HTMLElement).dataset.drawnTile ?? ""}`));
    expect(marks.filter((m) => m.includes(":drawn:"))).toEqual(drawn ? ["up:drawn:1"] : []);
    expect(marks.filter((m) => m.startsWith("down:") && m.includes("drawn"))).toEqual([]);
    if (drawn) {
      // 2 秒そのまま、0.2 秒で戻る（アニメーションの時間を進めて読む）
      const at = (ms: number) =>
        page.locator(`[data-key="${key}"] [data-flash]`).evaluate((e, t) => {
          const a = e.getAnimations().find((x) => (x.effect as KeyframeEffect).getKeyframes().some((k) => "filter" in k))!;
          a.pause();
          a.currentTime = t;
          return Number(/brightness\(([\d.]+)\)/.exec(getComputedStyle(e).filter)?.[1] ?? 1);
        }, ms);
      expect(await at(0)).toBeCloseTo(0.86, 3);
      expect(await at(1999)).toBeCloseTo(0.86, 3);
      expect(await at(2100)).toBeCloseTo(0.93, 2);
      expect(await at(2199)).toBeGreaterThan(0.995);
      // 伏せた牌には filter のアニメーションがない
      const downAnims = await page.locator(`[data-key="${key}"] [data-meld-tile="down"]`).evaluateAll((ts) => ts.map((t) => t.getAnimations().length));
      expect(downAnims).toEqual([0, 0]);
      // 2.2 秒たって描き直すと色は戻り、並びは同じ（表の左はツモった牌のまま）
      await page.clock.runFor(2300);
      await page.evaluate(() => window.__replay.next());
      await expect(page.locator("[data-flash]")).toHaveCount(0);
      expect(await meldShape(page, key)).toBe(shape);
    }
    // 局の始めから飛んで来ても（アニメーションなし）並びは同じ
    await page.evaluate(([k, e]) => window.__replay.goto(k!, e!), [kyoku, event]);
    expect(await meldShape(page, key)).toBe(shape);
    expect(errors).toEqual([]);
  });
}

// 牌譜の欄（LOG_FORMAT v0.6）がある牌譜とない牌譜（同じ対局の v0.5 の形）：全部の北抜き・暗槓・加槓で、色の変わる牌が同じ。
// 違うのは全情報からも決まらない北抜きだけ（v0.6 は欄のとおり、v0.5 は「分からない」で色を変えない）
test("the same game with and without the tsumogiri field shows the same colours", async ({ page }) => {
  test.setTimeout(120_000);
  const scan = async (log: string) => {
    await open(page, `log=fixtures/${log}.mjlog.jsonl&kyoku=0&event=0`);
    const kyokus = await page.locator("#kyoku option").count();
    const out: { at: string; kind: string; used: string; source: string; flash: string[] }[] = [];
    for (let k = 0; k < kyokus; k++) {
      const events = await page.evaluate(async (kk) => {
        const list: number[] = [];
        for (let e = 1; ; e++) {
          await window.__replay.goto(kk, e);
          const v = window.__replay.view()!;
          if (v.event_idx !== e || v.kyoku_idx !== kk) break;
          if (["kita", "ankan", "kakan"].includes(v.event_type)) list.push(e);
        }
        return list;
      }, k);
      for (const e of events) {
        await stepTo(page, k, e);
        const u = (await page.evaluate(() => window.__replay.drawnUse()))!;
        out.push({ at: `${k}:${e}`, kind: u.kind, used: u.used, source: u.source, flash: (await flashed(page)).map((f) => `${f.key}/${f.tile}`) });
      }
    }
    return out;
  };
  const v06 = await scan("v06-selfplay");
  const v05 = await scan("v05-selfplay");
  expect(v06.length).toBeGreaterThan(10);
  expect(v06.map((x) => x.at)).toEqual(v05.map((x) => x.at));
  let ambiguous = 0;
  for (const [a, b] of v06.map((x, i) => [x, v05[i]!] as const)) {
    expect(a.source).toBe("log");
    expect(b.source).toBe("inferred");
    if (b.used === "unknown") {
      ambiguous++;
      expect(a.kind).toBe("kita");
      expect(b.flash).toEqual([]);
      expect(a.flash.length).toBe(a.used === "drawn" ? 1 : 0);
    } else {
      expect(a).toEqual({ ...b, source: "log" });
    }
  }
  expect(ambiguous).toBeGreaterThan(0);
  expect(v06.some((x) => x.kind === "ankan" && x.used === "drawn")).toBe(true);
  expect(v06.some((x) => x.kind === "kakan" && x.used === "hand")).toBe(true);
});

test("no colour change when the animation is off", async ({ page }) => {
  await open(page, "log=fixtures/rulebot.mjlog.jsonl&kyoku=0&event=0&anim=0");
  await stepTo(page, 0, 6);
  await expect(page.locator("[data-flash]")).toHaveCount(0);
});

test("hidden hands: tedashi from a seeded random position, tsumogiri and drawn-tile kita/kan from the drawn tile", async ({ page }) => {
  const SEED = 7;
  const errors = await open(page, `log=fixtures/rulebot.mjlog.jsonl&kyoku=0&event=0&hide=1&hideseed=${SEED}`);
  expect(await page.evaluate(() => window.__replay.hideSeed)).toBe(SEED);
  const seen = new Map<string, number>();
  const r = await page.evaluate(async () => {
    const out: { event: number; type: string; actor: number | null; prevHand: number; prevDrawn: boolean; tsumogiri: boolean | null; use: string | null; main: string | null; anims: number; hiddenTiles: string[] }[] = [];
    while (true) {
      const before = window.__replay.view()!;
      if (!(await window.__replay.next())) break;
      const v = window.__replay.view()!;
      if (v.kyoku_idx !== before.kyoku_idx) break;
      const a = v.actor;
      const c = window.__replay.lastCues();
      const main = c?.moves.find((m) => m.role === "main");
      const fk = main ? (main.from.kind === "hand" ? `h:${main.from.index}` : main.from.kind) : null;
      const r = a === null ? undefined : v.seats[a]!.river.at(-1);
      // 伏せた席の手牌・ツモ牌（帯の中）の牌の表記
      const hiddenTiles = [...document.querySelectorAll<HTMLElement>(".strip [data-part=hand] .tile, .opp-row [data-part=hand] .tile")].map((t) => t.dataset.tile!);
      out.push({
        event: v.event_idx, type: v.event_type, actor: a, prevHand: a === null ? 0 : before.seats[a]!.hand.length, prevDrawn: a !== null && before.seats[a]!.drawn !== null,
        tsumogiri: v.event_type === "dahai" && r ? r.tsumogiri : null, use: window.__replay.drawnUse()?.used ?? null, main: fk, anims: window.__replay.perf.lastAnims, hiddenTiles,
      });
    }
    return out;
  });
  for (const x of r) {
    expect([...new Set(x.hiddenTiles)], `event ${x.event}`).toEqual(["?"]);
    if (x.actor === null || x.actor === 0) continue;
    const pick = hiddenPicks(SEED, 0, x.event, x.actor, x.prevHand, 1)[0];
    let want: string | null = null;
    if (x.type === "dahai") want = x.tsumogiri && x.prevDrawn ? "drawn" : `h:${pick}`;
    else if (x.type === "kita" || x.type === "kakan") want = x.use === "drawn" ? "drawn" : `h:${pick}`;
    else if (x.type === "ankan") want = x.use === "drawn" ? "drawn" : `h:${hiddenPicks(SEED, 0, x.event, x.actor, x.prevHand, 4)[0]}`;
    if (want === null) continue;
    expect(x.main, `${x.type} at ${x.event}`).toBe(want);
    expect(x.anims, `${x.type} at ${x.event}`).toBeGreaterThan(0);
    const k = `${x.type}:${x.type === "dahai" ? (x.tsumogiri ? "tsumogiri" : "tedashi") : x.use}`;
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  // この局には、伏せた席の手出し・ツモ切り・ツモった北・手牌の北がある
  for (const k of ["dahai:tedashi", "dahai:tsumogiri", "kita:drawn", "kita:hand"]) expect(seen.get(k) ?? 0, k).toBeGreaterThan(0);
  // 位置は手牌の中身と関係なく散らばる
  const picks = new Set(r.filter((x) => x.type === "dahai" && !x.tsumogiri && x.actor !== 0).map((x) => x.main));
  expect(picks.size).toBeGreaterThan(4);
  expect(errors).toEqual([]);
});

test("hidden hands: kan and kakan from the drawn tile or a random position (four-player log)", async ({ page }) => {
  const SEED = 11;
  for (const [log, kyoku, event, seat, kind, want] of [
    ["yonma", 5, 86, 1, "ankan", "drawn"],
    ["yonma", 0, 108, 3, "kakan", "hand"],
    ["mjpy-selfplay", 3, 90, 1, "kakan", "drawn"],
    ["rl-ankan-hand", 0, 54, 2, "ankan", "hand"],
  ] as const) {
    await open(page, `log=fixtures/${log}.mjlog.jsonl&kyoku=${kyoku}&event=0&hide=1&hideseed=${SEED}&seat=0`);
    await stepTo(page, kyoku, event);
    const r = await page.evaluate(() => {
      const v = window.__replay.view()!;
      const main = window.__replay.lastCues()!.moves.find((m) => m.role === "main")!;
      return { from: main.from, to: main.to, kyoku: v.kyoku_idx };
    });
    const prevHand = await page.evaluate(async ([k, e, s]) => {
      await window.__replay.goto(k!, e! - 1);
      return window.__replay.view()!.seats[s!]!.hand.length;
    }, [kyoku, event, seat]);
    const n = kind === "ankan" && want === "hand" ? 4 : 1;
    const expected = want === "drawn" ? { kind: "drawn", seat } : { kind: "hand", seat, index: hiddenPicks(SEED, r.kyoku, event, seat, prevHand, n)[0] };
    expect(r.from, `${log} ${kind}`).toEqual(expected);
    expect(r.to.kind, `${log} ${kind}`).toBe(kind === "kakan" ? "kakan" : "meld");
  }
});

// rulebot：北抜きの多い対局。v06-selfplay：席 0 がツモった牌で暗槓する（伏せた席の暗槓は、ツモった牌が赤かを使わずに公開版と同じ並び）
for (const [log, seat, min] of [["rulebot", 0, 500], ["v06-selfplay", 1, 600]] as const) {
test(`hidden hands: nothing of the other hands is in the DOM (same as the public log, apart from the own seat) — ${log}`, async ({ page, browser }, info) => {
  test.skip(info.project.name !== "pc", "横画面の 1 つで確かめる（縦画面は描く関数が同じ）");
  test.setTimeout(300_000);
  const pub = await browser.newPage({ viewport: page.viewportSize() ?? undefined });
  // 注釈は読まない（下の席の判断は自分の手なので、ここでは比べない）。ほかの席の判断が出ないことは下で確かめる
  await open(page, `log=fixtures/${log}.mjlog.jsonl&anim=0&hide=1&seat=${seat}`);
  await open(pub, `log=fixtures/${log}.public.mjlog.jsonl&anim=0&hide=1&seat=${seat}`);
  const snap = (p: Page) =>
    p.evaluate((own) => {
      const t = document.querySelector("#table")!.cloneNode(true) as HTMLElement;
      t.querySelectorAll(`.self, .ryu-row[data-seat='${own}']`).forEach((e) => e.remove());
      t.querySelectorAll("[data-flash]").forEach((e) => e.removeAttribute("data-flash"));
      return t.innerHTML.replace(/blob:[^)&"]+/g, "blob");
    }, seat);
  const kyokus = await page.evaluate(() => document.querySelectorAll("#kyoku option").length);
  let compared = 0;
  for (let k = 0; k < kyokus; k++) {
    for (let e = 0; ; e++) {
      const a = await page.evaluate(async ([k, e]) => {
        await window.__replay.goto(k!, e!);
        return window.__replay.position()!.event;
      }, [k, e]);
      await pub.evaluate(async ([k, e]) => window.__replay.goto(k!, e!), [k, e]);
      if (a !== e) break;
      const [x, y] = await Promise.all([snap(page), snap(pub)]);
      expect(x, `kyoku ${k} event ${e}`).toBe(y);
      compared++;
    }
  }
  expect(compared).toBeGreaterThan(min);
  await pub.close();
});
}

test("hidden hands: other seats' AI decisions are not shown, and the predict review is locked", async ({ page }, info) => {
  test.skip(info.project.name !== "pc", "判断の一覧（横の欄）は横画面だけ");
  await open(page, "log=fixtures/rl-s2b-predict.mjlog.jsonl&annot=fixtures/rl-s2b-predict.annot.jsonl&anim=0&seat=0");
  // 他家の判断のある時点を探す
  const ev = await page.evaluate(async () => {
    for (let e = 1; e < 200; e++) {
      await window.__replay.goto(0, e);
      if (document.querySelector(".other-seat")) return e;
    }
    return -1;
  });
  expect(ev).toBeGreaterThan(0);
  await expect(page.locator("#predictBtn")).toBeEnabled();
  await page.locator("summary").first().click();
  await page.locator("#hide").check();
  await expect(page.locator(".other-seat")).toHaveCount(0);
  await expect(page.locator("#predictBtn")).toBeDisabled();
  const sideSeats = await page.locator("#side [data-seat]").evaluateAll((els) => [...new Set(els.map((e) => (e as HTMLElement).dataset.seat))]);
  expect(sideSeats.every((s) => s === "0")).toBe(true);
});
