// 和了のたびの結果の窓の待ち（GAME_PROTOCOL §5.8、GAME_UI §10.1.11）：時間を決めるのは局を進める側で、画面の秒数は見せるだけ。
// 1 人の対局の輪（game-loop.ts）と、人の席が複数の輪（table-loop.ts）で同じ決まり
import type { GameMessage } from "./game-protocol";
import type { Clock } from "./pacing";

/** どの和了か（窓を出す `update` の最後の `hora` の番号）。遅れて届いた「確認」が、次の和了を飛ばさないために使う */
export interface WinAt {
  kyoku_idx: number;
  event_idx: number;
}

export function winAt(events: readonly Record<string, unknown>[]): WinAt {
  const e = events.at(-1);
  if (e?.type !== "hora") throw new Error(`the wait of a win comes after ${String(e?.type)}`);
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
