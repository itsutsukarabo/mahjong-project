// 画面の寸法（docs/spec/REPLAY_UI.md §3）。画面の大きさと人数から、牌の大きさと各部の位置を決める。
// すべて整数の CSS px にする（高 DPI でにじませないため。拡大縮小の transform は使わない）。

import { nukiPlace } from "@mj/table-overlay";
import { tableKindNow } from "./table-kind";

export type LayoutKind = "landscape" | "portrait";

export interface Metrics {
  layout: LayoutKind;
  /** 使える領域の幅・高さ */
  width: number;
  height: number;
  n: number;
  /** 河の牌の幅・高さ */
  rw: number;
  rh: number;
  /** 他家の手牌の牌と、手牌の帯の奥行き（加槓は横向きの牌を2枚重ねるので、牌の幅の2倍を取る） */
  ow: number;
  oh: number;
  od: number;
  /** 自分（視点の席）の手牌の牌 */
  hw: number;
  hh: number;
  /** 自分の副露の牌（手牌より小さく） */
  mw: number;
  mh: number;
  /** 手牌の下の帯の高さ */
  bandH: number;
  /** 帯の下の、区画に結び付かない選択肢の一覧の高さ */
  listH: number;
  /** 中央の情報パネルの一辺（横画面は正方形。縦画面は centerW × centerH の縦長） */
  center: number;
  centerW: number;
  centerH: number;
  /** 上下の席の河の枠（局所座標：幅 = 6 枚＋横向き1枚分、高さ = 4 段） */
  riverW: number;
  riverH: number;
  /** 左右の席の河：1段の枚数と枠の奥行き（横画面は上下と同じ 6 枚 × 4 段。縦画面は幅を詰めるため 8 枚 × 3 段） */
  sidePer: number;
  sideDepth: number;
  /** ドラ表示牌の牌の幅 */
  doraW: number;
  /** 中央パネルと河の間 */
  gap: number;
  /** 河・中央パネルの十字の一辺 */
  cross: number;
  /** 盤（河・中央・他家の手牌。自分の手牌は含めない）の幅・高さと、十字の中心 */
  boardW: number;
  boardH: number;
  cx: number;
  cy: number;
  /** 横画面：他家の手牌の帯と十字との間 */
  stripGap: number;
  /** 十字の上の腕の長さ（四麻は河＋間。三麻は上の席が空くので、左の席の名前が入るだけに詰める） */
  topArm: number;
  /** 横画面：左右の他家の手牌の帯の長さと、その中心の y */
  stripLen: number;
  stripCy: number;
  /** 縦画面：他家の1段の高さ */
  oppRowH: number;
  /** 三麻の横画面で、ドラ表示を中央パネルの上（空いた上の腕）に置く（LayoutOptions.doraTop） */
  doraTop: boolean;
  /** 自分の手牌の段（副露の段・手牌・帯・一覧）の高さ */
  selfH: number;
  /** 横画面の自分の副露・抜いた北の置き場（LayoutOptions.selfMelds）。縦画面は "row"（上の段に置く今の形） */
  selfMelds: SelfMelds;
  /** selfMelds が "side" のとき、卓の右の余白に積む副露の牌の幅（余白に加槓が入る大きさ） */
  sideMw: number;
  /** 手牌と晒した牌の置き方（LayoutOptions.handBlock） */
  handBlock: HandBlock;
  /** 副露の枠に入れる副露の形（LayoutOptions.meldFit） */
  meldFit: MeldFit;
}

/**
 * 手牌と晒した牌（副露・抜いた北）の置き方（REPLAY_UI §3.1）。
 * - "ends"：手牌は帯（下の席は行）の始まりの端、晒した牌は反対の端（2026-12-10 の形）
 * - "center"：手牌と晒した牌を 1 つのかたまりにして中央にそろえる（2026-12-12 オーナー）。副露 1 つに手牌 3 枚分の枠を取る
 *   （ポン・槓で手牌が 3 枚減り、枠が 1 つ増えるので、かたまりの幅は変わらない）。ツモ牌の置き場と北の置き場も取っておく
 */
export type HandBlock = "ends" | "center";
/**
 * 副露の枠（手牌 3 枚分）に入れる副露の牌の大きさ（handBlock "center"）。
 * - "kan"（案 A）：大明槓（3 枚＋横向き 1 枚）まで枠に入る大きさ（手牌の約 0.68 倍）。どの鳴きでも晒した牌・手牌は動かない
 * - "pon"（案 B、既定。2026-12-12 オーナーの決定）：ポン・加槓（2 枚＋横向き 1 枚）まで入る大きさ（約 0.87 倍）。暗槓・大明槓は枠からはみ出し、かたまりが広がるので中央に寄せ直す（はみ出した分の半分だけ動く）
 * どちらも面子は決まった隙間でくっつけ、枠の余りは手牌の後ろの 1 か所にまとめる（table.ts の meldBlock）
 */
