// 結果の窓の演出（GAME_FRIEND_FLOW §7.1・§7.2、対戦の窓）：裏ドラを 1 枚ずつ返し、アリスを 1 枚ずつ見せ、最後に点を出す。
// 時間割は @mj/table-model の showSteps（対戦のサーバーが待ちを出す式と同じ）をそのまま使う。窓は作り直さずに showStage で形を替える。
// 使い方は AliceFlip と同じ：描く前に before() の値を resultStage に渡し、描いた後に after() を呼ぶ。配信・牌譜再生は使わない（AliceFlip のまま）
import type { TableView } from "@mj/log-types";
import { type ResultStage, type ShowStep, showInputOf, showSteps } from "@mj/table-model";
import { FEVER_FIELDS, horasUpTo } from "./fever-win";

/** 描いてある窓（resultStage を渡して描いたもの）を stage の形にする。窓は作り直さない */
export function showStage(root: ParentNode, stage: ResultStage): void {
  const box = root.querySelector<HTMLElement>("[data-part=result][data-stage]");
  if (!box) return;
  const last = box.querySelector<HTMLElement>(".result-hora:last-of-type");
  if (last) {
    const ura = [...last.querySelectorAll<HTMLElement>(".ura-cell")];
    ura.forEach((c, i) => (c.dataset.shown = i < stage.ura ? "1" : "0"));
    const lit = last.querySelector<HTMLElement>(".dora-ura");
    if (lit) lit.dataset.lit = stage.ura >= ura.length ? "1" : "0";
    last.querySelectorAll<HTMLElement>(".alice-cell").forEach((c, i) => (c.dataset.shown = i < stage.alice ? "1" : "0"));
  }
  if (box.dataset.kind === "hora") box.dataset.alice = stage.done ? "done" : "flipping";
}

/** 窓の鍵：局・この局の何回目の和了か・和了の数・流局・何人目の和了を全部出すか */
const keyOf = (v: Pick<TableView, "result" | "kyoku_idx" | "horas_in_kyoku">, hora: number | undefined): string | null =>
  v.result ? `${v.kyoku_idx}:${v.horas_in_kyoku?.length ?? ""}:${v.result.horas.length}:${v.result.ryukyoku ? 1 : 0}:${hora ?? ""}` : null;

/**
 * 窓の演出の進み。同じ窓を描き直しても演出は続き、ほかの窓・窓のない局面へ移ったら止める。
 * 演出を切っている時（play が false）は、最初から最後の形（全部見せて点まで）
 */
export class ResultShow {
  private key: string | null = null;
  private steps: ShowStep[] = [];
  private stage: ResultStage | undefined;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private started = false;

  /** onDone：演出が終わった時（最後の形になった時）に 1 回呼ぶ。演出なしの窓は after() の中で呼ぶ */
  constructor(private readonly onDone?: () => void) {}

  /**
   * visible：窓を出すか。play：この窓を演出するか（演出を切っている・飛んだ時は false）。hora：resultHora と同じ（何人目の和了の窓か）。
   * 返す値を resultStage に渡す（窓を出さない時は undefined）
   */
  before(view: Pick<TableView, "result" | "kyoku_idx" | "horas_in_kyoku">, visible: boolean, play: boolean, hora?: number): ResultStage | undefined {
    const key = visible ? keyOf(view, hora) : null;
    if (key !== this.key) {
      this.cancel();
      this.key = key;
      if (key !== null) {
        const r = view.result!;
        const h = r.horas.length > 0 ? horasUpTo(r.horas, hora).at(-1) : undefined;
        const input = h ? showInputOf(h as unknown as Record<string, unknown>, FEVER_FIELDS.aliceFlipped) : null;
        this.steps = showSteps(input, { anim: play });
        this.stage = this.steps[0]!.stage;
      }
    }
    return this.stage;
  }

  /** 描いた後に呼ぶ：まだ始めていなければ、時間割どおりに形を替え始める */
  after(root: ParentNode): void {
    if (this.key === null || this.started) return;
    this.started = true;
    const rest = this.steps.slice(1);
    if (rest.length === 0) return void this.onDone?.();
    for (const s of rest)
      this.timers.push(
        setTimeout(() => {
          this.stage = s.stage;
          showStage(root, s.stage);
          if (s.stage.done) this.onDone?.();
        }, s.at),
      );
  }

  /** 演出の途中か */
  get playing(): boolean {
    return this.started && this.stage !== undefined && !this.stage.done;
  }

  private cancel(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    this.started = false;
    this.stage = undefined;
    this.steps = [];
  }
}
