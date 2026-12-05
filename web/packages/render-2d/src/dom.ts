// DOM の小さな部品（卓と結果の窓で共有する）
import type { Meld } from "@mj/log-types";
import { type MeldTile, meldLayout } from "@mj/table-model";
import type { TileRenderer } from "./tiles";

export function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/**
 * 副露1つを描く。牌の並び・横向き・伏せ・重ねは @mj/table-model の meldLayout が決める（REPLAY_UI §2.4）。
 * 横の牌・伏せた牌も赤5は赤で描く（伏せた牌は裏）。どの席でも同じ決まりで描き、席の向きは外側の回転で合わせる。
 * addedKey は加槓で加えた牌のキー（アニメーション・色の変化の行き先）
 */
/** drawn：ツモった牌でした暗槓のツモった牌（meldLayout。表の 1 枚に data-drawn-tile を付ける） */
export function meldEl(m: Meld, seat: number, n: number, tiles: TileRenderer, key?: string, addedKey?: string, drawn?: string): HTMLElement {
  const box = el("span", `meld meld-${m.type}`);
  box.dataset.meld = m.type;
  if (key) box.dataset.key = key;
  for (const slot of meldLayout(m, seat, n, drawn)) {
    const one = (t: MeldTile) => {
      const e = tiles.render(t.faceDown ? "?" : t.tile, { sideways: t.sideways, classes: t.sideways ? ["tile-called"] : [] });
      e.dataset.meldTile = t.faceDown ? "down" : t.sideways ? "side" : "up";
      if (t.faceDown) e.dataset.hidden = t.tile;
      if (t.drawn) e.dataset.drawnTile = "1";
      return e;
    };
    if (slot.length > 1) {
      // 加槓：横の牌の上に、加えた牌を横向きで重ねる（上が加えた牌）
      const stack = el("span", "kakan-stack");
      const ts = slot.map(one);
      if (addedKey && ts[0]) ts[0].dataset.key = addedKey;
      stack.append(...ts);
      box.append(stack);
    } else if (slot[0]) box.append(one(slot[0]));
  }
  return box;
}