export type MeldFit = "kan" | "pon";

/**
 * 自分の副露・抜いた北をどこに置くか（横画面）。
 * - "row"：手牌の行の右端（手牌と副露・北の置き場を合わせた幅を卓の中央に。今までの形）
 * - "side"：手牌（14 枚＋ツモ牌）だけを卓の中央にそろえ、副露・北は卓の右の余白に下から上へ積む（配信画面の案 A、2026-12-11）
 * - "above"：手牌だけを卓の中央にそろえ、副露・北は手牌の上の段に、手牌の右端にそろえて置く（配信画面の案 B）
 */
export type SelfMelds = "row" | "side" | "above";

/** 牌の高さ（幅の 1.36 倍、整数） */
export const tileH = (w: number): number => Math.round(w * 1.36);

const RIVER_ROWS = 4;

function base(width: number, height: number, n: number, layout: LayoutKind, rw: number) {
  const rh = tileH(rw);
  const riverW = 6 * rw + (rh - rw) + 6;
  const riverH = RIVER_ROWS * rh + (RIVER_ROWS - 1) * 2;
  const gap = Math.max(3, Math.round(rw * 0.15));
  const center = riverW;
  const cross = center + 2 * (gap + riverH);
  return { width, height, n, layout, rw, rh, riverW, riverH, gap, center, centerW: center, centerH: center, sidePer: 6, sideDepth: riverH, doraW: rw, cross };
}

/**
 * 横画面：盤の左右（と四麻なら上）に他家の手牌の帯、盤の下に自分の手牌と帯。
 * 河の牌の幅を大きい方から試し、全体が入る最大のものを使う
 */
function landscape(width: number, height: number, n: number, opts: LayoutOptions): Metrics {
  const doraTop = !!opts.doraTop && n === 3;
  for (let rw = opts.maxRiver ?? 40; rw >= 12; rw--) {
    const b = base(width, height, n, "landscape", rw);
    // 三麻の上の腕は名前が入るだけ（72px）。ドラ表示を置くなら牌1枚の高さ＋余白まで広げる
    const topArm = n === 4 ? b.gap + b.riverH : Math.min(b.gap + b.riverH, doraTop ? Math.max(72, b.rh + 16) : 72);
    const armsH = topArm + b.center + b.gap + b.riverH;
    const ow = Math.min(rw, Math.floor(armsH / (opts.oppUnits ?? 21)));
    const oh = tileH(ow);
    const od = Math.max(oh, 2 * ow);
    const stripGap = Math.max(4, Math.round(rw * 0.3));
    const top = n === 4 ? od + stripGap : 0;
    const boardW = b.cross + 2 * (od + stripGap);
    const boardH = top + armsH + 4;
    const hw = Math.min(Math.round(rw * 1.5), Math.floor(width / 21));
    const hh = tileH(hw);
    const mw = Math.round(hw * 0.78);
    const mh = tileH(mw);
    const bandH = Math.max(40, Math.round(hh * 0.62));
    const listH = 34;
    const selfMelds = opts.selfMelds ?? "row";
    // 案 B：手牌の上に副露の段（加槓の 2 段が入る高さ）を足す
    const selfH = hh + bandH + listH + 10 + (selfMelds === "above" ? 2 * mw + 6 + 4 : 0);
    // 案 A：卓の右の余白（盤の右端から画面の右端まで）に、一番広い加槓（3 枚＋横向き 1 枚）が入る牌の幅
    const margin = Math.floor((width - boardW) / 2) - 8;
    const sideMw = Math.max(12, Math.min(mw, Math.floor((margin - 3) / (3 + 1.36))));
    // 北以外も抜く卓：他家（左右の席）の抜いた牌の欄を帯の外の側に出すので、盤の左右に牌の高さと間の分の余白を残す。
    // 三麻・四麻とも（オーナー 2026-12-28）。四麻の上の席は帯の続きに出す（today-opponent-top）ので、高さは変えない
    const beside = tableKindNow().nukiMany ? tileH(slotMeldW(3 * (ow + 1), opts.meldFit ?? "pon")) + (nukiPlace("today-opponent").gap ?? 0) : 0;
    if (boardW + 2 * beside <= width && boardH + selfH <= height) {
      const cy = top + topArm + Math.round(b.center / 2);
      const stripLen = n === 4 ? b.cross : armsH;
      const stripCy = n === 4 ? cy : top + Math.round(armsH / 2);
      return { ...b, ow, oh, od, hw, hh, mw, mh, bandH, listH, boardW, boardH, cx: Math.round(boardW / 2), cy, stripGap, topArm, stripLen, stripCy, oppRowH: 0, selfH, doraTop, selfMelds, sideMw, handBlock: opts.handBlock ?? "center", meldFit: opts.meldFit ?? "pon" };
    }
  }
  return portrait(width, height, n, opts);
}

