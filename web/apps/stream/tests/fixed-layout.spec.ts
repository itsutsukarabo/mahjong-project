// 配信の固定レイアウト（?layout=fixed、GAME_UI §9.20・§8.4 の段の 3。STREAM_UI §3.13）。既定の形は変えない（今の写しは stream.spec などのまま）。
// 本物の配信の牌譜（rl-s3-pt：s3@u560 の半荘、注釈に predict・value_outlook）と、学習の統計・評価・レーティングを置いて確かめる：
// 置き場所（§9.20 の矩形・重なりなし・倍率）、カードの順番と矢印、カードの決まり（同じ列・空欄・次の判断まで同じ中身・想定pt差）、
// 手牌ごとの確率（牌の上）、状況の行、学習の欄のページ送り、写し（自分の場所 3 通り）
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "./fixture";
import { testPort } from "./ports";
import { tipWidths } from "./tip-lines";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const shots = join(app, "..", "replay", "tests", "__screenshots__");
const T0 = 1795860000;
const NL = String.fromCharCode(10);
const PT = "u0000560/mjpy-9090-5409.fresh.greedy";
const FEVER = "u0000010/mjpy-777-1.fresh.greedy";

interface Row {
  kyoku_idx: number;
  event_idx: number;
  seat: number;
  decision: string;
  policy?: [string, number][];
  predict?: { candidates?: unknown[] };
}
const rows: Row[] = readFileSync(join(fixtures, "rl-s3-pt.annot.jsonl"), "utf8").trim().split(NL).map((l) => JSON.parse(l) as Row);

const statsRow = (u: number) =>
  JSON.stringify({
    update: u, time: T0 + u * 10, elapsed: u * 300, stage: "3",
    totals: { games: u * 1600, kyokus: u * 1600, decisions: u * 64000 },
    throughput: { kyokus_per_s: 150 + (u % 7) },
    play: { latest: { hora_rate: 0.1 + 0.18 * (1 - Math.exp(-u / 200)), deal_in_rate: 0.25 - 0.08 * (1 - Math.exp(-u / 240)), riichi_rate: 0.5 * (1 - Math.exp(-u / 150)), call_rate: 0.6 * Math.exp(-u / 120) + 0.01, avg_hora_points: 7000 + 2000 * (1 - Math.exp(-u / 300)) } },
    train: { entropy: 1 },
  });
const vs = (a: number, b: number) => ({
  metrics: {
    hora_rate: { a, b, diff: a - b, ci95: [a - b - 0.01, a - b + 0.01] },
    deal_in_rate: { a: 0.2, b: 0.1, diff: 0.1, ci95: [0.09, 0.11] },
    riichi_rate: { a: 0.5, b: 0.44, diff: 0.06, ci95: [0.05, 0.07] },
    call_rate: { a: 0.01, b: 0.22, diff: -0.21, ci95: [-0.22, -0.2] },
    avg_rank: { a: 1.85, b: 2.1, diff: -0.25, ci95: [-0.3, -0.2] },
  },
  counts: { a: { hora: 100, hora_points: 900000 }, b: { hora: 100, hora_points: 780000 } },
});
const evalRow = (u: number) =>
  JSON.stringify({ update: u, candidate: `u${String(u).padStart(7, "0")}`, time: T0 + u * 10 + 60, walls: 1000, mode: "sample", best_before: "u0000000", became_best: u % 200 === 0, results: { rulebot: vs(0.3, 0.2) } });
const ratingRow = (u: number) => {
  const r = Object.fromEntries([["rulebot", 1000], ...Array.from({ length: u / 80 + 1 }, (_, i) => [`u${String(i * 80).padStart(7, "0")}`, 900 + 300 * (1 - Math.exp(-i / 3))])]);
  return JSON.stringify({ update: u, time: T0 + u * 10 + 61, mode: "sample", ratings: r, by_mode: { sample: r } });
};

const behaviorRow = (u: number) =>
  JSON.stringify({
    update: u, candidate: `u${String(u).padStart(7, "0")}`, time: T0 + u * 10, seconds: 41.2, games: 600, mode: "sample",
    riichi: { p_riichi: 0.9, decisions: 700, by_wait: { "0-2": 0.85, "3-4": 0.93, "5-8": 0.95, "9+": 0.97 }, by_dama_yaku: { yes: 0.9, no: 0.95 }, dama_kyokus: 12 },
    tenpai_max_wait: 0.45, tenpai_max_wait_given_tenpai: 0.55,
    pon: { p_pon_yaku_fixed: 0.7, p_pon_no_yaku_fixed: 0.2, after_pon_best_discard: 0.74, yakuless_end_other: 0.4 },
    defense: { p_not_genbutsu: 0.7, deal_in_to_riichi: 0.21 },
  });
const watchRow = (u: number) =>
  JSON.stringify({
    update: u, candidate: `u${String(u).padStart(7, "0")}`, time: T0 + u * 10,
    kita_first: { n: 1320, p_kita_mean: 0.69, share_argmax_kita: 0.7 },
    yardsticks: { games: 300, kyokus: 2590, mode: "greedy", items: [{ key: "oorasu_first_riichi", n: 151, chosen: 115, share: 0.7616 }, { key: "honor_triplet_pon", n: 237, share: 0.5907, split: { pon: { share: 0.5907 }, daiminkan: { share: 0.1139 }, pass: { share: 0.2954 } } }] },
    rank: { predictor_version: 15, last_retrain: { version: 15, val_brier: 1.19, rule_brier: 1.1988, val_accuracy: 0.4048, rule_accuracy: 0.4006 } },
  });

