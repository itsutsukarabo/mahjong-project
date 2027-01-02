// 固定レイアウトの口（@mj/render-2d の renderFixed・@mj/table-overlay。GAME_UI §9.10・§9.19 のテストの案）を、見本のページ fixed.html で確かめる。
// 矩形の数字は §9.10 の表（重ねる表示の分は render-2d の fixed.test.ts と同じ）。画面の大きさはこのテストの中で決めるので pc でだけ回す
import type { Page } from "@playwright/test";
import type { TableView } from "@mj/log-types";
import { expect, test } from "./guard";

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "画面の大きさはテストの中で変える");
});

type R = { x: number; y: number; w: number; h: number };

async function open(page: Page, query: string, w = 1920, h = 1080): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.setViewportSize({ width: w, height: h });
  await page.goto(`/fixed.html?${query}`);
  await page.waitForSelector("body[data-ready]");
  return errors;
}

/** 画面の要素の矩形を 1920×1080 の座標で（倍率と余りの帯を戻す） */
const rectsOf = (page: Page, sel: string): Promise<R[]> =>
  page.evaluate((s) => {
    const o = document.querySelector("#screen > .fx-host")!.getBoundingClientRect();
    const k = window.__fixed.scale();
    return [...document.querySelectorAll(s)].map((e) => {
      const b = e.getBoundingClientRect();
      return { x: (b.left - o.left) / k, y: (b.top - o.top) / k, w: b.width / k, h: b.height / k };
    });
  }, sel);

const inside = (r: R, f: R, tol = 0.6) => r.x >= f.x - tol && r.y >= f.y - tol && r.x + r.w <= f.x + f.w + tol && r.y + r.h <= f.y + f.h + tol;
const hit = (a: R, b: R, tol = 0.6) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > tol && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > tol;

// §9.10 の表
const STRIP: Record<string, R> = { left: { x: 327, y: 74, w: 66, h: 722 }, top: { x: 599, y: 10, w: 722, h: 66 }, right: { x: 1527, y: 10, w: 66, h: 722 } };
const RIVER: Record<string, [R, R]> = {
  self: [{ x: 801, y: 623, w: 318, h: 205 }, { x: 1119, y: 761, w: 214, h: 67 }],
  right: [{ x: 1127, y: 297, w: 205, h: 318 }, { x: 1265, y: 83, w: 67, h: 214 }],
  top: [{ x: 801, y: 84, w: 318, h: 205 }, { x: 587, y: 84, w: 214, h: 67 }],
  left: [{ x: 588, y: 297, w: 205, h: 318 }, { x: 588, y: 615, w: 67, h: 214 }],
};
/** 自分の席 → 席 0〜2 の場所（空くのは北の席） */
const PLACES = [["self", "right", "top"], ["left", "self", "right"], ["top", "left", "self"]] as const;

for (const view of [0, 1, 2]) {
  test(`the drawn table keeps to the rectangles of GAME_UI §9.10 (view seat ${view}, empty place ${["left", "top", "right"][view]})`, async ({ page }) => {
    for (const scene of ["start", "melds", "kakan", "ankan", "daiminkan"]) {
      const errors = await open(page, `view=${view}&scene=${scene}`);
      expect(await page.evaluate(() => window.__fixed.draw().pushed)).toEqual([]);
      const tiles: [string, R][] = [];
      for (const seat of [0, 1, 2]) {
        const pos = PLACES[view]![seat]!;
        const [main, ext] = RIVER[pos]!;
        for (const r of await rectsOf(page, `#screen [data-part=river][data-seat="${seat}"] .tile`)) {
          const union = pos === "self" || pos === "top" ? { x: Math.min(main.x, ext.x), y: ext.y, w: main.w + ext.w, h: ext.h } : { x: ext.x, y: Math.min(main.y, ext.y), w: ext.w, h: main.h + ext.h };
          expect(inside(r, main) || inside(r, union), `${scene} river ${pos} ${JSON.stringify(r)}`).toBe(true);
          tiles.push([`river-${pos}`, r]);
        }
        if (pos === "self") continue;
        // 帯の隣・帯の続きの抜いた牌の欄（.nuki-beside・[data-part=nuki]。北抜きのある卓の全部）は、帯の外に置く作り：下の「places for pulled」のテストで見る
        const st = await rectsOf(page, `#screen .strip[data-seat="${seat}"] .tile:not(.nuki-beside .tile, [data-part=nuki] .tile)`);
        expect(st.length).toBeGreaterThan(0);
        for (const r of st) {
          expect(inside(r, STRIP[pos]!), `${scene} strip ${pos} ${JSON.stringify(r)}`).toBe(true);
          tiles.push([`strip-${pos}`, r]);
        }
      }
      // 自分の手牌：左端 202・ツモ牌・右端・上下
      // 抜いた牌の欄（北抜きのある卓。上の段は y 836 から）は §9.10 の断りの形：下の「places for pulled」のテストでボタン・持ち時間に当たらないことを見る
      const self = await rectsOf(page, "#screen [data-part=self] .tile:not([data-part=nuki] .tile)");
      const block = { l: Math.min(...self.map((r) => r.x)), b: Math.max(...self.map((r) => r.y + r.h)), t: Math.min(...self.map((r) => r.y)) };
      expect(block.b).toBeCloseTo(1064, 0);
      expect(block.t).toBeGreaterThanOrEqual(892);
      if (scene === "start" || scene === "melds" || scene === "kakan") expect(block.l, scene).toBeCloseTo(202, 0);
      if (scene === "start") {
        const [d] = await rectsOf(page, "#screen [data-part=self] .tile-drawn");
        expect([d!.x, d!.y, d!.w, d!.h].map(Math.round)).toEqual([1500, 933, 96, 131]);
      }
      tiles.push(...self.map((r): [string, R] => ["self", r]));
      // 牌は画面の中にあり、重ねる表示（札・ドラ表示・本場と供託）とも、対戦の操作の矩形とも重ならない
      const over = [...(await rectsOf(page, ".fx-overlay > .fx-box:not(.shout-anchor)")), ...(await rectsOf(page, ".own-box"))];
      expect(over.length).toBe(1 + 1 + 3 + 4 + 2 + 1 + 6);
      for (const [name, r] of tiles) {
        expect(inside(r, { x: 0, y: 0, w: 1920, h: 1080 }), `${scene} ${name} off the screen`).toBe(true);
        for (const o of over) expect(hit(r, o), `${scene} ${name} ${JSON.stringify(r)} × ${JSON.stringify(o)}`).toBe(false);
      }
      // 重ねる表示の中身（牌・字）は、自分の箱からはみ出さない
      const spill = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".fx-overlay > .fx-box:not(.shout-anchor)")].filter((e) => e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight).map((e) => `${e.className} ${e.scrollWidth}/${e.clientWidth} ${e.scrollHeight}/${e.clientHeight}`),
      );
      expect(spill).toEqual([]);
      expect(errors).toEqual([]);
    }
  });
}

