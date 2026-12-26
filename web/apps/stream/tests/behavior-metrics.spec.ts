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
import { look } from "./look";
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

/**
 * フィーバーの卓の fever の欄（measure.py の fever_summary の形。学習の 91d6d9ed・2bac32d5。値は作り物）。k：更新ごとに少し変える。drop：fever の中の欄を抜く
 */
const feverField = (k: number, drop: string[] = []) => {
  const f: Record<string, unknown> = {
    riichi_by_dama_han: { no_yaku: { n: 400, p: 0.9 }, one_han: { n: 120, p: 0.7 + k * 0.05 }, two_plus: { n: 80, p: 0.4 } },
    riichi_opp_riichi: { opp_riichi: { n: 90, p: 0.55 }, no_opp_riichi: { n: 510, p: 0.86 } },
    riichi_fever_ready: { fever_ready: { n: 60, p: 0.97 }, no_fever: { n: 540, p: 0.8 } },
    riichi_fever_x_dama_han: { "fever_ready/no_yaku": { n: 30, p: 1 } },
    riichi_all: { n: 600, p: 0.82 },
    nuki: { "1m": { n: 50, p: 0.62 }, Fm: { n: 40, p: 0.75 }, Bm: { n: 30, p: 0.5 }, N: { n: 300, p: 0.99 }, all: { n: 420, p: 0.9 } },
    fever_rate: { n: 600, fever_kyokus: 66, p: 0.11, fever_entries: 70 },
    wins_per_fever_kyoku: { n: 66, hora: 99, mean: 1.5 },
    hora_rate: { n: 1800, hora: 400, p: 0.22 },
    deal_in_rate: { n: 1800, deal_in: 250, p: 0.14 - k * 0.01 },
    points_per_hora: { n: 400, mean: 12.34 + k },
    loss_per_deal_in: { n: 250, mean: 9.5 },
  };
  for (const d of drop) delete f[d];
  return f;
};
const feverRow = (u: number, k: number, drop: string[] = []) => line({ ...JSON.parse(behaviorRow(u)), fever: feverField(k, drop) });
/** オーナーの一覧（2026-12-26）：fever-sanma */
const FEVER_LIST = ["riichi", "riichi_by_dama_han", "riichi_opp_riichi", "riichi_fever_ready", "nuki", "fever_rate", "wins_per_fever_kyoku", "hora_rate", "deal_in_rate", "points_per_hora", "loss_per_deal_in"];
/** 出る順（立直の下の 3 行、抜きの行の下の内訳） */
const FEVER_SHOWN = ["riichi", "riichi_by_dama_han", "riichi_opp_riichi", "riichi_fever_ready", "nuki", "nuki_sub", "fever_rate", "wins_per_fever_kyoku", "hora_rate", "deal_in_rate", "points_per_hora", "loss_per_deal_in"];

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
  // フィーバーの卓の fever の欄がある行（次の段からの behavior.jsonl の形）
  makeRun("fever3", "fever-sanma", feverRow(25, 0) + feverRow(50, 1));
  // fever の欄のうち抜きと発動率がない行
  makeRun("fever3b", "fever-sanma", feverRow(25, 0, ["nuki", "fever_rate"]) + feverRow(50, 1, ["nuki", "fever_rate"]));
  // ② の形：behavior.jsonl に fever の欄がなく、behavior_fever.jsonl（同じ形の行）が別にある。u50 は評価の行と合い、u40 は合わない
  const f2 = makeRun("fever2f", "fever-sanma", behaviorRow(25) + behaviorRow(50));
  writeFileSync(join(f2, "behavior_fever.jsonl"), [[40, 2], [50, 3]].map(([u, k]) => line({ update: u, candidate: `u${String(u).padStart(7, "0")}`, time: T0 + u! * 80 + 60, fever: feverField(k!) })).join(""));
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

