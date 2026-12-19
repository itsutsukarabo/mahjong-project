// 新①・新② の段の名前と門の結果（CURRICULUM_V2 §9.3・§9.4、STREAM_UI §3.4。オーナー 2026-12-19）。新①の記録はまだないので、手で作った記録で確かめる。
// ・段の名前：stage_name があればそれ（新①）、なければ今の stageLabel(stage)（旧の実験の形は stream.spec.ts・multirun.spec.ts のまま）
// ・評価の欄：gate のある行は「前の最良（uX）との和了率の差 +1.9pt［+0.4, +3.4］ → 勝った・最良を置き換えた」。勝てなかった時の回数は
//   curriculum.jsonl の同じ更新の行の no_win_streak（画面で数えない）。段の始め（前の最良がない）はそう書く
// ・学習の出来事：門で勝った行は「門を通った：uX が前の最良 uY に勝った」
// ・新② は報酬（reward_1b）を小数 3 桁で。段の名前が変わった所を「段が 新② に切り替わった」
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixture";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const NL = String.fromCharCode(10);
const T0 = 1795860000;
const u7 = (u: number) => `u${String(u).padStart(7, "0")}`;
const line = (o: unknown) => `${JSON.stringify(o)}${NL}`;

const statsRow = (u: number, stage: string, stage_name: string) =>
  line({ update: u, time: T0 + u * 10, elapsed: u * 60, stage, stage_name, totals: { kyokus: u * 1000 }, play: { latest: { hora_rate: 0.2 } } });
/** 評価の相手との結果（RuleBot との対局は今までどおり記録される。§9.4） */
const vs = (hora: number, reward: number) => ({
  metrics: {
    hora_rate: { a: 0.25, b: 0.25 - hora, diff: hora, ci95: [hora - 0.015, hora + 0.015] },
    reward_1b: { a: 0.1, b: 0.1 - reward, diff: reward, ci95: [reward - 0.01, reward + 0.01] },
    avg_rank: { a: 2, b: 2, diff: 0, ci95: [-0.1, 0.1] },
  },
  counts: { a: { hora: 100, hora_points: 700000 }, b: { hora: 100, hora_points: 700000 } },
});
/** gate のある eval.jsonl の行（evaluate.gate_of の形）。best が null は段の始め */
function evalRow(u: number, best: number | null, gate: { metric: string; diff: number | null; ci95: [number, number] | null; won: boolean }, stage_name: string) {
  const results: Record<string, unknown> = { rulebot: vs(0.05, 0.02) };
  if (best !== null) results[u7(best)] = vs(gate.diff ?? 0, gate.diff ?? 0);
  return line({
    update: u, candidate: u7(u), time: T0 + u * 10 + 60, walls: 2000, mode: "sample",
    best_before: best === null ? null : u7(best), became_best: gate.won,
    gate: { kind: "vs_past_best", metric: gate.metric, best: best === null ? null : u7(best), diff: gate.diff, ci95: gate.ci95, won: gate.won },
    stage_name, results, results_by_mode: {},
  });
}
const curRow = (u: number, stage: string, streak: number, minDone: boolean, reached: boolean, stage_name: string) =>
  line({ update: u, stage, target: { "1a": "1b", "1b": "2" }[stage], reached, conditions: { no_win_streak: streak, min_updates_done: minDone, gate_streak_needed: 3 }, time: T0 + u * 10 + 61, stage_name });

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-gate-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-gate-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "n1" }));
  writeFileSync(join(run, "stats.jsonl"), [0, 25, 50, 75].map((u) => statsRow(u, "1a", "新①")).join(""));
  // u0 は段の始め（前の最良なし）、u25 は u0 に勝った、u50・u75 は u25 に勝てなかった（no_win_streak 1・2）
  writeFileSync(
    join(run, "eval.jsonl"),
    evalRow(0, null, { metric: "hora_rate", diff: null, ci95: null, won: true }, "新①") +
      evalRow(25, 0, { metric: "hora_rate", diff: 0.019, ci95: [0.004, 0.034], won: true }, "新①") +
      evalRow(50, 25, { metric: "hora_rate", diff: 0.003, ci95: [-0.009, 0.015], won: false }, "新①") +
      evalRow(75, 25, { metric: "hora_rate", diff: -0.004, ci95: [-0.016, 0.008], won: false }, "新①"),
  );
  writeFileSync(join(run, "curriculum.jsonl"), [curRow(0, "1a", 0, false, false, "新①"), curRow(25, "1a", 0, false, false, "新①"), curRow(50, "1a", 1, false, false, "新①"), curRow(75, "1a", 2, false, false, "新①")].join(""));
  const port = testPort(6590, info.workerIndex);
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

