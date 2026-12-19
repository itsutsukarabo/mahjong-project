// アニメーション（docs/spec/REPLAY_UI.md §5）：描き直す前の牌の位置（data-key ごとの画面上の矩形）を取っておき、
// 描き直した後の同じ牌を、前の位置から今の位置へ動かす（FLIP）。どの牌が動いたかは table-model の cuesBetween
// （前後の卓の状態の差）が決める。ルールの判断はしない。Web Animations API だけを使い、毎フレームの JS を書かない。
import type { FeverStart } from "@mj/log-types";
import { type Cues, placeKey, type ShoutKind } from "@mj/table-model";
import { shoutLabel } from "./labels";
import { TILE_STYLE } from "./tile-art";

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
  /** 画面全体に CSS の zoom でかけた倍率（既定 1）。画面上の矩形の差を、zoom の中の px に直す（固定レイアウト、GAME_UI §9.10） */
  scale?: number;
}

/** 掛け声の一番大きい瞬間の倍率（下のアニメーションの 2 つ目のコマ） */
const SHOUT_PEAK = 1.08;

/**
 * 長い掛け声（「ダブルフィーバーリーチ」は「リーチ」の 4 倍近い幅）を枠の中に入れる：左右にはみ出すぶんだけ内側へ寄せ、枠より長いときだけ字を縮める。
 * 枠は卓（[data-part=board]）、固定レイアウトは左右のカードの内側（FX_SIDE、GAME_UI §9.20）。測るのはこの掛け声を出すときの 1 回だけ
 */
const FX_SIDE = 324;
function fitShout(sh: HTMLElement, anchor: HTMLElement, scale: number): void {
  const overlay = anchor.closest<HTMLElement>(".fx-overlay");
  const frame = overlay ?? anchor.closest<HTMLElement>("[data-part=board]");
  if (!frame) return;
  const f = frame.getBoundingClientRect();
  const a = anchor.getBoundingClientRect();
  const margin = overlay ? FX_SIDE : 4;
  const min = (f.left - a.left) / scale + margin;
  const max = (f.right - a.left) / scale - margin;
  const room = max - min;
  let w = sh.offsetWidth * SHOUT_PEAK;
  if (w > room) {
    sh.style.fontSize = `${Math.floor(Number.parseFloat(getComputedStyle(sh).fontSize) * (room / w) * 10) / 10}px`;
    w = sh.offsetWidth * SHOUT_PEAK;
  }
  sh.style.left = `${Math.round(Math.min(Math.max(0, min + w / 2), max - w / 2))}px`;
}

/** 手がかりどおりに動かす。動かしたアニメーションの数を返す（テスト・計測用） */
export function playCues(root: HTMLElement, before: Rects, cues: Cues, opts: PlayOptions): number {
  let count = 0;
  const d = Math.max(40, opts.duration);
  const scale = opts.scale ?? 1;
  // 先に全部の行き先の矩形を読み、後でまとめて書く（読みと書きを交互にすると、牌ごとにレイアウトをやり直す。STREAM_UI §3.10 の案 A）
  const measured = cues.moves.map((mv) => {
    const from = before.get(placeKey(mv.from));
    const target = root.querySelector<HTMLElement>(`[data-key="${placeKey(mv.to)}"]`);
    return { mv, from, target, to: from && target ? target.getBoundingClientRect() : null };
  });
  for (const { mv, from, target, to } of measured) {
    if (!from || !target || !to) continue;
    if (to.width === 0 || to.height === 0) continue;
    const dx = (from.left + from.width / 2 - (to.left + to.width / 2)) / scale;
    const dy = (from.top + from.height / 2 - (to.top + to.height / 2)) / scale;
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
      const { kind, fever, then } = cues.shout;
      const ms = Math.max(500, d * 3.5);
      const first = showShout(anchor, kind, fever, ms, scale);
      // 2 つ目（抜きからのフィーバーリーチ）は 1 つ目が消えてから同じ席の置き場に出す（重ねない。オーナー 2026-12-18）
      if (then) afterShout(first, root, cues.shout.seat, (a) => showShout(a, then.kind, then.fever, ms, scale));
      count++;
    }
  }
  return count;
}

