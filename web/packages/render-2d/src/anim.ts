// アニメーション（docs/spec/REPLAY_UI.md §5）：描き直す前の牌の位置（data-key ごとの画面上の矩形）を取っておき、
// 描き直した後の同じ牌を、前の位置から今の位置へ動かす（FLIP）。どの牌が動いたかは table-model の cuesBetween
// （前後の卓の状態の差）が決める。ルールの判断はしない。Web Animations API だけを使い、毎フレームの JS を書かない。
import { type Cues, placeKey } from "@mj/table-model";
import { SHOUT_JA } from "./labels";

export type Rects = Map<string, DOMRect>;

/** 描き直す前に、data-key の付いた要素の画面上の矩形を取る */
export function captureRects(root: HTMLElement): Rects {
  const out: Rects = new Map();
  for (const e of root.querySelectorAll<HTMLElement>("[data-key]")) out.set(e.dataset.key!, e.getBoundingClientRect());
  return out;
}

/** 要素の局所座標の回転（祖先の data-rot。回転した帯・河の中の牌） */
function rotationOf(e: HTMLElement): number {
  const r = e.closest<HTMLElement>("[data-rot]");
  return r ? Number(r.dataset.rot) : 0;
}

export interface PlayOptions {
  /** 牌が動く時間（ms） */
  duration: number;
}

