// 配信画面（docs/spec/STREAM_UI.md）。サーバー（server/main.ts）から WebSocket で学習の統計と牌譜の一覧を受け取り、
// 最新の自己対戦の牌譜を自動で再生する（牌譜再生画面の部品：@mj/engine・@mj/table-model・@mj/render-2d）。
// 画面側でルールの処理はしない（原則1）。PC のパス・ユーザー名は出さない（サーバーも送らない）。
// URL の引数：mode（greedy/sample：流す牌譜の選び方。既定はサーバーの設定、なければ greedy）、bg（transparent で背景を透過）、
//   anim（0/1）、speed（ms/手、既定 500）、hold（結果の窓を出しておく ms、既定 5000）、seat（下の席、既定 0）
import { Engine } from "@mj/engine";
import { captureRects, computeMetrics, css, ensureTileSprite, playCues, render } from "@mj/render-2d";
import { ReplayModel, type SelectionMode, cuesBetween, detectSelectionMode, layoutAnnotation } from "@mj/table-model";
import { type EvalRow, type Mode, type PlayRates, type RatingSnapshot, type SampleEntry, type ServerMessage, type StatsRow, stageLabel } from "../shared/protocol";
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
const urlMode = params.get("mode");
if (params.get("bg") === "transparent") {
  document.body.dataset.bg = "transparent";
  document.documentElement.style.background = "transparent";
}

const style = document.createElement("style");
style.textContent = css;
document.head.append(style);
ensureTileSprite();

// ---- 受け取った状態 ----
const state = {
  name: null as string | null,
  defaultMode: "greedy" as Mode,
  stats: new Map<number, StatsRow>(),
  evals: new Map<number, EvalRow>(),
  rating: null as RatingSnapshot | null,
  curriculum: null as Extract<ServerMessage, { type: "curriculum" }>["latest"],
  samples: [] as SampleEntry[],
  connected: false,
};
const mode = (): Mode => (urlMode === "sample" || urlMode === "greedy" ? urlMode : state.defaultMode);
const MODE_JA: Record<string, string> = { greedy: "一番確率の高い行動", sample: "確率どおりに抽選" };
const MODE_SHORT: Record<string, string> = { greedy: "最大確率", sample: "抽選" };

