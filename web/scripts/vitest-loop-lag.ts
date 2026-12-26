// vitest の setup：テストごとに、worker の event loop が一番長く止まった時間を測る（オーナー 2026-12-26。GAME_UI §8.5 S1-0e）。
// 長く止まると、vitest の worker が連絡（onTaskUpdate など）の答えを読めず、60 秒（birpc の既定）を越えた時に、テストが通っていても
// 「Timeout calling "onTaskUpdate"」で vitest が失敗で終わる（2026-12-26 の slots.test.ts・wasm-sources.test.ts）。
// - 測り方：20 ms ごとの計りを回し、計りと計りの間が一番開いた所。計りは読み込んだ時の本物の setTimeout と performance.now を使う
//   （vi.useFakeTimers の偽の時計に替わっても測れる）。テストの終わりには、最後の計りから今までも足す（同期のまま終わるテストの塊も入る）
// - 出すもの：ファイルごとの最大（どのテストか）を、ファイルの終わりに 1 行。MJ_LOOP_LAG_ONLY があれば、パスにその文字を含むファイルだけ
// - 落とす線：MJ_LOOP_LAG_FAIL=1 の時だけ（手元で確かめる時）。CI で落とすのは、今の線を越える 5 本を直してから（GAME_UI §8.5 S1-0e の (1)）。
//   それまでは CI でも記録に出すだけ（仮。次の 1 回の push まで）。手元の push の検査は重い中で回るので、手元ではずっと記録に出すだけ
import { afterAll, afterEach, beforeEach } from "vitest";

/** 落とす線（ms）。vitest の 60 秒 ÷ 重い時の計算の伸び 6 倍（slots.test.ts の 14 → 83 秒）÷ 余裕 5 倍（GAME_UI §8.5 S1-0e） */
export const LOOP_LAG_LIMIT_MS = 2_000;
const TICK_MS = 20;

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const now = performance.now.bind(performance);
const only = process.env.MJ_LOOP_LAG_ONLY;
// 仮（オーナー 2026-12-26 の (2)）：CI でも落とさない。(1) が済んだら `process.env.CI === "true" ||` を戻す
const enforce = process.env.MJ_LOOP_LAG_FAIL === "1";

let last = now();
let worst = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const tick = () => {
  const t = now();
  worst = Math.max(worst, t - last - TICK_MS);
  last = t;
  timer = realSetTimeout(tick, TICK_MS);
  timer.unref?.();
};
tick();

let file = "";
let top = { ms: 0, name: "" };
const watched = () => only === undefined || file.replaceAll("\\", "/").includes(only);

beforeEach((ctx) => {
  file = ctx.task.file?.filepath ?? "";
  // テストの前の止まり（beforeAll・前のテストの後の片付け）は、そのファイルの「テストの外」に数える
  const before = Math.max(worst, now() - last - TICK_MS);
  if (before > top.ms) top = { ms: before, name: "（テストの外：beforeAll など）" };
  worst = 0;
});

afterEach((ctx) => {
  const ms = Math.max(worst, now() - last - TICK_MS);
  worst = 0;
  if (ms > top.ms) top = { ms, name: ctx.task.name };
  if (enforce && watched() && ms > LOOP_LAG_LIMIT_MS) {
    throw new Error(`event loop が ${Math.round(ms)} ms 止まった（線 ${LOOP_LAG_LIMIT_MS} ms、GAME_UI §8.5 S1-0e）。長く回すときは、間で event loop に手を戻す（await new Promise((r) => setImmediate(r))）`);
  }
});

afterAll(() => {
  if (timer) realClearTimeout(timer);
  if (watched() && file) console.log(`loop-lag: ${file.replaceAll("\\", "/").split("/web/").at(-1)} 最大 ${Math.round(top.ms)} ms（${top.name}）${enforce ? ` 線 ${LOOP_LAG_LIMIT_MS} ms` : ""}`);
});
