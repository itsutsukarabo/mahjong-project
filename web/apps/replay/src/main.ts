// 牌譜再生画面。牌譜を WASM（Worker）に渡して卓の状態を受け取り、2D レンダラーで描くだけ（原則1）。
// 配置・帯・アニメーション・結果の窓の決めごとは docs/spec/REPLAY_UI.md。
// URL の引数：log（牌譜の URL）、annot（注釈の URL）、kyoku（局の番号 0〜）、event（event_idx、負なら後ろから）、
// hide（1：他家の手牌を伏せる。前の dev=0 も同じ）、hideseed（伏せた手牌のでたらめな位置の種。既定は開くたびに変わる）、seat（下の席）、ai（0/1：AI の判断）、anim（0/1：アニメーション）、layout（auto/landscape/portrait）、speed（ms/手）、
// predict（1：予測の確認を開いておく。REPLAY_UI §12）
import { Engine } from "@mj/engine";
import type { TableView } from "@mj/log-types";
import {
  ALICE_MIN_HOLD_MS, AliceFlip, Flashes, captureRects, holdWinSwap, chooseLayout, computeMetrics, css, ensureTileSprite, prepareTiles, type LayoutKind, playCues, render, renderSide, resultKey, sideCss, tileEffectsEl, tilesNow, useTableRules,
} from "@mj/render-2d";
import { type Cues, type DrawnUse, ReplayModel, type SelectionMode, ShoutPhase, cuesBetween, detectSelectionMode, layoutAnnotation, logRules, parsePredictEntries, shoutPhaseMs, type TileRow, tileSetOf } from "@mj/table-model";
import { PredictPanel, predictCss } from "./predict-panel";

const FIXTURES: [string, string, string | null][] = [
  ["サンプル（全情報版、1局）", "fixtures/sample.mjlog.jsonl", "fixtures/sample.annot.jsonl"],
  ["サンプル（公開情報版）", "fixtures/sample.public.mjlog.jsonl", null],
  ["RuleBot 同士の半荘（全情報版＋注釈）", "fixtures/rulebot.mjlog.jsonl", "fixtures/rulebot.annot.jsonl"],
  ["RuleBot 同士の半荘（公開情報版）", "fixtures/rulebot.public.mjlog.jsonl", null],
  ["mj-py の自己対戦（一様な乱数の行動）", "fixtures/mjpy-selfplay.mjlog.jsonl", null],
  ["学習の自己対戦（s1a u157、抽選＋注釈）", "fixtures/rl-u157.mjlog.jsonl", "fixtures/rl-u157.annot.jsonl"],
  ["学習の自己対戦（s2b-A u300、予測の注釈・ロンに負けたポン）", "fixtures/rl-s2b-predict.mjlog.jsonl", "fixtures/rl-s2b-predict.annot.jsonl"],
  ["学習の自己対戦（s2b-A u150、予測の注釈・立直の宣言牌のポン）", "fixtures/rl-s2b-reachpon.mjlog.jsonl", "fixtures/rl-s2b-reachpon.annot.jsonl"],
  ["四麻（ゴールデンの yonma-hanchan-1、チー・槓あり）", "fixtures/yonma.mjlog.jsonl", null],
];
const SPEEDS: [number, string][] = [
  [1000, "1 手/秒"],
  [400, "2.5 手/秒"],
  [150, "6.7 手/秒"],
  [40, "25 手/秒"],
];
/** 手動で1手進めたときの、牌が動く時間 */
const MOVE_MS = 240;

