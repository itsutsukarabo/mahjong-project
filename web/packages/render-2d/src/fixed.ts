// 固定レイアウト（1920×1080 を 1 枚。GAME_UI §9.10・§9.19）の、2D の卓を描く側と、重ねる表示の部品。
// - paintTable：卓（中央の板・河・他家の帯・自分の手牌）だけを描き、手がかりの点（Anchors）を返す
// - paintOverlay：重ねる表示（名前の札・ドラ表示・本場と供託・大きな文字の置き場所・結果の窓）だけを、渡された矩形に描く。
//   卓の DOM は読まない（3D の卓の上にも同じ部品を重ねる）。矩形は @mj/table-overlay の placeOverlays が、手がかりの点と表から出す
// - renderFixed：上の 2 つをまとめて呼ぶ
// 今の render()（computeMetrics の配置。配信・牌譜再生画面）とは別の入口で、今の画面は何も変わらない。四麻は対象外（§9.20）
import type { SeatView, TableView } from "@mj/log-types";
import { bandSlots, placeKey } from "@mj/table-model";
import { type NukiSpot, nukiPlace, nukiTwoRows, type Anchors, type Placed, type PlaceRow, type Quad, type Rect, SCREEN, SEAT_POSITIONS, SHARED_ROWS_2D, type SeatPos, placeOverlays, plateId, quadOf, shoutId } from "@mj/table-overlay";
import { el, meldEl } from "./dom";
import { ROT, relPos, seatPlaces, slotMeldGap, slotMeldW, tileH } from "./layout";
import { gameEndEl, resultEl } from "./result";
import { plateNameSize } from "./plate-fit";
import { applyStates } from "./states";
import { type RenderOptions, beginPaint, centerEl, doraEl, drawnOf, fitStrip, handGroup, kitaSlot, meldBlock, meldWidth, nukiBeside, place, plateEl, riverEl, sized, sticksEl, stripLength, turnSeat } from "./table";
import { nukiCellsNow, nukiTable } from "./table-kind";
import type { TileRenderer } from "./tiles";

/** 牌の大きさ（幅。GAME_UI §9.10 の決定）と、手牌の下の線の太さ */
const HAND_W = 96;
const RIVER_W = 49;
const OPP_W = 38;
const DORA_W = 52;
const LINE_H = 6;
/** 自分の手牌とツモ牌の間 */
const DRAWN_GAP = 38;
const FIT = "pon" as const;
const STRIP_LEN = 722;
const STRIP_OD = 66;

/** 自分の副露・北の牌の幅（84）と面子の後ろの隙間（9）：手牌 3 枚分（牌の間の 1px を含む）の枠に合わせる */
const SELF_SLOT = 3 * (HAND_W + 1);
const SELF_MELD_W = slotMeldW(SELF_SLOT, FIT);
const SELF_MELD_GAP = slotMeldGap(SELF_SLOT, FIT);

/** 2D の卓の寸法の表（GAME_UI §9.10「矩形の表」の（卓）の行） */
export const FIXED_2D = {
  sizes: { hand: HAND_W, meld: SELF_MELD_W, river: RIVER_W, opponent: OPP_W, opponentMeld: slotMeldW(3 * (OPP_W + 1), FIT), dora: DORA_W },
  hand: {
    self: { x: 202, y: 933, w: 1260, h: 131 },
    right: { x: 1527, y: 10, w: STRIP_OD, h: STRIP_LEN },
    top: { x: 599, y: 10, w: STRIP_LEN, h: STRIP_OD },
    left: { x: 327, y: 74, w: STRIP_OD, h: STRIP_LEN },
  } satisfies Record<SeatPos, Rect>,
  drawn: { x: 1500, y: 933, w: HAND_W, h: 131 } satisfies Rect,
  center: { x: 801, y: 297, w: 318, h: 318 } satisfies Rect,
  /** 河の枠（6 枚 × 3 段。3 段目は riverExt まで伸びる） */
  river: {
    self: { x: 801, y: 623, w: 318, h: 205 },
    right: { x: 1127, y: 297, w: 205, h: 318 },
    top: { x: 801, y: 84, w: 318, h: 205 },
    left: { x: 588, y: 297, w: 205, h: 318 },
  } satisfies Record<SeatPos, Rect>,
  /** 河の 3 段目の 7〜10 枚目 */
  riverExt: {
    self: { x: 1119, y: 761, w: 214, h: 67 },
    right: { x: 1265, y: 83, w: 67, h: 214 },
    top: { x: 587, y: 84, w: 214, h: 67 },
    left: { x: 588, y: 615, w: 67, h: 214 },
  } satisfies Record<SeatPos, Rect>,
} as const;

