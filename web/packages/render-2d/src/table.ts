// 卓を描く（DOM）。卓の状態（WASM の TableView）と画面の寸法（layout.ts）から要素を作るだけで、
// 和了判定・点数計算・合法手の判定はしない（原則1）。配置は docs/spec/REPLAY_UI.md §3。
import type { Chips, ReplayMeta, SeatView, TableView } from "@mj/log-types";
import { type AnnotationLayout, type ChoiceView, type ResultStage, type SelectionMode, bandSlots, meldLayout, placeKey } from "@mj/table-model";
import { type NukiSpot, nukiPlace } from "@mj/table-overlay";
import { nukiCellsNow, nukiTable } from "./table-kind";
import { WIND_JA, actionLabel, pct } from "./labels";
import { DIR, type HandBlock, type MeldFit, type Metrics, ROT, type Seating, relPos, slotMeldGap, slotMeldW, tileH } from "./layout";
import { el, meldEl } from "./dom";
import { type GameEndParts, type ResultButton, gameEndEl, resultEl } from "./result";
import { type TileStates, applyStates } from "./states";
import { type TileRenderer, tilesNow } from "./tiles";

export interface AiOptions {
  /** 表示するか（配信で切るため） */
  show: boolean;
  /** 視点の席のこの時点の注釈（なければ null） */
  annotation: AnnotationLayout | null;
  /** 牌譜の選び方（抽選・最大確率） */
  mode: SelectionMode | null;
  /** この時点で注釈のある、視点以外の席 */
  otherSeats: number[];
  /** 注釈ファイルが読み込まれているか */
  loaded: boolean;
}

export interface RenderOptions {
  /** 全員の手牌を表示する（開発者モード）。false なら下の席以外は伏せる */
  devMode: boolean;
  /** 下に置く席（視点の席） */
  viewSeat: number;
  metrics: Metrics;
  meta: ReplayMeta;
  ai: AiOptions;
  /** 局の結果の窓を出すか */
  showResult: boolean;
  /** 対局の終わりの窓を出すか */
  showGameEnd: boolean;
  tiles?: TileRenderer;
  onCloseResult?: () => void;
  /** 局の結果の窓の下のボタン（GAME_UI §8.4-12）。渡さなければ今までの「閉じる」（onCloseResult を呼ぶ） */
  resultButtons?: ResultButton[];
  /** 全部出している和了のアリスを何こま目まで見せるか（GAME_UI §10.1.11、fever-win.ts）。省けば全部 */
  aliceShown?: number;
  /** 同時のロンで、何人目の和了（result.horas の番号、0 から）の窓を出すか（REPLAY_UI §5.3）。省けば今までどおり最後の和了を全部出す */
  resultHora?: number;
  /** 対局の終わりの窓の下のボタン。渡さなければ今までの「閉じる」 */
  gameEndButtons?: ResultButton[];
  /** 対局の終わりの窓に入れる要素（before は見出しと順位の表の間、after は表とボタンの列の間。渡すと窓が広くなる。対戦の ③-5）。中の見た目は渡す側が持つ */
  gameEndParts?: GameEndParts;
  /** 対局の終わりの窓のボタンの列の左に小さく出す字（resultNote と同じ見た目） */
  gameEndNote?: string;
  /** 結果の窓の演出の進み（GAME_FRIEND_FLOW §7.1、対戦の窓。ResultShow の before() の値）。渡すと裏ドラ・アリスをこの形にし、点は done まで見せない。aliceShown より先 */
  resultStage?: ResultStage;
  /** アリスを 15 枚まで全部、8 枚ずつの段で見せる（resultStage を渡した時の既定は true。配信は今の 7 こまのまま） */
  aliceAll?: boolean;
  /** 結果の窓のボタンの列の左に小さく出す字（「ほかの人を待っています」） */
  resultNote?: string;
  /** 結果の窓に出す、その局の祝儀（table-model の endChips。kyoku_end の卓にしかないので、和了・流局の行の窓には外から渡す）。省けば卓の chips */
  resultChips?: Chips | null;
  onSwitchSeat?: (seat: number) => void;
  /** 名札に「段位 —」を出さない席（段位のない打ち手：AI・ボット。配信画面） */
  rankless?: number[];
  /** ツモった牌でした暗槓：`席:副露の番号` → ツモった牌（表の 1 枚をツモった牌として見せる。ReplayModel.ankanDrawn） */
  ankanDrawn?: Record<string, string>;
  /**
   * 河のツモ切りの牌の色（GAME_UI §4）：`stay`（観戦の画面。ずっと少し暗い、既定）／`flash`（対戦モード。ここでは暗くせず、
   * 置いたときに Flashes で 2 秒・0.2 秒だけ色を変える。class は river-tsumogiri-flash）
   */
  tsumogiriDim?: "stay" | "flash";
  /** 席 → 名札に出す段位の文字（GAME_UI §9.14-1）。渡した席は「段位 —」の代わりにこの文字を出す（rankless より先）。渡さなければ今までのまま */
  ranks?: Record<number, string>;
  /** 本場・供託をどこに出すか（GAME_UI §9.14-2）：中央の板（既定）か、ドラ表示のかたまり（中央の板からは消す） */
  sticks?: SticksPlace;
  /** 牌ごとの状態（GAME_UI §9.19-5）：牌のキー（placeKey）→ 選べる・選べない・選んでいる・鳴かれる。既定はなし */
  states?: TileStates;
  /** 画面全体に CSS の zoom でかけた倍率（既定 1）。一枚絵の牌の大きさの段を、見える大きさで選ぶ */
  scale?: number;
}

export type SticksPlace = "center" | "dora";

/** 要素の大きさと位置を、盤の座標の中心 (x, y) と回転で決める（回転は要素の中心のまわり） */
export function place(e: HTMLElement, x: number, y: number, w: number, h: number, rot = 0): HTMLElement {
  e.style.left = `${Math.round(x - w / 2)}px`;
  e.style.top = `${Math.round(y - h / 2)}px`;
  e.style.width = `${w}px`;
  e.style.height = `${h}px`;
  if (rot) {
    e.style.transform = `rotate(${rot}deg)`;
    e.dataset.rot = String(rot);
  }
  return e;
}

