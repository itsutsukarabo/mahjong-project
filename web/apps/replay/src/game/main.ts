// 対戦モード（段 G1・G3、docs/spec/GAME_UI.md・GAME_PROTOCOL.md）：人が手前の席で、RuleBot か学習したモデル（ONNX）の 2 人と打つ。
// 局を進めるのは Worker の中のエンジン（@mj/engine/game）。画面は受け取った卓の状態（人の席から見てよいものだけ）を
// 牌譜再生画面と同じ部品（@mj/render-2d・@mj/table-model）で描き、受け取った選択肢から人に選ばせて送り返すだけ（原則1）。
// URL の引数（テスト・確かめる用）：seed（牌山の種 0x…）、seat（人の席）、botdelay（0 で相手の待ちなし、数なら打牌の後も相手の手番もその ms。なければ決まった範囲の乱数：GAME_UI §9.7）、
// anim（0 でアニメーションを切る）、hideseed（伏せた手牌のでたらめな位置の種）、
// autostart（1 で相手を選ぶ窓を出さずに始める）、opp1・opp2（下家・上家の打ち手：rulebot かモデルの id）、sel1・sel2（greedy／sample）
import buildInfo from "@mj/engine/build-info";
import { GameClient, newGameConfig, randomHex } from "@mj/engine/game";
import { DEFAULT_PACING, type Pacing } from "@mj/engine/pacing";
import type { GameConfig, GameLength, GameMessage, GameUpdate, ModelCheck, OpponentSpec } from "@mj/engine/game-protocol";
import type { GameEnd, ReplayMeta, TableView } from "@mj/log-types";
import { Flashes, type FlashUse, WIND_JA, captureRects, chooseLayout, computeMetrics, css, ensureTileSprite, playCues, prepareTiles, render } from "@mj/render-2d";
import { type AutoSettings, type BandMode, type DrawnUse, autoAction, cuesBetween, gameButtons, slotAction } from "@mj/table-model";

const params = new URLSearchParams(location.search);
/** 手牌と晒した牌の置き方（REPLAY_UI §3.1、2026-12-12）：?handblock=ends で前の形、?meldfit=kan で案 A（既定は 1 つのかたまり・案 B：
 * 2026-12-12 オーナーの決定。配信・牌譜再生と同じ。GAME_UI §2.1） */
const BLOCK = { handBlock: params.get("handblock") === "ends" ? "ends" : "center", meldFit: params.get("meldfit") === "kan" ? "kan" : "pon" } as const;
const NAMES = { human: "あなた", opponent: "RuleBot" };
/** 学習したモデルの写しの置き場所（web/scripts/copy-models.mjs が写す。git には入れない） */
const MODEL_BASE = new URL("models/", location.href).href;
/** 1 つの出来事を描いてから次を描くまで（牌が動く時間） */
const MOVE_MS = 240;
const botDelay = params.get("botdelay");
const fixedWait: [number, number] = [Number(botDelay), Number(botDelay)];
const pacing: Pacing = botDelay === null ? DEFAULT_PACING : { afterDiscard: fixedWait, turn: fixedWait, replacement: fixedWait };
const animOn = params.get("anim") !== "0";