let run = "";
let dist = "";
const servers: ChildProcess[] = [];
let base = "";
let bareRun = "";
let bareBase = "";
let twoRun = "";
let twoBase = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-fx-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-fx-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s3" }));
  writeFileSync(join(run, "stats.jsonl"), `${Array.from({ length: 112 }, (_, i) => statsRow((i + 1) * 5)).join(NL)}${NL}`);
  writeFileSync(join(run, "eval.jsonl"), `${[160, 320, 480, 560].map(evalRow).join(NL)}${NL}`);
  writeFileSync(join(run, "rating.jsonl"), `${ratingRow(560)}${NL}`);
  writeFileSync(join(run, "events.jsonl"), `${[{ event: "start", update: 0, time: T0 }, { event: "memorial", update: 480, reason: "interval", time: T0 + 4801 }].map((e) => JSON.stringify(e)).join(NL)}${NL}`);
  const [u, name] = PT.split("/") as [string, string];
  mkdirSync(join(run, "samples", u), { recursive: true });
  copyFileSync(join(fixtures, "rl-s3-pt.mjlog.jsonl"), join(run, "samples", u, `${name}.mjlog.jsonl`));
  copyFileSync(join(fixtures, "rl-s3-pt.annot.jsonl"), join(run, "samples", u, `${name}.annot.jsonl`));
  writeFileSync(join(run, "behavior.jsonl"), [480, 560].map(behaviorRow).join(NL) + NL);
  writeFileSync(join(run, "stage3_watch.jsonl"), [480, 560].map(watchRow).join(NL) + NL);
  // フィーバー三麻の見本の牌譜。配信は注釈のある牌譜だけを流すので、最初の打牌に 1 行付ける
  const fever = readFileSync(join(app, "..", "..", "..", "docs", "spec", "samples", "fever_full.jsonl"), "utf8");
  const cut = fever.split(NL).filter(Boolean).map((l) => JSON.parse(l) as { type: string; game_id: string; kyoku_idx: number; event_idx: number; actor: number; pai: string }).find((e) => e.type === "dahai")!;
  const act = `dahai:${cut.pai}`;
  const [fu, fname] = FEVER.split("/") as [string, string];
  mkdirSync(join(run, "samples", fu), { recursive: true });
  writeFileSync(join(run, "samples", fu, `${fname}.mjlog.jsonl`), fever);
  writeFileSync(join(run, "samples", fu, `${fname}.annot.jsonl`), JSON.stringify({ game_id: cut.game_id, kyoku_idx: cut.kyoku_idx, event_idx: cut.event_idx - 1, seat: cut.actor, decision: act, choices: [act], policy: [[act, 1]], model: "s3@u10" }) + NL);
  // 学習が始まったばかり・グラフのデータがない：統計が 1 行だけで、評価・レーティング・打ち方の指標・③ の見張りがない（牌譜は同じ）
  bareRun = mkdtempSync(join(tmpdir(), "mj-stream-fx-bare-"));
  cpSync(join(run, "samples"), join(bareRun, "samples"), { recursive: true });
  copyFileSync(join(run, "config.json"), join(bareRun, "config.json"));
  writeFileSync(join(bareRun, "stats.jsonl"), statsRow(560).replace(/"play":.*(?=,"train")/, '"play":{"latest":{}}') + NL);
  base = await serve([run], testPort(7440, info.workerIndex));
  bareBase = await serve([bareRun], testPort(7480, info.workerIndex));
  // 配信と同じ、つないでいない 2 つの実験：レーティングの見出しが長くなり、固定レイアウトの「グラフ 2」が一番高くなる
  twoRun = mkdtempSync(join(tmpdir(), "mj-stream-fx-two-"));
  for (const f of ["stats.jsonl", "eval.jsonl", "rating.jsonl", "events.jsonl", "behavior.jsonl", "stage3_watch.jsonl", "samples"]) cpSync(join(run, f), join(twoRun, f), { recursive: true });
  writeFileSync(join(twoRun, "config.json"), JSON.stringify({ name: "s3d3" }));
  twoBase = await serve([run, twoRun], testPort(7520, info.workerIndex));
});

async function serve(dirs: string[], port: number): Promise<string> {
  const server = spawn(process.execPath, [join(app, "server", "main.ts"), "--gen", "none", ...dirs.flatMap((d) => ["--run", d]), "--port", String(port), "--poll", "150", "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 20_000);
    server.stdout!.on("data", (b: Buffer) => {
      if (String(b).includes("stream: http")) {
        clearTimeout(t);
        resolve();
      }
    });
    server.on("exit", (c) => reject(new Error(`server exited ${c}`)));
  });
  return `http://127.0.0.1:${port}`;
}

test.afterAll(() => {
  for (const s of servers) s.kill();
  for (const d of [run, bareRun, twoRun]) if (d) rmSync(d, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "stream", "画面の大きさはテストの中で決める（1920×1080 と 1280×720）");
});

async function open(page: Page, query = "", w = 1920, h = 1080, bare = false): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.setViewportSize({ width: w, height: h });
  await page.clock.setFixedTime(new Date((T0 + 5700) * 1000));
  await page.goto(`${bare ? bareBase : base}/?layout=fixed${query.includes("bgm=") ? "" : "&bgm=0&se=0"}&speed=100000&hold=100000&anim=0&page=charts${query}`);
  // 止まった時の打ち切りだけ（速さは確かめない）：ふだんは 1 秒以下。重い時（2026-12-31 03:3x、自分の push の検査と同じ時）に、
  // 牌譜の読み込みが 4〜14 秒かかって 30 秒の待ちを越えたことがある（オーナー 2026-12-31）
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 300_000 }).toBe(PT);
  await expect(page.locator("body")).toHaveAttribute("data-stats", bare ? "1" : "112");
  return errors;
}

/** その局で、3 席とも候補のある判断がそろい、一番新しい判断に候補が 3 つ以上ある時点 */
function moment(kyoku: number): { kyoku: number; event: number; seat: number } {
  for (const a of [...rows].reverse()) {
    if (a.kyoku_idx !== kyoku || !a.predict?.candidates || (a.policy?.length ?? 0) < 3) continue;
    const before = rows.filter((b) => b.kyoku_idx === kyoku && b.event_idx <= a.event_idx && b.predict?.candidates);
    if (new Set(before.map((b) => b.seat)).size === 3) return { kyoku, event: a.event_idx, seat: a.seat };
  }
  throw new Error(`no moment in kyoku ${kyoku}`);
}
const hold = (page: Page, m: { kyoku: number; event: number }) => page.evaluate(([e, k]) => window.__stream.hold(e!, k), [m.event, m.kyoku]);

/** その局で、seat が打牌を選び（候補 3 つ以上）、それまでに 3 席とも判断のある最初の時点（手牌ごとの確率と 3 枚のカードが出る） */
function discardMoment(seat: number, kyoku = 0): { kyoku: number; event: number; seat: number } {
  for (const a of rows) {
    if (a.kyoku_idx !== kyoku || a.seat !== seat || !a.decision.startsWith("dahai:") || (a.policy?.length ?? 0) < 3) continue;
    const before = rows.filter((b) => b.kyoku_idx === kyoku && b.event_idx <= a.event_idx);
    if (new Set(before.map((b) => b.seat)).size === 3) return { kyoku, event: a.event_idx, seat };
  }
  throw new Error(`no discard by ${seat} in kyoku ${kyoku}`);
}