/** 今描いている卓の牌の描き方（render の頭で決める。sized が一枚絵の大きさの段を選ぶのに使う） */
let activeTiles: TileRenderer | null = null;
/** 今描いている卓の、ツモった牌でした暗槓（RenderOptions.ankanDrawn） */
let activeAnkanDrawn: Record<string, string> = {};
export const drawnOf = (seat: number, i: number): string | undefined => activeAnkanDrawn[`${seat}:${i}`];
/** 今描いている卓の、河のツモ切りの色（RenderOptions.tsumogiriDim） */
let activeTsumogiriDim: "stay" | "flash" = "stay";
/** 今描いている画面の倍率（RenderOptions.scale） */
let activeScale = 1;

/** 描き始めに、その回の描き方を決める（render と固定レイアウトの paintTable・paintOverlay が最初に呼ぶ） */
export function beginPaint(opts: Pick<RenderOptions, "tiles" | "ankanDrawn" | "tsumogiriDim" | "scale">): TileRenderer {
  const tiles = opts.tiles ?? tilesNow();
  activeTiles = tiles;
  activeAnkanDrawn = opts.ankanDrawn ?? {};
  activeTsumogiriDim = opts.tsumogiriDim ?? "stay";
  activeScale = opts.scale ?? 1;
  return tiles;
}

/** 牌の大きさを CSS の変数にする（その中の .tile がこの大きさになる）。一枚絵で描くなら、その大きさに合う段も */
export function sized(e: HTMLElement, w: number): HTMLElement {
  e.style.setProperty("--tw", `${w}px`);
  e.style.setProperty("--th", `${tileH(w)}px`);
  for (const [k, v] of Object.entries(activeTiles?.vars?.(w, activeScale) ?? {})) e.style.setProperty(k, v);
  return e;
}

/**
 * 他家の手牌の帯の中身の長さ（px）：手牌・ツモ牌・副露（横向きの牌は高さの分）・抜いた北。style.ts の間隔と同じ数え方。
 * 手牌は「13 − 3 × 副露の数」枚とツモ牌 1 枚の形で数える（ツモ・鳴いた直後で牌の大きさが変わらないように。
 * 変わるのは副露・北抜きが増えたときだけ）
 */
/**
 * 抜いた牌の置き場を前もって取っておく卓か：北抜きのある卓（table-model の nukiCells が 0 でない、kita.mode が "none" でない）。
 * 三麻か四麻かでは決めない（オーナー 2026-12-28。四麻の北抜きでも、北を抜いて副露が動かないように）。天鳳三麻は取り、天鳳四麻は取らない（前と同じ）
 */
export const keepsNorth = (): boolean => nukiTable();

export function stripLength(s: SeatView, n: number, w: number, block: HandBlock = "ends", fit: MeldFit = "kan"): number {
  if (block === "center") {
    // 1 つのかたまり：手牌 13 枚分とツモ牌の置き場（副露 1 つで手牌 3 枚分が副露の枠になるので、合わせた長さは変わらない）。
    // 枠からはみ出す副露（案 B の暗槓・大明槓）はその分だけ長い。面子は後ろの隙間（slotMeldGap）ごと数える
    const slot = 3 * (w + 1);
    const mw = slotMeldW(slot, fit);
    const gap = slotMeldGap(slot, fit);
    let len = 13 * (w + 1) - 1 + w * 1.35 + w * 0.3;
    for (const m of s.melds) len += Math.max(0, meldWidth(m, s.seat, n, mw) + gap - slot);
    if (s.kita.length > 0 || keepsNorth()) len += mw + 29;
    return len;
  }
  const h = tileH(w);
  const k = Math.max(13 - 3 * s.melds.length, s.hand.length - (s.drawn === null ? 1 : 0));
  let len = k * w + Math.max(0, k - 1);
  len += 1 + w * 1.35;
  len += w * 0.3; // 手牌と副露の間（副露がなくても枠はある）
  s.melds.forEach((m, i) => {
    if (i > 0) len += 4;
    for (const slot of meldLayout(m, s.seat, n)) len += slot.some((t) => t.sideways) ? h : w;
  });
  // 北 1 枚と「×枚数」。北抜きのある卓は北を抜く前から置き場を取っておく（抜いたときに副露が動かないように。kitaSlot）
  if (s.kita.length > 0 || keepsNorth()) len += w * 0.3 + w + 2 + 3 + 24;
  return len;
}

/** 副露の幅（px）：牌の幅 mw の牌を並べた幅（横向きの牌・加槓の重ねは高さの分。dom.ts の meldEl と同じ並び） */
export function meldWidth(m: SeatView["melds"][number], seat: number, n: number, mw: number): number {
  let x = 0;
  for (const slot of meldLayout(m, seat, n)) x += slot.some((t) => t.sideways) ? tileH(mw) : mw;
  return x;
}

/**
 * 1 つのかたまり（REPLAY_UI §3.1、2026-12-12）の副露の置き方：面子は後ろに決まった隙間（gap）を置いてくっつけ（面子どうし・面子と北の間）、
 * 枠（手牌 3 枚分）の余りは面子の間に置かず、手牌の後ろの 1 か所にまとめる（spare）。手牌の置き場はその分だけ広い。
 * 手牌の置き場＋面子と隙間の幅は副露の数によらず「手牌 13 枚＋ツモ牌の置き場」なので、ツモ・打牌・北抜き・鳴きで牌が動かない
 * （枠からはみ出す副露〔案 B の暗槓・大明槓〕だけはかたまりが広がる）
 */
