// 卓の状態（TableView）→ 卓の上の牌 1 枚ずつの場所・向き・表裏（GAME_UI §10.3.8 (1)）と、手がかりの点（Anchors）。
// 自分の手牌・ツモ牌・副露・抜いた牌は卓の上に置かず、2D の DOM の層（@mj/render-2d の paintSelfHand、§9.19-4 の "screen"）が描く。
// 数字は frames.ts の表だけ。ルールは判断しない（並べるだけ）
import type { SeatView, TableView } from "@mj/log-types";
import { fixedAnchors, nukiCellsNow, seatPosOf } from "@mj/render-2d";
import { meldLayout, placeKey } from "@mj/table-model";
import { type Anchors, type Point, type Quad, SEAT_POSITIONS, type SeatPos } from "@mj/table-overlay";
import { type Camera, makeCamera } from "./camera";
import { FRAMES_3D, type Frame, TILE, centerFrame, nukiFrame, riverFrame, stripFrame, toWorld } from "./frames";

/** 卓の上の牌 1 枚 */
export interface Tile3D {
  /** 牌 1 枚の名前（一意）。placeKey のある牌はそのキー（副露の牌は副露のキーに /番号） */
  id: string;
  seat: number;
  pos: SeatPos;
  /** 見える牌の名前。見えない牌（`?`）・伏せた牌は null（伏せた牌の名前は描く側に渡さない） */
  pai: string | null;
  /** 立てた牌（他家の手牌）か、寝かせた牌（河・副露・抜いた牌）か */
  stand: boolean;
  /** 寝かせて伏せた牌（暗槓の両端） */
  faceDown: boolean;
  /** 横にした牌（立直の宣言牌・鳴いた牌） */
  sideways: boolean;
  /** 足もとの中央（席から見た u・v）と、足もとの高さ（加槓で重ねた牌は牌の厚み） */
  u: number;
  v: number;
  y: number;
  /** u・v の向きの大きさと高さ */
  du: number;
  dv: number;
  h: number;
  /** 河の牌の印（描き方は D2 で決める） */
  river?: { tsumogiri: boolean; riichi: boolean; called: boolean; tsumoHora: boolean };
}

export interface Layout3D {
  tiles: Tile3D[];
  /** 牌の集まりの枠（副露 1 つ：placeKey の meld のキー） */
  groups: Record<string, { pos: SeatPos; frame: Frame; y: number }>;
  /** 抜いた牌の欄の枚数（layoutTable に渡したもの。手がかりの点の副露の始まりも同じ欄で決める） */
  nukiCells: number;
}

const { gap: G, river: R, strip: S } = FRAMES_3D;
const pai = (t: string): string | null => (t === "?" ? null : t);

function riverTiles(s: SeatView, pos: SeatPos): Tile3D[] {
  const out: Tile3D[] = [];
  let row = 0;
  let inRow = 0;
  let u = R.u0;
  const cap = (r: number) => (r === R.rows - 1 ? R.lastRow : R.cols);
  s.river.forEach((t, i) => {
    if (inRow >= cap(row)) {
      row++;
      inRow = 0;
      u = R.u0;
    }
    const du = t.riichi ? TILE.l : TILE.w;
    const dv = t.riichi ? TILE.w : TILE.l;
    out.push({
      id: placeKey({ kind: "river", seat: s.seat, index: i }),
      seat: s.seat,
      pos,
      pai: pai(t.pai),
      stand: false,
      faceDown: false,
      sideways: t.riichi,
      u: u + du / 2,
      v: R.v0 + row * TILE.l + TILE.l / 2,
      y: 0,
      du,
      dv,
      h: TILE.t,
      river: { tsumogiri: t.tsumogiri, riichi: t.riichi, called: t.called, tsumoHora: t.tsumo_hora === true },
    });
    u += du;
    inRow++;
  });
  return out;
}