type R = { x: number; y: number; w: number; h: number };
/** 1920×1080 の座標の矩形（倍率と余りの帯を戻す） */
const rectsOf = (page: Page, sel: string): Promise<(R & { id: string })[]> =>
  page.evaluate((s) => {
    const fx = document.getElementById("fx")!;
    const o = fx.getBoundingClientRect();
    const k = o.width / 1920;
    return [...document.querySelectorAll<HTMLElement>(s)].map((e) => {
      const b = e.getBoundingClientRect();
      return { id: e.dataset.box ?? e.dataset.key ?? e.className, x: (b.left - o.left) / k, y: (b.top - o.top) / k, w: b.width / k, h: b.height / k };
    });
  }, sel);
const near = (a: R, b: [number, number, number, number], tol = 1) => Math.abs(a.x - b[0]) <= tol && Math.abs(a.y - b[1]) <= tol && Math.abs(a.w - b[2]) <= tol && Math.abs(a.h - b[3]) <= tol;
const hit = (a: R, b: R) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.6 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.6;

/** §9.20 の矩形 */
const BOXES: Record<string, [number, number, number, number]> = {
  "card-a": [10, 151, 309, 336], "card-b": [10, 495, 309, 336], "card-c": [1601, 10, 309, 336], learn: [1601, 354, 309, 534], status: [400, 840, 1018, 52], corner: [1426, 840, 170, 52],
};
const ARROW: Record<string, string> = { self: "↓", right: "→", top: "↑", left: "←" };
/** 自分の席 → 席 0〜2 の場所（4 人の卓の 4 つの場所。北の席が空く：render-2d の seatPosOf） */
const PLACES = [["self", "right", "top"], ["left", "self", "right"], ["top", "left", "self"]] as const;

for (const [w, h] of [[1920, 1080], [1280, 720]] as const) {
  test(`the stream's boxes sit where GAME_UI §9.20 says at ${w}×${h}, overlap no tile, and the cards follow the order rule (left/top, self, right/top)`, async ({ page }) => {
    const errors = await open(page, "", w, h);
    for (const seat of [0, 1, 2]) {
      await page.goto("about:blank");
      await open(page, `&seat=${seat}`, w, h);
      await hold(page, discardMoment(seat));
      const boxes = await rectsOf(page, "#fx > .fxb");
      expect(boxes.map((b) => b.id).sort()).toEqual(Object.keys(BOXES).sort());
      for (const b of boxes) expect(near(b, BOXES[b.id]!, w === 1920 ? 0.6 : 1.6), `${b.id} ${JSON.stringify(b)}`).toBe(true);
      // 卓の牌・名前の札・ドラ表示・本場と供託に重ならない
      const table = await rectsOf(page, "#fxScreen .tile, #fxScreen .fx-overlay > .fx-box");
      expect(table.length).toBeGreaterThan(40);
      const bad = boxes.flatMap((b) => table.filter((t) => hit(b, t)).map((t) => `${b.id} × ${t.id}`));
      expect(bad).toEqual([]);
      // カードの順番：左の上 ＝ 左の人（空席なら上の人）、左の下 ＝ 自分、右 ＝ 右の人（空席なら上の人）。見出しの矢印は卓の上の場所
      const pos = PLACES[seat]!;
      const at = (p: string) => pos.indexOf(p as never);
      const want = { "card-a": at("left") >= 0 ? at("left") : at("top"), "card-b": seat, "card-c": at("right") >= 0 ? at("right") : at("top") };
      const got = await page.evaluate(() =>
        Object.fromEntries([...document.querySelectorAll<HTMLElement>("#fx > .fxb[data-box^='card-']")].map((b) => [b.dataset.box, { seat: Number(b.querySelector<HTMLElement>(".seatp")?.dataset.seat), arrow: b.querySelector(".seatp-arrow")?.textContent }])),
      );
      for (const [id, s] of Object.entries(want)) expect(got[id], `seat ${seat}: ${id}`).toEqual({ seat: s, arrow: ARROW[pos[s]!] });
      // カードの中身は枠からはみ出さない（字の幅の違う Linux でも：outlook3.spec と同じく字を広げて確かめる）
      if (process.platform !== "linux") await page.addStyleTag({ content: ".dcard, #panel, #fxStatus { letter-spacing: 0.06em; }" });
      await page.evaluate(() => window.__stream.redrawBand());
      const over = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("#fx .fxb .dcard, #fx .fxb .seatp, #fxStatus, #panel")]
          .filter((e) => e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1)
          .map((e) => `${e.className || e.id} ${e.scrollWidth}x${e.scrollHeight} > ${e.clientWidth}x${e.clientHeight}`),
      );
      expect(over, `seat ${seat}`).toEqual([]);
    }
    expect(errors).toEqual([]);
  });
}

test("the cards keep the card rules: the same columns, blanks, unchanged until that seat's next decision, the points against the chosen action", async ({ page }) => {
  const errors = await open(page, "&seat=1");
  const m = discardMoment(1);
  await hold(page, m);
  const shape = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("#fx .fxb [data-part=decision-card]")].map((c) => ({
      seat: Number(c.dataset.seat),
      cols: [...c.querySelectorAll(".drow3-cols > span")].map((x) => x.textContent),
      rows: [...c.querySelectorAll<HTMLElement>(".drow3:not(.drow3-cols)")].filter((r) => !r.hidden).map((r) => r.children.length),
      vs: c.querySelectorAll("[data-part=vs-chosen-pt]").length,
    })),
  );
  expect(shape.length).toBe(3);
  for (const c of shape) {
    expect(c.cols).toEqual(["", "", "", "放銃", "点差", "想定pt差"]);
    expect(c.rows).toEqual([6, 6, 6]);
    expect(c.vs).toBe(3);
  }
  // 候補 1 つは 2 行：1 行目の行動・放銃の合計・想定pt差と、2 行目の点差は縦に並ぶ
  const lines = await page.evaluate(() => {
    const r = document.querySelector<HTMLElement>("#fx .fxb .drow3.drow-reads:not(.drow3-cols)")!;
    const y = (sel: string) => r.querySelector<HTMLElement>(sel)?.getBoundingClientRect().top ?? null;
    return { act: y(".act"), vs: y(".drow3-rank"), gap: y(".drow3-gap") };
  });
  expect(lines.act).not.toBeNull();
  expect(Math.abs(lines.vs! - lines.act!)).toBeLessThan(6);
  expect(lines.gap! - lines.act!).toBeGreaterThan(8);
  // 次の判断まで同じ中身：ほかの席の判断では、その席のカードは変わらない
  const html = (seat: number) => page.evaluate((s) => document.querySelector(`#fx .fxb [data-part=decision-card][data-seat="${s}"]`)?.outerHTML.replace(/ data-(tight|hide|squeeze)="\d"/g, "").replace(/ dcard-fresh/, "").replace(/<span class="dcard-label".*?<\/span>/, ""), seat);
  const later = rows.filter((r) => r.kyoku_idx === m.kyoku && r.event_idx > m.event);
  const next = later.find((r) => r.seat !== m.seat)!;
  const own = later.find((r) => r.seat === m.seat)!;
  expect(next.event_idx).toBeLessThan(own.event_idx);
  const label = page.locator(`#fx .fxb [data-part=decision-card][data-seat="${m.seat}"] .dcard-label`);
  await expect(label).toHaveText(/^いま(の判断)?$/); // 見出しが入りきらなければ短い形
  const before = await html(m.seat);
  await hold(page, { kyoku: m.kyoku, event: next.event_idx });
  expect(await html(m.seat)).toBe(before);
  await expect(label).toHaveText(/^前(の判断)?$/);
  expect(errors).toEqual([]);
});

