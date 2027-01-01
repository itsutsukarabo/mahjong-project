// 牌の効果の名前と言葉（REPLAY_TILES_UI §3.1・§4.2）。名前の表は持たない：@mj/log-types の EFFECTS（mj-core の effect.rs の EFFECTS から
// mj-log の型の生成で書いたもの。Q-配信-4 の答え a、オーナー 2027-01-01）を引くだけ。効果を足したら、生成し直すだけで画面に出る。
// 効き方（どの牌に付くか・数の範囲・組み合わせ）は確かめない（エンジンと mj-log の読み込みの仕事。原則 1）

import { EFFECTS, type EffectRow } from "@mj/log-types";

const BY_ID = new Map<number, EffectRow>(EFFECTS.map((e) => [e.id, e]));

/** 効果の番号 → 表の行。知らない番号は null */
export function effectOf(id: number): EffectRow | null {
  return BY_ID.get(id) ?? null;
}

/** 効果の画面の名前（表の title）。知らない番号は「効果 <番号>」（画面は壊さない。断るのはエンジンと mj-log。§4.1） */
export function effectTitle(id: number): string {
  return effectOf(id)?.title ?? `効果 ${id}`;
}

/**
 * 効果の番号と数の組の言葉（牌の効果の一覧の 1 行の効果の欄。§3.1 の「ドラ ＋2」「祝儀 1 枚」）。
 * 数のない効果（表の max が 0 のもの）は名前だけ。数の付け方は、ドラが「＋数」、祝儀が「数 枚」、
 * ほかは「名前 数」（配信が決めた、2027-01-01）。知らない番号は「効果 <番号> 数」（数が 0 なら番号だけ）
 */
export function effectText(id: number, value: number): string {
  const e = effectOf(id);
  if (!e) return value === 0 ? `効果 ${id}` : `効果 ${id} ${value}`;
  if (e.max === 0) return e.title;
  if (e.name === "dora") return `${e.title} ＋${value}`;
  if (e.name === "chips") return `${e.title} ${value} 枚`;
  return `${e.title} ${value}`;
}
