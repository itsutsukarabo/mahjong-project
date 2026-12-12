// 相手の行動を見せるまでの待ち（GAME_PROTOCOL §5.1、GAME_UI §9.6・§9.7）。長さは一様な乱数で、相手に選択肢があったかとは無関係。
// 乱数は牌山の種とも抽選の相手の乱数とも別（既定は crypto.getRandomValues）。待ちは送る時刻だけを変え、行動・牌譜は変えない。

/** 待ちの種類（エンジンの GameSession.send_plan の wait）：discard = 打牌の後、turn = 相手の手番（ツモ・ポンの後） */
export type WaitKind = "discard" | "turn";

/** 待ちの長さの範囲 [最短, 最長]（ms） */
export interface Pacing {
  afterDiscard: [number, number];
  turn: [number, number];
}

/** 決定（2026-12-12、GAME_UI §9.7）：打牌の後 0.4〜1.0 秒、相手の手番 0.3〜0.7 秒 */
export const DEFAULT_PACING: Pacing = { afterDiscard: [400, 1000], turn: [300, 700] };
/** 待ちなし（テスト用） */
export const NO_PACING: Pacing = { afterDiscard: [0, 0], turn: [0, 0] };

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const realClock: Clock = {
  now: () => performance.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/** 0 以上 1 未満の乱数（待ちの長さにだけ使う） */
export function cryptoRandom(): number {
  const b = new Uint32Array(1);
  crypto.getRandomValues(b);
  return b[0]! / 2 ** 32;
}

/** 待ちの記録。late：相手の判断（推論）が待ちより長くかかった回数（このときだけ、待ちの長さから相手の判断があったことが分かりうる） */
export interface PacingStats {
  waits: number;
  late: number;
  late_max_ms: number;
}

/** 送った時刻から測った待ち。相手の推論はこの間に済ませるので、待ちに足されない */
export class Pacer {
  readonly stats: PacingStats = { waits: 0, late: 0, late_max_ms: 0 };
  /** 次に送ってよい時刻（待ちがなければ null） */
  private due: number | null = null;

  constructor(
    private readonly pacing: Pacing,
    private readonly clock: Clock = realClock,
    private readonly random: () => number = cryptoRandom,
  ) {}

  /** 送った直後に呼ぶ：ここから次の待ちを測る */
  sent(kind: WaitKind | null): void {
    if (kind === null) {
      this.due = null;
      return;
    }
    const [lo, hi] = kind === "discard" ? this.pacing.afterDiscard : this.pacing.turn;
    const ms = lo + (hi - lo) * this.random();
    this.due = ms > 0 ? this.clock.now() + ms : null;
    if (ms > 0) this.stats.waits++;
  }

  /** 次を送る前に呼ぶ：残りを待つ。過ぎていればすぐ戻る（人が考えていたとき。byHuman なら遅れに数えない） */
  async wait(byHuman: boolean): Promise<void> {
    if (this.due === null) return;
    const rest = this.due - this.clock.now();
    this.due = null;
    if (rest > 0) await this.clock.sleep(rest);
    else if (!byHuman && rest < 0) {
      this.stats.late++;
      this.stats.late_max_ms = Math.max(this.stats.late_max_ms, -rest);
    }
  }
}