export function meldBlock(s: SeatView, n: number, slot: number, fit: MeldFit): { mw: number; gap: number; spare: number } {
  const mw = slotMeldW(slot, fit);
  const gap = slotMeldGap(slot, fit);
  let spare = 0;
  for (const m of s.melds) spare += Math.max(0, slot - meldWidth(m, s.seat, n, mw) - gap);
  return { mw, gap, spare };
}

/** 帯に入る牌の幅：既定の幅で入らなければ、入るまで 1px ずつ縮める */
export function fitStrip(s: SeatView, n: number, w: number, len: number, block: HandBlock = "ends", fit: MeldFit = "kan"): number {
  let x = w;
  while (x > 8 && stripLength(s, n, x, block, fit) > len - 2) x--;
  return x;
}

/**
 * 抜いた牌の欄（REPLAY_UI §3.1.1）：抜いた順に 1 枚ずつ、どれも同じ大きさで。その卓で抜ける牌の一番多い数（nukiCellsNow、
 * 天鳳三麻 4・フィーバー三麻 8）を先に取っておく。北抜きのある卓は全部この形（Q-配信-12 の答え、オーナー 2027-01-02 07:50。
 * 前の北だけの卓の「最後の 1 枚と ×枚数」は、色の牌を抜いた後に黒の北を抜くと色の牌が見えなくなった）。
 * 並べ方・置く所は table-overlay の nukiPlace の表だけで決まる
 */
export function nukiGrid(s: SeatView, tiles: TileRenderer, cols: number): HTMLElement {
  const grid = el("span", "nuki");
  grid.dataset.part = "nuki";
  grid.dataset.count = String(s.kita.length);
  grid.style.setProperty("--nuki-cols", String(cols));
  for (let i = 0; i < Math.max(nukiCellsNow(), s.kita.length); i++) {
    const t = s.kita[i];
    const cell = el("span", t === undefined ? "nuki-cell nuki-empty" : "nuki-cell");
    if (t !== undefined) cell.append(tiles.render(t, { key: placeKey({ kind: "kita", seat: s.seat, index: i }) }));
    grid.append(cell);
  }
  return grid;
}

/** 副露の隣の、抜いた牌の置き場。欄を帯の隣の列に出す席（beside。nukiBeside）では、今の三麻と同じ幅の空きだけを置く */
function nukiSlot(s: SeatView, tiles: TileRenderer, spot: NukiSpot): HTMLElement {
  const { at, cols } = nukiPlace(spot);
  const box = el("span", `kita nuki-${at}`);
  if (at.startsWith("beside")) return box;
  box.dataset.part = "kita";
  box.append(nukiGrid(s, tiles, cols));
  box.style.setProperty("--nuki-cols", String(cols));
  return box;
}

/**
 * 手牌の帯の隣の列に出す、抜いた牌の欄（帯の要素の中に絶対位置で置く）。w は副露の牌の幅、rest は副露のない帯の、中身の後ろの余り。
 * 帯の端からの距離で置くので、副露・槓が増えても動かない。欄を帯の隣に出さない席・北だけを抜く卓では null
 */
export function nukiBeside(s: SeatView, n: number, tiles: TileRenderer, spot: NukiSpot, w: number, rest: number): HTMLElement | null {
  const p = nukiPlace(spot);
  if (!nukiTable() || !p.at.startsWith("beside")) return null;
  const grid = sized(nukiGrid(s, tiles, p.cols), w);
  grid.classList.add("nuki-beside");
  grid.style.right = `${p.end ?? rest}px`;
  grid.style[p.at === "beside-inner" ? "bottom" : "top"] = `calc(100% + ${p.gap ?? 0}px)`;
  return grid;
}

/**
 * 抜いた牌の置き場：北抜きのある卓（keepsNorth）は、抜く前から欄を取っておく（2026-12-10 オーナー：北を抜いても、今ある副露・晒した牌が
 * 動かないように）。北抜きのない卓（天鳳四麻）は置かない（牌譜に抜いた牌があれば、その枚数の欄）。置き場の表（table-overlay の nukiPlace）に
 * 場所のある形は、三麻・四麻・北だけの卓とも、その表の欄（オーナー 2026-12-28、Q-配信-12 の答え 2027-01-02）。場所のない形（スマホの縦画面）は、
 * 今の北の置き場から右へ 1 段に並べる（nuki-row と同じ）。n は呼ぶ側との形をそろえるために残す
 */
export function kitaSlot(s: SeatView, n: number, tiles: TileRenderer, spot?: NukiSpot, rows = 1): HTMLElement | null {
  if (!keepsNorth() && s.kita.length === 0) return null;
  if (spot) return nukiSlot(s, tiles, spot);
  // rows が 2 の所（スマホの縦画面の自分の段・固定の画面の自分の欄で欄が 4 枚までの卓。上に牌 1 枚分の空きがある）は、下の段をそろえて
  // 上へ 2 段に積む。置き場の幅は前の北の置き場のまま（.kita の幅。手牌・副露を動かさない。Q-配信-13 の答え B、オーナー 2027-01-02 10:50）
  const cols = Math.ceil(Math.max(nukiCellsNow(), s.kita.length) / rows);
  const box = el("span", rows > 1 ? "kita nuki-stack" : "kita nuki-row");
  box.dataset.part = "kita";
  box.append(nukiGrid(s, tiles, cols));
  box.style.setProperty("--nuki-cols", String(cols));
  return box;
}

/**
 * 他家の手牌の帯（手牌・ツモ牌・副露・抜いた北）。手牌は帯の始まりの端にそろえ、ツモ牌はその後ろに少し離して置く。
 * 副露と抜いた北は反対の端にそろえ（exposed、margin-left: auto）、増えるときは手牌の側へ伸びる。牌の数が変わっても、
 * 残っている手牌と今ある晒した牌は動かない（2026-12-10 オーナー。手出しで抜けた所を詰めるのは GAME_UI §2.1 のとおり）。
 * places は席の場所の数（seatPlaces。鳴いた牌の横向きを決める）
 */
