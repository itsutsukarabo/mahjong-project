// 配信の固定レイアウト（?layout=fixed、GAME_UI §9.20・§8.4 の段の 3。2026-12-14）。既定の形（computeMetrics の配置）は変えない。
// 1920×1080 の 1 枚を全体の倍率（screenFit、CSS の zoom）で拡大・縮小する。卓は対戦と同じ（@mj/render-2d の renderFixed、1.00 倍）。
// 人が操作するもの（ボタン・選ぶモードの印・自動の設定・設定と退出・持ち時間・手牌の下の線）は出さず、
// 消した場所に判断カード 3 枚・学習の欄（ページ送り）・状況の行・隅の表示を置く（置き場所の表は @mj/table-overlay の STREAM_ROWS_2D）。
// **重ねる表示は卓の DOM を読まない**：置き場所は renderFixed が返す矩形（rects）と手がかりの点（anchors）だけで決める（tests/fixed-overlay.test.ts）
import type { Annotation, SeatView, TableView } from "@mj/log-types";
import { type FixedOptions, type FixedScreen, actionLabel, nukiCellsNow, nukiTable, renderFixed, seatPosOf, selfNukiTopUnder, tilesNow } from "@mj/render-2d";
import { type AnnotationLayout, type ChoiceView, type SelectionMode, layoutAnnotation, placeKey } from "@mj/table-model";
import { type PlaceRow, type Rect, SHARED_ROWS_2D, STREAM_ROWS_2D, type SeatPos, nukiRows, screenFit } from "@mj/table-overlay";

/** 置き場所の表（両方の画面の行 ＋ 配信だけの行） */
/** 今の三麻の表と、北以外も抜く卓（抜いた牌の 8 枚の欄）の表 */
export const ROWS = [...SHARED_ROWS_2D, ...STREAM_ROWS_2D];
// 抜いた牌の欄の枚数ごとの置き場所の表（北抜きのある卓。天鳳三麻 4・フィーバー三麻 8）
const nukiRowsOf = new Map<number, PlaceRow[]>();
const rowsNow = (): readonly PlaceRow[] => {
  if (!nukiTable()) return ROWS;
  const n = nukiCellsNow();
  if (!nukiRowsOf.has(n)) nukiRowsOf.set(n, nukiRows(ROWS, n));
  return nukiRowsOf.get(n)!;
};
/**
 * 自分の抜いた牌の欄の上の端の上限（render-2d の FixedOptions.selfNukiTop）：欄が 4 枚までの卓（天鳳三麻など）では学習の欄を動かさず、
 * 今の北の置き場に 2 段で積む欄の牌を、学習の欄の下の端より下に入る大きさにする（Q-配信-15 の答え い、オーナー 2027-01-02 14:15）。ほかの卓は undefined
 */
export const selfNukiTop = (): number | undefined => selfNukiTopUnder(rowsNow(), "learn");
/** 判断カードの枠 */
export const CARD_BOXES = ["card-a", "card-b", "card-c"] as const;
/** 手牌ごとの確率の箱：牌の上、状況の行と手牌の間（y 896、高さ 33。§9.20） */
export const PROB = { y: 896, h: 33 } as const;
/** 文字の大きさの元（1080 の画面の高さ ÷ 46：今の配信と同じ。倍率は全体の zoom でかける） */
export const ROOT_FONT_PX = 1080 / 46;

/**
 * どの席のカードをどの枠に置くか（§9.20「カードの順番」）：左の上 ＝ 左の人（左が空席なら上の人）、左の下 ＝ 自分、
 * 右 ＝ 右の人（右が空席なら上の人）。三麻は 4 つの場所のうち 1 つ（北の席）が空く
 */
export function cardOrder(viewSeat: number, n: number): Record<(typeof CARD_BOXES)[number], number | null> {
  const at = new Map<SeatPos, number>();
  for (let s = 0; s < n; s++) at.set(seatPosOf(s, viewSeat, n), s);
  return {
    "card-a": at.get("left") ?? at.get("top") ?? null,
    "card-b": at.get("self") ?? null,
    "card-c": at.get("right") ?? (at.has("left") ? (at.get("top") ?? null) : null),
  };
}

export interface FixedStage {
  root: HTMLElement;
  screen: HTMLElement;
  /** 置き場所の表の id → 箱（判断カード・学習の欄・状況の行・隅の表示） */
  boxes: Record<string, HTMLElement>;
  /** 手牌ごとの確率の層 */
  probs: HTMLElement;
  /** 今の倍率（CSS の zoom） */
  scale: number;
  /** 直前に描いたときの矩形 */
  last: FixedScreen | null;
}

const place = (e: HTMLElement, r: Rect): void => {
  e.style.left = `${r.x}px`;
  e.style.top = `${r.y}px`;
  e.style.width = `${r.w}px`;
  e.style.height = `${r.h}px`;
};

/** 固定レイアウトの舞台を作る（body の直下に 1920×1080 の層。今の形の要素は隠す） */
export function createFixedStage(): FixedStage {
  document.body.dataset.layout = "fixed";
  document.documentElement.style.fontSize = `${ROOT_FONT_PX}px`;
  const root = document.createElement("div");
  root.id = "fx";
  root.dataset.part = "fixed-stage";
  const screen = document.createElement("div");
  screen.id = "fxScreen";
  const probs = document.createElement("div");
  probs.id = "fxProbs";
  probs.dataset.part = "probs";
  root.append(screen, probs);
  const boxes: Record<string, HTMLElement> = {};
  for (const r of STREAM_ROWS_2D) {
    const b = document.createElement("div");
    b.className = "fxb";
    b.id = `fxb-${r.id}`;
    b.dataset.box = r.id;
    root.append(b);
    boxes[r.id] = b;
  }
  document.body.append(root);
  const stage: FixedStage = { root, screen, boxes, probs, scale: 1, last: null };
  fit(stage);
  return stage;
}