/** 河の 3 段目の長さの上限：10 枚（立直の横向き 1 枚を含む） */
const LAST_ROW_PX = 10 * RIVER_W + 9 + (tileH(RIVER_W) - RIVER_W);

const POS: readonly SeatPos[] = SEAT_POSITIONS;
/** 席の画面の場所（4 人の卓の 4 つの場所。三麻は北の席が空く） */
export const seatPosOf = (seat: number, viewSeat: number, n: number): SeatPos => POS[relPos(seat, viewSeat, n, "four")]!;

export interface FixedOptions extends Pick<RenderOptions, "devMode" | "viewSeat" | "meta" | "showResult" | "showGameEnd" | "tiles" | "onCloseResult" | "resultButtons" | "aliceShown" | "resultHora" | "resultStage" | "aliceAll" | "resultNote" | "resultChips" | "gameEndButtons" | "gameEndParts" | "gameEndNote" | "rankless" | "ranks" | "ankanDrawn" | "tsumogiriDim" | "states" | "scale"> {
  /**
   * 自分の手牌（ツモ牌・副露・北も）をどの層に描くか（GAME_UI §9.19-4）：screen は卓の手前の層（既定）、table は卓の板の上。
   * 2D では見た目は同じ。3D の卓を描く側は screen で、この 2D の手牌（paintSelfHand）を重ねる
   */
  selfHand?: "screen" | "table";
  /**
   * 自分の手牌の下の線の太さ（px、GAME_UI §8.4-3）。既定 6（対戦：押せる牌の印）。0 で線を出さない（配信の固定レイアウト。
   * 手牌ごとの確率は手牌の上に出す：§9.20）。手牌の下から画面の下端までの 16px より太くはできない
   */
  selfLine?: number;
  /**
   * 欄が 4 枚までの卓（nukiTwoRows が偽）の自分の抜いた牌の欄（今の北の置き場に 2 段で上へ積む）の、上の端の上限（1920×1080 の y）。
   * 積んだ欄がこの上へ出る時は、欄の下の端からここまでに段の数だけ入る大きさに牌を小さくする（selfNukiTileW）。配信の固定レイアウトが学習の欄の
   * 下の端を渡す（Q-配信-15 の答え い、オーナー 2027-01-02 14:15）。渡さなければ今の大きさ（対戦の画面）
   */
  selfNukiTop?: number;
}

/** 手牌の下の線の太さ（FixedOptions.selfLine）。0〜SELF_LINE_MAX の整数 */
export const SELF_LINE_MAX = 16;
const lineOf = (opts: Pick<FixedOptions, "selfLine">): number => {
  const h = opts.selfLine ?? LINE_H;
  if (!Number.isInteger(h) || h < 0 || h > SELF_LINE_MAX) throw new Error(`selfLine ${h} must be an integer from 0 to ${SELF_LINE_MAX}`);
  return h;
};

/**
 * 欄が 4 枚までの卓の、固定の画面の自分の欄の牌の幅（FixedOptions.selfNukiTop）。cells はその卓の欄の枚数（nukiCellsNow・抜いた数の多い方）で、
 * 2 段に積む（列は ceil(cells / 2)、段は ceil(cells / 列)）。欄の下の端（手牌の枠の下の端。下の線はその下に足す）から top までに段の数だけ入る、
 * 副露の牌の幅（SELF_MELD_W）より大きくない一番大きい幅。top がなければ SELF_MELD_W
 */
export function selfNukiTileW(cells: number, top: number | undefined): number {
  if (top === undefined) return SELF_MELD_W;
  const cols = Math.ceil(Math.max(1, cells) / 2);
  const rows = Math.ceil(Math.max(1, cells) / cols);
  const room = FIXED_2D.hand.self.y + FIXED_2D.hand.self.h - top;
  let w = SELF_MELD_W;
  while (w > 1 && rows * tileH(w) > room) w--;
  return w;
}