test("the dora cluster has the honba and deposits (the centre does not), and the plates show the given rank text", async ({ page }) => {
  const errors = await open(page, "view=0&scene=melds");
  await expect(page.locator("#screen [data-part=center] .center-sticks")).toHaveCount(0);
  await expect(page.locator("#screen [data-part=sticks] .center-sticks")).toHaveAttribute("title", "2本場・供託 1");
  await expect(page.locator("#screen .plate-rank")).toHaveText(["七段", "八段", "七段"]);
  expect(errors).toEqual([]);
});

test("more than 22 river tiles: the third row is packed by overlapping and stays in its frame", async ({ page }) => {
  for (const n of [22, 23, 27]) {
    await open(page, `view=0&scene=start&river=${n}`);
    const rs = await rectsOf(page, '#screen [data-part=river][data-seat="0"] .tile');
    expect(rs.length).toBe(n);
    const [main, ext] = RIVER.self!;
    const row = rs.slice(12);
    for (const r of row) expect(inside(r, { x: main.x, y: ext.y, w: main.w + ext.w, h: ext.h })).toBe(true);
    const overlaps = row.slice(1).filter((r, i) => r.x < row[i]!.x + row[i]!.w - 0.5).length;
    expect(overlaps, String(n)).toBe(n === 22 ? 0 : row.length - 1);
  }
});

for (const [w, h, dpr] of [[1280, 720, 1], [2560, 1440, 1], [1920, 1200, 1], [1536, 864, 1.25], [1280, 720, 1.5]] as const) {
  test(`scaled to ${w}×${h} (dpr ${dpr}): rectangles × scale, sharp tiles, and moves start where the tile was`, async ({ browser }, info) => {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr, baseURL: info.project.use.baseURL });
    const page = await ctx.newPage();
    const errors = await open(page, "view=0&scene=melds", w, h);
    const k = Math.min(w / 1920, h / 1080);
    expect(await page.evaluate(() => window.__fixed.scale())).toBeCloseTo(k, 9);
    const got = await page.evaluate(() => {
      const s = window.__fixed.draw();
      return [...document.querySelectorAll<HTMLElement>(".own-box, .fx-overlay > .plate")].map((e) => {
        const b = e.getBoundingClientRect();
        const r = s.rects[e.dataset.id ?? ({ 0: "plate-self", 1: "plate-right", 2: "plate-top" } as Record<string, string>)[e.dataset.seat!]!]!;
        return { id: e.dataset.id ?? `plate ${e.dataset.seat}`, b: [b.left, b.top, b.width, b.height], r: [r.x, r.y, r.w, r.h] };
      });
    });
    expect(got.length).toBeGreaterThan(10);
    const off = [(w - 1920 * k) / 2, (h - 1080 * k) / 2, 0, 0];
    for (const g of got) g.b.forEach((v, i) => expect(Math.abs(v - (g.r[i]! * k + off[i]!)), `${g.id} ${i}`).toBeLessThanOrEqual(1));
    // 手がかりの点の tile も 1920×1080 の座標
    const t = await page.evaluate(() => window.__fixed.tile("h:0:0")!);
    expect(Math.abs(t.si[0] - 202)).toBeLessThanOrEqual(1);
    expect(Math.abs(t.so[1] - 1064)).toBeLessThanOrEqual(1);
    // 一枚絵の段は、見える大きさ（CSS px × 倍率 × dpr）以上（ぼやけない）
    const blurry = await page.evaluate(async (d) => {
      const size = new Map<string, number>();
      const out: string[] = [];
      for (const e of document.querySelectorAll<HTMLElement>("#screen .tile-a")) {
        const url = /url\("(.*?)"\)/.exec(getComputedStyle(e).backgroundImage)![1]!;
        if (!size.has(url)) {
          const im = new Image();
          im.src = url;
          await im.decode();
          size.set(url, im.naturalWidth / 10);
        }
        const b = e.getBoundingClientRect();
        // 縦向きの一枚絵のマスは牌の幅、横向きは牌の高さ
        const need = (e.classList.contains("tile-sideways") ? Math.max(b.width, b.height) : Math.min(b.width, b.height)) * d;
        if (size.get(url)! < Math.floor(need)) out.push(`${e.dataset.tile} ${size.get(url)} < ${need}`);
      }
      return out;
    }, dpr);
    expect(blurry).toEqual([]);
    // 打牌：手牌から河へ動く牌は、動き始めに元の位置にいる（どちらも画面の px）
    const drift = await page.evaluate(() => {
      const c = (e: Element) => {
        const b = e.getBoundingClientRect();
        return [b.left + b.width / 2, b.top + b.height / 2];
      };
      const v = structuredClone(window.__fixed.view());
      const from = c(document.querySelector('[data-key="d:0"]')!);
      const s = v.seats[0]!;
      s.river.push({ pai: s.drawn!, tsumogiri: true, riichi: false, called: false, ron: false });
      s.drawn = null;
      v.event_idx++;
      v.event_type = "dahai";
      v.actor = 0;
      const n = window.__fixed.set(v, true);
      const e = document.querySelector(`[data-key="r:0:${s.river.length - 1}"]`)!;
      for (const a of e.getAnimations()) {
        a.pause();
        a.currentTime = 0;
      }
      const at = c(e);
      return { n, d: Math.hypot(at[0]! - from[0]!, at[1]! - from[1]!) };
    });
    expect(drift.n).toBeGreaterThan(0);
    expect(drift.d).toBeLessThanOrEqual(1.5);
    expect(errors).toEqual([]);
    await ctx.close();
  });
}