/**
 * 1 つ目の掛け声が終わったら、その席の「今の」置き場（root の [data-shout=席]）を探し直して show を呼ぶ。
 * 固定レイアウトは描くたびに置き場を作り直す（fixed.ts）ので、1 つ目の間に描き直されても（対戦の画面の嶺上のツモ）2 つ目は出る。
 * 1 つ目が取り消されても同じ（1 回だけ）。置き場がもうなければ出さない
 */
export function afterShout(first: Pick<Animation, "addEventListener">, root: ParentNode, seat: number, show: (anchor: HTMLElement) => void): void {
  let done = false;
  const go = () => {
    if (done) return;
    done = true;
    const anchor = root.querySelector<HTMLElement>(`[data-shout="${seat}"]`);
    if (anchor?.isConnected) show(anchor);
  };
  first.addEventListener("finish", go);
  first.addEventListener("cancel", go);
}

/** 大きな文字を 1 つ出す（REPLAY_UI §5.2）。終わったら消える */
function showShout(anchor: HTMLElement, kind: ShoutKind, fever: FeverStart | undefined, ms: number, scale: number): Animation {
  const sh = document.createElement("div");
  sh.className = `shout shout-${kind}`;
  sh.textContent = shoutLabel(kind, fever);
  anchor.append(sh);
  if (fever) fitShout(sh, anchor, scale);
  const a = sh.animate(
    [
      { opacity: 0, transform: "translate(-50%, -50%) scale(0.6)" },
      { opacity: 1, transform: `translate(-50%, -50%) scale(${SHOUT_PEAK})`, offset: 0.18 },
      { opacity: 1, transform: "translate(-50%, -50%) scale(1)", offset: 0.7 },
      { opacity: 0, transform: "translate(-50%, -50%) scale(1)" },
    ],
    { duration: ms, easing: "ease-out", fill: "forwards" },
  );
  a.addEventListener("finish", () => sh.remove());
  return a;
}

/** ツモった牌を使った北抜き・暗槓・加槓の色（ツモ切りの牌と同じ明るさ。style.ts の .river-tsumogiri）と時間（REPLAY_UI §5.4） */
export const FLASH_DIM = TILE_STYLE.tsumogiriDim;
export const FLASH_HOLD_MS = 2000;
export const FLASH_FADE_MS = 200;

/** 色を変えるもの（@mj/table-model の DrawnUse のうち、ここで使う所） */
export interface FlashUse {
  kyoku_idx: number;
  event_idx: number;
  actor: number;
  /** dahai は対戦モードの河のツモ切り（GAME_UI §4。RenderOptions.tsumogiriDim = "flash"） */
  kind: "kita" | "ankan" | "kakan" | "dahai";
  tile: string;
  meld_index: number | null;
  kita_index: number | null;
  /** dahai：河の何枚目か */
  river_index?: number | null;
}

/**
 * 色を変える牌の要素：対戦モードの河のツモ切りは河に置いた牌、北抜きは抜いた北、加槓は加えた牌、暗槓はツモった牌として見せる表の 1 枚（meldLayout の drawn。
 * D-145 の判断 1：伏せた牌の色はどの場合も変えない）
 */
export function flashElement(root: HTMLElement, u: FlashUse): HTMLElement | null {
  const q = (k: string) => root.querySelector<HTMLElement>(`[data-key="${k}"]`);
  if (u.kind === "dahai") return u.river_index == null ? null : q(placeKey({ kind: "river", seat: u.actor, index: u.river_index }));
  if (u.kind === "kita") return u.kita_index === null ? null : q(placeKey({ kind: "kita", seat: u.actor, index: u.kita_index }));
  if (u.meld_index === null) return null;
  if (u.kind === "kakan") return q(placeKey({ kind: "kakan", seat: u.actor, index: u.meld_index }));
  const meld = q(placeKey({ kind: "meld", seat: u.actor, index: u.meld_index }));
  if (!meld) return null;
  return meld.querySelector<HTMLElement>("[data-drawn-tile]");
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
