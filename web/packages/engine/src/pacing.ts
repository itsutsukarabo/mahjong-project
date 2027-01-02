// 相手の行動を見せるまでの待ち（GAME_PROTOCOL §5.1、GAME_UI §9.6・§9.7）。長さは一様な乱数で、相手に選択肢があったかとは無関係。
// 乱数は牌山の種とも抽選の相手の乱数とも別（既定は crypto.getRandomValues）。待ちは送る時刻だけを変え、行動・牌譜は変えない。
// 送った行に発声（ポン・チー・カン・抜き・立直など）があれば、その演出フェーズ（@mj/table-model の SHOUT_PHASE_MS）が終わるまでは次を送らない
// （待ちは乱数の長さと演出の長さの長い方。オーナー 2027-01-02 15:35 の頼みの 2。演出の長さは表だけに置き、ここに数を書かない）。
// 演出の待ちは送る時刻だけで、持ち時間（shown から数える）・申し出の受け付けには混ぜない
import { rowPhaseMs, SHOUT_PHASE_MS, type ShoutKind } from "@mj/table-model";

/** 待ちの種類（エンジンの GameSession.send_plan の wait）：discard = 打牌の後、turn = 相手の手番（ツモ・ポンの後）、
 * replacement = 人の抜き・暗槓・加槓の後（嶺上のツモか相手のロンまで）、win = 和了・流局の後（結果の窓。win-wait.ts が待つ） */
export type WaitKind = "discard" | "turn" | "replacement" | "win";

/** 待ちの長さの範囲 [最短, 最長]（ms） */
export interface Pacing {
  afterDiscard: [number, number];
  turn: [number, number];
  /** ほかの 2 つと違い、決まった長さ（最短 ＝ 最長）：相手がロンできたかが、考えた時間から分からないようにするだけの間 */
  replacement: [number, number];
  /**
   * 結果の窓（GAME_PROTOCOL §5.8）。省くか 0 なら待たず、画面も窓を出さない（テスト用）。1 人の対局では、局が続く和了と同時のロンの
   * 1 人目の、演出の後の長さ（局を終える窓は OK まで待つ）。人の席が複数の卓では、窓を出すかだけを見る（長さは win-wait.ts の式）
   */
  win?: number;
  /** false なら窓の演出を 0 にする（テストだけ。1 人の対局の既定は演出あり：GAME_FRIEND_FLOW §7.2）。送った行の演出の待ちも 0 */
  anim?: boolean;
  /** 送った行の演出の待ちの表（省けば @mj/table-model の SHOUT_PHASE_MS。false なら待たない：NO_PACING。テストで替える） */
  shout?: Readonly<Partial<Record<ShoutKind, number>>> | false;
}

/** 局が続くフィーバーの和了の窓の、演出の後の長さ（オーナーの決定 2026-12-17・2026-12-19。FEVER_WIN_WAIT と同じ） */
export const WIN_MS = 2000;

/** 人の抜き・暗槓・加槓の後の間（GAME_PROTOCOL §5.1、2026-12-13 オーナー）。決め方と実測は §5.1 */
export const REPLACEMENT_MS = 250;
/** 決定（2026-12-12、GAME_UI §9.7）：打牌の後 0.4〜1.0 秒、相手の手番 0.3〜0.7 秒。結果の窓は和了・流局のたび（2026-12-19。GAME_UI §10.1.11） */
export const DEFAULT_PACING: Pacing = { afterDiscard: [400, 1000], turn: [300, 700], replacement: [REPLACEMENT_MS, REPLACEMENT_MS], win: WIN_MS };
/** 待ちなし（テスト用） */
export const NO_PACING: Pacing = { afterDiscard: [0, 0], turn: [0, 0], replacement: [0, 0], shout: false };

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
  /** 一時停止のある時計だけ：止めていれば戻した時に解ける Promise、動いていれば null（待たずに続ける。順を変えない） */
  running?(): Promise<void> | null;
  /** 一時停止のある時計だけ：今までに止めていた長さ（下の時計の ms） */
  pausedMs?(): number;
}

/**
 * 一時停止できる時計（GAME_UI §9.16-8・§9.21）。止めている間は now() が進まず、sleep も止まる（戻すと残りから続く）。
 * 局を進める輪は時刻をこれで測るので、止めると打牌の後の待ち・相手の手番・持ち時間・数え始めの上限が全部止まる
 */
export class PausableClock implements Clock {
  private pausedAt: number | null = null;
  private total = 0;
  private waiters: (() => void)[] = [];
  constructor(private readonly base: Clock = realClock) {}
  get paused(): boolean {
    return this.pausedAt !== null;
  }
  now(): number {
    const b = this.base.now();
    return b - this.total - (this.pausedAt === null ? 0 : b - this.pausedAt);
  }
  pausedMs(): number {
    return this.total + (this.pausedAt === null ? 0 : this.base.now() - this.pausedAt);
  }
  pause(): void {
    if (this.pausedAt === null) this.pausedAt = this.base.now();
  }
  resume(): void {
    if (this.pausedAt === null) return;
    this.total += this.base.now() - this.pausedAt;
    this.pausedAt = null;
    for (const f of this.waiters.splice(0)) f();
  }
  running(): Promise<void> | null {
    return this.pausedAt === null ? null : new Promise((r) => this.waiters.push(r));
  }
  async sleep(ms: number): Promise<void> {
    const target = this.now() + Math.max(0, ms);
    for (;;) {
      const g = this.running();
      if (g) await g;
      const rest = target - this.now();
      if (rest <= 0) return;
      const before = this.pausedMs();
      await this.base.sleep(rest);
      // 眠っている間に止めなかったら、下の時計のとおりに起きる（早く起きた分を眠り直さない。数えは 0.1 秒の切り捨てで吸う）
      if (this.pausedAt === null && this.pausedMs() === before) return;
    }
  }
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
    readonly pacing: Pacing,
    private readonly clock: Clock = realClock,
    private readonly random: () => number = cryptoRandom,
  ) {}

  /** 送った行の演出フェーズの長さ（ms）：行ごとの表の長さの一番長いもの。表のない種類・anim: false・shout: false は 0 */
  phaseOf(rows: readonly Readonly<Record<string, unknown>>[]): number {
    const table = this.pacing.shout;
    if (table === false || this.pacing.anim === false) return 0;
    return rows.reduce((m, r) => Math.max(m, rowPhaseMs(r, table ?? SHOUT_PHASE_MS)), 0);
  }

  /** 送った直後に呼ぶ：ここから次の待ちを測る。rows は今送った行（発声の演出の間は次を送らない） */
  sent(kind: WaitKind | null, rows: readonly Readonly<Record<string, unknown>>[] = []): void {
    // 和了の後は win-wait.ts が待ち終えている
    if (kind === null || kind === "win") {
      this.due = null;
      return;
    }
    const [lo, hi] = kind === "discard" ? this.pacing.afterDiscard : kind === "turn" ? this.pacing.turn : this.pacing.replacement;
    // 乱数は演出の長さによらずいつも 1 つ引く（引く数を変えると、後の待ちの長さが変わる）
    const ms = Math.max(lo + (hi - lo) * this.random(), this.phaseOf(rows));
    this.due = ms > 0 ? this.clock.now() + ms : null;
    if (ms > 0) this.stats.waits++;
  }

  /** 待ちの残り（ms。過ぎていれば負の数、待ちがなければ null） */
  left(): number | null {
    return this.due === null ? null : this.due - this.clock.now();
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