test("each own hand tile has its probability right above it, the status row has the selection, value and the other choices, the corner says paused", async ({ page }) => {
  const errors = await open(page, "&seat=0");
  const m = discardMoment(0);
  await hold(page, m);
  const a = rows.find((r) => r.kyoku_idx === m.kyoku && r.event_idx === m.event && r.seat === 0)! as Row & { value?: number };
  const probs = await rectsOf(page, "#fxProbs > .fxp");
  const dahai = new Set(a.policy!.filter(([act]) => act.startsWith("dahai:")).map(([act]) => act));
  expect(probs.length).toBeGreaterThan(0);
  expect(probs.length).toBeLessThanOrEqual(dahai.size);
  const hand = await rectsOf(page, "#fxScreen [data-part=self] .tile");
  for (const p of probs) {
    expect([Math.round(p.y), Math.round(p.h)]).toEqual([896, 33]);
    expect(hand.some((t) => Math.abs(t.x - p.x) < 1 && Math.abs(t.w - p.w) < 1), JSON.stringify(p)).toBe(true);
    for (const t of hand) expect(hit(p, t)).toBe(false);
  }
  // 選んだ打牌は印（金色）、一番確率の高い手は ★
  await expect(page.locator(`#fxProbs > .fxp-chosen[data-action="${a.decision}"]`)).toHaveCount(1);
  await expect(page.locator("#fxProbs > .fxp-best")).toHaveCount(1);
  // 状況の行：選び方・価値・牌に結び付かない候補・保存した牌譜か
  const status = page.locator("#fxb-status");
  await expect(status.locator(".fxs-mode")).toHaveText("最大確率");
  if (typeof a.value === "number") await expect(status.locator("[data-part=status-value]")).toHaveText(`価値 ${a.value >= 0 ? "+" : ""}${a.value.toFixed(2)}`);
  for (const [act] of a.policy!.filter(([x]) => !x.startsWith("dahai:"))) await expect(status.locator(`.fxs-chip[data-action="${act}"]`)).toHaveCount(1);
  await expect(status.locator("#liveBadge")).toContainText("保存した牌譜");
  // 隅の表示：一時停止中（消した持ち時間の場所）
  const badge = page.locator("#fxb-corner #modeBadge");
  await page.keyboard.press(" ");
  if (!(await badge.innerText()).includes("一時停止中")) await page.keyboard.press(" ");
  await expect(badge).toContainText("一時停止中");
  expect(errors).toEqual([]);
});

const PAGES = ["charts", "charts2", "eval", "behavior", "stage3"] as const;
/**
 * 学習の欄の中身が欄に収まり、素材の出どころが切れないこと：全部のページ × 言葉の説明の一回り（長い説明のときも）。
 * idle のときは、休止中の帯（最後の更新からの長い時間）が出ていて、1 行で、字が欄からはみ出さないことも見る
 */
async function panelFits(page: Page, now: number, idle: boolean): Promise<void> {
  await page.clock.setFixedTime(new Date(now * 1000));
  const bar = page.locator("#idle");
  if (idle) {
    await expect(bar).toBeVisible({ timeout: 30_000 }); // 時刻で変わる表示は 5 秒ごとに描き直す
    await expect(page.locator("#idleFor")).toContainText(/\d{3,}時間/);
  } else await expect(bar).toBeHidden({ timeout: 30_000 });
  for (const p of PAGES) {
    await page.evaluate((x) => window.__stream.page(x), p);
    const seen = await page.evaluate(async () => {
      const panel = document.getElementById("panel")!;
      const tip = document.getElementById("tip")!;
      const bar = document.getElementById("idle")!;
      const look = () => {
        const a = panel.getBoundingClientRect();
        const c = document.getElementById("credits")!.getBoundingClientRect();
        const fits = panel.scrollHeight <= panel.clientHeight + 1 && c.height > 0 && c.top >= a.top && c.bottom <= a.bottom + 0.5;
        const line = bar.offsetHeight === 0 || (bar.scrollWidth <= bar.clientWidth && bar.getBoundingClientRect().height < 24);
        return { tip: tip.dataset.tip!, over: panel.scrollHeight - panel.clientHeight, ok: fits && line };
      };
      const out = [look()];
      await new Promise<void>((done) => {
        const mo = new MutationObserver(() => {
          out.push(look());
          if (new Set(out.map((x) => x.tip)).size < 6) return;
          mo.disconnect();
          done();
        });
        mo.observe(tip, { attributes: true, attributeFilter: ["data-tip"] });
      });
      return out;
    });
    expect(seen.filter((x) => !x.ok), `${p}${idle ? "（休止中）" : ""}`).toEqual([]);
  }
}

