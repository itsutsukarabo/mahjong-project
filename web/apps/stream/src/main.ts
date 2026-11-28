// 配信画面（docs/spec/STREAM_UI.md）。サーバー（server/main.ts）から WebSocket で学習の統計と牌譜の一覧を受け取り、
// 最新の自己対戦の牌譜を自動で再生する（牌譜再生画面の部品：@mj/engine・@mj/table-model・@mj/render-2d）。
// 画面側でルールの処理はしない（原則1）。PC のパス・ユーザー名は出さない（サーバーも送らない）。
// URL の引数：mode（greedy/sample：流す牌譜の選び方。既定はサーバーの設定、なければ greedy）、bg（transparent で背景を透過）、
//   anim（0/1）、speed（ms/手、既定 500）、hold（結果の窓を出しておく ms、既定 5000）、seat（下の席、既定 0）、
//   range（グラフの期間：時間の数か all、既定 3）、idle（統計が何秒来なければ「休止中」、既定 600）、tip（言葉の説明を切り替える秒、既定 12）
import { Engine } from "@mj/engine";
import { captureRects, computeMetrics, css, ensureTileSprite, playCues, render } from "@mj/render-2d";
import { ReplayModel, type SelectionMode, cuesBetween, detectSelectionMode, layoutAnnotation } from "@mj/table-model";
import {
  type CurriculumState, type EvalRow, type Mode, type PlayRates, type RatingSnapshot, type SampleEntry, type ServerMessage, type StatsRow,
  type TrainingEvent, stageLabel,
} from "../shared/protocol";
import { displayName, renderSeatBand } from "./cards";
import { COLORS, downsample, lineChart, type Series } from "./charts";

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
const SEAT = num("seat", 0);
const IDLE = num("idle", 600);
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