const $ = <T extends HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} missing`);
  return e as T;
};

const style = document.createElement("style");
style.textContent = css;
document.head.append(style);
ensureTileSprite();
const tilesReady = prepareTiles(params.get("tiles")).catch((e: unknown) => console.warn("tiles", e));

const client = new GameClient();
const flashes = new Flashes();

/** 今の対局 */
let config: GameConfig | null = null;
let hideSeed = 0;
/** 受け取った席視点版の牌譜の行・卓の状態（event_idx の順）・ツモった牌を使ったか */
let lines: Record<string, unknown>[] = [];
let states: TableView[] = [];
let uses: DrawnUse[] = [];
/** 描いた所（states の番号。-1 はまだ） */
let shown = -1;
/** 今の人の選択肢（描き終わってから出す） */
let choices: string[] | null = null;
let over = false;
let bandMode: BandMode = "dahai";
let closedResult = false;
let drawing = false;
/** テスト用：最後に送った行動・拒まれた行動 */
let sent: string[] = [];
let rejected: string[] = [];

const settings = (): AutoSettings => ({
  autoWin: $<HTMLInputElement>("autoWin").checked,
  noCalls: $<HTMLInputElement>("noCalls").checked,
  autoDiscard: $<HTMLInputElement>("autoDiscard").checked,
});

function showError(e: unknown): void {
  $("error").textContent = e ? String(e instanceof Error ? e.message : e) : "";
}

/** 受け取った牌譜の行から、描くのに要る対局の情報（名前・局の一覧と終わり方・対局の終わり）を作る（値は牌譜のまま） */
function meta(): ReplayMeta {
  const gs = lines.find((l) => l.type === "game_start") as { players?: { seat: number; name: string }[]; visibility?: string; game_id?: string } | undefined;
  const ge = lines.find((l) => l.type === "game_end") as GameEnd | undefined;
  const kyokus = lines
    .filter((l) => l.type === "kyoku_start")
    .map((ks) => {
      const k = Number(ks.kyoku_idx);
      const end = lines.find((l) => Number(l.kyoku_idx) === k && (l.type === "hora" || l.type === "ryukyoku"));
      return {
        kyoku_idx: k,
        bakaze: String(ks.bakaze ?? "E"),
        kyoku: Number(ks.kyoku ?? 1),
        honba: Number(ks.honba ?? 0),
        end: end ? (end.type === "hora" ? "hora" : String(end.reason)) : "unfinished",
        events: lines.filter((l) => Number(l.kyoku_idx) === k).length,
      };
    });
  return {
    game_id: gs?.game_id ?? config?.game_id ?? "",
    visibility: gs?.visibility ?? "",
    num_players: 3,
    players: (gs?.players ?? []).map((p) => p.name),
    kyokus,
    game_end: ge ?? null,
  } as ReplayMeta;
}

/** 今描いている時点までの、その局のツモった牌でした暗槓（表の 1 枚をツモった牌として見せる。GAME_UI §4） */
function ankanDrawn(v: TableView): Record<string, string> {
  const out: Record<string, string> = {};
  for (const u of uses) {
    if (u.kind === "ankan" && u.used === "drawn" && u.kyoku_idx === v.kyoku_idx && u.event_idx <= v.event_idx && u.meld_index !== null) out[`${u.actor}:${u.meld_index}`] = u.tile;
  }
  return out;
}

/** その時点の北抜き・暗槓・加槓（局とイベントで引く） */
const useAt = (v: TableView) => uses.find((u) => u.kyoku_idx === v.kyoku_idx && u.event_idx === v.event_idx) ?? null;

/** 局の名前（「東2局 1本場」） */
const roundName = (v: TableView) => `${WIND_JA[v.bakaze] ?? v.bakaze}${v.kyoku}局${v.honba > 0 ? ` ${v.honba}本場` : ""}`;

const human = () => config?.human_seat ?? 0;

/** 卓を描く。animate なら前の時点からの差で牌を動かす */
function draw(animate: boolean): void {
  const v = states[shown];
  if (!v || !config) return;
  const host = $("table");
  const kind = chooseLayout(window.innerWidth, window.innerHeight);
  const metrics = computeMetrics(host.clientWidth, host.clientHeight, 3, kind, BLOCK);
  const before = animate && animOn ? captureRects(host) : null;
  const m = meta();
  render(host, v, {
    devMode: false,
    viewSeat: human(),
    metrics,
    meta: m,
    ai: { show: false, annotation: null, mode: null, otherSeats: [], loaded: false },
    showResult: !!v.result && !closedResult,
    // 対局の終わり（局の結果の窓を閉じた後）：順位・点数・精算（ウマ・オカを含む。牌譜の game_end のまま）
    showGameEnd: over && shown === states.length - 1 && (closedResult || !v.result),
    // 段位はまだないので、どの席にも「段位 —」を出さない
    rankless: [0, 1, 2],
    ankanDrawn: ankanDrawn(v),
    tsumogiriDim: "flash",
    onCloseResult: () => {
      closedResult = true;
      draw(false);
    },
  });
  if (before) {
    const prev = states[shown - 1];
    // 局が替わったら前の局との差では動かさない
    playCues(host, before, cuesBetween(prev && prev.kyoku_idx === v.kyoku_idx ? prev : null, v, { hidden: (x) => x !== human(), seed: hideSeed, use: useAt(v) }), { duration: MOVE_MS });
  }
  flashes.apply(host, v);
  wireBand();
  document.body.dataset.event = String(v.event_idx);
  document.body.dataset.kyoku = String(v.kyoku_idx);
  $("round").textContent = roundName(v);
  window.__game?.onDraw?.(v);
}

/** 新しく描いた時点の色の変化（GAME_UI §4：河のツモ切り・ツモった牌を使った北抜き・暗槓・加槓。2 秒・0.2 秒） */
function flashFor(v: TableView): void {
  if (v.event_type === "dahai" && v.actor !== null) {
    const river = v.seats[v.actor]?.river ?? [];
    const last = river[river.length - 1];
    if (last?.tsumogiri) {
      const f: FlashUse = { kyoku_idx: v.kyoku_idx, event_idx: v.event_idx, actor: v.actor, kind: "dahai", tile: last.pai, meld_index: null, kita_index: null, river_index: river.length - 1 };
      flashes.add(f);
    }
  }
  const u = useAt(v);
  if (u?.used === "drawn") flashes.add(u);
}

/** 受け取った時点を 1 つずつ描き、描き終わったら操作を出す */
async function drain(): Promise<void> {
  if (drawing) return;
  drawing = true;
  try {
    while (shown < states.length - 1) {
      // 半荘の局の間：その局の結果を見せたまま止め、「次の局へ」を押したら次の局を描く（局を進める側も、それまで相手を打たせない）
      const cur = states[shown];
      const next = states[shown + 1]!;
      if (cur && cur.result && next.kyoku_idx !== cur.kyoku_idx && !nextPressed.has(cur.kyoku_idx)) {
        waitingNext = cur.kyoku_idx;
        break;
      }
      if (cur && next.kyoku_idx !== cur.kyoku_idx) closedResult = false;
      shown++;
      flashFor(states[shown]!);
      draw(shown > 0);
      if (shown < states.length - 1 && animOn) await new Promise((r) => setTimeout(r, MOVE_MS));
    }
  } finally {
    drawing = false;
  }
  showControls();
}

function status(text: string): void {
  $("status").textContent = text;
}

/** 行動を送る（送った後は、次の update まで操作を消す） */
function send(action: string): void {
  if (!choices || !choices.includes(action)) return;
  sent.push(action);
  choices = null;
  bandMode = "dahai";
  client.act(action);
  showControls();
  wireBand();
}

/** 帯の区画を押して打牌（立直・北抜きのときは、その牌を選ぶ） */
function wireBand(): void {
  // 局の間（「次の局へ」を待っている間）は、次の局の選択肢が来ていても押させない
  const turn = !!choices && !drawing && waitingNext === null;
  document.body.dataset.turn = turn ? "1" : "0";
  for (const slot of $("table").querySelectorAll<HTMLElement>(".slot[data-action]")) {
    const a = turn ? slotAction(choices!, slot.dataset.action!, bandMode) : null;
    slot.dataset.enabled = a ? "1" : "0";
    slot.onclick = a ? () => send(a) : null;
  }
}

function showControls(): void {
  const bar = $("controls");
  bar.replaceChildren();
  if (waitingNext !== null) {
    // 局の間：結果の窓（点数の移動・今の点数）を見せ、「次の局へ」で進む
    status("局の終わり");
    const b = Object.assign(document.createElement("button"), { id: "nextKyoku", textContent: "次の局へ" });
    b.onclick = () => nextKyoku();
    bar.append(b);
    wireBand();
    return;
  }
  if (over) {
    status("終局");
    showEnd();
    return;
  }
  if (!choices || drawing) {
    status(choices ? "" : "相手の番");
    wireBand();
    return;
  }
  // 自動の切り替え（自動和了・鳴きなし・ツモ切り）
  const auto = autoAction(choices, settings());
  if (auto) {
    send(auto);
    return;
  }
  status("あなたの番");
  const buttons = gameButtons(choices);
  if (bandMode !== "dahai") {
    bar.append(Object.assign(document.createElement("span"), { className: "hint", textContent: bandMode === "reach" ? "立直して切る牌を選んでください" : "抜く北を選んでください（ツモった北か、手牌の北か）" }));
    const cancel = Object.assign(document.createElement("button"), { textContent: "戻る" });
    cancel.dataset.cancel = "1";
    cancel.onclick = () => {
      bandMode = "dahai";
      showControls();
    };
    bar.append(cancel);
  } else {
    for (const b of buttons) {
      const e = Object.assign(document.createElement("button"), { textContent: b.label });
      if (b.action) {
        e.dataset.action = b.action;
        e.onclick = () => send(b.action!);
      } else if (b.mode) {
        e.dataset.mode = b.mode;
        e.onclick = () => {
          bandMode = b.mode!;
          showControls();
        };
      }
      bar.append(e);
    }
    if (buttons.length === 0) bar.append(Object.assign(document.createElement("span"), { className: "hint", textContent: "切る牌を選んでください" }));
  }
  wireBand();
}

/** 局の間で止まっているときの局の番号（なければ null）と、「次の局へ」を押した局 */
let waitingNext: number | null = null;
const nextPressed = new Set<number>();

function nextKyoku(): void {
  if (waitingNext === null) return;
  nextPressed.add(waitingNext);
  waitingNext = null;
  closedResult = false;
  client.nextKyoku();
  void drain();
}

function showEnd(): void {
  const ge = lines.find((l) => l.type === "game_end") as GameEnd | undefined;
  const names = meta().players;
  // 順位の順に（値は牌譜の game_end のまま）
  $("endScores").textContent = ge
    ? ge.scores
        .map((s, i) => ({ s, i, r: ge.ranks[i]! }))
        .sort((a, b) => a.r - b.r)
        .map(({ s, i, r }) => `${r}位 ${names[i]} ${s.toLocaleString("ja-JP")}`)
        .join("　")
    : "";
  $("end").hidden = false;
}

function onUpdate(u: GameUpdate): void {
  if (u.from !== lines.length) {
    showError(`update from ${u.from} does not continue ${lines.length}`);
    return;
  }
  lines.push(...u.events);
  for (const s of u.states) {
    // 卓の状態は (局, イベント) が 1 つずつ続く。局が替わったら次の局の 0 から（ID で確かめる）
    const last = states[states.length - 1];
    const ok = last ? (s.kyoku_idx === last.kyoku_idx && s.event_idx === last.event_idx + 1) || (s.kyoku_idx === last.kyoku_idx + 1 && s.event_idx === 0) : s.kyoku_idx === 0 && s.event_idx === 0;
    if (!ok) {
      showError(`state ${s.kyoku_idx}:${s.event_idx} does not continue ${last ? `${last.kyoku_idx}:${last.event_idx}` : "the start"}`);
      return;
    }
    states.push(s);
  }
  uses.push(...(u.uses as unknown as DrawnUse[]));
  choices = u.choices;
  over = u.over;
  bandMode = "dahai";
  void drain();
}

client.onMessage((m: GameMessage) => {
  if (m.type === "update") onUpdate(m);
  else if (m.type === "rejected") {
    rejected.push(m.action);
    showError(`送れませんでした：${m.message}`);
  } else if (m.type === "error") showError(m.message);
  else if (m.type === "loading") status(m.done ? "" : "相手のモデルを読み込み中…");
});

/** 写したモデルの一覧（public/models/index.json）と、この対局で使えるか（エンジンが manifest を確かめる） */
interface ModelInfo {
  id: string;
  name: string;
  role: string;
  ok: boolean;
  problems: string[];
}
let models: ModelInfo[] = [];

async function loadModels(): Promise<void> {
  try {
    const res = await fetch(new URL("index.json", MODEL_BASE));
    if (!res.ok) throw new Error(String(res.status));
    const index = (await res.json()) as { models: { id: string; name: string; role: string }[] };
    const manifests: Record<string, string> = {};
    for (const m of index.models) manifests[m.id] = await (await fetch(new URL(`${m.id}/manifest.json`, MODEL_BASE))).text();
    const checks: Record<string, ModelCheck> = await client.checkModels(manifests, gameLength());
    models = index.models.map((m) => ({ id: m.id, name: m.name, role: m.role, ok: checks[m.id]?.ok === true, problems: checks[m.id]?.problems ?? ["not checked"] }));
  } catch {
    models = [];
  }
  $("modelsNote").textContent = models.length === 0 ? "学習したモデルがありません（pnpm models で写すと選べます）。今は RuleBot だけ" : "";
  for (const [sel, i] of [["opp1", 1], ["opp2", 2]] as const) {
    const e = $<HTMLSelectElement>(sel);
    const opts = [new Option("RuleBot", "rulebot")];
    for (const m of models) {
      const o = new Option(`${m.name}（${m.role}）${m.ok ? "" : "：使えない"}`, m.id);
      // ルール・行動の番号表・観測の形が合わないモデルは選べない
      o.disabled = !m.ok;
      if (!m.ok) o.title = m.problems.join("\n");
      opts.push(o);
    }
    e.replaceChildren(...opts);
    // 既定：URL → 前回選んだもの → 使える一番新しいモデル（autostart=1 で URL に指定がなければ RuleBot：テストの局面は RuleBot が相手）
    const want = params.get(sel) ?? (params.get("autostart") === "1" ? "rulebot" : (localStorage.getItem(`game.${sel}`) ?? models.filter((m) => m.ok).at(-1)?.id ?? "rulebot"));
    e.value = opts.some((o) => o.value === want && !o.disabled) ? want : "rulebot";
    const s = $<HTMLSelectElement>(`sel${i}`);
    s.value = params.get(`sel${i}`) ?? (params.get("autostart") === "1" ? "greedy" : (localStorage.getItem(`game.sel${i}`) ?? "greedy"));
  }
}

/** 選んだ対局の形（1 局戦・半荘） */
const gameLength = (): GameLength => ($<HTMLSelectElement>("length").value === "hanchan" ? "hanchan" : "single");

/** 選んだ打ち手（下家・上家） */
function chosen(i: 1 | 2): { spec: OpponentSpec; name: string } {
  const id = $<HTMLSelectElement>(`opp${i}`).value;
  const sel = $<HTMLSelectElement>(`sel${i}`).value === "sample" ? "sample" : "greedy";
  const m = models.find((x) => x.id === id && x.ok);
  if (!m) return { spec: { kind: "rulebot" }, name: NAMES.opponent };
  return { spec: { kind: "onnx", model: m.id, selection: sel }, name: sel === "sample" ? `${m.name}（抽選）` : m.name };
}

function startGame(): void {
  $("setup").hidden = true;
  for (const k of ["opp1", "opp2", "sel1", "sel2", "length"]) localStorage.setItem(`game.${k}`, $<HTMLSelectElement>(k).value);
  config = newGameConfig({ seed: params.get("seed"), humanSeat: params.has("seat") ? Number(params.get("seat")) : null, names: NAMES, engineGit: buildInfo.sources_commit ?? "unknown" });
  config.length = gameLength();
  // 相手の席：下家 = 人の次の席、上家 = その次（三麻）。席の名前にモデルの名前（例 s2d@u410）を出す
  const h = config.human_seat;
  const opponents: Record<number, OpponentSpec> = {};
  const names: string[] = [];
  for (const i of [1, 2] as const) {
    const seat = (h + i) % 3;
    const c = chosen(i);
    opponents[seat] = c.spec;
    config.players[seat] = c.name;
    names.push(`${i === 1 ? "下家" : "上家"} ${c.name}`);
  }
  $("opponents").textContent = `相手：${names.join("・")}`;
  hideSeed = params.has("hideseed") ? Number(params.get("hideseed")) : parseInt(randomHex(4), 16);
  lines = [];
  states = [];
  uses = [];
  shown = -1;
  choices = null;
  over = false;
  closedResult = false;
  waitingNext = null;
  nextPressed.clear();
  sent = [];
  rejected = [];
  flashes.clear();
  $("end").hidden = true;
  showError(null);
  client.start(config, opponents, pacing, MODEL_BASE);
}

async function fullLog(): Promise<string> {
  return client.finishedLog();
}

function setup(): void {
  for (const id of ["autoWin", "noCalls", "autoDiscard"]) {
    const e = $<HTMLInputElement>(id);
    e.checked = localStorage.getItem(`game.${id}`) === "1";
    e.onchange = () => {
      localStorage.setItem(`game.${id}`, e.checked ? "1" : "0");
      if (choices && !drawing) showControls();
    };
  }
  $("again").onclick = () => startGame();
  $("startBtn").onclick = () => startGame();
  // 対局の形を替えたら、使えるモデルを確かめ直す（今のモデルは 1 局戦で学んだので、半荘では選べない）
  $<HTMLSelectElement>("length").value = params.get("length") ?? (params.get("autostart") === "1" ? "single" : (localStorage.getItem("game.length") ?? "single"));
  $("length").onchange = () => void loadModels();
  // 相手を選び直す：終わりの帯から、相手を選ぶ窓へ
  $("rechoose").onclick = () => {
    $("end").hidden = true;
    $("setup").hidden = false;
  };
  // 牌譜を保存：全情報版（同じ種と同じ行動の列から同じ局を再現できる）
  $("save").onclick = async () => {
    try {
      const text = await fullLog();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([text], { type: "application/x-ndjson" }));
      a.download = `${config?.game_id ?? "game"}.mjlog.jsonl`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    } catch (e) {
      showError(e);
    }
  };
  // 牌譜再生で開く：全情報版を、この画面が持つ URL（blob:）で牌譜再生画面に渡す
  $("openReplay").onclick = async () => {
    try {
      const url = URL.createObjectURL(new Blob([await fullLog()], { type: "application/x-ndjson" }));
      window.open(`index.html?log=${encodeURIComponent(url)}&seat=${human()}`, "_blank");
    } catch (e) {
      showError(e);
    }
  };
  let t: number | null = null;
  window.addEventListener("resize", () => {
    if (t !== null) clearTimeout(t);
    t = window.setTimeout(() => draw(false), 60);
  });
}

/** テスト（Playwright）用の入口 */
declare global {
  interface Window {
    __game: {
      ready: Promise<void>;
      config(): GameConfig | null;
      /** 今出している人の選択肢（描き終わって、操作を出しているときだけ） */
      choices(): string[] | null;
      over(): boolean;
      view(): TableView | null;
      lines(): Record<string, unknown>[];
      sent(): string[];
      rejected(): string[];
      bandMode(): BandMode;
      /** 局を進める側に、選択肢を通さずに行動を送る（拒むことの確かめ用） */
      rawAct(action: string): void;
      fullLog(): Promise<string>;
      selfplay(games: number, seed: number, seats?: OpponentSpec[], length?: GameLength): ReturnType<GameClient["selfplay"]>;
      /** 写したモデルの一覧と、使えるか */
      models(): ModelInfo[];
      verifyModel(id: string): ReturnType<GameClient["verifyModel"]>;
      timing(): ReturnType<GameClient["timing"]>;
      start(): void;
      /** 局の間で止まっている局（なければ null） */
      waitingNext(): number | null;
      nextKyoku(): void;
      modelBase: string;
      flashes: Flashes;
      hideSeed(): number;
      /** テストが置く：1 つの時点を描き終えるたびに呼ばれる（anim=0 では続けて描くので、時点ごとの位置はここで測る） */
      onDraw?: (v: TableView) => void;
    };
  }
}

setup();
const ready = (async () => {
  await tilesReady;
  await loadModels();
  // 既定は相手を選ぶ窓を出す。autostart=1 なら選んだもの（URL・前回）で始める
  if (params.get("autostart") === "1") startGame();
  else $("setup").hidden = false;
})();
window.__game = {
  ready,
  config: () => config,
  choices: () => (choices && !drawing && waitingNext === null ? choices : null),
  over: () => over && !drawing,
  view: () => states[shown] ?? null,
  lines: () => lines,
  sent: () => sent,
  rejected: () => rejected,
  bandMode: () => bandMode,
  rawAct: (a) => client.act(a),
  fullLog,
  selfplay: (g, s, seats, length) => client.selfplay(g, s, seats, MODEL_BASE, length),
  models: () => models,
  verifyModel: (id) => client.verifyModel(id, MODEL_BASE),
  timing: () => client.timing(),
  start: startGame,
  waitingNext: () => (drawing ? null : waitingNext),
  nextKyoku,
  modelBase: MODEL_BASE,
  flashes,
  hideSeed: () => hideSeed,
};
