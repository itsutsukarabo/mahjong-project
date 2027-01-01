// 牌譜の再生の位置を持つ（どの局の何番目のイベントか）。卓の状態（TableView）は WASM が作ったものを受け取るだけで、
// ここでは和了判定・点数計算・合法手の判定をしない（原則1）。注釈は (kyoku_idx, event_idx, seat) で突き合わせる（CLAUDE.md）。
import type { Annotation, Chips, KyokuSummary, ReplayMeta, TableView } from "@mj/log-types";
import { type DrawnUse, checkDrawnUses } from "./drawn";

export * from "./band";
export * from "./cues";
export * from "./drawn";
export * from "./effects";
export * from "./table-rules";
export * from "./game-controls";
export * from "./melds";
export * from "./names";
export * from "./predict";
export * from "./result-show";
export * from "./shout-phase";
export * from "./tile-notation";

/** 1局の卓の状態を返す（実際は Engine.kyokuStates） */
export type StatesLoader = (kyokuIdx: number) => Promise<TableView[]>;
/** 1局の北抜き・暗槓・加槓で、ツモった牌を使ったか（実際は Engine.drawnUses） */
export type UsesLoader = (kyokuIdx: number) => Promise<unknown[]>;

/**
 * 局を終える結果（和了・流局）の卓から見た、その局の祝儀（`kyoku_end` の卓の chips。祝儀のあるルールだけ、mj-log の view.rs）。
 * 結果の窓は和了・流局の行で出て、`kyoku_end` の行では同じ窓のまま閉じて進む（配信・牌譜の再生）ので、窓の卓には chips がない。
 * idx の卓に結果があり、その後が和了（同時のロンの 2 人目）と最後の `kyoku_end` だけの時だけ返す。フィーバーの局の途中の和了には返さない
 */
export function endChips(states: readonly TableView[], idx: number): Chips | null {
  const last = states[states.length - 1];
  if (!states[idx]?.result || !last || last.event_type !== "kyoku_end" || !last.chips) return null;
  for (let i = idx + 1; i < states.length - 1; i++) if (states[i]!.event_type !== "hora") return null;
  return last.chips;
}

export const annotationKey = (kyokuIdx: number, eventIdx: number, seat: number): string =>
  `${kyokuIdx}:${eventIdx}:${seat}`;

export class ReplayModel {
  readonly meta: ReplayMeta;
  private loader: StatesLoader;
  private usesLoader: UsesLoader | null;
  private cache = new Map<number, TableView[]>();
  private usesCache = new Map<number, Map<number, DrawnUse>>();
  private uses = new Map<number, DrawnUse>();
  private annots = new Map<string, Annotation>();
  /** meta.kyokus の何番目か */
  kyokuPos = 0;
  /** その局の何番目のイベントか（event_idx と同じ。読み込み時に確かめる） */
  eventIdx = 0;
  private states: TableView[] = [];

  private constructor(meta: ReplayMeta, loader: StatesLoader, usesLoader: UsesLoader | null) {
    this.meta = meta;
    this.loader = loader;
    this.usesLoader = usesLoader;
  }

  static async open(meta: ReplayMeta, loader: StatesLoader, usesLoader: UsesLoader | null = null): Promise<ReplayModel> {
    if (meta.kyokus.length === 0) throw new Error("the log has no kyoku");
    const m = new ReplayModel(meta, loader, usesLoader);
    await m.gotoKyoku(0);
    return m;
  }

  /** 注釈を読み込む。game_id が違う行・キーの重複は誤り */
  setAnnotations(list: Annotation[]): void {
    const map = new Map<string, Annotation>();
    for (const a of list) {
      if (a.game_id !== this.meta.game_id) {
        throw new Error(`annotation game_id ${a.game_id} differs from ${this.meta.game_id}`);
      }
      const k = annotationKey(a.kyoku_idx, a.event_idx, a.seat);
      if (map.has(k)) throw new Error(`duplicate annotation ${k}`);
      map.set(k, a);
    }
    this.annots = map;
  }

  get kyoku(): KyokuSummary {
    const k = this.meta.kyokus[this.kyokuPos];
    if (!k) throw new Error("no kyoku");
    return k;
  }

  get view(): TableView {
    const v = this.states[this.eventIdx];
    if (!v) throw new Error("no state");
    return v;
  }

  /** 今の結果の窓に出す、その局の祝儀（endChips。祝儀のないルール・局の途中の和了では null） */
  get endChips(): Chips | null {
    return endChips(this.states, this.eventIdx);
  }

  /** 1つ前のイベントの直後の卓（局の始めなら null）。アニメーションの差を取るのに使う */
  get previous(): TableView | null {
    return this.eventIdx > 0 ? (this.states[this.eventIdx - 1] ?? null) : null;
  }