// 言葉の説明は全部 1 行（2026-12-18 オーナー、STREAM_UI §3.4）。固定レイアウトの欄が一番狭い（2026-12-18 の測りで、点差の文の余り 15px）
test("every explanation of the words fits in one line in the fixed layout", async ({ page }) => {
  await open(page, "&seat=0&tip=1");
  const res = await tipWidths(page);
  // 23 の説明のうち「和了局の収支」は、報酬が点の差の段（f2）の run だけ（この見本の run は段を書いていないので飛ばす。tests/hora-net.spec.ts）
  expect(res.texts.length).toBe(22);
  expect(res.over, JSON.stringify(res)).toEqual([]);
});

test("the learning panel turns its middle page: graphs 1, graphs 2 with the rating, the latest evaluation", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await open(page, "&seat=0&tip=1");
  const shown = (ids: string[]) => page.evaluate((xs) => xs.filter((id) => (document.getElementById(id)?.offsetHeight ?? 0) > 0), ids);
  const all = ["chart-hora_rate", "chart-deal_in_rate", "chart-riichi_rate", "chart-call_rate", "chart-avg_hora_points", "ratingBox", "eval", "head", "status", "ticker", "credits"];
  await page.evaluate(() => window.__stream.page("charts"));
  expect(await shown(all)).toEqual(["chart-hora_rate", "chart-deal_in_rate", "chart-riichi_rate", "head", "status", "ticker", "credits"]);
  await page.evaluate(() => window.__stream.page("charts2"));
  expect(await shown(all)).toEqual(["chart-call_rate", "chart-avg_hora_points", "ratingBox", "head", "status", "ticker", "credits"]);
  await page.evaluate(() => window.__stream.page("eval"));
  expect(await shown(all)).toEqual(["eval", "head", "status", "ticker", "credits"]);
  // 休止中でない・休止中 420 時間・説明の一回りのどれでも、どのページも欄に収まり、素材の出どころが欄の中に全部見える
  await panelFits(page, T0 + 5700, false);
  await panelFits(page, T0 + 420 * 3600, true);
  // グラフを描いた（大きさ 0 の空のグラフでない）
  await page.evaluate(() => window.__stream.page("charts2"));
  expect(await page.evaluate(() => [...document.querySelectorAll<SVGElement>("#chart-call_rate svg, #ratingBox svg")].map((s) => Number(s.getAttribute("width")) > 100))).toEqual([true, true]);
  expect(errors).toEqual([]);
});

test("a table that pulls more than the north: every page of the lower learning panel fits with the credits whole, also while the learning is paused", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = await open(page, "&seat=0&tip=1");
  await page.evaluate((i) => window.__stream.pick(i), FEVER);
  await expect(page.locator("#fxScreen [data-part=nuki]")).toHaveCount(3, { timeout: 30_000 });
  await panelFits(page, T0 + 5700, false);
  await panelFits(page, T0 + 420 * 3600, true);
  expect(errors).toEqual([]);
});

test("a table that pulls more than the north: the lower learning panel leaves out the happenings and the tip, and keeps the graphs and the credits whole; back on a north table they return", async ({ page }) => {
  test.setTimeout(120_000);
  // 言葉の説明は最初の 1 つ（短い）のまま：長い説明の間は出来事が減るので、戻ったことを件数で比べられるように
  const errors = await open(page, "&seat=0&tip=100000");
  const shown = () => page.evaluate(() => ["chart-hora_rate", "chart-deal_in_rate", "chart-riichi_rate", "head", "status", "ticker", "tip", "credits"].filter((id) => (document.getElementById(id)?.offsetHeight ?? 0) > 0));
  const plot = () => page.evaluate(() => document.querySelector<HTMLElement>("#chart-hora_rate .plot")!.offsetHeight);
  const happenings = () => page.locator("#ticker .tk").count();
  const panelH = () => page.evaluate(() => document.getElementById("fxb-learn")!.offsetHeight);
  const go = async (id: string) => {
    await page.evaluate((i) => window.__stream.pick(i), id);
    await expect.poll(() => page.evaluate(() => document.body.dataset.sample), { timeout: 30_000 }).toBe(id);
    await page.evaluate(() => window.__stream.page("charts"));
  };
  const north = { shown: await shown(), plot: await plot(), n: await happenings(), h: await panelH() };
  expect(north.shown).toContain("ticker");
  await go(FEVER);
  await expect(page.locator("#fxScreen [data-part=nuki]")).toHaveCount(3);
  expect(await shown()).toEqual(["chart-hora_rate", "chart-deal_in_rate", "chart-riichi_rate", "head", "status", "credits"]);
  expect([await plot(), await panelH()]).toEqual([north.plot, north.h - 60]);
  // 北だけの卓の牌譜に戻ると、学習の欄は今までの形に戻る。抜いた牌の欄は北だけの卓にもあり（4 マス。自分の欄は今の北の置き場に 2 × 2 で、
  // 学習の欄を低くしない。Q-配信-12・13 の答え、オーナー 2027-01-02）
  await go(PT);
  await expect(page.locator("#fxScreen [data-part=nuki]")).toHaveCount(3);
  for (const g of await page.locator("#fxScreen [data-part=nuki]").all()) await expect(g.locator(".nuki-cell")).toHaveCount(4);
  await expect.poll(shown).toContain("ticker");
  expect([await plot(), await panelH()]).toEqual([north.plot, north.h]);
  await expect.poll(happenings, { timeout: 30_000 }).toBe(north.n);
  expect(errors).toEqual([]);
});

/**
 * 学習の欄の組み合わせの全部（2026-12-17）：グラフのデータあり・なし × 休止中でない・休止中 × 5 つのページ × 素材の出どころの全部
 * （BGM・効果音も入れて、入れ替わりを待たずに 1 つずつ入れる）× 言葉の説明の全部。はみ出した組み合わせと px を返す
 */