const $ = <T extends HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} missing`);
  return e as T;
};
/** 今の牌譜の tiles.set の行（牌の効果の一覧に渡す。今の牌譜では空） */
let tileRows: TileRow[] = [];

const style = document.createElement("style");
style.textContent = css + sideCss + predictCss;
document.head.append(style);
ensureTileSprite();
// 牌の描き方（REPLAY_UI §7）：既定は FluffyStuff の CC0 の素材の一枚絵。?tiles=own で自前の SVG、?tiles=svg で前の描き方
// 一枚絵を作り終えるまで（REPLAY_UI §7.2 の実測）は前の描き方で描き、できたら描き直す（画面の立ち上がりを止めない）
const tilesReady = prepareTiles(new URLSearchParams(location.search).get("tiles")).catch((e: unknown) => console.warn("tiles", e));

const engine = new Engine();
const params = new URLSearchParams(location.search);
/** 和了牌と引いた牌の入れ替え（REPLAY_UI §5.3）：swap=pai|drawn でどちらかに決める（写し用）。anim=0 で開いた時は和了牌のまま */
holdWinSwap(params.get("swap") === "drawn" ? "drawn" : params.get("swap") === "pai" || params.get("anim") === "0" ? "pai" : null);
/** 手牌と晒した牌の置き方（REPLAY_UI §3.1、2026-12-12）：?handblock=ends で前の形、?meldfit=kan で案 A（既定は 1 つのかたまり・案 B：2026-12-12 オーナーの決定） */
const BLOCK = { handBlock: params.get("handblock") === "ends" ? "ends" : "center", meldFit: params.get("meldfit") === "kan" ? "kan" : "pon" } as const;
let model: ReplayModel | null = null;
let mode: SelectionMode | null = null;
let annotLoaded = false;
let timer: number | null = null;
/** 閉じた結果の窓（局・和了の数・流局で区別する） */
let closedResult: string | null = null;
let closedGameEnd = false;
/** 開いている牌譜・注釈の名前（予測の確認の「局面を写す」に書く。ファイルは名前だけで、PC の場所は書かない） */
let source: { log: string | null; annot: string | null } = { log: null, annot: null };
/** 計測（テスト用）：描画にかかった時間（ms）と、最後に動かしたアニメーションの数 */
const perf = { renders: 0, totalMs: 0, maxMs: 0, lastAnims: 0 };
/** 北抜き・暗槓・加槓でツモった牌を使ったときの色（REPLAY_UI §5.4） */
const flashes = new Flashes();
/** フィーバーの和了の窓の、アリスのめくり（REPLAY_UI §5.3） */
const flip = new AliceFlip();
/** 伏せた手牌のでたらめな位置の種（REPLAY_UI §5.5。テストでは hideseed で決める） */
const hideSeed = params.get("hideseed") !== null ? Number(params.get("hideseed")) : Math.floor(Math.random() * 2 ** 31);
/** 最後に動かした手がかり（テスト用） */
let lastCues: Cues | null = null;
/** 演出フェーズ（@mj/table-model の SHOUT_PHASE_MS）：和了の発声を見せる間は、点数の窓を出さない。1 手進んで動かした時だけ */
const phase = new ShoutPhase();
let phaseTimer: number | null = null;

const speed = () => Number($<HTMLSelectElement>("speed").value || 400);
const animOn = () => $<HTMLInputElement>("anim").checked;
const viewSeat = () => Number($<HTMLSelectElement>("viewSeat").value || 0);
/** 他家の手牌を伏せるか（GAME_UI の見せ方で描く） */
const hiding = () => $<HTMLInputElement>("hide").checked;
const resultVisible = () => {
  if (!model) return false;
  const k = resultKey(model.view);
  return k !== null && k !== closedResult && !phase.active(k, performance.now());
};
const gameEndVisible = () => !!model && model.atEnd && !!model.meta.game_end && !closedGameEnd;

function showError(e: unknown): void {
  $("error").textContent = e ? String(e instanceof Error ? e.message : e) : "";
}

function layoutKind(): LayoutKind {
  const v = $<HTMLSelectElement>("layout").value;
  if (v === "landscape" || v === "portrait") return v;
  return chooseLayout(window.innerWidth, window.innerHeight);
}

/** 描く。animate なら、前の時点からの差でアニメーションする。opening は演出フェーズが終わって点数の窓を出す描き方（窓の演出をする） */
function draw(animate = false, opening = false): void {
  if (!model) return;
  const t0 = performance.now();
  const v = model.view;
  const kind = layoutKind();
  document.body.dataset.layout = kind;
  if (kind === "landscape" && window.innerWidth < 1200) document.body.dataset.narrow = "1";
  else delete document.body.dataset.narrow;
  const host = $("table");
  const metrics = computeMetrics(host.clientWidth, host.clientHeight, model.meta.num_players, kind, BLOCK);
  const seat = viewSeat();
  const showAi = $<HTMLInputElement>("ai").checked;
  const here = model.annotations;
  const mine = here.find((a) => a.seat === seat);
  const s = v.seats[seat];
  const before = animate && animOn() ? captureRects(host) : null;
  const hide = hiding();
  const cues = before ? cuesBetween(model.previous, v, { hidden: (x) => hide && x !== seat, seed: hideSeed, use: model.drawnUse }) : null;
  // 和了の発声を見せる演出フェーズ：表の長さだけ点数の窓を出さず、終わったら窓を出して描き直す（REPLAY_UI §5.2）
  const rk = resultKey(v);
  const phaseMs = cues ? shoutPhaseMs(cues.shout?.kind) : 0;
  if (rk !== null && rk !== closedResult && phaseMs > 0 && !phase.active(rk, t0)) {
    phase.start(rk, phaseMs, t0);
    if (phaseTimer !== null) window.clearTimeout(phaseTimer);
    phaseTimer = window.setTimeout(() => {
      phaseTimer = null;
      phase.clear();
      if (model && resultKey(model.view) === rk) draw(false, true);
    }, phaseMs);
  }
  // 伏せている間は、ほかの席の判断（選んだ打牌などから手牌が分かる）を出さない
  const shown = hide ? here.filter((a) => a.seat === seat) : here;
  // めくるのは 1 手進んで窓が出たときだけ。自動再生で窓が短いときは最初から全部見せる
  const aliceShown = flip.before(v, resultVisible() && !gameEndVisible(), ((animate && animOn()) || opening) && (timer === null || resultHold() >= ALICE_MIN_HOLD_MS));
  render(host, v, {
    devMode: !hide,
    viewSeat: seat,
    metrics,
    meta: model.meta,
    ai: {
      show: showAi,
      loaded: annotLoaded,
      annotation: mine && s ? layoutAnnotation(mine, s) : null,
      mode,
      otherSeats: shown.filter((a) => a.seat !== seat).map((a) => a.seat),
    },
    showResult: resultVisible(),
    // その局の祝儀（祝儀のあるルールだけ。窓は和了・流局の行で出るが、祝儀は kyoku_end の卓にある。オーナー 2026-12-28）
    resultChips: model.endChips,
    aliceShown,
    showGameEnd: gameEndVisible(),
    // ツモった牌でした暗槓は表の 1 枚をツモった牌に（伏せている席は公開版と同じく、ツモった牌が赤かを使わない）
    ankanDrawn: model.ankanDrawn((x) => hide && x !== seat),
    onCloseResult: () => {
      if (gameEndVisible()) closedGameEnd = true;
      else closedResult = resultKey(model!.view);
      draw();
    },
    onSwitchSeat: (x) => {
      $<HTMLSelectElement>("viewSeat").value = String(x);
      draw();
    },
  });
  flip.after(host);
  if (before) {
    const d = timer !== null ? Math.min(MOVE_MS, Math.round(speed() * 0.6)) : MOVE_MS;
    const use = model.drawnUse;
    lastCues = cues!;
    perf.lastAnims = playCues(host, before, lastCues, { duration: d });
    if (use?.used === "drawn") flashes.add(use);
  } else {
    perf.lastAnims = 0;
    lastCues = null;
  }
  flashes.apply(host, v);
  panel.setLocked(hide);
  if (kind === "landscape") {
    renderSide($("side"), shown, v, annotLoaded ? mode : null, showAi);
    const fx = tileEffectsEl(tileRows, tilesNow());
    if (fx) $("side").append(fx);
  }
  $<HTMLSelectElement>("kyoku").value = String(model.kyokuPos);
  for (const [id, label] of [["junme", "junmeLabel"], ["junmeMenu", "junmeMenuLabel"]] as const) {
    const j = $<HTMLInputElement>(id);
    j.max = String(model.maxJunme);
    j.value = String(v.junme);
    $(label).textContent = `${v.junme}/${model.maxJunme}`;
  }
  const k = model.kyoku;
  $("status").textContent = `局 ${model.kyokuPos + 1}/${model.meta.kyokus.length}　イベント ${v.event_idx + 1}/${model.length}（#${v.event_idx} ${v.event_type}）　${k.end}`;
  $("info").textContent = `${model.meta.game_id}（${model.meta.visibility}）${mode ? `　選び方：${mode.detail}` : ""}`;
  document.body.dataset.kyoku = String(v.kyoku_idx);
  document.body.dataset.event = String(v.event_idx);
  panel.update();
  const ms = performance.now() - t0;
  perf.renders++;
  perf.totalMs += ms;
  perf.maxMs = Math.max(perf.maxMs, ms);
}