/**
 * FixedOptions.selfNukiTop に渡す値：欄が 4 枚までの卓（北抜きのある卓で nukiTwoRows が偽）で、置き場所の表 rows の行 id（配信の学習の欄 "learn"）の
 * 下の端。行の矩形は寸法の表だけで決まる（fixedAnchors。牌・局面によらない）。ほかの卓・行がない時は undefined（今の大きさ）
 */
export function selfNukiTopUnder(rows: readonly PlaceRow[], id: string): number | undefined {
  if (!nukiTable() || nukiTwoRows(nukiCellsNow())) return undefined;
  const r = placeOverlays(fixedAnchors(), rows).rects[id];
  return r ? r.y + r.h : undefined;
}

/** 空の席（晒した牌のない帯の長さを数えるため） */
const NO_MELDS = { seat: 0, hand: [], drawn: null, melds: [], kita: [] } as unknown as SeatView;

/**
 * 自分の抜いた牌の欄（北以外も抜く卓）のために、手牌のかたまりを左へ寄せる量。欄の幅は今の三麻の北の置き場より extra だけ広い。
 * 寄せるのは欄が画面の右の端（4px 手前）を越える分だけで、手牌の左の端が画面の端（4px）に届くまで。spill は枠（手牌 3 枚分）に
 * 入らない槓のはみ出しの合計（かたまりが両側へ半分ずつ広がる）。それでも入らない分は over（大明槓 3 つ以上など）
 */
export function selfNukiShift(spill: number): { extra: number; shift: number; over: number } {
  const extra = nukiPlace("fixed-self").cols * SELF_MELD_W - (SELF_MELD_W + 29);
  const left = FIXED_2D.hand.self.x - spill / 2;
  const right = FIXED_2D.drawn.x + HAND_W + SELF_MELD_GAP + SELF_MELD_W + 29 + spill / 2 + extra;
  const need = Math.max(0, right - (SCREEN.w - 4));
  const shift = Math.min(need, Math.max(0, left - 4));
  return { extra, shift, over: need - shift };
}

/** 晒した牌の始まりの枠：副露のない 1 つのかたまりの、北の置き場 */
function meldFrame(pos: SeatPos): Rect {
  if (pos === "self") {
    const x = FIXED_2D.drawn.x + HAND_W + SELF_MELD_GAP;
    const h = tileH(SELF_MELD_W);
    return { x, y: FIXED_2D.hand.self.y + FIXED_2D.hand.self.h - h, w: SELF_MELD_W + 29, h };
  }
  const r = FIXED_2D.hand[pos];
  const len = stripLength(NO_MELDS, 3, OPP_W, "center", FIT);
  const w = FIXED_2D.sizes.opponentMeld + 29;
  const end = Math.round((STRIP_LEN + len) / 2);
  if (pos === "top") return { x: r.x + r.w - end, y: r.y, w, h: r.h };
  return pos === "left" ? { x: r.x, y: r.y + end - w, w: r.w, h: w } : { x: r.x, y: r.y + r.h - end, w: r.w, h: w };
}

const byPos = <T>(f: (p: SeatPos) => T): Record<SeatPos, T> => ({ self: f("self"), right: f("right"), top: f("top"), left: f("left") });

/** 2D の手がかりの点（tile を除く。寸法の表だけで決まり、牌・局面によらない） */
export function fixedAnchors(tile: Anchors["tile"] = () => null): Anchors {
  return {
    hand: byPos((p) => quadOf(FIXED_2D.hand[p], p)),
    river: byPos((p) => quadOf(FIXED_2D.river[p], p)),
    melds: byPos((p) => quadOf(meldFrame(p), p)),
    drawn: quadOf(FIXED_2D.drawn, "self"),
    center: quadOf(FIXED_2D.center, "self"),
    tile,
  };
}

const layer = (cls: string): HTMLElement => {
  const e = el("div", `fx ${cls}`);
  e.style.width = `${SCREEN.w}px`;
  e.style.height = `${SCREEN.h}px`;
  return e;
};

/** 回転して置く（r は画面の矩形。中の要素は、その席から見て正しい向きの幅・高さを持つ） */
function placeAt(e: HTMLElement, r: Rect, p: 0 | 1 | 2 | 3): HTMLElement {
  const turned = p % 2 === 1;
  return place(e, r.x + r.w / 2, r.y + r.h / 2, turned ? r.h : r.w, turned ? r.w : r.h, ROT[p]);
}