/**
 * 他家の手牌とツモ牌（S4）。見せるか（show）は 2D の固定の画面と同じ決め方（`devMode` か、卓の状態の `hand_open`）。
 * 見せない手は立てた箱で、卓の状態に本当の牌があっても名前を渡さない（配信の卓の状態は全部の手を持つ）。見せる手は、その場で外へ倒して
 * 表を上にする（足もとの内側の端は立てた時と同じ。見えない牌 `?` は倒しても名前なし）
 */
function handTiles(s: SeatView, pos: SeatPos, devMode: boolean): Tile3D[] {
  const show = devMode || s.hand_open === true;
  const stand = (id: string, t: string, u: number): Tile3D =>
    show
      ? { id, seat: s.seat, pos, pai: pai(t), stand: false, faceDown: false, sideways: false, u, v: S.v0 + TILE.l / 2, y: 0, du: TILE.w, dv: TILE.l, h: TILE.t }
      : { id, seat: s.seat, pos, pai: null, stand: true, faceDown: false, sideways: false, u, v: S.v0 + TILE.t / 2, y: 0, du: TILE.w, dv: TILE.t, h: TILE.l };
  const out = s.hand.map((t, i) => stand(placeKey({ kind: "hand", seat: s.seat, index: i }), t, S.u0 + i * (TILE.w + G.tile) + TILE.w / 2));
  if (s.drawn !== null) out.push(stand(placeKey({ kind: "drawn", seat: s.seat }), s.drawn, S.u0 + s.hand.length * (TILE.w + G.tile) - G.tile + G.drawn + TILE.w / 2));
  return out;
}

/** 副露：抜いた牌の欄の左から、手牌の方へ（1 つ目が角に一番近い）。中の牌はその席から見て左から右 */
function meldTiles(s: SeatView, pos: SeatPos, groups: Layout3D["groups"], cells: number): Tile3D[] {
  const out: Tile3D[] = [];
  // 北抜きのない卓は欄がないので、帯の右の端から
  let right = cells > 0 ? nukiFrame(cells).u0 - G.block : S.u1;
  s.melds.forEach((m, i) => {
    const slots = meldLayout(m, s.seat, 4);
    const width = slots.reduce((a, sl) => a + (sl[0]?.sideways ? TILE.l : TILE.w), 0) + G.tile * (slots.length - 1);
    let u = right - width;
    const key = placeKey({ kind: "meld", seat: s.seat, index: i });
    groups[key] = { pos, frame: { u0: u, u1: right, v0: S.v0, v1: S.v0 + TILE.l }, y: 0 };
    slots.forEach((slot, j) => {
      const side = slot[0]?.sideways === true;
      const du = side ? TILE.l : TILE.w;
      const dv = side ? TILE.w : TILE.l;
      // 加槓：横の牌の上に、加えた牌（slot[0]）を重ねる
      slot.forEach((t, k) => {
        const added = slot.length > 1 && k === 0;
        out.push({
          id: added ? placeKey({ kind: "kakan", seat: s.seat, index: i }) : `${key}/${j}`,
          seat: s.seat,
          pos,
          pai: t.faceDown ? null : pai(t.tile),
          stand: false,
          faceDown: t.faceDown === true,
          sideways: side,
          u: u + du / 2,
          // 横の牌は外の端（その席の人の側）にそろえる
          v: side ? S.v0 + TILE.l - TILE.w / 2 : S.v0 + TILE.l / 2,
          y: added ? TILE.t : 0,
          du,
          dv,
          h: TILE.t,
        });
      });
      u += du + G.tile;
    });
    right -= width + G.meld;
  });
  return out;
}

/** 抜いた牌：欄の 1 段目（帯の上）から、cols 枚ずつ内側の段へ */
function kitaTiles(s: SeatView, pos: SeatPos, cells: number): Tile3D[] {
  const f = nukiFrame(cells);
  const cols = FRAMES_3D.nuki.cols;
  return s.kita.map((t, i) => ({
    id: placeKey({ kind: "kita", seat: s.seat, index: i }),
    seat: s.seat,
    pos,
    pai: pai(t),
    stand: false,
    faceDown: false,
    sideways: false,
    u: f.u0 + (i % cols) * TILE.w + TILE.w / 2,
    v: f.v1 - Math.floor(i / cols) * TILE.l - TILE.l / 2,
    y: 0,
    du: TILE.w,
    dv: TILE.l,
    h: TILE.t,
  }));
}

