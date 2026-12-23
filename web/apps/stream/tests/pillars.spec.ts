// 柱の形の評価（CURRICULUM_V2 §17.8。新③ から）を右の欄に出す（STREAM_UI §3.4、オーナー 2026-12-23）。作り物の記録で、
// 今の形の 3 つの大きさ（1920×1080・2560×1440・1280×720）と固定レイアウト（1920×1080）の全部で、次の言い方が出て、数字が切れないことを確かめる：
// ・「最新の評価」（柱 1）：採用した／採用しなかった（続けて n 回目。2 回続くと後戻り）／採用しなかった・u○ に戻す
// ・「伸びの見張り」のページ（柱 2）：6 点そろう前（傾きは 6 点そろってから）と後（まだ伸びている／伸びが止まった）
// ・学習の出来事：採用した・採用しなかった・後戻りした・伸びが止まって段を終えた。「門を通った」は出さない
// 記録の欄は runs/new3 の pillar1.jsonl・pillar2.jsonl（2026-12-23 に読んだ実物）と同じ。値は作り物
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "./fixture";
import { look } from "./look";
import { testPort } from "./ports";

test.describe.configure({ mode: "serial" });

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const NL = String.fromCharCode(10);
const T0 = 1797908625;
const u7 = (u: number) => `u${String(u).padStart(7, "0")}`;
const line = (o: unknown) => `${JSON.stringify(o)}${NL}`;

const statsRow = (u: number) =>
  line({ update: u, time: T0 + u * 80, elapsed: u * 80, stage: "3", stage_name: "新③", totals: { kyokus: u * 1800 }, play: { latest: { hora_rate: 0.21, deal_in_rate: 0.12, riichi_rate: 0.3, call_rate: 0.25, avg_hora_points: 7400 } } });
/** pillar1.jsonl の行（pillars.py の pillar1 の形） */
const p1Row = (u: number, before: number, diff: number, adopted: boolean, streak: number, rollbackTo: number | null = null) =>
  line({
    update: u, candidate: u7(u), adopted_before: u7(before), time: T0 + u * 80 + 500, seconds: 490.5, walls: 3300, wall_base: 50900001 + u, mode: "greedy", metric: "reward",
    diff, ci95: [diff - 0.0108, diff + 0.0108], sd_per_wall: 0.3188, weaker: !adopted, adopted, weak_streak: streak,
    rollback: rollbackTo === null ? null : { to_update: rollbackTo, ckpt: `runs\\new3\\ckpt_eval\\${u7(rollbackTo)}.pt`, at_eval: u, time: T0 + u * 80 + 501 },
    means: { latest: -0.004, adopted: -0.009, x: -0.017 }, stage_name: "新③",
  });
/** pillar2.jsonl の行（pillars.py の pillar2 の形）。slope は 6 点そろってから */
const p2Row = (u: number, self: number, rb: number, slope: { slope: number; ci95: [number, number]; stop: boolean } | null) =>
  line({
    update: u, time: T0 + u * 80 + 1000, walls: 2000, wall_base: 55900001, mode: "greedy", metric: "reward",
    opponents: {
      new2_u900: { diff: self, ci95: [self - 0.011, self + 0.011], sd_per_wall: 0.25, a: 0, b: -self },
      new2_u600: { diff: self, ci95: [self - 0.011, self + 0.011], sd_per_wall: 0.25, a: 0, b: -self },
      new2_u400: { diff: self, ci95: [self - 0.011, self + 0.011], sd_per_wall: 0.25, a: 0, b: -self },
      new2_u225: { diff: self, ci95: [self - 0.011, self + 0.011], sd_per_wall: 0.25, a: 0, b: -self },
      rulebot: { diff: rb, ci95: [rb - 0.0117, rb + 0.0117], sd_per_wall: 0.27, a: 0, b: -rb },
    },
    self_avg: { opponents: ["new2_u900", "new2_u600", "new2_u400", "new2_u225"], diff: self, ci95: [self - 0.0067, self + 0.0067], sd_per_wall: 0.154 },
    ...(slope ? { slope: { points: [u - 250, u - 200, u - 150, u - 100, u - 50, u], ...slope, eps: 0.0128 }, slope_by_opponent: {} } : {}),
    seconds: 1006.7, stage_name: "新③",
  });

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-pillars-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-pillars-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "new3", eval: { scheme: "pillars", p2_points: 6, p2_span: 200, p2_eps: 0.0128, p3_after: 2 } }));
  writeFileSync(join(run, "stats.jsonl"), [25, 50].map(statsRow).join(""));
  writeFileSync(join(run, "events.jsonl"), line({ event: "init_from", path: "runs/new2/models/snap_u0000900.pt", source_update: 900, source_name: "new2", time: T0 }) + line({ event: "start", update: 0, time: T0 + 1 }));
  writeFileSync(join(run, "behavior.jsonl"), "");
  writeFileSync(join(run, "pillar1.jsonl"), p1Row(25, 0, -0.00285, true, 0));
  writeFileSync(join(run, "pillar2.jsonl"), p2Row(50, 0.00545, 0.02069, null));
  mkdirSync(join(run, "pillars"));
  writeFileSync(join(run, "pillars", "meta.json"), JSON.stringify({ span: 200, p3_after: 2, eps: 0.0128 }));
  const d = join(run, "samples", "u0000050");
  mkdirSync(d, { recursive: true });
  copyFileSync(join(fixtures, "rl-s3-pt.mjlog.jsonl"), join(d, "mjpy-9090-5409.fresh.greedy.mjlog.jsonl"));
  copyFileSync(join(fixtures, "rl-s3-pt.annot.jsonl"), join(d, "mjpy-9090-5409.fresh.greedy.annot.jsonl"));
  const port = testPort(5990, info.workerIndex);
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
  test.skip(info.project.name !== "stream", "画面の大きさはテストの中で決める（4 つの形を 1 本で）");
});

