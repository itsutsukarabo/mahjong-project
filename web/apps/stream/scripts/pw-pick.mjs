// 手元で Playwright の一部だけを回す時の引数（web/apps/replay の playwright.config.ts から回す。STREAM_UI §9）。
//   node ../stream/scripts/pw-pick.mjs no-game   … 対戦（tests/game*.spec.ts）を除く牌譜再生と配信画面の全部
// 1 行に 1 つ、引数を出す（ファイルの名前と --no-deps）。使い方：cd web/apps/replay && npx playwright test $(node ../stream/scripts/pw-pick.mjs no-game) --workers 3
// なぜ --no-deps と perf を除くか（2026-12-31 22:20 の件）：配信画面の重さのテスト（stream-perf、tests/perf.spec.ts）は pc・phone の
// project に dependencies でつながっていて、Playwright はファイルの絞り込みを dependencies の project には当てない。
// perf.spec.ts を引数に入れると pc・phone の全部（対戦の game*.spec.ts も）が回る（e2e-p5 で 682 本が余計に回った）。
// 重さのテストは一人で回すものなので、ここでは入れない（回す時は project の名前 stream-perf で別に）
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const replayTests = join(here, "..", "..", "replay", "tests");
const streamTests = join(here, "..", "tests");
const specs = (dir) => readdirSync(dir).filter((f) => f.endsWith(".spec.ts")).sort();

/** @param {string} mode */
export function pick(mode) {
  if (mode !== "no-game") throw new Error(`知らない形：${mode}（no-game だけ）`);
  return [
    ...specs(replayTests).filter((f) => !f.startsWith("game")).map((f) => `tests/${f}`),
    ...specs(streamTests).filter((f) => f !== "perf.spec.ts").map((f) => `../stream/tests/${f}`),
    "--no-deps",
  ];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  for (const a of pick(process.argv[2] ?? "")) console.log(a);
}