export function handGroup(s: SeatView, n: number, show: boolean, tiles: TileRenderer, block?: { w: number; fit: MeldFit; exact?: boolean }, places = n, spot?: NukiSpot): HTMLElement {
  const row = el("div", block ? "hand-group hand-group-center" : "hand-group");
  const hand = el("span", "hand");
  hand.dataset.part = "hand";
  // 局が続く和了の後は、伏せている席でも手を表で見せる（卓の状態の hand_open、牌譜 0.9。印も枠も付けない。オーナー 2026-12-18）。
  // 見えない人のツモは卓の状態で "?" のまま来るので、そのまま裏で描く
  if (s.hand_open) show = true;
  s.hand.forEach((t, i) => hand.append(tiles.render(show ? t : "?", { key: placeKey({ kind: "hand", seat: s.seat, index: i }) })));
  if (s.drawn !== null) {
    hand.append(tiles.render(show ? s.drawn : "?", { classes: ["tile-drawn"], key: placeKey({ kind: "drawn", seat: s.seat }) }));
  }
  row.append(hand);
  const exposed = el("span", "exposed");
  const melds = el("span", "melds");
  melds.dataset.part = "melds";
  s.melds.forEach((m, i) => melds.append(meldEl(m, s.seat, places, tiles, placeKey({ kind: "meld", seat: s.seat, index: i }), placeKey({ kind: "kakan", seat: s.seat, index: i }), drawnOf(s.seat, i))));
  exposed.append(melds);
  const k = kitaSlot(s, n, tiles, spot);
  if (k) exposed.append(k);
  row.append(exposed);
  if (block) {
    // 1 つのかたまりを中央に（REPLAY_UI §3.1、2026-12-12）：手牌は「13 − 3 × 副露の数」枚とツモ牌の置き場の幅を取り、
    // 副露は 1 つに手牌 3 枚分の枠（牌の間の 1px を含む）。面子は決まった隙間でくっつけ、枠の余りは手牌の後ろに（meldBlock）
    const slot = 3 * (block.w + 1);
    const b = meldBlock(s, n, slot, block.fit);
    const left = Math.max(0, 13 - 3 * s.melds.length);
    // ツモ牌の置き場：exact（固定レイアウト）はツモ牌の前の 1px も数えて切り上げる（今までの数え方では 1px ほど足りず、ツモで帯が 1px 未満動く）
    const drawn = block.exact ? Math.ceil(block.w * 1.35 + 1) : Math.round(block.w * 1.35);
    hand.style.minWidth = `${left * (block.w + 1) - 1 + drawn + b.spare}px`;
    sized(exposed, b.mw);
    exposed.style.setProperty("--meld-gap", `${b.gap}px`);
  }
  return row;
}

/** 河の段の決まり（固定レイアウト、GAME_UI §9.10）：maxRows 段目は折り返さずに伸ばす。この段が lastRowPx より長くなれば牌を重ねて詰める */
export interface RiverRows {
  maxRows: number;
  lastRowPx: number;
  tileW: number;
}

export function riverEl(s: SeatView, tiles: TileRenderer, perRow = 6, rows?: RiverRows): HTMLElement {
  const river = el("div", "river");
  river.dataset.part = "river";
  river.dataset.seat = String(s.seat);
  let row = el("div", "river-row");
  s.river.forEach((r, i) => {
    if (i > 0 && i % perRow === 0 && (!rows || i < perRow * rows.maxRows)) {
      river.append(row);
      row = el("div", "river-row");
    }
    const classes = [r.tsumogiri ? (activeTsumogiriDim === "flash" ? "river-tsumogiri-flash" : "river-tsumogiri") : "river-tedashi"];
    if (r.called) classes.push("river-called");
    if (r.ron) classes.push("river-ron");
    // 局が続くツモ和了の後にツモ切りした和了牌（卓の状態の tsumo_hora、牌譜 0.9）。ロンの牌と同じ赤い枠（オーナー 2026-12-18）
    if (r.tsumo_hora) classes.push("river-tsumo-hora");
    if (r.riichi) classes.push("river-riichi");
    row.append(tiles.render(r.pai, { sideways: r.riichi, dim: r.called, classes, key: placeKey({ kind: "river", seat: s.seat, index: i }) }));
  });
  river.append(row);
  if (rows) {
    const last = s.river.slice(perRow * (rows.maxRows - 1));
    const len = last.reduce((a, r) => a + (r.riichi ? tileH(rows.tileW) : rows.tileW), 0) + last.length - 1;
    if (len > rows.lastRowPx) {
      // 22 枚を超えた（GAME_UI §9.10）：この段の牌を同じ幅ずつ重ねて枠に収める
      const back = (len - rows.lastRowPx) / (last.length - 1);
      for (const t of [...row.children].slice(1)) (t as HTMLElement).style.marginLeft = `${-back}px`;
    }
  }
  return river;
}

/** 名前などのプレイヤー情報（控えめに。段位は牌譜にまだないので、文字を渡さなければ枠だけ） */
export function plateEl(view: TableView, s: SeatView, turn: number | null, arrow = "", opts: Pick<RenderOptions, "ranks" | "rankless"> = {}): HTMLElement {
  const p = el("div", "plate");
  p.dataset.seat = String(s.seat);
  if (turn === s.seat) p.classList.add("plate-turn");
  const wind = el("span", s.seat === view.oya ? "plate-wind plate-oya" : "plate-wind", WIND_JA[s.wind] ?? s.wind);
  const l1 = el("span", "plate-line");
  const name = el("span", "plate-name", s.name || `席${s.seat}`);
  name.title = name.textContent ?? ""; // 切れたときに全部の名前を出す（GAME_UI §8.4-2）
  l1.append(...(arrow ? [el("span", "plate-arrow", arrow)] : []), wind, name);
  const l2 = el("span", "plate-line");
  const rank = opts.ranks?.[s.seat] ?? (opts.rankless?.includes(s.seat) ? null : "段位 —");
  if (rank !== null) l2.append(el("span", "plate-rank", rank));
  if (s.riichi) l2.append(el("span", "plate-riichi", "立直"));
  p.append(l1, l2);
  return p;
}