function stop(): void {
  if (timer !== null) window.clearTimeout(timer);
  timer = null;
  $("play").textContent = "▶ 再生";
}

/** 自動再生で結果の窓を出しておく時間（ms） */
const resultHold = () => Math.min(4000, Math.max(1000, speed() * 8));

/** 自動再生：結果の窓が開いたら、しばらく止めてから閉じて進む */
function schedule(): void {
  timer = window.setTimeout(async () => {
    if (!model) return stop();
    if (gameEndVisible()) return stop();
    if (resultVisible()) closedResult = resultKey(model.view);
    try {
      const moved = await model.next();
      draw(moved);
      if (!moved && !gameEndVisible()) return stop();
    } catch (e) {
      showError(e);
      return stop();
    }
    schedule();
  }, resultVisible() ? resultHold() : phase.left(performance.now()) > 0 ? phase.left(performance.now()) + resultHold() : speed());
}

function play(): void {
  if (timer !== null) return stop();
  $("play").textContent = "⏸ 停止";
  schedule();
}

async function step(f: (m: ReplayModel) => Promise<unknown> | unknown, animate = false): Promise<void> {
  if (!model) return;
  try {
    await f(model);
    draw(animate);
  } catch (e) {
    showError(e);
  }
}

const forward = () => step(async (m) => m.next(), true);
const backward = () => step((m) => m.prev());