/** 切れ・小さい字を見る所：この表示で作った部分だけ（最新の評価・打ち方のページの格子〔伸びの見張り〕・学習の出来事）。
 * 欄のほかの所（グラフの凡例など）は no-cut.spec.ts が見る（CI 51285522201 で、凡例の 1280×720 の 0.8px の切れがここで見つかった。オーナー 2026-12-23 の案 A） */
const MINE = ["#eval", "#behavior", "#ticker"];
/** 見る形：今の形の 3 つの大きさと固定レイアウト。字の下限は no-cut.spec.ts と同じ */
const VIEWS = [
  { name: "1920×1080", w: 1920, h: 1080, q: "", min: 0 },
  { name: "2560×1440", w: 2560, h: 1440, q: "", min: 0 },
  { name: "1280×720", w: 1280, h: 720, q: "", min: 0 },
  { name: "fixed", w: 1920, h: 1080, q: "&layout=fixed", min: 12 },
] as const;

test("pillar stages: the latest evaluation, the growth watch page and the training events, in all four forms without cut numbers", async ({ browser }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  const pages: Page[] = [];
  for (const v of VIEWS) {
    const ctx = await browser.newContext({ viewport: { width: v.w, height: v.h }, deviceScaleFactor: 1, timezoneId: "Asia/Tokyo", locale: "ja-JP" });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(`${v.name} ${e}`));
    await p.goto(`${base}/?x=1${v.q}&bgm=0&se=0&speed=100000&hold=100000&anim=0&page=charts&tip=100000&pagesec=100000`);
    await expect.poll(() => p.evaluate(() => window.__stream?.current() ?? null), { timeout: 30_000 }).not.toBeNull();
    await p.evaluate(async () => {
      await document.fonts.ready;
    });
    pages.push(p);
  }
  const bad: string[] = [];
  /** 4 つの形の全部で：最新の評価の言い方・伸びの見張りの最後の行・出来事、と切れた数字・小さい字 */
  const check = async (state: string, evalText: string, slope: string, events: string[]) => {
    for (const [i, v] of VIEWS.entries()) {
      const p = pages[i]!;
      if (v.q) await p.evaluate(() => window.__stream.page("eval"));
      await expect(p.locator("#eval [data-part=pillar1]"), `${v.name} ${state}`).toHaveText(evalText);
      await expect(p.locator("#eval [data-part=gate]")).toHaveCount(0);
      for (const e of events) await expect(p.locator("[data-part=happening]").filter({ hasText: e }), `${v.name} ${state} ${e}`).toHaveCount(1);
      await expect(p.locator("[data-part=happening]").filter({ hasText: "門を通った" })).toHaveCount(0);
      if (process.env.MJ_CUT_SHOTS) await p.locator("#panel").screenshot({ path: join(process.env.MJ_CUT_SHOTS, `pillars-${state}-${v.name}-eval.png`) });
      for (const part of MINE) {
        const x = await look(p, part, v.min);
        bad.push(...[...x.small, ...x.cut].map((s) => `${v.name} ${state} 評価 ${part}：${s}`));
      }
      await p.evaluate(() => window.__stream.page("growth"));
      await expect(p.locator("#behavior [data-part=growth-slope]"), `${v.name} ${state}`).toHaveText(slope);
      // タブ：今の形は並びの中に、固定レイアウトは今のページの名前だけを出す（index.html）。どちらも見えている
      await expect(p.locator("#pagetabs [data-page=growth]")).toBeVisible();
      if (process.env.MJ_CUT_SHOTS) await p.locator("#panel").screenshot({ path: join(process.env.MJ_CUT_SHOTS, `pillars-${state}-${v.name}-growth.png`) });
      for (const part of MINE) {
        const x = await look(p, part, v.min);
        bad.push(...[...x.small, ...x.cut].map((s) => `${v.name} ${state} 伸びの見張り ${part}：${s}`));
      }
      // 固定レイアウトは学習の欄の中に収まる（素材の出どころの行まで）
      if (v.q) {
        const over = await p.evaluate(() => {
          const panel = document.getElementById("panel")!;
          return Math.max(0, panel.scrollHeight - panel.clientHeight - 1);
        });
        if (over > 0) bad.push(`${v.name} ${state} 学習の欄が ${over}px はみ出す`);
      }
      await p.evaluate(() => window.__stream.page("charts"));
    }
  };

  // 1. 採用した。柱 2 は 1 点（傾きはまだ）
  await check("adopted", "u25 と前の採用 u0 の報酬の差 −0.003［−0.014, +0.008］ → 採用した", "傾きは 6 点そろってから（今 1 点）", ["採用した（u25）"]);
  for (const p of pages) await expect(p.locator("#stageBadge")).toHaveText("新③");

  // 2. 採用しなかった（続けて 1 回目。p3_after は meta.json から）
  appendFileSync(join(run, "stats.jsonl"), statsRow(75));
  appendFileSync(join(run, "pillar1.jsonl"), p1Row(50, 25, -0.0154, false, 1));
  await check("weak 1", "u50 と前の採用 u25 の報酬の差 −0.015［−0.026, −0.005］ → 採用しなかった（続けて 1 回目。2 回続くと後戻り）", "傾きは 6 点そろってから（今 1 点）", ["採用した（u25）", "採用しなかった（u50）"]);

  // 3. 2 回続けて弱い：採用しなかった・u25 に戻す。学習が戻した行（events.jsonl の rollback）
  appendFileSync(join(run, "stats.jsonl"), statsRow(100));
  appendFileSync(join(run, "pillar1.jsonl"), p1Row(75, 25, -0.0161, false, 2, 25));
  appendFileSync(join(run, "events.jsonl"), line({ event: "rollback", update: 76, to_update: 25, ckpt: "runs\\new3\\ckpt_eval\\u0000025.pt", at_eval: 75, time: T0 + 76 * 80 + 10 }));
  await check("rollback", "u75 と前の採用 u25 の報酬の差 −0.016［−0.027, −0.005］ → 採用しなかった・u25 に戻す", "傾きは 6 点そろってから（今 1 点）", ["採用しなかった（u75）", "後戻りした（u76 で u25 に戻した）"]);

  // 4. 柱 2 が 6 点そろった：まだ伸びている（一番長い数字：負の傾きと負の区間）
  for (const u of [100, 150, 200, 250]) appendFileSync(join(run, "pillar2.jsonl"), p2Row(u, 0.004 + u / 100000, 0.021, null));
  appendFileSync(join(run, "pillar2.jsonl"), p2Row(300, -0.0123, -0.0456, { slope: -0.0101, ci95: [-0.0213, -0.0012], stop: false }));
  await check("growing", "u75 と前の採用 u25 の報酬の差 −0.016［−0.027, −0.005］ → 採用しなかった・u25 に戻す", "直近 6 点の傾き −0.010（200 更新あたり）［−0.021, −0.001］・ε 0.0128 → まだ伸びている", ["後戻りした（u76 で u25 に戻した）"]);

  // 5. 伸びが止まった：段を終えた
  appendFileSync(join(run, "pillar2.jsonl"), p2Row(350, 0.0021, 0.0198, { slope: 0.0012, ci95: [-0.0083, 0.0109], stop: true }));
  await check("stopped", "u75 と前の採用 u25 の報酬の差 −0.016［−0.027, −0.005］ → 採用しなかった・u25 に戻す", "直近 6 点の傾き +0.001（200 更新あたり）［−0.008, +0.011］・ε 0.0128 → 伸びが止まった", ["伸びが止まって段を終えた（u350）"]);

  // 伸びの見張りの 2 行：過去の自分 4 つの平均・RuleBot
  await pages[0]!.evaluate(() => window.__stream.page("growth"));
  await expect(pages[0]!.locator("#behavior [data-metric=growth_self]")).toHaveText("過去の自分 4 つの平均との差");
  await expect(pages[0]!.locator("#behavior [data-metric=growth_rulebot]")).toHaveText("RuleBot との差");
  expect([...new Set(bad)]).toEqual([]);
  expect(errors).toEqual([]);
  for (const p of pages) await p.context().close();
});