// ---- 表示の書式 ----
const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${(v * 100).toFixed(1)}%`);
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
const ago = (t: number | null) => {
  if (t === null) return "";
  const m = Math.max(0, Math.round((Date.now() / 1000 - t) / 60));
  return m < 60 ? `${m}分前` : `${Math.floor(m / 60)}時間前`;
};
/** 打ち手の名前を短く（u0001725 → u1725） */
const shortName = (name: string) => {
  const m = /^u(\d+)$/.exec(name);
  return m ? `u${Number(m[1])}` : name;
};
const updateOf = (name: string) => {
  const m = /^u(\d+)$/.exec(name);
  return m ? Number(m[1]) : null;
};

// ---- 右の欄 ----
const CHARTS: { key: keyof PlayRates; title: string; format: (v: number) => string }[] = [
  { key: "hora_rate", title: "和了率", format: pct },
  { key: "deal_in_rate", title: "放銃率", format: pct },
  { key: "riichi_rate", title: "立直率", format: pct },
  { key: "call_rate", title: "副露率", format: pct },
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

function drawCharts(): void {
  const rows = [...state.stats.values()].sort((a, b) => a.update - b.update);
  const evals = [...state.evals.values()].sort((a, b) => a.update - b.update);
  const latestEval = evals[evals.length - 1];
  const m = mode();
  const vsRule = (e: EvalRow) => e.by_mode[m]?.rulebot ?? e.by_mode[e.mode]?.rulebot;
  for (const c of CHARTS) {
    const box = chartBox(`chart-${c.key}`, c.title);
    box.dataset.points = String(rows.length);
    const plot = box.querySelector<HTMLElement>(".plot")!;
    const line: [number, number][] = rows.flatMap((r) => (r.play[c.key] === null ? [] : [[r.update, r.play[c.key]!] as [number, number]]));
    const dots: [number, number][] = evals.flatMap((e) => {
      const v = vsRule(e)?.a[c.key];
      return v === null || v === undefined ? [] : [[e.update, v] as [number, number]];
    });
    const base = latestEval ? vsRule(latestEval)?.b[c.key] : null;
    const series: Series[] = [
      { name: "学習", color: COLORS.line, points: downsample(line, 240) },
      { name: "評価", color: COLORS.line, points: dots, dots: true },
    ];
    plot.innerHTML = lineChart({
      width: plot.clientWidth,
      height: plot.clientHeight,
      series,
      baseline: base === null || base === undefined ? null : { value: base, label: `RB ${c.format(base)}` },
      format: c.format,
      include: c.key === "avg_hora_points" ? [] : [0],
    });
    const last = line[line.length - 1];
    box.querySelector("b")!.textContent = last ? c.format(last[1]) : "—";
  }
  // レーティング（AI の強さの推移）：最新の rating.jsonl の全打ち手。RuleBot = 基準線
  const rbox = chartBox("ratingBox", "レーティング（RuleBot = 1000）", true);
  const rplot = rbox.querySelector<HTMLElement>(".plot")!;
  const r = state.rating;
  const series: Series[] = [];
  let baseline: { value: number; label: string } | null = null;
  if (r) {
    const modes = Object.keys(r.by_mode).sort((a, b) => (a === m ? -1 : b === m ? 1 : a.localeCompare(b)));
    modes.forEach((k, i) => {
      const pts = Object.entries(r.by_mode[k]!)
        .flatMap(([name, v]) => {
          const u = updateOf(name);
          return u === null ? [] : [[u, v] as [number, number]];
        })
        .sort((a, b) => a[0] - b[0]);
      series.push({ name: MODE_SHORT[k] ?? k, color: i === 0 ? COLORS.line : COLORS.second, points: pts });
    });
    const rb = r.by_mode[r.mode]?.rulebot;
    if (rb !== undefined) baseline = { value: rb, label: `RB ${Math.round(rb)}` };
  }
  rplot.innerHTML = lineChart({ width: rplot.clientWidth, height: rplot.clientHeight, series, baseline, format: (v) => String(Math.round(v)) });
  const top = series[0]?.points.at(-1);
  rbox.querySelector("b")!.innerHTML = series.length
    ? series.map((s) => `<span style="color:${s.color}">●</span> ${s.name} ${s.points.at(-1) ? Math.round(s.points.at(-1)![1]) : "—"}`).join("　")
    : top
      ? String(Math.round(top[1]))
      : "—";
}

function drawStatus(): void {
  const rows = [...state.stats.values()].sort((a, b) => a.update - b.update);
  const last = rows[rows.length - 1];
  const stage = last?.stage ?? state.curriculum?.stage ?? null;
  $("stageBadge").textContent = stageLabel(stage);
  $("runName").textContent = state.name ? `実験 ${state.name}` : "";
  $("sUpdate").textContent = last ? last.update.toLocaleString("ja-JP") : "—";
  $("sKps").textContent = last?.kyokus_per_s === null || last?.kyokus_per_s === undefined ? "—" : last.kyokus_per_s.toFixed(1);
  $("sElapsed").textContent = hms(last?.elapsed);
  $("sKyokus").textContent = int(last?.kyokus);
  const evals = [...state.evals.values()].sort((a, b) => a.update - b.update);
  const e = evals[evals.length - 1];
  $("sEvalTime").innerHTML = e ? `${clock(e.time)}<small>${ago(e.time)}</small>` : "—";
  const c = state.curriculum;
  $("sCurriculum").innerHTML = c ? (c.reached ? `達した<small>→ ${stageLabel(c.target)}</small>` : `まだ<small>→ ${stageLabel(c.target)}</small>`) : "—";
  drawEval(e);
}

const sign = (v: number) => (v >= 0 ? "+" : "");
const MAIN_METRIC: Record<string, [string, string, (v: number, unit: boolean) => string]> = {
  "1a": ["hora_rate", "和了率", (v, u) => `${sign(v)}${(v * 100).toFixed(1)}${u ? "pt" : ""}`],
  "1b": ["score_delta", "局収支", (v, u) => `${sign(v)}${Math.round(v).toLocaleString("ja-JP")}${u ? "点" : ""}`],
  "2": ["reward", "報酬", (v) => `${sign(v)}${v.toFixed(3)}`],
};
MAIN_METRIC["3"] = MAIN_METRIC["2"]!;

function drawEval(e: EvalRow | undefined): void {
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
    ? `<table><tr><th></th><th>AI（${shortName(e.candidate)}）</th><th>RuleBot</th></tr>${row("平均順位", rb.a.avg_rank?.toFixed(3) ?? "—", rb.b.avg_rank?.toFixed(3) ?? "—")}${row("和了率", pct(rb.a.hora_rate), pct(rb.b.hora_rate))}${row("放銃率", pct(rb.a.deal_in_rate), pct(rb.b.deal_in_rate))}${row("平均打点", int(rb.a.avg_hora_points), int(rb.b.avg_hora_points))}</table>`
    : "";
  let best = "";
  if (e.best_before && res?.best) {
    // 段の主な指標（RL_TRAINING §6.3：①-a は和了率、①-b は局収支、②・③ は報酬）
    const stage = [...state.stats.values()].at(-1)?.stage ?? state.curriculum?.stage ?? "1a";
    const [key, label, fmt] = MAIN_METRIC[stage] ?? MAIN_METRIC["2"]!;
    const d = res.best.diff[key];
    const ci = d?.ci95 ? `［${fmt(d.ci95[0], false)}, ${fmt(d.ci95[1], false)}］` : "";
    best = `<div class="best">最良（${shortName(e.best_before)}）との${label}の差 <b>${d ? fmt(d.diff, true) : "—"}</b>${ci}　→ <b>${e.became_best ? "最良に更新" : "更新なし"}</b>${m !== e.mode ? `（最良の判定は${MODE_JA[e.mode] ?? e.mode}）` : ""}</div>`;
  }
  box.innerHTML = `<div class="ehead"><b>最新の評価（${MODE_JA[m] ?? m}で対局）</b><span>${clock(e.time)}</span></div>${table}${best}`;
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
  const v = model.view;
  const metrics = computeMetrics(host.clientWidth, host.clientHeight, model.meta.num_players, "landscape", 52);
  const seat = Math.min(SEAT, model.meta.num_players - 1);
  const here = model.annotations;
  const mine = here.find((a) => a.seat === seat);
  const s = v.seats[seat];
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
  if (before) playCues(host, before, cuesBetween(model.previous, v), { duration: Math.min(240, Math.round(SPEED * 0.6)) });
  const c = current;
  $("now").innerHTML = c
    ? `再生中：<b>更新 ${c.update.toLocaleString("ja-JP")}</b> の自己対戦（${MODE_JA[c.mode] ?? c.mode}）　${model.meta.game_id}`
    : "";
  document.body.dataset.sample = c?.id ?? "";
  document.body.dataset.event = String(v.event_idx);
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
    if (rk !== null && rk !== closedResult) {
      // 結果の窓を出している：閉じて進む
      closedResult = rk;
    }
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
    case "hello":
      state.name = msg.name;
      state.defaultMode = msg.defaultMode;
      break;
    case "stats":
    case "eval": {
      const map = (msg.type === "stats" ? state.stats : state.evals) as Map<number, StatsRow | EvalRow>;
      if (msg.reset) map.clear();
      for (const r of msg.rows) map.set(r.update, r);
      break;
    }
    case "rating":
      state.rating = msg.latest;
      break;
    case "curriculum":
      state.curriculum = msg.latest;
      break;
    case "samples":
      state.samples = msg.list;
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
    document.body.dataset.stats = String(state.stats.size);
    document.body.dataset.evals = String(state.evals.size);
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
    };
  }
}
window.__stream = {
  current: () => current?.id ?? null,
  event: () => (model ? model.view.event_idx : null),
  messages: () => messages,
  samples: () => state.samples.map((s) => s.id),
  stats: () => state.stats.size,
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
};

drawStatus();
drawCharts();
connect();
schedule(300);
