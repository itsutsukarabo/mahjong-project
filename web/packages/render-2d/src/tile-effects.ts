// 牌の効果の一覧の部品（REPLAY_TILES_UI §3.1・§7、区切り R-4。R4 の答え：再生の右の欄と対戦の対局中の一覧で同じ部品、オーナー 2026-12-31）。
// 1 行は「牌の絵（小）・名前（金5筒）・枚数・効果（ドラ ＋2・祝儀 1 枚）」。卓の牌には印を付けない（R1 の答え E1）。
// 渡す形は table-model の TileRow（牌の表記を鍵にした tiles.set の行）の 1 つ。対局中の行（mj-wasm の tiles_view・tiles.set の生の行
// { tile, color, count, effects }）は tileSetOf({ tiles: { set: rows } }).rows で同じ形に直す。
// 絵は画面が渡す TileRenderer が描く（色の絵を読むかは画面が決める。この部品は tileFace を呼ばない）。効き方は確かめない（原則 1）

import { type TileRow, effectText, tileLabelOf } from "@mj/table-model";
import { el } from "./dom";
import type { TileRenderer } from "./tiles";

/** 一覧の 1 行の言葉（絵のほか） */
export interface TileEffectLine {
  tile: string;
  /** 色つきの名前（「金5筒」） */
  name: string;
  /** 「2 枚」 */
  count: string;
  /** 効果ごとの言葉（effectText。牌譜の並びのまま） */
  effects: string[];
}

/** 効果のある行だけを、牌譜の並びのまま言葉にする（§3.1：効果のある牌だけ、1 行に 1 つ） */
export function tileEffectLines(rows: readonly TileRow[]): TileEffectLine[] {
  return rows
    .filter((r) => r.effects.length > 0)
    .map((r) => ({ tile: r.tile, name: tileLabelOf(r.tile, { colors: true }), count: `${r.count} 枚`, effects: r.effects.map(([id, v]) => effectText(id, v)) }));
}

/** 一覧を描く。効果のある行がなければ null（欄ごと出さない） */
export function tileEffectsEl(rows: readonly TileRow[], tiles: TileRenderer): HTMLElement | null {
  const lines = tileEffectLines(rows);
  if (lines.length === 0) return null;
  const box = el("div", "tile-effects");
  box.dataset.part = "tile-effects";
  box.append(el("div", "tile-effects-head", "牌の効果"));
  for (const l of lines) {
    const row = el("div", "tile-effects-row");
    row.dataset.tile = l.tile;
    const pic = el("span", "tile-effects-pic");
    pic.append(tiles.render(l.tile));
    row.append(pic, el("span", "tile-effects-name", l.name), el("span", "tile-effects-count", l.count), el("span", "tile-effects-list", l.effects.join("・")));
    box.append(row);
  }
  return box;
}