/**
 * 卓の上の牌を並べる（viewSeat の席は河だけ。手牌・副露・抜いた牌は DOM の層）。nukiCells は抜いた牌の欄の枚数（既定は今の卓の nukiCellsNow、
 * 2D と同じ）。欄より多く抜いた席（ふつうは起きない）は、その席だけ欄を広げる。devMode は 2D の FixedOptions.devMode と同じ（他家の手を表で見せる）
 */
export function layoutTable(view: TableView, viewSeat: number, nukiCells: number = nukiCellsNow(), devMode = false): Layout3D {
  const tiles: Tile3D[] = [];
  const groups: Layout3D["groups"] = {};
  const n = view.seats.length;
  for (const s of view.seats) {
    const pos = seatPosOf(s.seat, viewSeat, n);
    tiles.push(...riverTiles(s, pos));
    if (s.seat === viewSeat) continue;
    const cells = Math.max(nukiCells, s.kita.length);
    tiles.push(...handTiles(s, pos, devMode), ...meldTiles(s, pos, groups, cells), ...kitaTiles(s, pos, cells));
  }
  return { tiles, groups, nukiCells };
}

/** 枠の足もと（または高さ y の面）を写した四角。角の名前はその席から見たもの（table-overlay の quadOf と同じ） */
export function frameQuad(cam: Camera, pos: SeatPos, f: Frame, y = 0): Quad {
  const p = (u: number, v: number): Point => {
    const q = cam.project(toWorld(pos, u, v, y));
    if (!q) throw new Error("a frame is behind the camera");
    return q;
  };
  return { so: p(f.u0, f.v1), si: p(f.u0, f.v0), eo: p(f.u1, f.v1), ei: p(f.u1, f.v0) };
}

/** 牌の上の面を写した四角 */
export function tileQuad(cam: Camera, t: Tile3D): Quad {
  return frameQuad(cam, t.pos, { u0: t.u - t.du / 2, u1: t.u + t.du / 2, v0: t.v - t.dv / 2, v1: t.v + t.dv / 2 }, t.y + t.h);
}

const byPos = <T>(f: (p: SeatPos) => T): Record<SeatPos, T> => Object.fromEntries(SEAT_POSITIONS.map((p) => [p, f(p)])) as Record<SeatPos, T>;

/**
 * 3D の手がかりの点。tile のほかは牌・局面によらない枠（空席でも返す）。自分の手牌の帯・ツモ牌・副露の始まりは 2D の DOM の層と同じ点。
 * tile(key)：卓の上の牌は上の面を写した四角、副露のキーは副露全体、自分の手牌などは dom（DOM の層の四角）に聞く。描いていなければ null
 */
export function anchors3d(layout: Layout3D | null, cam: Camera = makeCamera(), dom: (key: string) => Quad | null = () => null): Anchors {
  const flat = fixedAnchors();
  const byId = new Map((layout?.tiles ?? []).map((t) => [t.id, t]));
  return {
    hand: { ...byPos((p) => frameQuad(cam, p, stripFrame())), self: flat.hand.self },
    river: byPos((p) => frameQuad(cam, p, riverFrame())),
    melds: { ...byPos((p) => frameQuad(cam, p, nukiFrame(layout?.nukiCells ?? nukiCellsNow()))), self: flat.melds.self },
    drawn: flat.drawn,
    // 中央の板の上の面（台の高さ。字の DOM の層と結果の窓の点：S2）
    center: frameQuad(cam, "self", centerFrame(), FRAMES_3D.centerTop),
    tile(key) {
      const t = byId.get(key);
      if (t) return tileQuad(cam, t);
      const g = layout?.groups[key];
      if (g) return frameQuad(cam, g.pos, g.frame, g.y + TILE.t);
      return dom(key);
    },
  };
}