/** 手番の席：この時点で行動した席、なければツモ牌を持つ席 */
export function turnSeat(view: TableView): number | null {
  if (view.actor !== null) return view.actor;
  return view.seats.find((s) => s.drawn !== null)?.seat ?? null;
}

/** 本場・供託（棒と数） */
export function sticksEl(view: TableView): HTMLElement {
  const sticks = el("div", "center-sticks");
  sticks.append(el("span", "stick stick-honba"), el("span", "", `${view.honba}`), el("span", "stick stick-riichi"), el("span", "", `${view.kyotaku}`));
  sticks.title = `${view.honba}本場・供託 ${view.kyotaku}`;
  return sticks;
}

export function centerEl(
  view: TableView,
  m: Pick<Metrics, "cx" | "cy" | "centerW" | "centerH">,
  viewSeat: number,
  turn: number | null,
  sticks: SticksPlace = "center",
  seating: Seating = "skip-top",
): HTMLElement {
  const c = place(el("div", "center"), m.cx, m.cy, m.centerW, m.centerH);
  c.dataset.part = "center";
  c.style.setProperty("--c", `${Math.min(m.centerW, m.centerH)}px`);
  const mid = el("div", "center-mid");
  mid.append(
    el("div", "center-kyoku", `${WIND_JA[view.bakaze] ?? view.bakaze}${view.kyoku}局`),
    el("div", "center-remain", `残り ${view.live_remaining}`),
  );
  if (sticks === "center") mid.append(sticksEl(view));
  c.append(mid);
  const eh = Math.max(16, Math.round(Math.min(m.centerW, m.centerH) * 0.17));
  for (const s of view.seats) {
    const p = relPos(s.seat, viewSeat, view.seats.length, seating);
    const [dx, dy] = DIR[p];
    // 上下の辺は幅 centerW、左右の辺は高さ centerH。角で隣の辺と重ならない長さにする
    const side = dx === 0 ? m.centerW : m.centerH;
    const ew = Math.round(Math.min(side * 0.8, side - 2 * eh - 4));
    const d = (dx === 0 ? m.centerH : m.centerW) / 2 - eh / 2 - 1;
    const edge = place(el("div", "edge"), m.centerW / 2 + dx * d, m.centerH / 2 + dy * d, ew, eh, ROT[p]);
    edge.dataset.seat = String(s.seat);
    edge.style.fontSize = `${Math.round(eh * 0.62)}px`;
    if (turn === s.seat) edge.classList.add("edge-turn");
    const wind = el("span", s.seat === view.oya ? "edge-wind edge-oya" : "edge-wind", WIND_JA[s.wind] ?? s.wind);
    if (s.seat === view.oya) wind.title = "親";
    edge.append(wind, el("span", "edge-score", s.score.toLocaleString("ja-JP")));
    if (s.riichi) edge.append(el("span", "edge-riichi"));
    c.append(edge);
  }
  return c;
}

export function doraEl(view: TableView, w: number, tiles: TileRenderer, sticks: SticksPlace = "center"): HTMLElement {
  const d = sized(el("div", "dora"), w);
  d.dataset.part = "dora";
  d.append(el("span", "dora-label", "ドラ表示"));
  const row = el("span", "dora-tiles");
  view.dora_indicators.forEach((t, i) => row.append(tiles.render(t, { key: placeKey({ kind: "dora", index: i }) })));
  d.append(row);
  if (sticks === "dora") {
    const st = sticksEl(view);
    st.style.setProperty("--c", `${Math.max(150, w * 4)}px`);
    d.append(st);
  }
  return d;
}