test("through a whole hanchan no overlay moves by a pixel, and hands move only for a kan wider than its slot", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto("/?log=fixtures/rl-s3-hanchan.mjlog.jsonl&anim=0&seat=0");
  await page.evaluate(() => window.__replay.ready);
  const views = (await page.evaluate(async () => {
    const out: unknown[] = [];
    await window.__replay.goto(0, 0);
    do out.push(structuredClone(window.__replay.view()));
    while (await window.__replay.next());
    return out;
  })) as TableView[];
  expect(views.length).toBeGreaterThan(300);
  const errors = await open(page, "view=0&scene=start&show=1");
  const r = await page.evaluate((vs) => {
    const overlays = new Set<string>();
    const moved: string[] = [];
    const types = new Set<string>();
    let prev: { kyoku: number; first: Record<string, string>; kan: Record<string, number> } | null = null;
    for (const v of vs) {
      types.add(v.event_type);
      window.__fixed.set(v);
      const s = window.__fixed.draw();
      const { result: _r, ...rest } = s.rects;
      overlays.add(
        JSON.stringify([rest, [...document.querySelectorAll(".fx-overlay > .fx-box")].map((e) => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }), { ...s.anchors, tile: null }]),
      );
      const first: Record<string, string> = {};
      const kan: Record<string, number> = {};
      for (const x of v.seats) {
        const b = document.querySelector(`[data-key="h:${x.seat}:0"]`)?.getBoundingClientRect();
        if (b) first[x.seat] = `${Math.round(b.x)},${Math.round(b.y)}`;
        kan[x.seat] = x.melds.filter((m) => m.type === "ankan" || m.type === "daiminkan").length;
      }
      if (prev && prev.kyoku === v.kyoku_idx) for (const k of Object.keys(first)) if (prev.first[k] && prev.first[k] !== first[k] && prev.kan[k] === kan[k]) moved.push(`${v.kyoku_idx}:${v.event_idx} ${v.event_type} seat ${k} ${prev.first[k]} → ${first[k]}`);
      prev = { kyoku: v.kyoku_idx, first, kan };
    }
    return { overlays: overlays.size, moved, types: [...types] };
  }, views);
  for (const t of ["tsumo", "dahai", "kita", "pon", "ankan", "kakan"]) expect(r.types).toContain(t);
  expect(r.overlays).toBe(1);
  expect(r.moved).toEqual([]);
  expect(errors).toEqual([]);
});

test("tile states change how a tile looks, never where the others are; they can be changed without redrawing", async ({ page }) => {
  const errors = await open(page, "view=0&scene=melds");
  const others = () => rectsOf(page, '#screen .tile:not([data-key="h:0:2"])');
  const before = await others();
  const [sel0] = await rectsOf(page, '#screen [data-key="h:0:2"]');
  const n = await page.evaluate(() => window.__fixed.states({ "h:0:0": "selectable", "h:0:1": "dimmed", "h:0:2": "selected", "r:1:10": "callable", "ka:1:1": "callable", "nothing:0": "dimmed" }));
  expect(n).toBe(5);
  expect(await others()).toEqual(before);
  const [sel1] = await rectsOf(page, '#screen [data-key="h:0:2"]');
  expect(sel1!.y - sel0!.y).toBeCloseTo(-8, 1);
  const look = (key: string) =>
    page.locator(`#screen [data-key="${key}"]`).evaluate((e) => {
      const c = getComputedStyle(e);
      return { filter: c.filter, outline: c.outlineWidth, mark: getComputedStyle(e, "::after").content };
    });
  expect((await look("h:0:1")).filter).toBe("brightness(0.5)");
  expect((await look("r:1:10")).outline).toBe("4px");
  expect((await look("r:1:10")).mark).toBe('""');
  expect((await look("h:0:0")).filter).toBe("none");
  // 選べる牌は下の線が光る（色だけでなく、線の有無で分かるように暗い牌の線と差がある）
  const line = (i: number) => page.locator(`#screen .slot[data-slot="${i}"] .fx-line`).evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(await line(0)).not.toBe(await line(1));
  expect(await page.evaluate(() => window.__fixed.states({}))).toBe(0);
  await expect(page.locator("#screen [data-state]")).toHaveCount(0);
  expect(await rectsOf(page, '#screen [data-key="h:0:2"]')).toEqual([sel0]);
  expect(errors).toEqual([]);
});

test("the overlay parts need nothing of the table: painted alone they are the same; the own hand can be painted alone or on the table", async ({ page }) => {
  const errors = await open(page, "view=1&scene=melds");
  const r = await page.evaluate(() => {
    const over = document.querySelector(".fx-host-over")!;
    const rects = window.__fixed.draw().rects;
    const host = document.createElement("div");
    window.__fixed.overlayOnly(host, rects);
    const selfGeo = () => [...document.querySelectorAll("#screen [data-part=self] .tile")].map((e) => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; });
    const same = host.innerHTML === over.innerHTML;
    const front = document.querySelector("#screen .fx-front")!.innerHTML;
    const a = selfGeo();
    window.__fixed.draw({ selfHand: "table" });
    const b = selfGeo();
    const noFront = document.querySelector("#screen .fx-front") === null;
    const alone = document.createElement("div");
    window.__fixed.selfOnly(alone);
    return { same, tiles: a.length, geo: JSON.stringify(a) === JSON.stringify(b), noFront, alone: alone.firstElementChild!.innerHTML === front };
  });
  expect(r).toEqual({ same: true, tiles: r.tiles, geo: true, noFront: true, alone: true });
  expect(r.tiles).toBeGreaterThan(10);
  expect(errors).toEqual([]);
});

test("in the classic layouts the new options change nothing unless given: rank text, sticks with the dora, tile states", async ({ page }) => {
  const errors = await open(page, "view=0&scene=melds");
  const r = await page.evaluate(() => {
    const out: Record<string, unknown>[] = [];
    for (const [w, h] of [[1440, 860], [390, 800]] as const) {
      const host = document.createElement("div");
      document.body.append(host);
      const geo = () => [...host.querySelectorAll(".tile")].map((e) => { const b = e.getBoundingClientRect(); return `${b.x},${b.y},${b.width},${b.height}`; }).join(";");
      const info = () => ({ ranks: [...host.querySelectorAll(".plate-rank")].map((e) => e.textContent).join(" "), center: host.querySelectorAll(".center .center-sticks").length, dora: host.querySelectorAll("[data-part=dora] .center-sticks").length, states: host.querySelectorAll("[data-state]").length });
      window.__fixed.classic(host, w, h);
      const base = { ...info(), html: host.innerHTML, geo: geo() };
      window.__fixed.classic(host, w, h, { ranks: { 1: "八段" }, rankless: [0, 1], sticks: "dora", states: { "r:0:0": "callable" } });
      const given = { ...info(), geo: geo() };
      window.__fixed.classic(host, w, h, { sticks: "center", states: {}, scale: 1 });
      out.push({ base: { ranks: base.ranks, center: base.center, dora: base.dora, states: base.states }, given: { ranks: given.ranks, center: given.center, dora: given.dora, states: given.states }, sameTiles: base.geo === given.geo, defaults: host.innerHTML === base.html });
      host.remove();
    }
    return out;
  });
  for (const x of r) {
    expect(x.base).toEqual({ ranks: "段位 — 段位 — 段位 —", center: 1, dora: 0, states: 0 });
    expect(x.defaults).toBe(true);
    expect(x.sameTiles).toBe(true);
    expect(x.given).toMatchObject({ center: 0, dora: 1, states: 1 });
    // 席 0 は出さない（rankless）、席 1 は渡した文字（rankless より先）、席 2 は今までの枠。並びは描く順（配置で違う）
    expect(["八段 段位 —", "段位 — 八段"]).toContain((x.given as { ranks: string }).ranks);
  }
  expect(errors).toEqual([]);
});

