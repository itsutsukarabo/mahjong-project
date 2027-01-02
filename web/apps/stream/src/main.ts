// 配信画面（docs/spec/STREAM_UI.md）。サーバー（server/main.ts）から WebSocket で学習の統計と牌譜の一覧を受け取り、
// 最新の自己対戦の牌譜を自動で再生する（牌譜再生画面の部品：@mj/engine・@mj/table-model・@mj/render-2d）。
// 画面側でルールの処理はしない（原則1）。PC のパス・ユーザー名は出さない（サーバーも送らない）。
// URL の引数：mode（greedy/sample：流す牌譜の選び方。既定はサーバーの設定、なければ greedy）、bg（transparent で背景を透過）、
//   anim（0/1）、speed（ms/手、既定 500）、hold（結果の窓を出しておく ms、既定 5000）、seat（下の席、既定 0）、
//   range（グラフの期間：時間の数か all、既定 3）、idle（統計が何秒来なければ「休止中」、既定 600）、tip（言葉の説明を切り替える秒、既定 12）、
//   page（rotate：打ち方のグラフと打ち方の指標を交互に、charts・behavior：片方だけ。既定 rotate）、pagesec（交互に切り替える秒、既定 20）、
//   controls（0 で再生の操作の部品を出さない。既定は出す＝マウスを乗せたときだけ）、
//   layout（fixed：固定レイアウト〔1920×1080 を 1 枚、卓は対戦と同じ。GAME_UI §9.20〕。既定は今の形）
import { Engine } from "@mj/engine";
import { useBundledFont } from "@mj/fonts";
import { ALICE_MIN_HOLD_MS, AliceFlip, Flashes, captureRects, computeMetrics, css, ensureTileSprite, holdWinSwap, prepareTiles, playCues, render, resultKey as keyOf, nukiCellsNow, nukiTable, useTableRules } from "@mj/render-2d";
import { nukiTwoRows } from "@mj/table-overlay";
import { type Bgm, AudioSettings, DEFAULT_PREFS, PIECES, type Se, Sound, bgmTone, bgmTrackOf } from "@mj/audio";
import { activeCredits, renderCredits } from "@mj/credits";
import { ReplayModel, type SelectionMode, ShoutPhase, cuesBetween, detectSelectionMode, layoutAnnotation, logRules, parsePredictEntries, shoutPhaseMs, tableKind } from "@mj/table-model";
import {
  type BehaviorRow, type FeverRow, type Pillar1Row, type Pillar2Row, type PillarMeta, type Stage3Row, type EvalVs, type GenGame, type LineageSnapshot, type ModelOrigin, type CurriculumState, type EvalGate, type EvalRow, type Mode, type PlayRates, type RatingSnapshot, type SampleEntry, type ServerMessage, type StatsRow,
  type TrainingEvent, stageLabel, stageText,
} from "../shared/protocol";
import type { TableView } from "@mj/log-types";
import { PerfMonitor, countMove, perfLog, perfOverlay, timed } from "./perf";
import { LightJudge } from "./autolight";
import { hasFeverPage, renderBehavior, renderFever, renderStage3 } from "./behavior";
import { growthHtml, pillar1Html, pillarHappenings } from "./pillars";
import { StreamReads, displayName, fitSeatCards, renderSeatBand, renderSeatCards, setDealByLayout, setSeating } from "./cards";
import { CARD_BOXES, type FixedStage, cardOrder, createFixedStage, drawFixed, drawProbs, fit, statusAiEl } from "./fixed";
import { type Area, type ControlState, type Controls, createControls, kyokuName } from "./controls";
import { type PlayingInfo, chooseFallback, playingInfo } from "./fallback";
import { COLORS, downsample, lineChart, type Series } from "./charts";
import { runEnd, runEndText } from "./run-end";