async function openLog(text: string, annot: string | null, annotName: string | null, logName: string | null = null): Promise<void> {
  stop();
  showError(null);
  const meta = await engine.load(text);
  const m = await ReplayModel.open(meta, (k) => engine.kyokuStates(k), (k) => engine.drawnUses(k));
  annotLoaded = false;
  mode = null;
  if (annot) {
    m.setAnnotations(await engine.annotations(annot));
    annotLoaded = true;
    mode = detectSelectionMode(m.allAnnotations, annotName);
  }
  // 抜きの言葉と牌の絵は、牌譜の 1 行目のルールで決まる（table-model の tableKind）
  await useTableRules(logRules(text));
  // 牌の効果の一覧（REPLAY_TILES_UI §3.1・R-5）：牌の設定の卓（tiles.set、版 1.0）の効果のある牌だけ。今の牌譜では出さない（Q-配信-2 の答え a）
  tileRows = tileSetOf(logRules(text)).rows;
  showTileEffects();
  model = m;
  source = { log: logName, annot: annotName };
  // 予測の確認：predict.candidates・predict.reads のある注釈だけ（古い注釈ではボタンを出さない）
  panel.setEntries(annot ? parsePredictEntries(annot).filter((e) => e.game_id === meta.game_id) : []);
  closedResult = null;
  closedGameEnd = false;
  $<HTMLSelectElement>("kyoku").replaceChildren(
    ...meta.kyokus.map((k, i) => new Option(`${i + 1}. ${k.bakaze === "E" ? "東" : k.bakaze === "S" ? "南" : k.bakaze}${k.kyoku}局 ${k.honba}本場（${k.end}）`, String(i))),
  );
  const vs = $<HTMLSelectElement>("viewSeat");
  vs.replaceChildren(...meta.players.map((p, i) => new Option(`視点 ${i}: ${p}`, String(i))));
  vs.value = params.get("seat") ?? "0";
  draw();
}

async function openUrl(log: string, annot: string | null): Promise<void> {
  const text = await (await fetch(log)).text();
  const a = annot ? await (await fetch(annot)).text() : null;
  await openLog(text, a, annot, log);
}

