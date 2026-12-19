// 和了のたびの結果の窓の待ち（GAME_PROTOCOL §5.8、GAME_UI §10.1.11）：時間を決めるのは局を進める側で、画面の秒数は見せるだけ。
// 1 人の対局の輪（game-loop.ts）と、人の席が複数の輪（table-loop.ts）で同じ決まり
import { FEVER_WIN_WAIT, RESULT_WAIT, showInputOf, showMs as showMs_, type WaitOptions } from "@mj/table-model";
import type { GameMessage } from "./game-protocol";
import type { Clock } from "./pacing";

/** どの和了か（窓を出す `update` の最後の `hora` の番号。オンラインの卓は流局 `ryukyoku` も）。遅れて届いた「確認」が、次の和了を飛ばさないために使う */
export interface WinAt {
  kyoku_idx: number;
  event_idx: number;
}

export function winAt(events: readonly Record<string, unknown>[]): WinAt {
  const e = events.at(-1);
  if (e?.type !== "hora" && e?.type !== "ryukyoku") throw new Error(`the wait of a win comes after ${String(e?.type)}`);
  return { kyoku_idx: Number(e.kyoku_idx), event_idx: Number(e.event_idx) };
}

/**
 * 全員が「確認」を押す（ok）か、ms が過ぎるまで待つ。残りの秒数（切り上げ）を始めと減るたびに送り、終わったら 0 を 1 度だけ送る
 * （時計は少し早く起こすことがある：PausableClock。そのときに同じ秒を 2 度送らない）。
 * だれが・何人押したかは、ここにも来ない
 */
export async function waitWin(at: WinAt, ms: number, ok: Promise<void>, clock: Clock, post: (m: GameMessage) => void, alive: () => boolean): Promise<void> {
  const end = clock.now() + ms;
  let pressed = false;
  let sent: number | null = null;
  const done = ok.then(() => void (pressed = true));
  for (;;) {
    // 一時停止の間は送らない
    const g = clock.running?.() ?? null;
    if (g) await g;
    if (!alive()) return;
    const rest = pressed ? 0 : Math.max(0, end - clock.now());
    const left = Math.ceil(rest / 1000);
    if (left !== sent) post({ type: "win_wait", ...at, left });
    sent = left;
    if (left === 0) return;
    await Promise.race([done, clock.sleep(rest - (left - 1) * 1000)]);
  }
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
  /** until まで待つ（一時停止の間は数えない時計なら、止まっている間も待つ）。全員が押すか、輪が止まれば早く返る */
  const until = async (end: number): Promise<void> => {
    while (!pressed && alive() && clock.now() < end) {
      const g = clock.running?.() ?? null;
      if (g) await g;
      await Promise.race([done, clock.sleep(end - clock.now())]);
    }
  };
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
