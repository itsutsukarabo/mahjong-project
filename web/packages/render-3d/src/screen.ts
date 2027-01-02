// 3D の画面を描く（GAME_UI §10.3.7 の D1b の c）：Three.js の卓（gl.ts）の上に、2D と同じ自分の手牌（@mj/render-2d の paintSelfHand、
// §9.19-4 の "screen"）と、重ねる表示（paintOverlay。置き場所は 3D の表 rows3d と anchors3d の点）を重ねる。
// 返すものは 2D の renderFixed と同じ形（FixedScreen）なので、画面の側のボタン・窓・フィーバーの重ね表示はそのまま使える
import type { TableView } from "@mj/log-types";
import { type FixedOptions, type FixedScreen, paintCenter, paintOverlay, paintSelfHand, tileFaceSource } from "@mj/render-2d";
import { type PlaceRow, type Quad, placeOverlays, quadOf } from "@mj/table-overlay";
import { makeCamera } from "./camera";
import { centerCorners, homographyCss, rectToQuad } from "./center";
import type { GL3D } from "./gl";
import { type Layout3D, anchors3d, layoutTable } from "./layout";

export interface Screen3D extends FixedScreen {
  layout: Layout3D;
}

/** 自分の手牌の層（DOM）の牌の四角（1920×1080 の座標）。自分の席の牌は回していないので、そのままの向き */
function domQuad(host: HTMLElement, key: string, scale: number): Quad | null {
  const e = host.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
  if (!e) return null;
  const o = host.getBoundingClientRect();
  const r = e.getBoundingClientRect();
  return quadOf({ x: (r.left - o.left) / scale, y: (r.top - o.top) / scale, w: r.width / scale, h: r.height / scale }, "self");
}

const host = (container: HTMLElement, cls: string): HTMLElement => {
  let e = [...container.children].find((x): x is HTMLElement => x instanceof HTMLElement && x.classList.contains(cls));
  if (!e) {
    e = document.createElement("div");
    e.className = `fx-host ${cls}`;
    container.append(e);
  }
  return e;
};

/**
 * container（1920×1080 の要素）に、gl の canvas・自分の手牌・重ねる表示の 3 つの層を置いて描く。
 * canvas は gl を作った時のものを最初の子に置く（2D の卓の層は置かない）
 */
export function render3D(container: HTMLElement, view: TableView, opts: FixedOptions, rows: readonly PlaceRow[], gl: GL3D, canvas: HTMLCanvasElement): Screen3D {
  if (canvas.parentElement !== container || container.firstElementChild !== canvas) {
    container.replaceChildren(canvas);
  }
  // 中央の板の字（S2）：canvas のすぐ上（自分の手牌・重ねる表示より下）
  const center = host(container, "fx-host-center3d");
  const self = host(container, "fx-host-self3d");
  const over = host(container, "fx-host-over");
  const layout = layoutTable(view, opts.viewSeat, undefined, opts.devMode === true);
  // 牌の面の絵（S1）：2D と同じ一枚絵（prepareTiles で決めたもの）。同じ絵なら作り直さない
  gl.scene.setFaces(tileFaceSource());
  gl.draw(layout);
  paintSelfHand(self, view, opts);
  const anchors = anchors3d(layout, makeCamera(), (key) => domQuad(self, key, opts.scale ?? 1));
  const size = paintCenter(center, view, opts);
  Object.assign(center.style, { position: "absolute", left: "0", top: "0", width: `${size.w}px`, height: `${size.h}px`, transformOrigin: "0 0", pointerEvents: "none" });
  center.style.transform = homographyCss(rectToQuad(size.w, size.h, ...centerCorners(anchors.center)));
  const placed = placeOverlays(anchors, rows);
  paintOverlay(over, view, placed.rects, opts);
  return { ...placed, anchors, layout };
}