async function panelOver(page: Page, pages: readonly string[] = PAGES): Promise<string[]> {
  return page.evaluate(async (pages) => {
    const el = (id: string) => document.getElementById(id)!;
    const panel = el("panel");
    const credits = el("credits");
    const texts = credits.title.split("\n").map((t) => t.replace(/ https?:\S+$/, ""));
    if (texts.length < 4) throw new Error(`credits: ${texts.length}`);
    const bad: string[] = [];
    for (const p of pages) {
      window.__stream.page(p as "charts");
      // 全部を常に出す形（line）は 1 回だけ
      for (const t of credits.dataset.mode === "line" ? ["全部"] : texts) {
        if (credits.dataset.mode !== "line") credits.querySelector(".cr-item")!.textContent = t;
        const seen = new Set<string>();
        for (let i = 0; ; i++) {
          window.__stream.tip(i);
          const tip = el("tip").dataset.tip!;
          if (seen.has(tip)) break; // 一回りした
          seen.add(tip);
          const a = panel.getBoundingClientRect();
          const c = credits.getBoundingClientRect();
          const over = Math.max(panel.scrollHeight - panel.clientHeight - 1, c.bottom - a.bottom - 0.5, c.height > 0 ? 0 : 999, ...[...credits.querySelectorAll(".cr-item")].map((e) => e.scrollWidth - e.clientWidth));
          const idle = el("idle");
          const wide = idle.offsetHeight > 0 && (idle.scrollWidth > idle.clientWidth || (document.body.dataset.layout === "fixed" && idle.getBoundingClientRect().height >= 24));
          if (over > 0 || wide) bad.push(`${p}・説明 ${tip}・${t.slice(0, 12)}：${over.toFixed(1)}px${wide ? "・休止中の帯" : ""}`);
        }
        if (seen.size < 20) throw new Error(`tips: ${seen.size}`);
      }
    }
    return bad;
  }, pages);
}
for (const [table, id] of [["a table that pulls the north only", PT], ["a table that pulls more than the north", FEVER]] as const)
  for (const bare of [false, true])
    test(`${table}, ${bare ? "no data for the graphs" : "graphs with data"}: every credit is whole on every page with every tip, learning or paused`, async ({ page }) => {
      test.setTimeout(1_200_000); // 止まった時の打ち切りだけ（open の待ちと同じ。2026-12-31）
      const errors = await open(page, "&seat=0&tip=100000&bgm=1&se=sampled&vol=0&sevol=0&creditsec=100000", 1920, 1080, bare);
      if (id === FEVER) {
        await page.evaluate((i) => window.__stream.pick(i), id);
        await expect(page.locator("#fxScreen [data-part=nuki]")).toHaveCount(3, { timeout: 30_000 });
        await expect(page.locator("#credits")).toHaveAttribute("title", /フィーバーの牌の絵/);
      }
      if (bare) {
        await page.evaluate(() => window.__stream.page("charts2"));
        await expect(page.locator("#ratingBox")).toContainText("この期間のデータはまだありません");
      }
      const bad: string[] = [];
      for (const [name, now, idle] of [["学習中", T0 + 5700, false], ["休止中", T0 + 420 * 3600, true]] as const) {
        await page.clock.setFixedTime(new Date(now * 1000));
        if (idle) await expect(page.locator("#idle")).toBeVisible({ timeout: 30_000 });
        else await expect(page.locator("#idle")).toBeHidden({ timeout: 30_000 });
        bad.push(...(await panelOver(page)).map((x) => `${name}・${x}`));
      }
      expect(bad).toEqual([]);
      expect(errors).toEqual([]);
    });

// 今の形（既定）：学習のデータがそろうと右の欄があふれ、天鳳三麻の卓でも一番下の素材の出どころが画面の外へ出ていた（2026-12-17 オーナー：
// 入りきらない間だけ、言葉の説明 → 再生中の行の順に外す）。短い説明から一番長い説明まで全部で見る
for (const [w, h] of [[1920, 1080], [2560, 1440], [1280, 720]] as const)
  for (const bare of [false, true])
    test(`the current form at ${w}×${h}, ${bare ? "no data for the graphs" : "graphs with data"}: every credit is whole on every page with every tip, on both tables, learning or paused`, async ({ page }) => {
      test.setTimeout(180_000);
      const errors = await open(page, "", w, h); // エラーの受け口
      const bad: string[] = [];
      for (const [name, now] of [["学習中", T0 + 5700], ["休止中", T0 + 420 * 3600]] as const) {
        await page.clock.setFixedTime(new Date(now * 1000));
        await page.goto(`${bare ? bareBase : base}/?bgm=1&se=sampled&vol=0&sevol=0&creditsec=100000&speed=100000&hold=100000&anim=0&tip=100000`);
        await expect(page.locator("body")).toHaveAttribute("data-stats", bare ? "1" : "112");
        for (const [table, id] of [["北だけの卓", PT], ["フィーバーの卓", FEVER]] as const) {
          await page.evaluate((i) => window.__stream.pick(i), id);
          await expect.poll(() => page.evaluate(() => document.body.dataset.sample), { timeout: 30_000 }).toBe(id);
          await expect(page.locator("#credits")).toHaveAttribute("title", id === FEVER ? /フィーバーの牌の絵/ : /^(?!.*フィーバー)/s);
          if (now > T0 + 6000) await expect(page.locator("#idle")).toBeVisible({ timeout: 30_000 });
          else await expect(page.locator("#idle")).toBeHidden();
          bad.push(...(await panelOver(page, ["charts", "behavior", "stage3"])).map((x) => `${name}・${table}・${x}`));
        }
      }
      expect(bad).toEqual([]);
      expect(errors).toEqual([]);
    });

// 2026-12-18 オーナー：休止中の「グラフ 2」で、つないでいない 2 つの実験だと素材の出どころの下が切れていた（固定レイアウトには最後の備えがなかった）
test("two runs that are not joined: every credit is whole on every page with every tip, learning or paused; the last happening goes only where the credits would be cut", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = await open(page); // エラーの受け口
  for (const [name, now] of [["学習中", T0 + 5700], ["休止中", T0 + 420 * 3600]] as const) {
    await page.clock.setFixedTime(new Date(now * 1000));
    await page.goto(`${twoBase}/?layout=fixed&bgm=1&se=sampled&vol=0&sevol=0&creditsec=100000&speed=100000&hold=100000&anim=0&tip=100000&page=charts`);
    await expect(page.locator("body")).toHaveAttribute("data-stats", "224");
    await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
    if (now > T0 + 6000) await expect(page.locator("#idle")).toBeVisible({ timeout: 30_000 });
    const bad = await page.evaluate(async (pages) => {
      const el = (id: string) => document.getElementById(id)!;
      const credits = el("credits");
      const texts = credits.title.split("\n").map((t) => t.replace(/ https?:\S+$/, ""));
      const cut = () => credits.getBoundingClientRect().bottom - el("panel").getBoundingClientRect().bottom;
      const out: string[] = [];
      let saved = 0;
      for (const p of pages) {
        window.__stream.page(p);
        for (const t of texts) {
          credits.querySelector(".cr-item")!.textContent = t;
          for (let i = 0; i < 21; i++) {
            window.__stream.tip(i);
            if (credits.offsetHeight === 0 || cut() > 0.5) out.push(`${p}・説明 ${i}・${t.slice(0, 12)}：${cut().toFixed(1)}px`);
            if (!el("ticker").hidden) continue;
            // 出来事の欄を外したのは、戻すと出どころが切れるときだけ
            el("ticker").hidden = false;
            if (cut() > 0.5) saved++;
            else out.push(`${p}・説明 ${i}・${t.slice(0, 12)}：要らないのに出来事を外した`);
            el("ticker").hidden = true;
          }
        }
      }
      return { out, saved };
    }, PAGES);
    console.log(`${name}：出来事の欄を外して出どころを守った組み合わせ ${bad.saved}`);
    expect(bad.out, name).toEqual([]);
    if (name === "休止中") expect(bad.saved).toBeGreaterThan(0);
  }
  expect(errors).toEqual([]);
});

