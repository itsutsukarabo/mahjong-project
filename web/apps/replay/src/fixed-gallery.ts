// 固定レイアウト（GAME_UI §9.10・§9.19）の見本（テスト用のページ。tests/fixed.spec.ts）。手で作った卓の状態を @mj/render-2d の renderFixed で描き、
// 対戦だけの行（ボタン・持ち時間など）の矩形は点線の枠で見せる。倍率は screenFit で決め、CSS の zoom で全体にかける。
// ?view= 自分の席 0〜2（空く場所が 左・上・右 と変わる） ?scene= start・melds・kakan・ankan・daiminkan（SCENES） ?river= 河の枚数 ?own=0 で枠を出さない
// ?nuki=N 北以外も抜く卓（フィーバー三麻）で、抜いた牌を N 枚（0〜8）にする ?rows=stream で、対戦だけの行の代わりに配信だけの行を出す
// ?font=bundled 同梱の字体（@mj/fonts）を読み込んでから描く
// ?view3d=1 3D の卓（@mj/render-3d の render3D、表は rows3d）で描く。WebGL が使えなければ data-view3d="none" で 2D（第三段階の S2 の確かめ）
import type { Meld, ReplayMeta, SeatView, TableView } from "@mj/log-types";
import { type FixedOptions, type FixedScreen, type LayoutOptions, ResultShow, type TileStates, type RenderOptions, applyStates, captureRects, computeMetrics, css, ensureTileSprite, paintOverlay, paintSelfHand, playCues, prepareTiles, render, renderFixed, nukiCellsNow, nukiTable, selfNukiTopUnder, tileEffectsEl, tilesNow, useTableRules } from "@mj/render-2d";
import { type CueOptions, cuesBetween, tileSetOf } from "@mj/table-model";
import { useBundledFont } from "@mj/fonts";
import { type GL3D, mountGL, render3D, rows3d } from "@mj/render-3d";
import { GAME_ROWS_2D, SHARED_ROWS_2D, STREAM_ROWS_2D, actionRows2D, nukiRows, screenFit } from "@mj/table-overlay";

const params = new URLSearchParams(location.search);
const viewSeat = Number(params.get("view") ?? 0);
const N = 3;
const WINDS = ["E", "S", "W"];
const KINDS = ["1m", "9m", "1p", "2p", "3p", "4p", "5p", "6p", "7p", "8p", "9p", "1s", "2s", "3s", "4s", "5s", "6s", "7s", "8s", "9s", "E", "S", "W", "P", "F", "C"];

const kami = (s: number) => (s + N - 1) % N;
const shimo = (s: number) => (s + 1) % N;
const HONORS = ["E", "S", "W", "P"];
const pon = (s: number, i: number): Meld => ({ type: "pon", pai: HONORS[i]!, consumed: [HONORS[i]!, HONORS[i]!], target: i % 2 ? shimo(s) : kami(s) });
const kakan = (s: number, i: number): Meld => ({ ...pon(s, i), type: "kakan", consumed: [HONORS[i]!, HONORS[i]!, HONORS[i]!] }) as Meld;
const ankan = (_s: number, i: number): Meld => ({ type: "ankan", consumed: Array.from({ length: 4 }, () => HONORS[i]!) });
const daiminkan = (s: number, i: number): Meld => ({ type: "daiminkan", pai: HONORS[i]!, consumed: [HONORS[i]!, HONORS[i]!, HONORS[i]!], target: i % 2 ? shimo(s) : kami(s) });

/** 副露の作り方・河の枚数・北の数・ドラ表示の枚数 */
interface Scene {
  melds: ((s: number, i: number) => Meld)[];
  river: number;
  kita: number;
  dora: number;
}
const SCENES: Record<string, Scene> = {
  start: { melds: [], river: 0, kita: 0, dora: 1 },
  melds: { melds: [pon, kakan], river: 11, kita: 2, dora: 2 },
  kakan: { melds: [kakan, kakan, kakan, kakan], river: 22, kita: 4, dora: 5 },
  ankan: { melds: [ankan, ankan, ankan, ankan], river: 22, kita: 4, dora: 5 },
  daiminkan: { melds: [daiminkan, daiminkan, daiminkan, daiminkan], river: 22, kita: 4, dora: 5 },
};