// 2026-12-13 オーナー：鳴いた牌の横向きは、出した人が座っている場所（鳴いた人から見て左・上・右）で決める。GAME_UI §8.4 の 8、REPLAY_UI §3.6
test("a called tile points at the place of the player it came from: left, middle or right (pon, daiminkan, kakan), on the table and in the result window", async ({ page }) => {
  /** 鳴いた人から見た、相手の座っている場所（画面の場所は 自分 → 右 → 上 → 左 の順に回る） */
  const placeOf = (caller: string, from: string): "left" | "top" | "right" => {
    const order = ["self", "right", "top", "left"];
    return (["right", "top", "left"] as const)[(order.indexOf(from) - order.indexOf(caller) + 3) % 4]!;
  };
  const seen = new Set<string>();
  for (const view of [0, 1, 2]) {
    const errors = await open(page, `view=${view}&scene=start&show=1`);
    for (const type of ["pon", "daiminkan", "kakan"] as const) {
      for (const caller of [0, 1, 2]) {
        for (const from of [0, 1, 2].filter((x) => x !== caller)) {
          const got = await page.evaluate(
            ([t, c, f]) => {
              const v = structuredClone(window.__fixed.view());
              const m = { type: t, pai: "P", consumed: t === "pon" ? ["P", "P"] : ["P", "P", "P"], target: f } as (typeof v.seats)[0]["melds"][0];
              for (const s of v.seats) s.melds = s.seat === c ? [m] : [];
              v.result = { horas: [{ actor: c, target: f, pai: "1m", points: 1000, han: 1, fu: 30, yakuman: 0, yaku: [], deltas: [0, 0, 0], scores: [35000, 35000, 35000], dora_indicators: [], ura_indicators: [], hand: { tehai: ["1m"], melds: [m], kita: 0 } }], ryukyoku: null } as unknown as typeof v.result;
              window.__fixed.set(v);
              const shape = (e: Element) => [...e.children].map((x) => (x.classList.contains("kakan-stack") ? [...x.children].map((y) => (y as HTMLElement).dataset.meldTile).join("/") : (x as HTMLElement).dataset.meldTile)).join(" ");
              return { table: [...document.querySelectorAll(".fx-host:not(.fx-host-over) .meld")].map(shape), result: [...document.querySelectorAll(".result .meld")].map(shape) };
            },
            [type, caller, from] as const,
          );
          const at = placeOf(PLACES[view]![caller]!, PLACES[view]![from]!);
          seen.add(`${PLACES[view]![caller]} ${at}`);
          const own = type === "daiminkan" ? 3 : 2;
          const want = Array.from({ length: own }, () => "up");
          want.splice({ left: 0, top: 1, right: own }[at], 0, type === "kakan" ? "side/side" : "side");
          expect(got.table, `view ${view}: ${type} by ${caller} from ${from} (${at})`).toEqual([want.join(" ")]);
          expect(got.result, `result window, view ${view}: ${type} by ${caller} from ${from}`).toEqual([want.join(" ")]);
        }
      }
    }
    expect(errors).toEqual([]);
  }
  // 自分が鳴く形は、相手が左・上・右の 3 通りとも出る
  expect([...seen].filter((x) => x.startsWith("self")).sort()).toEqual(["self left", "self right", "self top"]);
  // 今までの配置は、三麻では上がいつも空くので左右の 2 通りのまま
  const classic = await page.evaluate(() => {
    const host = document.createElement("div");
    document.body.append(host);
    const v = structuredClone(window.__fixed.view());
    for (const s of v.seats) s.melds = [0, 1, 2].filter((f) => f !== s.seat).map((f) => ({ type: "pon", pai: "P", consumed: ["P", "P"], target: f }) as (typeof s.melds)[0]);
    v.result = null;
    window.__fixed.set(v);
    window.__fixed.classic(host, 1440, 860);
    return [...host.querySelectorAll(".meld")].map((e) => [...e.children].findIndex((x) => (x as HTMLElement).dataset.meldTile === "side"));
  });
  expect(classic.length).toBe(6);
  expect(classic.filter((i) => i === 1)).toEqual([]);
});