/** 自分の手牌・ツモ牌・副露・北（1 つのかたまりを画面の中央に。牌の数によらず手牌の左端は動かない。暗槓・大明槓だけはかたまりが広がる） */
function selfHandEl(view: TableView, opts: FixedOptions, tiles: TileRenderer): HTMLElement {
  const box = el("div", "fx-self seat");
  box.dataset.part = "self";
  const s = view.seats[opts.viewSeat];
  if (!s) return box;
  box.dataset.seat = String(s.seat);
  const n = view.seats.length;
  const { hand: r } = FIXED_2D;
  box.style.top = `${r.self.y}px`;
  const lineH = lineOf(opts);
  box.style.height = `${r.self.h + lineH}px`;
  const b = meldBlock(s, n, SELF_SLOT, FIT);
  const hand = sized(el("div", "fx-hand"), HAND_W);
  hand.dataset.part = "hand";
  hand.style.minWidth = `${Math.max(0, 13 - 3 * s.melds.length) * (HAND_W + 1) - 1 + DRAWN_GAP + HAND_W + b.spare}px`;
  for (const slot of bandSlots(s)) {
    const col = el("div", slot.drawn ? "slot slot-drawn" : "slot");
    // 手牌の牌の間は 1px（flex の gap）。ツモ牌の前はそれと合わせて DRAWN_GAP
    if (slot.drawn) col.style.marginLeft = `${DRAWN_GAP - 1}px`;
    col.dataset.slot = String(slot.index);
    col.dataset.action = slot.action;
    const key = slot.drawn ? placeKey({ kind: "drawn", seat: s.seat }) : placeKey({ kind: "hand", seat: s.seat, index: slot.index });
    col.append(tiles.render(slot.tile, { key, classes: slot.drawn ? ["tile-drawn"] : [] }));
    if (lineH > 0) {
      const line = el("div", "fx-line");
      line.style.height = `${lineH}px`;
      col.append(line);
    }
    hand.append(col);
  }
  const exposed = sized(el("div", "fx-melds"), b.mw);
  exposed.dataset.part = "melds";
  exposed.style.setProperty("--meld-gap", `${b.gap}px`);
  exposed.style.marginBottom = `${lineH}px`;
  const melds = el("span", "melds");
  s.melds.forEach((m, i) => melds.append(meldEl(m, s.seat, seatPlaces(n, "four"), tiles, placeKey({ kind: "meld", seat: s.seat, index: i }), placeKey({ kind: "kakan", seat: s.seat, index: i }), drawnOf(s.seat, i))));
  exposed.append(melds);
  // 欄が 4 枚までの卓（天鳳三麻など。nukiTwoRows が偽）は、今の北の置き場の所に 2 枚 × 2 段で上へ積み、手牌を寄せない（Q-配信-13 の答え B、
  // オーナー 2027-01-02 10:50。手牌・持ち時間・札・GAME_UI §9.10 の表は北だけの卓の前の形のまま）。5 枚以上の卓は置き場の表の fixed-self
  const compact = !nukiTwoRows(nukiCellsNow());
  const k = compact ? kitaSlot(s, n, tiles, undefined, 2) : kitaSlot(s, n, tiles, "fixed-self");
  if (k) {
    // 配信の固定レイアウト（selfNukiTop）では、積んだ欄を学習の欄の下に入る大きさに（Q-配信-15 の答え い。置き場の幅・手牌は動かさない）
    const grid = compact && opts.selfNukiTop !== undefined ? k.querySelector<HTMLElement>(".nuki") : null;
    if (grid) sized(grid, selfNukiTileW(Math.max(nukiCellsNow(), s.kita.length), opts.selfNukiTop));
    exposed.append(k);
  }
  if (nukiTable() && !compact) {
    const spill = s.melds.reduce((a, m) => a + Math.max(0, meldWidth(m, s.seat, seatPlaces(n, "four"), b.mw) + b.gap - SELF_SLOT), 0);
    const f = selfNukiShift(spill);
    // かたまりは中央にそろえるので、伸びた分は数えず、左へ寄せる量は 2 倍
    exposed.style.marginRight = `${2 * f.shift - f.extra}px`;
  }
  box.append(hand, exposed);
  return box;
}