function makeView(sc: Scene): TableView {
  const seats: SeatView[] = Array.from({ length: N }, (_, s) => ({
    seat: s,
    name: s === viewSeat ? "あなた" : `AI（s3c u${300 + s}）`,
    wind: WINDS[s]!,
    score: 35000,
    hand: Array.from({ length: 13 - 3 * sc.melds.length }, (_, i) => KINDS[(i * 2 + s) % KINDS.length]!),
    drawn: s === viewSeat ? "5pr" : null,
    river: Array.from({ length: sc.river }, (_, i) => ({ pai: KINDS[(i * 5 + s) % KINDS.length]!, tsumogiri: i % 3 === 0, riichi: i === 13, called: i === 4, ron: false })),
    melds: sc.melds.map((f, i) => f(s, i)),
    kita: Array.from({ length: sc.kita }, () => "N"),
    riichi: sc.river > 13,
  }));
  return {
    kyoku_idx: 0, event_idx: 0, event_type: "tsumo", actor: viewSeat, bakaze: "E", kyoku: 1, honba: 2, kyotaku: 1, oya: 0,
    dora_indicators: Array.from({ length: sc.dora }, (_, i) => KINDS[i + 3]!), live_remaining: 20, junme: 10, seats, result: null,
  };
}

const scene = { ...(SCENES[params.get("scene") ?? "start"] ?? SCENES.start!) };
if (params.has("river")) scene.river = Number(params.get("river"));
let view = makeView(scene);
if (params.has("nuki")) {
  for (const x of view.seats) x.kita = ["1m", "Fm", "1m", "Bm", "1m", "Fm", "Bm", "1m"].slice(0, Number(params.get("nuki")));
  await useTableRules({ kita: { tiles: ["1m", "Fm", "Bm"] }, tiles: { manzu: "ones_sevens_fi_ba" } });
}
const meta: ReplayMeta = { game_id: "fixed", visibility: "full", num_players: N, players: view.seats.map((s) => s.name), kyokus: [], game_end: null };
const today = [...SHARED_ROWS_2D, ...(params.get("rows") === "stream" ? STREAM_ROWS_2D : [...GAME_ROWS_2D, ...actionRows2D(6)])];
const rows = nukiTable() ? nukiRows(today, nukiCellsNow()) : today;
// 配信の行（rows=stream）は配信の固定レイアウトと同じに、欄が 4 枚までの卓の自分の欄を学習の欄の下に入る大きさに（Q-配信-15 の答え い）
const selfNukiTop = params.get("rows") === "stream" ? selfNukiTopUnder(rows, "learn") : undefined;

const style = document.createElement("style");
style.textContent = css;
document.head.append(style);
ensureTileSprite();
await prepareTiles(params.get("tiles"));
if (params.get("font") === "bundled") document.body.dataset.font = String(await useBundledFont());

const screen = document.getElementById("screen")!;
const own = document.getElementById("own")!;
let scale = 1;
let last: FixedScreen;

const options = (more: Partial<FixedOptions> = {}): FixedOptions => ({
  devMode: params.get("show") === "1", viewSeat, meta, showResult: !!view.result, showGameEnd: false, scale, ranks: { 0: "七段", 1: "八段", 2: "七段" }, selfNukiTop, ...more,
});

/** 3D の卓（?view3d=1）。WebGL が使えなければ null で 2D */
const gl3d: { gl: GL3D; canvas: HTMLCanvasElement } | null = (() => {
  if (params.get("view3d") !== "1") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 1920;
  canvas.height = 1080;
  Object.assign(canvas.style, { position: "absolute", left: "0", top: "0", width: "1920px", height: "1080px" });
  const gl = mountGL(canvas);
  document.body.dataset.view3d = gl ? "3d" : "none";
  return gl ? { gl, canvas } : null;
})();

function draw(more: Partial<FixedOptions> = {}): FixedScreen {
  const fit = screenFit(window.innerWidth, window.innerHeight);
  scale = fit.scale;
  for (const e of [screen, own]) {
    e.style.setProperty("zoom", String(scale));
    e.style.left = `${fit.left / scale}px`;
    e.style.top = `${fit.top / scale}px`;
  }
  last = gl3d ? render3D(screen, view, options(more), rows3d(rows), gl3d.gl, gl3d.canvas) : renderFixed(screen, view, options(more), rows);
  own.replaceChildren(
    ...(params.get("own") === "0" ? [] : rows.slice(SHARED_ROWS_2D.length)).map((r) => {
      const e = document.createElement("div");
      const b = last.rects[r.id]!;
      e.className = "own-box";
      e.dataset.id = r.id;
      e.textContent = r.id;
      e.style.cssText = `left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px`;
      return e;
    }),
  );
  return last;
}