// 名前の札（GAME_UI §8.4、2026-12-14）：固定レイアウトでは地と枠のある札。名前は 15px、長いと 12px まで小さく、切れずに入る。
// 切れたときのために title に全部の名前。今までの配置（配信・牌譜再生画面）の札は変わらない（地なし・12px）
test("name plates: a plate with a background and a border, the names fit, and the title has the whole name", async ({ page }) => {
  const errors = await open(page, "view=0&scene=start");
  const names = ["あなた", "AI（s3 u560・抽選）", "AI（s3c u150）", "AI（s3c u1234・抽選）", "AI（s3d2 u12345・抽選）"];
  for (const name of names) {
    for (const oya of [0, 1, 2]) {
      const got = await page.evaluate(
        ([nm, o]) => {
          const v = structuredClone(window.__fixed.view());
          for (const s of v.seats) s.name = nm;
          v.oya = o;
          window.__fixed.set(v);
          return [...document.querySelectorAll<HTMLElement>(".fx-overlay > .plate")].map((p) => {
            const n = p.querySelector<HTMLElement>(".plate-name")!;
            const cs = getComputedStyle(p);
            return {
              seat: Number(p.dataset.seat), title: n.title, fs: parseFloat(getComputedStyle(n).fontSize), cut: n.scrollWidth > n.clientWidth,
              bg: cs.backgroundColor, border: parseFloat(cs.borderTopWidth), w: p.offsetWidth, h: p.offsetHeight,
            };
          });
        },
        [name, oya] as const,
      );
      expect(got.length).toBe(3);
      for (const p of got) {
        const at = `${name} seat ${p.seat} oya ${oya}`;
        expect(p.title, at).toBe(name);
        expect(p.bg, at).not.toBe("rgba(0, 0, 0, 0)");
        expect(p.border, at).toBe(1);
        expect([p.w, p.h], at).toEqual([190, p.seat === 0 ? 52 : 56]);
        expect(p.fs, at).toBeGreaterThanOrEqual(12);
        expect(p.fs, at).toBeLessThanOrEqual(15);
        // 12px まで小さくしても入らない名前だけ「…」で切れてよい（ここでは「AI（s3d2 u12345・抽選）」の親だけ。title で全部が読める）
        if (p.cut) expect([p.fs, name, p.seat === oya], at).toEqual([12, "AI（s3d2 u12345・抽選）", true]);
      }
      // 今の対戦の名前（「あなた」「AI（s3c u150）」）は、親でも 15px のまま
      if (name === "あなた" || name === "AI（s3c u150）") expect(got.map((p) => p.fs), `${name} oya ${oya}`).toEqual([15, 15, 15]);
    }
  }
  // 今までの配置の札は地も枠もなく、字は 12px のまま（title だけ足した）
  const classic = await page.evaluate(() => {
    const host = document.createElement("div");
    document.body.append(host);
    window.__fixed.classic(host, 1440, 860);
    return [...host.querySelectorAll<HTMLElement>(".plate")].map((p) => ({ bg: getComputedStyle(p).backgroundColor, border: getComputedStyle(p).borderTopWidth, fs: getComputedStyle(p).fontSize, title: p.querySelector<HTMLElement>(".plate-name")!.title }));
  });
  expect(classic.length).toBe(3);
  for (const p of classic) expect([p.bg, p.border, p.fs, p.title.length > 0]).toEqual(["rgba(0, 0, 0, 0)", "0px", "12px", true]);
  expect(errors).toEqual([]);
});

// 結果の窓の下のボタン（GAME_UI §8.4-12）：渡さなければ今までの「閉じる」、渡せば右下に画面ごとのボタン（対戦は「次の局へ」）。
// 対局の終わりの窓も同じ。順位の列は、飛びの席があるときだけ「1位 飛び」が 1 行に入る幅に広げる（ないときは 40px のまま）
test("the result windows: the default close button, or the buttons the screen gives; the rank column fits 'tobi' on one line", async ({ page }) => {
  const errors = await open(page, "view=0&scene=start");
  const got = await page.evaluate(() => {
    const v = structuredClone(window.__fixed.view());
    v.result = { horas: [], ryukyoku: { reason: "exhaustive", tenpai: [true, false, false], hands: [["1m", "2m", "3m"], null, null], deltas: [2000, -1000, -1000], scores: [37000, 34000, 34000] } } as unknown as typeof v.result;
    window.__fixed.set(v);
    const labels = (sel: string) => [...document.querySelectorAll<HTMLElement>(`${sel} button`)].map((b) => `${b.id}:${b.textContent}`);
    const out: Record<string, unknown> = {};
    window.__fixed.draw({ showResult: true });
    out.defaultResult = labels(".result");
    let pressed = 0;
    window.__fixed.draw({ showResult: true, resultButtons: [{ label: "次の局へ", id: "nextKyoku", onClick: () => pressed++ }] });
    out.gameResult = labels(".result");
    document.querySelector<HTMLButtonElement>("#nextKyoku")!.click();
    out.pressed = pressed;
    const row = document.querySelector<HTMLElement>(".result-buttons")!.getBoundingClientRect();
    const box = document.querySelector<HTMLElement>(".result")!.getBoundingClientRect();
    const btn = document.querySelector<HTMLElement>("#nextKyoku")!.getBoundingClientRect();
    out.right = box.right - btn.right < 30 && btn.left > box.left + box.width / 2 && row.bottom <= box.bottom;

    const meta = (tobi: boolean[]) => ({ game_id: "fixed", visibility: "full", num_players: 3, players: ["あなた", "AI（s3c u301）", "AI（s3c u302）"], kyokus: [], game_end: { scores: [60000, 46000, -1000], ranks: [1, 2, 3], settlement: [40, 6, -46], tobi, chips_total: [0, 0, 0] } });
    const rankCol = () => {
      const rows = [...document.querySelectorAll<HTMLElement>(".result-final .final-row:not(.final-headrow)")];
      return {
        col: getComputedStyle(rows[0]!).gridTemplateColumns.split(" ")[0],
        lines: rows.map((r) => {
          const e = r.querySelector<HTMLElement>(".final-rank")!;
          return Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight === "normal" ? "20" : getComputedStyle(e).lineHeight));
        }),
        text: rows.map((r) => r.querySelector<HTMLElement>(".final-rank")!.textContent),
      };
    };
    window.__fixed.draw({ showGameEnd: true, meta: meta([false, false, false]) as never });
    out.endDefault = labels(".result-final");
    out.noTobi = rankCol();
    window.__fixed.draw({ showGameEnd: true, meta: meta([false, false, true]) as never, gameEndButtons: [{ label: "牌譜を保存", onClick: () => {} }, { label: "もう一度", id: "again", onClick: () => {} }] });
    out.endGame = labels(".result-final");
    out.tobi = rankCol();
    return out;
  });
  expect(got.defaultResult).toEqual([":閉じる"]);
  expect(got.gameResult).toEqual(["nextKyoku:次の局へ"]);
  expect(got.pressed).toBe(1);
  expect(got.right).toBe(true);
  expect(got.endDefault).toEqual([":閉じる"]);
  expect(got.endGame).toEqual([":牌譜を保存", "again:もう一度"]);
  expect(got.noTobi).toMatchObject({ col: "40px", text: ["1位", "2位", "3位"] });
  expect(got.tobi).toMatchObject({ col: "76px", text: ["1位", "2位", "3位 飛び"], lines: [1, 1, 1] });
  expect(errors).toEqual([]);
});