/** フィーバーの指標のページに出ている指標の名前（上から順に） */
async function shownFever(page: import("./fixture").Page): Promise<string[]> {
  await page.goto(`http://127.0.0.1:${port}/?x=1&bgm=0&se=0&speed=100000&hold=100000&anim=0&page=fever&tip=100000`);
  await expect(page.locator("#behavior .bh-head b")).toHaveText("フィーバーの指標", { timeout: 30_000 });
  await expect(page.locator("#behavior [data-metric]").first()).toBeVisible({ timeout: 30_000 });
  return page.locator("#behavior [data-metric]").evaluateAll((es) => es.map((e) => e.getAttribute("data-metric")!));
}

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
  out = await restart({ run: ["tenhou4"], behavior_metrics: { "tenhou-sanma": ["deal_in_riichi", "riichi_yaku", "max_wait", "fever_new_metric"] } });
  expect(out).toContain("behavior_metrics: unknown metric names (not shown): fever_new_metric");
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

test("the fever metrics: riichi's three splits under riichi, the rest on the next page フィーバーの指標 (the owner's list, without a list, a missing field dropped, the values as written)", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  // 1. オーナーの一覧（riichi_fever_x_dama_han は名前がないので知らせて出さない）
  const out = await restart({ run: ["fever3"], behavior_metrics: { "fever-sanma": [...FEVER_LIST, "riichi_fever_x_dama_han"] } });
  expect(out).toContain("behavior_metrics: unknown metric names (not shown): riichi_fever_x_dama_han");
  // 打ち方の指標のページ：立直の確率と、その下に分け方の 3 行だけ
  expect(await shown(page)).toEqual(FEVER_SHOWN.slice(0, 4));
  const text = async (k: string) => page.locator(`#behavior [data-metric="${k}"]`).textContent();
  expect(await text("riichi_by_dama_han")).toBe("ダマで役なし 90%・1 翻（昇格して 10 翻）75%・2 翻以上 40%");
  expect(await text("riichi_opp_riichi")).toBe("相手の立直がある時 55%・ない時 86%");
  expect(await text("riichi_fever_ready")).toBe("フィーバーの条件がそろう手 97%・そろわない手 80%");
  // フィーバーの指標のページ：残り（タブも出る）
  await expect(page.locator('#pagetabs [data-page="fever"]')).toBeVisible();
  expect(await shownFever(page)).toEqual(FEVER_SHOWN.slice(4));
  expect(await text("nuki_sub")).toBe("1萬 62%・フィ萬 75%・バ萬 50%・北 99%");
  // 行の今の値と前回から（fever の欄のある行どうし）。和了 1 回あたりの点は小数 1 桁の点
  const row = async (k: string) => page.locator(`#behavior [data-metric="${k}"]`).evaluate((e) => [e.textContent, e.nextElementSibling!.textContent, e.nextElementSibling!.nextElementSibling!.textContent]);
  expect(await row("nuki")).toEqual(["抜ける時に抜く", "90%", "→ ±0"]);
  expect(await row("fever_rate")).toEqual(["フィーバーの発動率", "11%", "→ ±0"]);
  expect(await row("wins_per_fever_kyoku")).toEqual(["発動した局あたりの和了の回数", "1.50", "→ ±0"]);
  expect(await row("hora_rate")).toEqual(["和了率", "22%", "→ ±0"]);
  expect(await row("deal_in_rate")).toEqual(["放銃率", "13%", "▼ −1.0pt"]);
  expect(await row("points_per_hora")).toEqual(["和了 1 回あたりの点（レーキの後）", "13.3点", "▲ +1.0点"]);
  expect(await row("loss_per_deal_in")).toEqual(["放銃 1 回あたりの失点（レーキの後）", "9.5点", "→ ±0"]);
  // 下がると良い放銃率が下がった・上がると良い点が上がった：どちらも良い色
  await expect(page.locator('#behavior [data-metric="deal_in_rate"] + .bh-v + .bd')).toHaveClass(/bd-good/);
  await expect(page.locator('#behavior [data-metric="points_per_hora"] + .bh-v + .bd')).toHaveClass(/bd-good/);

  // 2. どの画面の大きさでも・決まった配置でも、2 つのページとも数字が切れず、最後の行まで欄と画面の中
  for (const layout of ["", "&layout=fixed"]) {
    for (const [w, h] of [[1280, 720], [1920, 1080], [2560, 1440]] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const [p, lastKey] of [["behavior", "riichi_fever_ready"], ["fever", "loss_per_deal_in"]] as const) {
        await page.goto(`http://127.0.0.1:${port}/?x=1&bgm=0&se=0&speed=100000&hold=100000&anim=0&page=${p}&tip=100000${layout}`);
        await expect(page.locator(`#behavior [data-metric="${lastKey}"]`)).toBeVisible({ timeout: 30_000 });
        await page.evaluate(() => new Promise<void>((r) => setTimeout(() => requestAnimationFrame(() => r()), 150)));
        const at = `${p} ${w}×${h}${layout}`;
        expect((await look(page, "#stage", 0)).cut, at).toEqual([]);
        const b = await page.locator(`#behavior [data-metric="${lastKey}"]`).evaluate((e) => [e.getBoundingClientRect().bottom, e.closest("#behavior")!.getBoundingClientRect().bottom, window.innerHeight]);
        expect(b[0]!, at).toBeLessThanOrEqual(Math.min(b[1]!, b[2]!) + 0.5);
      }
    }
  }
  await page.setViewportSize({ width: 1920, height: 1080 });

  // 3. 一覧がなければ、打ち方の指標は今までの指標と立直の下の分け方、フィーバーの指標は全部
  await restart({ run: ["fever3"] });
  expect(await shown(page)).toEqual([...ALL.slice(0, 3), ...FEVER_SHOWN.slice(1, 4), ...ALL.slice(3)]);
  expect(await shownFever(page)).toEqual(FEVER_SHOWN.slice(4));

  // 4. fever の欄の中の欄がない指標は、一覧にあっても出さない（抜きの行も内訳も）。一覧がなくても出さない
  await restart({ run: ["fever3b"], behavior_metrics: { "fever-sanma": FEVER_LIST } });
  expect(await shownFever(page)).toEqual(FEVER_SHOWN.slice(4).filter((k) => !["nuki", "nuki_sub", "fever_rate"].includes(k)));
  await restart({ run: ["fever3b"] });
  expect(await shownFever(page)).not.toContain("nuki");

  // 5. fever の欄がない行（今の ② の behavior.jsonl）・behavior_fever.jsonl もない：立直の確率だけ、フィーバーの指標のタブは出ない・落ちない
  await restart({ run: ["fever2"], behavior_metrics: { "fever-sanma": FEVER_LIST } });
  expect(await shown(page)).toEqual(["riichi"]);
  await expect(page.locator('#pagetabs [data-page="fever"]')).toBeHidden();
  await page.goto(`http://127.0.0.1:${port}/?x=1&bgm=0&se=0&speed=100000&hold=100000&anim=0&page=fever&tip=100000`);
  await expect(page.locator("#behavior .bh-head")).toHaveText(/フィーバーの指標まだありません/, { timeout: 30_000 });

  // 6. ② の behavior_fever.jsonl：更新の番号が評価の行と合う（u50）なら評価の行に足し（立直の下の分け方も出る）、
  //    合わない（u40）行はフィーバーの行だけで推移に並ぶ（u40 → u50 の順。前回からは u40 との差）
  await restart({ run: ["fever2f"], behavior_metrics: { "fever-sanma": FEVER_LIST } });
  expect(await shown(page)).toEqual(FEVER_SHOWN.slice(0, 4));
  expect(await text("riichi_by_dama_han")).toBe("ダマで役なし 90%・1 翻（昇格して 10 翻）85%・2 翻以上 40%");
  expect(await shownFever(page)).toEqual(FEVER_SHOWN.slice(4));
  expect(await row("points_per_hora")).toEqual(["和了 1 回あたりの点（レーキの後）", "15.3点", "▲ +1.0点"]);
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
