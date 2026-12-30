// 和了のたびの結果の窓の待ち（GAME_PROTOCOL §5.8、GAME_UI §10.1.11）：時間を決めるのは局を進める側で、画面の秒数は見せるだけ。
// 1 人の対局の輪（game-loop.ts）と、人の席が複数の輪（table-loop.ts）で、同じ窓・同じ演出の長さ（待ち方だけが違う）
import { FEVER_WIN_WAIT, RESULT_WAIT, showInputOf, showMs as showMs_, type WaitOptions } from "@mj/table-model";
import type { GameMessage } from "./game-protocol";
import type { Clock } from "./pacing";

/** どの和了か（窓を出す `update` の最後の `hora` の番号。オンラインの卓は流局 `ryukyoku` も）。遅れて届いた「確認」が、次の和了を飛ばさないために使う */
export interface WinAt {
  kyoku_idx: number;
  event_idx: number;
}

/**
 * 窓の行（和了・流局）。祝儀のあるルールの局の最後の窓は、`update` が `kyoku_end` で終わるので、その 1 つ前（GAME_PROTOCOL §5.8 第30版、
 * オーナー 2026-12-30 の A1：窓にその局の祝儀を出すため、`kyoku_end` まで送ってから切る）
 */
export function resultLine(events: readonly Record<string, unknown>[]): Record<string, unknown> | undefined {
  const last = events.at(-1);
  return last?.type === "kyoku_end" ? events.at(-2) : last;
}

export function winAt(events: readonly Record<string, unknown>[]): WinAt {
  const e = resultLine(events);
  if (e?.type !== "hora" && e?.type !== "ryukyoku") throw new Error(`the wait of a win comes after ${String(e?.type)}`);
  return { kyoku_idx: Number(e.kyoku_idx), event_idx: Number(e.event_idx) };
}

/** until まで待つ（一時停止の間は数えない時計なら、止まっている間も待つ）。押されるか、輪が止まれば早く返る */
async function sleepUntil(end: number, pressed: () => boolean, done: Promise<void>, clock: Clock, alive: () => boolean): Promise<void> {
  while (!pressed() && alive() && clock.now() < end) {
    const g = clock.running?.() ?? null;
    if (g) await g;
    await Promise.race([done, clock.sleep(end - clock.now())]);
  }
}

// ---- 1 人の対局の結果の窓（オーナー 2026-12-19、GAME_FRIEND_FLOW §8 第4版）：オンラインと同じ窓・同じ演出の長さで、待ち方だけが違う ----

/** 1 人の対局の窓 1 つ：演出の長さと、演出の後に閉じるまでの長さ（null は OK まで待つ） */
export interface SoloWindow {
  showMs: number;
  closeMs: number | null;
}

/**
 * 窓の行（和了か流局）から、1 人の対局の窓の長さ。following は同時のロンの 1 人目か（windowOf と同じ）。gapMs は局が続く和了・同時のロンの
 * 1 人目の、演出の後の長さ（既定 2 秒：FEVER_WIN_WAIT・RESULT_WAIT と同じ）。anim: false は演出を 0 にする（テストだけ）
 * - 局を終える和了・流局：演出の後、OK まで待つ（上限なし）
 * - 局が続くフィーバーの和了・同時のロンの 1 人目：演出 ＋ gapMs で閉じる
 */
export function soloWindowOf(line: Readonly<Record<string, unknown>>, following: boolean, o: { gapMs?: number; anim?: boolean } = {}): SoloWindow {
  const showMs = showMs_(showInputOf(line), { anim: o.anim });
  const goesOn = following || line.continues === true;
  return { showMs, closeMs: goesOn ? (o.gapMs ?? (following ? RESULT_WAIT.gapMs : FEVER_WIN_WAIT.okMs)) : null };
}

/**
 * 1 人の対局の窓 1 つを待つ：始めに open なし（演出の間）、演出が終わったら open: true。OK（ok）が来たら、どこでもすぐ終わる。
 * 残りの秒は送らない（left はいつも null）
 */