/** 盤（河・中央パネル・横画面なら他家の手牌の帯と名前） */
function boardEl(view: TableView, opts: RenderOptions, tiles: TileRenderer, turn: number | null): HTMLElement {
  const m = opts.metrics;
  const n = view.seats.length;
  const board = el("div", `board board-${n}p`);
  board.dataset.part = "board";
  board.style.width = `${m.boardW}px`;
  board.style.height = `${m.boardH}px`;
  board.append(centerEl(view, m, opts.viewSeat, turn, opts.sticks));
  const cornerSize = m.gap + m.riverH;
  // 十字の四隅（名前を置く）：x は左右の腕の外側、y は上の腕（三麻は詰めた長さ）と下の腕
  const cornerX = (qx: number) => m.cx + qx * (m.cross / 2 - cornerSize / 2);
  const cornerY = (qy: number) => (qy < 0 ? m.cy - m.center / 2 - m.topArm / 2 : m.cy + m.center / 2 + cornerSize / 2);
  const cornerH = (qy: number) => (qy < 0 ? m.topArm : cornerSize) - 8;
  // 他家の手牌の帯の牌の幅：どれかの席が入りきらなければ、全員そろえて縮める（席ごとに大きさが違うと見づらい）
  const stripW = m.layout !== "landscape" ? m.ow : Math.min(m.ow, ...view.seats.map((s) => {
    const p = relPos(s.seat, opts.viewSeat, n);
    return p === 0 ? m.ow : fitStrip(s, n, m.ow, p === 2 ? m.cross : m.stripLen, m.handBlock, m.meldFit);
  }));
  for (const s of view.seats) {
    const p = relPos(s.seat, opts.viewSeat, n);
    const [dx, dy] = DIR[p];
    const vertical = dx === 0;
    const rd = vertical ? m.centerH / 2 + m.gap + m.riverH / 2 : m.centerW / 2 + m.gap + m.sideDepth / 2;
    const [rw, rh] = vertical ? [m.riverW, m.riverH] : [m.centerH, m.sideDepth];
    const river = sized(place(el("div", "river-box"), m.cx + dx * rd, m.cy + dy * rd, rw, rh, ROT[p]), m.rw);
    river.append(riverEl(s, tiles, vertical ? 6 : m.sidePer));
    board.append(river);
    const anchor = place(el("div", "shout-anchor"), m.cx + dx * rd, m.cy + dy * rd, 0, 0);
    anchor.dataset.shout = String(s.seat);
    board.append(anchor);
    if (m.layout === "landscape") {
      if (p !== 0) {
        const sx = m.cross / 2 + m.stripGap + m.od / 2;
        const sy = m.center / 2 + m.topArm + m.stripGap + m.od / 2;
        const [x, y, len] = p === 2 ? [m.cx, m.cy - sy, m.cross] : [m.cx + dx * sx, m.stripCy, m.stripLen];
        const strip = sized(place(el("div", "strip"), x, y, len, m.od, ROT[p]), stripW);
        strip.dataset.seat = String(s.seat);
        strip.classList.add("seat");
        // 四麻の上の席（三麻にはない）の抜いた牌の欄は、帯の続き（盤の高さを変えない。today-opponent-top）
        const spot: NukiSpot = p === 2 ? "today-opponent-top" : "today-opponent";
        strip.append(handGroup(s, n, opts.devMode || s.seat === opts.viewSeat, tiles, m.handBlock === "center" ? { w: stripW, fit: m.meldFit } : undefined, n, spot));
        // 抜いた牌の欄（北以外も抜く卓だけ）：帯の外の側。副露のない帯の中身の端にそろえる。牌の大きさは今の北と同じ（副露の牌と同じ幅）
        const mw = m.handBlock === "center" ? slotMeldW(3 * (stripW + 1), m.meldFit) : stripW;
        const spare = m.handBlock === "center" ? (len - stripLength({ ...s, hand: [], drawn: null, melds: [], kita: [] }, n, m.ow, "center", m.meldFit)) / 2 : 0;
        const nuki = nukiBeside(s, n, tiles, spot, mw, Math.max(0, Math.round(spare)));
        if (nuki) strip.append(nuki);
        board.append(strip);
      }
      // 名前：その席の手牌の始まる側の角（下＝左下、右＝右下、上＝右上、左＝左上）
      const corner: Record<number, [number, number]> = { 0: [-1, 1], 1: [1, 1], 2: [1, -1], 3: [-1, -1] };
      const [qx, qy] = corner[p] ?? [0, 0];
      const plate = place(plateEl(view, s, turn, "", opts), cornerX(qx), cornerY(qy), cornerSize - 8, cornerH(qy));
      plate.classList.add(`plate-corner-${qy < 0 ? "t" : "b"}`);
      board.append(plate);
    }
  }
  if (m.layout === "landscape" && m.doraTop) {
    // ドラ表示牌：三麻の空いた上の腕の、中央パネルの真上（配信画面）
    const w = Math.min(m.rw, Math.floor((m.topArm - 8) / 1.36));
    const d = doraEl(view, w, tiles, opts.sticks);
    d.classList.add("dora-top");
    d.style.left = `${m.cx}px`;
    d.style.top = `${Math.max(0, Math.round((m.topArm - tileH(w)) / 2) - 2)}px`;
    board.append(d);
  }
  if (m.layout === "portrait") {
    // ドラ表示牌：盤の左上（四麻は左上の隅、三麻は詰めた上の腕）
    const d = doraEl(view, m.doraW, tiles, opts.sticks);
    d.style.left = "2px";
    d.style.top = "2px";
    board.append(d);
  }
  return board;
}

/** 縦画面：他家の段（上家・対面・下家の順。横向きにしない） */
function oppRowsEl(view: TableView, opts: RenderOptions, tiles: TileRenderer, turn: number | null): HTMLElement {
  const m = opts.metrics;
  const n = view.seats.length;
  const box = el("div", "opp-rows");
  const order = view.seats
    .filter((s) => s.seat !== opts.viewSeat)
    .map((s) => ({ s, p: relPos(s.seat, opts.viewSeat, n) }))
    .sort((a, b) => [3, 2, 1].indexOf(a.p) - [3, 2, 1].indexOf(b.p));
  const ARROW: Record<number, string> = { 1: "下家 →", 2: "対面 ↑", 3: "← 上家" };
  for (const { s, p } of order) {
    const row = sized(el("div", "opp-row seat"), m.ow);
    row.dataset.seat = String(s.seat);
    row.style.height = `${m.oppRowH}px`;
    if (turn === s.seat) row.classList.add("opp-turn");
    row.append(plateEl(view, s, turn, ARROW[p], opts), handGroup(s, n, opts.devMode, tiles, m.handBlock === "center" ? { w: m.ow, fit: m.meldFit } : undefined));
    box.append(row);
  }
  return box;
}

function bandCell(c: ChoiceView | undefined, show: boolean): HTMLElement {
  const cell = el("div", "band-cell");
  if (!c || !show) return cell;
  cell.dataset.action = c.action;
  if (c.chosen) cell.classList.add("band-chosen");
  if (c.best) cell.classList.add("band-best");
  const bar = el("div", "band-bar");
  bar.style.height = `${Math.round((c.p ?? 0) * 100)}%`;
  cell.append(bar, el("div", "band-p", pct(c.p)));
  if (c.best) cell.append(el("div", "band-star", "★"));
  return cell;
}

function chipEl(c: ChoiceView, tiles: TileRenderer): HTMLElement {
  const chip = el("span", "chip");
  chip.dataset.action = c.action;
  if (c.chosen) chip.classList.add("chip-chosen");
  if (c.best) chip.classList.add("chip-best");
  const l = actionLabel(c.action, c.fever);
  chip.append(el("span", "chip-verb", l.verb + (l.extra ? ` ${l.extra}` : "")));
  if (l.tiles.length > 0) {
    const t = el("span", "chip-tiles");
    for (const x of l.tiles) t.append(tiles.render(x));
    chip.append(t);
  }
  if (l.tsumogiri) chip.append(el("span", "chip-flag", "ツモ切り"));
  chip.append(el("span", "chip-p", c.p === null ? "—" : `${pct(c.p)}%`));
  if (c.best) chip.append(el("span", "chip-star", "★"));
  return chip;
}