function setup(): void {
  const fx = $<HTMLSelectElement>("fixture");
  fx.replaceChildren(new Option("サンプルを選ぶ…", ""), ...FIXTURES.map(([name], i) => new Option(name, String(i))));
  fx.onchange = () => {
    const f = FIXTURES[Number(fx.value)];
    if (f) openUrl(f[1], f[2]).catch(showError);
  };
  for (const id of ["speed", "speedMenu"]) {
    const sel = $<HTMLSelectElement>(id);
    sel.replaceChildren(...SPEEDS.map(([ms, label]) => new Option(label, String(ms))));
    sel.value = params.get("speed") ?? "400";
    sel.onchange = () => {
      for (const other of ["speed", "speedMenu"]) $<HTMLSelectElement>(other).value = sel.value;
      if (timer !== null) {
        stop();
        play();
      }
    };
  }
  $<HTMLInputElement>("logFile").onchange = async (ev) => {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (file) await openLog(await file.text(), null, null, file.name).catch(showError);
  };
  $<HTMLInputElement>("annotFile").onchange = async (ev) => {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file || !model) return;
    try {
      const text = await file.text();
      model.setAnnotations(await engine.annotations(text));
      annotLoaded = true;
      mode = detectSelectionMode(model.allAnnotations, file.name);
      source = { ...source, annot: file.name };
      const gid = model.meta.game_id;
      panel.setEntries(parsePredictEntries(text).filter((x) => x.game_id === gid));
      draw();
    } catch (e) {
      showError(e);
    }
  };
  $("next").onclick = () => void forward();
  $("prev").onclick = () => void backward();
  $("nextKyoku").onclick = () => step((m) => m.kyokuPos + 1 < m.meta.kyokus.length && m.gotoKyoku(m.kyokuPos + 1));
  $("prevKyoku").onclick = () => step((m) => m.gotoKyoku(Math.max(0, m.kyokuPos - 1)));
  $<HTMLSelectElement>("kyoku").onchange = (ev) => step((m) => m.gotoKyoku(Number((ev.target as HTMLSelectElement).value)));
  for (const id of ["junme", "junmeMenu"]) {
    $<HTMLInputElement>(id).oninput = (ev) => step((m) => m.seekJunme(Number((ev.target as HTMLInputElement).value)));
  }
  for (const id of ["hide", "ai", "anim", "viewSeat", "layout"]) $(id).onchange = () => draw();
  $("play").onclick = () => play();
  window.addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    if (e.key === "ArrowRight") void forward();
    else if (e.key === "ArrowLeft") void backward();
    else if (e.key === " ") {
      e.preventDefault();
      play();
    } else if (e.key === "Escape" && (resultVisible() || gameEndVisible())) {
      if (gameEndVisible()) closedGameEnd = true;
      else if (model) closedResult = resultKey(model.view);
      draw();
    }
  });
  // スマホ：左右のスワイプで1手進む・戻る（左へはらう＝進む）
  let start: { x: number; y: number; t: number } | null = null;
  const host = $("table");
  host.addEventListener("pointerdown", (e) => {
    start = { x: e.clientX, y: e.clientY, t: e.timeStamp };
  });
  host.addEventListener("pointerup", (e) => {
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    const quick = e.timeStamp - start.t < 800;
    start = null;
    if (quick && Math.abs(dx) > 40 && Math.abs(dx) > 1.5 * Math.abs(dy)) {
      if (dx < 0) void forward();
      else void backward();
    }
  });
  let resizeTimer: number | null = null;
  window.addEventListener("resize", () => {
    if (resizeTimer !== null) window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => draw(), 60);
  });
  $<HTMLInputElement>("hide").checked = params.get("hide") === "1" || params.get("dev") === "0";
  $<HTMLInputElement>("ai").checked = params.get("ai") !== "0";
  $<HTMLInputElement>("anim").checked = params.get("anim") !== "0";
  const lay = params.get("layout");
  if (lay === "landscape" || lay === "portrait") $<HTMLSelectElement>("layout").value = lay;
}

/** テスト（Playwright）用の入口 */
declare global {
  interface Window {
    __replay: {
      ready: Promise<void>;
      next(): Promise<boolean>;
      prev(): Promise<boolean>;
      goto(kyokuPos: number, eventIdx: number): Promise<void>;
      position(): { kyoku: number; event: number } | null;
      view(): TableView | null;
      perf: typeof perf;
      play(): void;
      stop(): void;
      playing(): boolean;
      predict: PredictPanel;
      /** 最後に 1 手進めたときの手がかり（伏せた手牌の位置の確かめ） */
      lastCues(): Cues | null;
      /** この時点の北抜き・暗槓・加槓の「ツモった牌を使ったか」 */
      drawnUse(): DrawnUse | null;
      flashes: Flashes;
      hideSeed: number;
    };
  }
}

