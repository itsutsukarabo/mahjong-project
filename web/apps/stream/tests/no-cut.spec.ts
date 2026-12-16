// 数字（想定pt・確率・点差）と「ツモ切り」は切らない、固定レイアウトの字は 12px 以上（2026-12-14 オーナー。STREAM_UI §3.2.3・§3.13）。
// 想定pt の欄のある本物の半荘（rl-s3-pt）と、判断の多い牌譜（rl-u157：抽選の手）を、判断のある時点ごとに止めて、両方の形で全部の字を見る。
// 字の幅は OS で違うが、同梱の字体（§3.14）で描くので、CI（Linux）でも同じ決まりで通る
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "./fixture";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const T0 = 1795860000;
const NL = String.fromCharCode(10);
const SAMPLES = { "rl-s3-pt": "u0012345/mjpy-9090-5409.fresh.greedy", "rl-u157": "u0012345/mjpy-777-100000157.fresh.sample" } as const;

interface Row {
  kyoku_idx: number;
  event_idx: number;
  seat: number;
}
const LONG = "rl-s3-pt"; // 想定pt・点差・相手ごとの放銃の全部がある注釈
const MARKED = "u0012345/mjpy-9090-5409m.fresh.greedy";
const rowsOf = (fx: string): Row[] => readFileSync(join(fixtures, `${fx}.annot.jsonl`), "utf8").trim().split(NL).map((l) => JSON.parse(l) as Row);

/** 長い値の統計：更新 12,345 回・386 時間前・評価・打ち方の指標・③ の見張り */
const N = 120;
const upd = (i: number) => 12345 - (N - i) * 5;
const stats = (i: number) =>
  JSON.stringify({
    update: upd(i), time: T0 + i * 3000, elapsed: upd(i) * 300, stage: "3",
    totals: { games: upd(i) * 1600, kyokus: upd(i) * 1600, decisions: upd(i) * 64000 },
    throughput: { kyokus_per_s: 1150 + (i % 7) },
    play: { latest: { hora_rate: 0.27 + (i % 9) / 300, deal_in_rate: 0.13 + (i % 5) / 400, riichi_rate: 0.36 + (i % 4) / 300, call_rate: 0.3 + (i % 6) / 300, avg_hora_points: 8400 + (i % 10) * 180 } },
  });
const vs = (a: number, b: number) => ({
  metrics: Object.fromEntries([["hora_rate", a, b], ["deal_in_rate", 0.2, 0.1], ["riichi_rate", 0.5, 0.44], ["call_rate", 0.01, 0.22], ["avg_rank", 1.85, 2.1]].map(([k, x, y]) => [k, { a: x, b: y, diff: Number(x) - Number(y), ci95: [Number(x) - Number(y) - 0.01, Number(x) - Number(y) + 0.01] }])),
  counts: { a: { hora: 100, hora_points: 900000 }, b: { hora: 100, hora_points: 780000 } },
});
const cand = (u: number) => `u${String(u).padStart(7, "0")}`;
const EVALS = [11800, 12000, 12200, 12340];
const evalRow = (u: number, i: number) => JSON.stringify({ update: u, candidate: cand(u), time: T0 + i * 80_000, walls: 1000, mode: "sample", best_before: cand(0), became_best: i % 2 === 0, results: { rulebot: vs(0.3, 0.2), best: vs(0.28, 0.27) } });
const ratings = Object.fromEntries([["rulebot", 1000], ...EVALS.map((u, i) => [cand(u), 1180 + i * 35])]);
const behavior = (u: number, i: number) =>
  JSON.stringify({
    update: u, candidate: cand(u), time: T0 + i * 80_000, seconds: 41.2, games: 600, mode: "sample",
    riichi: { p_riichi: 0.9 - i * 0.013, decisions: 700, by_wait: { "0-2": 0.85, "3-4": 0.93, "5-8": 0.95, "9+": 0.97 }, by_dama_yaku: { yes: 0.9, no: 0.95 }, dama_kyokus: 12 },
    tenpai_max_wait: 0.45, tenpai_max_wait_given_tenpai: 0.55, pon: { p_pon_yaku_fixed: 0.7, p_pon_no_yaku_fixed: 0.2, after_pon_best_discard: 0.74, yakuless_end_other: 0.4 },
    defense: { p_not_genbutsu: 0.7, deal_in_to_riichi: 0.21 },
  });