const $ = <T extends HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} missing`);
  return e as T;
};

const params = new URLSearchParams(location.search);
const num = (k: string, d: number) => {
  const v = Number(params.get(k));
  return params.has(k) && Number.isFinite(v) ? v : d;
};
const SPEED = num("speed", 500);
const HOLD = num("hold", 5000);
const ANIM = params.get("anim") !== "0";
/** 和了牌と引いた牌の入れ替え（REPLAY_UI §5.3）：swap=pai|drawn でどちらかに決める（写し用）。動きを切っている時は和了牌のまま */
holdWinSwap(params.get("swap") === "drawn" ? "drawn" : params.get("swap") === "pai" || !ANIM ? "pai" : null);
/** 重いときの手当て（STREAM_UI §3.10）：コマが続けて遅れたら、牌の動きを切り、BGM を軽い音色にする。autolight=0 で入れない */
const AUTOLIGHT = params.get("autolight") !== "0";
let lightMode = false;
/** 北抜き・暗槓・加槓でツモった牌を使ったときの色（REPLAY_UI §5.4、STREAM_UI §3.1） */
const flashes = new Flashes();
/** 下に置く席。URL で指定がなければ、牌譜ごとに学習している席（players の name が「<今の実験>@u…」の席）、なければ席 0 */
setDealByLayout(params.get("dealby"));
const SEAT: number | null = params.has("seat") ? num("seat", 0) : null;
type Page = "charts" | "charts2" | "charts3" | "eval" | "behavior" | "fever" | "stage3" | "growth";
/** 固定レイアウト（?layout=fixed、GAME_UI §9.20）。既定は今の形 */
const FIXED = params.get("layout") === "fixed";
const PAGE: Page | "rotate" = ["charts", "behavior", "fever", "stage3", "growth"].includes(params.get("page") ?? "") ? (params.get("page") as Page) : "rotate";
const PAGESEC = num("pagesec", 20);
const CONTROLS = params.get("controls") !== "0";
/** AI の読み（STREAM_UI §3.2.1）：注釈の predict（聴牌・和了・放銃の確率）を席の帯に出す。reads=0 で出さない */
const READS = params.get("reads") !== "0";
/** 下の席の副露・北の置き場（STREAM_UI §3.1。?selfmelds=side|above|row） */
// 2026-12-12 から既定は "row"（手牌と晒した牌を 1 つのかたまりで中央に：handBlock）。side・above は前の案（比べる用）
const SELF_MELDS = ((v) => (v === "side" || v === "above" ? v : "row"))(params.get("selfmelds")) as "row" | "side" | "above";
/** 手牌と晒した牌の置き方（REPLAY_UI §3.1、2026-12-12）：?handblock=ends で前の形、?meldfit=kan で案 A（既定は 1 つのかたまり・案 B：2026-12-12 オーナーの決定） */
const BLOCK = { handBlock: params.get("handblock") === "ends" ? "ends" : "center", meldFit: params.get("meldfit") === "kan" ? "kan" : "pon" } as const;
/** 低い画面での他家の手牌の帯の長さ（牌の幅の何枚分か。既定 21 より小さいほど牌が大きい） */
const OPP_UNITS_LOW = num("oppunits", 18);
/** 牌譜を作るサーバーにつながらないとき、やり直すまでの間の上限（ms。1, 2, 4… 秒と延ばす） */
const GENRETRY = num("genretry", 30000);
/** 今打った局の選び方（D-127）：greedy（既定）なら一番確率の高い行動の局だけを流し、抽選の局が来たら流さずに次を頼む。any なら両方 */
const LIVE_MODE = params.get("livemode") === "any" ? "any" : params.get("livemode") === "sample" ? "sample" : "greedy";
const IDLE = num("idle", 600);
/** BGM（STREAM_UI §3.9）：bgm=0 で鳴らさない。bgmvol は音量（0〜100、既定 35）、bgmmood は雰囲気が替わる小節の数（既定 180：約 10 分）、bgmrebuild は楽器を組み直す小節の数（既定 180、§3.10） */
const BGM_ON = params.get("bgm") !== "0";
/** 効果音（STREAM_UI §3.11）：se=0 で鳴らさない、se=synth は合成音（既定は楽器の録音）。sevol は音量（0〜100、既定 35。BGM と別） */
const SE_ON = params.get("se") !== "0";
const TIP = num("tip", 12);
const urlMode = params.get("mode");
/** グラフの「直近」の期間（時間） */
const RANGE_H = params.get("range") === "all" ? 3 : num("range", 3);
/** 今のグラフの期間（Infinity は全期間） */
let range: number = params.get("range") === "all" ? Number.POSITIVE_INFINITY : RANGE_H;
if (params.get("bg") === "transparent") {
  document.body.dataset.bg = "transparent";
  document.documentElement.style.background = "transparent";
}

const style = document.createElement("style");
style.textContent = css;
document.head.append(style);
ensureTileSprite();
// 同梱の字体（@mj/fonts の Noto Sans JP、SIL OFL 1.1。STREAM_UI §3.14）：PC の字体によらず、CI の Linux と OBS の Windows で
// 字の幅を同じにする。読み終えてから描く（読み終える前に描くと、カードの詰め方が後から変わる）。?font=system で PC の字体（比べる用）
if (params.get("font") !== "system") document.body.dataset.font = String(await useBundledFont());
let fx: FixedStage | null = null;
if (FIXED) {
  setSeating("four");
  fx = createFixedStage();
  // 学習の欄・隅の表示・状況の行（今打った局か保存した牌譜か・再生中の牌譜）・知らせを、固定レイアウトの箱へ移す（id はそのまま）
  fx.boxes.learn!.append($("panel"));
  fx.boxes.corner!.append($("modeBadge"));
  const st = document.createElement("div");
  st.id = "fxStatus";
  st.dataset.part = "status";
  const ai = document.createElement("div");
  ai.id = "fxStatusAi";
  st.append(ai, $("liveBadge"), $("now"));
  fx.boxes.status!.append(st);
  fx.root.append($("notice"), $("toast"));
  fx.boxes.learn!.append($("bgmBox"));
}
// 牌の描き方（REPLAY_UI §7）：既定は FluffyStuff の CC0 の素材の一枚絵。?tiles=own で自前の SVG、?tiles=svg で前の描き方
// 一枚絵を作り終えるまで（REPLAY_UI §7.2 の実測）は前の描き方で描き、できたら描き直す（画面の立ち上がりを止めない）
const tilesReady = prepareTiles(params.get("tiles"))
  .then(() => {
    if (model) draw();
  })
  .catch((e: unknown) => console.warn("tiles", e));

// ---- 受け取った状態（実験ごと。最後が今の実験） ----
interface RunState {
  name: string | null;
  stats: Map<number, StatsRow>;
  evals: Map<number, EvalRow>;
  rating: RatingSnapshot | null;
  curriculum: CurriculumState | null;
  events: TrainingEvent[];
  behavior: Map<number, BehaviorRow>;
  /** ② の behavior_fever.jsonl（フィーバーの指標。評価の行と別に snap の更新ごと） */
  behaviorFever: Map<number, FeverRow>;
  /** ③ の見張り（stage3_watch.jsonl） */
  stage3: Map<number, Stage3Row>;
  lineage: LineageSnapshot | null;
  /** 始まりのモデルの元（pool@u0 の名前に使う。server/origin.ts） */
  origin: ModelOrigin | null;
  /** 柱の形の評価（CURRICULUM_V2 §17.8）。pillar1 に行があれば柱の形の段 */
  pillar1: Map<number, Pillar1Row>;
  pillar2: Map<number, Pillar2Row>;
  pillarMeta: PillarMeta | null;
}
const newRun = (name: string | null = null): RunState => ({ name, stats: new Map(), evals: new Map(), rating: null, curriculum: null, events: [], behavior: new Map(), behaviorFever: new Map(), stage3: new Map(), lineage: null, origin: null, pillar1: new Map(), pillar2: new Map(), pillarMeta: null });
const state = {
  /** 配信用の牌譜を作るサーバーがあるか（配信のサーバーの --gen） */
  gen: false,
  runs: [newRun()] as RunState[],
  defaultMode: "greedy" as Mode,
  samples: [] as SampleEntry[],
  connected: false,
};
const cur = () => state.runs[state.runs.length - 1]!;
const runOf = (i: number) => {
  while (state.runs.length <= i) state.runs.push(newRun());
  return state.runs[i]!;
};
const mode = (): Mode => (urlMode === "sample" || urlMode === "greedy" ? urlMode : state.defaultMode);
const MODE_JA: Record<string, string> = { greedy: "一番確率の高い行動", sample: "確率どおりに抽選" };
const MODE_SHORT: Record<string, string> = { greedy: "最大確率", sample: "抽選" };

// ---- 表示の書式 ----
const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${(v * 100).toFixed(1)}%`);
const pctTick = (v: number) => `${+(v * 100).toFixed(1)}%`;
const int = (v: number | null | undefined) => (v === null || v === undefined ? "—" : Math.round(v).toLocaleString("ja-JP"));
const hms = (s: number | null | undefined) => {
  if (s === null || s === undefined) return "—";
  const t = Math.floor(s);
  return `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};
const clock = (t: number | null) => {
  if (t === null) return "—";
  const d = new Date(t * 1000);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
/** 長さ（秒）を「386時間」「5分」「40秒」（1 時間を超えたら分は出さない：「386時間14分前」が欄で切れていた。2026-12-14 オーナー） */
const span = (sec: number) => {
  const t = Math.max(0, Math.floor(sec));
  if (t < 60) return `${t}秒`;
  const m = Math.floor(t / 60);
  return m < 60 ? `${m}分` : `${Math.floor(m / 60)}時間`;
};
const since = (t: number | null) => (t === null ? "" : `${span(Date.now() / 1000 - t)}前`);
/** 打ち手の名前を短く（u0001725 → u1725） */
const shortName = (name: string) => {
  const m = /^u(\d+)$/.exec(name);
  return m ? `u${Number(m[1])}` : name;
};
const updateOf = (name: string) => {
  const m = /^u(\d+)$/.exec(name);
  return m ? Number(m[1]) : null;
};
const sortedStats = (r: RunState = cur()) => [...r.stats.values()].sort((a, b) => a.update - b.update);
const sortedEvals = (r: RunState) => [...r.evals.values()].sort((a, b) => a.update - b.update);
const multi = () => state.runs.length > 1;
/** 実験が複数のとき、打ち手の名前に実験の名前を付ける（更新の番号は実験ごとに 0 から数え直すため） */
const playerName = (r: RunState, name: string) => (multi() && r.name ? `${r.name} ${shortName(name)}` : shortName(name));

/**
 * 実験を指定の順につないだ時間の軸。経過時間は実験をまたいで足す（実験 i の時間 = それより前の実験の最後の経過時間の和 + その実験の中の経過時間）。
 * 更新の回数も同じように足して「通算」にする
 */
interface Timeline {
  /** 実験 i・更新 u の、つないだ軸の上の時間（時間） */
  x(i: number, update: number): number | null;
  /** 実験の切れ目（実験 i の始まり）の時間 */
  starts: number[];
  end: number;
  totalUpdates: number;
  totalElapsed: number;
  totalKyokus: number;
}
function timeline(): Timeline {
  let offH = 0;
  let offU = 0;
  let sec = 0;
  let kyokus = 0;
  const offs: number[] = [];
  const rowsOf: StatsRow[][] = [];
  for (const r of state.runs) {
    const rows = sortedStats(r);
    rowsOf.push(rows);
    offs.push(offH);
    const last = rows[rows.length - 1];
    if (last) {
      offH += (hoursOf(rows, last.update) ?? 0);
      offU += last.update;
      sec += last.elapsed ?? 0;
      kyokus += last.kyokus ?? 0;
    }
  }
  return {
    x: (i, u) => {
      const h = hoursOf(rowsOf[i] ?? [], u);
      return h === null ? null : offs[i]! + h;
    },
    starts: offs,
    end: offH,
    totalUpdates: offU,
    totalElapsed: sec,
    totalKyokus: kyokus,
  };
}


// ---- グラフ ----
const CHARTS: { key: keyof PlayRates; title: string; format: (v: number) => string; tick?: (v: number) => string }[] = [
  { key: "hora_rate", title: "和了率", format: pct, tick: pctTick },
  { key: "deal_in_rate", title: "放銃率", format: pct, tick: pctTick },
  { key: "riichi_rate", title: "立直率", format: pct, tick: pctTick },
  { key: "call_rate", title: "副露率", format: pct, tick: pctTick },
  { key: "avg_hora_points", title: "平均打点", format: (v) => int(v) },
  // 和了局の収支（2026-12-30 オーナー）：報酬が点の差の段の run の行にだけある（server/watch.ts の HORA_NET_BY_STAGE）。ない時は欄ごと出さない（horaNetShown）
  { key: "hora_net", title: "和了局の収支", format: (v) => int(v) },
];

/** 和了局の収支の欄を出すか：どれかの run の stats の行に欄がある（出す段の run。値が null の行も数える） */
const horaNetShown = (): boolean => state.runs.some((r) => [...r.stats.values()].some((row) => "hora_net" in row.play));

function chartBox(id: string, title: string, wide = false, parent = "charts"): HTMLElement {
  let box = document.getElementById(id);
  if (!box) {
    box = document.createElement("div");
    box.id = id;
    box.className = wide ? "chart wide" : "chart";
    box.innerHTML = `<div class="title"><span>${title}</span><b></b></div><div class="plot"></div>`;
    $(parent).append(box);
  }
  return box;
}

/** 更新の番号 → 学習の経過時間（時間）。stats.jsonl の行の間は線形に補う */
function hoursOf(rows: StatsRow[], update: number): number | null {
  const pts = rows.filter((r) => r.elapsed !== null);
  if (pts.length === 0) return null;
  const h = (r: StatsRow) => r.elapsed! / 3600;
  let lo = 0;
  let hi = pts.length - 1;
  if (update <= pts[0]!.update) return update <= 0 ? 0 : (h(pts[0]!) * update) / pts[0]!.update;
  if (update >= pts[hi]!.update) {
    const a = pts[Math.max(0, hi - 1)]!;
    const b = pts[hi]!;
    return b.update === a.update ? h(b) : h(b) + ((h(b) - h(a)) / (b.update - a.update)) * (update - b.update);
  }
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid]!.update <= update) lo = mid;
    else hi = mid;
  }
  const a = pts[lo]!;
  const b = pts[hi]!;
  return h(a) + ((h(b) - h(a)) * (update - a.update)) / (b.update - a.update);
}

/** 段の切り替え（stats.jsonl の stage が変わった行） */
/** 実験の中で段が変わった所。段の名前（stage_name、CURRICULUM_V2 §9.4）が変わったときも数え、label は画面に出す名前 */
function stageChanges(rows: StatsRow[]): { update: number; time: number | null; label: string }[] {
  const out: { update: number; time: number | null; label: string }[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i]!;
    const q = rows[i - 1]!;
    const s = r.stage_name ?? r.stage;
    const p = q.stage_name ?? q.stage;
    if (s && p && s !== p) out.push({ update: r.update, time: r.time, label: stageText(r.stage, r.stage_name) });
  }
  return out;
}

function drawRangeButtons(): void {
  const box = $("range");
  if (box.childElementCount === 0) {
    const opts: [number, string][] = [
      [RANGE_H, `直近${RANGE_H}時間`],
      [Number.POSITIVE_INFINITY, "全期間"],
    ];
    for (const [v, label] of opts) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.dataset.range = Number.isFinite(v) ? String(v) : "all";
      b.onclick = () => {
        range = v;
        drawCharts();
      };
      box.append(b);
    }
  }
  const cur = Number.isFinite(range) ? String(range) : "all";
  for (const b of box.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.range === cur));
  document.body.dataset.range = cur;
}

/** グラフの字の下限（右の欄の --mj-min-font。固定レイアウトだけにあり、今の形は 0 ＝ 今の大きさのまま） */
const chartMinFont = (): number => Number.parseFloat(getComputedStyle($("panel")).getPropertyValue("--mj-min-font")) || 0;

/** グラフを描き直しそこねた（隠れていた）ので、見えたときに描く */
let chartsDirty = false;
function drawCharts(): void {
  timed("charts", drawChartsNow);
}

function drawChartsNow(): void {
  // 隠れているあいだ（打ち方の指標のページ）は描かない。描くと大きさ 0 の空のグラフになり、ページを戻したときに
  // 次の統計が来るまで空のまま見えていた（作業 1 の原因）。前に描いたものを残し、見えたときに描き直す
  if ($("charts").offsetWidth === 0) {
    chartsDirty = true;
    drawRangeButtons();
    return;
  }
  chartsDirty = false;
  const T = timeline();
  const m = mode();
  const vsRule = (e: EvalRow) => e.by_mode[m]?.rulebot ?? e.by_mode[e.mode]?.rulebot;
  // ボットの基準線：一番新しい評価（今の実験になければ前の実験）
  const latestEval = [...state.runs].reverse().map((r) => sortedEvals(r).at(-1)).find((e) => e !== undefined);
  const x1 = Math.max(T.end, 0.05);
  const x0 = Number.isFinite(range) ? Math.max(0, x1 - range) : 0;
  // 段の切り替えの印：実験の切れ目（2つ目から）と、実験の中で stage が変わったところ
  const vmarks: { x: number; label: string }[] = [];
  state.runs.forEach((r, i) => {
    const rows = sortedStats(r);
    const head = rows[0]?.stage ? rows[0] : r.curriculum;
    const headLabel = stageText(head?.stage, head?.stage_name);
    if (i > 0) vmarks.push({ x: T.starts[i]!, label: headLabel !== "—" ? headLabel : (r.name ?? `実験${i + 1}`) });
    for (const c of stageChanges(rows)) {
      const x = T.x(i, c.update);
      if (x !== null) vmarks.push({ x, label: c.label });
    }
  });
  const allRows = state.runs.reduce((a, r) => a + r.stats.size, 0);
  for (const c of CHARTS) {
    if (c.key === "hora_net" && !horaNetShown()) {
      document.getElementById(`chart-${c.key}`)?.remove();
      continue;
    }
    const box = chartBox(`chart-${c.key}`, c.title);
    box.dataset.points = String(allRows);
    const plot = box.querySelector<HTMLElement>(".plot")!;
    // 実験をまたいで1本の線につなげる
    const line: [number, number][] = state.runs.flatMap((r, i) =>
      sortedStats(r).flatMap((row) => {
        const v = row.play[c.key] ?? null;
        const x = T.x(i, row.update);
        return v === null || x === null ? [] : [[x, v] as [number, number]];
      }),
    );
    const dots: [number, number][] = state.runs.flatMap((r, i) =>
      sortedEvals(r).flatMap((e) => {
        const v = vsRule(e)?.a[c.key] ?? null;
        const x = T.x(i, e.update);
        return v === null || v === undefined || x === null ? [] : [[x, v] as [number, number]];
      }),
    );
    const base = latestEval ? vsRule(latestEval)?.b[c.key] : null;
    const series: Series[] = [
      { name: "学習", color: COLORS.line, points: downsample(line.filter(([x]) => x >= x0), 240) },
      { name: "評価", color: COLORS.line, points: dots, dots: true },
    ];
    plot.innerHTML = lineChart({
      width: plot.clientWidth,
      height: plot.clientHeight,
      minFont: chartMinFont(),
      series,
      x0,
      x1,
      baseline: base === null || base === undefined ? null : { value: base, label: c.format(base) },
      format: c.format,
      tick: c.tick,
      vmarks,
    });
    const lv = line[line.length - 1];
    box.querySelector("b")!.textContent = lv ? c.format(lv[1]) : "—";
  }
  // レーティング（AI の強さの推移）：各実験の最新の rating.jsonl の行の、各チェックポイントの今の値。ルールベースのボット = 1000 の破線。
  // 実験ごとに別の計算（その実験の pairs.jsonl だけで解く）なので、実験をまたいで線をつながない（STREAM_UI §3.4）。
  // 印：▲ = 最良のモデルの更新（eval の became_best）、縦の破線 = 段の切り替え
  const rbox = chartBox("ratingBox", "", true, "ratingWrap");
  // 今の実験に rating_lineage.jsonl（実験をつないだ計算、RL_TRAINING §12.1）があれば、それで1本につなぐ
  const lineage = cur().lineage;
  const joined = multi() && lineage !== null;
  rbox.dataset.joined = String(joined);
  rbox.querySelector(".title > span")!.innerHTML = `レーティング${joined ? "（実験をつないだ計算）" : multi() ? "（実験ごとの計算・つないでいない）" : ""}<small>${fx ? "　▲最良　┆段" : "　▲最良の更新　┆段の切り替え"}</small>`;
  const rplot = rbox.querySelector<HTMLElement>(".plot")!;
  const series: Series[] = [];
  const legend: Series[] = [];
  let baseline: { value: number; label: string } | null = null;
  const pmarks: { x: number; y: number }[] = [];
  if (joined) {
    // 名前は「<実験>/u<7桁>」。実験の名前（config.json の name）で、指定した実験の番号を引く。指定していない実験の打ち手は描かない
    const idx = new Map(state.runs.map((r, i) => [r.name, i] as const));
    const xOf = (name: string): number | null => {
      const mm = /^(.+)\/u(\d+)$/.exec(name);
      const i = mm ? idx.get(mm[1]!) : undefined;
      return mm && i !== undefined ? T.x(i, Number(mm[2])) : null;
    };
    const modes = Object.keys(lineage.by_mode).sort((a, b) => (a === m ? -1 : b === m ? 1 : a.localeCompare(b)));
    modes.forEach((k, j) => {
      const pts = Object.entries(lineage.by_mode[k]!)
        .flatMap(([name, v]) => {
          const x = xOf(name);
          return x === null ? [] : [[x, v] as [number, number]];
        })
        .sort((a, b) => a[0] - b[0]);
      const sr: Series = { name: MODE_SHORT[k] ?? k, color: j === 0 ? COLORS.line : COLORS.second, points: pts };
      series.push(sr);
      legend.push(sr);
    });
    const rb = lineage.by_mode[lineage.mode]?.rulebot;
    if (rb !== undefined) baseline = { value: rb, label: String(Math.round(rb)) };
    const first = lineage.by_mode[modes[0] ?? lineage.mode] ?? {};
    state.runs.forEach((run, i) => {
      for (const e of sortedEvals(run)) {
        const v = first[`${run.name}/${e.candidate}`];
        const x = T.x(i, e.update);
        if (e.became_best && v !== undefined && x !== null) pmarks.push({ x, y: v });
      }
    });
  }
  state.runs.forEach((run, i) => {
    const r = run.rating;
    if (!r || joined) return;
    const last = i === state.runs.length - 1;
    const modes = Object.keys(r.by_mode).sort((a, b) => (a === m ? -1 : b === m ? 1 : a.localeCompare(b)));
    modes.forEach((k, j) => {
      const pts = Object.entries(r.by_mode[k]!)
        .flatMap(([name, v]) => {
          const u = updateOf(name);
          const x = u === null ? null : T.x(i, u);
          return x === null ? [] : [[x, v] as [number, number]];
        })
        .sort((a, b) => a[0] - b[0]);
      const sr: Series = { name: MODE_SHORT[k] ?? k, color: j === 0 ? COLORS.line : COLORS.second, points: pts, label: last };
      series.push(sr);
      if (last) legend.push(sr);
    });
    const rb = r.by_mode[r.mode]?.rulebot;
    if (rb !== undefined) baseline = { value: rb, label: String(Math.round(rb)) };
    const first = r.by_mode[modes[0] ?? r.mode] ?? {};
    for (const e of sortedEvals(run)) {
      const v = first[e.candidate];
      const x = T.x(i, e.update);
      if (e.became_best && v !== undefined && x !== null) pmarks.push({ x, y: v });
    }
  });
  rplot.innerHTML = lineChart({ width: rplot.clientWidth, height: rplot.clientHeight, minFont: chartMinFont(), series, x0, x1, baseline, format: (v) => String(Math.round(v)), vmarks, pmarks });
  rbox.querySelector("b")!.innerHTML = legend
    .map((s) => `<span style="color:${s.color}">●</span> ${s.name} ${s.points.at(-1) ? Math.round(s.points.at(-1)![1]) : "—"}`)
    .join("　");
  drawRangeButtons();
}

// ---- 状況・評価 ----
function drawStatus(): void {
  const T = timeline();
  const run = cur();
  const rows = sortedStats(run);
  const last = rows[rows.length - 1];
  // 今の実験にまだ統計がなければ、前の実験の最後の行
  const lastAny = [...state.runs].reverse().map((r) => sortedStats(r).at(-1)).find((x) => x !== undefined);
  const curriculum = [...state.runs].reverse().map((r) => r.curriculum).find((c) => c !== null) ?? null;
  const stageSrc = last?.stage ? last : run.curriculum?.stage ? run.curriculum : lastAny;
  const stage = stageSrc?.stage ?? null;
  // 段の名前は stage_name（新①〜⑨、CURRICULUM_V2 §9.4）があればそれ、なければ stage から（オーナー 2026-12-19）
  const stageName = stageText(stage, stageSrc?.stage_name);
  $("stageBadge").textContent = stageName;
  const names = state.runs.map((r) => r.name).filter((x): x is string => !!x);
  $("runName").textContent = names.length > 0 ? `実験 ${names.join(" → ")}` : "";
  // 更新の回数：実験ごとに 0 から数え直すので、今の段の回数と通算を分ける（実験が1つなら今までどおり）
  // 決まった配置では「更新の回数」だけ（段の名前は札に出ている。長い名前で状態の欄が高くなり、グラフが下で切れた。2026-12-26 オーナー：案 i）
  $("sUpdateK").textContent = multi() && !FIXED ? `${stageName} の更新の回数` : "更新の回数";
  const n = last ? last.update : 0;
  $("sUpdate").innerHTML = lastAny
    ? `${n.toLocaleString("ja-JP")}<small>${multi() && !fx ? `通算 ${T.totalUpdates.toLocaleString("ja-JP")} 回・` : ""}${since(lastAny.time)}</small>`
    : "—";
  $("sKps").textContent = last?.kyokus_per_s === null || last?.kyokus_per_s === undefined ? "—" : last.kyokus_per_s.toFixed(1);
  $("sElapsed").textContent = lastAny ? hms(T.totalElapsed) : "—";
  $("sKyokus").textContent = lastAny ? int(T.totalKyokus) : "—";
  // 休止中：最後の統計から IDLE 秒より長くたった
  const idleFor = lastAny && lastAny.time !== null ? Date.now() / 1000 - lastAny.time : null;
  const idle = idleFor !== null && idleFor > IDLE;
  if (idle) document.body.dataset.idle = "1";
  else delete document.body.dataset.idle;
  $("idleFor").textContent = idle && lastAny ? `最後の更新から ${span(idleFor!)}（${clock(lastAny.time)}）` : "";
  // 帯の言葉：今の実験が終わりの条件で止まった・手で止めている時は、そう書く（src/run-end.ts。決めない時は今までの「休止中」。オーナー 2026-12-31）
  const end = runEnd(run.events);
  const endText = runEndText(end);
  $("idleText").textContent = endText ? (end!.kind === "ended" ? endText : `⏸ ${endText}`) : "⏸ 学習は休止中";
  if (end) document.body.dataset.runEnd = end.kind;
  else delete document.body.dataset.runEnd;
  // 柱の形の段（pillar1.jsonl がある実験）：「最新の評価」は柱 1 の最新の行（CURRICULUM_V2 §17.8、オーナー 2026-12-23）
  const p1 = [...run.pillar1.values()].sort((a, b) => a.update - b.update).at(-1);
  if (p1) {
    $("sEvalTime").innerHTML = `${clock(p1.time)}<small>${since(p1.time)}</small>`;
    $("eval").innerHTML = pillar1Html(p1, run.pillarMeta, (n) => playerName(run, n), clock(p1.time));
  }
  // 評価：今の実験の最新（なければ前の実験の最新）
  let evalRun = run;
  let e = sortedEvals(run).at(-1);
  for (let i = state.runs.length - 2; !e && i >= 0; i--) {
    evalRun = state.runs[i]!;
    e = sortedEvals(evalRun).at(-1);
  }
  if (!p1) $("sEvalTime").innerHTML = e ? `${clock(e.time)}<small>${since(e.time)}</small>` : "—";
  const c = curriculum;
  $("sCurriculum").innerHTML = c ? (c.reached ? `達した<small>→ ${targetText(c)}</small>` : `まだ<small>→ ${targetText(c)}</small>`) : "—";
  // 固定レイアウトの欄は狭いので、通算の回数は指を合わせたときだけ（数字を途中で切らない）
  if (fx) $("sUpdate").title = multi() ? `通算 ${T.totalUpdates.toLocaleString("ja-JP")} 回` : "";
  if (!p1) drawEval(e, evalRun, stage);
}

/**
 * 次の段の名前。段の名前（stage_name）のある実験は、target（"1b" など、報酬を選ぶ鍵）から名前を作ると旧の名前（①-b）になって
 * 新②と食い違うので、「次の段」とだけ出す（CURRICULUM_V2 §9.4）
 */
function targetText(c: CurriculumState): string {
  return c.stage_name ? "次の段" : stageLabel(c.target);
}

const sign = (v: number) => (v >= 0 ? "+" : "");
/** 門の量（CURRICULUM_V2 §9.3・§9.4 の gate.metric）の名前と書き方：新① の和了率は pt、新② の報酬は小数 3 桁 */
const GATE_METRIC: Record<string, [string, (v: number, unit: boolean) => string]> = {
  hora_rate: ["和了率", (v, u) => `${sign(v)}${(v * 100).toFixed(1)}${u ? "pt" : ""}`],
  reward_1b: ["報酬", (v) => `${sign(v)}${v.toFixed(3)}`],
};

/**
 * 門のある評価の行（新①・新②）：前の最良との差と、勝って置き換えたか。勝てなかった回数は curriculum.jsonl の no_win_streak を
 * 同じ更新の行から読む（画面で数えない。オーナー 2026-12-19）。段の始め（前の最良がない）はそう書く
 */
function gateLine(e: EvalRow, g: EvalGate, run: RunState, judged: string): string {
  const [label, fmt] = GATE_METRIC[g.metric] ?? [g.metric, (v: number) => `${sign(v)}${v.toFixed(3)}`];
  if (!g.best) return `<div class="best" data-part="gate">段の始め：前の最良がないので、${playerName(run, e.candidate)} を最良にした${judged}</div>`;
  const ci = g.ci95 ? `［${fmt(g.ci95[0], false)}, ${fmt(g.ci95[1], false)}］` : "";
  let verdict = "勝った・最良を置き換えた";
  if (!g.won) {
    const c = run.curriculum;
    const s = c && c.update === e.update ? c.gate : undefined;
    const rule = s?.needed != null ? `${s.needed} 回続けて勝てなければ次の段へ。` : "";
    const min = s?.minUpdatesDone === false ? "最短の更新数まではこの段を続ける。" : "";
    verdict = `勝てなかった${s ? `（${rule}${min}今 ${s.noWinStreak} 回目）` : ""}`;
  }
  return `<div class="best" data-part="gate">前の最良（${playerName(run, g.best)}）との${label}の差 <b>${g.diff !== null ? fmt(g.diff, true) : "—"}</b>${ci} → <b>${verdict}</b>${judged}</div>`;
}
const MAIN_METRIC: Record<string, [string, string, (v: number, unit: boolean) => string]> = {
  "1a": ["hora_rate", "和了率", (v, u) => `${sign(v)}${(v * 100).toFixed(1)}${u ? "pt" : ""}`],
  "1b": ["score_delta", "局収支", (v, u) => `${sign(v)}${Math.round(v).toLocaleString("ja-JP")}${u ? "点" : ""}`],
  "2": ["reward", "報酬", (v) => `${sign(v)}${v.toFixed(3)}`],
};
MAIN_METRIC["3"] = MAIN_METRIC["2"]!;

/** 平均着順の差の表記（小数 3 桁、符号つき） */
const rankDiff = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(3)}`;
/** 評価の相手の名前（jsonl の名前）の見せ方：③ の出発点（s3_init/…）は「③ の出発点」 */
function opponentLabel(run: RunState, key: string): string {
  if (key.startsWith("s3_init/")) return "③ の出発点";
  return playerName(run, key);
}

function drawEval(e: EvalRow | undefined, run: RunState, stageNow: string | null): void {
  const box = $("eval");
  if (!e) {
    box.innerHTML = `<div class="ehead"><b>評価の結果</b><span>まだありません</span></div>`;
    return;
  }
  const m = e.by_mode[mode()] ? mode() : e.mode;
  const res = e.by_mode[m];
  const rb = res?.rulebot;
  // 今の形は、指標を横・AI とボットを縦に並べて 3 行に（2026-12-18 オーナー：空いた高さで言葉の説明を出す）。固定レイアウトの評価は 1 つのページで、縦に余りがあり横が狭いので、指標を縦に 5 行のまま
  let table = "";
  if (rb) {
    const cols = ["平均順位", "和了率", "放銃率", "平均打点"];
    const cells = [rb.a, rb.b].map((x) => [x.avg_rank?.toFixed(3) ?? "—", pct(x.hora_rate), pct(x.deal_in_rate), int(x.avg_hora_points)]);
    const who = [`AI（${playerName(run, e.candidate)}）`, "ボット"];
    const grid = fx ? [["", ...who], ...cols.map((c, i) => [c, ...cells.map((v) => v[i]!)])] : [["", ...cols], ...who.map((w, i) => [w, ...cells[i]!])];
    table = `<table>${grid.map((r, i) => `<tr>${r.map((x) => (i === 0 ? `<th>${x}</th>` : `<td>${x}</td>`)).join("")}</tr>`).join("")}</table>`;
  }
  let best = "";
  const judged = m !== e.mode ? `（判定は${MODE_SHORT[e.mode] ?? e.mode}）` : "";
  if (e.gate) best = gateLine(e, e.gate, run, judged);
  else if (e.best_before && res?.best) {
    // 段の主な指標（RL_TRAINING §6.3：①-a は和了率、①-b は局収支、②・③ は報酬）
    const stage = stageNow ?? "1a";
    const [key, label, fmt] = MAIN_METRIC[stage] ?? MAIN_METRIC["2"]!;
    const d = res.best.diff[key];
    const ci = d?.ci95 ? `［${fmt(d.ci95[0], false)}, ${fmt(d.ci95[1], false)}］` : "";
    best = `<div class="best">最良（${playerName(run, e.best_before)}）との${label}の差 <b>${d ? fmt(d.diff, true) : "—"}</b>${ci} → <b>${e.became_best ? "最良に更新" : "更新なし"}</b>${judged}</div>`;
  }
  // ③：平均着順の差（AI − 相手）と 95% の区間（eval.jsonl の値のまま。2026-12-10 オーナー）。対ボットと、ほかの相手（③ の出発点など）
  let ranks = "";
  if (stageNow === "3" && res) {
    const vs: [string, EvalVs | undefined][] = [["ボット", res.rulebot], ...Object.entries(res.others ?? {}).map(([k, v]) => [opponentLabel(run, k), v] as [string, EvalVs])];
    const items = vs
      .map(([label, v]) => [label, v?.diff.avg_rank] as const)
      .filter((x): x is readonly [string, { diff: number; ci95: [number, number] | null }] => !!x[1])
      .map(([label, d]) => `<span data-part="rank-diff">対${label} <b>${rankDiff(d.diff)}</b>${d.ci95 ? `［${rankDiff(d.ci95[0])}, ${rankDiff(d.ci95[1])}］` : ""}</span>`);
    if (items.length > 0) ranks = `<div class="rankdiff" data-part="eval-rank">平均着順の差（AI − 相手、95% の区間。小さいほど良い）：${items.join("・")}</div>`;
  }
  box.innerHTML = `<div class="ehead"><b>最新の評価（${MODE_JA[m] ?? m}で対局）</b><span>${clock(e.time)}</span></div>${table}${ranks}${best}`;
}

// ---- 学習の出来事（画面の端に短く。新しい順に 4 件） ----
interface Happening {
  time: number;
  text: string;
}
const EVENT_JA: Record<string, (e: TrainingEvent) => string | null> = {
  start: () => "学習を開始した",
  resume: (e) => `学習を再開した${e.update !== null ? `（更新 ${e.update.toLocaleString("ja-JP")} から）` : ""}`,
  stop: (e) => `学習を止めた${e.update !== null ? `（更新 ${e.update.toLocaleString("ja-JP")}）` : ""}`,
  memorial: (e) => (e.update ? `節目のモデルを保存した（u${e.update}）` : null),
  // 柱 3 の後戻り（CURRICULUM_V2 §17.8）：学習が戻した時の行（update：戻した時の更新、to_update：戻した先）
  rollback: (e) => (e.update !== null && e.to_update !== undefined ? `後戻りした（u${e.update} で u${e.to_update} に戻した）` : null),
};

/** 最良の更新の出来事：門のある行（新①・新②）は「門を通った」、段の始めは最良にしたこと、門のない行（旧の実験）は今までどおり */
function bestText(r: RunState, e: EvalRow): string {
  if (e.gate?.best) return `門を通った：${playerName(r, e.candidate)} が前の最良 ${playerName(r, e.gate.best)} に勝った`;
  if (e.gate) return `段の始めのモデル ${playerName(r, e.candidate)} を最良にした`;
  return `最良のモデルが ${playerName(r, e.candidate)} に更新された`;
}

function happenings(): Happening[] {
  const out: Happening[] = [];
  // 実験が複数のときは、どの実験の出来事かを頭に付ける
  for (const r of state.runs) {
    const pre = multi() && r.name ? `${r.name}：` : "";
    for (const e of r.events) {
      const t = EVENT_JA[e.event]?.(e);
      if (t && e.time !== null) out.push({ time: e.time, text: pre + t });
    }
    // 柱の形の段では「門を通った」などの最良の出来事は出さず、採用した・採用しなかった・伸びが止まった（src/pillars.ts）
    if (r.pillar1.size > 0) for (const h of pillarHappenings(r.pillar1.values(), r.pillar2.values(), (n) => playerName(r, n))) out.push({ time: h.time, text: pre + h.text });
    else for (const e of r.evals.values()) if (e.became_best && e.time !== null) out.push({ time: e.time, text: bestText(r, e) });
    const c = r.curriculum;
    if (c?.reached_at && c.reached_at.time !== null) out.push({ time: c.reached_at.time, text: `${pre}${c.stage_name ? "次の段へ進む" : `次の段（${stageLabel(c.target)}）の`}目安に達した` });
    for (const s of stageChanges(sortedStats(r))) if (s.time !== null) out.push({ time: s.time, text: `${pre}段が ${s.label} に切り替わった` });
  }
  return out.sort((a, b) => b.time - a.time);
}

function drawTicker(): void {
  const box = $("ticker");
  const list = happenings().slice(0, 4);
  const now = Date.now() / 1000;
  const title = box.querySelector(".tk-title");
  box.replaceChildren(...(title ? [title] : []));
  for (const h of list) {
    const row = document.createElement("div");
    row.className = now - h.time < 15 * 60 ? "tk tk-new" : "tk";
    row.dataset.part = "happening";
    const t = document.createElement("time");
    t.textContent = clock(h.time);
    const tx = document.createElement("span");
    tx.textContent = h.text;
    row.append(t, tx);
    box.append(row);
  }
  if (list.length === 0) {
    const row = document.createElement("div");
    row.className = "tk";
    row.textContent = "まだありません";
    box.append(row);
  }
  trimTicker();
}

/**
 * 入りきらない出来事の行は出さない（途中で切れた行を見せない）：右の欄全体が画面に収まるまで、古い方から消す。最低 1 件は残す。
 * それでも入らない間だけ（休止中の帯が出ている・説明が長いとき）、言葉の説明を外し、次に、今の形は「再生中」の行、固定レイアウトは
 * 打ち方の指標の補足の行を外す（固定レイアウトの「再生中」は状況の行にあるので外さない）。最後の備えに、残りの出来事の欄も外す
 * （今の形は 2026-12-17、固定レイアウトは 2026-12-18 オーナー：休止中の「グラフ 2」で素材の出どころが切れていた）。
 * 一番下の素材の出どころは、規約のために常に見せるので切らない（STREAM_UI §3.12）。
 * 欄の大きさは文字の読み込みや休止中の表示で後から変わるので、欄の大きさが変わるたびにも呼ぶ（ResizeObserver）
 */
function trimTicker(): void {
  const panel = $("panel");
  const rows = [...$("ticker").querySelectorAll<HTMLElement>(".tk")];
  const over = (): boolean => panel.scrollHeight > panel.clientHeight + 1;
  $("tip").hidden = false;
  $("ticker").hidden = false;
  if (!fx) $("now").hidden = false;
  // 補足の行も、測る前に全部戻す（前に外したままで測ると、先に外すはずの説明が残り、補足の方が消える）
  const subs = fx ? [...$("behavior").querySelectorAll<HTMLElement>(".bh-sub")] : [];
  for (const e of subs) e.hidden = false;
  while (rows.length > 1 && over()) rows.pop()!.remove();
  if (over()) $("tip").hidden = true;
  if (!fx && over()) $("now").hidden = true;
  // 固定レイアウト：打ち方の指標の補足の行を後ろから外す（途中で切れた行・数字を見せない）
  while (subs.length > 0 && over()) subs.pop()!.hidden = true;
  // 最後の備え（評価の欄が長いとき、固定レイアウトの休止中の「グラフ 2」など）。固定レイアウトは、素材の出どころが本当に切れるときだけ
  // （学習中の「グラフ 2」は下の余白にかかるだけで切れないので、出来事を残す）
  const cut = (): boolean => $("credits").getBoundingClientRect().bottom > panel.getBoundingClientRect().bottom + 0.5;
  if (fx ? cut() : over()) $("ticker").hidden = true;
}
// 欄そのものと、欄の子の全部（素材の表記・凡例・見出しなど、後から伸びる子も）。決まった子だけを見ていたときは、見ていない子が伸びると
// 次に何かが動くまであふれたままだった（CI の stream-720 でたまに落ちた、2026-12-15）
const panelObserver = new ResizeObserver(() => trimTicker());
panelObserver.observe(document.getElementById("panel")!);
for (const el of document.getElementById("panel")!.children) panelObserver.observe(el);
void document.fonts.ready.then(() => drawTicker());

// ---- 打ち方の指標（behavior.jsonl）と、グラフとの切り替え ----
function behaviorRows(): BehaviorRow[] {
  const T = timeline();
  return state.runs
    .flatMap((r, i) => [...r.behavior.values()].map((b) => ({ b: withFever(r, b), x: T.x(i, b.update) ?? i * 1e6 + b.update })))
    .sort((a, b) => a.x - b.x)
    .map((v) => v.b);
}
/** 評価の行に fever の欄がなく、同じ更新の behavior_fever.jsonl の行があれば、その fever の欄を足す（出す指標の一覧も合わせる。オーナー 2026-12-26） */
function withFever(r: RunState, b: BehaviorRow): BehaviorRow {
  const f = b.fever ? undefined : r.behaviorFever.get(b.update);
  if (!f) return b;
  return { ...b, fever: f.fever, ...(b.show && f.show ? { show: [...b.show, ...f.show.filter((k) => !b.show!.includes(k))] } : {}) };
}
/**
 * フィーバーの指標の行（実験をまたいで時間の順）：評価の行（behavior.jsonl）の fever の欄と、behavior_fever.jsonl の行。
 * 同じ更新の番号なら評価の行に足したもの、合わなければ behavior_fever.jsonl の行だけで並べる（オーナー 2026-12-26）
 */
function feverRows(): FeverRow[] {
  const T = timeline();
  return state.runs
    .flatMap((r, i) => {
      const fromEval = [...r.behavior.values()].map((b) => withFever(r, b)).filter((b) => b.fever);
      const seen = new Set(fromEval.map((b) => b.update));
      const own = [...r.behaviorFever.values()].filter((f) => !seen.has(f.update));
      return [...fromEval.map((b): FeverRow => ({ update: b.update, time: b.time, candidate: b.candidate, fever: b.fever!, ...(b.show ? { show: b.show } : {}) })), ...own].map((f) => ({ f, x: T.x(i, f.update) ?? i * 1e6 + f.update }));
    })
    .sort((a, b) => a.x - b.x)
    .map((v) => v.f);
}
/** フィーバーの指標のページがあるか（タブを出し、ページの回りに入れる） */
function markFever(): void {
  if (hasFeverPage(feverRows())) document.body.dataset.fever = "1";
  else delete document.body.dataset.fever;
}

/** ③ の見張りの行（実験をまたいで時間の順） */
function stage3Rows(): Stage3Row[] {
  const T = timeline();
  return state.runs
    .flatMap((r, i) => [...r.stage3.values()].map((b) => ({ b, x: T.x(i, b.update) ?? i * 1e6 + b.update })))
    .sort((a, b) => a.x - b.x)
    .map((v) => v.b);
}

/** 伸びの見張りの行（柱 2。実験をまたいで時間の順）と、その最後の実験の meta */
function growthRows(): { rows: Pillar2Row[]; meta: PillarMeta | null } {
  const T = timeline();
  const rows = state.runs
    .flatMap((r, i) => [...r.pillar2.values()].map((b) => ({ b, x: T.x(i, b.update) ?? i * 1e6 + b.update })))
    .sort((a, b) => a.x - b.x)
    .map((v) => v.b);
  const metaRun = [...state.runs].reverse().find((r) => r.pillar2.size > 0);
  return { rows, meta: metaRun?.pillarMeta ?? null };
}

function drawBehavior(): void {
  const rows = behaviorRows();
  const last = rows[rows.length - 1];
  const title = last ? `評価のたびに測る・${last.candidate ? shortName(last.candidate) : `更新 ${last.update}`}・${clock(last.time)}` : "";
  const host = $("behavior");
  if (page === "stage3") renderStage3(host, stage3Rows(), Math.max(40, Math.round(host.clientWidth * 0.16)));
  else if (page === "fever") {
    const fr = feverRows();
    const fl = fr[fr.length - 1];
    renderFever(host, fr, fl ? `評価のたびに測る・${fl.candidate ? shortName(fl.candidate) : `更新 ${fl.update}`}・${clock(fl.time)}` : "", Math.max(40, Math.round(host.clientWidth * 0.16)));
  }
  else if (page === "growth") {
    const g = growthRows();
    host.innerHTML = growthHtml(g.rows, g.meta, Math.max(40, Math.round(host.clientWidth * 0.16)));
  } else renderBehavior(host, rows, title, Math.max(40, Math.round(host.clientWidth * 0.16)));
  document.body.dataset.behavior = String(rows.length);
}

/** 今のページ（charts：打ち方のグラフ、behavior：打ち方の指標）。指標がまだなければグラフ */
let page: Page = PAGE === "rotate" ? "charts" : PAGE;
function showPage(p: Page): void {
  const charts = $("charts");
  const beh = $("behavior");
  // 指標のページはグラフと同じ高さにする（ページを替えても右の欄の並びが動かない）
  if (charts.offsetHeight > 0) beh.style.height = `${charts.offsetHeight}px`;
  page = p;
  document.body.dataset.page = p;
  for (const t of document.querySelectorAll<HTMLElement>("#pagetabs [data-page]")) t.setAttribute("aria-selected", String(t.dataset.page === p));
  if (p === "behavior" || p === "fever" || p === "stage3" || p === "growth") drawBehavior();
  else if (p !== "eval" && (chartsDirty || [...document.querySelectorAll("#charts .plot svg")].some((s) => !(Number(s.getAttribute("width")) > 0)))) drawCharts();
  // ページを替えると欄の中身の高さが変わるが、欄そのものの大きさは変わらないことがある（ResizeObserver が呼ばれない）。
  // 替えたその場で出来事の行を削る（CI 49314400980：固定の形のグラフ 2 で欄から 12px はみ出した）
  trimTicker();
}
window.setInterval(() => {
  if (PAGE !== "rotate") return;
  // グラフ → 打ち方の指標 → ③ の見張り（あれば）→ グラフ
  const hasB = state.runs.some((r) => r.behavior.size > 0);
  const has3 = state.runs.some((r) => r.stage3.size > 0);
  const hasF = hasFeverPage(feverRows());
  const hasG = state.runs.some((r) => r.pillar2.size > 0);
  // 固定レイアウト（GAME_UI §9.20）：学習の欄が小さいので、グラフ 1（和了率・放銃率・立直率）→ グラフ 2（副露率・平均打点・レーティング）→
  // グラフ 3（和了局の収支。出す段の run だけ、2026-12-30 オーナーの案 A）→ 最新の評価 → 打ち方の指標 → ③ の見張り を 1 つずつ
  const order: Page[] = [...(fx ? (["charts", "charts2", ...(horaNetShown() ? ["charts3"] : []), "eval"] as Page[]) : (["charts"] as Page[])), ...(hasB ? (["behavior"] as Page[]) : []), ...(hasF ? (["fever"] as Page[]) : []), ...(has3 ? (["stage3"] as Page[]) : []), ...(hasG ? (["growth"] as Page[]) : [])];
  showPage(order[(order.indexOf(page) + 1) % order.length] ?? "charts");
}, PAGESEC * 1000);

// ---- 言葉の説明（一定時間ごとに切り替える） ----
const TIPS: [string, string][] = [
  // 1 行の説明（オーナー 2026-12-18、STREAM_UI §3.4）。並びは前と同じ（テストが番号で引くため。足すときは後ろに）
  ["和了率", "1局のうちに和了できた割合"],
  ["放銃率", "1局のうちに振り込んだ割合"],
  ["立直率", "1局のうちに立直をかけた割合"],
  ["副露率", "1局のうちに鳴いた割合"],
  ["平均打点", "和了したときの手の点数の平均（レーキの前）"],
  ["レーティング", "強さの物差し。ボットが 1000"],
  ["評価", "同じ牌山で席を入れ替えて強さを測る"],
  ["最良のモデル", "評価で一番強かった AI"],
  ["段", "学習の課題の段階"],
  ["判断カード", "★ 確率が最大、黄色 選んだ手"],
  ["打ち方の指標", "AI 同士の 600 局で測った値"],
  ["立直の確率", "立直できるときに選ぶ確率"],
  ["一番広い待ち", "残りが最多の待ちを選ぶ確率"],
  ["ポン", "できるときに鳴く確率"],
  ["ポンの後", "和了に一番近づく牌を切る確率"],
  ["役のないポン", "役なしの聴牌で終わる割合"],
  ["危ない牌", "現物があるのに切る確率"],
  ["立直への放銃率", "立直者に振り込んだ割合"],
  // AI の読み（§3.2.1）
  ["AI の読み", "見えている情報だけで読んだ確率"],
  ["放銃", "切ったら振り込むと AI が読んだ確率"],
  // 第23版（2026-12-12 オーナー）。点の見込みの牌譜（フィーバーの②）では「想定点差」に替える（drawTip、2026-12-26 オーナー）
  ["想定pt差", "選んだ手との想定ptの差"],
  // 判断カードの点差の欄（§3.2.3）。見る人は欄に指を合わせられないので（オーナー 2026-12-18）
  ["点差", "相手との差の動き。得・損は自分から見て"],
  // 和了局の収支（2026-12-30 オーナー）。欄を出さない run では飛ばして次の説明を出す（drawTip）
  ["和了局の収支", "和了した局の、レーキを引いた後の点の平均"],
];
/** 判断カードが点の見込み（value_outlook.unit "points"）のときの「想定pt差」の代わり（2026-12-26 オーナー） */
const POINTS_TIP: [string, string] = ["想定点差", "その手を選んだ時の、この局の点の見込みと、選んだ手との差（点）"];
let tipIndex = 0;
function drawTip(): void {
  let i = tipIndex % TIPS.length;
  if (TIPS[i]![0] === "和了局の収支" && !horaNetShown()) i = (i + 1) % TIPS.length;
  const [k, v] = TIPS[i]![0] === "想定pt差" && reads?.points ? POINTS_TIP : TIPS[i]!;
  $("tip").innerHTML = `<b>${k}</b>：${v}`;
  $("tip").dataset.tip = String(i);
  // 外している間は ResizeObserver が呼ばれないので、短い説明に替わったらここで戻す
  trimTicker();
}

// ---- 牌譜の再生 ----
const engine = new Engine();
let model: ReplayModel | null = null;
let current: SampleEntry | null = null;
let selection: SelectionMode | null = null;
/** 今の牌譜の注釈の predict（AI の読み）。予測のない注釈・reads=0 なら null */
let reads: StreamReads | null = null;
const played = new Set<string>();
let timer: number | null = null;
let closedResult: string | null = null;
let gameEndShown = false;
let loading = false;
/** 今の速さ（ms/手）。画面の操作で変えられる */
let speed = SPEED;
/**
 * 手で操作している（STREAM_UI §3.8）。一時停止・1手・局の移動・飛ぶ・過去の牌譜を選ぶと true になり、
 * そのあいだは次の牌譜へ自動で進まない（今の牌譜の終わりで止まる）。「最新に戻る」で false（いつもの自動再生）
 */
let manual = false;
/** 最後の操作（画面の隅の表示に使う） */
let lastAction: "pause" | "back" | "forward" | "jump" | "pick" | "play" = "play";

/**
 * 読めなかった牌譜（id → 理由）。飛ばして次の牌譜へ進み、同じ牌譜を何度も読み直さない。
 * WASM の知らないルールの項目がある牌譜（学習の側が新しい版のルールで書いた）は、知らない項目の名前を画面に出す（STREAM_UI §3.7）
 */
const bad = new Map<string, { update: number; message: string }>();

/** WASM の読み込みの失敗を、画面に出す文に（ルールの知らない項目なら作り直しの案内と項目の名前） */
function explainLoadError(id: string, raw: string): string {
  const unknown = /unknown field `([^`]+)`/.exec(raw);
  if (unknown && /rules/.test(raw)) {
    return `この牌譜は新しい版のルールで書かれています。最新を取り込み、WASM を作り直してください（pnpm build:wasm）。知らない項目：${unknown[1]}（牌譜：${id}）`;
  }
  return `牌譜を読めませんでした（${id}）：${raw.replace(/^Error:\s*/, "")}`;
}

function drawNotice(): void {
  const box = $("notice");
  // 今流している牌譜より新しい牌譜が読めなかったときだけ出す（古い牌譜が読めないだけなら、新しい牌譜を流していれば出さない）
  const newest = [...bad.entries()].sort((a, b) => b[1].update - a[1].update)[0];
  const show = newest !== undefined && (current === null || newest[1].update >= current.update);
  box.hidden = !show;
  box.textContent = show ? newest[1].message : "";
  document.body.dataset.notice = show ? "1" : "";
}

// ---- 次に流す局（STREAM_UI §2.3）：牌譜を作るサーバーが今打った局を先に頼んでおき、なければ予備の牌譜 ----
/** 頼んで受け取った、まだ流していない局（先頭から流す） */
const liveReady: SampleEntry[] = [];
/** 受け取った局の牌譜と注釈（読み込みのときに使う。配信のサーバーにも直近 30 局ある） */
const liveTexts = new Map<string, { log: string; annot: string }>();
let livePending = false;
let liveFailures = 0;
let liveRetryAt = 0;
/** 直近に流した・受け取った局の牌山の種（同じ牌山の局を続けて流さない。D-126） */
const recentSeeds: string[] = [];
/** 牌譜を作るサーバーの直近の様子（画面の隅の表示に使う） */
/** ok：つながっている、down：つながらない・遅い・エラー、busy：作り置きがない（503）、none：まだ頼んでいない */
let liveState: "ok" | "down" | "busy" | "none" = "none";
/** 流さなかった今打った局（選び方が livemode と違う）の数 */
let liveSkipped = 0;
let liveDupes = 0;
/** 予備の牌譜を流した回数（新しい更新の局の中でまんべんなく選ぶ） */
const playCount = new Map<string, number>();
/** 最後に流し始めた局の情報（テスト用） */
let lastPlaying: PlayingInfo | null = null;

/** 次の1局を頼んでおく（今の局を流しているあいだに）。つながらない・遅い・エラーは、間をあけてやり直す */
function prefetch(): void {
  if (!state.gen || livePending || liveReady.length > 0 || Date.now() < liveRetryAt) return;
  livePending = true;
  const ac = new AbortController();
  const t = window.setTimeout(() => ac.abort(), 15000);
  void (async () => {
    try {
      const res = await fetch("api/gen/next", { signal: ac.signal, cache: "no-store" });
      if (res.status === 503) {
        // 作り置きがない：向こうの言う秒数（上限 genretry）だけ待って頼み直す。その間は予備の牌譜
        const b = (await res.json().catch(() => ({}))) as { retryAfter?: number };
        liveState = "busy";
        liveRetryAt = Date.now() + Math.min(GENRETRY, Math.max(1, b.retryAfter ?? 5) * 1000);
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const g = (await res.json()) as GenGame;
      liveFailures = 0;
      liveState = "ok";
      if (!g.key || !g.log) throw new Error("bad game");
      // 念のための確かめ：直近に流した局と同じ牌山・流さない選び方（livemode）の局なら、流さずに次を頼む
      const wrongMode = LIVE_MODE !== "any" && g.mode !== LIVE_MODE;
      if (wrongMode || recentSeeds.includes(g.wallSeed) || liveReady.some((x) => x.wallSeed === g.wallSeed)) {
        if (wrongMode) liveSkipped++;
        else liveDupes++;
        livePending = false;
        window.clearTimeout(t);
        window.setTimeout(prefetch, 200);
        return;
      }
      liveTexts.set(g.key, { log: g.log, annot: g.annot });
      for (const k of liveTexts.keys()) if (liveTexts.size > 10) liveTexts.delete(k);
      liveReady.push({ id: g.key, update: -1, mode: g.mode, game: g.id ?? g.key, time: g.created ?? Date.now() / 1000, wall: "new", live: true, model: g.model, wallSeed: g.wallSeed });
    } catch {
      liveFailures++;
      liveState = "down";
      liveRetryAt = Date.now() + Math.min(GENRETRY, 1000 * 2 ** Math.min(liveFailures, 5));
    } finally {
      window.clearTimeout(t);
      livePending = false;
      drawLiveBadge();
    }
  })();
}
window.setInterval(prefetch, 2000);

/**
 * 予備の牌譜：新しい牌山の局（.fresh.・同じ名前がほかの更新にない局）だけ。固定の牌山の局（.fixed.）は流さない。
 * 新しい更新の局だけ（古い更新へ戻っていかない）から、流した回数の少ないものを選ぶ（src/fallback.ts）
 */
function pickFallback(): SampleEntry | null {
  return chooseFallback(state.samples, { mode: mode(), bad: (id) => bad.has(id), playCount: (id) => playCount.get(id) ?? 0, currentId: current?.id ?? null });
}

/** 受け取って流していない今打った局があるか（直近に流した局と同じ牌山の局は数えない。pickNext が飛ばすので） */
function liveWaiting(): boolean {
  return liveReady.some((g) => !g.wallSeed || !recentSeeds.includes(g.wallSeed));
}

/** 予備の牌譜から今打った局へ、半荘の途中（局の終わり）で切り替えた記録（テスト用。直近 20 件） */
const liveSwitches: { from: string; kyoku: number; kyokus: number; to: string }[] = [];

/** 次に流す局：牌譜を作るサーバーの局があればそれ、なければ予備の牌譜（待たない。画面を止めない） */
function pickNext(): SampleEntry | null {
  prefetch();
  while (liveReady.length > 0) {
    const g = liveReady.shift()!;
    if (!g.wallSeed || !recentSeeds.includes(g.wallSeed)) return g;
  }
  return pickFallback();
}

/** 画面の隅：今流している局が「最新のモデルで今打った局」か、予備の牌譜か */
function drawLiveBadge(): void {
  const box = $("liveBadge");
  const c = current;
  if (!c) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const modeJa = MODE_SHORT[c.mode] ?? c.mode;
  if (c.live) {
    box.dataset.kind = "live";
    box.textContent = `● 最新のモデルで今打った局・${c.model ? displayName(c.model, cur()).long : "AI"}（${modeJa}）`;
  } else {
    box.dataset.kind = "saved";
    const why = !state.gen ? "" : liveState === "down" ? "・牌譜を作るサーバーにつながらないため" : liveState === "busy" ? "・牌譜を作るサーバーの作り置きを待っているため" : "";
    box.textContent = `保存した牌譜（更新 ${c.update.toLocaleString("ja-JP")}・${c.wall === "same" ? "同じ牌山" : "新しい牌山"}・${modeJa}${why}）`;
  }
  document.body.dataset.live = c.live ? "1" : "";
}

/** 学習している席：players の name が「<今の実験>@u…」の席（学習のセッションが書く。RL_TRAINING §12.2）。なければ席 0 */
function learnerSeat(v: { seats: { seat: number; name: string }[] }): number {
  const run = cur().name;
  const s = run ? v.seats.find((x) => x.name.startsWith(`${run}@u`)) : undefined;
  return s ? s.seat : 0;
}

/** フィーバーの和了の窓の、アリスのめくり（REPLAY_UI §5.3）。めくるのは 1 手進んで窓が出たときだけ。飛んだとき・窓が短いときは最初から全部見せる */
const flip = new AliceFlip();
function flipBefore(rk: string | null, animate: boolean): number | undefined {
  if (!model) return undefined;
  const ended = model.atEnd && !!model.meta.game_end && (gameEndShown || manual);
  return flip.before(model.view, resultShown(rk) && !ended, animate && ANIM && !lightMode && HOLD >= ALICE_MIN_HOLD_MS);
}

const resultKey = () => (model ? keyOf(model.view) : null);

/** 演出フェーズ（@mj/table-model の SHOUT_PHASE_MS）：1 手進んで和了の行に来たら、発声を見せる間は点数の窓を出さない（REPLAY_UI §5.2） */
const phase = new ShoutPhase();
let phaseTimer: number | null = null;
/** 結果の窓を出すか：閉じていない結果で、演出フェーズの中でない */
const resultShown = (rk: string | null): boolean => rk !== null && rk !== closedResult && !phase.active(rk, performance.now());
/** 1 手進んで動かす描き方で、和了の発声があれば演出フェーズを始め、終わったら窓を出して描き直す */
function startPhase(animate: boolean): void {
  if (!model || !animate || !ANIM || lightMode) return;
  const rk = resultKey();
  if (rk === null || rk === closedResult) return;
  const now = performance.now();
  const ms = shoutPhaseMs(cuesBetween(model.previous, model.view, { use: model.drawnUse }).shout?.kind);
  if (ms <= 0 || phase.active(rk, now)) return;
  phase.start(rk, ms, now);
  if (phaseTimer !== null) window.clearTimeout(phaseTimer);
  phaseTimer = window.setTimeout(() => {
    phaseTimer = null;
    phase.clear();
    if (resultKey() === rk) draw(false, true);
  }, ms);
}

/** 直前の描き直しで替えた席の札とカードの数（テストから読む） */
let bandRedrawn = 0;

/** opening：演出フェーズが終わって点数の窓を出す描き方（窓の演出をする） */
function draw(animate = false, opening = false): void {
  const t = performance.now();
  timed("table", () => drawNow(animate, opening));
  if (animate) countMove(performance.now() - t);
}

function drawNow(animate = false, opening = false): void {
  if (!model) return;
  startPhase(animate);
  if (fx) {
    drawNowFixed(fx, animate, opening);
    return;
  }
  const host = $("table");
  const raw = model.view;
  // 席の札は見せる名前に（学習のセッションが players の name に席ごとのモデルを書く予定。古い牌譜は seat0 などのまま）
  const v = { ...raw, seats: raw.seats.map((x) => ({ ...x, name: displayName(x.name, cur()).short })) };
  // 卓の周りに少し余白（左右 12px・下 8px）
  // 低い画面（1280×720 など）では他家の手牌の帯を太くする（横向きの 7〜9 筒が読める大きさに。REPLAY_UI §7.3）。
  // 帯に入らない席（槓が多いなど）があれば render-2d が他家の牌をそろえて縮める
  const metrics = computeMetrics(host.clientWidth - 24, host.clientHeight - 8, model.meta.num_players, "landscape", { maxRiver: 52, doraTop: true, oppUnits: window.innerHeight <= 800 ? OPP_UNITS_LOW : 21, selfMelds: SELF_MELDS, ...BLOCK });
  const seat = Math.min(SEAT ?? learnerSeat(raw), model.meta.num_players - 1);
  const mine = model.annotations.find((a) => a.seat === seat);
  const s = raw.seats[seat];
  const before = animate && ANIM && !lightMode ? captureRects(host) : null;
  const rk = resultKey();
  const aliceShown = flipBefore(rk, animate || opening);
  render(host, v, {
    devMode: true, // 全情報版の牌譜：全員の手牌を表に出す
    viewSeat: seat,
    metrics,
    // 対局の終わりの窓（順位・精算）の名前も、席の札と同じ見せる名前に（半荘の牌譜。2026-12-10）
    meta: { ...model.meta, players: model.meta.players.map((p) => displayName(p, cur()).short) },
    ai: { show: true, loaded: true, annotation: mine && s ? layoutAnnotation(mine, s) : null, mode: selection, otherSeats: [] },
    showResult: resultShown(rk),
    // その局の祝儀（祝儀のあるルールだけ。窓は和了・流局の行で出るが、祝儀は kyoku_end の卓にある。オーナー 2026-12-28）
    resultChips: model.endChips,
    aliceShown,
    // 手で操作しているときは、牌譜の最後にいれば対局の終わりの窓を出す
    showGameEnd: model.atEnd && !!model.meta.game_end && (gameEndShown || manual),
    // 段位のない打ち手（AI・ボット）の名札に「段位 —」を出さない
    rankless: raw.seats.filter((x) => isAiName(x.name)).map((x) => x.seat),
    // ツモった牌でした暗槓は表の 1 枚をツモった牌に（REPLAY_UI §5.4）
    ankanDrawn: model.ankanDrawn(),
  });
  // ここからは書くだけ（読みは下でまとめて。読みと書きを交互にすると、そのたびにレイアウトをやり直す。STREAM_UI §3.10 の案 A）
  bandRedrawn = renderSeatBand($("seatband"), raw, model.allAnnotations, seat, cur(), reads);
  const c = current;
  setHtml(
    $("now"),
    !c
      ? ""
      : c.live
        ? `再生中：<b>最新のモデルで今打った局</b>（${MODE_JA[c.mode] ?? c.mode}）　${model.meta.game_id}`
        : `再生中：<b>更新 ${c.update.toLocaleString("ja-JP")}</b> の自己対戦（${MODE_JA[c.mode] ?? c.mode}）　${model.meta.game_id}`,
  );
  document.body.dataset.sample = c?.id ?? "";
  document.body.dataset.event = String(raw.event_idx);
  document.body.dataset.kyoku = String(model.kyokuPos);
  drawMode();
  // 読む：席のカードの字の大きさ → 牌の動きの行き先 → 操作の部品・「今打った局」の置き場
  fitSeatCards();
  if (before) {
    const use = model.drawnUse;
    playCues(host, before, cuesBetween(model.previous, raw, { use }), { duration: Math.min(240, Math.round(speed * 0.6)) });
    if (use?.used === "drawn") flashes.add(use);
  }
  flashes.apply(host, raw);
  flip.after(host);
  controls?.place(controlsArea());
  placeLiveBadge();
}

/** 前に書いた HTML と同じなら書かない（同じでも書くとレイアウトをやり直す） */
const shownHtml = new WeakMap<HTMLElement, string>();
function setHtml(e: HTMLElement, html: string): void {
  if (shownHtml.get(e) === html && e.innerHTML !== "") return;
  e.innerHTML = html;
  shownHtml.set(e, html);
}

/**
 * 固定レイアウトで描く（GAME_UI §9.20）：卓は renderFixed（対戦と同じ。手牌の下の線なし・牌ごとの状態なし）、
 * 判断カードは 3 つの枠、手牌ごとの確率は牌の上、選び方・価値・牌に結び付かない候補は状況の行。置き場所は矩形と手がかりの点だけで決める
 */
function drawNowFixed(stage: FixedStage, animate: boolean, opening = false): void {
  if (!model) return;
  const raw = model.view;
  const v = { ...raw, seats: raw.seats.map((x) => ({ ...x, name: displayName(x.name, cur()).short })) };
  const seat = Math.min(SEAT ?? learnerSeat(raw), model.meta.num_players - 1);
  const mine = model.annotations.find((a) => a.seat === seat);
  const before = animate && ANIM && !lightMode ? captureRects(stage.screen) : null;
  const rk = resultKey();
  const aliceShown = flipBefore(rk, animate || opening);
  drawFixed(stage, v, {
    devMode: true,
    viewSeat: seat,
    meta: { ...model.meta, players: model.meta.players.map((p) => displayName(p, cur()).short) },
    showResult: resultShown(rk),
    // その局の祝儀（祝儀のあるルールだけ。窓は和了・流局の行で出るが、祝儀は kyoku_end の卓にある。オーナー 2026-12-28）
    resultChips: model.endChips,
    aliceShown,
    showGameEnd: model.atEnd && !!model.meta.game_end && (gameEndShown || manual),
    rankless: raw.seats.filter((x) => isAiName(x.name)).map((x) => x.seat),
    ankanDrawn: model.ankanDrawn(),
  });
  // ここからは書くだけ（読みは下でまとめて。読みと書きを交互にすると、そのたびにレイアウトをやり直す。STREAM_UI §3.10 の案 A）
  const order = cardOrder(seat, model.meta.num_players);
  bandRedrawn = renderSeatCards(stage.boxes, order, raw, model.allAnnotations, seat, cur(), reads);
  for (const id of CARD_BOXES) stage.boxes[id]!.dataset.seat = order[id] === null ? "" : String(order[id]);
  const c = current;
  $("now").innerHTML = !c ? "" : `${c.live ? "今打った局" : `更新 ${c.update.toLocaleString("ja-JP")}`}　${model.meta.game_id}`;
  document.body.dataset.sample = c?.id ?? "";
  document.body.dataset.event = String(raw.event_idx);
  document.body.dataset.kyoku = String(model.kyokuPos);
  drawMode();
  // 読む：席のカードの字の大きさ → 牌の動きの行き先。この後の順（手牌ごとの確率・状況の行）は前のまま
  // （手牌ごとの確率は、牌の動きを付けた後の位置で置いていたので、それより前にしない）
  fitSeatCards();
  if (before) {
    const use = model.drawnUse;
    playCues(stage.screen, before, cuesBetween(model.previous, raw, { use }), { duration: Math.min(240, Math.round(speed * 0.6)), scale: stage.scale });
    if (use?.used === "drawn") flashes.add(use);
  }
  flashes.apply(stage.screen, raw);
  flip.after(stage.screen);
  // 自分の抜いた牌の欄が 2 段の卓（フィーバー三麻の 8 枚）：学習の欄が 60px 低いので、学習の出来事と言葉の説明を外す（STREAM_UI §3.13、オーナー 2026-12-16）。
  // 欄が 1 段の卓（天鳳三麻の 4 枚）・北抜きのない卓の牌譜に戻ったら、出来事を描き直す
  const nuki = nukiTable() && nukiTwoRows(nukiCellsNow()) ? "1" : "0";
  if ((document.body.dataset.nuki ?? "0") !== nuki) {
    document.body.dataset.nuki = nuki;
    drawTicker();
  }
  const lay = drawProbs(stage, raw.seats[seat], mine);
  $("fxStatusAi").replaceChildren(statusAiEl(lay, selection, model.annotations.length > 0 || model.allAnnotations.length > 0));
  fitStatus();
  const learn = stage.last?.rects.learn;
  controls?.place(learn ? { left: learn.x, top: learn.y, width: learn.w, height: learn.h } : null);
}

/**
 * 固定レイアウトの状況の行を 1 行に収める（数字を途中で切らない。STREAM_UI §3.2.3 の決まり）。入らなければ順に外す：
 * 牌譜の番号（更新の番号は隣の「保存した牌譜」にもある）→「★最大確率と違う行動」→ 牌に結び付かない候補を後ろから
 */
function fitStatus(): void {
  const row = document.getElementById("fxStatus")!;
  const ai = $("fxStatusAi");
  const now = $("now");
  now.hidden = false;
  const inner = ai.querySelector<HTMLElement>(".fxs-ai");
  const cut = (): boolean => [row, ai, now, ...(inner ? [inner] : [])].some((e) => e.scrollWidth > e.clientWidth);
  if (!cut()) return;
  now.hidden = true;
  for (const e of [...ai.querySelectorAll(".fxs-differs"), ...[...ai.querySelectorAll(".fxs-chip")].reverse()]) {
    if (!cut()) return;
    e.remove();
  }
}

/** 「今打った局／保存した牌譜」の表示は、盤の左側の空き（左の席の手牌の帯より左）の上に置く（牌に重ねない） */
function placeLiveBadge(): void {
  const box = $("liveBadge");
  if (box.hidden || fx) return;
  const left = $("left").getBoundingClientRect();
  const board = document.querySelector("#table .board")?.getBoundingClientRect();
  const self = document.querySelector("#table .self")?.getBoundingClientRect();
  if (!board) return;
  // 重ねてはいけないもの：卓の牌すべて・中央の表示・結果の窓・判断カード・隅の表示・再生の操作
  const blocks = [...document.querySelectorAll<HTMLElement>("#table .tile, #table .center, #table .result, #seatband > *, #modeBadge, .ctl")]
    .map((e) => e.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0);
  const hit = (x: number, y: number, w: number, h: number) => blocks.some((r) => x < r.right + 4 && x + w > r.left - 4 && y < r.bottom + 4 && y + h > r.top - 4);
  const gap = 8;
  const leftW = board.left - left.left - 2 * gap;
  const area = controlsArea();
  // 置き場所の候補（画面の座標）：盤の左の空きの上・下、盤の右の空きの下
  const cands: { name: string; x: number; y: (h: number) => number; w: number }[] = [
    { name: "left-top", x: left.left + gap, y: () => board.top, w: leftW },
    { name: "left-bottom", x: left.left + gap, y: (h) => (self ? self.top : board.bottom) - gap - h, w: leftW },
  ];
  if (area) cands.push({ name: "right-bottom", x: left.left + area.left, y: (h) => left.top + area.top + area.height - h, w: area.width });
  box.style.display = "";
  for (const c of cands) {
    if (c.w < 60) continue;
    box.style.maxWidth = `${Math.round(c.w)}px`;
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const y = c.y(h);
    if (y < left.top || y + h > left.bottom || hit(c.x, y, w, h)) continue;
    box.style.left = `${Math.round(c.x - left.left)}px`;
    box.style.top = `${Math.round(y - left.top)}px`;
    box.dataset.place = c.name;
    return;
  }
  // どこにも置けなければ出さない（牌に重ねるよりよい）
  box.style.display = "none";
  box.dataset.place = "none";
}

async function load(entry: SampleEntry): Promise<void> {
  loading = true;
  try {
    const q = encodeURIComponent(entry.id);
    let texts = liveTexts.get(entry.id);
    if (!texts) {
      const [log, annot] = await Promise.all([fetch(`api/log?id=${q}`), fetch(`api/annot?id=${q}`)]);
      if (!log.ok || !annot.ok) {
        // 読めない（一覧から消えた・サーバーが止まった）：この局は飛ばす（画面は止めない）
        bad.set(entry.id, { update: entry.update, message: `牌譜を読めませんでした（${entry.id}）` });
        return;
      }
      texts = { log: await log.text(), annot: await annot.text() };
    }
    let meta: Awaited<ReturnType<Engine["load"]>>;
    try {
      meta = await engine.load(texts.log);
    } catch (e) {
      // ルールの読み込みは厳密なまま（知らない項目を無視して再生しない）。この牌譜は飛ばし、学習の数字の表示は続ける
      bad.set(entry.id, { update: entry.update, message: explainLoadError(entry.id, String(e instanceof Error ? e.message : e)) });
      drawNotice();
      return;
    }
    const m = await ReplayModel.open(meta, (k) => engine.kyokuStates(k), (k) => engine.drawnUses(k));
    m.setAnnotations(await engine.annotations(texts.annot));
    flashes.clear();
    const pe = READS ? parsePredictEntries(texts.annot).filter((e) => e.game_id === meta.game_id) : [];
    reads = pe.length > 0 ? new StreamReads(pe) : null;
    selection = detectSelectionMode(m.allAnnotations, entry.id);
    // 抜きの言葉・牌の絵・出どころの表記は、牌譜の 1 行目のルールで決まる（table-model の tableKind）
    const rules = logRules(texts.log);
    await useTableRules(rules);
    drawCredits(tableKind(rules).feverTiles);
    model = m;
    current = entry;
    played.add(entry.id);
    playCount.set(entry.id, (playCount.get(entry.id) ?? 0) + 1);
    // 配信のサーバーのコンソールに 1 行（どこから取ったか・モデル名・更新の番号）
    const info = playingInfo(entry, meta.players, state.gen, liveState);
    lastPlaying = info;
    void fetch("api/playing", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(info) }).catch(() => undefined);
    if (entry.wallSeed) {
      recentSeeds.push(entry.wallSeed);
      if (recentSeeds.length > 50) recentSeeds.shift();
    }
    // 今の局を流しているあいだに、次の局を頼んでおく
    prefetch();
    // 読み込みの記録（局ごとに 2 件）は使わないので貯めない
    performance.clearResourceTimings();
    drawLiveBadge();
    closedResult = null;
    gameEndShown = false;
    document.getElementById("empty")?.remove(); // 最初の牌譜を描くまでの「待っています」
    $("error").textContent = "";
    drawNotice();
    draw();
  } finally {
    loading = false;
  }
}

/** 1手ずつ進める。結果の窓は HOLD だけ出してから閉じる。対局の終わりの窓の後で次の牌譜へ */
function schedule(delay: number): void {
  if (timer !== null) window.clearTimeout(timer);
  timer = window.setTimeout(() => void tick(), delay);
}

let paused = false;
async function tick(): Promise<void> {
  timer = null;
  await tilesReady;
  if (paused) return;
  try {
    if (!model) {
      const next = pickNext();
      if (next && !loading) await load(next);
      // 読めない牌譜だったら、すぐ次を試す（読める牌譜がなければ 5 秒おきに一覧を見直す）
      return schedule(model ? speed : next && bad.has(next.id) ? 50 : next ? 1000 : 5000);
    }
    const rk = resultKey();
    if (rk !== null && rk !== closedResult) closedResult = rk; // 結果の窓を出している：閉じて進む
    if (gameEndShown) {
      // 手で操作しているあいだは次の牌譜へ進まない
      if (manual) return setPaused(true);
      const next = pickNext();
      if (next) await load(next);
      return schedule(next && bad.has(next.id) ? 50 : speed);
    }
    // 予備の牌譜を流している間に今打った局が届いたら、半荘の終わりまで待たずに、局の終わり（結果の窓を HOLD だけ出した後）で切り替える。
    // 予備の半荘は途中で切れてよい（オーナー 2026-12-19、STREAM_UI §2.3）。最後の局は今までどおり対局の終わりの窓の後
    if (!manual && current && !current.live && liveWaiting() && model.eventIdx === model.length - 1 && model.kyokuPos < model.meta.kyokus.length - 1) {
      const from = { from: current.id, kyoku: model.kyokuPos, kyokus: model.meta.kyokus.length };
      const next = pickNext();
      if (next) {
        await load(next);
        if (current?.id === next.id) {
          liveSwitches.push({ ...from, to: next.id });
          if (liveSwitches.length > 20) liveSwitches.shift();
        }
        return schedule(bad.has(next.id) ? 50 : speed);
      }
    }
    const moved = await model.next();
    if (!moved) {
      if (manual) {
        draw();
        return setPaused(true);
      }
      if (model.meta.game_end) gameEndShown = true;
      else {
        const next = pickNext();
        if (next) await load(next);
        return schedule(next && bad.has(next.id) ? 50 : speed);
      }
      draw();
      return schedule(HOLD);
    }
    const prevView = model.previous;
    draw(true);
    if (prevView) sound?.event(prevView, model.view);
    const nk = resultKey();
    schedule(nk !== null && nk !== closedResult ? HOLD + phase.left(performance.now()) : speed);
  } catch (e) {
    $("error").textContent = String(e instanceof Error ? e.message : e);
    model = null;
    schedule(2000);
  }
}

// ---- 再生の操作（STREAM_UI §3.8） ----
/** 段位のない打ち手（AI・ボット）か：学習のセッションが書く名前（<実験>@u…・pool@u…・rulebot）、ボット同士の牌譜（rulebot-0 など）、名前のない自己対戦（seat0 など） */
function isAiName(name: string): boolean {
  return /^rulebot(-\d+)?$/.test(name) || /@u\d+$/.test(name) || /^seat\d+$/.test(name);
}

function setPaused(p: boolean): void {
  paused = p;
  if (p) {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  } else schedule(speed);
  drawMode();
}

/** 手で操作し始める（自動で次の牌譜へ進まない）。結果の窓は、移った先で出し直す */
function takeControl(action: typeof lastAction, pause = true): void {
  manual = true;
  lastAction = action;
  closedResult = null;
  gameEndShown = false;
  if (pause) setPaused(true);
}

/** 画面の隅の小さな表示：今が自動再生でないこと（配信を見ている人にも分かるように） */
function drawMode(): void {
  const box = $("modeBadge");
  const newest = state.samples.find((x) => x.mode === current?.mode)?.id ?? state.samples[0]?.id;
  const past = current !== null && !current.live && newest !== undefined && current.id !== newest ? "・過去の牌譜" : "";
  let text = "";
  if (manual) text = paused ? (lastAction === "back" ? `⏪ 巻き戻し中${past}` : `⏸ 一時停止中${past}`) : `▶ 手動で再生中${past}`;
  box.textContent = text;
  box.hidden = text === "";
  document.body.dataset.manual = manual ? "1" : "";
  document.body.dataset.paused = paused ? "1" : "";
  updateControls?.(controlState());
}

/** 今の局面を人に伝える文（牌譜の名前・game_id・局・event_idx・席・牌譜再生画面のリンク） */
function positionText(): string | null {
  if (!model || !current) return null;
  const v = model.view;
  const k = model.meta.kyokus[model.kyokuPos]!;
  const seat = Math.min(SEAT ?? learnerSeat(v), model.meta.num_players - 1);
  const run = cur().name;
  return [
    `牌譜: ${current.id}${run ? `（実験 ${run}）` : ""}`,
    `game_id: ${model.meta.game_id}`,
    `局: ${kyokuName(k)}（kyoku_idx ${v.kyoku_idx}、局の一覧の ${model.kyokuPos + 1} 番目）`,
    `event_idx: ${v.event_idx}（${v.event_type}）`,
    `席: ${seat}（下の席、${v.seats[seat]?.name ?? ""}）`,
    `牌譜再生画面: ${replayUrl() ?? "（牌譜再生画面が作られていない）"}`,
  ].join("\n");
}

/** 同じ局面を牌譜再生画面（このサーバーの /replay/）で開くリンク */
function replayUrl(): string | null {
  if (!model || !current) return null;
  const q = encodeURIComponent(current.id);
  const seat = Math.min(SEAT ?? learnerSeat(model.view), model.meta.num_players - 1);
  const p = new URLSearchParams({
    log: `/api/log?id=${q}`,
    annot: `/api/annot?id=${q}`,
    kyoku: String(model.kyokuPos),
    event: String(model.view.event_idx),
    seat: String(seat),
  });
  return `${location.origin}/replay/?${p.toString()}`;
}

function controlState(): ControlState {
  return {
    meta: model?.meta ?? null,
    view: model?.view ?? null,
    kyokuPos: model?.kyokuPos ?? 0,
    length: model?.length ?? 0,
    paused,
    manual,
    speed,
    samples: state.samples,
    current: current?.id ?? null,
    replayUrl: replayUrl(),
  };
}

let toastTimer: number | null = null;
function toast(text: string): void {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), 2500);
}

/** 操作は1つずつ順に行う（キーを続けて押したとき、前の移動が終わる前に次の移動が始まって位置が食い違わないように） */
let chain: Promise<unknown> = Promise.resolve();
const serial = (f: () => Promise<void> | void): Promise<void> => {
  const next = chain.then(f, f);
  chain = next.catch(() => undefined);
  return next as Promise<void>;
};

const actions = {
  togglePause() {
    if (paused) {
      lastAction = "play";
      manual = true;
      setPaused(false);
    } else takeControl("pause");
  },
  step: (dir: 1 | -1) =>
    serial(async () => {
      if (!model) return;
      takeControl(dir < 0 ? "back" : "forward");
      const moved = dir > 0 ? await model.next() : await model.prev();
      draw(moved && dir > 0);
    }),
  kyokuStart: () =>
    serial(async () => {
      if (!model) return;
      takeControl("back");
      await model.gotoKyoku(model.kyokuPos, 0);
      draw();
    }),
  kyoku: (dir: 1 | -1) =>
    serial(async () => {
      if (!model) return;
      takeControl(dir < 0 ? "back" : "jump");
      const pos = Math.max(0, Math.min(model.meta.kyokus.length - 1, model.kyokuPos + dir));
      await model.gotoKyoku(pos, 0);
      draw();
    }),
  jump: (kyokuPos: number, eventIdx: number) =>
    serial(async () => {
      if (!model) return;
      takeControl("jump");
      const pos = Math.max(0, Math.min(model.meta.kyokus.length - 1, Math.floor(kyokuPos) || 0));
      await model.gotoKyoku(pos, 0);
      const e = Math.max(0, Math.min(model.length - 1, Math.floor(eventIdx) || 0));
      if (e > 0) await model.gotoKyoku(pos, e);
      draw();
    }),
  setSpeed(ms: number) {
    speed = ms;
    if (!paused) schedule(speed);
    drawMode();
  },
  pick: (id: string) =>
    serial(async () => {
      const entry = state.samples.find((x) => x.id === id);
      if (!entry) return;
      takeControl("pick");
      await load(entry);
      drawMode();
    }),
  latest() {
    // いつもの自動再生に戻る：最新の牌譜から流し直す
    manual = false;
    lastAction = "play";
    played.clear();
    model = null;
    current = null;
    gameEndShown = false;
    paused = false;
    schedule(10);
    drawMode();
  },
  async copy() {
    const text = positionText();
    if (!text) return;
    lastCopied = text;
    try {
      await navigator.clipboard.writeText(text);
      toast("局面を写しました（クリップボード）");
    } catch {
      // OBS などでクリップボードが使えないときは、選んで写せるように出す
      toast(text);
    }
  },
};
let lastCopied: string | null = null;
let controls: Controls | null = null;
let updateControls: ((s: ControlState) => void) | null = null;
if (CONTROLS) {
  controls = createControls(fx ? fx.root : $("left"), actions);
  updateControls = (s) => controls?.update(s);
}

/**
 * 操作の部品を置ける空き：盤の右端（右の席の手牌の帯を含む）から卓の領域（#left）の右端まで、盤の上端（隅の表示の下）から
 * 下の席の手牌の段の上端まで。手牌・河・副露・北抜き・判断カード・結果の窓のどれにも重ならない（STREAM_UI §3.8）
 */
function controlsArea(): Area | null {
  const left = $("left").getBoundingClientRect();
  const board = document.querySelector("#table .board")?.getBoundingClientRect();
  const self = document.querySelector("#table .self")?.getBoundingClientRect();
  if (!board || !self) return null;
  const gap = 8;
  const badge = $("modeBadge").getBoundingClientRect();
  // 隅の表示（一時停止中など）は出ていなくても場所を空けておく（出たり消えたりで部品が動かないように）
  const badgeBottom = badge.height > 0 ? badge.bottom : $("seatband").getBoundingClientRect().bottom + 0.4 * 23 + 30;
  const top = Math.max(board.top, badgeBottom + gap);
  // 結果の窓・対局の終わりの窓が盤より右に出ていれば、その右から
  const windows = [...document.querySelectorAll("#table .result")].map((e) => e.getBoundingClientRect().right);
  // 帯の外の側に出す抜いた牌の欄（北抜きのある卓は始めから空けておく。REPLAY_UI §3.1.1）も盤の一部として、その右から
  const nuki = [...document.querySelectorAll("#table .nuki-beside")].map((e) => e.getBoundingClientRect().right);
  const x0 = Math.max(board.right, ...windows, ...nuki) + gap;
  const x1 = left.right - gap;
  const bottom = self.top - gap;
  if (x1 - x0 < 60 || bottom - top < 60) return null;
  return { left: x0 - left.left, top: top - left.top, width: x1 - x0, height: bottom - top };
}

window.addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;
  const handled = () => {
    e.preventDefault();
    (window as unknown as { __showControls?: () => void }).__showControls?.();
  };
  if (k === " ") {
    handled();
    actions.togglePause();
  } else if (k === "ArrowRight") {
    handled();
    void actions.step(1);
  } else if (k === "ArrowLeft") {
    handled();
    void actions.step(-1);
  } else if (k === "ArrowUp") {
    handled();
    void actions.kyoku(-1);
  } else if (k === "ArrowDown") {
    handled();
    void actions.kyoku(1);
  } else if (k === "Home") {
    handled();
    void actions.kyokuStart();
  } else if (k === "l" || k === "L") {
    handled();
    actions.latest();
  } else if (k === "c" || k === "C") {
    handled();
    void actions.copy();
  } else if (k === "+" || k === "-") {
    handled();
    const list = [1000, 500, 250, 100];
    const i = list.indexOf(speed);
    const j = Math.max(0, Math.min(list.length - 1, (i < 0 ? 1 : i) + (k === "+" ? 1 : -1)));
    actions.setSpeed(list[j]!);
  }
});

// ---- WebSocket ----
function handle(msg: ServerMessage): void {
  switch (msg.type) {
    case "hello": {
      state.defaultMode = msg.defaultMode;
      state.gen = msg.gen === true;
      if (state.gen) prefetch();
      const n = Math.max(1, msg.runs.length);
      state.runs.length = Math.min(state.runs.length, n);
      for (let i = 0; i < n; i++) runOf(i).name = msg.runs[i] ?? null;
      break;
    }
    case "stats":
    case "eval": {
      const r = runOf(msg.run);
      const map = (msg.type === "stats" ? r.stats : r.evals) as Map<number, StatsRow | EvalRow>;
      if (msg.reset) map.clear();
      for (const row of msg.rows) map.set(row.update, row);
      break;
    }
    case "rating":
      runOf(msg.run).rating = msg.latest;
      break;
    case "curriculum":
      runOf(msg.run).curriculum = msg.latest;
      break;
    case "samples":
      state.samples = msg.list;
      drawMode();
      break;
    case "events": {
      const r = runOf(msg.run);
      if (msg.reset) r.events = [];
      r.events.push(...msg.rows);
      break;
    }
    case "behavior": {
      const r = runOf(msg.run);
      if (msg.reset) r.behavior.clear();
      for (const row of msg.rows) r.behavior.set(row.update, row);
      markFever();
      if (page === "fever") drawBehavior();
      break;
    }
    case "behaviorFever": {
      const r = runOf(msg.run);
      if (msg.reset) r.behaviorFever.clear();
      for (const row of msg.rows) r.behaviorFever.set(row.update, row);
      markFever();
      if (page === "behavior" || page === "fever") drawBehavior();
      break;
    }
    case "stage3": {
      const r = runOf(msg.run);
      if (msg.reset) r.stage3.clear();
      for (const row of msg.rows) r.stage3.set(row.update, row);
      if (r.stage3.size > 0) document.body.dataset.stage3 = "1";
      if (page === "stage3") drawBehavior();
      break;
    }
    case "pillar1":
    case "pillar2": {
      const r = runOf(msg.run);
      const map = (msg.type === "pillar1" ? r.pillar1 : r.pillar2) as Map<number, Pillar1Row | Pillar2Row>;
      if (msg.reset) map.clear();
      for (const row of msg.rows) map.set(row.update, row);
      if (state.runs.some((x) => x.pillar2.size > 0)) document.body.dataset.growth = "1";
      if (page === "growth") drawBehavior();
      break;
    }
    case "pillarMeta":
      runOf(msg.run).pillarMeta = msg.meta;
      if (page === "growth") drawBehavior();
      break;
    case "lineage":
      runOf(msg.run).lineage = msg.latest;
      break;
    case "origin":
      runOf(msg.run).origin = msg.origin;
      break;
  }
  messages++;
  scheduleRedraw();
}

let messages = 0;
let redraw: number | null = null;
function scheduleRedraw(): void {
  if (redraw !== null) return;
  redraw = window.setTimeout(() => {
    redraw = null;
    drawStatus();
    drawCharts();
    drawBehavior();
    drawTicker();
    document.body.dataset.stats = String(state.runs.reduce((a, r) => a + r.stats.size, 0));
    document.body.dataset.evals = String(state.runs.reduce((a, r) => a + r.evals.size, 0));
    document.body.dataset.runs = String(state.runs.length);
    document.body.dataset.samples = String(state.samples.length);
  }, 50);
}

function connect(): void {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws.onopen = () => {
    state.connected = true;
  };
  ws.onmessage = (ev) => {
    try {
      const msg = timed("message-parse", () => JSON.parse(String(ev.data)) as ServerMessage);
      timed(`message-${msg.type}`, () => handle(msg));
    } catch (e) {
      $("error").textContent = `受け取った内容を読めませんでした：${String(e)}`;
    }
  };
  ws.onclose = () => {
    state.connected = false;
    window.setTimeout(connect, 2000);
  };
}

window.addEventListener("resize", () => {
  if (fx) fit(fx);
  draw();
  scheduleRedraw();
});
window.addEventListener("keydown", (e) => {
  // r：グラフの期間（直近／全期間）を切り替える（OBS の「操作」から）
  if (e.key === "r") {
    range = Number.isFinite(range) ? Number.POSITIVE_INFINITY : RANGE_H;
    drawCharts();
  }
});

/** テスト（Playwright）用の入口 */
declare global {
  interface Window {
    __stream: {
      current(): string | null;
      event(): number | null;
      messages(): number;
      samples(): string[];
      stats(): number;
      /** 届いた stats の行（全部の run、更新の順。テスト用） */
      statsRows(): StatsRow[];
      /** 今の牌譜の最後まで飛ばす（次の牌譜へ進むのを確かめる） */
      finish(): Promise<void>;
      /** 自動再生を止めて、今の牌譜の決まった時点を出す（スナップショット用） */
      hold(eventIdx: number, kyoku?: number): Promise<void>;
      /** 1 つ前のイベントで止め、そこから 1 手進めて（アニメーションつきで）止める */
      stepTo(eventIdx: number, kyoku?: number): Promise<void>;
      /** 直前の描き直しで替えた席の札とカードの数（中身の同じ席は要素を残す。STREAM_UI §3.10） */
      bandRedrawn(): number;
      /** 席の帯を空にしてから全部描き直す（残した要素と同じになることを確かめる用） */
      redrawBand(): void;
      /** 色を変えている北抜き・暗槓・加槓の数 */
      flashes(): number;
      /** その局の北抜き・暗槓・加槓のうち、ツモった牌を使ったもの */
      drawnUses(kyoku?: number): Promise<{ event: number; kind: string; used: string }[]>;
      /** 今の牌譜の局の数 */
      kyokus(): number;
      /** 今の時点の卓の状態（テスト用） */
      view(): TableView | null;
      /** 今の局の注釈がある時点（event_idx と席） */
      decisions(): { event: number; seat: number }[];
      /** 言葉の説明を n 番目に */
      tip(n: number): void;
      /** 打ち方のグラフ（charts）と打ち方の指標（behavior）を切り替える */
      page(p: Page): void;
      /** 下に置いている席 */
      seat(): number | null;
      /** 今の牌譜の、予測（predict.candidates・reads）のある注釈の数（AI の読み。reads=0 なら 0） */
      reads(): number;
      /** 読めなかった牌譜の id */
      bad(): string[];
      /** 今の位置（局の一覧の番号・event_idx・手で操作しているか・一時停止か） */
      position(): { kyoku: number; event: number; manual: boolean; paused: boolean } | null;
      /** 局面を人に伝える文（「局面を写す」で写すもの） */
      positionText(): string | null;
      /** 最後に写した文 */
      copied(): string | null;
      /** 今打った局：同じ牌山で流さなかった数・選び方（livemode）が違って流さなかった数 */
      liveCounts(): { dupes: number; skipped: number };
      /** 受け取って待たせている、次の今打った局の数 */
      liveReady(): number;
      /** 最後に流し始めた局（どこから取ったか・モデル名・更新の番号。配信のサーバーのコンソールにも出す） */
      playing(): PlayingInfo | null;
      /** 予備の牌譜から今打った局へ局の終わりで切り替えた記録（from の何局目〔0 から〕の終わりで、全部で何局だったか） */
      liveSwitches(): { from: string; kyoku: number; kyokus: number; to: string }[];
      /** 保存した牌譜を選んで流す（再生の操作の「過去の牌譜」と同じ） */
      pick(id: string): Promise<void>;
    };
  }
}
window.__stream = {
  current: () => current?.id ?? null,
  liveCounts: () => ({ dupes: liveDupes, skipped: liveSkipped }),
  liveReady: () => liveReady.length,
  liveSwitches: () => [...liveSwitches],
  playing: () => lastPlaying,
  pick: (id) => actions.pick(id),
  event: () => (model ? model.view.event_idx : null),
  reads: () => reads?.size ?? 0,
  messages: () => messages,
  samples: () => state.samples.map((s) => s.id),
  stats: () => state.runs.reduce((a, r) => a + r.stats.size, 0),
  statsRows: () => state.runs.flatMap((r) => sortedStats(r)),
  async finish() {
    if (!model) return;
    await model.gotoKyoku(model.meta.kyokus.length - 1, -1);
    closedResult = resultKey();
    gameEndShown = true;
    draw();
    schedule(10);
  },
  kyokus: () => model?.meta.kyokus.length ?? 0,
  view: () => model?.view ?? null,
  async hold(eventIdx, kyoku = 0) {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    paused = true;
    if (!model) return;
    await model.gotoKyoku(kyoku, eventIdx);
    draw();
  },
  async stepTo(eventIdx, kyoku = 0) {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    paused = true;
    if (!model) return;
    await model.gotoKyoku(kyoku, eventIdx - 1);
    draw();
    await model.next();
    draw(true);
  },
  flashes: () => flashes.size,
  bandRedrawn: () => bandRedrawn,
  redrawBand() {
    $("seatband").replaceChildren();
    if (fx) for (const id of CARD_BOXES) fx.boxes[id]!.replaceChildren();
    draw();
  },
  async drawnUses(kyoku = 0) {
    if (!model) return [];
    const k = model.meta.kyokus[kyoku];
    if (!k) return [];
    return (await engine.drawnUses(k.kyoku_idx)).map((x) => {
      const u = x as { event_idx: number; kind: string; used: string };
      return { event: u.event_idx, kind: u.kind, used: u.used };
    });
  },
  decisions: () => {
    const m = model;
    return m ? m.allAnnotations.filter((a) => a.kyoku_idx === m.view.kyoku_idx).map((a) => ({ event: a.event_idx, seat: a.seat })) : [];
  },
  tip(n) {
    tipIndex = n;
    drawTip();
  },
  page: (p) => showPage(p),
  bad: () => [...bad.keys()],
  position: () => (model ? { kyoku: model.kyokuPos, event: model.view.event_idx, manual, paused } : null),
  positionText: () => positionText(),
  copied: () => lastCopied,
  seat: () => (model ? Math.min(SEAT ?? learnerSeat(model.view), model.meta.num_players - 1) : null),
};

// 固定レイアウト：学習の欄の幅が決まった後（字体の読み込み・ページ送り）に、グラフを今の幅で描き直す
if (fx) {
  let chartsW = 0;
  new ResizeObserver(() => {
    const w = $("charts").clientWidth;
    if (w > 0 && w !== chartsW) {
      chartsW = w;
      drawCharts();
    }
  }).observe($("charts"));
}
drawStatus();
drawCharts();
drawBehavior();
drawTicker();
drawTip();
for (const t of document.querySelectorAll<HTMLElement>("#pagetabs [data-page]"))
  t.onclick = () => showPage((["charts2", "charts3", "eval", "behavior", "fever", "stage3", "growth"] as const).find((x) => x === t.dataset.page) ?? "charts");
showPage(page);
connect();
schedule(300);
// 時刻で変わる表示（何分前・休止中）と、言葉の説明の切り替え
window.setInterval(() => {
  drawStatus();
  drawTicker();
}, 5000);
window.setInterval(() => {
  tipIndex++;
  drawTip();
}, TIP * 1000);

// ---- 音（STREAM_UI §3.9・§3.11）：BGM はその場で組み立てて鳴らし、対局の出来事（立直・和了・流局）を伝える。効果音は自動で 1 手
// 進めたときだけ鳴らす（手で飛ばしたとき・止めた時点を出すときは鳴らさない）。部品と音量の設定は @mj/audio（対戦の画面と同じ） ----
let sound: Sound | null = null;
/** 音量：URL の引数 → つまみで変えてこの PC に覚えた値 → 既定の 35 */
const audioSettings = new AudioSettings("stream", DEFAULT_PREFS, {
  ...(params.has("bgmvol") ? { bgm: { volume: num("bgmvol", 35) } } : {}),
  ...(params.has("sevol") ? { se: { volume: num("sevol", 35) } } : {}),
  // BGM の曲（STREAM_UI §1・§3.9、オーナー 2027-01-01）：?bgmtrack=auto|chopin-28-4|bach-846|schumann-traumerei。知らない値は使わない（覚えた値か auto）
  ...(bgmTrackOf(params.get("bgmtrack")) ? { track: bgmTrackOf(params.get("bgmtrack"))! } : {}),
});
// ---- 素材の出どころ（STREAM_UI §3.12）：?credits=line（既定）|rotate|0 ----
let creditsFever: boolean | null = null;
let stopCredits = (): void => undefined;
function drawCredits(fever: boolean): void {
  if (params.get("credits") === "0" || creditsFever === fever) return;
  creditsFever = fever;
  stopCredits();
  const list = activeCredits({
    bgm: !BGM_ON ? "off" : params.get("bgm") === "synth" ? "synth" : "sampled",
    se: !SE_ON ? "off" : params.get("se") === "synth" ? "synth" : "sampled",
    fever,
    // BGM の曲（STREAM_UI §3.9・§3.12）：曲を選んでいて、その曲の表があるときだけ出す（auto・まだない曲は出さない）
    piece: PIECES[audioSettings.track()] ? audioSettings.track() : null,
  });
  // 既定：高さ 800px より大きい画面は全部を常に、低い画面（1280×720 など）は 1 行で入れ替える（右の欄の学習の出来事を 2 件以上残す）
  const cm = params.get("credits");
  // 固定レイアウトは学習の欄が小さいので 1 行で入れ替える（画面の大きさによらない）
  const mode = cm === "rotate" || cm === "line" ? cm : fx || window.innerHeight <= 800 ? "rotate" : "line";
  stopCredits = renderCredits($("credits"), list, mode, Math.max(3, num("creditsec", 12)) * 1000);
}
drawCredits(false);
const bgmBox = $("bgmBox");
const bgmLabel = bgmBox.querySelector<HTMLElement>("span")!;
if (BGM_ON || SE_ON)
  sound = new Sound(audioSettings, {
    // 音色：既定は楽器の録音、?bgm=synth で前の合成音。?bgmpad=organ は和音をパイプオルガンの録音に（聞き比べ用）。
    // 明るさ：既定は案 b（2026-12-12 オーナーの決定）、?bgmtone=now で前の音、a・c は聞き比べた案（bgmTone）
    bgm: BGM_ON && {
      ...(params.has("bgmseed") ? { seed: num("bgmseed", 1) } : {}),
      moodBars: num("bgmmood", 180),
      rebuildBars: Math.max(4, num("bgmrebuild", 180)),
      voice: { voice: params.get("bgm") === "synth" ? "synth" : "sampled", pad: params.get("bgmpad") === "organ" ? "organ" : "synth" },
      brightness: bgmTone(params.get("bgmtone")),
    },
    se: SE_ON && { voice: params.get("se") === "synth" ? "synth" : "sampled" },
    onBgm: (b) => {
      b.measure = timed;
      b.onChange = (st) => {
        bgmBox.dataset.state = st.state;
        bgmLabel.textContent = st.state === "blocked" ? "♪ クリックで音楽を流す" : st.state === "loading" ? "♪ 準備中" : `♪ ${b.styleLabel}`;
      };
      b.onChange(b.info);
      (window as unknown as { __bgm: Bgm }).__bgm = b;
    },
    onBgmError: () => (bgmLabel.textContent = "♪ 音楽を鳴らせない"),
  });
if (sound?.se) (window as unknown as { __se: Se }).__se = sound.se;
if (sound) (window as unknown as { __sound: Sound }).__sound = sound;
if (BGM_ON) {
  const vol = bgmBox.querySelector<HTMLInputElement>("input")!;
  vol.value = String(audioSettings.get().bgm.volume);
  bgmBox.hidden = false;
  vol.oninput = () => audioSettings.set("bgm", { volume: Number(vol.value) });
  vol.onkeydown = (e) => e.stopPropagation();
  let hideBgm: number | null = null;
  window.addEventListener("mousemove", () => {
    bgmBox.classList.add("on");
    if (hideBgm !== null) window.clearTimeout(hideBgm);
    hideBgm = window.setTimeout(() => bgmBox.classList.remove("on"), 3000);
  });
}

// ---- 重さを測る（STREAM_UI §3.10）：?perf=1 で隅に出す、?perflog=1 でサーバーへ送る（perflabel で名前を付ける） ----
const perf = new PerfMonitor(num("perfsec", 10) * 1000);
if (params.get("perf") === "1") perfOverlay(perf);
if (params.get("perflog") === "1") perfLog(perf, params.get("perflabel") ?? "");
(window as unknown as { __perf: PerfMonitor }).__perf = perf;
// 重いとき：10 秒のまとめが 2 回続けて悪いなら軽くし、3 回続けて良いなら戻す。悪い・良いの基準は、そのページのふだんのコマの間隔
// （60 fps か 30 fps）に合わせる（src/autolight.ts。60 fps では前と同じ p95 25ms・18ms・50ms 超のコマ 3 つ）。画面が隠れていた区間は数えない
const lightJudge = new LightJudge();
const setLight = (on: boolean) => {
  lightMode = on;
  lightJudge.light = on;
  perf.degraded = on;
  sound?.bgm?.setLight(on);
  document.body.dataset.light = on ? "1" : "";
};
if (AUTOLIGHT) {
  const prevSummary = perf.onSummary;
  perf.onSummary = (s) => {
    const change = lightJudge.next(s);
    if (change !== null) setLight(change);
    prevSummary(s);
  };
}
(window as unknown as { __light: (on: boolean) => void }).__light = setLight;