/** 帯の下の一覧：区画に結び付かない選択肢・価値・選び方・他の席の判断 */
function aiListEl(opts: RenderOptions, tiles: TileRenderer): HTMLElement {
  const ai = opts.ai;
  const box = el("div", "ai-list");
  box.dataset.part = "ai-list";
  box.style.height = `${opts.metrics.listH}px`;
  if (!ai.show || !ai.loaded) {
    if (!ai.loaded) box.append(el("span", "ai-none", "注釈なし"));
    else box.append(el("span", "ai-none", "AI の判断の表示：切"));
    return box;
  }
  if (ai.mode) {
    const badge = el("span", `mode mode-${ai.mode.kind}`, ai.mode.kind === "sample" ? "抽選" : ai.mode.kind === "argmax" ? "最大確率" : "選び方不明");
    badge.title = ai.mode.detail;
    box.append(badge);
  }
  const a = ai.annotation;
  if (a) {
    if (a.value !== null) {
      const v = el("span", "value");
      v.title = "価値の推定";
      const meter = el("span", "value-meter");
      const fill = el("span", a.value >= 0 ? "value-fill value-pos" : "value-fill value-neg");
      const w = Math.min(1, Math.abs(a.value)) * 50;
      fill.style.width = `${w}%`;
      fill.style.left = a.value >= 0 ? "50%" : `${50 - w}%`;
      meter.append(fill);
      v.append(el("span", "value-label", "価値"), meter, el("span", "value-num", (a.value >= 0 ? "+" : "") + a.value.toFixed(3)));
      box.append(v);
    }
    if (a.differsFromBest) box.append(el("span", "differs", "★最大確率と違う行動を選んだ"));
    for (const c of a.others) box.append(chipEl(c, tiles));
  } else {
    box.append(el("span", "ai-none", "この時点の判断なし"));
  }
  for (const seat of ai.otherSeats) {
    const b = el("button", "other-seat", `席${seat}の判断 →`) as HTMLButtonElement;
    b.type = "button";
    b.dataset.seat = String(seat);
    b.title = "この席を視点にして判断を見る";
    b.onclick = () => opts.onSwitchSeat?.(seat);
    box.append(b);
  }
  return box;
}

/** 自分（視点の席）の手牌・帯・副露 */
/**
 * 自分の手牌の行の幅（横画面）＝取っておく幅：手牌（ツモ牌と隙間を含む）と副露と北の置き場が同時に並ぶときの一番広い幅。
 * 副露を 1 つすると手牌は 3 枚減るので、副露 k 個（0〜4、一番広い槓の形で数える）のときの「手牌 14 − 3k 枚＋副露 k 個＋北の置き場」の最大。
 * 画面の幅（width）を超えない。行は卓の中央にそろえる（.self が中央に置く。2026-12-10 オーナー：手牌 14 枚と副露 3 つを足した幅では
 * 配信の画面の幅いっぱいになり、手牌が左端に寄って見えたため）。牌の数によらないので、ツモ・打牌・鳴きで行の位置は変わらない
 */
export function selfRowWidth(m: Metrics): number {
  // 案 A・B（副露・北を手牌の行の外に置く）：手牌 14 枚とツモ牌の隙間だけ
  if (m.layout === "landscape" && m.selfMelds !== "row") return Math.min(m.width, 14 * m.hw + 13 + 0.4 * m.hw);
  const kan = Math.max(4 * m.mw, 3 * m.mw + tileH(m.mw)) + 3;
  const kita = m.mw + 29;
  let need = 0;
  for (let k = 0; k <= 4; k++) {
    const n = 14 - 3 * k;
    const hand = n * m.hw + (n - 1) + 0.4 * m.hw;
    need = Math.max(need, hand + 14 + k * kan + Math.max(0, k - 1) * 6 + 6 + kita);
  }
  return Math.min(m.width, need);
}