  /** 読み込んだ注釈の全部（選び方の推定に使う） */
  get allAnnotations(): Annotation[] {
    return [...this.annots.values()];
  }

  /** 注釈のある位置（局の meta.kyokus の番号・event_idx・席）。他の席の判断へ移る目印に使う */
  annotationAt(kyokuIdx: number, eventIdx: number, seat: number): Annotation | undefined {
    return this.annots.get(annotationKey(kyokuIdx, eventIdx, seat));
  }

  /** この時点のイベントが北抜き・暗槓・加槓なら、ツモった牌を使ったか（読み込んでいなければ null） */
  get drawnUse(): DrawnUse | null {
    return this.uses.get(this.eventIdx) ?? null;
  }

  /**
   * 今の時点までに、ツモった牌でした暗槓：`席:副露の番号` → ツモった牌（表の 1 枚をツモった牌として見せる。REPLAY_UI §5.4）。
   * hidden の席はツモった牌を "?" にする（伏せた手牌の見せ方は公開版の牌譜と同じ情報だけを使う：REPLAY_UI §5.5）
   */
  ankanDrawn(hidden: (seat: number) => boolean = () => false): Record<string, string> {
    const out: Record<string, string> = {};
    for (const u of this.uses.values()) {
      if (u.kind !== "ankan" || u.used !== "drawn" || u.event_idx > this.eventIdx || u.meld_index === null) continue;
      out[`${u.actor}:${u.meld_index}`] = hidden(u.actor) ? "?" : u.tile;
    }
    return out;
  }

  get length(): number {
    return this.states.length;
  }

  get maxJunme(): number {
    return this.states.reduce((m, s) => Math.max(m, s.junme), 1);
  }

  /** この時点（このイベントの直後）の判断ポイントの注釈（席の順） */
  get annotations(): Annotation[] {
    const v = this.view;
    const out: Annotation[] = [];
    for (let s = 0; s < this.meta.num_players; s++) {
      const a = this.annots.get(annotationKey(v.kyoku_idx, v.event_idx, s));
      if (a) out.push(a);
    }
    return out;
  }

  get atStart(): boolean {
    return this.kyokuPos === 0 && this.eventIdx === 0;
  }

  get atEnd(): boolean {
    return this.kyokuPos === this.meta.kyokus.length - 1 && this.eventIdx === this.states.length - 1;
  }

  async gotoKyoku(pos: number, eventIdx = 0): Promise<void> {
    const k = this.meta.kyokus[pos];
    if (!k) throw new Error(`no kyoku at ${pos}`);
    let states = this.cache.get(k.kyoku_idx);
    if (!states) {
      states = await this.loader(k.kyoku_idx);
      states.forEach((s, i) => {
        if (s.kyoku_idx !== k.kyoku_idx || s.event_idx !== i) {
          throw new Error(`state ${i} of kyoku ${k.kyoku_idx} has key (${s.kyoku_idx}, ${s.event_idx})`);
        }
      });
      this.cache.set(k.kyoku_idx, states);
    }
    let uses = this.usesCache.get(k.kyoku_idx);
    if (!uses && this.usesLoader) {
      uses = new Map(checkDrawnUses(await this.usesLoader(k.kyoku_idx), states).map((u) => [u.event_idx, u]));
      this.usesCache.set(k.kyoku_idx, uses);
    }
    this.uses = uses ?? new Map();
    this.kyokuPos = pos;
    this.states = states;
    this.eventIdx = Math.max(0, Math.min(eventIdx < 0 ? states.length + eventIdx : eventIdx, states.length - 1));
  }

  /** 1手進む（局の終わりなら次の局の始め）。進めなければ false */
  async next(): Promise<boolean> {
    if (this.eventIdx < this.states.length - 1) {
      this.eventIdx++;
      return true;
    }
    if (this.kyokuPos < this.meta.kyokus.length - 1) {
      await this.gotoKyoku(this.kyokuPos + 1, 0);
      return true;
    }
    return false;
  }

  /** 1手戻る（局の始めなら前の局の終わり） */
  async prev(): Promise<boolean> {
    if (this.eventIdx > 0) {
      this.eventIdx--;
      return true;
    }
    if (this.kyokuPos > 0) {
      await this.gotoKyoku(this.kyokuPos - 1, -1);
      return true;
    }
    return false;
  }

  /** その巡目の最初のツモ（なければその巡目以降で最初の時点）へ */
  seekJunme(j: number): void {
    const i = this.states.findIndex((s) => s.junme >= j && s.event_type === "tsumo");
    this.eventIdx = i >= 0 ? i : this.states.length - 1;
  }
}