/** 窓の大きさに合わせて全体の倍率をかける（余りは上下か左右の帯） */
export function fit(stage: FixedStage): void {
  const f = screenFit(window.innerWidth, window.innerHeight);
  stage.scale = f.scale;
  stage.root.style.setProperty("zoom", String(f.scale));
  stage.root.style.left = `${f.left / f.scale}px`;
  stage.root.style.top = `${f.top / f.scale}px`;
}

/** 卓を描き、配信だけの箱を矩形に置く。箱の中身は呼ぶ側が入れる */
export function drawFixed(stage: FixedStage, view: TableView, opts: Omit<FixedOptions, "scale" | "selfLine" | "selfNukiTop" | "states">): FixedScreen {
  const last = renderFixed(stage.screen, view, { ...opts, scale: stage.scale, selfLine: 0, selfNukiTop: selfNukiTop() }, rowsNow());
  for (const r of STREAM_ROWS_2D) {
    const rect = last.rects[r.id];
    if (rect) place(stage.boxes[r.id]!, rect);
  }
  stage.last = last;
  return last;
}

const pct = (p: number | null): string => (p === null ? "—" : p >= 0.995 ? "100%" : p < 0.005 ? "<1%" : `${Math.round(p * 100)}%`);

/**
 * 手牌ごとの確率（今の配信の手牌の下の帯の代わり。§9.20）：自分の席の判断の注釈の、打牌の候補を、その牌の真上に。
 * 牌の位置は anchors.tile（placeKey）だけから取る。注釈がなければ空。替えた箱の数を返す
 */
export function drawProbs(stage: FixedStage, seat: SeatView | undefined, a: Annotation | undefined): AnnotationLayout | null {
  const host = stage.probs;
  const anchors = stage.last?.anchors;
  const lay = a && seat && anchors ? layoutAnnotation(a, seat) : null;
  const cells: HTMLElement[] = [];
  if (lay && seat && anchors) {
    for (const [slot, c] of lay.bySlot) {
      const key = slot === seat.hand.length ? placeKey({ kind: "drawn", seat: seat.seat }) : placeKey({ kind: "hand", seat: seat.seat, index: slot });
      const q = anchors.tile(key);
      if (!q) continue;
      const xs = Object.values(q).map((p) => p[0]);
      const x = Math.min(...xs);
      const w = Math.max(...xs) - x;
      cells.push(probCell(c, { x, y: PROB.y, w, h: PROB.h }));
    }
  }
  host.replaceChildren(...cells);
  return lay;
}

function probCell(c: ChoiceView, r: Rect): HTMLElement {
  const e = document.createElement("div");
  e.className = "fxp";
  e.dataset.action = c.action;
  if (c.chosen) e.classList.add("fxp-chosen");
  if (c.best) e.classList.add("fxp-best");
  place(e, r);
  const bar = document.createElement("i");
  bar.style.width = `${Math.max(2, Math.round((c.p ?? 0) * 100))}%`;
  const t = document.createElement("span");
  t.textContent = `${c.best ? "★" : ""}${pct(c.p)}`;
  e.append(bar, t);
  return e;
}

/**
 * 状況の行の、自分の席の判断の部分（§9.20：選び方・価値・見送りなど牌に結び付かない候補）。
 * 今打った局か保存した牌譜か・再生中の牌譜は呼ぶ側が後ろに足す
 */
export function statusAiEl(lay: AnnotationLayout | null, mode: SelectionMode | null, loaded: boolean): HTMLElement {
  const box = document.createElement("div");
  box.className = "fxs-ai";
  box.dataset.part = "status-ai";
  if (mode) {
    const m = document.createElement("span");
    m.className = `fxs-mode fxs-mode-${mode.kind}`;
    m.textContent = mode.kind === "sample" ? "抽選" : mode.kind === "argmax" ? "最大確率" : "選び方不明";
    m.title = mode.detail;
    box.append(m);
  }
  if (!loaded) {
    box.append(text("fxs-none", "注釈なし"));
    return box;
  }
  if (!lay) {
    box.append(text("fxs-none", "この時点の判断なし"));
    return box;
  }
  if (lay.value !== null) {
    const v = document.createElement("span");
    v.className = "fxs-value";
    v.dataset.part = "status-value";
    v.textContent = `価値 ${lay.value >= 0 ? "+" : ""}${lay.value.toFixed(2)}`;
    box.append(v);
  }
  if (lay.differsFromBest) box.append(text("fxs-differs", "★最大確率と違う行動"));
  for (const c of lay.others) {
    const chip = document.createElement("span");
    chip.className = c.chosen ? "fxs-chip fxs-chip-chosen" : "fxs-chip";
    chip.dataset.action = c.action;
    const l = actionLabel(c.action, c.fever);
    chip.append(text("fxs-verb", l.verb + (l.extra ? ` ${l.extra}` : "")));
    if (l.tiles.length > 0) {
      const t = document.createElement("span");
      t.className = "fxs-tiles";
      for (const x of l.tiles) t.append(tilesNow().render(x));
      chip.append(t);
    }
    chip.append(text("fxs-p", `${c.best ? "★" : ""}${pct(c.p)}`));
    box.append(chip);
  }
  return box;
}

const text = (cls: string, s: string): HTMLElement => {
  const e = document.createElement("span");
  e.className = cls;
  e.textContent = s;
  return e;
};