/**
 * 縦画面：上に他家の段（1席1段、横向きにしない）、真ん中に河と中央パネルの十字、下に自分の副露の段・手牌・帯・一覧。
 * 幅を決めるのは左右の河の奥行きなので、左右の河は 8 枚 × 3 段にして浅くし、中央パネルを縦長にする（REPLAY_UI §3.2）。
 * 三麻は上の席がないので、上の腕はドラ表示牌の高さだけにする。河の牌を大きい方から試し、入る最大のものを使い、
 * 余った高さは帯に回す（72px まで）
 */
function portrait(width: number, height: number, n: number, opts: LayoutOptions = {}): Metrics {
  const ow = Math.max(12, Math.min(24, Math.floor((width - 8) / 20)));
  const oh = tileH(ow);
  const od = Math.max(oh, 2 * ow);
  const oppRowH = 16 + od + 2;
  const hw = Math.max(16, Math.min(40, Math.floor((width - 8) / 14.8)));
  const hh = tileH(hw);
  const mw = Math.round(hw * 0.78);
  const mh = tileH(mw);
  const band0 = Math.max(48, Math.round(hh * 1.3));
  const listH = 34;
  const self0 = 2 * mw + 4 + hh + band0 + listH + 10;
  const fit = (rw: number, sidePer: 6 | 8) => {
    const b = base(width, height, n, "portrait", rw);
    const sideDepth = sidePer === 8 ? 3 * b.rh + 2 * 2 : b.riverH;
    const centerW = b.riverW;
    const centerH = Math.max(centerW, sidePer * rw + (b.rh - rw) + 6);
    const boardW = centerW + 2 * (b.gap + sideDepth);
    const corner = b.gap + sideDepth;
    // ドラ表示牌：四麻は左上の隅（5 枚が1段に入る幅）、三麻は詰めた上の腕
    const doraW = n === 4 ? Math.min(rw, Math.floor((corner - 6) / 5)) : rw;
    const topArm = n === 4 ? b.gap + b.riverH : 16 + tileH(doraW) + 4;
    const boardH = topArm + centerH + b.gap + b.riverH + 4;
    const used = (n - 1) * oppRowH + boardH + self0 + 2 * (n + 1);
    const bandH = Math.min(72, band0 + Math.max(0, height - used));
    const selfH = self0 - band0 + bandH;
    const m: Metrics = {
      ...b, centerW, centerH, sidePer, sideDepth, doraW, ow, oh, od, hw, hh, mw, mh, bandH, listH, boardW, boardH,
      cx: Math.round(boardW / 2), cy: topArm + Math.round(centerH / 2), stripGap: 0, topArm, stripLen: 0, stripCy: 0, oppRowH, selfH, doraTop: false, selfMelds: "row", sideMw: mw, handBlock: opts.handBlock ?? "center", meldFit: opts.meldFit ?? "pon",
    };
    return { m, ok: boardW <= width && used <= height };
  };
  // 左右の河を 8 枚 × 3 段（中央パネルが縦長）にするか、6 枚 × 4 段（正方形）にするかは、河の牌が大きくなる方
  // （四麻は上の河と他家 3 段で高さが足りないので、多くは正方形になる）
  for (let rw = 40; rw > 10; rw--) {
    const square = fit(rw, 6);
    if (square.ok) return square.m;
    const tall = fit(rw, 8);
    if (tall.ok) return tall.m;
  }
  return fit(10, 6).m;
}

/** 縦長（幅 < 高さ × 0.8）か幅 700 未満なら縦画面の配置 */
export function chooseLayout(width: number, height: number): LayoutKind {
  return width < 700 || width < height * 0.8 ? "portrait" : "landscape";
}