export async function waitSoloWindow(at: WinAt, w: SoloWindow, ok: Promise<void>, clock: Clock, post: (m: GameMessage) => void, alive: () => boolean): Promise<void> {
  let pressed = false;
  const done = ok.then(() => void (pressed = true));
  const tell = (open: boolean) => post({ type: "win_wait", ...at, show_ms: w.showMs, ok: true, left: null, ...(open && { open: true }) });
  tell(false);
  await sleepUntil(clock.now() + w.showMs, () => pressed, done, clock, alive);
  if (pressed || !alive()) return;
  const g = clock.running?.() ?? null;
  if (g) await g;
  if (!alive()) return;
  tell(true);
  if (w.closeMs === null) await done;
  else await sleepUntil(clock.now() + w.closeMs, () => pressed, done, clock, alive);
}

// ---- オンラインの卓の結果の窓（友人戦の F2、GAME_FRIEND_FLOW ③-3・③-4、GAME_PROTOCOL §5.9） ----
// 長さの式は @mj/table-model の result-show.ts だけに置く（絵の render-2d の ResultShow も同じ時間割で演出する）。ここでは呼ぶだけ

/** 窓の待ちの決まり：③-3（OK のある窓・同時のロンの最後でない窓）と ③-4（フィーバー中の和了） */
export interface WindowWaits {
  result: WaitOptions;
  fever: WaitOptions;
  /** false なら演出を 0 にする（テストだけ。オンラインのサーバーは、いつも演出ありの長さで待つ。GAME_FRIEND_FLOW §7.2） */
  anim?: boolean;
}
export const WINDOW_WAITS: WindowWaits = { result: RESULT_WAIT, fever: FEVER_WIN_WAIT };

/** 窓 1 つ：演出の長さ・OK を付けるか・演出の後に数える長さ（OK のある窓は画面が自分から押すまで）・その後の余り（OK のある窓だけ） */
export interface WindowPlan {
  showMs: number;
  ok: boolean;
  countMs: number;
  spareMs: number;
}

/**
 * 窓の行（和了か流局）から、その窓の形と長さ。following は、同じ和了の組でこの後に続く和了があるか（同時のロンの 1 人目なら true）。
 * - 同時のロンの最後でない窓：OK なし、演出 ＋ gapMs（③-3）
 * - 局が続くフィーバーの和了（`continues: true`）：OK なし、演出 ＋ 2 秒（③-4）
 * - ほか（局を終える和了・流局）：OK あり、演出 ＋ 5 秒（画面が自分から押す）＋ 余り 7 秒（③-3）
 */
export function windowOf(line: Readonly<Record<string, unknown>>, following: boolean, waits: WindowWaits = WINDOW_WAITS): WindowPlan {
  const showMs = showMs_(showInputOf(line), { anim: waits.anim });
  const w = line.continues === true ? waits.fever : waits.result;
  if (following) return { showMs, ok: false, countMs: w.gapMs, spareMs: 0 };
  const ok = line.continues !== true;
  return { showMs, ok, countMs: w.okMs, spareMs: ok ? w.spareMs : 0 };
}

/**
 * オンラインの卓の窓 1 つを待つ。始めに left: null（演出の間）、演出の後に countMs の残りの秒を 1 秒ごと（同じ秒は 2 度送らない）。
 * OK のある窓は、0 の後も spareMs の間は ok（人の席の全員が押した）を待つ。全員が押せば、どこでもすぐ終わる。
 * 返すのは全員が押したか（OK のない窓は true。OK のある窓で、余りまで待っても全員がそろわなければ false）
 */
export async function waitWindow(at: WinAt, w: WindowPlan, ok: Promise<void>, clock: Clock, post: (m: GameMessage) => void, alive: () => boolean): Promise<boolean> {
  let pressed = false;
  const done = ok.then(() => void (pressed = true));
  const tell = (left: number | null) => post({ type: "win_wait", ...at, show_ms: w.showMs, ok: w.ok, left });
  const until = (end: number) => sleepUntil(end, () => pressed, done, clock, alive);
  tell(null);
  await until(clock.now() + w.showMs);
  if (pressed || !alive()) return true;
  const end = clock.now() + w.countMs;
  let sent: number | null = null;
  for (;;) {
    const g = clock.running?.() ?? null;
    if (g) await g;
    if (pressed || !alive()) return true;
    const rest = Math.max(0, end - clock.now());
    const left = Math.ceil(rest / 1000);
    if (left !== sent) tell(left);
    sent = left;
    if (left === 0) break;
    await Promise.race([done, clock.sleep(rest - (left - 1) * 1000)]);
  }
  if (!w.ok) return true;
  await until(clock.now() + w.spareMs);
  return pressed || !alive();
}