test("the fixed layout: as the panel gets fuller it leaves out the tip, the second lines of the measures, and only then the last happening; with room again all return", async ({ page }) => {
  const errors = await open(page, "&tip=100000&bgm=1&se=sampled&vol=0&sevol=0&creditsec=100000");
  const steps = await page.evaluate(async () => {
    const el = (id: string) => document.getElementById(id)!;
    window.__stream.page("behavior");
    el("behavior").style.maxHeight = "none";
    const left = () => {
      const subs = [...document.querySelectorAll<HTMLElement>("#behavior .bh-sub")].filter((e) => !e.hidden).length;
      return [el("tip").offsetHeight > 0 ? "説明" : "", subs > 0 ? "補足" : "", el("ticker").offsetHeight > 0 ? "出来事" : ""].filter(Boolean).join("・");
    };
    const out: string[] = [];
    for (const h of [...Array.from({ length: 160 }, (_, i) => i * 4), 0]) {
      el("status").style.paddingBottom = `${h}px`;
      window.__stream.tip(0);
      if (el("credits").getBoundingClientRect().bottom > el("panel").getBoundingClientRect().bottom + 0.5) break;
      if (out.at(-1) !== left()) out.push(left());
    }
    el("status").style.paddingBottom = "";
    // 本当の空きより広くして、全部が戻ることを見る
    el("pagetabs").parentElement!.style.display = "none";
    window.__stream.tip(0);
    out.push(`戻す：${left()}`);
    return out;
  });
  console.log(steps.join(" → "));
  expect(steps.slice(-4)).toEqual(["補足・出来事", "出来事", "", "戻す：説明・補足・出来事"]);
  expect(errors).toEqual([]);
});

test("the current form: as the panel gets fuller it leaves out the happenings down to one, the tip, the line of the record playing, and only then the last happening; with room again all return", async ({ page }) => {
  const errors = await open(page);
  await page.goto(`${bareBase}/?bgm=1&se=sampled&vol=0&sevol=0&speed=100000&hold=100000&anim=0&tip=100000`);
  await expect(page.locator("body")).toHaveAttribute("data-stats", "1");
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).toBe(PT);
  const steps = await page.evaluate(async () => {
    const el = (id: string) => document.getElementById(id)!;
    const out: string[] = [];
    // 評価の欄を 4px ずつ高くしていく。最後に元に戻す
    for (const h of [...Array.from({ length: 160 }, (_, i) => i * 4), 0]) {
      el("eval").style.paddingBottom = `${h}px`;
      window.__stream.tip(0);
      const left = ["tip", "now", "ticker"].filter((id) => el(id).offsetHeight > 0).join("・");
      const cut = el("panel").scrollHeight > el("panel").clientHeight + 1;
      if (cut) break;
      if (out.at(-1) !== left) out.push(left);
    }
    el("eval").style.paddingBottom = "";
    window.__stream.tip(0);
    out.push(["tip", "now", "ticker"].filter((id) => el(id).offsetHeight > 0).join("・"));
    return out;
  });
  expect(steps).toEqual(["tip・now・ticker", "now・ticker", "ticker", "", "tip・now・ticker"]);
  expect(errors).toEqual([]);
});

// 今の形（既定）でも、フィーバーの牌の絵の表記が 1 行に入らず、使用許諾が「…」で切れていた（2026-12-17）
for (const [w, h] of [[1920, 1080], [2560, 1440], [1280, 720]] as const)
  test(`the current form, a table that pulls more than the north: every credit is whole, its licence too, at ${w}×${h}`, async ({ page }) => {
    // 高さ 800px 以下は表記を 1 つずつ入れ替える（main.ts の drawCredits）ので、6 つが一回りするのを待つ：creditsec 3 秒 × 5 回 ＝ 15 秒を
    // 2 つのサーバーで約 30 秒（1280×720 だけ 32.5 秒、ほかは約 2 秒。テストの作りの遅さで、画面の作りは遅くない：2026-12-31 に読み込みの
    // 段ごとに測って 1920×1080 と同じ 0.3〜0.7 秒）。上限は止まった時の打ち切りだけ
    test.setTimeout(1_200_000);
    const errors = await open(page, "", w, h); // 数えるエラーの受け口
    for (const b of [base, bareBase]) {
      await page.clock.setFixedTime(new Date((T0 + 420 * 3600) * 1000)); // 休止中（欄が一番混む）
      await page.goto(`${b}/?bgm=1&se=sampled&vol=0&sevol=0&creditsec=3&speed=100000&hold=100000&anim=0&tip=100000`);
      await expect(page.locator("#idle")).toBeVisible({ timeout: 30_000 });
      await page.evaluate((i) => window.__stream.pick(i), FEVER);
      await expect(page.locator("#credits")).toHaveAttribute("title", /フィーバーの牌の絵/);
      // 入れ替えのときは全部が一回りするまで見る
      const want = h > 800 ? await page.locator("#credits .cr-item").count() : (await page.locator("#credits").getAttribute("title"))!.split("\n").length;
      const seen = new Map<string, boolean>();
      const look = async () => {
        for (const [t, ok] of await page.evaluate(() => {
          const p = document.getElementById("panel")!.getBoundingClientRect();
          return [...document.querySelectorAll<HTMLElement>("#credits .cr-item")].map((e) => [e.textContent!, e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().bottom <= p.bottom + 0.5] as const);
        })) seen.set(t, ok && (seen.get(t) ?? true));
        return seen.size;
      };
      // 1 行ずつ全部（BGM と効果音は 1 行にまとまる）か、1 つずつの入れ替え
      await expect.poll(look, { timeout: 300_000 }).toBe(want); // 止まった時の打ち切りだけ（ふだん 15 秒。重い時に 40 秒を越えた）
      expect([...seen].filter(([, ok]) => !ok)).toEqual([]);
      const all = [...seen.keys()].join();
      for (const x of ["手を加えたもの（FluffyStuff、CC0 1.0）", "Noto Serif JP（Adobe、SIL Open Font License 1.1）"]) expect(all).toContain(x);
    }
    expect(errors).toEqual([]);
  });

