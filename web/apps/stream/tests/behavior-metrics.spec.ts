// 打ち方の指標で出す指標を、設定ファイルの behavior_metrics（ルール → 指標の名前の一覧）で選ぶ（STREAM_UI §1・§3.5、オーナー 2026-12-25）：
// ・一覧があるルールの実験は一覧の指標だけ（天鳳・雀魂の ④ 以降は立直の確率だけ）
// ・一覧がない設定・一覧のないルールの実験は今までどおり全部（今の画像の比べは stream.spec・multirun.spec の写しのまま）
// ・一覧にあっても、評価の行（behavior.jsonl）に欄がない指標は行ごと出さない
// ・一覧を書き換えて配信のサーバーを起動し直すだけで変わる（同じ dist のまま、作り直さない）
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixture";
import { testPort } from "./ports";

test.describe.configure({ mode: "serial" });

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const NL = String.fromCharCode(10);
const T0 = 1797908625;
const line = (o: unknown) => `${JSON.stringify(o)}${NL}`;

/** behavior.jsonl の行（runs/new3 の行と同じ欄。値は作り物）。drop：欄を抜く（"defense.deal_in_to_riichi" の形） */
const behaviorRow = (u: number, drop: string[] = []) => {
  const r: Record<string, Record<string, unknown> | unknown> = {
    update: u, candidate: `u${String(u).padStart(7, "0")}`, time: T0 + u * 80 + 50, seconds: 69.7, games: 600, mode: "sample",
    riichi: { p_riichi: 0.88, decisions: 6426, by_wait: { "0-2": 0.71, "3-4": 0.85, "5-8": 0.94, "9+": 0.97 }, by_dama_yaku: { yes: 0.93, no: 0.81 }, dama_kyokus: 7 },
    tenpai_max_wait: 0.7, tenpai_max_wait_given_tenpai: 0.83,
    pon: { p_pon_yaku_fixed: 0.76, p_pon_no_yaku_fixed: 0.17, after_pon_best_discard: 0.73, yakuless_end_other: 0.02 },
    defense: { p_not_genbutsu: 0.2, deal_in_to_riichi: 0.16 },
  };
  for (const d of drop) {
    const [a, b] = d.split(".");
    if (b) delete (r[a!] as Record<string, unknown>)[b];
    else delete r[a!];
  }
  return line(r);
};

/** 今までの並び（src/behavior.ts の METRICS と、立直の下の 2 行） */
const ALL = ["riichi", "riichi_wait", "riichi_yaku", "max_wait", "pon_fixed", "pon_unfixed", "after_pon", "yakuless", "not_genbutsu", "deal_in_riichi"];

let root = "";
let dist = "";
let port = 0;
let server: ChildProcess | null = null;

/** 実験のフォルダ（ルールは config.json の env.rules） */
function makeRun(name: string, rules: string, behavior: string): string {
  const run = join(root, name);
  mkdirSync(run, { recursive: true });
  writeFileSync(join(run, "config.json"), JSON.stringify({ name, env: { rules } }));
  writeFileSync(join(run, "stats.jsonl"), [25, 50].map((u) => line({ update: u, time: T0 + u * 80, elapsed: u * 80, totals: { kyokus: u * 1800 } })).join(""));
  writeFileSync(join(run, "behavior.jsonl"), behavior);
  const d = join(run, "samples", "u0000050");
  mkdirSync(d, { recursive: true });
  copyFileSync(join(fixtures, "rl-s3-pt.mjlog.jsonl"), join(d, "mjpy-9090-5409.fresh.greedy.mjlog.jsonl"));
  copyFileSync(join(fixtures, "rl-s3-pt.annot.jsonl"), join(d, "mjpy-9090-5409.fresh.greedy.annot.jsonl"));
  return run;
}

/** 設定ファイルを書いて、配信のサーバーを起動し直す。起動の出力（behavior_metrics の行を見る）を返す */
async function restart(config: Record<string, unknown>): Promise<string> {
  if (server) {
    const old = server;
    server = null;
    await new Promise<void>((r) => {
      old.once("exit", () => r());
      old.kill();
    });
  }
  writeFileSync(join(root, "stream.config.json"), JSON.stringify({ poll: 150, port, ...config }));
  const proc = spawn(process.execPath, [join(app, "server", "main.ts"), "--gen", "none", "--config", join(root, "stream.config.json"), "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
  server = proc;
  let out = "";
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`server did not start: ${out}`)), 20_000);
    const take = (b: Buffer) => {
      out += String(b);
      if (out.includes("stream: http")) {
        clearTimeout(t);
        resolve();
      }
    };
    proc.stdout!.on("data", take);
    proc.stderr!.on("data", take);
    proc.on("exit", (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  return out;
}

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-bmetrics-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  root = mkdtempSync(join(tmpdir(), "mj-stream-bmetrics-"));
  makeRun("tenhou4", "tenhou-sanma", behaviorRow(25) + behaviorRow(50));
  // 立直への放銃率と、待ちの残り枚数別の欄がない行（欄が増える前・減った後の学習の記録の代わり）
  makeRun("fever2", "fever-sanma", behaviorRow(25, ["defense.deal_in_to_riichi", "riichi.by_wait"]) + behaviorRow(50, ["defense.deal_in_to_riichi", "riichi.by_wait"]));
  port = testPort(7250, info.workerIndex);
});