export interface LayoutOptions {
  /** 河の牌の幅の上限（既定 40px。配信画面の 1920×1080 のように広い画面で大きくするとき） */
  maxRiver?: number;
  /** 三麻の横画面で、ドラ表示を左上の隅でなく中央パネルの上（空いた上の腕）に置く（配信画面） */
  doraTop?: boolean;
  /**
   * 横画面の他家の手牌の帯の長さを、牌の幅の何枚分にするか（既定 21：槓 4 つでも入る）。小さくすると他家の牌が大きくなる
   * （配信画面の 1280×720、REPLAY_UI §7.3）。帯に入りきらない席があれば、他家の牌を全員そろえて縮める（table.ts の fitStrip）
   */
  oppUnits?: number;
  /** 自分の副露・抜いた北の置き場（既定 "row"。SelfMelds） */
  selfMelds?: SelfMelds;
  /** 手牌と晒した牌の置き方（既定 "center"。HandBlock） */
  handBlock?: HandBlock;
  /** 副露の枠に入れる副露の形（既定 "pon"＝案 B、2026-12-12 オーナーの決定。MeldFit） */
  meldFit?: MeldFit;
}

/** 晒した面子どうし・面子と北の間の隙間の下限（px）：枠の幅の 3%、2px 以上（handBlock "center"、2026-12-12 オーナー：面子はくっつける） */
export const meldGapMin = (slot: number): number => Math.max(2, Math.round(slot * 0.03));

/** 枠に合わせる副露の形の幅：kan は大明槓（3 枚＋横向き 1 枚）、pon はポン・加槓（2 枚＋横向き 1 枚） */
const fitWidth = (w: number, fit: MeldFit): number => (fit === "kan" ? 3 : 2) * w + tileH(w);

/** 副露の枠（幅 slot px）に入る副露の牌の幅：枠に合わせる形（fitWidth）と隙間の下限（meldGapMin）が入る一番大きい幅 */
export function slotMeldW(slot: number, fit: MeldFit): number {
  let x = Math.floor(slot / 2);
  while (x > 6 && fitWidth(x, fit) + meldGapMin(slot) > slot) x--;
  return x;
}

/**
 * 面子の後ろの隙間（px）：枠の幅から、枠に合わせる形の幅を引いた残り。どの面子の後ろにも同じ幅を置く（面子どうし・面子と北の間）。
 * 枠に合わせる形の副露（案 B のポン・加槓、案 A の大明槓）は、隙間を含めてちょうど枠の幅になる
 */
export function slotMeldGap(slot: number, fit: MeldFit): number {
  return slot - fitWidth(slotMeldW(slot, fit), fit);
}

export function computeMetrics(width: number, height: number, n: number, layout: LayoutKind = chooseLayout(width, height), opts: LayoutOptions = {}): Metrics {
  return layout === "landscape" ? landscape(width, height, n, opts) : portrait(width, height, n, opts);
}

/**
 * 席を画面のどこに置くか。"skip-top"：三麻はいつも上を空ける（今までの形、既定）／"four"：三麻も 4 人の卓の 4 つの場所に座り、
 * 北の席が空く（固定レイアウト、GAME_UI §9.10「空席の 3 つの形」。自分が席 0 なら左、1 なら上、2 なら右が空く）。四麻はどちらも同じ
 */
export type Seating = "skip-top" | "four";

/** 席の位置（視点の席からの相対。0 = 下、1 = 右（下家）、2 = 上（対面）、3 = 左（上家））。三麻は 0・1・3 を使う（上を空ける。seating "four" を除く） */
export function relPos(seat: number, viewSeat: number, n: number, seating: Seating = "skip-top"): 0 | 1 | 2 | 3 {
  if (seating === "four") return ((seat - viewSeat + 4) % 4) as 0 | 1 | 2 | 3;
  const r = (seat - viewSeat + n) % n;
  if (n === 3) return r === 0 ? 0 : r === 1 ? 1 : 3;
  return r as 0 | 1 | 2 | 3;
}

/** 位置ごとの回転（その席から見て正しい向きになるように） */
export const ROT: Record<0 | 1 | 2 | 3, number> = { 0: 0, 1: -90, 2: 180, 3: 90 };
/** 位置ごとの、十字の中心から見た向き */
export const DIR: Record<0 | 1 | 2 | 3, [number, number]> = { 0: [0, 1], 1: [1, 0], 2: [0, -1], 3: [-1, 0] };

/**
 * 卓の席の場所の数。鳴いた牌の横向き（meldLayout の n）は、鳴いた人から見て牌を出した人がどこに座っているかで決める（2026-12-13 オーナー）：
 * 固定レイアウト（four）は三麻でも 4 人の卓の場所に座るので、東と西は向かい（真ん中の牌が横）。今までの配置は上がいつも空くので左右の 2 通り
 */
export const seatPlaces = (n: number, seating: Seating): number => (seating === "four" ? 4 : n);
