// フィーバーの部品を重ねる表示として描く（GAME_UI §10.1.2・§10.1.8、段 A1）：帯・札の印・小さな知らせ・アリスの並び・まとめの結果の窓。
// 卓（render-2d）の DOM の class は読まず、置き場所の表（rows.ts）から出た矩形に置くだけ（3D の卓でもそのまま使える：§10.1.4）。
// 色だけで分けない：印は字と枠の形（フィーバー＝実線、ダブル＝二重線、ツモ切りだけ＝点線）。字は 1920×1080 の座標で 20px 以上
// （最小の窓 1280×720 で 13px、字の下限 12px：§9.22）
import { tileH, tilesNow } from "@mj/render-2d";
import type { Rect, SeatPos } from "@mj/table-overlay";
import { SEAT_POSITIONS } from "@mj/table-overlay";
import type { FeverHora, FeverReach, FeverScoring, FeverTable } from "./fields";
import { type DrawInfo, aliceStepText, aliceTitle, bandText, inOrder, noticeLines, plateMark, reachParts, reachText, summaryRows } from "./text";
import { feverMarkId } from "./rows";

export const FEVER_CSS = `
.fv-layer { position: absolute; left: 0; top: 0; width: 1920px; height: 1080px; pointer-events: none; font-family: inherit; }
/* 重なりの順（GAME_UI §10.1.10）：帯・札の印・知らせは 20（牌より上、掛け声 30 と窓より下）。層そのものには z-index を付けない
   （付けると中の全部がその 1 つの高さになり、結果の窓〔render-2d の .result、40〕の上に帯が出る） */
.fv-layer > * { position: absolute; box-sizing: border-box; z-index: 20; }
.fv-band { transform: translate(-50%, -50%); white-space: nowrap; padding: 1px 14px; font-size: 20px; font-weight: 700; color: #fff4d6;
  background: #3a2408; border: 3px solid #f0b43c; border-radius: 6px; }
.fv-band[data-double="1"] { border-style: double; border-width: 6px; padding: 0 11px; }
.fv-mark { display: flex; align-items: center; justify-content: center; font-size: 20px; font-weight: 700; border-radius: 4px; pointer-events: auto; }
.fv-mark[data-kind="fever"] { color: #fff4d6; background: #3a2408; border: 2px solid #f0b43c; }
.fv-mark[data-kind="double"] { color: #fff4d6; background: #3a2408; border: 5px double #f0b43c; }
.fv-mark[data-kind="tsumogiri"] { color: #dfe7ef; background: #1b2530; border: 2px dashed #9fb3c8; }
.fv-notices { display: flex; flex-direction: column; gap: 6px; overflow: hidden; }
.fv-note { display: flex; flex-direction: column; font-size: 20px; line-height: 1.3; white-space: nowrap; overflow: hidden; color: #f3f6f9; background: #142230; border: 2px solid #5d7a96; border-radius: 4px; padding: 4px 8px; }
/* 長い「ダブルフィーバーリーチ」は「リーチ」の前で折り返す */
.fv-note[data-kind="reach"] .fv-note-what { white-space: normal; word-break: keep-all; font-weight: 700; }
.fv-note[data-new="1"] { border-color: #f0b43c; }
.fv-alice, .fv-summary { transform: translate(-50%, -50%); background: #0d1620; border: 2px solid #8aa2b8; border-radius: 8px; color: #f3f6f9; padding: 14px 20px; }
.fv-summary { z-index: 40; }
.fv-alice { z-index: 41; }
.fv-alice h3, .fv-summary h3 { margin: 0 0 10px; font-size: 24px; }
.fv-alice-row { display: flex; gap: 10px; }
.fv-step { display: flex; flex-direction: column; align-items: center; gap: 4px; width: 76px; font-size: 20px; white-space: nowrap; }
.fv-step[data-shown="0"] { visibility: hidden; }
.fv-step[data-fall="1"] { outline: 3px dashed #e07a5f; outline-offset: 2px; }
.fv-summary { min-width: 640px; max-width: 1100px; pointer-events: auto; }
.fv-summary ol { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
/* 役の多い和了の行は長い：窓の幅で折り返し、2 行目からは字下げする */
.fv-summary li { font-size: 20px; white-space: normal; overflow-wrap: anywhere; padding-left: 1.4em; text-indent: -1.4em; }
.fv-summary li[data-kind="rake"] { color: #ffd2c4; }
.fv-summary li[data-kind="score"] { color: #cfe3f5; }
.fv-summary button { margin-top: 12px; font-size: 20px; padding: 6px 18px; }
`;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const put = (e: HTMLElement, r: Rect | undefined, sized = true): HTMLElement => {
  if (!r) return e;
  e.style.left = `${r.x}px`;
  e.style.top = `${r.y}px`;
  if (sized && r.w > 0) e.style.width = `${r.w}px`;
  if (sized && r.h > 0) e.style.height = `${r.h}px`;
  return e;
};

export interface FeverPaint {
  table: FeverTable;
  /** 画面に出す名前（席の順） */
  names: readonly string[];
  scoring: FeverScoring;
  /** 席 → 画面の場所（render-2d の seatPosOf） */
  posOf: (seat: number) => SeatPos;
  /** 小さな知らせに出す宣言・和了の数（新しいものから。0 で出さない） */
  notices: number;
  /** この局の「フィーバーリーチ」の宣言（牌譜の行から。fields.ts の feverReachesOf） */
  reaches?: readonly FeverReach[];
  /** アリスの並び（めくりを見せている間だけ）。shown 枚目まで見せる */
  alice?: { hora: FeverHora; shown: number } | null;
  /** まとめの結果の窓（局の終わりだけ） */
  summary?: { start: readonly number[]; end: readonly number[]; draw?: DrawInfo | null; onClose?: () => void } | null;
  /** 画面全体にかけた倍率（一枚絵の牌の大きさの段を選ぶため。既定 1） */
  scale?: number;
}