// ---- 受け取った状態（実験ごと。最後が今の実験） ----
interface RunState {
  name: string | null;
  stats: Map<number, StatsRow>;
  evals: Map<number, EvalRow>;
  rating: RatingSnapshot | null;
  curriculum: CurriculumState | null;
  events: TrainingEvent[];
}
const newRun = (name: string | null = null): RunState => ({ name, stats: new Map(), evals: new Map(), rating: null, curriculum: null, events: [] });
const state = {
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
/** 長さ（秒）を「2時間13分」「5分」「40秒」 */
const span = (sec: number) => {
  const t = Math.max(0, Math.floor(sec));
  if (t < 60) return `${t}秒`;
  const m = Math.floor(t / 60);
  return m < 60 ? `${m}分` : `${Math.floor(m / 60)}時間${m % 60}分`;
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
];

function chartBox(id: string, title: string, wide = false): HTMLElement {
  let box = document.getElementById(id);
  if (!box) {
    box = document.createElement("div");
    box.id = id;
    box.className = wide ? "chart wide" : "chart";
    box.innerHTML = `<div class="title"><span>${title}</span><b></b></div><div class="plot"></div>`;
    $("charts").append(box);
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
function stageChanges(rows: StatsRow[]): { update: number; time: number | null; stage: string }[] {
  const out: { update: number; time: number | null; stage: string }[] = [];
  for (let i = 1; i < rows.length; i++) {
    const s = rows[i]!.stage;
    const p = rows[i - 1]!.stage;
    if (s && p && s !== p) out.push({ update: rows[i]!.update, time: rows[i]!.time, stage: s });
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

function drawCharts(): void {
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
    if (i > 0) vmarks.push({ x: T.starts[i]!, label: stageLabel(rows[0]?.stage ?? r.curriculum?.stage) !== "—" ? stageLabel(rows[0]?.stage ?? r.curriculum?.stage) : (r.name ?? `実験${i + 1}`) });
    for (const c of stageChanges(rows)) {
      const x = T.x(i, c.update);
      if (x !== null) vmarks.push({ x, label: stageLabel(c.stage) });
    }
  });
  const allRows = state.runs.reduce((a, r) => a + r.stats.size, 0);
  for (const c of CHARTS) {
    const box = chartBox(`chart-${c.key}`, c.title);
    box.dataset.points = String(allRows);
    const plot = box.querySelector<HTMLElement>(".plot")!;
    // 実験をまたいで1本の線につなげる
    const line: [number, number][] = state.runs.flatMap((r, i) =>
      sortedStats(r).flatMap((row) => {
        const v = row.play[c.key];
        const x = T.x(i, row.update);
        return v === null || x === null ? [] : [[x, v] as [number, number]];
      }),
    );
    const dots: [number, number][] = state.runs.flatMap((r, i) =>
      sortedEvals(r).flatMap((e) => {
        const v = vsRule(e)?.a[c.key];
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
  const rbox = chartBox("ratingBox", "", true);
  rbox.querySelector(".title > span")!.innerHTML = `レーティング${multi() ? "（実験ごとの計算・つないでいない）" : ""}<small>　▲最良の更新　┆段の切り替え</small>`;
  const rplot = rbox.querySelector<HTMLElement>(".plot")!;
  const series: Series[] = [];
  const legend: Series[] = [];
  let baseline: { value: number; label: string } | null = null;
  const pmarks: { x: number; y: number }[] = [];
  state.runs.forEach((run, i) => {
    const r = run.rating;
    if (!r) return;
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
  rplot.innerHTML = lineChart({ width: rplot.clientWidth, height: rplot.clientHeight, series, x0, x1, baseline, format: (v) => String(Math.round(v)), vmarks, pmarks });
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
  const stage = last?.stage ?? run.curriculum?.stage ?? lastAny?.stage ?? null;
  $("stageBadge").textContent = stageLabel(stage);
  const names = state.runs.map((r) => r.name).filter((x): x is string => !!x);
  $("runName").textContent = names.length > 0 ? `実験 ${names.join(" → ")}` : "";
  // 更新の回数：実験ごとに 0 から数え直すので、今の段の回数と通算を分ける（実験が1つなら今までどおり）
  $("sUpdateK").textContent = multi() ? `${stageLabel(stage)} の更新の回数` : "更新の回数";
  const n = last ? last.update : 0;
  $("sUpdate").innerHTML = lastAny
    ? `${n.toLocaleString("ja-JP")}<small>${multi() ? `通算 ${T.totalUpdates.toLocaleString("ja-JP")} 回・` : ""}${since(lastAny.time)}</small>`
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
  // 評価：今の実験の最新（なければ前の実験の最新）
  let evalRun = run;
  let e = sortedEvals(run).at(-1);
  for (let i = state.runs.length - 2; !e && i >= 0; i--) {
    evalRun = state.runs[i]!;
    e = sortedEvals(evalRun).at(-1);
  }
  $("sEvalTime").innerHTML = e ? `${clock(e.time)}<small>${since(e.time)}</small>` : "—";
  const c = curriculum;
  $("sCurriculum").innerHTML = c ? (c.reached ? `達した<small>→ ${stageLabel(c.target)}</small>` : `まだ<small>→ ${stageLabel(c.target)}</small>`) : "—";
  drawEval(e, evalRun, stage);
}

const sign = (v: number) => (v >= 0 ? "+" : "");
const MAIN_METRIC: Record<string, [string, string, (v: number, unit: boolean) => string]> = {
  "1a": ["hora_rate", "和了率", (v, u) => `${sign(v)}${(v * 100).toFixed(1)}${u ? "pt" : ""}`],
  "1b": ["score_delta", "局収支", (v, u) => `${sign(v)}${Math.round(v).toLocaleString("ja-JP")}${u ? "点" : ""}`],
  "2": ["reward", "報酬", (v) => `${sign(v)}${v.toFixed(3)}`],
};
MAIN_METRIC["3"] = MAIN_METRIC["2"]!;

function drawEval(e: EvalRow | undefined, run: RunState, stageNow: string | null): void {
  const box = $("eval");
  if (!e) {
    box.innerHTML = `<div class="ehead"><b>評価の結果</b><span>まだありません</span></div>`;
    return;
  }
  const m = e.by_mode[mode()] ? mode() : e.mode;
  const res = e.by_mode[m];
  const rb = res?.rulebot;
  const row = (label: string, a: string, b: string) => `<tr><td>${label}</td><td>${a}</td><td>${b}</td></tr>`;
  const table = rb
    ? `<table><tr><th></th><th>AI（${playerName(run, e.candidate)}）</th><th>ボット</th></tr>${row("平均順位", rb.a.avg_rank?.toFixed(3) ?? "—", rb.b.avg_rank?.toFixed(3) ?? "—")}${row("和了率", pct(rb.a.hora_rate), pct(rb.b.hora_rate))}${row("放銃率", pct(rb.a.deal_in_rate), pct(rb.b.deal_in_rate))}${row("平均打点", int(rb.a.avg_hora_points), int(rb.b.avg_hora_points))}</table>`
    : "";
  let best = "";
  if (e.best_before && res?.best) {
    // 段の主な指標（RL_TRAINING §6.3：①-a は和了率、①-b は局収支、②・③ は報酬）
    const stage = stageNow ?? "1a";
    const [key, label, fmt] = MAIN_METRIC[stage] ?? MAIN_METRIC["2"]!;
    const d = res.best.diff[key];
    const ci = d?.ci95 ? `［${fmt(d.ci95[0], false)}, ${fmt(d.ci95[1], false)}］` : "";
    best = `<div class="best">最良（${playerName(run, e.best_before)}）との${label}の差 <b>${d ? fmt(d.diff, true) : "—"}</b>${ci} → <b>${e.became_best ? "最良に更新" : "更新なし"}</b>${m !== e.mode ? `（判定は${MODE_SHORT[e.mode] ?? e.mode}）` : ""}</div>`;
  }
  box.innerHTML = `<div class="ehead"><b>最新の評価（${MODE_JA[m] ?? m}で対局）</b><span>${clock(e.time)}</span></div>${table}${best}`;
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
};

function happenings(): Happening[] {
  const out: Happening[] = [];
  // 実験が複数のときは、どの実験の出来事かを頭に付ける
  for (const r of state.runs) {
    const pre = multi() && r.name ? `${r.name}：` : "";
    for (const e of r.events) {
      const t = EVENT_JA[e.event]?.(e);
      if (t && e.time !== null) out.push({ time: e.time, text: pre + t });
    }
    for (const e of r.evals.values()) if (e.became_best && e.time !== null) out.push({ time: e.time, text: `最良のモデルが ${playerName(r, e.candidate)} に更新された` });
    const c = r.curriculum;
    if (c?.reached_at && c.reached_at.time !== null) out.push({ time: c.reached_at.time, text: `${pre}次の段（${stageLabel(c.target)}）の目安に達した` });
    for (const s of stageChanges(sortedStats(r))) if (s.time !== null) out.push({ time: s.time, text: `${pre}段が ${stageLabel(s.stage)} に切り替わった` });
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
 * 欄の大きさは文字の読み込みや休止中の表示で後から変わるので、欄の大きさが変わるたびにも呼ぶ（ResizeObserver）
 */
function trimTicker(): void {
  const panel = $("panel");
  const rows = [...$("ticker").querySelectorAll<HTMLElement>(".tk")];
  while (rows.length > 1 && panel.scrollHeight > panel.clientHeight + 1) rows.pop()!.remove();
}
new ResizeObserver(() => trimTicker()).observe(document.getElementById("panel")!);
for (const id of ["eval", "status", "charts", "idle", "tip", "now", "error"]) new ResizeObserver(() => trimTicker()).observe(document.getElementById(id)!);
void document.fonts.ready.then(() => drawTicker());

// ---- 言葉の説明（一定時間ごとに切り替える） ----
const TIPS: [string, string][] = [
  ["和了率", "1局のうちに和了（あがり）できた割合"],
  ["放銃率", "1局のうちに、ほかの人の和了牌を捨ててしまった割合"],
  ["立直率", "1局のうちに立直（リーチ）をかけた割合"],
  ["副露率", "1局のうちにポン・チー・カンで鳴いた割合"],
  ["平均打点", "和了ったときの点数の平均"],
  ["レーティング", "AI の強さの物差し。ルールベースのボットを 1000 として、評価の対局の成績から出す"],
  ["評価", "学習とは別に、同じ牌山で席を入れ替えてボットや前の AI と打たせ、強くなったかを確かめる"],
  ["最良のモデル", "これまでの評価で一番強かった AI。評価ではっきり上回ると入れ替わる"],
  ["段", "学習の課題の段階。①-a は「和了ること」だけを報酬にして学ぶ段"],
  ["判断カード", "その席の AI が考えた手の候補と確率。★ は一番確率の高い手、黄色は実際に選んだ手"],
];
let tipIndex = 0;
function drawTip(): void {
  const i = tipIndex % TIPS.length;
  const [k, v] = TIPS[i]!;
  $("tip").innerHTML = `<b>${k}</b>：${v}`;
  $("tip").dataset.tip = String(i);
}

// ---- 牌譜の再生 ----
const engine = new Engine();
let model: ReplayModel | null = null;
let current: SampleEntry | null = null;
let selection: SelectionMode | null = null;
const played = new Set<string>();
let timer: number | null = null;
let closedResult: string | null = null;
let gameEndShown = false;
let loading = false;

function pickNext(): SampleEntry | null {
  const m = mode();
  let list = state.samples.filter((s) => s.mode === m);
  if (list.length === 0) list = state.samples;
  if (list.length === 0) return null;
  // 新しい順（更新の番号の大きい順）。まだ流していないものの中で一番新しいもの
  const fresh = list.find((s) => !played.has(s.id));
  if (fresh) return fresh;
  // 全部流した：一番新しい更新の牌譜を、今のもの以外から順に
  played.clear();
  const newest = list.filter((s) => s.update === list[0]!.update);
  return newest.find((s) => s.id !== current?.id) ?? newest[0]!;
}

const resultKey = () => (model?.view.result ? `${model.view.kyoku_idx}:${model.view.result.horas.length}:${model.view.result.ryukyoku ? 1 : 0}` : null);

function draw(animate = false): void {
  if (!model) return;
  const host = $("table");
  const raw = model.view;
  // 席の札は見せる名前に（学習のセッションが players の name に席ごとのモデルを書く予定。古い牌譜は seat0 などのまま）
  const v = { ...raw, seats: raw.seats.map((x) => ({ ...x, name: displayName(x.name, cur().name).short })) };
  // 卓の周りに少し余白（左右 12px・下 8px）
  const metrics = computeMetrics(host.clientWidth - 24, host.clientHeight - 8, model.meta.num_players, "landscape", { maxRiver: 52, doraTop: true });
  const seat = Math.min(SEAT, model.meta.num_players - 1);
  const mine = model.annotations.find((a) => a.seat === seat);
  const s = raw.seats[seat];
  const before = animate && ANIM ? captureRects(host) : null;
  const rk = resultKey();
  render(host, v, {
    devMode: true, // 全情報版の牌譜：全員の手牌を表に出す
    viewSeat: seat,
    metrics,
    meta: model.meta,
    ai: { show: true, loaded: true, annotation: mine && s ? layoutAnnotation(mine, s) : null, mode: selection, otherSeats: [] },
    showResult: rk !== null && rk !== closedResult,
    showGameEnd: model.atEnd && !!model.meta.game_end && gameEndShown,
  });
  if (before) playCues(host, before, cuesBetween(model.previous, raw), { duration: Math.min(240, Math.round(SPEED * 0.6)) });
  renderSeatBand($("seatband"), raw, model.allAnnotations, seat, cur().name);
  const c = current;
  $("now").innerHTML = c ? `再生中：<b>更新 ${c.update.toLocaleString("ja-JP")}</b> の自己対戦（${MODE_JA[c.mode] ?? c.mode}）　${model.meta.game_id}` : "";
  document.body.dataset.sample = c?.id ?? "";
  document.body.dataset.event = String(raw.event_idx);
}

async function load(entry: SampleEntry): Promise<void> {
  loading = true;
  try {
    const q = encodeURIComponent(entry.id);
    const [log, annot] = await Promise.all([fetch(`api/log?id=${q}`), fetch(`api/annot?id=${q}`)]);
    if (!log.ok || !annot.ok) throw new Error(`牌譜を読めませんでした（${entry.id}）`);
    const meta = await engine.load(await log.text());
    const m = await ReplayModel.open(meta, (k) => engine.kyokuStates(k));
    m.setAnnotations(await engine.annotations(await annot.text()));
    selection = detectSelectionMode(m.allAnnotations, entry.id);
    model = m;
    current = entry;
    played.add(entry.id);
    closedResult = null;
    gameEndShown = false;
    document.getElementById("empty")?.remove(); // 最初の牌譜を描くまでの「待っています」
    $("error").textContent = "";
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
  if (paused) return;
  try {
    if (!model) {
      const next = pickNext();
      if (next && !loading) await load(next);
      return schedule(model ? SPEED : 1000);
    }
    const rk = resultKey();
    if (rk !== null && rk !== closedResult) closedResult = rk; // 結果の窓を出している：閉じて進む
    if (gameEndShown) {
      const next = pickNext();
      if (next) await load(next);
      return schedule(SPEED);
    }
    const moved = await model.next();
    if (!moved) {
      if (model.meta.game_end) gameEndShown = true;
      else {
        const next = pickNext();
        if (next) await load(next);
        return schedule(SPEED);
      }
      draw();
      return schedule(HOLD);
    }
    draw(true);
    const nk = resultKey();
    schedule(nk !== null && nk !== closedResult ? HOLD : SPEED);
  } catch (e) {
    $("error").textContent = String(e instanceof Error ? e.message : e);
    model = null;
    schedule(2000);
  }
}

// ---- WebSocket ----
function handle(msg: ServerMessage): void {
  switch (msg.type) {
    case "hello": {
      state.defaultMode = msg.defaultMode;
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
      break;
    case "events": {
      const r = runOf(msg.run);
      if (msg.reset) r.events = [];
      r.events.push(...msg.rows);
      break;
    }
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
      handle(JSON.parse(String(ev.data)) as ServerMessage);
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
      /** 今の牌譜の最後まで飛ばす（次の牌譜へ進むのを確かめる） */
      finish(): Promise<void>;
      /** 自動再生を止めて、今の牌譜の決まった時点を出す（スナップショット用） */
      hold(eventIdx: number): Promise<void>;
      /** 今の局の注釈がある時点（event_idx と席） */
      decisions(): { event: number; seat: number }[];
      /** 言葉の説明を n 番目に */
      tip(n: number): void;
    };
  }
}
window.__stream = {
  current: () => current?.id ?? null,
  event: () => (model ? model.view.event_idx : null),
  messages: () => messages,
  samples: () => state.samples.map((s) => s.id),
  stats: () => state.runs.reduce((a, r) => a + r.stats.size, 0),
  async finish() {
    if (!model) return;
    await model.gotoKyoku(model.meta.kyokus.length - 1, -1);
    closedResult = resultKey();
    gameEndShown = true;
    draw();
    schedule(10);
  },
  async hold(eventIdx) {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    paused = true;
    if (!model) return;
    await model.gotoKyoku(0, eventIdx);
    draw();
  },
  decisions: () => {
    const m = model;
    return m ? m.allAnnotations.filter((a) => a.kyoku_idx === m.view.kyoku_idx).map((a) => ({ event: a.event_idx, seat: a.seat })) : [];
  },
  tip(n) {
    tipIndex = n;
    drawTip();
  },
};

drawStatus();
drawCharts();
drawTicker();
drawTip();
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