test.afterAll(() => {
  server?.kill();
  if (root) rmSync(root, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "stream", "設定の読み方だけを見る（画面の大きさによらない）");
});

/** 打ち方の指標のページに出ている指標の名前（上から順に） */
async function shown(page: import("./fixture").Page): Promise<string[]> {
  await page.goto(`http://127.0.0.1:${port}/?x=1&bgm=0&se=0&speed=100000&hold=100000&anim=0&page=behavior&tip=100000`);
  await expect(page.locator("body")).toHaveAttribute("data-behavior", "2", { timeout: 30_000 });
  await expect(page.locator("#behavior .bh-head b")).toHaveText("打ち方の指標");
  return page.locator("#behavior [data-metric]").evaluateAll((es) => es.map((e) => e.getAttribute("data-metric")!));
}

test("behavior_metrics picks the metrics per rules; without a list everything is shown as before; a metric without its field is dropped", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  // 1. 一覧がない設定：今までどおり全部（天鳳の実験）
  let out = await restart({ run: ["tenhou4"] });
  expect(out).not.toContain("behavior_metrics");
  expect(await shown(page)).toEqual(ALL);

  // 2. 天鳳は立直の確率だけ（オーナーの決定）。書き換えて起動し直すだけで変わる（dist は同じまま）
  out = await restart({ run: ["tenhou4"], behavior_metrics: { "tenhou-sanma": ["riichi"], "mjsoul-sanma": ["riichi"] } });
  expect(out).toContain("behavior_metrics: tenhou-sanma → riichi / mjsoul-sanma → riichi");
  expect(await shown(page)).toEqual(["riichi"]);
  await expect(page.locator("#behavior [data-metric=riichi]")).toHaveText("立直の確率");
  await expect(page.locator("#behavior .bh-v")).toHaveText(["88%"]);

  // 3. 一覧にない名前は出さない（並びは今の並び。一覧の順ではない）。知らない名前は起動のときに知らせて、出さないだけ
  out = await restart({ run: ["tenhou4"], behavior_metrics: { "tenhou-sanma": ["deal_in_riichi", "riichi_yaku", "max_wait", "fever_rate"] } });
  expect(out).toContain("behavior_metrics: unknown metric names (not shown): fever_rate");
  expect(await shown(page)).toEqual(["riichi_yaku", "max_wait", "deal_in_riichi"]);

  // 4. 一覧はほかのルールにだけある：天鳳の実験は全部（今まで）
  await restart({ run: ["tenhou4"], behavior_metrics: { "fever-sanma": ["riichi"] } });
  expect(await shown(page)).toEqual(ALL);

  // 5. 欄がない指標は、一覧にあっても行ごと出さない（空欄の行を残さない）
  await restart({ run: ["fever2"], behavior_metrics: { "fever-sanma": ["riichi", "riichi_wait", "riichi_yaku", "deal_in_riichi", "not_genbutsu"] } });
  expect(await shown(page)).toEqual(["riichi", "riichi_yaku", "not_genbutsu"]);
  await expect(page.locator("#behavior .bh-l")).toHaveCount(2);

  // 6. 一覧がなければ、欄がない指標も今までどおり「—」で出す（今の動きを変えない）
  await restart({ run: ["fever2"] });
  expect(await shown(page)).toEqual(ALL);

  expect(errors).toEqual([]);
});

test("a bad behavior_metrics stops the start with the reason", async () => {
  if (server) {
    const old = server;
    server = null;
    await new Promise<void>((r) => {
      old.once("exit", () => r());
      old.kill();
    });
  }
  writeFileSync(join(root, "bad.json"), JSON.stringify({ run: ["tenhou4"], port, behavior_metrics: { "tenhou-sanma": "riichi" } }));
  const proc = spawn(process.execPath, [join(app, "server", "main.ts"), "--gen", "none", "--config", join(root, "bad.json"), "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  proc.stderr!.on("data", (b: Buffer) => (err += String(b)));
  const code = await new Promise<number | null>((r) => proc.on("exit", r));
  expect(code).toBe(2);
  expect(err).toContain("behavior_metrics.tenhou-sanma must be a list of metric names");
});