function selfEl(view: TableView, opts: RenderOptions, tiles: TileRenderer, turn: number | null): HTMLElement {
  const m = opts.metrics;
  const s = view.seats[opts.viewSeat];
  const box = el("div", "self seat");
  box.dataset.part = "self";
  if (!s) return box;
  box.dataset.seat = String(s.seat);
  const n = view.seats.length;
  // 横画面の自分の行：selfMelds（配信の案 A・B）か、1 つのかたまり（handBlock "center"、2026-12-12）か、今までの形
  const mode = m.layout !== "landscape" ? "row" : m.selfMelds !== "row" ? m.selfMelds : m.handBlock === "center" ? "center" : "row";
  // 1 つのかたまり：副露 1 つに手牌 3 枚分の枠（帯の区画は間がないので 3 × 手牌の幅）。副露の牌はその枠に入る大きさ
  const slotW = 3 * m.hw;
  const block = mode === "center" ? meldBlock(s, n, slotW, m.meldFit) : null;
  const meldBox = sized(el("div", `self-melds self-melds-${mode}`), mode === "side" ? m.sideMw : block ? block.mw : m.mw);
  if (block) meldBox.style.setProperty("--meld-gap", `${block.gap}px`);
  meldBox.dataset.part = "melds";
  // 副露は右から左へ（最初の副露が一番右）。北抜きは副露とは別に、その右
  const inner = el("span", "melds");
  s.melds.forEach((x, i) => inner.append(meldEl(x, s.seat, n, tiles, placeKey({ kind: "meld", seat: s.seat, index: i }), placeKey({ kind: "kakan", seat: s.seat, index: i }), drawnOf(s.seat, i))));
  meldBox.append(inner);
  // 北の置き場は三麻なら北を抜く前から取っておく（抜いたときに副露が動かない）。案 A は下から積むので北の置き場を先に（一番下）
  const k = kitaSlot(s, n, tiles, m.layout !== "landscape" ? undefined : mode === "above" ? "today-self-above" : "today-self", m.layout !== "landscape" ? 2 : 1);
  if (k) {
    if (mode === "side") meldBox.prepend(k);
    else meldBox.append(k);
  }
  if (m.layout === "portrait") {
    const top = el("div", "self-top");
    top.style.height = `${2 * m.mw + 4}px`;
    top.append(plateEl(view, s, turn, "", opts), meldBox);
    box.append(top);
  }
  const row = el("div", "self-row");
  // 行の幅は画面の大きさだけで決め（牌の数で変えない：手牌は行の左端、副露・北は右端にそろえるので、牌の数が変わっても動かない）、
  // 卓の中央にそろえる（2026-12-10）
  if (m.layout === "landscape" && mode !== "center") row.style.width = `${Math.round(selfRowWidth(m))}px`;
  // 縦画面（副露・北は上の段 .self-top）：行の幅を、手牌の一番広い形（14 枚とツモ牌の前の隙間 0.4 枚）に決めて、手牌を左端にそろえる。
  // 前は幅を決めずに中央にそろえていたので、ツモ牌のある・ないで行の幅が 35px（ツモ牌 25px ＋ 隙間 10px）変わり、手牌が 17.5px 動いた。
  // 鳴いて手牌が 3 枚減った時も、1.5 枚分動いた（2026-12-30 オーナー：段 1 の区切りを待たずに直す。REPLAY_UI §7.5）
  if (m.layout === "portrait") row.style.width = `${Math.round(Math.min(m.width, 14.4 * m.hw))}px`;
  row.style.setProperty("--tw", `${m.hw}px`);
  row.style.setProperty("--th", `${m.hh}px`);
  for (const [k, v] of Object.entries(activeTiles?.vars?.(m.hw, activeScale) ?? {})) row.style.setProperty(k, v);
  row.style.setProperty("--band", `${m.bandH}px`);
  const hand = el("div", "band");
  hand.dataset.part = "hand";
  const ann = opts.ai.show ? opts.ai.annotation : null;
  for (const slot of bandSlots(s)) {
    if (slot.drawn) hand.append(el("div", "slot-gap"));
    const col = el("div", slot.drawn ? "slot slot-drawn" : "slot");
    col.dataset.slot = String(slot.index);
    col.dataset.action = slot.action;
    const key = slot.drawn ? placeKey({ kind: "drawn", seat: s.seat }) : placeKey({ kind: "hand", seat: s.seat, index: slot.index });
    const t = tiles.render(slot.tile, { key, classes: slot.drawn ? ["tile-drawn"] : [] });
    const cell = bandCell(ann?.bySlot.get(slot.index), opts.ai.show);
    cell.dataset.slot = String(slot.index);
    col.append(t, cell);
    hand.append(col);
  }
  if (block) {
    // 手牌の帯は「13 − 3 × 副露の数」枚とツモ牌の置き場（隙間 0.4 枚＋1 枚）と枠の余りの幅を取る（行の幅が副露の数によらない）
    hand.style.minWidth = `${(Math.max(0, 13 - 3 * s.melds.length) + 1.4) * m.hw + block.spare}px`;
    row.classList.add("self-row-center");
  }
  row.append(hand);
  if ((mode === "row" || mode === "center") && m.layout === "landscape") row.append(meldBox);
  if (mode === "above") {
    // 案 B：手牌の上の段（手牌と同じ幅、右端にそろえる。高さは決めておくので副露が増えても手牌は動かない）
    const above = el("div", "self-above");
    above.style.width = row.style.width;
    above.style.height = `${2 * m.mw + 6}px`;
    above.append(meldBox);
    box.append(above);
  }
  box.append(row, aiListEl(opts, tiles));
  if (mode === "side") {
    // 案 A：卓の右の余白に、手牌の牌の下端から上へ積む（最初の副露が一番下。後の副露ほど上に足すので、今ある副露・北は動かない）
    meldBox.style.bottom = `${m.listH + m.bandH + 4 + 4}px`;
    box.append(meldBox);
  }
  return box;
}

/** 卓を描く（container の中身を置き換える） */
export function render(container: HTMLElement, view: TableView, opts: RenderOptions): void {
  const tiles = beginPaint(opts);
  const m = opts.metrics;
  const turn = turnSeat(view);
  const stage = el("div", `stage stage-${m.layout}`);
  stage.dataset.layout = m.layout;
  stage.style.width = `${m.width}px`;
  stage.style.height = `${m.height}px`;
  stage.style.setProperty("--shout", `${Math.round(m.rw * 1.5)}px`);
  if (m.layout === "landscape") {
    // ドラ表示牌：左上の隅（doraTop なら盤の中、中央パネルの上：boardEl）
    if (!m.doraTop) {
      const d = doraEl(view, m.rw, tiles, opts.sticks);
      d.classList.add("dora-corner");
      stage.append(d);
    }
    stage.append(boardEl(view, opts, tiles, turn));
  } else {
    stage.append(oppRowsEl(view, opts, tiles, turn), boardEl(view, opts, tiles, turn));
  }
  stage.append(selfEl(view, opts, tiles, turn));
  if (opts.showGameEnd && opts.meta.game_end) {
    stage.append(gameEndEl(opts.meta, opts.onCloseResult, opts.gameEndButtons, { parts: opts.gameEndParts, note: opts.gameEndNote }));
  } else if (opts.showResult && view.result) {
    stage.append(resultEl(view, tiles, opts.onCloseResult, (x) => !opts.devMode && x !== opts.viewSeat, view.seats.length, opts.resultButtons, opts.aliceShown, opts.resultHora, { stage: opts.resultStage, aliceAll: opts.aliceAll, note: opts.resultNote, chips: opts.resultChips }));
  }
  if (opts.states) applyStates(stage, opts.states);
  container.replaceChildren(stage);
}