/** アリスの並びの牌の幅（1920×1080 の座標） */
const ALICE_TILE_W = 56;

/** host の中に重ねる表示の層を 1 枚作り（あれば作り直し）、フィーバーの部品を描く */
export function paintFever(host: HTMLElement, rects: Readonly<Record<string, Rect>>, p: FeverPaint): HTMLElement {
  let layer = host.querySelector<HTMLElement>(":scope > .fv-layer");
  if (!layer) {
    layer = el("div", "fv-layer");
    layer.id = "fever";
    host.append(layer);
  }
  const parts: HTMLElement[] = [];
  const band = bandText(p.table, p.names);
  if (band) {
    const b = put(el("div", "fv-band", band.text), rects["fever-band"], false);
    b.id = "fever-band";
    b.title = band.title;
    b.dataset.double = p.table.seats.some((s) => s.fever?.double) ? "1" : "0";
    parts.push(b);
  }
  p.table.seats.forEach((s, seat) => {
    const m = plateMark(s);
    const pos = p.posOf(seat);
    if (!m || !SEAT_POSITIONS.includes(pos)) return;
    const e = put(el("div", "fv-mark", m.text), rects[feverMarkId(pos)]);
    e.dataset.seat = String(seat);
    e.dataset.kind = m.kind;
    e.title = m.title;
    parts.push(e);
  });
  const reaches = p.reaches ?? [];
  if (p.notices > 0 && p.table.horas.length + reaches.length > 0) {
    const box = put(el("div", "fv-notices"), rects["fever-notices"]);
    box.id = "fever-notices";
    const note = (kind: string, who: string, what: (string | Node)[], title: string) => {
      const n = el("div", "fv-note");
      const w = el("span", "fv-note-what");
      w.append(...what);
      n.append(el("span", "fv-note-who", who), w);
      n.title = title;
      n.dataset.kind = kind;
      return n;
    };
    const all = inOrder(
      reaches,
      p.table.horas,
      (r) => {
        const [a, b] = reachParts(r);
        return note("reach", p.names[r.seat] ?? `席${r.seat}`, [a, el("wbr", ""), b], reachText(r, p.names));
      },
      (h) => {
        const t = noticeLines(h, p.names);
        return note("hora", t.who, [t.what], t.title);
      },
    );
    all.slice(-p.notices).reverse().forEach((n, i) => {
      n.dataset.new = i === 0 ? "1" : "0";
      box.append(n);
    });
    parts.push(box);
  }
  if (p.alice?.hora.alice) parts.push(aliceBox(p.alice.hora, p.alice.shown, rects["fever-alice"], p.scale ?? 1));
  if (p.summary) parts.push(summaryBox(p, p.summary, rects["fever-summary"]));
  layer.replaceChildren(...parts);
  return layer;
}

function aliceBox(h: FeverHora, shown: number, r: Rect | undefined, scale: number): HTMLElement {
  const box = put(el("div", "fv-alice"), r, false);
  box.id = "fever-alice";
  box.append(el("h3", "", aliceTitle(h) ?? ""));
  const row = el("div", "fv-alice-row");
  row.style.setProperty("--tw", `${ALICE_TILE_W}px`);
  row.style.setProperty("--th", `${tileH(ALICE_TILE_W)}px`);
  for (const [k, v] of Object.entries(tilesNow().vars?.(ALICE_TILE_W, scale) ?? {})) row.style.setProperty(k, v);
  (h.alice?.steps ?? []).forEach((s, i) => {
    const c = el("div", "fv-step");
    c.dataset.shown = i < shown ? "1" : "0";
    c.dataset.tile = s.tile;
    if (s.fall) c.dataset.fall = "1";
    if (s.hits !== null) c.dataset.hits = String(s.hits);
    c.append(tilesNow().render(s.tile), el("span", "fv-step-hit", aliceStepText(s.hits, null)));
    if (s.fall) c.append(el("span", "fv-step-fall", "転落"));
    row.append(c);
  });
  box.append(row);
  return box;
}

function summaryBox(p: FeverPaint, s: NonNullable<FeverPaint["summary"]>, r: Rect | undefined): HTMLElement {
  const box = put(el("div", "fv-summary"), r, false);
  box.id = "fever-summary";
  box.append(el("h3", "", "局のまとめ"));
  const ol = el("ol", "");
  for (const row of summaryRows(p.table, p.names, p.scoring, s.start, s.end, s.draw, p.reaches)) {
    const li = el("li", "", row.text);
    li.dataset.kind = row.kind;
    li.dataset.seat = String(row.seat);
    ol.append(li);
  }
  box.append(ol);
  if (s.onClose) {
    const b = el("button", "", "閉じる");
    b.type = "button";
    b.id = "fever-summary-close";
    b.addEventListener("click", s.onClose);
    box.append(b);
  }
  return box;
}

/**
 * アリスのめくりを 1 枚ずつ見せる。stepMs が 0（演出なし・anim=0 のテスト）なら全部を 1 度に見せて、すぐ done。
 * show(n) は n 枚目まで見せた形を描く関数（paintFever を呼ぶ）。止める関数を返す
 */
export function playAlice(count: number, stepMs: number, show: (n: number) => void, done: () => void): () => void {
  if (stepMs <= 0 || count === 0) {
    show(count);
    done();
    return () => {};
  }
  let n = 0;
  show(0);
  const id = setInterval(() => {
    n += 1;
    show(n);
    if (n >= count) {
      clearInterval(id);
      done();
    }
  }, stepMs);
  return () => clearInterval(id);
}