// 手牌の下の線の太さ（FixedOptions.selfLine、GAME_UI §8.4-3）：既定 6px（対戦）、0 で線なし（配信の固定レイアウト）。牌の位置は変わらない
test("the line under the own hand: 6px by default, none with selfLine 0, and the tiles do not move", async ({ page }) => {
  const errors = await open(page, "view=0&scene=melds");
  const got = await page.evaluate(() => {
    const look = () => ({
      lines: [...document.querySelectorAll<HTMLElement>("#screen .fx-line")].map((e) => e.getBoundingClientRect().height / window.__fixed.scale()),
      tiles: [...document.querySelectorAll<HTMLElement>("#screen [data-part=self] .tile")].map((e) => {
        const b = e.getBoundingClientRect();
        return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)].join(",");
      }),
    });
    const out: Record<string, unknown> = {};
    window.__fixed.draw();
    out.def = look();
    window.__fixed.draw({ selfLine: 0 });
    out.none = look();
    window.__fixed.draw({ selfLine: 16 });
    out.thick = look();
    const bad = [17, -1, 2.5].map((h) => {
      try {
        window.__fixed.draw({ selfLine: h });
        return "drawn";
      } catch {
        return "refused";
      }
    });
    window.__fixed.draw();
    out.bad = bad;
    return out;
  });
  const { def, none, thick } = got as Record<string, { lines: number[]; tiles: string[] }>;
  expect(def!.lines.length).toBe(8); // 手牌 7 枚（副露 2 つ）＋ツモ牌
  expect(new Set(def!.lines.map(Math.round))).toEqual(new Set([6]));
  expect(none!.lines).toEqual([]);
  expect(new Set(thick!.lines.map(Math.round))).toEqual(new Set([16]));
  expect(none!.tiles).toEqual(def!.tiles);
  expect(thick!.tiles).toEqual(def!.tiles);
  expect(got.bad).toEqual(["refused", "refused", "refused"]);
  expect(errors).toEqual([]);
});