/** 手前の層の自分の手牌だけを描く（3D の卓の上に、同じ 2D の手牌を重ねるため） */
export function paintSelfHand(host: HTMLElement, view: TableView, opts: FixedOptions): void {
  const front = layer("fx-front");
  front.append(selfHandEl(view, opts, beginPaint(opts)));
  if (opts.states) applyStates(front, opts.states);
  host.replaceChildren(front);
}

/**
 * 中央の板だけを描く（host の中身を置き換える。3D の卓の DOM の層：第三段階の S2）。2D の paintTable と同じ centerEl を、
 * FIXED_2D.center の大きさ（左上が 0,0）で作る。3D の側が、この大きさの四角を板を写した四角へ変形して重ねる
 */
export function paintCenter(host: HTMLElement, view: TableView, opts: Pick<FixedOptions, "viewSeat">): { w: number; h: number } {
  const c = FIXED_2D.center;
  const e = el("div", "fx fx-center3d");
  e.dataset.part = "board";
  e.style.width = `${c.w}px`;
  e.style.height = `${c.h}px`;
  e.append(centerEl(view, { cx: c.w / 2, cy: c.h / 2, centerW: c.w, centerH: c.h }, opts.viewSeat, turnSeat(view), "dora", "four"));
  host.replaceChildren(e);
  return { w: c.w, h: c.h };
}

/** 今描いている牌の四角（1920×1080 の座標）。host は 1920×1080 の画面の左上に置く */
function tileQuad(host: HTMLElement, key: string, scale: number): Quad | null {
  const e = host.querySelector<HTMLElement>(`[data-key="${key}"]`);
  if (!e) return null;
  const o = host.getBoundingClientRect();
  const r = e.getBoundingClientRect();
  const rot = Number(e.closest<HTMLElement>("[data-rot]")?.dataset.rot ?? 0);
  const p = ([0, 1, 2, 3] as const).find((x) => ROT[x] === rot) ?? 0;
  return quadOf({ x: (r.left - o.left) / scale, y: (r.top - o.top) / scale, w: r.width / scale, h: r.height / scale }, POS[p]!);
}

/** 卓だけを描く（host の中身を置き換える）。host は 1920×1080 の画面の左上に置いた要素 */
export function paintTable(host: HTMLElement, view: TableView, opts: FixedOptions): Anchors {
  const tiles = beginPaint(opts);
  const n = view.seats.length;
  const turn = turnSeat(view);
  const table = layer("fx-table");
  table.dataset.part = "board";
  const c = FIXED_2D.center;
  table.append(centerEl(view, { cx: c.x + c.w / 2, cy: c.y + c.h / 2, centerW: c.w, centerH: c.h }, opts.viewSeat, turn, "dora", "four"));
  // 他家の帯の牌の幅：どれかの席が入りきらなければ、全員そろえて縮める（render() と同じ決まり）
  const others = view.seats.filter((s) => s.seat !== opts.viewSeat);
  const stripW = Math.min(OPP_W, ...others.map((s) => fitStrip(s, n, OPP_W, STRIP_LEN, "center", FIT)));
  for (const s of view.seats) {
    const p = relPos(s.seat, opts.viewSeat, n, "four");
    const pos = POS[p]!;
    const river = sized(placeAt(el("div", "river-box"), FIXED_2D.river[pos], p), RIVER_W);
    river.append(riverEl(s, tiles, 6, { maxRows: 3, lastRowPx: LAST_ROW_PX, tileW: RIVER_W }));
    table.append(river);
    if (p === 0) continue;
    const strip = sized(placeAt(el("div", "strip seat"), FIXED_2D.hand[pos], p), stripW);
    strip.dataset.seat = String(s.seat);
    const spot: NukiSpot = `fixed-${pos}`;
    strip.append(handGroup(s, n, opts.devMode, tiles, { w: stripW, fit: FIT, exact: true }, seatPlaces(n, "four"), spot));
    const nuki = nukiBeside(s, n, tiles, spot, slotMeldW(3 * (stripW + 1), FIT), 0);
    if (nuki) strip.append(nuki);
    table.append(strip);
  }
  const self = selfHandEl(view, opts, tiles);
  const layers = [table];
  if (opts.selfHand === "table") table.append(self);
  else {
    const front = layer("fx-front");
    front.append(self);
    layers.push(front);
  }
  if (opts.states) for (const l of layers) applyStates(l, opts.states);
  host.replaceChildren(...layers);
  return fixedAnchors((key) => tileQuad(host, key, opts.scale ?? 1));
}