const watch = (u: number, i: number) =>
  JSON.stringify({
    update: u, candidate: cand(u), time: T0 + i * 80_000, kita_first: { n: 1320, p_kita_mean: 0.69, share_argmax_kita: 0.7 + i * 0.011 },
    yardsticks: { games: 300, kyokus: 2590, mode: "greedy", items: [{ key: "oorasu_first_riichi", n: 151, chosen: 115, share: 0.7616 }, { key: "honor_triplet_pon", n: 1237, share: 0.6 - i * 0.013, split: { pon: { share: 0.6 - i * 0.013 }, daiminkan: { share: 0.11 }, pass: { share: 0.29 + i * 0.013 } } }] },
    rank: { predictor_version: 15, last_retrain: { version: 15, val_brier: 1.19, rule_brier: 1.1988, val_accuracy: 0.4048, rule_accuracy: 0.4006 } },
  });

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-cut-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-cut-"));
  const put = (f: string, rows: string[]) => writeFileSync(join(run, f), rows.join(NL) + NL);
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s3" }));
  put("stats.jsonl", Array.from({ length: N }, (_, i) => stats(i + 1)));
  put("eval.jsonl", EVALS.map(evalRow));
  put("rating.jsonl", [JSON.stringify({ update: 12340, time: T0 + 240_061, mode: "sample", ratings, by_mode: { sample: ratings } })]);
  put("events.jsonl", [{ event: "start", update: 0, time: T0 }, { event: "memorial", update: 12000, reason: "interval", time: T0 + 4801 }].map((e) => JSON.stringify(e)));
  put("behavior.jsonl", EVALS.map(behavior));
  put("stage3_watch.jsonl", EVALS.map(watch));
  for (const [fx, id] of Object.entries(SAMPLES)) {
    const [u, name] = id.split("/") as [string, string];
    mkdirSync(join(run, "samples", u), { recursive: true });
    for (const k of ["mjlog", "annot"]) copyFileSync(join(fixtures, `${fx}.${k}.jsonl`), join(run, "samples", u, `${name}.${k}.jsonl`));
  }
  // 手で作った注釈：立直の候補に全部「ダブルフィーバー」の印（いちばん長い名前）。実際の印はフィーバーの学習の環境ができてから（2026-12-16）
  {
    const [u, name] = MARKED.split("/") as [string, string];
    mkdirSync(join(run, "samples", u), { recursive: true });
    {
      copyFileSync(join(fixtures, `${LONG}.mjlog.jsonl`), join(run, "samples", u, `${name}.mjlog.jsonl`));
      put(join("samples", u, `${name}.annot.jsonl`), readFileSync(join(fixtures, `${LONG}.annot.jsonl`), "utf8").trim().split(NL).map((x) => {
        const a = JSON.parse(x) as { policy?: [string, number][]; choices?: string[] };
        const names = [...(a.choices ?? []), ...(a.policy ?? []).map(([n]) => n)].filter((n) => n.startsWith("reach:"));
        return JSON.stringify(names.length > 0 ? { ...a, fever_reaches: Object.fromEntries(names.map((n) => [n, { double: true }])) } : a);
      }));
    }
  }
  const port = testPort(7540, info.workerIndex);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(app, "server", "main.ts"), "--gen", "none", "--run", run, "--port", String(port), "--poll", "150", "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 20_000);
    server!.stdout!.on("data", (b: Buffer) => {
      if (String(b).includes("stream: http")) {
        clearTimeout(t);
        resolve();
      }
    });
    server!.on("exit", (c) => reject(new Error(`server exited ${c}`)));
  });
});

test.afterAll(() => {
  server?.kill();
  if (run) rmSync(run, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "stream", "画面の大きさはテストの中で決める（1920×1080）");
});

async function open(page: Page, query: string, sample: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.clock.setFixedTime(new Date((T0 + N * 3000 + 386 * 3600 + 840) * 1000)); // 最後の更新から 386 時間 14 分（休止中の帯も出る）
  await page.goto(`${base}/?x=1${query}&bgm=0&se=0&speed=100000&hold=100000&anim=0&page=charts&tip=100000`);
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
  await page.evaluate((id) => window.__stream.pick(id), sample);
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(sample);
  await expect(page.locator("body")).toHaveAttribute("data-stats", String(N));
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  return errors;
}

/**
 * 見えている字を全部見る：min より小さい字と、切れている数字・「ツモ切り」。切れている ＝ 字の箱が、はみ出しを隠す祖先の外に出ている、
 * または自分か祖先の箱の中身が箱より広い（「…」になる）。席の名前（打ち手の名前）は長さの決まりがないので見ない
 */
