// 北抜き・暗槓・加槓で「ツモった牌を使ったか」（REPLAY_UI §5.4）。決めるのはエンジン（mj-wasm の drawn_uses）で、
// ここは受け取った値の形と、卓の状態とのキーの一致を確かめるだけ（原則1、CLAUDE.md の ID での突き合わせ）。
// 伏せた手牌のでたらめな位置（GAME_UI §2、REPLAY_UI §5.5）もここ：種と (局, イベント, 席) から決まる。
import type { TableView } from "@mj/log-types";

export type DrawnUseKind = "kita" | "ankan" | "kakan";

export interface DrawnUse {
  kyoku_idx: number;
  event_idx: number;
  actor: number;
  kind: DrawnUseKind;
  /** drawn：ツモった牌を使った、hand：手牌の牌を使った、unknown：分からない（ツモも手牌も北の北抜き・見えない牌） */
  used: "drawn" | "hand" | "unknown";
  /** log：牌譜の欄（D-144）、inferred：卓の状態から決めた */
  source: "log" | "inferred";
  /** 色を変える牌：北抜きは抜いた北、加槓は加えた牌、暗槓はツモった牌（赤 5 も区別する） */
  tile: string;
  /** 暗槓・加槓の副露の番号（SeatView.melds の何番目か） */
  meld_index: number | null;
  /** 北抜きの、抜いた北の番号（SeatView.kita の何番目か） */
  kita_index: number | null;
}

const KINDS = new Set(["kita", "ankan", "kakan"]);
const USED = new Set(["drawn", "hand", "unknown"]);

/** エンジンの返した値を確かめる。局・イベントの種類・席が卓の状態と合わなければ例外 */
export function checkDrawnUses(list: unknown[], states: TableView[]): DrawnUse[] {
  return list.map((x) => {
    const u = x as DrawnUse;
    if (!KINDS.has(u.kind) || !USED.has(u.used) || typeof u.tile !== "string") throw new Error(`bad drawn use ${JSON.stringify(x)}`);
    const st = states[u.event_idx];
    if (!st || st.kyoku_idx !== u.kyoku_idx || st.event_idx !== u.event_idx || st.event_type !== u.kind || st.actor !== u.actor) {
      throw new Error(`drawn use (${u.kyoku_idx}, ${u.event_idx}, ${u.kind}) does not match the table`);
    }
    return u;
  });
}

/** 32 ビットの混ぜ合わせ（mulberry32） */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 伏せた手牌（n 枚）の中から、でたらめに選んだ k か所（重ならない。選んだ順）。種と (局, イベント, 席) だけで決まり、
 * 手牌の中身は見ない（伏せた牌の位置から中身が分からないように）。同じ時点を何度描いても同じ位置になる
 */
export function hiddenPicks(seed: number, kyokuIdx: number, eventIdx: number, seat: number, n: number, k: number): number[] {
  const h = (seed ^ Math.imul(kyokuIdx + 1, 0x9e3779b1) ^ Math.imul(eventIdx + 1, 0x85ebca77) ^ Math.imul(seat + 1, 0xc2b2ae3d)) >>> 0;
  const r = rng(h);
  const pool = Array.from({ length: n }, (_, i) => i);
  const out: number[] = [];
  for (let i = 0; i < Math.min(k, n); i++) {
    const j = i + Math.floor(r() * (n - i));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
    out.push(pool[i]!);
  }
  return out;
}