function boxAt(e: HTMLElement, r: Rect): HTMLElement {
  e.classList.add("fx-box");
  e.style.left = `${r.x}px`;
  e.style.top = `${r.y}px`;
  e.style.width = `${r.w}px`;
  e.style.height = `${r.h}px`;
  return e;
}

/**
 * 重ねる表示の、対戦と配信の両方で使う部品を描く（host の中身を置き換える）。rects にない部品は描かない。
 * id は @mj/table-overlay の SHARED_ROWS_2D：dora・sticks・plate-<場所>・shout-<場所>・result
 */
export function paintOverlay(host: HTMLElement, view: TableView, rects: Record<string, Rect>, opts: FixedOptions): void {
  const tiles = beginPaint(opts);
  const n = view.seats.length;
  const turn = turnSeat(view);
  const over = layer("fx-overlay");
  over.style.setProperty("--shout", `${Math.round(RIVER_W * 1.5)}px`);
  if (rects.dora) over.append(boxAt(doraEl(view, DORA_W, tiles), rects.dora));
  if (rects.sticks) {
    const st = el("div", "fx-sticks");
    st.dataset.part = "sticks";
    st.append(sticksEl(view));
    over.append(boxAt(st, rects.sticks));
  }
  for (const s of view.seats) {
    const pos = seatPosOf(s.seat, opts.viewSeat, n);
    const pr = rects[plateId(pos)];
    if (pr) {
      const plate = boxAt(plateEl(view, s, turn, "", opts), pr);
      plate.style.setProperty("--plate-fs", `${plateNameSize(s.name || `席${s.seat}`, s.seat === view.oya)}px`);
      over.append(plate);
    }
    const sr = rects[shoutId(pos)];
    if (sr) {
      const anchor = boxAt(el("div", "shout-anchor"), sr);
      anchor.dataset.shout = String(s.seat);
      over.append(anchor);
    }
  }
  if (rects.result) {
    const w =
      opts.showGameEnd && opts.meta.game_end
        ? gameEndEl(opts.meta, opts.onCloseResult, opts.gameEndButtons, { parts: opts.gameEndParts, note: opts.gameEndNote })
        : opts.showResult && view.result
          ? resultEl(view, tiles, opts.onCloseResult, (x) => !opts.devMode && x !== opts.viewSeat, seatPlaces(n, "four"), opts.resultButtons, opts.aliceShown, opts.resultHora, { stage: opts.resultStage, aliceAll: opts.aliceAll, note: opts.resultNote, chips: opts.resultChips })
          : null;
    if (w) {
      const { x, y } = rects.result;
      w.style.left = `${x}px`;
      w.style.top = `${y}px`;
      w.style.maxHeight = `${2 * Math.min(y, SCREEN.h - y) - 16}px`;
      over.append(w);
    }
  }
  host.replaceChildren(over);
}

export interface FixedScreen extends Placed {
  anchors: Anchors;
}

/**
 * 固定レイアウトの画面を描く：卓 → 手がかりの点 → 置き場所の表（rows）→ 重ねる表示。rows に画面だけの行（対戦の操作・配信のカード）を
 * 足すと、その矩形も返す（部品は画面の側が作って置く）。container は 1920×1080 の要素で、倍率は画面の側が CSS の zoom でかけて scale に渡す
 */
export function renderFixed(container: HTMLElement, view: TableView, opts: FixedOptions, rows: readonly PlaceRow[] = SHARED_ROWS_2D): FixedScreen {
  let [table, over] = [...container.children].filter((e): e is HTMLElement => e instanceof HTMLElement && e.classList.contains("fx-host"));
  if (!table || !over) {
    table = el("div", "fx-host");
    over = el("div", "fx-host fx-host-over");
    container.replaceChildren(table, over);
  }
  const anchors = paintTable(table, view, opts);
  const placed = placeOverlays(anchors, rows);
  paintOverlay(over, view, placed.rects, opts);
  return { ...placed, anchors };
}