// 移-3 の手順書の写しで見つけた 2 つ（STREAM_UI §3.15、2026-12-17）
test("the result windows have no button to press, as in the current form", async ({ page }) => {
  for (const layout of ["fixed", "classic"]) {
    const errors = await open(page, "&seat=0");
    if (layout !== "fixed") {
      await page.goto(`${base}/?bgm=0&se=0&speed=100000&hold=100000&anim=0&seat=0`);
      await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).toBe(PT);
    }
    expect(await page.evaluate(() => !!document.getElementById("fx"))).toBe(layout === "fixed");
    // 和了・流局の窓
    const ends = readFileSync(join(fixtures, "rl-s3-pt.mjlog.jsonl"), "utf8").trim().split(NL).map((l) => JSON.parse(l) as { type: string; kyoku_idx: number; event_idx: number });
    for (const type of ["hora", "ryukyoku"]) {
      const e = ends.find((x) => x.type === type);
      if (!e) continue;
      await hold(page, { kyoku: e.kyoku_idx, event: e.event_idx });
      await expect(page.locator(".result"), `${layout} ${type}`).toBeVisible();
      await expect(page.locator(".result-close:visible"), `${layout} ${type}`).toHaveCount(0);
    }
    // 対局の終わりの窓
    await page.evaluate(() => window.__stream.finish());
    await expect(page.locator("[data-part=game-end]"), layout).toBeVisible();
    await expect(page.locator(".result-close:visible"), `${layout} game end`).toHaveCount(0);
    expect(errors).toEqual([]);
  }
});

for (const [w, h] of [[1920, 1080], [1280, 720]] as const) {
  test(`paused by hand, the corner badge is beside the status row and hides nothing of it, on both tables, at ${w}×${h}`, async ({ page }) => {
    const errors = await open(page, "&seat=0", w, h);
    for (const id of [FEVER, PT]) {
      await page.evaluate((i) => window.__stream.pick(i), id);
      await expect.poll(() => page.evaluate(() => document.body.dataset.sample), { timeout: 30_000 }).toBe(id);
      // 抜いた牌の欄は、北だけの卓（4 マス）にもある（Q-配信-12 の答え、2027-01-02）
      await expect(page.locator("#fxScreen [data-part=nuki]")).toHaveCount(3);
      const badge = page.locator("#fxb-corner #modeBadge");
      await page.keyboard.press(" ");
      if (!(await badge.innerText()).includes("一時停止中")) await page.keyboard.press(" ");
      await expect(badge).toContainText(id === FEVER ? "一時停止中・過去の牌譜" : "一時停止中");
      const [status] = await rectsOf(page, "#fxb-status");
      const [corner] = await rectsOf(page, "#modeBadge");
      expect(corner!.x - (status!.x + status!.w), `${id}: the gap`).toBeGreaterThanOrEqual(6);
      // 牌譜の名前が外されず、行も札も字を切らない
      await expect(page.locator("#fxStatus #now")).toBeVisible();
      await expect(page.locator("#fxStatus #now")).toContainText(id === FEVER ? "f15-58" : "mjpy-");
      const over = await page.evaluate(() => ["fxStatus", "fxStatusAi", "now", "modeBadge"].map((x) => document.getElementById(x)!).filter((e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1).map((e) => `${e.id} ${e.scrollWidth}x${e.scrollHeight} > ${e.clientWidth}x${e.clientHeight}`));
      expect(over, id).toEqual([]);
      // 札は卓の牌・名前の札にも当たらない
      const table = await rectsOf(page, "#fxScreen .tile, #fxScreen .fx-overlay > .fx-box");
      expect(table.filter((t) => hit(corner!, t)).map((t) => t.id), id).toEqual([]);
    }
    expect(errors).toEqual([]);
  });
}

test("without ?layout=fixed the stream keeps its current form", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`${base}/?bgm=0&se=0&speed=100000&anim=0`);
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).toBe(PT);
  expect(await page.evaluate(() => ({ fx: !!document.getElementById("fx"), layout: document.body.dataset.layout ?? null, stage: document.getElementById("stage")!.offsetWidth, font: document.documentElement.style.fontSize }))).toEqual({ fx: false, layout: null, stage: 1920, font: "" });
});

// 写し（ubuntu の CI でだけ比べる）：自分の場所 3 通り（左・上・右が空く）× 判断カードと学習の欄が見える時点
const compare = !!process.env.CI && process.platform === "linux";
for (const seat of [0, 1, 2]) {
  test(`screenshot fixed seat ${seat}`, async ({ page }) => {
    test.skip(!compare && !process.env.UPDATE_SNAPSHOTS, "スナップショットは ubuntu の CI でだけ比べる");
    test.skip(!process.env.UPDATE_SNAPSHOTS && !existsSync(join(shots, `stream-fixed-${seat}-stream.png`)), "まだスナップショットがない");
    await open(page, `&seat=${seat}`);
    await hold(page, discardMoment(seat));
    await page.evaluate(() => window.__stream.tip(0));
    await expect(page).toHaveScreenshot(`fixed-${seat}.png`);
  });
}

// オーナーが見て確かめる写し（MJ_FX_SHOTS に git の外のフォルダを渡したときだけ）：1920×1080、自分が東・南・西（東 1 局）
test("pictures for the owner", async ({ page }) => {
  test.skip(!process.env.MJ_FX_SHOTS, "MJ_FX_SHOTS を渡したときだけ");
  const dir = process.env.MJ_FX_SHOTS!;
  mkdirSync(dir, { recursive: true });
  const WIND = ["東", "南", "西"];
  for (const seat of [0, 1, 2]) {
    await open(page, `&seat=${seat}`);
    await hold(page, discardMoment(seat));
    for (const p of ["charts", "charts2", "eval"] as const) {
      await page.evaluate((x) => window.__stream.page(x), p);
      await page.screenshot({ path: join(dir, `stream-fixed-${WIND[seat]}-${p}.png`) });
    }
  }
});