declare global {
  interface Window {
    __fixed: {
      draw(more?: Partial<FixedOptions>): FixedScreen;
      view(): TableView;
      /** 卓の状態を替えて描く（animate なら前の状態からの差で牌を動かし、動かしたアニメーションの数を返す） */
      set(v: TableView, animate?: boolean, cue?: CueOptions): number;
      scale(): number;
      /** 卓のルール（牌譜の 1 行目の rules）。和了の窓の点の書き方が変わる */
      rules(rules: unknown): Promise<unknown>;
      /** 牌の効果の一覧（render-2d の tileEffectsEl。対戦の対局中のパネルと同じ部品）を、今の牌の描き方（tilesNow）で host に描く（REPLAY_TILES_UI §3.1） */
      effects(host: HTMLElement, rules: unknown): boolean;
      tile(key: string): ReturnType<FixedScreen["anchors"]["tile"]>;
      states(s: TileStates): number;
      /** 卓を描かずに、重ねる表示だけ・手前の手牌だけを host に描く */
      overlayOnly(host: HTMLElement, rects: FixedScreen["rects"]): void;
      selfOnly(host: HTMLElement): void;
      /**
       * 今の卓の結果の窓を、対戦の窓の演出（ResultShow、GAME_FRIEND_FLOW §7.1）で出す。more は描く時のほかの口（resultButtons など）。
       * 描き直しても演出は続く（draw を呼ぶと、その時の形で描く）。終わったら body の data-show-done が "1"
       */
      resultShow(hora?: number, play?: boolean, more?: Partial<FixedOptions>): void;
      /** resultShow の窓を、その時の形でもう一度描く（対戦の画面の嶺上のツモのような描き直し） */
      showRedraw(): void;
      /** 今までの配置（render・computeMetrics）で描く：新しい口を渡したとき・渡さないときの比べ */
      classic(host: HTMLElement, w: number, h: number, more?: Partial<RenderOptions>, layout?: LayoutOptions): void;
    };
  }
}
/** 演出の窓を出している間の描き直し（resultShow）。ほかの描き方をしたら消す */
let redrawShow: (() => void) | null = null;
window.__fixed = {
  draw,
  view: () => view,
  set(v, animate = false, cue = {}) {
    const before = animate ? captureRects(screen) : null;
    const prev = view;
    view = v;
    draw();
    return before ? playCues(screen, before, cuesBetween(prev, v, cue), { duration: 2000, scale }) : 0;
  },
  resultShow(hora, play = true, more = {}) {
    document.body.dataset.showDone = "0";
    const show = new ResultShow(() => (document.body.dataset.showDone = "1"));
    const paint = () => draw({ showResult: true, resultHora: hora, resultStage: show.before(view, true, play, hora), ...more });
    paint();
    show.after(screen);
    redrawShow = paint;
  },
  showRedraw: () => redrawShow?.(),
  scale: () => scale,
  rules: async (r) => useTableRules(r as Parameters<typeof useTableRules>[0]),
  effects(host, r) {
    const box = tileEffectsEl(tileSetOf(r as Parameters<typeof tileSetOf>[0]).rows, tilesNow());
    host.replaceChildren(...(box ? [box] : []));
    return box !== null;
  },
  tile: (key) => last.anchors.tile(key),
  states: (s) => applyStates(screen, s),
  overlayOnly: (host, rects) => paintOverlay(host, view, rects, options()),
  selfOnly: (host) => paintSelfHand(host, view, options()),
  classic: (host, w, h, more = {}, layout = {}) =>
    render(host, view, {
      devMode: true, viewSeat, metrics: computeMetrics(w, h, N, undefined, layout), meta, showResult: false, showGameEnd: false,
      ai: { show: false, loaded: false, annotation: null, mode: null, otherSeats: [] }, ...more,
    }),
};
draw();
window.addEventListener("resize", () => draw());
document.body.dataset.ready = "1";