/** 手がかりどおりに動かす。動かしたアニメーションの数を返す（テスト・計測用） */
export function playCues(root: HTMLElement, before: Rects, cues: Cues, opts: PlayOptions): number {
  let count = 0;
  const d = Math.max(40, opts.duration);
  for (const mv of cues.moves) {
    const from = before.get(placeKey(mv.from));
    const target = root.querySelector<HTMLElement>(`[data-key="${placeKey(mv.to)}"]`);
    if (!from || !target) continue;
    const to = target.getBoundingClientRect();
    if (to.width === 0 || to.height === 0) continue;
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    // 画面の向きの差を、要素の局所座標（回転した帯・河の中）に直す
    const t = (-rotationOf(target) * Math.PI) / 180;
    const lx = dx * Math.cos(t) - dy * Math.sin(t);
    const ly = dx * Math.sin(t) + dy * Math.cos(t);
    const s = Math.sqrt((from.width * from.height) / (to.width * to.height));
    // 動く間だけ上に重ねる。z-index はキーフレームに入れない（transform だけのアニメーションは合成のスレッドで動き、
    // 画面の処理が重いときもカクつかない。z-index を入れると毎コマ画面の処理で動かすことになる）
    target.style.zIndex = "5";
    const a = target.animate(
      [{ transform: `translate(${lx.toFixed(1)}px, ${ly.toFixed(1)}px) scale(${s.toFixed(3)})` }, { transform: "none" }],
      { duration: mv.role === "main" ? d : Math.round(d * 0.8), easing: "cubic-bezier(.2,.7,.3,1)" },
    );
    a.onfinish = a.oncancel = () => {
      target.style.zIndex = "";
    };
    count++;
  }
  for (const p of cues.appear) {
    const target = root.querySelector<HTMLElement>(`[data-key="${placeKey(p)}"]`);
    if (!target) continue;
    target.animate(
      [
        { opacity: 0, transform: "translateY(-35%)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: d, easing: "ease-out" },
    );
    count++;
  }
  if (cues.shout) {
    const anchor = root.querySelector<HTMLElement>(`[data-shout="${cues.shout.seat}"]`);
    if (anchor) {
      const sh = document.createElement("div");
      sh.className = `shout shout-${cues.shout.kind}`;
      sh.textContent = SHOUT_JA[cues.shout.kind];
      anchor.append(sh);
      const a = sh.animate(
        [
          { opacity: 0, transform: "translate(-50%, -50%) scale(0.6)" },
          { opacity: 1, transform: "translate(-50%, -50%) scale(1.08)", offset: 0.18 },
          { opacity: 1, transform: "translate(-50%, -50%) scale(1)", offset: 0.7 },
          { opacity: 0, transform: "translate(-50%, -50%) scale(1)" },
        ],
        { duration: Math.max(500, d * 3.5), easing: "ease-out", fill: "forwards" },
      );
      a.onfinish = () => sh.remove();
      count++;
    }
  }
  return count;
}

/** ツモった牌を使った北抜き・暗槓・加槓の色（ツモ切りの牌と同じ明るさ。style.ts の .river-tsumogiri）と時間（REPLAY_UI §5.4） */
export const FLASH_DIM = 0.86;
export const FLASH_HOLD_MS = 2000;
export const FLASH_FADE_MS = 200;

/** 色を変えるもの（@mj/table-model の DrawnUse のうち、ここで使う所） */
export interface FlashUse {
  kyoku_idx: number;
  event_idx: number;
  actor: number;
  kind: "kita" | "ankan" | "kakan";
  tile: string;
  meld_index: number | null;
  kita_index: number | null;
}

/**
 * 色を変える牌の要素：北抜きは抜いた北、加槓は加えた牌、暗槓は槓の牌の中でツモった牌と同じ牌（赤 5 も区別する）。
 * 暗槓は表の牌を選ぶ（伏せた牌の裏の色は変えない）。表に同じ牌がないとき（赤 5 が表の 2 枚を占めるなど）だけ伏せた牌
 */
export function flashElement(root: HTMLElement, u: FlashUse): HTMLElement | null {
  const q = (k: string) => root.querySelector<HTMLElement>(`[data-key="${k}"]`);
  if (u.kind === "kita") return u.kita_index === null ? null : q(placeKey({ kind: "kita", seat: u.actor, index: u.kita_index }));
  if (u.meld_index === null) return null;
  if (u.kind === "kakan") return q(placeKey({ kind: "kakan", seat: u.actor, index: u.meld_index }));
  const meld = q(placeKey({ kind: "meld", seat: u.actor, index: u.meld_index }));
  if (!meld) return null;
  const tiles = [...meld.querySelectorAll<HTMLElement>(".tile")];
  const up = tiles.filter((t) => t.dataset.meldTile === "up" && t.dataset.tile === u.tile);
  return up[up.length - 1] ?? tiles.find((t) => t.dataset.meldTile === "down" && t.dataset.hidden === u.tile) ?? null;
}

/**
 * ツモった牌を使った北抜き・暗槓・加槓の色の変化（2 秒そのまま、0.2 秒で戻る）。卓は 1 手ごとに描き直すので、
 * 始めた時刻を覚えておき、描き直すたびに新しい要素へ、経った時間の所から続きを付ける。filter だけのアニメーションで、
 * 合成のスレッドで動く（毎フレームの JS はない）
 */
export class Flashes {
  private list: { use: FlashUse; start: number }[] = [];

  add(use: FlashUse, now = performance.now()): void {
    this.list = this.list.filter((x) => !(x.use.kyoku_idx === use.kyoku_idx && x.use.event_idx === use.event_idx));
    this.list.push({ use, start: now });
  }

  clear(): void {
    this.list = [];
  }

  /** 続いている数（テスト用） */
  get size(): number {
    return this.list.length;
  }

  /**
   * 描き直した後に呼ぶ。今の時点（局・イベント）より後のもの、別の局のもの、終わったものは捨てる。付けたアニメーションの数を返す
   */
  apply(root: HTMLElement, at: { kyoku_idx: number; event_idx: number }, now = performance.now()): number {
    const total = FLASH_HOLD_MS + FLASH_FADE_MS;
    this.list = this.list.filter((x) => x.use.kyoku_idx === at.kyoku_idx && x.use.event_idx <= at.event_idx && now - x.start < total);
    let count = 0;
    for (const { use, start } of this.list) {
      const e = flashElement(root, use);
      if (!e || e.dataset.flash) continue;
      e.dataset.flash = "drawn";
      const a = e.animate(
        [
          { filter: `brightness(${FLASH_DIM})` },
          { filter: `brightness(${FLASH_DIM})`, offset: FLASH_HOLD_MS / total },
          { filter: "brightness(1)" },
        ],
        { duration: total, easing: "linear" },
      );
      a.currentTime = Math.max(0, now - start);
      a.onfinish = () => {
        delete e.dataset.flash;
      };
      count++;
    }
    return count;
  }
}