const look = (page: Page, root: string, min: number): Promise<{ small: string[]; cut: string[] }> =>
  page.evaluate(
    ([sel, m]) => {
      const small = new Set<string>();
      const cut = new Set<string>();
      const w = document.createTreeWalker(document.querySelector(sel as string)!, NodeFilter.SHOW_TEXT);
      for (let t = w.nextNode(); t; t = w.nextNode()) {
        const s = t.textContent!.trim();
        const e = t.parentElement!;
        if (!s || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const r = document.createRange();
        r.selectNodeContents(t);
        const b = r.getBoundingClientRect();
        if (b.width === 0) continue;
        const where = `${e.closest("[data-seat]")?.getAttribute("data-seat") ?? ""} ${e.id ? `#${e.id}` : `.${e.getAttribute("class") ?? e.parentElement?.getAttribute("class") ?? e.tagName}`}：${s.slice(0, 40)}`;
        const fs = Number.parseFloat(getComputedStyle(e).fontSize) * (e as unknown as { currentCSSZoom: number }).currentCSSZoom;
        if (fs < (m as number) - 0.01) small.add(`${fs.toFixed(1)}px ${where}`);
        const air = Math.max(0, (b.height - 0.8 * fs) / 2); // 字の箱の上下の余白（数字・仮名は箱より低い）
        if (!/[0-9]|ツモ切り/.test(s) || e.closest(".seatp-name, .plate-name")) continue;
        for (let x: Element | null = e; x && x !== document.body; x = x.parentElement) {
          const c = getComputedStyle(x);
          if (c.display === "contents") continue;
          if (c.overflowX === "visible" && c.overflowY === "visible") continue;
          const a = x.getBoundingClientRect();
          const out = Math.max(a.left - b.left, b.right - a.right, b.bottom - a.bottom - air, a.top - b.top - air);
          if (out > 0.6) cut.add(`${out.toFixed(1)}px ${where}`);
          else if (c.textOverflow === "ellipsis" && x.scrollWidth > x.clientWidth) cut.add(`… ${where}`);
        }
      }
      return { small: [...small], cut: [...cut] };
    },
    [root, min] as const,
  );

for (const [name, query, root, min] of [
  ["the current form", "", "#stage", 0],
  ["the fixed layout", "&layout=fixed", "#fx", 12],
] as const) {
  for (const [fx, id] of Object.entries(SAMPLES)) {
    test(`${name}: no number and no ツモ切り is cut at any decision of ${fx}${min ? ", and no text is smaller than 12px" : ""}`, async ({ page }) => {
      test.setTimeout(300_000);
      const errors = await open(page, query, id);
      const bad = { small: new Set<string>(), cut: new Set<string>() };
      const at = [...new Map(rowsOf(fx).map((r) => [`${r.kyoku_idx}:${r.event_idx}`, r])).values()];
      expect(at.length).toBeGreaterThan(40);
      for (const r of at) {
        await page.evaluate(([e, k]) => window.__stream.hold(e!, k), [r.event_idx, r.kyoku_idx]);
        const x = await look(page, root, min);
        for (const s of x.small) bad.small.add(s);
        for (const s of x.cut) bad.cut.add(`${r.kyoku_idx}:${r.event_idx} ${s}`);
      }
      if (process.env.MJ_CUT_SHOTS) await page.screenshot({ path: join(process.env.MJ_CUT_SHOTS, `cut-${fx}-${min}.png`) });
      if (process.env.MJ_CUT_SHOTS) {
        const g = new Map<string, string[]>();
        for (const s of bad.cut) g.set(s.replace(/^[^ ]+ [^ ]+ |：.*/g, ""), [...(g.get(s.replace(/^[^ ]+ [^ ]+ |：.*/g, "")) ?? []), s]);
        for (const [k, v] of g) console.log(`[${name} ${fx} ${at.length}] ${k} ×${v.length}：${v.filter((_, i) => i % Math.ceil(v.length / 4) === 0).join(" ／ ")}`);
      }
      expect([...bad.cut].slice(0, 40)).toEqual([]);
      expect([...bad.small].slice(0, 40)).toEqual([]);
      expect(errors).toEqual([]);
    });
  }

  test(`${name}: at 2560×1440 and 1280×720 too, the cards cut no number and no ツモ切り at any decision`, async ({ page }) => {
    test.setTimeout(300_000);
    const bad = new Set<string>();
    // 放銃の欄の左の余裕（px。字の幅は OS で違うので、落ちたときにあと何 px かを見る）
    const slack: Record<string, [number, string]> = {};
    for (const [fx, id] of Object.entries(SAMPLES)) {
      const errors = await open(page, query, id);
      const at = [...new Map(rowsOf(fx).map((r) => [`${r.kyoku_idx}:${r.event_idx}`, r])).values()];
      for (const [w, h] of [[2560, 1440], [1280, 720]] as const) {
        await page.setViewportSize({ width: w, height: h });
        for (const r of at) {
          await page.evaluate(([e, k]) => window.__stream.hold(e!, k), [r.event_idx, r.kyoku_idx]);
          for (const n of (await look(page, min ? "#fx" : "#seatband", 0)).cut) bad.add(`${w} ${fx} ${r.kyoku_idx}:${r.event_idx} ${n}`);
          if (min) continue;
          const [room, text] = await page.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>("#seatband .drow3:not([hidden]) .drow3-deal")]
              .flatMap((d) => [...d.children].map((b) => [b.getBoundingClientRect().left - d.getBoundingClientRect().left, d.parentElement!.textContent!] as [number, string]))
              .reduce((x, y) => (y[0] < x[0] ? y : x), [1e9, ""] as [number, string]),
          );
          if (room < (slack[w]?.[0] ?? 1e9)) slack[w] = [room, `${fx} ${r.kyoku_idx}:${r.event_idx} ${text}`];
        }
      }
      expect(errors).toEqual([]);
    }
    if (!min) console.log(`放銃の欄の余裕（今の形、ふつうの行、px）：${JSON.stringify(slack)}`);
    expect([...bad].slice(0, 60)).toEqual([]);
  });

  if (!min)
    test(`${name}: where the deal-in numbers do not fit, only that row puts the point gaps on two lines, in the same height`, async ({ page }) => {
      test.setTimeout(180_000);
      const errors = await open(page, query, SAMPLES["rl-s3-pt"]);
      const rows = () =>
        page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>("#seatband .drow3:not(.drow3-cols):not([hidden])")].map((r) => ({ key: `${r.closest<HTMLElement>("[data-seat]")!.dataset.seat} ${r.dataset.action}`, narrow: r.dataset.narrow === "1", h: r.getBoundingClientRect().height, two: new Set([...r.querySelectorAll(".gp-opp")].map((x) => Math.round(x.getBoundingClientRect().top))).size === 2 })),
        );
      for (const [w, h] of [[1920, 1080], [1280, 720]] as const) {
        await page.setViewportSize({ width: w, height: h });
        await page.evaluate(() => window.__stream.hold(78, 4));
        await page.evaluate(() => document.querySelector("#wide")?.remove());
        await page.evaluate(() => window.__stream.redrawBand());
        const before = await rows();
        // 字の幅が 5 割広い環境のつもりで、1 つの席の内訳だけを広げて描き直す
        await page.addStyleTag({ content: '#seatband [data-seat="1"] .drow-by { letter-spacing: 0.25em !important; }' }).then((e) => e.evaluate((x) => ((x as HTMLElement).id = "wide")));
        await page.evaluate(() => window.__stream.redrawBand());
        const after = await rows();
        const hit = after.filter((r) => r.narrow);
        expect(hit.length).toBeGreaterThan(0);
        expect(hit.every((r) => r.two)).toBe(true);
        expect(after.filter((r) => !r.key.startsWith("1 "))).toEqual(before.filter((r) => !r.key.startsWith("1 ")));
        after.forEach((r, i) => expect(Math.abs(r.h - before[i]!.h), r.key).toBeLessThan(1));
        expect((await look(page, "#seatband", 0)).cut).toEqual([]);
      }
      expect(errors).toEqual([]);
    });

  test(`${name}: a reach marked in fever_reaches is named ダブルフィーバー立直 whole, and still no number and no tile is cut`, async ({ page }) => {
    test.setTimeout(180_000);
    const errors = await open(page, query, MARKED);
    const at = rowsOf(LONG).filter((r) => (JSON.stringify(r).match(/"reach:/g) ?? []).length > 0);
    expect(at.length).toBeGreaterThan(5);
    const bad = new Set<string>();
    let named = 0;
    const slack: Record<number, number> = {};
    for (const [w, h] of [[1920, 1080], [2560, 1440], [1280, 720]] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const r of at) {
        await page.evaluate(([e, k]) => window.__stream.hold(e!, k), [r.event_idx, r.kyoku_idx]);
        const got = await page.evaluate(() => {
          const acts = [...document.querySelectorAll<HTMLElement>(".dcard .act, .fxs-chip")].filter((e) => e.checkVisibility());
          const reach = acts.filter((e) => /立直/.test(e.textContent!));
          return {
            names: reach.map((e) => e.querySelector(".act-verb, .fxs-verb")!.textContent),
            tiles: reach.map((e) => e.querySelectorAll(".tile").length),
            cut: reach
              .filter((e) => {
                const box = e.getBoundingClientRect();
                const host = e.closest(".dcard, #fxStatus")!.getBoundingClientRect();
                return e.scrollWidth > e.clientWidth || box.right > host.right + 0.5 || [...e.children].some((c) => c.getBoundingClientRect().right > box.right + 0.5);
              })
              .map((e) => `${e.parentElement!.className} ${e.textContent} ${e.scrollWidth}/${e.clientWidth}`),
          };
        });
        named += got.names.length;
        slack[w] = Math.min(slack[w] ?? Infinity, ...(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#seatband .drow3:not([hidden]):has(.act-fever) .drow3-deal")].flatMap((d) => [...d.querySelectorAll(".drow-by, .drow3-deal-total")].map((b) => b.getBoundingClientRect().left - d.getBoundingClientRect().left)))));
        for (const n of got.names) if (n !== "ダブルフィーバー立直") bad.add(`${w} ${r.kyoku_idx}:${r.event_idx} 名前 ${n}`);
        for (const n of got.tiles) if (n !== 1) bad.add(`${w} ${r.kyoku_idx}:${r.event_idx} 牌 ${n}`);
        for (const n of got.cut) bad.add(`${w} ${r.kyoku_idx}:${r.event_idx} 切れ ${n}`);
        const x = await look(page, min ? "#fx" : "#seatband", w === 1920 ? min : 0);
        for (const n of [...x.small, ...x.cut]) bad.add(`${w} ${r.kyoku_idx}:${r.event_idx} ${n}`);
        const over = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".dcard")].filter((c) => c.scrollHeight > c.clientHeight + 1).map((c) => `カードの高さ ${c.scrollHeight}/${c.clientHeight}`));
        for (const n of over) bad.add(`${w} ${r.kyoku_idx}:${r.event_idx} ${n}`);
        if (process.env.MJ_CUT_SHOTS && r === at[0]) await page.screenshot({ path: join(process.env.MJ_CUT_SHOTS, `marked-${min}-${w}.png`) });
      }
    }
    // 落ちたときに、あと何 px だったかを残す（字の幅は OS で違う）
    if (!min) console.log(`放銃の欄の余裕（今の形、px）：${JSON.stringify(slack)}`);
    expect(named).toBeGreaterThan(20);
    expect([...bad].slice(0, 40)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test(`${name}: the learning panel's pages cut no number${min ? " and have no text smaller than 12px" : ""}`, async ({ page }) => {
    test.setTimeout(180_000);
    const errors = await open(page, `${query}&bgm=1&se=sampled&vol=0&sevol=0&creditsec=3`, SAMPLES["rl-s3-pt"]);
    const bad: string[] = [];
    if (min) await page.evaluate(() => window.__stream.tip(0));
    for (const p of ["charts", "charts2", "eval", "behavior", "stage3"] as const) {
      if (!min && (p === "charts2" || p === "eval")) continue; // 固定レイアウトだけのページ
      await page.evaluate((x) => window.__stream.page(x), p);
      if (min) {
        // 学習の欄が欄に収まり、素材の出どころが全部（1 つずつの入れ替わりの長いものも）欄の中に見える
        const seen = await page.evaluate(async () => {
          const panel = document.getElementById("panel")!;
          const credits = document.getElementById("credits")!;
          const out = new Map<string, number>();
          const look = () => out.set(credits.textContent!, Math.max(0, panel.scrollHeight - panel.clientHeight - 1, credits.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom));
          look();
          for (let i = 0; i < 13; i++) {
            await new Promise((r) => setTimeout(r, 1000));
            look();
          }
          return [...out];
        });
        expect(seen.length).toBe(4); // 牌の絵・BGM・効果音・字体
        bad.push(...seen.filter(([, over]) => over > 0.5).map(([t, over]) => `${p}：素材の出どころ ${over.toFixed(1)}px ${t}`));
      }
      const x = await look(page, root, min);
      bad.push(...[...x.small, ...x.cut].map((s) => `${p}：${s}`));
      if (process.env.MJ_CUT_SHOTS) await page.locator("#panel").screenshot({ path: join(process.env.MJ_CUT_SHOTS, `panel-${p}-${min}.png`) });
    }
    expect([...new Set(bad)]).toEqual([]);
    expect(errors).toEqual([]);
  });
}