const roundLabel = (kyokuIdx: number): string => {
  const k = model?.meta.kyokus.find((x) => x.kyoku_idx === kyokuIdx);
  if (!k) return `局 ${kyokuIdx}`;
  const w = k.bakaze === "E" ? "東" : k.bakaze === "S" ? "南" : k.bakaze === "W" ? "西" : k.bakaze;
  return `${w}${k.kyoku}局 ${k.honba}本場`;
};
const panel = new PredictPanel(
  {
    async goto(kyokuIdx, eventIdx, seat) {
      if (!model) return;
      const pos = model.meta.kyokus.findIndex((k) => k.kyoku_idx === kyokuIdx);
      if (pos < 0) return;
      stop();
      await model.gotoKyoku(pos, eventIdx);
      $<HTMLSelectElement>("viewSeat").value = String(seat);
      draw();
    },
    position: () => (model ? { kyoku: model.view.kyoku_idx, event: model.view.event_idx, seat: viewSeat() } : null),
    truth: (keys) => engine.predictTruth(keys),
    names: () => model?.meta.players ?? [],
    numPlayers: () => model?.meta.num_players ?? 4,
    roundLabel,
    source: () => {
      // 再生画面の URL は、牌譜を URL で開いたときだけ（ファイルを選んだときは名前だけ）
      const v = model?.view;
      let url: string | null = null;
      if (v && source.log && /^(https?:|fixtures\/|\/)/.test(source.log)) {
        const u = new URL(location.href);
        u.search = "";
        u.searchParams.set("log", source.log);
        if (source.annot) u.searchParams.set("annot", source.annot);
        u.searchParams.set("kyoku", String(model!.kyokuPos));
        u.searchParams.set("event", String(v.event_idx));
        u.searchParams.set("seat", String(viewSeat()));
        u.searchParams.set("predict", "1");
        url = u.href;
      }
      return { log: source.log ? (source.log.split(/[\\/]/).pop() ?? source.log) : null, annot: source.annot ? (source.annot.split(/[\\/]/).pop() ?? source.annot) : null, url };
    },
  },
  document.body,
  $<HTMLButtonElement>("predictBtn"),
);

setup();
const ready = (async () => {
  await tilesReady;
  const log = params.get("log");
  if (!log) return;
  await openUrl(log, params.get("annot"));
  const k = params.get("kyoku");
  const e = params.get("event");
  // openUrl の中で model が入る（TS は関数呼び出しの先の代入を追えないので、型を付け直して読む）
  const m = model as ReplayModel | null;
  if (m && k !== null) {
    await m.gotoKyoku(Number(k), e === null ? 0 : Number(e));
    draw();
  }
  if (params.get("predict") === "1") await panel.show();
})().catch((e) => {
  showError(e);
  throw e;
});
window.__replay = {
  ready,
  async next() {
    if (!model) return false;
    const moved = await model.next();
    draw(moved);
    return moved;
  },
  async prev() {
    if (!model) return false;
    const moved = await model.prev();
    draw();
    return moved;
  },
  async goto(kyokuPos, eventIdx) {
    if (!model) return;
    await model.gotoKyoku(kyokuPos, eventIdx);
    draw();
  },
  position: () => (model ? { kyoku: model.view.kyoku_idx, event: model.view.event_idx } : null),
  view: () => (model ? model.view : null),
  perf,
  play,
  stop,
  playing: () => timer !== null,
  predict: panel,
  lastCues: () => lastCues,
  drawnUse: () => model?.drawnUse ?? null,
  flashes,
  hideSeed,
};


/**
 * 牌の効果の一覧の窓（上の帯のメニューから開く小さな窓。R5 の答え、オーナー 2026-12-31：スマホの縦画面は右の欄がないので、ここで見る）。
 * 効果のある牌がない牌譜では、メニューのボタンを出さない
 */
function showTileEffects(): void {
  const fx = tileEffectsEl(tileRows, tilesNow());
  $("tileEffectsBtn").hidden = fx === null;
  const body = $("tileEffectsBody");
  body.replaceChildren(...(fx ? [fx] : []));
  if (!fx) $("tileEffectsWin").hidden = true;
}
$("tileEffectsBtn").onclick = () => {
  showTileEffects();
  $("tileEffectsWin").hidden = false;
  $<HTMLDetailsElement>("menu").open = false;
};
$("tileEffectsClose").onclick = () => ($("tileEffectsWin").hidden = true);