// 同梱の字体（@mj/fonts、GAME_UI §8.4-6）：?font=bundled のときだけ、ネットに出ずに同梱の woff2 を読み、"Noto Sans JP" として使える。
// 呼ばない画面（既定）は字体のファイルを読まない（今の見た目のまま）
test("the bundled font: loaded from the app's own files only when asked, with no network", async ({ page }) => {
  const fonts: string[] = [];
  const outside: string[] = [];
  await page.route("**/*", (route) => {
    const u = new URL(route.request().url());
    if (u.hostname !== "localhost" && u.hostname !== "127.0.0.1") {
      outside.push(u.href);
      return route.abort();
    }
    if (u.pathname.endsWith(".woff2")) fonts.push(u.pathname);
    return route.continue();
  });
  const errors = await open(page, "view=0&scene=start");
  expect(fonts).toEqual([]);
  await open(page, "view=0&scene=start&font=bundled");
  expect(await page.evaluate(() => document.body.dataset.font)).toBe("true");
  expect(fonts.length).toBe(1);
  expect(fonts[0]).toMatch(/^\/assets\/NotoSansJP-wght400-900-[\w-]+\.woff2$/);
  const faces = await page.evaluate(() =>
    [...document.fonts].filter((f) => f.family.replace(/"/g, "") === "Noto Sans JP").map((f) => `${f.status} ${f.weight}`),
  );
  expect(faces).toEqual(["loaded 400 900"]);
  expect(await page.evaluate(() => document.fonts.check('700 16px "Noto Sans JP"', "東南西北"))).toBe(true);
  expect(outside).toEqual([]);
  expect(errors).toEqual([]);
});

// 字の下限の口（GAME_UI §8.4-13、@mj/render-2d の style.ts の MIN_FONT_VAR）：変数を置かなければ今の大きさ、置けば頼まれた字がその値まで上がる。箱の大きさは変えない
test("the font-floor hook --mj-min-font: unset keeps every size; set raises the listed text to it, and the plates and windows keep their size", async ({ page }) => {
  const errors = await open(page, "view=0&scene=kakan");
  const got = await page.evaluate(() => {
    const SEL = [".plate", ".plate-name", ".plate-oya", ".plate-rank", ".plate-riichi", ".plate-arrow", ".dora", ".result-how", ".result-pao", ".pay-list", ".pay-extra", ".result-yaku", ".result-dora", ".result-indicators", ".ind-none", ".result-deltas", ".ryu-row", ".final-table", ".final-headrow", ".final-tobi", ".result-close"];
    const host = document.createElement("div");
    document.body.append(host);
    const v0 = structuredClone(window.__fixed.view());
    const hora = { horas: [{ actor: 0, target: 0, pai: "1m", points: 8000, han: 4, fu: 30, yakuman: 0, pao: 1, yaku: [{ id: "riichi", han: 1 }, { id: "dora", han: 3 }], deltas: [8300, -8300, 0], scores: [43300, 26700, 35000], dora_indicators: ["1m"], ura_indicators: [], hand: { tehai: ["1m", "2m", "3m"], melds: [], kita: 0 } }], ryukyoku: null };
    const ryu = { horas: [], ryukyoku: { reason: "exhaustive", tenpai: [true, false, false], hands: [["1m", "2m", "3m"], null, null], deltas: [2000, -1000, -1000], scores: [37000, 34000, 34000] } };
    const meta = { game_id: "fixed", visibility: "full", num_players: 3, players: ["あなた", "AI（s3c u301）", "AI（s3c u302）"], kyokus: [], game_end: { scores: [60000, 46000, -1000], ranks: [1, 2, 3], settlement: [40, 6, -46], tobi: [false, false, true], chips_total: [0, 0, 0] } };
    const scenes: [string, () => void][] = [
      ["hora", () => { window.__fixed.set({ ...v0, result: hora } as never); window.__fixed.draw({ showResult: true }); window.__fixed.classic(host, 1440, 860); }],
      ["ryukyoku", () => { window.__fixed.set({ ...v0, result: ryu } as never); window.__fixed.draw({ showResult: true }); }],
      ["end", () => { window.__fixed.set(v0); window.__fixed.draw({ showGameEnd: true, meta: meta as never }); }],
    ];
    const measure = () => {
      const out: Record<string, number[]> = {};
      for (const [name, go] of scenes) {
        go();
        for (const sel of SEL)
          for (const e of document.querySelectorAll<HTMLElement>(sel)) (out[`${name} ${sel}`] ??= []).push(parseFloat(getComputedStyle(e, sel === ".plate-oya" ? "::after" : null).fontSize));
        const boxes = [...document.querySelectorAll<HTMLElement>(".fx-overlay > .plate, .result")].map((e) => { const b = e.getBoundingClientRect(); return `${b.width.toFixed(1)}x${sel0(e)}`; });
        out[`${name} boxes`] = boxes.map((_, i) => i);
        (window as unknown as { __boxes: Record<string, string[]> }).__boxes ??= {};
        (window as unknown as { __boxes: Record<string, string[]> }).__boxes[name + (document.documentElement.style.getPropertyValue("--mj-min-font") || "unset")] = boxes;
      }
      return out;
    };
    function sel0(e: HTMLElement) { return e.classList.contains("result") ? "w" : e.getBoundingClientRect().height.toFixed(1); }
    const unset = measure();
    document.documentElement.style.setProperty("--mj-min-font", "20px");
    const set20 = measure();
    document.documentElement.style.removeProperty("--mj-min-font");
    const again = measure();
    return { unset, set20, again, boxes: (window as unknown as { __boxes: Record<string, string[]> }).__boxes };
  });
  const found = new Set(Object.keys(got.unset).filter((k) => !k.endsWith("boxes")).map((k) => k.split(" ")[1]));
  // 頼まれた字が、どれかの場面で描かれている（包のあるツモで .result-pao・.pay-list・本場の .pay-extra。.plate-arrow は今の配置にはない）
  for (const sel of [".plate", ".plate-name", ".plate-oya", ".plate-rank", ".plate-riichi", ".dora", ".result-how", ".result-pao", ".pay-list", ".pay-extra", ".result-yaku", ".result-dora", ".result-indicators", ".ind-none", ".result-deltas", ".ryu-row", ".final-table", ".final-headrow", ".final-tobi", ".result-close"]) expect(found, sel).toContain(sel);
  for (const [k, sizes] of Object.entries(got.unset)) {
    if (k.endsWith("boxes")) continue;
    expect(got.set20[k], k).toEqual(sizes.map((x) => Math.max(x, 20)));
    expect(got.again[k], k).toEqual(sizes);
  }
  // 変数を置かないときの大きさ（今の値。1920×1080 の fixed.html）
  expect(Math.min(...Object.entries(got.unset).filter(([k]) => !k.endsWith("boxes")).flatMap(([, v]) => v))).toBeLessThan(20);
  // 札・窓の幅と札の高さは変わらない（結果の窓は縦に伸びてよい）
  for (const name of ["hora", "ryukyoku", "end"]) expect(got.boxes[`${name}20px`], name).toEqual(got.boxes[`${name}unset`]);
  expect(errors).toEqual([]);
});

// ---- 北以外も抜く卓（フィーバー三麻）の、抜いた牌の 8 枚の欄（REPLAY_UI §3.1.1、オーナー 2026-12-16 の案 1）

/** 欄の四角と、ほかの部品（手牌・副露・河の枠・名前の札・ドラ・置き場所の表の箱）との重なり（px）と、画面の外に出た量 */
const nukiCheck = (root: string) => {
  const el = document.querySelector<HTMLElement>(root)!;
  const box = (e: Element) => e.getBoundingClientRect();
  const fr = box(el);
  const others: [string, DOMRect][] = [
    ...[...el.querySelectorAll(".river-box, .plate, .center, .dora, .fx-sticks")].map((e): [string, DOMRect] => [e.className, box(e)]),
    ...[...document.querySelectorAll<HTMLElement>(root === "#screen" ? "#own .own-box" : "#none")].map((e): [string, DOMRect] => [e.dataset.id!, box(e)]),
    ...[...el.querySelectorAll(".seat [data-part=hand] .tile, .seat .meld .tile")].map((e): [string, DOMRect] => [`tile ${(e as HTMLElement).dataset.key}`, box(e)]),
  ];
  const grids = [...el.querySelectorAll<HTMLElement>("[data-part=nuki]")];
  return grids.map((g, i) => {
    const q = box(g);
    const hits = [...others, ...grids.filter((_, j) => j !== i).map((e): [string, DOMRect] => ["nuki", box(e)])]
      .map(([n, r]) => ({ n, w: Math.min(q.right, r.right) - Math.max(q.left, r.left), h: Math.min(q.bottom, r.bottom) - Math.max(q.top, r.top) }))
      .filter((x) => x.w > 1 && x.h > 1)
      .map((x) => `${x.n} ${Math.round(x.w)}x${Math.round(x.h)}`);
    const out = Math.round(Math.max(0, fr.left - q.left, fr.top - q.top, q.right - fr.right, q.bottom - fr.bottom));
    const tiles = [...g.querySelectorAll<HTMLElement>(".tile")];
    const self = g.closest<HTMLElement>(".seat")!.dataset.part === "self";
    const cells = [...g.children].map((c) => box(c)).map((r) => [r.x, r.y, r.width, r.height].map((v) => Math.round(v)).join(","));
    return { self, hits, out, tiles: tiles.map((t) => t.dataset.tile), cells, size: tiles[0] ? [tiles[0].offsetWidth, tiles[0].offsetHeight] : null };
  });
};
const PULLED = ["1m", "Fm", "1m", "Bm", "1m", "Fm", "Bm", "1m"];

// 場面ごとにページを 1 回だけ開き、抜いた枚数は同じページで替える（前は枚数ごとに開き直し、1 本で 45 回。時間は確かめていない）
for (const rows of ["game", "stream"] as const)
  for (const view of [0, 1, 2])
    test(`eight places for pulled tiles, fixed layout (${rows} boxes, view ${view}): in the order they were pulled, full size, over nothing`, async ({ page }, info) => {
      test.skip(info.project.name !== "pc", "スマホの大きさでは同じ 1920×1080 を縮めるだけ");
      await page.setViewportSize({ width: 1920, height: 1080 });
      for (const scene of ["start", "melds", "kakan", "ankan", "daiminkan"]) {
        const cells: string[][][] = [];
        await page.goto(`/fixed.html?view=${view}&scene=${scene}&nuki=0&rows=${rows}`);
        await page.waitForSelector("body[data-ready='1']");
        for (const n of [0, 3, 8]) {
          await page.evaluate((kita) => {
            const v = structuredClone(window.__fixed.view());
            for (const s of v.seats) s.kita = kita;
            window.__fixed.set(v);
          }, PULLED.slice(0, n));
          const got = await page.evaluate(nukiCheck, "#screen");
          const at = `view ${view} ${scene} ${n}`;
          expect(got, at).toHaveLength(3);
          for (const g of got) {
            expect(g.tiles, at).toEqual(PULLED.slice(0, n));
            expect(g.cells, at).toHaveLength(8);
            // 大きさは今の三麻の北と同じ（帯に入らない槓 4 つでは、今と同じく他家の牌が全員そろって縮む）
            if (n) expect(g.size, at).toEqual(g.self ? [84, 114] : scene === "daiminkan" ? [31, 42] : [33, 45]);
            // 自分の枠に入らない槓が 4 つのときだけ、右の画面の外に出る（大明槓 159px・暗槓 39px。REPLAY_UI §3.1.1）。牌どうしは重ならない
            const over = g.self ? ({ daiminkan: 159, ankan: 39 }[scene] ?? 0) : 0;
            expect(Math.abs(g.out - over), `${at}: out ${g.out}`).toBeLessThanOrEqual(1);
            expect(g.hits, at).toEqual([]);
          }
          cells.push(got.map((g) => g.cells));
        }
        // 欄は抜く前から同じ場所（抜いても何も動かない）
        expect(cells[1]).toEqual(cells[0]);
        expect(cells[2]).toEqual(cells[0]);
      }
    });

// 北だけの卓（天鳳三麻。欄は 4 枚）：自分の欄は今の北の置き場に 2 × 2 で上へ積み（Q-配信-13 の答え B、オーナー 2027-01-02 10:50）、他家の欄は
// フィーバー三麻と同じ所に 4 枚。手牌・持ち時間・札・ボタン・配信の学習の欄に当たらず、抜く前から同じ場所。配信の行では学習の欄を動かさず、
// 自分の欄の牌を学習の欄の下（888〜1064）に 2 段で入る大きさ 65×88 にする（Q-配信-15 の答え い、オーナー 2027-01-02 14:15）。対戦の行は 84×114
for (const rows of ["game", "stream"] as const)
  for (const view of [0, 1, 2])
    test(`four places for pulled norths, fixed layout (${rows} boxes, view ${view}): in order, over nothing, not moving`, async ({ page }, info) => {
      test.skip(info.project.name !== "pc", "スマホの大きさでは同じ 1920×1080 を縮めるだけ");
      await page.setViewportSize({ width: 1920, height: 1080 });
      for (const scene of ["start", "melds", "kakan", "ankan", "daiminkan"]) {
        const cells: string[][][] = [];
        await page.goto(`/fixed.html?view=${view}&scene=${scene}&rows=${rows}`);
        await page.waitForSelector("body[data-ready='1']");
        for (const n of [0, 1, 4]) {
          await page.evaluate((kita) => {
            const v = structuredClone(window.__fixed.view());
            for (const s of v.seats) s.kita = kita;
            window.__fixed.set(v);
          }, Array(n).fill("N"));
          const got = await page.evaluate(nukiCheck, "#screen");
          const at = `view ${view} ${scene} ${n}`;
          expect(got, at).toHaveLength(3);
          for (const g of got) {
            expect(g.tiles, at).toEqual(Array(n).fill("N"));
            expect(g.cells, at).toHaveLength(4);
            if (n && g.self) expect(g.size, at).toEqual(rows === "stream" ? [65, 88] : [84, 114]);
            // 2 × 2 は今の北の置き場の幅なので、画面の外に出るのは対戦の行の自分の大明槓 4 つのときだけ（21px。配信の行は牌が小さいので出ない）
            const over = g.self && rows === "game" ? ({ daiminkan: 21 }[scene] ?? 0) : 0;
            expect(Math.abs(g.out - over), `${at}: out ${g.out}`).toBeLessThanOrEqual(1);
            expect(g.hits, `${at} ${g.self ? "self" : "other"}`).toEqual([]);
          }
          cells.push(got.map((g) => g.cells));
        }
        expect(cells[1]).toEqual(cells[0]);
        expect(cells[2]).toEqual(cells[0]);
      }
    });

test("eight places for pulled tiles, the classic layout (replay and stream sizes): full size, over nothing", async ({ page }, info) => {
  test.skip(info.project.name !== "pc", "スマホの縦画面はまだ今の三麻と同じ 1 枚と枚数");
  await page.setViewportSize({ width: 1920, height: 1080 });
  // 卓の場所の大きさ（実測）：牌譜再生 1440×900・1920×1080、配信 1920×1080・1280×720
  const stream = { maxRiver: 52, doraTop: true };
  const SIZES = [[1140, 803, {}], [1620, 983, {}], [1296, 824, { ...stream, oppUnits: 21 }], [856, 564, { ...stream, oppUnits: 18 }]] as const;
  for (const scene of ["start", "melds", "kakan", "ankan", "daiminkan"]) {
    await page.goto(`/fixed.html?scene=${scene}&nuki=8&own=0`);
    await page.waitForSelector("body[data-ready='1']");
    for (const [w, h, layout] of SIZES) {
      await page.evaluate(([w, h, layout]) => {
        document.getElementById("classic")?.remove();
        const d = document.createElement("div");
        d.id = "classic";
        d.style.cssText = `position:fixed;left:0;top:0;width:${w}px;height:${h}px;background:#0f1620;z-index:99`;
        document.body.append(d);
        window.__fixed.classic(d, w, h, {}, layout);
      }, [w, h, layout] as const);
      const got = await page.evaluate(nukiCheck, "#classic");
      const at = `${scene} ${w}x${h}`;
      expect(got, at).toHaveLength(3);
      for (const g of got) {
        expect(g.tiles, at).toEqual(PULLED);
        // 自分の大明槓 4 つのときだけ、右へ少し出る（10px まで）
        expect(g.out, at).toBeLessThanOrEqual(g.self && scene === "daiminkan" ? 10 : 0);
        expect(g.hits, at).toEqual([]);
      }
    }
  }
});

// 北だけを抜く卓（天鳳三麻）も、抜いた順に 1 枚ずつの欄（Q-配信-12 の答え、オーナー 2027-01-02。前は 1 枚と「×枚数」）。欄は 4 マス
test("a table that pulls only the north shows every pulled north in a box of 4 cells", async ({ page }) => {
  await page.goto("/fixed.html?scene=melds");
  await page.waitForSelector("body[data-ready='1']");
  const grids = page.locator("[data-part=nuki]");
  await expect(grids).toHaveCount(3);
  for (const g of await grids.all()) {
    await expect(g.locator(".nuki-cell")).toHaveCount(4);
    expect(await g.locator(".tile").evaluateAll((ts) => ts.map((t) => (t as HTMLElement).dataset.tile))).toEqual(["N", "N"]);
  }
  await expect(page.locator(".kita-count")).toHaveCount(0);
});