test("new stages: the stage name from stage_name, the gate against the past best, and its streak read from curriculum.jsonl", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${base}/?anim=0&bgm=0&se=0`);
  await expect(page.locator("body")).toHaveAttribute("data-stats", "4");
  // 段の名前：stage_name（stage の "1a" から作る「①-a」ではない）
  await expect(page.locator("#stageBadge")).toHaveText("新①");
  // 勝てなかった：回数は curriculum.jsonl の u75 の行の no_win_streak（2）。最短の更新がまだ済んでいない
  const gate = page.locator("#eval [data-part=gate]");
  await expect(gate).toHaveText("前の最良（u25）との和了率の差 -0.4pt［-1.6, +0.8］ → 勝てなかった（3 回続けて勝てなければ次の段へ。最短の更新数まではこの段を続ける。今 2 回目）");
  // RuleBot との結果は今までどおり表に出る（門には使わない）
  await expect(page.locator("#eval table")).toContainText("ボット");
  // 次の段の名前は target（"1b"）から作らない（①-b は旧の名前で、新②と食い違う）
  await expect(page.locator("#sCurriculum")).toHaveText("まだ→ 次の段");
  // 学習の出来事：門で勝った u25 と、段の始めの u0
  const items = page.locator("[data-part=happening]");
  await expect(items.filter({ hasText: "門を通った：u25 が前の最良 u0 に勝った" })).toHaveCount(1);
  await expect(items.filter({ hasText: "段の始めのモデル u0 を最良にした" })).toHaveCount(1);
  await expect(items.filter({ hasText: "最良のモデルが" })).toHaveCount(0);

  // 評価の行が先に書かれ、curriculum.jsonl の同じ更新の行がまだ：回数は出さない（前の行の回数を今の評価の回数として出さない）
  appendFileSync(join(run, "stats.jsonl"), statsRow(100, "1a", "新①"));
  appendFileSync(join(run, "eval.jsonl"), evalRow(100, 25, { metric: "hora_rate", diff: 0.001, ci95: [-0.011, 0.013], won: false }, "新①"));
  await expect(gate).toHaveText("前の最良（u25）との和了率の差 +0.1pt［-1.1, +1.3］ → 勝てなかった");
  appendFileSync(join(run, "curriculum.jsonl"), curRow(100, "1a", 3, true, true, "新①"));
  await expect(gate).toHaveText("前の最良（u25）との和了率の差 +0.1pt［-1.1, +1.3］ → 勝てなかった（3 回続けて勝てなければ次の段へ。今 3 回目）");
  await expect(page.locator("#sCurriculum")).toHaveText("達した→ 次の段");
  await expect(items.filter({ hasText: "次の段へ進む目安に達した" })).toHaveCount(1);

  // 新②（同じ実験に続けて書いた形）：報酬は小数 3 桁、勝った行は「勝った・最良を置き換えた」
  appendFileSync(join(run, "stats.jsonl"), statsRow(125, "1b", "新②"));
  appendFileSync(join(run, "eval.jsonl"), evalRow(125, 100, { metric: "reward_1b", diff: 0.012, ci95: [0.001, 0.023], won: true }, "新②"));
  appendFileSync(join(run, "curriculum.jsonl"), curRow(125, "1b", 0, false, false, "新②"));
  await expect(page.locator("#stageBadge")).toHaveText("新②");
  await expect(gate).toHaveText("前の最良（u100）との報酬の差 +0.012［+0.001, +0.023］ → 勝った・最良を置き換えた");
  await expect(items.filter({ hasText: "段が 新② に切り替わった" })).toHaveCount(1);
  await expect(items.filter({ hasText: "門を通った：u125 が前の最良 u100 に勝った" })).toHaveCount(1);
  expect(errors).toEqual([]);
});
