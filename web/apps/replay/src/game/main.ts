// 対戦モード（段 G1・G3、docs/spec/GAME_UI.md・GAME_PROTOCOL.md）：人が手前の席で、RuleBot か学習したモデル（ONNX）の 2 人と打つ。
// 局を進めるのは Worker の中のエンジン（@mj/engine/game）。画面は受け取った卓の状態（人の席から見てよいものだけ）を
// 固定レイアウトの部品（@mj/render-2d の renderFixed・@mj/table-overlay。GAME_UI §9.10）で描き、受け取った選択肢から人に選ばせて送り返すだけ（原則1）。
// 画面は 1920×1080 の 1 枚で、窓に合わせて全体を同じ倍率にする（./layout.ts）。
// URL の引数（テスト・確かめる用）：seed（牌山の種 0x…）、seat（人の席）、botdelay（0 で相手の待ちなし、数なら打牌の後も相手の手番もその ms。なければ決まった範囲の乱数：GAME_UI §9.7）、
// anim（0 でアニメーションを切る）、hideseed（伏せた手牌のでたらめな位置の種）、
// autostart（1 で相手を選ぶ窓を出さずに始める）、opp1・opp2（下家・上家の打ち手：rulebot かモデルの id）、sel1・sel2（greedy／sample）、
// se・bgm（0 で消す・1 で鳴らす。その回だけ、覚えない）、sound=1（設定どおり。自動の操作〔navigator.webdriver〕の下では、どれもなければ音を消す：テストで録音を読まない）
// testclock=1（局を進める側の時計を、テストが window.__game.testClock で進めるまで止める。テスト用の入口がある所だけ）
// online=1（「友人と打つ」を出す。サーバーはこの頁と同じ所の /ws）・port（この PC のサーバーの番号。ほかの PC のサーバーは URL で選べない）・#room=（招待の符号）
// 画面のつながり（§9.21）：タイトル →「対局を始める」→ 相手を選ぶ窓 → 対局 → 終局の窓の「タイトルへ」。対局中は Esc・「設定」で一時停止
import { AudioSettings, BGM_TRACK_NAMES, type BgmTrack, type ChannelSettings, PIECES, Sound, availableTracks } from "@mj/audio";
import buildInfo from "@mj/engine/build-info";
import { GameClient, newGameConfig, randomHex } from "@mj/engine/game";
import { NEED_TIME, type OnlineMessage, OnlineClient, SET_RULES_MAX_BYTES, type PublicSeat, type RoomForm, type RoomRules, type RoomView, type ServerModel, type StatsTab, type Ticket } from "@mj/engine/online";
import { DEFAULT_PACING, type Pacing } from "@mj/engine/pacing";
import { type BasicForm, baseOf, type CrashRecord, type CrashReply, type ErrorCause, type FeverReaches, GAME_RULES, type GameConfig, type GameLength, type GameMessage, type GameRules, type GameUpdate, type ModelCheck, type OpponentSpec, type RulesEdited, type RulesRead, type RulesShape, type RulesSpec, type RulesView, type TileOp, type TimeSetting } from "@mj/engine/game-protocol";
import { itemTitle, renderRulesView, valueText } from "./rules-edit-ui";
import { CSV_BAD_CODE, csvFile, decodeCsv, tilesSection } from "./tiles-edit-ui";
import type { GameEnd, ReplayMeta, TableView } from "@mj/log-types";
import { Flashes, type GameEndParts, ResultShow, type FlashUse, WIND_JA, captureRects, applyStates, colorTilesOf, css, ensureTileSprite, fixedAnchors, playCues, prepareTiles, readScoring, renderFixed, seatPosOf, tableKindNow, tilesNow, type FixedScreen, type TileStates, useTableRules } from "@mj/render-2d";
import { type DrawnUse, type LogRules, cuesBetween, endChips, tileLabelOf } from "@mj/table-model";
import type { GameAuto } from "@mj/engine/auto";
import { placeOverlays, type Rect, screenFit } from "@mj/table-overlay";
import { actionRects, fitScreen, gameRows, minFontPx, overPickedRect, placeAtRect, screenName, topButtons, useView3d, windowSize } from "./layout";
import { changedItems, type PanelBox, panelBox, panelShort, renderRulesPanel, tilesPanelSection } from "./rules-panel";
import { plainTabKey, tabKey } from "@mj/engine/stats-key";
import { type GL3D, type Screen3D, mountGL, render3D, rows3d } from "@mj/render-3d";
import { type Bindings, DEFAULT_KEYS, FIXED_KEYS, KEY_ACTIONS, type KeyAction, actionOf, assign, keyFromEvent, keyLabel, loadKeys, saveKeys } from "./keys";
import { HINT, HINT_NUKI_FEVER, type HandTile, type PickMode, actionButtons, calledKey, matched, multiPick, pickable, pickedActions, routesOf, sendsAtOnce, toggle } from "./pick";
import { versionText } from "./version";
import { useBundledFont } from "@mj/fonts";
import { activeCredits, creditText } from "@mj/credits";
import { type FeverTable, feverReachesOf, readFever } from "./fever/fields";
import { FEVER_CSS, paintFever, summaryEl } from "./fever/paint";
import { FEVER_ROWS_2D } from "./fever/rows";
import { type BootItem, type BootState, BOOT_ITEMS, crashText, soundRow } from "./boot";
import { crashFileName, crashRecord } from "./crash-record";
import { RELINK_MS, RULES_JA, type RoomEntry, cleanName, dropRoom, inviteUrl, onlineNote, onlineTime, playerId, putRoom, readRooms, roomFromHash, roomLine, seatNews, serverUrl } from "./online";
import { watchTall } from "./tall";

/** 作ったときの画面のソースのコミット（vite.config.ts の define、screen-commit.ts） */
declare const __SCREEN_COMMIT__: string | null;
/** テスト用の入口を組み込むか（vite.config.ts の define。MJ_TEST_HOOKS=0 で作ると false） */
declare const __TEST_HOOKS__: boolean;

const params = new URLSearchParams(location.search);
const NAMES = { human: "あなた", opponent: "RuleBot" };
/** 学習したモデルの写しの置き場所（web/scripts/copy-models.mjs が写す。git には入れない） */
const MODEL_BASE = new URL("models/", location.href).href;
/** 1 つの出来事を描いてから次を描くまで（牌が動く時間） */
const MOVE_MS = 240;
const botDelay = params.get("botdelay");
const fixedWait: [number, number] = [Number(botDelay), Number(botDelay)];
/**
 * 確かめ用：結果の窓（GAME_UI §10.1.11）。winwait は局が続く和了・同時のロンの 1 人目の、演出の後の長さ（ミリ秒。なければ 2 秒。0 で窓を出さない。
 * botdelay を決めたときは窓を出さない）。winanim=0 は局を進める側の演出の待ちを 0 にする（画面の演出は anim のまま）
 */
const winMs = params.get("winwait");
/**
 * 3D の卓（GAME_UI §10.3.7 の D1b。まだ箱と単色だけ）：view=3d で、WebGL が使えれば Three.js の卓に、2D と同じ自分の手牌と重ねる表示を重ねる。
 * WebGL が使えなければ（文脈が作れなければ）2D の卓に戻す（打ち方は同じ）
 */
const view3dAsked = params.get("view") === "3d";
let gl3d: { gl: GL3D; canvas: HTMLCanvasElement } | null = null;
let view3dReason: string | null = null;
let last3d: Screen3D | null = null;
/** 3D の卓で確かめた席の数（4 席の 3D は後の作業：GAME_UI §10.3）。ほかの人数の卓は 2D で描く */
const SEATS_3D: readonly number[] = [3];
function setup3d(seats: number): void {
  if (!view3dAsked || gl3d || view3dReason) return;
  if (!SEATS_3D.includes(seats)) {
    view3dReason = "seats";
    console.warn(`3D の卓：${seats} 人の卓はまだ 3D で描けないので 2D で描きます`);
    return;
  }
  const canvas = document.createElement("canvas");
  canvas.className = "fx-gl";
  canvas.width = 1920;
  canvas.height = 1080;
  Object.assign(canvas.style, { position: "absolute", left: "0", top: "0", width: "1920px", height: "1080px" });
  const gl = mountGL(canvas, { pixelRatio: Math.min(2, window.devicePixelRatio || 1) });
  if (!gl) {
    view3dReason = "webgl";
    console.warn("3D の卓：WebGL が使えないので 2D で描きます");
    return;
  }
  gl3d = { gl, canvas };
  useView3d(true);
}
const pacing: Pacing = {
  ...(botDelay === null ? DEFAULT_PACING : { afterDiscard: fixedWait, turn: fixedWait, replacement: fixedWait }),
  ...(winMs === null ? {} : { win: Number(winMs) }),
  ...(params.get("winanim") === "0" ? { anim: false } : {}),
};
/** この PC に覚える設定の読み書き（使えない環境でも落ちない：その場だけの設定になる） */
const store = {
  get(k: string): string | null {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string): void {
    try {
      localStorage.setItem(k, v);
    } catch {
      // 覚えられなくても、この画面を開いている間は効く
    }
  },
};
/** 牌の動き（設定の窓。URL の anim が先） */
let animOn = params.has("anim") ? params.get("anim") !== "0" : store.get("game.anim") !== "0";
/** アプリ（Electron の app://）の中か。「終わる」「アプリを閉じる」はアプリだけ */
const isApp = location.protocol === "app:";

const $ = <T extends HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} missing`);
  return e as T;
};

const style = document.createElement("style");
style.textContent = css + FEVER_CSS;
document.head.append(style);
ensureTileSprite();
/**
 * 牌の絵を用意する。フィーバーの牌（赤 7・虹 7・白ポッチ・フィ萬・バ萬）は、フィーバーの対局の前にだけ読む。天鳳三麻の一枚絵は今までと同じ
 * （配信の持ち物の prepareTiles。絵は tile-faces.ts の表の 1 か所から）。今の絵と同じなら読み直さない
 */
let tilesFor: { fever: boolean; ready: Promise<boolean> } | null = null;
function tiles(fever: boolean): Promise<boolean> {
  if (tilesFor?.fever === fever) return tilesFor.ready;
  // 前の用意が終わってから替える（後から終わった古い絵で上書きしないように）
  const before = tilesFor?.ready ?? Promise.resolve(true);
  const ready = before.then(() => prepareTiles(params.get("tiles"), undefined, { fever })).then(
    () => true,
    (e: unknown) => {
      console.warn("tiles", e);
      return false;
    },
  );
  tilesFor = { fever, ready };
  return ready;
}
const tilesReady = tiles(false);

let client = connect();
/** オンラインの対局の受け口（GAME_PROTOCOL §5.6）。あれば、行動・次の局・牌譜はこちらへ。1 人の対局は今までどおり client（Worker） */
let online: OnlineClient | null = null;
/** つなぎ先（「友人と打つ」を出すか）。待つ部屋の席の一覧と、終わった対局の全情報版 */
const SERVER = serverUrl(location);
let seatsNow: PublicSeat[] = [];
let onlineLog: Promise<string> | null = null;
/** つなぎ直した後の最初の update（それまでの行の全部）：動きを見せずに今の時点まで進める */
let jump = false;
const link = () => online ?? client;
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
/** 今「全抜き」で抜ける枚数（エンジンが数える。2 以上のときだけボタンを出す）と、全抜きが途中で止まったか（GAME_PROTOCOL §5.2） */
let nukiAll = 0;
let nukiStopped = false;
/** 選択肢の立直のうち「フィーバーリーチ」になるもの（エンジンの印。GAME_PROTOCOL §5.7）。フィーバーのルールでなければない */
let feverMarks: FeverReaches | undefined;
let over = false;
/** 選ぶモード（なければ null）と、選んだ牌のキー（選んだ順。GAME_UI §9.4） */
let mode: PickMode | null = null;
let picked: string[] = [];
let closedResult = false;
let drawing = false;
/** テスト用：最後に送った行動・拒まれた行動 */
let sent: string[] = [];
/** 人の答えの列（判断の番号つき。落ちたときの記録だけに使う：§9.23 の案 A） */
let replies: CrashReply[] = [];
/** 今の対局の相手（落ちたときの記録用） */
let opponentsNow: Record<string, OpponentSpec> | null = null;
/** 最後に落ちたときの記録（なければ null） */
let lastCrash: CrashRecord | null = null;
/** アプリ（Electron の app://）の中か。アプリは記録を自分で残す（main.mjs がアプリのデータのフォルダの crash/ へ） */
const inApp = location.protocol === "app:";
let rejected: string[] = [];
/** テスト用：自動の設定が送った行動と、そのときの選択肢 */
let autos: { choices: string[]; action: string }[] = [];

/** 自動の設定（上から順に auto-0〜3 の場所、キーは Shift+1〜4。§9.8・§9.9） */
const AUTO = ["autoWin", "noCalls", "autoDiscard", "autoNuki"] as const;
const isOn = (id: (typeof AUTO)[number]) => $(id).getAttribute("aria-checked") === "true";
const settings = (): GameAuto => ({ autoWin: isOn("autoWin"), noCalls: isOn("noCalls"), autoDiscard: isOn("autoDiscard"), autoNuki: isOn("autoNuki") });
/** 切り替えの値を局を進める側に送る（変えた時・始める時・戻った時。友人戦は席に座っている時だけ届く。GAME_PROTOCOL §5.6） */
const sendAuto = (): void => link().auto(settings());
/** 今の人の判断の番号（update の decision）。描いた判断・描いた時刻・選ぶモードにいた時間（§9.16・§9.18） */
let decision: number | null = null;
let shownFor = -1;
let shownT = 0;
let modeMs = 0;
let modeSince: number | null = null;
/** 持ち時間の満タンの予備（0.1 秒の整数。始めの clock から） */
let reserveFull = 0;
/** 今の判断は、局を進める側が切り替えで答えた（update の auto。ボタンを出さず、答えを送らない。GAME_PROTOCOL §5.6） */
let autoTook = false;
/** キーで動かす手牌の印（区画のキー。←／→ で押せる牌の間を動く。§9.9） */
let cursor: string | null = null;

/** 一時停止（§9.16-8・§9.21）：止めた時刻（画面の performance.now()）。止めている間は卓を幕で隠し、局を進める側も止める */
let paused = false;
let pausedAt = 0;
/** 退出のボタンから「対局をやめますか」を開いた（「続ける」で一時停止も解く） */
let leaveFromExit = false;

/** キーの割り当て（§9.9・§9.21 K-1）と、キーボードの配列（字の見せ方だけに使う） */
let keys: Bindings = loadKeys(store.get("game.keys"));
let layoutMap: ReadonlyMap<string, string> | undefined;
void (navigator as unknown as { keyboard?: { getLayoutMap(): Promise<ReadonlyMap<string, string>> } }).keyboard
  ?.getLayoutMap()
  .then((m) => {
    layoutMap = m;
  })
  .catch(() => {});
/** 設定の窓で、次に押したキーを割り当てる行動（なければ null） */
let listening: KeyAction | null = null;

/** 音（S1-4、@mj/audio）：BGM と効果音を別々に。既定は効果音 80・BGM 30（§9.21）。この PC に「game」として覚える */
const fixedSound = (): Partial<Record<"bgm" | "se", Partial<ChannelSettings>>> => {
  const out: Partial<Record<"bgm" | "se", Partial<ChannelSettings>>> = {};
  for (const c of ["bgm", "se"] as const) if (params.has(c)) out[c] = { on: params.get(c) !== "0" };
  const quiet = navigator.webdriver && !params.has("bgm") && !params.has("se") && params.get("sound") !== "1";
  return quiet ? { bgm: { on: false }, se: { on: false } } : out;
};
const audio = new AudioSettings("game", { bgm: { on: true, volume: 30 }, se: { on: true, volume: 80 } }, fixedSound());
const sound = new Sound(audio, { onBgmError: (e) => console.warn("bgm", e) });

function showError(e: unknown): void {
  $("error").textContent = e ? String(e instanceof Error ? e.message : e) : "";
}

/**
 * 落ちたとき（GAME_UI §9.23、S1-6）：何が起きたかと、細かい理由（そのまま）と「タイトルへ」。その対局は続けられない
 * （「タイトルへ」で局を進める側を作り直す。WASM が読めなかったときも、作り直した側がもう一度読みにいく）
 */
function crash(cause: ErrorCause | "connection", message: string, model?: string, mismatch = false, late = false): void {
  const t = crashText(cause, model, mismatch, late);
  $("crashHead").textContent = t.head;
  $("crashWhat").textContent = t.what;
  $("crashDetail").textContent = message;
  $("crash").dataset.cause = cause;
  // ルールに合わなかっただけのモデルは、読めないモデルとして覚えない（ほかのルールでは使える）
  if (cause === "model" && model && !mismatch) unreadable.set(model, message);
  $("loading").hidden = true;
  showActions([]);
  keepCrash(cause, message, model);
  $("crash").hidden = false;
  $("crashTitle").focus();
  console.error(`game stopped (${cause}): ${message}`);
}

/**
 * 落ちたときの記録（§9.23 の案 A）：画面が持っているものから作る（種・塩が入るが、その対局はもう続かない）。この PC に 1 つだけ覚え
 * （localStorage の game.crash、次に落ちたら上書き）、アプリなら記録のフォルダへ書く。ブラウザは「記録を保存」で落とす
 */
function keepCrash(cause: ErrorCause | "connection", message: string, model?: string): void {
  // オンラインでは作らない（opponentsNow が null）：種も全情報版もサーバーの側にある
  lastCrash = cause === "connection" ? null : crashRecord({ cause, message, model, config, opponents: opponentsNow, replies, lines, screen: __SCREEN_COMMIT__, engine: buildInfo, now: new Date() });
  $("crashSave").hidden = !lastCrash || inApp;
  $("crashSaved").hidden = !lastCrash;
  $("crashRebuild").hidden = !lastCrash;
  if (!lastCrash) return;
  const text = JSON.stringify(lastCrash);
  try {
    localStorage.setItem("game.crash", text);
  } catch {
    // 入らない（容量）：覚えないだけ
  }
  if (inApp) {
    downloadCrash();
    $("crashSaved").textContent = `落ちたときの記録を残しました（アプリのデータのフォルダの crash の中の ${crashFileName(lastCrash)}）。「作り直す道具を開く」から、全部が見える牌譜にできます。`;
  } else $("crashSaved").textContent = "落ちたときの記録を「記録を保存」で残せます（この PC にも最後の 1 つを覚えています）。「作り直す道具を開く」から、全部が見える牌譜にできます。";
}

function saveText(text: string, name: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/x-ndjson" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

function downloadCrash(): void {
  if (!lastCrash) return;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([`${JSON.stringify(lastCrash, null, 1)}\n`], { type: "application/json" }));
  a.download = crashFileName(lastCrash);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

/** 出どころ・使用許諾（タイトルの隅から）：中身は @mj/credits（配信のセッションの持ち物、ASSETS.md と同じ）。フィーバーを選んでいるか、その絵を読んだ後は、フィーバーの牌の絵の出どころも出す */
function openCredits(): void {
  $("creditList").replaceChildren(
    // 曲を選んでいて、その曲の打ち込みがある時だけ、曲の出どころも出す（打ち込みのない鍵は auto で鳴る）
    ...activeCredits({ bgm: "sampled", se: "sampled", fever: gameRules() === "fever-sanma" || feverSeen, piece: PIECES[audio.track()] ? audio.track() : null }).map((c) => {
      const li = document.createElement("li");
      li.dataset.id = c.id;
      const url = document.createElement("span");
      url.className = "url";
      url.textContent = c.url;
      li.append(creditText(c), url);
      return li;
    }),
  );
  $("credits").hidden = false;
  $("creditsClose").focus();
}
function closeCredits(): void {
  $("credits").hidden = true;
  $("titleCredits").focus();
}

/** 読み込み中（§9.23）：1 行ずつ、読み込み中・済み・読めなかった・消している */
function bootRow(item: BootItem, text: string, state: BootState): void {
  const li = $("bootItems").querySelector<HTMLElement>(`li[data-item="${item}"]`)!;
  li.dataset.state = state;
  li.querySelector(".state")!.textContent = text;
}
$("bootItems").replaceChildren(
  ...BOOT_ITEMS.map(({ item, label }) => {
    const li = document.createElement("li");
    li.dataset.item = item;
    li.dataset.state = "wait";
    const a = document.createElement("span");
    a.textContent = label;
    const b = document.createElement("span");
    b.className = "state";
    b.textContent = "読み込み中…";
    li.append(a, b);
    return li;
  }),
);

/** 録音（効果音・BGM）を読み終えるまで待つ（長くても limitMs。それより遅ければ、読み終えたときから鳴る） */
async function waitSounds(limitMs = 10_000): Promise<void> {
  const t0 = performance.now();
  for (;;) {
    const p = audio.get();
    const se = soundRow(sound.se ? sound.se.info : null, p.se.on);
    const bgm = soundRow(sound.bgm ? sound.bgm.info : null, p.bgm.on);
    bootRow("se", se.text, se.state);
    bootRow("bgm", bgm.text, bgm.state);
    if ((se.state !== "wait" && bgm.state !== "wait") || performance.now() - t0 > limitMs) return;
    await new Promise((r) => setTimeout(r, 100));
  }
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
    // 人数は牌譜の席の数（ルールの table.num_players と同じ）
    num_players: gs?.players?.length ?? 0,
    players: (gs?.players ?? []).map((p) => screenName(p.name)),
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

/** 描いた画面（手がかりの点・重ねる表示の矩形）と、全体の倍率 */
let painted: FixedScreen | null = null;
let scale = 1;

/** 枠だけで場所が決まる部品の矩形（fit で置いたもの。対局中のルールのパネルの場所を決めるのに使う） */
let fitRects: Record<string, Rect> = {};

/** 窓の大きさに合わせ、枠だけで場所が決まる部品（自動の設定・ルール・設定・退出・持ち時間）を置く */
function fit(): void {
  scale = fitScreen($("screen"));
  const anchors = fixedAnchors();
  const { rects } = placeOverlays(anchors, gameRows());
  fitRects = rects;
  AUTO.forEach((id, i) => placeAtRect($(id), rects[`auto-${i}`]!));
  // 右上の並び：表の「設定」「退出」の枠に、ルール・設定・退出の 3 つ（GAME_UI §9.27）
  // 字の下限で伸びた時は右の端から左へ（Q-対戦-6）。パネルの場所は伸びた並びの下から
  const top = topButtons(rects.settings!, rects.exit!, minFontPx(scale, window.devicePixelRatio));
  fitRects = { ...rects, settings: { ...top.rules, w: top.settings.x + top.settings.w - top.rules.x }, exit: top.exit };
  placeAtRect($("rulesBtn"), top.rules);
  placeAtRect($("settings"), top.settings);
  placeAtRect($("exit"), top.exit);
  placeAtRect($("clock"), rects.clock!);
  placeAtRect($("formTag"), rects["form-tag"]!);
  if (panelOpen) placePanel();
}

// ---- 対局中のルールのパネル（GAME_UI §9.27、GAME_RULES_EDIT §8 の S1-g、オーナー 2026-12-30） ----
// 卓の右の空きに出し、開いている間も対局は進む。空きが下限より狭い時は卓に重ね、1 人の対局は一時停止にし（幕は出す・メニューは出さない）、
// 友人戦は自分の番の選択肢が届いたら閉じる
let panelOpen = false;
/** パネルが重ねる形で一時停止にしたか（閉じたら続ける） */
let panelPaused = false;
/** 描いてある中身のルール（同じなら描き直さない） */
let panelFor = "";

/**
 * 今の窓の大きさでの、パネルの場所。卓の部品（席の札など）は描いた画面の矩形（3D では 3D の点から置いた所）、
 * 右上の並びと持ち時間は fit で置いた所
 */
const panelNow = (): PanelBox => {
  const own = { settings: fitRects.settings!, exit: fitRects.exit!, clock: fitRects.clock! };
  return panelBox({ ...(painted?.rects ?? fitRects), ...own }, screenFit(...windowSize()), windowSize());
};

/** パネルを置く。重ねる形になったら（1 人の対局は）止め、横に戻ったら、パネルが止めた分だけ続ける */
function placePanel(): void {
  const b = panelNow();
  const p = $("rulesPanel");
  Object.assign(p.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });
  p.toggleAttribute("data-over", b.over);
  if (b.over && !online && !paused) {
    pause(false);
    panelPaused = true;
  } else if (!b.over && panelPaused) {
    panelPaused = false;
    resume();
  }
}

/** パネルの中身：その対局のルール（エンジンの rules_edit_view と、基本の値の rules_edit_view を比べる）。フィーバー三麻は 1 行だけ */
async function fillPanel(): Promise<void> {
  if (!config) return;
  const spec = config.rules;
  const base = baseOf(spec);
  const edits = typeof spec === "object" && spec !== null ? (spec.edits ?? {}) : {};
  const key = JSON.stringify([base, edits]);
  if (key === panelFor) return;
  const body = $("rulesPanelBody");
  $("rulesPanelNote").textContent = "";
  // この対局の牌（GAME_TILES_UI §4、G3）：詳細設定のない基本（フィーバー三麻）でも出す
  const tiles = await client.tilesView(base, edits).catch(() => null);
  if (!config || JSON.stringify([baseOf(config.rules), edits]) !== key) return;
  const tilesSec = tiles ? tilesPanelSection(tiles.table_rows, tilesNow()) : null;
  if (!formOf(base)?.edit) {
    $("rulesPanelBase").textContent = `${RULES_JA[base]}（詳細設定はありません）`;
    body.replaceChildren(...(tilesSec ? [tilesSec] : []));
    $("rulesPanelExport").hidden = true;
    panelFor = key;
    return;
  }
  const [now, preset] = await Promise.all([client.rulesView(base, edits), client.rulesView(base, {})]);
  if (!now.view || !config || JSON.stringify([baseOf(config.rules), edits]) !== key) return;
  $("rulesPanelBase").textContent = now.view.title;
  renderRulesPanel(body, now.view, preset.view);
  // 「基本から変えた項目」の下に置く
  if (tilesSec) body.querySelector(":scope > .rp-changed")?.after(tilesSec);
  $("rulesPanelExport").hidden = false;
  panelFor = key;
}

async function openPanel(): Promise<void> {
  if (!config || panelOpen) return;
  panelOpen = true;
  $("rulesBtn").setAttribute("aria-expanded", "true");
  placePanel();
  await fillPanel();
  if (!panelOpen) return;
  $("rulesPanel").hidden = false;
  if (panelPaused) $("rulesPanelClose").focus();
}

function closePanel(): void {
  if (!panelOpen) return;
  panelOpen = false;
  $("rulesPanel").hidden = true;
  $("rulesBtn").setAttribute("aria-expanded", "false");
  if (panelPaused) {
    panelPaused = false;
    resume();
  }
}

/** 書き出す：その対局のルールの文字列を写す（GAME_RULES_EDIT §5 と同じ字） */
function exportPanel(): void {
  if (!config) return;
  const spec = config.rules;
  const edits = typeof spec === "object" && spec !== null ? (spec.edits ?? {}) : {};
  void client.rulesStringOut(baseOf(spec), edits).then(async (text) => {
    const note = (ok: boolean) => ($("rulesPanelNote").textContent = ok ? `写しました（${text.length} 字）` : `写せませんでした：${text}`);
    if (navigator.clipboard) await navigator.clipboard.writeText(text).then(() => note(true), () => note(false));
    else note(false);
  });
}

/**
 * 真ん中の通算（GAME_UI §10.2.22、オーナー 2026-12-26）：順位点（points.uma）が全部 0 のルールの友人戦だけ、卓の真ん中の点を
 * 「この部屋の同じ形の、終わった対局の点の合計（通算成績の total_score）＋ 今の対局の今の点」にする。数え方は通算成績の表と同じ
 * （人の席のメンバーごと。代わりが打った席も本人の行。AI の席は表にないので、今の対局の点だけ）。
 * 前の対局までの合計は、対局が終わる前に描くたびに取り直し、終わった後は止める（終わった後に届く成績には今の対局が入っているので、足すと二重になる）。
 * 結果の窓・対局の終わりの窓の点は、その対局のまま（ここは真ん中の板に渡す view だけを替える）
 */
let totalBase: number[] | null = null;
function totalsOn(): boolean {
  if (!online || !roomNow || !config) return false;
  const gs = lines.find((l) => l.type === "game_start") as { rules?: { points?: { uma?: number[] } } } | undefined;
  const uma = gs?.rules?.points?.uma;
  return Array.isArray(uma) && uma.length > 0 && uma.every((x) => x === 0);
}
/** 前の合計が分からなかった理由を、対局ごとに 1 度だけコンソールに残す（同じ理由を描くたびに出さない） */
let totalsWarned = "";
function totalsUnknown(why: string): null {
  if (totalsWarned !== why) {
    totalsWarned = why;
    console.warn(`真ん中の通算：前の合計が分からないので、この対局の点のまま出します（${why}）`);
  }
  return null;
}
/**
 * 前の対局までの合計（席ごと）。分からない時は null（字を出さずに、その対局の点のまま出す：字と中身が合わない形を作らない。2026-12-31 オーナー）。
 * 分からない時：今の対局のタブの鍵がまだない、今の一覧の局数の成績がまだ届いていない、同じルールの終わった対局が一覧にあるのにタブが見つからない
 * （画面とサーバーの鍵の食い違い。前は ?? 0 で黙って 0 にしていて、LAN の http で crypto.subtle がない画面で真ん中が対局の点だけになった）
 */
function totalsBase(): number[] | null {
  if (nowTab === null) return null;
  if (statsGot !== roomNow!.games.length) return null;
  const tab = statsNow.find((t) => t.key === nowTab);
  if (!tab) {
    const r = config!.rules;
    const spec = typeof r === "string" || r === undefined ? { base: r, edits: {} } : { base: r.base, edits: r.edits ?? {} };
    const same = roomNow!.games.some((g) => g.end === "finished" && JSON.stringify({ base: g.rules.base, edits: g.rules.edits ?? {} }) === JSON.stringify(spec));
    if (same) return totalsUnknown(`今の対局のタブ ${nowTab} が成績にない。成績のタブ：${statsNow.map((t) => t.key).join("・") || "なし"}`);
  }
  // タブがない（この形の終わった対局がまだない）・行がない（そのメンバーはこの形をまだ最後まで打っていない）時は、前の合計が本当に 0
  return roomNow!.seats.map((s) => (s.kind === "human" && s.member !== null ? (tab?.rows.find((r) => r.member === s.member)?.total_score ?? 0) : 0));
}
function withTotals(v: TableView): TableView {
  if (!totalsOn()) return v;
  if (!over) {
    // 今の対局のタブ（ルールの値の指紋の鍵：S1-h。持ち時間だけが違う対局は同じタブ）
    totalBase = totalsBase();
  }
  const base = totalBase;
  if (!base) return v;
  return { ...v, seats: v.seats.map((s) => ({ ...s, score: (base[s.seat] ?? 0) + s.score })) };
}
/** 真ん中の板に「通算」の字（局の名前・残りの下） */
function markTotals(host: HTMLElement): void {
  const mid = host.querySelector(".center-mid");
  if (mid && !mid.querySelector(".center-total")) mid.append(Object.assign(document.createElement("div"), { className: "center-remain center-total", textContent: "点は通算" }));
}

/** 結果の窓の下の行の字を「・」でつなぐ（どちらもなければ undefined：今までと同じ DOM） */
const joinNotes = (...xs: (string | undefined)[]): string | undefined => xs.filter((x) => x !== undefined).join("・") || undefined;

/**
 * 牌の設定の卓の自動ツモ（効果 6、T6 の 44f704f7。CUSTOM_TILES_PLAN §7）の和了の窓に出す説明：引いた牌（hora.drawn）と和了牌（pai）が違う時。
 * 牌の設定の卓では白ポッチのキー（pocchi.*）を読まず、フィーバーもないので、drawn が pai と違うのは効果 6 の牌の時だけ（LOG_FORMAT §4.7 の hora.drawn）
 */
function autoTsumoNote(v: TableView): string | undefined {
  const set = (lines[0] as { rules?: { tiles?: { set?: unknown[] } } } | undefined)?.rules?.tiles?.set;
  if (!set?.length) return undefined;
  const h = lines.find((l) => l.type === "hora" && l.kyoku_idx === v.kyoku_idx && l.event_idx === v.event_idx) as { pai: string; drawn?: string } | undefined;
  if (!h?.drawn || h.drawn === h.pai) return undefined;
  return `${tileLabelOf(h.drawn, { colors: true })}を引いて、${tileLabelOf(h.pai, { colors: true })}として自動でツモ和了（自動ツモの牌）`;
}

/** 画面に出す名前にした卓の状態 */
const named = (v: TableView): TableView => ({ ...v, seats: v.seats.map((s) => ({ ...s, name: screenName(s.name) })) });

/** 卓を描く。animate なら前の時点からの差で牌を動かす */
function draw(animate: boolean): void {
  const raw = states[shown];
  if (!raw || !config || tilesWait) return;
  const v = named(raw);
  const host = $("table");
  const before = animate && animOn ? captureRects(host) : null;
  const m = meta();
  // 結果の窓は、どのルールでも、局を進める側（オンラインはサーバー、1 人の対局は Worker）が窓を開けている間だけ出す（「次の局へ」はない。
  // 1 人の対局もオンラインと同じ窓・演出：GAME_FRIEND_FLOW §8 第4版）。窓のない 1 人の対局（テストの botdelay・winwait=0）だけは、
  // 天鳳三麻の局の結果を「閉じる」まで出す（局の間では止めない。フィーバーの局は今までどおり窓なし）
  const windows = !!online || !!pacing.win;
  const showResult = windows || hasFever(v) ? winAtNow(v) : !!v.result && !closedResult;
  const stage = show.before(v, showResult, animOn);
  const endNow = over && shown === states.length - 1 && !showResult && (windows || hasFever(v) || closedResult || !v.result);
  setup3d(v.seats.length);
  const paint = (h: HTMLElement, x: TableView, o: Parameters<typeof renderFixed>[2], rows: Parameters<typeof renderFixed>[3]) => {
    if (!gl3d) return renderFixed(h, x, o, rows);
    last3d = render3D(h, x, o, rows!, gl3d.gl, gl3d.canvas);
    return last3d;
  };
  const board = withTotals(v);
  painted = paint(
    host,
    board,
    {
      devMode: false,
      viewSeat: human(),
      meta: m,
      // 和了・流局のたびに、局を進める側が待っている間だけ出す。フィーバーの局の終わりは「局のまとめ」の窓（paintFeverNow）
      showResult,
      // 窓の演出（裏ドラ・アリス・点。共通の部品の ResultShow、時間割は @mj/table-model の式。GAME_FRIEND_FLOW §7.1）。「牌の動き」を切ると全部を最初から
      resultStage: stage,
      resultNote: joinNotes(online && showResult && win?.ok && win.pressed ? "ほかの人を待っています" : undefined, showResult ? autoTsumoNote(v) : undefined),
      // 祝儀（GAME_PROTOCOL §5.8 第30版、S1-h A1）：局の最後の窓は、同じ update の kyoku_end の卓の祝儀を出す（牌譜の再生と同じ endChips）。
      // 局の途中の和了の窓（フィーバーで局が続く・同時のロンの 1 人目）は、まだ kyoku_end が届いていないので出さない
      resultChips: showResult ? endChips(states, shown) : null,
      // 対局の終わり（最後の結果の窓が閉じた後）：③-5 の 1 つの画面（GAME_FRIEND_FLOW §4 第5版。オンラインも 1 人用も同じ形）。
      // 順位・点数・精算（牌譜の game_end のまま）に、フィーバーの局のまとめ（before）と通算成績の場所（after、オンラインだけ）を同じ窓に入れる。
      // 窓のない 1 人の対局（テストの botdelay）の天鳳三麻だけは、局の結果を「閉じる」まで出さない
      showGameEnd: endNow,
      gameEndParts: endNow ? endParts(v) : undefined,
      gameEndNote: endNow && online ? againNote() : undefined,
      // 段位はまだないので、どの席にも「段位 —」を出さない
      rankless: v.seats.map((_, i) => i),
      ankanDrawn: ankanDrawn(v),
      tsumogiriDim: "flash",
      scale,
      onCloseResult: () => {
        closedResult = true;
        draw(false);
      },
      // 結果の窓のボタン（render-2d の口、配信のセッションの 3e44c07。REPLAY_UI §3.6・§5.3）：OK（局の間の「次の局へ」もこれ）
      resultButtons: windows ? tableButtons() : undefined,
      // 対局の終わりのボタンは全部この窓に（GAME_UI §9.22、オーナーの決定 2026-12-14：前の手牌の上の段 #end はなくした）
      gameEndButtons: [
        ...(online
          ? againButtons()
          : [
              { label: "もう 1 局", id: "again", onClick: () => void startGame() },
              { label: "相手を選び直す", id: "rechoose", onClick: () => showSetup() },
            ]),
        { label: "牌譜を保存", id: "save", onClick: () => void saveLog() },
        { label: "牌譜再生で開く", id: "openReplay", onClick: () => void openReplay() },
        { label: "タイトルへ", id: "endTitle", onClick: () => void leave() },
      ],
    },
    hasFever(v) ? [...gameRows(), ...(gl3d ? rows3d(FEVER_ROWS_2D) : FEVER_ROWS_2D)] : gameRows(),
  );
  show.after(host);
  if (panelOpen) placePanel();
  if (board !== v) markTotals(host);
  paintFeverNow(v);
  if (before) {
    const prev = states[shown - 1];
    // 局が替わったら前の局との差では動かさない
    playCues(host, before, cuesBetween(prev && prev.kyoku_idx === v.kyoku_idx ? prev : null, v, { hidden: (x) => x !== human(), seed: hideSeed, use: useAt(v) }), { duration: MOVE_MS, scale });
  }
  flashes.apply(host, v);
  wireBand();
  document.body.dataset.event = String(v.event_idx);
  document.body.dataset.kyoku = String(v.kyoku_idx);
  $("round").textContent = roundName(v);
  window.__game?.onDraw?.(v);
}

// ---- フィーバー（GAME_UI §10.1.8・§10.1.9）：部品は fever/、欄はエンジンから来た卓の状態（GAME_PROTOCOL §5.7） ----
/** フィーバーの牌の絵を 1 度でも読んだか（出どころの表記に使う） */
let feverSeen = false;
/**
 * 卓の見せ方（北以外も抜くか・フィーバーの牌が山に入るか）：牌譜の 1 行目のルールを共通の useTableRules に渡し、tableKindNow だけを見る
 * （抜きの言葉・牌の絵・抜いた牌の 8 枚の欄と、それに合わせて動く箱）。
 * 選んだルールの名前（config.rules）を見るのは、対局の前だけ（その牌の絵を先に読む・窓の字）
 */
/** 最後の setKind の牌の絵の用意と、その後の描き直しが済むまで（テストが、描き直しの前後で画素を比べないように待つ） */
let tableTiles: Promise<void> = Promise.resolve();
/**
 * 牌の設定の卓の色の牌の絵を用意している間は、卓を描かない（C5：前は作り直しの前に描いた卓で、色の牌が絵のないまま一瞬出た）。
 * 用意が済むか落ちたら下の then・catch が描く。局の始めに 1 度だけ（setKind は対局の最初の update で呼ぶ）
 */
let tilesWait = false;

function setKind(rules: LogRules | null): void {
  // 卓の形はすぐに替わる。牌の絵は、始める前に読んであれば何もしない
  // 牌の設定の卓の色の牌（5pg・Nv など）は、一枚絵を作り直した後に絵になる（配信の cf25c641）。色の牌のある卓は、済むまで描かない
  tilesWait = colorTilesOf(rules).length > 0;
  const redraw = () => {
    tilesWait = false;
    if (config && states[shown]) draw(false);
  };
  tableTiles = useTableRules(rules)
    .then(redraw)
    .catch((e: unknown) => {
      console.warn("tiles", e);
      redraw();
    });
  const kind = tableKindNow();
  feverSeen ||= kind.feverTiles;
  fit();
  const b = $("autoNuki");
  // 北抜きのないルール（kita.mode = "none"。天鳳四麻）には、自動北抜きのボタンを出さない
  b.hidden = rules?.kita?.mode === "none";
  b.lastChild!.textContent = kind.nukiMany ? "自動抜き" : "自動北抜き";
  // 説明の文（GAME_UI §9.8）。抜きドラの牌を切れない卓（kita.discardable = false、フィーバー三麻）は、立直の後に引いた抜ける牌は
  // 抜くしかなく、エンジンが聞かずに抜く（選択肢が 1 つ）。その時は設定に関わらないことを書く。後ろのキーの字（（Shift+4））はそのまま
  const key = b.title.match(/（[^（）]*）$/)?.[0] ?? "";
  const forced = rules?.kita?.discardable === false;
  b.title = `${forced ? "抜ける牌を引くたびに 1 枚ずつ抜く。立直の後は、この設定に関わらず必ず自動で抜く" : `${kind.nukiMany ? "牌" : "北"}を抜けるたびに 1 枚ずつ抜く。嶺上牌で引いた${kind.nukiMany ? "牌" : "北"}も抜く（和了・九種九牌もできるときは聞く）`}${key}`;
}
/** フィーバーのある卓（局のまとめ・帯・札の印を出すか）：卓の状態の欄の有無（GAME_UI §10.1.6）。tableKind の 2 つとは別の問い */
const hasFever = (v: TableView) => v.horas_in_kyoku !== undefined;
// ---- 和了のたびの結果の窓（GAME_UI §10.1.11、GAME_PROTOCOL §5.8） ----
/**
 * 局を進める側が開けている窓（win_wait のまま）：残りの秒数（オンラインだけ）・OK を付けるか・演出が終わったか（1 人の対局だけ）・自分が押したか。
 * 開けていなければ null。画面では数えない
 */
let win: { kyoku_idx: number; event_idx: number; left: number | null; pressed: boolean; ok: boolean; open: boolean } | null = null;
/** 窓の演出の進み（共通の部品。同じ窓なら描き直しても続く） */
const show = new ResultShow();
/** 描く時点が、今待っている和了か（＝窓を出すか） */
const winAtNow = (v: TableView) => win !== null && v.kyoku_idx === win.kyoku_idx && v.event_idx === win.event_idx;
/** OK を押せるか：オンラインは演出の後（サーバーが残りの秒を送り始めてから）、1 人の対局は演出の後（Worker の open） */
const canPress = (w: NonNullable<typeof win>) => w.ok && !w.pressed && (online ? w.left !== null : w.open);

/**
 * 窓の知らせ（GAME_PROTOCOL §5.8・§5.9）：演出の間は OK を押せない。オンラインはその後サーバーの数えを字に出し、OK のある窓は 0 で自分から押す。
 * 1 人の対局は数えを出さず、open で押せるようになる。閉じたことは次の update で分かる（窓の行より後を描けば窓は出ない）
 */
function onTableWait(m: Extract<GameMessage, { type: "win_wait" }>): void {
  winWaits.push(m);
  const cur = states[shown];
  const same = win !== null && win.kyoku_idx === m.kyoku_idx && win.event_idx === m.event_idx;
  win = { kyoku_idx: m.kyoku_idx, event_idx: m.event_idx, left: m.left, pressed: same && win!.pressed, ok: m.ok, open: m.open === true || (same && win!.open) };
  const b = document.getElementById("winOk") as HTMLButtonElement | null;
  if (same && b) {
    if (!win.pressed) [b.textContent, b.disabled] = [m.left === null ? "OK" : `OK（${m.left}）`, !canPress(win)];
  } else if (cur && winAtNow(cur)) draw(false);
  if (online && m.ok && m.left === 0 && !win.pressed) pressWin();
}

/** 窓のボタン：OK のない窓（オンラインだけ）は無し。OK は演出の間は押せず、押した後はオンラインなら「待っています」 */
const tableButtons = () =>
  !win?.ok
    ? []
    : [win.pressed ? { label: online ? "待っています" : "OK", id: "winOk", disabled: true, onClick: () => {} } : { label: "OK", id: "winOk", count: win.left ?? undefined, disabled: !canPress(win), onClick: pressWin }];

// ---- ③-5 終わりの画面の「もう 1 ゲーム！」と「待機場所に戻る」（オンラインだけ。GAME_FRIEND_FLOW ③-5、GAME_PROTOCOL §5.9） ----
/** 残りの秒（サーバーの again_wait のまま。届く前は null）・押したか・そろわなかったわけ。画面では数えない */
let again: { left: number | null; pressed: boolean; off: "left" | "standin" | "timeout" | null } = { left: null, pressed: false, off: null };
/** 「もう 1 ゲーム！」を押せるか：数えが届いていて、0 でなく、そろわないと決まっていない */
const canAgain = () => !again.pressed && again.off === null && again.left !== null && again.left > 0;
/** 数えを出すか（押した後も 0 まで出す。そろわないと決まったら出さない） */
const againCount = () => (again.off === null && again.left !== null && again.left > 0 ? again.left : undefined);
/** ボタンの列の左の字（共通の部品の gameEndNote）：押した後は「ほかの人を待っています」、そろわなかったら「そろいませんでした」 */
const againNote = () => (again.off !== null ? "そろいませんでした" : again.pressed ? "ほかの人を待っています" : undefined);
const againButtons = () => [
  { label: "もう 1 ゲーム！", id: "onAgain", count: againCount(), disabled: !canAgain(), onClick: pressAgain },
  { label: "待機場所に戻る", id: "toLobby", onClick: () => backToLobby() },
];
/** 届いた数えを、描き直さずにボタンの字に出す（字を替えるのは外から、ボタンの id で：GAME_FRIEND_FLOW §7.1） */
function showAgain(): void {
  const b = document.getElementById("onAgain") as HTMLButtonElement | null;
  if (!b) return;
  const n = againCount();
  [b.textContent, b.disabled] = [n === undefined ? "もう 1 ゲーム！" : `もう 1 ゲーム！（${n}）`, !canAgain()];
}
function pressAgain(): void {
  if (!canAgain()) return;
  again.pressed = true;
  online?.again();
  // 字（gameEndNote）が替わるので描き直す（終わりの窓に演出はない）
  draw(false);
}

/**
 * 終わりの画面に入れる要素（共通の部品の gameEndParts）。同じ対局の間は同じ要素を使い回す（描くたびに窓は作り直されるが、
 * 要素は新しい窓へ移る：通算成績のタブの選んだ状態などを要素の側に持つ。配信の注意 2）。入れるものがなければ undefined（今の窓のまま）
 */
let endCache: { key: string; parts: GameEndParts | undefined } | null = null;
function endParts(v: TableView): GameEndParts | undefined {
  const key = `${meta().game_id}:${lines.length}`;
  if (endCache?.key === key) return endCache.parts;
  const summary = hasFever(v) ? feverSummary(v) : null;
  const before = summary ? [summary] : [];
  const after = online ? [statsPlace()] : [];
  const parts = before.length || after.length ? { before, after } : undefined;
  endCache = { key, parts };
  return parts;
}
/** フィーバーの局のまとめ（和了の一覧・レーキ・点の動き）。局の終わりの時点の欄から作る（欄が読めなければ null） */
function feverSummary(v: TableView): HTMLElement | null {
  const end = [...states].reverse().find((x) => x.kyoku_idx === v.kyoku_idx && x.event_type === "kyoku_end") ?? v;
  const table = readFever(end) ?? readFever(v);
  if (!table) return null;
  const gs = lines.find((l) => l.type === "game_start");
  const start = lines.find((l) => l.type === "kyoku_start" && Number(l.kyoku_idx) === v.kyoku_idx) as { scores?: number[] } | undefined;
  return summaryEl(
    { table, names: end.seats.map((x) => screenName(x.name)), scoring: readScoring(gs?.rules), reaches: feverReachesOf(lines, end.kyoku_idx, end.event_idx) },
    { start: start?.scores ?? [], end: end.seats.map((x) => x.score), draw: end.result?.ryukyoku ?? [...states].reverse().find((x) => x.kyoku_idx === v.kyoku_idx && x.result)?.result?.ryukyoku ?? null },
  );
}
/** ③-5 の通算成績（今の対局のルールと形のタブだけ。中身は届いた stats から。届いたら同じ要素を描き直す） */
function statsPlace(): HTMLElement {
  const box = document.createElement("section");
  box.className = "end-stats";
  box.id = "endStats";
  box.dataset.part = "end-stats";
  const view = Object.assign(document.createElement("div"), { className: "stats-view" });
  box.append(Object.assign(document.createElement("h3"), { textContent: "通算成績" }), view);
  paintStats(view, statsNow, nowTab);
  return box;
}

/**
 * 今の対局のタブの鍵（③-5 は今の対局のタブだけを出す）。サーバーと同じ stats-key.ts の tabKey で、今の対局のルールの全部の値から作る（S1-h）。
 * 作れなければ null（③-5 は「まだ最後まで打った対局はありません」）
 */
let nowTab: string | null = null;
async function setNowTab(rules: RulesSpec): Promise<void> {
  nowTab = null;
  const spec = typeof rules === "string" ? { base: rules, edits: {} } : { base: rules.base, edits: rules.edits ?? {} };
  try {
    const { full } = await client.rulesView(spec.base, spec.edits);
    nowTab = await tabKey(spec.base, full);
  } catch {
    // rules_full が断るルール（フィーバー三麻に変えた値。ふつうは来ない）はサーバーと同じ鍵（stats-key.ts の plainTabKey）
    nowTab = plainTabKey(spec.base);
  }
  // 鍵が分かる前に描いた真ん中の通算（withTotals）を描き直す
  if (config && states[shown]) draw(false);
}

/** 成績のタブのルールの窓の中身（名前の短い字・違いの一覧に使う）。鍵ごとに 1 回だけ読む。読めたら描き直す */
const tabViews = new Map<string, { view: RulesView | null; preset: RulesView | null } | "loading">();
function tabView(t: StatsTab, redraw: () => void): { view: RulesView | null; preset: RulesView | null } | null {
  const got = tabViews.get(t.key);
  if (got === "loading") return null;
  if (got) return got;
  tabViews.set(t.key, "loading");
  // 詳細設定のない基本（フィーバー三麻）は変えた値を窓に読ませない（局を進める側が断り、その誤りが画面に出るため。基本のままのタブなので違いの一覧も要らない）
  const plain = formOf(t.rules.base)?.edit === false && Object.keys(t.rules.edits).length > 0;
  void Promise.all([plain ? Promise.resolve(null) : client.rulesView(t.rules.base, t.rules.edits).catch(() => null), client.rulesView(t.rules.base, {}).catch(() => null)]).then(([now, preset]) => {
    tabViews.set(t.key, { view: now?.view ?? null, preset: preset?.view ?? null });
    redraw();
  });
  return null;
}

/** 基本のままのルール（長さ・持ち時間・牌譜の公開範囲のほかを変えていない）か。このタブは今の名前（「天鳳三麻・半荘」）のまま（S1-h の B1） */
const presetOnly = (t: StatsTab): boolean => Object.keys(t.rules.edits).every((k) => k === "table.length" || k.startsWith("time.") || k.startsWith("log_visibility."));
/** ①〜⑳（その先は (21)…） */
const circled = (n: number): string => (n >= 1 && n <= 20 ? String.fromCodePoint(0x2460 + n - 1) : `(${n})`);

/**
 * タブの名前（GAME_RULES_EDIT §6.1、S1-h の B1）：基本のままのルールは今の名前（「天鳳三麻・半荘」）。基本から変えたルールは、基本の短い名前
 * （出し方の表の tab：「3麻」「4麻」）に、部屋の中で初めて打った順の番号（「3麻①」）。tabs はサーバーの順（初めて打った順）のまま渡す
 */
function tabName(t: StatsTab, tabs: readonly StatsTab[], short: string | null): string {
  if (presetOnly(t)) return formText({ rules: t.rules.base, length: t.length });
  const same = tabs.filter((x) => x.rules.base === t.rules.base && !presetOnly(x));
  return `${short ?? RULES_JA[t.rules.base]}${circled(same.indexOf(t) + 1)}`;
}

/**
 * タブの見出しの下の、基本から変えた項目の一覧（S1-h の D1）：「項目の名前：値」。値の言葉は対局中のパネル（S1-g）と同じ短い言葉で、
 * マウスを乗せると長い文。持ち時間・牌譜の公開範囲はタブを分けないので出さない
 */
function tabDiff(v: { view: RulesView | null; preset: RulesView | null }): HTMLElement | null {
  if (!v.view) return null;
  const items = changedItems(v.view, v.preset).filter((it) => !it.key.startsWith("time.") && !it.key.startsWith("log_visibility."));
  if (items.length === 0) return null;
  const list = Object.assign(document.createElement("ul"), { className: "stats-diff" });
  for (const it of items) {
    const li = document.createElement("li");
    li.dataset.key = it.key;
    const w = panelShort(v.view, it);
    const value = Object.assign(document.createElement("span"), { textContent: w.text });
    if (w.long !== null) value.title = w.long;
    li.append(`${it.title}：`, value);
    list.append(li);
  }
  return list;
}

/**
 * 通算成績のタブと表を描く（② と ③-5 で同じもの。GAME_FRIEND_FLOW §5）。only があれば、そのタブだけ（打っていなくても出す）。
 * 選んだタブは要素の data-tab に持つ（描き直しても、届き直しても替わらない）。名前はほかの人が決めた字なので textContent で入れる
 */
function paintStats(view: HTMLElement, tabs: StatsTab[], only?: string | null): void {
  const key = (t: StatsTab) => t.key;
  // ③-5（only）：今の対局のタブだけ。まだなければ空（鍵が作れない時も）
  const shown = only === undefined ? tabs : tabs.filter((t) => t.key === only);
  const chosen = shown.find((t) => key(t) === view.dataset.tab) ?? shown[0];
  view.dataset.tab = chosen ? key(chosen) : "";
  const redraw = () => paintStats(view, tabs, only);
  const bar = Object.assign(document.createElement("div"), { className: "stats-tabs" });
  bar.setAttribute("role", "tablist");
  for (const t of shown) {
    const b = Object.assign(document.createElement("button"), { type: "button", textContent: tabName(t, tabs, (tabView(t, redraw) as { view: RulesView | null } | null)?.view?.tab ?? null) });
    b.dataset.tab = key(t);
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", String(t === chosen));
    b.onclick = () => {
      view.dataset.tab = key(t);
      paintStats(view, tabs, only);
    };
    bar.append(b);
  }
  const parts: HTMLElement[] = [bar];
  const seen = chosen && !presetOnly(chosen) ? tabView(chosen, redraw) : null;
  const diff = seen ? tabDiff(seen) : null;
  if (diff) parts.push(diff);
  if (!chosen?.rows.length) parts.push(Object.assign(document.createElement("p"), { className: "stats-note", textContent: "まだ最後まで打った対局はありません" }));
  else {
    const table = Object.assign(document.createElement("table"), { className: "stats-table" });
    const head = table.createTHead().insertRow();
    // 着順の列は席の数だけ（三麻 3・四麻 4。成績の行の ranks の長さ）
    const places = chosen.rows[0]!.ranks.map((_, i) => `${i + 1} 位`);
    // 祝儀の列は祝儀のあるタブだけ（枚数。点に直した値は出さない：GAME_RULES_EDIT §6.2、PLAN §7）。分からない人は「—」
    for (const h of ["名前", "対局", ...places, "平均着順", "平均点", "通算", ...(chosen.chips ? ["祝儀"] : []), "代わり"]) head.append(Object.assign(document.createElement("th"), { textContent: h }));
    const body = table.createTBody();
    for (const r of chosen.rows) {
      const tr = body.insertRow();
      tr.dataset.member = String(r.member);
      if (r.member === online?.member) tr.className = "me";
      const chips = chosen.chips ? [r.chips_total === null ? "—" : String(r.chips_total)] : [];
      for (const v of [r.name, String(r.games), ...r.ranks.map(String), r.mean_rank.toFixed(2), Number.isInteger(r.mean_score) ? String(r.mean_score) : r.mean_score.toFixed(1), String(r.total_score), ...chips, String(r.standin_games)]) tr.insertCell().textContent = v;
    }
    parts.push(table);
  }
  view.replaceChildren(...parts);
}
/**
 * 「待機場所に戻る」：押せる 10 秒の間なら、サーバーがほかの人にそろわないと知らせる。この画面は卓を閉じて ② に替える（部屋のつながりは残す）
 */
function backToLobby(): void {
  const c = online;
  if (!c) return;
  c.toLobby();
  reset();
  config = null;
  painted = null;
  last3d = null;
  $("table").replaceChildren();
  showActions([]);
  showTitle();
  if (roomNow) showRoom(roomNow);
  $("lobby").hidden = false;
  $("lobbyCopy").focus();
}

/** OK：1 人ならすぐ進む。オンラインでは全員が押すか時間が過ぎるまで、窓のまま待つ（ほかの人が押したかは分からない） */
function pressWin(): void {
  if (!win || paused || !canPress(win)) return;
  win.pressed = true;
  const { kyoku_idx, event_idx } = win;
  draw(false);
  link().winOk({ kyoku_idx, event_idx });
}

/** 今の時点の帯・札の印・知らせ・局のまとめを、卓の上に重ねる */
function paintFeverNow(v: TableView): void {
  const table: FeverTable | null = hasFever(v) ? readFever(v) : null;
  if (!table || !painted) return void $("table").querySelector(":scope > .fv-layer")?.remove();
  const gs = lines.find((l) => l.type === "game_start");
  const start = lines.find((l) => l.type === "kyoku_start" && Number(l.kyoku_idx) === v.kyoku_idx) as { scores?: number[] } | undefined;
  const ended = v.event_type === "kyoku_end";
  paintFever($("table"), painted.rects, {
    table,
    names: v.seats.map((s) => s.name),
    scoring: readScoring(gs?.rules),
    posOf: (s) => seatPosOf(s, human(), v.seats.length),
    notices: ended ? 0 : 3,
    reaches: feverReachesOf(lines, v.kyoku_idx, v.event_idx),
    scale,
    // 局のまとめは別の窓にしない：終わりの画面（③-5）の中に入れる（endParts）
    summary: null,
  });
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

/** 最後に届いた update が「和了・流局、kyoku_end」で終わった（祝儀のあるルールの局の最後の窓の切り方、GAME_PROTOCOL §5.8 第30版） */
let endHeld = false;

/** 窓の時点から、まだ最後の kyoku_end へ進めない（窓を開ける側があって、窓の update が和了・流局のすぐ後の kyoku_end で終わった。
 * 窓を閉じた後の update が kyoku_end〔と game_end〕だけの時は止めない：祝儀のないルール・対局の終わり） */
const holdsEnd = (cur: TableView | undefined, next: TableView): boolean =>
  endHeld && (!!online || !!pacing.win) && next === states[states.length - 1] && next.event_type === "kyoku_end" && !!cur && cur.kyoku_idx === next.kyoku_idx && (cur.event_type === "hora" || cur.event_type === "ryukyoku");

/** 受け取った時点を 1 つずつ描き、描き終わったら操作を出す */
async function drain(): Promise<void> {
  if (drawing) return;
  drawing = true;
  try {
    while (shown < states.length - 1) {
      // 局の間でも止めない（結果の窓は局を進める側が開けて閉じる。1 人の対局も：GAME_FRIEND_FLOW §8 第4版）
      const cur = states[shown];
      const next = states[shown + 1]!;
      if (cur && next.kyoku_idx !== cur.kyoku_idx) closedResult = false;
      // 祝儀のあるルールの局の最後の窓（GAME_PROTOCOL §5.8 第30版）：kyoku_end は窓の祝儀のために先に届くだけ。窓は和了・流局の時点に
      // 出したまま、次の update が来るまで kyoku_end の時点へ進めない（窓が閉じたことは次の update で分かる）
      if (holdsEnd(cur, next)) break;
      shown++;
      flashFor(states[shown]!);
      // 効果音と BGM の合図（配信と同じ受け口 soundsBetween：打牌・鳴き・立直・抜き・和了・流局）
      if (shown > 0) sound.event(states[shown - 1]!, states[shown]!);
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

/** 行動に付ける、判断の番号と画面の側の時間（描いてから押すまで・選ぶモードの時間。§9.18） */
function replyMeta(by: "human" | "auto") {
  const now = performance.now();
  const drawn = shownFor === decision;
  // 選択肢があるときだけ呼ぶので、判断の番号はある
  return { decision: decision!, screen_ms: drawn ? Math.round((now - shownT) * 10) / 10 : 0, mode_ms: Math.round(modeMs * 10) / 10, by };
}

/** 行動を送る（送った後は、次の update まで操作を消す） */
function send(action: string, by: "human" | "auto" = "human"): void {
  if (!choices || !choices.includes(action)) return;
  sent.push(action);
  if (decision !== null) replies.push({ d: decision, a: action });
  choices = null;
  endPick();
  link().act(action, replyMeta(by));
  showControls();
  wireBand();
}

/** まとめて抜く（全抜きか、選んだ牌）。1 枚なら普通の行動として送る。続けて抜くか・止めるかは局を進める側が決める */
function sendNuki(tiles: "all" | string[]): void {
  if (!choices) return;
  if (tiles !== "all" && tiles.length === 1) return send(tiles[0]!);
  sent.push(tiles === "all" ? "nuki:all" : `nuki:${tiles.join("+")}`);
  if (decision !== null) replies.push({ d: decision, nuki: tiles === "all" ? "all" : [...tiles] });
  choices = null;
  endPick();
  link().nuki(tiles, replyMeta("human"));
  showControls();
  wireBand();
}

/** 「全抜き」のボタン（抜ける牌が 2 枚以上のときだけ） */
const nukiAllButton = (): HTMLButtonElement[] => {
  if (nukiAll < 2) return [];
  const b = button("全抜き", () => sendNuki("all"), { kind: "nukiAll", nuki: "all" });
  const what = tableKindNow().nukiMany ? "牌" : "北";
  b.title = `抜ける${what}を全部（${nukiAll} 枚）続けて抜く。途中で引いた${what}は抜かない`;
  return [b];
};

function endPick(): void {
  if (modeSince !== null) modeMs += performance.now() - modeSince;
  modeSince = null;
  mode = null;
  picked = [];
}

/** 選ぶモードに入る（いた時間を数える） */
function enterMode(m: PickMode): void {
  mode = m;
  picked = [];
  modeSince = performance.now();
}

/** 持ち時間の表示（§9.16）：字だけを書き換える（卓は描き直さない） */
function onClock(m: Extract<GameMessage, { type: "clock" }>): void {
  if (m.timed_out && m.decision !== null && !replies.some((r) => r.d === m.decision && "timeout" in r)) replies.push({ d: m.decision, timeout: true });
  reserveFull = Math.max(reserveFull, m.reserve);
  const f = (x: number) => `${Math.floor(x / 10)}.${x % 10}`;
  const own = m.decision !== null && m.move !== null;
  const e = $("clock");
  e.hidden = false;
  e.querySelector(".t")!.textContent = own ? `${f(m.move!)} +${f(m.reserve)}` : `+${f(m.reserve)}`;
  e.dataset.state = !own ? "others" : m.move === 0 ? "reserve" : "own";
  e.querySelector<HTMLElement>(".bar")!.style.width = `${reserveFull > 0 ? (100 * m.reserve) / reserveFull : 0}%`;
}

/** 描いてある自分の手牌（区画の順。最後がツモ牌） */
const slots = () => [...$("table").querySelectorAll<HTMLElement>(".slot[data-action]")];
function handTiles(): HandTile[] {
  return slots().map((s) => {
    const [, tile, flag] = s.dataset.action!.split(":");
    return { key: s.querySelector<HTMLElement>("[data-key]")!.dataset.key!, tile: tile!, drawn: flag === "tsumogiri" };
  });
}

/** 手牌を押せるようにする：ふだんは打牌、選ぶモードでは選べる牌だけ。牌の印（明るい・暗い・選んだ・鳴かれる牌）も付ける */
function wireBand(): void {
  const marks: TileStates = {};
  // 局の間（「次の局へ」を待っている間）は、次の局の選択肢が来ていても押させない
  const turn = !!choices && !drawing;
  document.body.dataset.turn = turn ? "1" : "0";
  const hand = handTiles();
  const routes = turn && mode ? routesOf(choices!, mode, feverMarks) : [];
  const can = pickable(routes, hand, picked, !!mode && multiPick(mode));
  // 応答（鳴く・スキップ）を聞かれているだけのときは、手牌を暗くしない
  const choosing = turn && (mode !== null || choices!.some((c) => c.startsWith("dahai:")));
  slots().forEach((slot, i) => {
    const key = hand[i]!.key;
    const act = slot.dataset.action!;
    const on = turn && (mode ? can.has(key) || picked.includes(key) : choices!.includes(act));
    slot.dataset.enabled = on ? "1" : "0";
    slot.onclick = !on ? null : mode ? () => pick(key) : () => send(act);
    // 押せる牌は下の線が光り、押せない牌は暗い（見せ方は render-2d の states）
    if (choosing) marks[key] = picked.includes(key) ? "selected" : on ? "selectable" : "dimmed";
  });
  const v = states[shown];
  const pai = v && lines.find((l) => Number(l.kyoku_idx) === v.kyoku_idx && Number(l.event_idx) === v.event_idx)?.pai;
  // 鳴かれる牌の印は、人に選択肢があるときだけ（§9.3）
  const called = turn && v && choices!.includes("pass") ? calledKey(v, human(), String(pai)) : null;
  if (called) marks[called] = "callable";
  applyStates($("table"), marks);
  // キーの印は押せる牌の上だけ
  const live = turn ? slots().filter((s) => s.dataset.enabled === "1") : [];
  if (!live.some((s) => keyOf(s) === cursor)) cursor = null;
  for (const s of slots()) s.toggleAttribute("data-cursor", keyOf(s) === cursor);
}

const keyOf = (slot: HTMLElement) => slot.querySelector<HTMLElement>("[data-key]")!.dataset.key!;

/** ボタンの種類 → キーの行動（ボタンの隅に出すキーと、押したキーからボタンを探すのに使う。§9.9） */
const KIND_ACTION: Record<string, KeyAction> = { tsumo: "win", ron: "win", reach: "reach", feverReach: "feverReach", doubleReach: "doubleReach", kyushu: "kyushu", kan: "kan", pon: "pon", chi: "chi", nuki: "nuki", nukiAll: "nukiAll", pass: "pass" };
/** キーの行動 → ボタンの種類（前にあるものから押す） */
const ACTION_KINDS: Partial<Record<KeyAction, string[]>> = { win: ["tsumo", "ron"], reach: ["reach"], feverReach: ["feverReach"], doubleReach: ["doubleReach"], pon: ["pon"], kan: ["kan"], chi: ["chi"], nuki: ["nuki"], nukiAll: ["nukiAll"], kyushu: ["kyushu"], pass: ["pass"] };
const label = (a: KeyAction, short = true) => keyLabel(keys[a], short, layoutMap);

/** 開いている窓（上にあるものから） */
const WINDOWS = ["crash", "closeAsk", "leave", "prefs", "credits", "rulesNotice", "rulesEdit", "setup", "online", "lobby", "startCheck", "relink", "menu"] as const;
const openWindow = () => WINDOWS.find((id) => !$(id).hidden) ?? null;

/** ↑↓ で、窓・タイトルの中のボタンの間を動く（Enter は押しているボタンがそのまま受ける） */
function moveFocus(box: HTMLElement, by: 1 | -1): void {
  const bs = [...box.querySelectorAll<HTMLButtonElement>("button")].filter((b) => !b.hidden && !b.disabled && b.offsetParent !== null);
  if (bs.length === 0) return;
  const i = bs.indexOf(document.activeElement as HTMLButtonElement);
  bs[i < 0 ? (by > 0 ? 0 : bs.length - 1) : (i + by + bs.length) % bs.length]!.focus();
}

/** Esc：上から順に 1 つだけ閉じる（設定の窓 → 確かめの窓 → 一時停止を解く → 選ぶモードのキャンセル → 一時停止） */
function escape(): void {
  const w = openWindow();
  // 落ちたときの窓は「タイトルへ」でだけ閉じる
  if (w === "crash") return;
  if (w === "credits") return closeCredits();
  if (w === "prefs") return closePrefs();
  if (w === "closeAsk") return void ($("closeAsk").hidden = true);
  if (w === "rulesNotice") return $("rulesNoticeOk").click();
  if (w === "rulesEdit") return $("rulesClose").click();
  if (w === "leave") return $("stay").click();
  if (w === "setup" || w === "online" || w === "lobby" || w === "startCheck" || w === "relink") return;
  // ルールのパネル（一時停止のメニューが出ていない時）
  if (panelOpen && $("menu").hidden) return closePanel();
  if (paused) return resume();
  if (mode) return void $("controls").querySelector<HTMLButtonElement>("button[data-cancel]")?.click();
  // オンラインの対局は止められない（ほかの人を待たせる）：設定の窓だけ開く
  if (config && $("title").hidden) online ? openPrefs() : pause();
}

/**
 * キーボード（§9.9・§9.21）：行動ごとのキー（設定の窓で変えられる。既定は §9.9 の表）。位置（code）で見るので、日本語入力がオンでも効く。
 * 変換の途中（isComposing）・文字の入力欄にいる間は受けない（Esc だけは受ける）。押しっぱなしの繰り返しは受けない。
 * 人の番でないときに押したキーは捨てる（ためない）。自動の設定と Esc はいつでも。一時停止の間は Esc と窓の中の移動だけ
 */
function onKey(e: KeyboardEvent): void {
  if (e.isComposing || listening) return;
  const handled = () => e.preventDefault();
  if (e.code === "Escape" && !e.repeat) {
    escape();
    return handled();
  }
  const t = e.target as HTMLElement | null;
  const typing = !!t && (t.tagName === "SELECT" || t.tagName === "TEXTAREA" || (t.tagName === "INPUT" && (t as HTMLInputElement).type !== "range"));
  if (typing || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
  const w = openWindow();
  // タイトルの ↑↓ は真ん中の並びだけ（隅の「出どころ・使用許諾」はマウスか Tab で）
  const box = w ? $(w) : !$("title").hidden ? $("title").querySelector<HTMLElement>(".menu") : null;
  if (box) {
    if (e.code === "ArrowDown" || e.code === "ArrowUp") {
      moveFocus(box, e.code === "ArrowDown" ? 1 : -1);
      return handled();
    }
    return;
  }
  if (paused) return;
  const a = actionOf(keys, e);
  if (a === null) return;
  if (a.startsWith("auto")) {
    $(AUTO[Number(a.slice(4)) - 1]!).click();
    return handled();
  }
  // 結果の窓：決定のキーで OK（局の間の「次の局へ」と同じキー）
  if (a === "decide" && win !== null) {
    $("table").querySelector<HTMLButtonElement>("#winOk")?.click();
    return handled();
  }
  const turn = !!choices && !drawing;
  if (!turn) return;
  const btn = (kind: string) => $("controls").querySelector<HTMLButtonElement>(`button[data-kind="${kind}"]:not([data-over])`);
  const kinds = ACTION_KINDS[a];
  if (kinds) {
    kinds.map(btn).find((b) => b)?.click();
    return handled();
  }
  const live = slots().filter((s) => s.dataset.enabled === "1");
  const at = live.findIndex((s) => keyOf(s) === cursor);
  if (a === "left" || a === "right") {
    if (live.length === 0) return handled();
    // 初めはツモ牌（右端）から
    const i = at < 0 ? live.length - 1 : Math.min(live.length - 1, Math.max(0, at + (a === "left" ? -1 : 1)));
    cursor = keyOf(live[i]!);
    wireBand();
    return handled();
  }
  const here = at < 0 ? null : live[at]!;
  if (a === "pick" && mode === "nuki") {
    here?.click();
    return handled();
  }
  if (a === "decide") {
    // 抜きのモード：選んだ牌を抜く（選んでいなければ、印の牌を選ぶ）。ほかは印の牌を切る・選ぶ
    const over = mode === "nuki" ? $("controls").querySelector<HTMLButtonElement>("button[data-over]") : null;
    (over ?? here)?.click();
    return handled();
  }
}

/** 選ぶモードで牌を押した：選ぶ・外す。組が選択肢と合ったら送る（抜きは「抜き」を押すまで待つ） */
function pick(key: string): void {
  if (!choices || !mode) return;
  const routes = routesOf(choices, mode, feverMarks);
  const hand = handTiles();
  picked = toggle(routes, hand, picked, key, multiPick(mode));
  const a = matched(routes, hand, picked);
  if (a && sendsAtOnce(mode)) send(a);
  else showControls();
}

/** アクションの段に、ボタンを右づめで置く（左から順に渡す）。案内の文は段の空いた所 */
function showActions(buttons: HTMLButtonElement[], hint = ""): void {
  for (const b of buttons) {
    const act = KIND_ACTION[b.dataset.kind ?? ""];
    const k = b.dataset.cancel ? "Esc" : b.dataset.over ? label("decide") : act ? label(act) : undefined;
    if (k) b.dataset.key = k;
  }
  const bar = $("controls");
  bar.replaceChildren(...buttons);
  $("hint").textContent = hint;
  const { buttons: rects, rest } = actionRects(painted?.anchors ?? fixedAnchors(), buttons.map((b) => b.dataset.kind ?? ""));
  buttons.forEach((b, i) => placeAtRect(b, rects[i]!));
  placeAtRect($("hint"), rest);
}

const button = (label: string, onclick: () => void, data: Record<string, string> = {}): HTMLButtonElement => {
  const b = Object.assign(document.createElement("button"), { textContent: label, onclick });
  Object.assign(b.dataset, data);
  return b;
};

function showControls(): void {
  if (over) {
    status("終局");
    showActions([]);
    wireBand();
    return;
  }
  if (!choices || drawing || autoTook) {
    status(choices ? "" : "相手の番");
    showActions([]);
    wireBand();
    return;
  }
  // 選択肢を描いた：持ち時間はこの時から（1 つの判断に 1 回だけ）
  if (decision !== null && shownFor !== decision) {
    shownFor = decision;
    shownT = performance.now();
    link().shown(decision);
  }
  status(nukiStopped ? "全抜きを止めました" : "あなたの番");
  if (mode) showPicking(mode);
  else {
    const buttons = actionButtons(choices, feverMarks).map((b) => {
        const onclick = b.action
          ? () => send(b.action!)
          : () => {
              enterMode(b.mode!);
              showControls();
            };
        const e = button(b.label, onclick, { kind: b.kind, ...(b.action ? { action: b.action } : { mode: b.mode! }) });
        e.title = b.title;
        // 長い名前は決めた所でだけ折り返す（字の中身は変えない）
        if (b.lines) (e.replaceChildren(b.lines[0], document.createElement("wbr"), b.lines[1]), (e.dataset.lines = "2"));
        return e;
      });
    // 「全抜き」は「抜き」の右（§9.3 の並び）
    const at = buttons.findIndex((b) => b.dataset.kind === "nuki");
    if (at >= 0) buttons.splice(at + 1, 0, ...nukiAllButton());
    showActions(buttons);
  }
  wireBand();
}

/** 選ぶモードのボタン：キャンセルと、抜きで牌を選んだときだけ、その真上に「抜き」（§9.1 B）。抜きのモードは「全抜き」も */
function showPicking(m: PickMode): void {
  const cancel = button(
    "キャンセル",
    () => {
      endPick();
      showControls();
    },
    { cancel: "1" },
  );
  const a = sendsAtOnce(m) ? null : multiPick(m) ? pickedActions(routesOf(choices!, m), handTiles(), picked) : [matched(routesOf(choices!, m), handTiles(), picked)].filter((x): x is string => !!x);
  const extra = m === "nuki" ? nukiAllButton() : [];
  // 牌を選ぶと、案内の文の場所に「抜き」が来るので、文は消す
  const on = !!a && a.length > 0;
  showActions([...extra, cancel], on ? "" : m === "nuki" && tableKindNow().nukiMany ? HINT_NUKI_FEVER : HINT[m]);
  const r = on && painted ? overPickedRect(painted.anchors, picked, extra.length + 1) : null;
  if (!on || !r) return;
  const b = button("抜き", () => sendNuki(a), { kind: "nuki", action: a.join("+"), over: "1" });
  b.dataset.key = label("decide");
  placeAtRect(b, r);
  $("controls").prepend(b);
}

/** 牌譜を保存：全情報版（同じ種と同じ行動の列から同じ局を再現できる） */
async function saveLog(): Promise<void> {
  try {
    // 牌譜と、考えた時間の記録（§9.18。同じ game_id の別のファイル。牌譜には時間を入れない）
    const id = meta().game_id || "game";
    const files: [string, string][] = [[await fullLog(), `${id}.mjlog.jsonl`]];
    // オンラインの考えた時間の記録は、まだ渡さない（O3）
    if (!online) files.push([await client.timingLog(), `${id}.timing.jsonl`]);
    for (const [text, name] of files) saveText(text, name);
  } catch (e) {
    showError(e);
  }
}

/** 牌譜再生で開く：全情報版を、この画面が持つ URL（blob:）で牌譜再生画面に渡す */
async function openReplay(): Promise<void> {
  try {
    const url = URL.createObjectURL(new Blob([await fullLog()], { type: "application/x-ndjson" }));
    window.open(`index.html?log=${encodeURIComponent(url)}&seat=${human()}`, "_blank");
  } catch (e) {
    showError(e);
  }
}

function onUpdate(u: GameUpdate): void {
  if (u.from !== lines.length) {
    crash("game", `update from ${u.from} does not continue ${lines.length}`);
    return;
  }
  lines.push(...u.events);
  if (u.from === 0) setKind((u.events[0]?.rules as LogRules | undefined) ?? null);
  for (const s of u.states) {
    // 卓の状態は (局, イベント) が 1 つずつ続く。局が替わったら次の局の 0 から（ID で確かめる）
    const last = states[states.length - 1];
    const ok = last ? (s.kyoku_idx === last.kyoku_idx && s.event_idx === last.event_idx + 1) || (s.kyoku_idx === last.kyoku_idx + 1 && s.event_idx === 0) : s.kyoku_idx === 0 && s.event_idx === 0;
    if (!ok) {
      crash("game", `state ${s.kyoku_idx}:${s.event_idx} does not continue ${last ? `${last.kyoku_idx}:${last.event_idx}` : "the start"}`);
      return;
    }
    states.push(s);
  }
  uses.push(...(u.uses as unknown as DrawnUse[]));
  const tail = u.events.slice(-2).map((e) => e.type);
  endHeld = tail.length === 2 && tail[1] === "kyoku_end" && (tail[0] === "hora" || tail[0] === "ryukyoku");
  // 自動の設定（自動和了 → 自動北抜き → 鳴きなし → ツモ切り）は局を進める側が決める（§9.8、GAME_PROTOCOL §5.6）。答えた手が auto で届く
  autoTook = u.auto !== undefined && u.choices !== null;
  if (autoTook) {
    autos.push({ choices: [...u.choices!], action: u.auto! });
    // 落ちた時の記録にも人の答えとして残す（作り直しは記録の答えで人の席を打つ。局を進める側が決めた手も同じ判断の答え。2026-12-31）
    if (u.decision !== null && !replies.some((r) => r.d === u.decision)) replies.push({ d: u.decision, a: u.auto! });
  }
  if (u.decision !== null && u.decision !== decision) modeMs = 0;
  decision = u.decision;
  choices = u.choices;
  // 友人戦で卓に重ねたパネルは、自分の番の選択肢が届いたら閉じる（オーナー 2026-12-30）
  if (online && choices && panelOpen && $("rulesPanel").hasAttribute("data-over")) closePanel();
  feverMarks = u.fever_reaches;
  nukiAll = u.nuki_all;
  nukiStopped = u.nuki_stopped;
  over = u.over;
  endPick();
  if (jump) {
    jump = false;
    shown = states.length - 1;
    draw(false);
  }
  void drain();
}

/** テスト用：届いた win_wait（GAME_PROTOCOL §5.8） */
let winWaits: Extract<GameMessage, { type: "win_wait" }>[] = [];

function connect(): GameClient {
  const c = new GameClient();
  c.onMessage((m: GameMessage) => {
    if (m.type === "update") onUpdate(m);
    else if (m.type === "clock") onClock(m);
    else if (m.type === "win_wait") onTableWait(m);
    else if (m.type === "rejected") {
      rejected.push(m.action);
      showError(`送れませんでした：${m.message}`);
    } else if (m.type === "error") {
      if (m.fatal) crash(m.cause ?? "game", m.message, m.model, m.mismatch === true, m.late === true);
      else showError(m.message);
    } else if (m.type === "loading") $("loading").hidden = m.done || !$("crash").hidden;
  });
  return c;
}

/** 対局をやめて（終わった対局も）タイトルへ：局を進める側（Worker）を作り直す（前の対局の続きは届かない） */
async function leave(): Promise<void> {
  $("crash").hidden = true;
  // 対局の途中なら、持ち時間を待たずに代わってもらう（ほかの人を待たせない）。入室の鍵は残るので「友人と打つ」の「入った部屋」から戻れる
  if (config && !over) online?.leave();
  dropOnline();
  client.terminate();
  client = connect();
  reset();
  config = null;
  painted = null;
  last3d = null;
  $("table").replaceChildren();
  $("loading").hidden = true;
  showActions([]);
  showTitle();
  await loadModels();
}

// ---- オンライン（GAME_UI §10.2.13・§10.2.21、GAME_PROTOCOL §5.6・§5.9） ----
/** プレイヤーの番号（端末ごと、GAME_FRIEND_FLOW §1）。この PC に覚える */
function myPlayer(): string {
  const p = playerId(store.get("game.player"), () => randomHex(16));
  if (p.fresh) store.set("game.player", p.id);
  return p.id;
}
/** 入った部屋の一覧（①-2）。この PC に覚える（入室の鍵が入るので、ほかの人には見せない） */
const book = {
  list: (): RoomEntry[] => readRooms(store.get("game.rooms"), Date.now()),
  save: (l: RoomEntry[]) => store.set("game.rooms", JSON.stringify(l)),
  put(t: Ticket, rules: RoomEntry["rules"]): void {
    book.save(putRoom(book.list(), { ...t, at: Date.now(), rules }));
  },
  drop(room: string): void {
    book.save(dropRoom(book.list(), room));
  },
};

/** 「友人と打つ」の窓（①）。招待の URL で開いたときは、入る所だけを出す */
function showOnline(note = ""): void {
  const room = roomFromHash(location.hash);
  $<HTMLInputElement>("onName").value ||= store.get("game.onName") ?? "";
  if (room) $<HTMLInputElement>("onRoom").value = room;
  $("onCreateBox").hidden = room !== null;
  showBook(room !== null);
  $("onNote").textContent = note;
  for (const id of ["onJoin", "onCreate"]) $<HTMLButtonElement>(id).disabled = false;
  for (const b of $("onRooms").querySelectorAll("button")) b.disabled = false;
  $("lobby").hidden = true;
  $("startCheck").hidden = true;
  $("online").hidden = false;
  $($<HTMLInputElement>("onName").value ? (room ? "onJoin" : "onCreate") : "onName").focus();
}

/** ①-2 入った部屋の一覧（押すと入室の鍵で戻る）。招待の URL で開いた時は出さない */
function showBook(invited: boolean): void {
  const list = invited ? [] : book.list();
  $("onRoomsBox").hidden = list.length === 0;
  $("onRooms").replaceChildren(
    ...list.map((e) => {
      const li = document.createElement("li");
      const go = Object.assign(document.createElement("button"), { textContent: "入る" });
      go.onclick = () => void goOnline((c) => c.rejoin({ room: e.room, member_key: e.member_key }));
      li.append(Object.assign(document.createElement("span"), { textContent: roomLine(e) }), go);
      return li;
    }),
  );
}

/** 部屋を作った：最初の room が届いたら、前に選んだルールを送る */
let justMade = false;
/** サーバーで選べる学習したモデル（つないだ時の hello で届く） */
let serverModels: ServerModel[] = [];
/** 部屋の様子（サーバーの知らせのまま。画面は自分で持たない）と、その部屋の中の自分の番号 */
let roomNow: RoomView | null = null;
/** 通算成績（サーバーの stats のまま）と、頼んだ時の一覧の局数（局数が増えたら頼み直す。-1 はまだ頼んでいない） */
let statsNow: StatsTab[] = [];
let statsAsked = -1;
/** 届いた成績が、頼んだ時の一覧の局数のどれか（-1 はまだ届いていない。真ん中の通算は、今の局数の成績が届くまで字を出さない） */
let statsGot = -1;


/** 受け口を閉じて忘れる（この後に届くもの・切れた知らせは見ない） */
function dropOnline(): void {
  const o = online;
  online = null;
  onlineLog = null;
  seatsNow = [];
  roomNow = null;
  statsNow = [];
  statsAsked = -1;
  statsGot = -1;
  o?.close();
}

/** つないで、部屋を作るか入るか戻る */
async function goOnline(then: (c: OnlineClient, name: string) => void, needName = false): Promise<void> {
  const name = cleanName($<HTMLInputElement>("onName").value);
  if (needName && !name) {
    $("onNote").textContent = "名前を入れてください";
    $("onName").focus();
    return;
  }
  if (name) store.set("game.onName", name);
  for (const id of ["onJoin", "onCreate"]) $<HTMLButtonElement>(id).disabled = true;
  for (const b of $("onRooms").querySelectorAll("button")) b.disabled = true;
  $("onNote").textContent = "サーバーにつないでいます…";
  dropOnline();
  const c = new OnlineClient(SERVER!, __SCREEN_COMMIT__ ?? "dev");
  online = c;
  wireOnline(c);
  try {
    await c.ready;
  } catch {
    // 切れた知らせ（onClose）が窓に出す
    return;
  }
  serverModels = c.models;
  if (online === c) then(c, name);
}

/**
 * ホストが基本（ルールの欄）を替える・部屋を作った時：その基本のプリセットに、今の持ち時間（作った時は URL の time= か友人戦の既定）と、
 * 選んだ長さ（その基本の基本設定の窓にあれば）を、1 項目ずつエンジンの rules_edit で重ねて送る（GAME_PROTOCOL 第29版）。
 * 友人戦では持ち時間が要るので、プリセットが「持ち時間なし」の基本（天鳳の 2 つ）でも持ち時間を持ち越す（オーナー 2026-12-29、案 A）
 */
function sendRules(time?: TimeSetting): Promise<void> {
  // 選び口の値は呼んだ時に読む（順番待ちの間に届いた部屋の知らせが、選び口を部屋の値で描き直すことがある：CI 53151895298）
  const picked = { rules: $<HTMLSelectElement>("lobbyRules").value, length: $<HTMLSelectElement>("lobbyLength").value };
  return queued(async () => {
    const c = online;
    if (!c || !roomNow || roomNow.host !== c.member) return;
    if (forms.length === 0) await loadForms().catch(() => undefined);
    const base = pickRules(picked.rules);
    const length = picked.length;
    store.set("game.onForm", JSON.stringify({ rules: base, length }));
    const t = time ?? hostTime();
    sendRoomRules(await carried(base, t, basicLengths(base).some((l) => l.value === length) ? length : undefined));
  });
}

/** 基本 base のプリセットに、持ち時間と長さを 1 項目ずつ重ねたルール（詳細設定のない基本は何も重ねない） */
async function carried(base: GameRules, t: TimeSetting, length?: string): Promise<RoomRules> {
  let edits: Record<string, unknown> = {};
  if (!formOf(base)?.edit) return { base, edits };
  const steps: [string, unknown][] = [["time.per_action", t.per_action], ["time.reserve", t.reserve], ["time.enabled", true]];
  if (length !== undefined) steps.push(["table.length", length]);
  for (const [k, v] of steps) {
    const r = await client.rulesEdit(base, edits, k, v).catch(() => null);
    if (r?.ok) edits = r.edits;
  }
  return { base, edits };
}

/** 友人戦の部屋のルールの長さ（table.length。変えていなければプリセットの長さ：loadForms で読んだもの） */
const lengthOfRules = (r: RoomRules): GameLength => (r.edits["table.length"] as GameLength | undefined) ?? presetLength.get(r.base) ?? "single";
/** 基本ごとのプリセットの長さ（loadForms で読む） */
const presetLength = new Map<GameRules, GameLength>();

/**
 * ホストが最後に送ったルール（サーバーの room が返るまで）。続けて変えた時（作った直後に持ち時間を重ねて送り、すぐ長さを替えた時など）に、
 * 返事の前の古い room のルールから次の変更を作って、先に送った変更を消さないため。同じルールの room か rejected が来たら捨てる
 */
let sentRules: RoomRules | null = null;
function sendRoomRules(rules: RoomRules): void {
  sentRules = rules;
  online?.setRules(rules);
}
/** 次の変更のもとにする部屋のルール（送って返事を待っている分があれば、それ） */
const hostRules = (): RoomRules => sentRules ?? roomNow!.rules;
/** その持ち時間（送ったルールの time.*。なければ部屋の全部の値の持ち時間） */
function hostTime(): TimeSetting {
  const e = sentRules?.edits;
  if (e && e["time.enabled"] === true && typeof e["time.per_action"] === "number" && typeof e["time.reserve"] === "number") return { enabled: true, per_action: e["time.per_action"], reserve: e["time.reserve"] };
  return roomNow!.rules_full.time as unknown as TimeSetting;
}

/** 前に選んだルール・対局の形（ホストが部屋を作った時の初めの値） */
function lastForm(): void {
  try {
    const f = JSON.parse(store.get("game.onForm") ?? "{}") as { rules?: string; length?: string };
    if (GAME_RULES.includes(f.rules as GameRules)) $<HTMLSelectElement>("lobbyRules").value = f.rules!;
    if (f.length === "single" || f.length === "hanchan") $<HTMLSelectElement>("lobbyLength").value = f.length;
  } catch {
    // 覚えたものが壊れていれば、既定のまま
  }
}

/** ② 待機部屋を描く（届いた room だけで描く） */
function showRoom(r: RoomView): void {
  const c = online;
  if (!c) return;
  const me = c.member;
  const host = r.host === me;
  const mySeat = r.seats.find((s) => s.kind === "human" && s.member === me)?.seat ?? null;
  $("lobbyRoom").textContent = r.code;
  $<HTMLInputElement>("lobbyUrl").value = inviteUrl(location, r.code);
  const rt = r.rules_full.time as unknown as TimeSetting;
  const changed = Object.keys(r.rules.edits).filter((k) => k !== "table.length" && !k.startsWith("time.")).length;
  $("lobbyForm").textContent = `${RULES_JA[r.rules.base]}・${LENGTH_JA[r.rules_full.table!.length as GameLength] ?? r.rules_full.table!.length}・持ち時間 ${timeText(rt)}${changed > 0 ? `・詳細設定で ${changed} 個の項目を変えています` : ""}`;
  // 席の順の風は席の数だけ（三麻は東・南・西、四麻は東・南・西・北）
  $("lobbySeatNote").textContent = `席の順（${WINDS.slice(0, r.seats.length).join("・")}）は、始める時にくじで決まります。`;
  const rules = $<HTMLSelectElement>("lobbyRules");
  const length = $<HTMLSelectElement>("lobbyLength");
  // 選ぶ欄も、届いた値のまま（ホストが選んだ値は、サーバーから戻った room で決まる）。長さは基本設定の窓と同じ出し方（表の basic）
  const base = r.rules.base;
  const now = r.rules_full.table!.length as string;
  rules.value = base;
  const ls = [...basicLengths(base)];
  if (!ls.some((l) => l.value === now)) ls.push({ value: now, text: LENGTH_JA[now as GameLength] ?? now });
  length.replaceChildren(...ls.map((l) => new Option(l.value === "hanchan" ? "半荘（東南戦）" : (LENGTH_JA[l.value as GameLength] ?? l.text), l.value)));
  length.value = now;
  const waiting = r.state === "waiting";
  const edit = formOf(base)?.edit ?? false;
  rules.disabled = !host || !waiting;
  length.disabled = !host || !waiting || !edit || ls.length === 1;
  length.title = !edit || ls.length === 1 ? `${RULES_JA[base]}は${/^\d/.test(LENGTH_JA[now as GameLength] ?? "") ? " " : ""}${LENGTH_JA[now as GameLength] ?? now}だけです` : "";
  // 詳細設定：ホストは変える、ほかの人は見るだけ（打っている間はホストも見るだけ）。詳細設定のない基本（フィーバー三麻）は入口がない
  const detail = $<HTMLButtonElement>("lobbyDetail");
  detail.hidden = !edit;
  detail.textContent = host && waiting ? "詳細設定" : "ルールを見る";
  void refreshOnlineRules(r);
  // フィーバーの牌の絵は、待っている間に読んでおく
  void tiles(base === "fever-sanma");
  const button = (text: string, go: () => void, cls: string) => {
    const b = Object.assign(document.createElement("button"), { textContent: text, className: cls, disabled: !waiting });
    b.onclick = go;
    return b;
  };
  $("lobbySeats").replaceChildren(
    ...r.seats.map((s) => {
      const li = document.createElement("li");
      li.dataset.seat = String(s.seat);
      li.dataset.kind = s.kind;
      // 名前はほかの人が決めた字なので、いつも textContent で入れる
      const who = s.kind === "ai" ? `AI（${screenName(s.name ?? "RuleBot")}）` : s.kind === "open" ? "（空き）" : s.member === me ? `${s.name}（あなた）` : (s.name ?? "");
      li.append(
        Object.assign(document.createElement("span"), { textContent: who }),
        Object.assign(document.createElement("span"), { className: "state", textContent: s.kind === "ai" ? "AI" : s.kind === "open" ? "空き" : s.connected ? "います" : "切断中" }),
      );
      if (s.kind === "open") li.append(button("座る", () => c.sit(s.seat), "sit"));
      if (s.kind === "human" && s.member === me) li.append(button("立つ", () => c.stand(), "stand"));
      if (host && s.kind === "human" && s.member !== me) li.append(button("席から外す", () => c.setSeat(s.seat, { kind: "open" }), "kick"));
      if (host && s.kind !== "human") li.append(seatPicker(s, r, waiting));
      return li;
    }),
  );
  $("lobbyMembers").replaceChildren(
    ...r.members.map((m) => {
      const li = document.createElement("li");
      const seat = r.seats.find((s) => s.kind === "human" && s.member === m.member);
      const tags = [m.member === r.host ? "ホスト" : "", m.member === me ? "あなた" : ""].filter(Boolean).join("・");
      li.append(
        Object.assign(document.createElement("span"), { textContent: tags ? `${m.name}（${tags}）` : m.name }),
        Object.assign(document.createElement("span"), { className: "state", textContent: `${m.connected ? "います" : "いません"}${seat ? `・席 ${seat.seat + 1}` : ""}` }),
      );
      if (host && m.member !== me) li.append(button("ホストを渡す", () => c.passHost(m.member), "pass"));
      return li;
    }),
  );
  // この部屋で打った対局（新しいものを上に。牌譜は部屋のメンバーならだれでも取れる）
  $("lobbyGamesRow").hidden = r.games.length === 0;
  $("lobbyGames").replaceChildren(
    ...[...r.games].reverse().map((g) => {
      const li = document.createElement("li");
      li.dataset.game = g.game_id;
      const at = new Date(g.ended_at);
      const when = Number.isNaN(at.getTime()) ? "" : `${at.getMonth() + 1}/${at.getDate()} ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
      li.append(
        Object.assign(document.createElement("span"), { textContent: `${when}　${formText({ rules: g.rules, length: lengthOfRules(g.rules) })}` }),
        Object.assign(document.createElement("span"), { className: "state", textContent: g.end === "finished" ? "終局" : "途中で止まった" }),
      );
      if (g.log) {
        const b = Object.assign(document.createElement("button"), { textContent: "牌譜を保存", className: "gameLog" });
        b.onclick = () => c.log(g.game_id);
        li.append(b);
      }
      return li;
    }),
  );
  const full = r.seats.every((s) => s.kind !== "open");
  const start = $<HTMLButtonElement>("lobbyStart");
  start.hidden = !host;
  start.disabled = !full || !waiting;
  $("lobbyNote").textContent = !waiting
    ? `対局中です（${r.seats.map((s) => (s.kind === "ai" ? screenName(s.name ?? "RuleBot") : (s.name ?? ""))).join("・")}）。終わるまで待ってください`
    : host
      ? full
        ? "全員がそろいました。「開始」で始めます"
        : "URL を友人に送ってください。打つ人は「座る」を押します。空いた席には AI を置けます"
      : r.members.some((m) => m.member === r.host && m.connected)
        ? mySeat === null
          ? "打つなら、空いた席の「座る」を押してください"
          : "ホストが始めるのを待っています"
        : "ホストがいません。ホストが戻るまで始められません";
}

/** ホストが AI の席・空いた席に置くものを選ぶ（その形で使えないモデルは選べない） */
function seatPicker(s: PublicSeat, r: RoomView, waiting: boolean): HTMLSelectElement {
  const e = document.createElement("select");
  e.className = "seatSpec";
  e.setAttribute("aria-label", `席 ${s.seat + 1} に置くもの`);
  e.disabled = !waiting;
  e.append(
    new Option("人の席（空き）", "open"),
    new Option("RuleBot", "ai:"),
    ...serverModels.map((m) => {
      const o = new Option(screenName(m.id), `ai:${m.id}`);
      const fit = r.models.find((x) => x.id === m.id);
      o.disabled = !fit || fit.problems.length > 0;
      if (o.disabled) o.textContent += "　このルールでは使えません";
      return o;
    }),
  );
  e.value = s.kind === "open" ? "open" : `ai:${s.name ?? ""}`;
  e.onchange = () => online?.setSeat(s.seat, e.value === "open" ? { kind: "open" } : { kind: "ai", model: e.value.slice(3) || null });
  return e;
}

/** ③-1 開始の知らせの窓：くじの後の席。OK を押すか、サーバーの数えが 0 になったら自分から送る */
let startAsked = false;
function showStartCheck(m: Extract<OnlineMessage, { type: "start_check" }>): void {
  const c = online;
  if (!c) return;
  startAsked = m.ok;
  $("startSeats").replaceChildren(
    ...m.seats.map((s) => {
      const li = document.createElement("li");
      const who = s.kind === "ai" ? `AI（${screenName(s.name ?? "RuleBot")}）` : s.member === c.member ? `${s.name}（あなた）` : (s.name ?? "");
      li.append(Object.assign(document.createElement("span"), { textContent: `${WINDS[s.seat]}　${who}` }));
      return li;
    }),
  );
  const ok = $<HTMLButtonElement>("startOk");
  ok.hidden = !m.ok;
  ok.disabled = false;
  ok.textContent = "OK";
  $("startNote").textContent = m.ok ? "" : "まもなく始まります";
  $("lobby").hidden = true;
  $("startCheck").hidden = false;
  if (m.ok) ok.focus();
}
function pressStart(): void {
  if (!startAsked) return;
  startAsked = false;
  online?.startOk();
  const ok = $<HTMLButtonElement>("startOk");
  ok.disabled = true;
  $("startNote").textContent = "ほかの人を待っています";
}

function wireOnline(c: OnlineClient): void {
  let reason = "";
  /** 対局の前（窓が出ている間）に断られた・切れた：受け口を捨てて、理由を窓に出す */
  const back = (note: string) => {
    dropOnline();
    showOnline(note);
  };
  c.onClose(() => {
    if (online !== c) return;
    if (!config && $("startCheck").hidden) back(reason || "サーバーにつながりません（切れました）");
    else if (!over && !reason) void relink();
    else if (!over) crash("connection", reason || "the connection closed");
  });
  c.onMessage((m) => {
    if (online !== c) return;
    switch (m.type) {
      case "entered": {
        book.put({ room: m.room, member_key: m.member_key }, book.list().find((e) => e.room === m.room)?.rules ?? "tenhou-sanma");
        // 対局の途中のつなぎ直し：続けて resumed と行が届く
        if (config) break;
        $("online").hidden = true;
        $("lobby").hidden = false;
        $("lobbyCopy").focus();
        break;
      }
      case "room": {
        roomNow = m;
        if (m.host !== c.member || (sentRules && JSON.stringify(sentRules) === JSON.stringify(m.rules))) sentRules = null;
        // 通算成績は ② を開いた時と、一覧の局数が増えた時（対局が終わった時：③-5 にも使う）に頼む
        if (m.games.length !== statsAsked) {
          statsAsked = m.games.length;
          c.stats();
        }
        const t = c.ticket;
        if (t) book.put(t, m.rules.base);
        showSeats(m.seats);
        showRoom(m);
        // 作ったばかりの部屋：前に選んだルールと長さに、友人戦の持ち時間（URL の time= か既定の 1 手 3.0 秒 ＋ 予備 20.0 秒）を重ねて送る
        if (justMade) {
          justMade = false;
          lastForm();
          const t = timeParam();
          if (t === "invalid") $("lobbyNote").textContent = "持ち時間の値が正しくありません";
          else void sendRules(onlineTime(t));
        }
        break;
      }
      case "seat_cleared":
        // ルールが変わって使えなくなった AI の席を空けた（全員に。GAME_RULES_EDIT §3）
        showRulesNotice(m.seats.map((s) => `席 ${s.seat + 1} の ${screenName(s.model)}は、このルールでは使えません。席を空けました${s.problems.length > 0 ? `（${s.problems.join("、")}）` : ""}`));
        break;
      case "start_check":
        showStartCheck(m);
        sendAuto();
        break;
      case "start_wait":
        if (startAsked) $("startOk").textContent = `OK（${m.left}）`;
        if (m.left === 0) pressStart();
        break;
      case "started":
        $("startCheck").hidden = true;
        startAsked = false;
        beginOnline(m.seat, m);
        break;
      case "resumed":
        $("startCheck").hidden = true;
        sendAuto();
        beginOnline(m.seat, m);
        jump = true;
        break;
      case "again_wait":
        again.left = m.left;
        showAgain();
        break;
      case "again_off":
        again.off = m.why;
        // 字（gameEndNote）が替わるので描き直す
        if (config) draw(false);
        break;
      case "stats":
        statsNow = m.tabs;
        statsGot = statsAsked;
        // 対局の途中に届いた成績で、真ん中の通算を描き直す（届く前は字を出していない）
        if (config && states[shown] && !over) draw(false);
        paintStats($("lobbyStats"), statsNow);
        $("lobbyStatsRow").hidden = statsNow.length === 0;
        // ③-5 の成績の場所は、今の対局のルールと形のタブだけ（要素はそのまま：描き直しで消えない）
        const end = document.getElementById("endStats");
        if (end) paintStats(end.querySelector<HTMLElement>(".stats-view")!, statsNow, nowTab);
        break;
      case "log":
        // ② の一覧から頼んだ牌譜（今の対局のものは、終わった時の onlineLog が受ける）
        if (m.game_id !== undefined) saveText(m.text, `${m.game_id}.mjlog.jsonl`);
        break;
      case "update":
        onUpdate(m);
        // 全情報版は終わったらすぐ受け取っておく（後でサーバーから切れても保存できる）
        if (m.over) {
          onlineLog = new Promise((resolve, reject) => {
            c.onMessage((x) => x.type === "log" && x.game_id === undefined && resolve(x.text));
            c.onClose(() => reject(new Error("サーバーから切れたので、牌譜を受け取れませんでした")));
          });
          onlineLog.catch(() => {});
          c.log();
        }
        break;
      case "clock":
        onClock(m);
        break;
      case "win_wait":
        if ("show_ms" in m) onTableWait(m);
        break;
      case "rejected":
        sentRules = null;
        // 友人戦の詳細設定の窓を開いていれば、サーバーが断った理由を窓に出し、窓を部屋の値で描き直す（Q-対戦-13 の答え a の条件 1）
        if (!config && rulesOnline && !$("rulesEdit").hidden) {
          $("rulesEditNote").textContent = `部屋のルールは変わりませんでした：${onlineNote(m.message)}`;
          paintRulesEdit();
        }
        if (config) {
          rejected.push(m.action ?? "");
          showError(`送れませんでした：${m.message}`);
        } else if (!$("lobby").hidden) $("lobbyNote").textContent = onlineNote(m.message);
        else {
          // 戻ろうとした部屋がもうない：一覧から消す
          const t = c.ticket;
          if (m.message === "no_room" && t) book.drop(t.room);
          back(onlineNote(m.message));
        }
        break;
      case "error":
        reason = m.message;
        // late：サーバーの AI の推論が上限に間に合わず、この対局だけを止めた（Q-対戦-1 の答え b'）
        if (config) crash(m.cause ?? "connection", m.cause ? m.message : onlineNote(m.message), undefined, false, m.late === true);
        else back(onlineNote(m.message));
        break;
    }
  });
}
let wake = () => {};
/** 画面に戻った（スマホの画面を付けた・ほかのアプリから戻った）・回線が戻った：線が生きているかをすぐ確かめる */
function checkLine(): void {
  if (document.visibilityState === "hidden") return;
  online?.check();
  wake();
}
document.addEventListener("visibilitychange", checkLine);
window.addEventListener("pageshow", checkLine);
window.addEventListener("online", checkLine);

/** 対局の途中で切れた：間を空けながらつなぎ直して、入室の鍵で部屋に戻る（座っていた席の行・時計が届く）。サーバーは、判断の持ち時間の間は待ち、過ぎたら RuleBot が打つ */
async function relink(): Promise<void> {
  const t = online?.ticket ?? null;
  const of = config;
  if (!t) return crash("connection", "the connection closed");
  choices = null;
  endPick();
  showActions([]);
  $("standin").hidden = true;
  $("startCheck").hidden = true;
  $("relink").hidden = false;
  $("relinkLeave").focus();
  for (const ms of RELINK_MS) {
    $("relinkNote").textContent = "つなぎ直しています…（あなたの番の持ち時間が過ぎたら、戻るまで RuleBot が打ちます）";
    // 画面に戻った・回線が戻ったら、待ちの残りを飛ばす
    await new Promise<void>((r) => {
      wake = r;
      setTimeout(r, ms);
    });
    if (config !== of) return;
    if (await rejoinWith(t)) return;
    if (config !== of) return;
  }
  $("relink").hidden = true;
  crash("connection", "the connection closed");
}

/** 入室の鍵で部屋に戻る。つながらなければ false（断られたら、その理由を出して true） */
async function rejoinWith(t: Ticket): Promise<boolean> {
  const was = online;
  const c = new OnlineClient(SERVER!, __SCREEN_COMMIT__ ?? "dev");
  try {
    await c.ready;
  } catch {
    return false;
  }
  // つないでいる間に、人がタイトルへ戻った・ほかの部屋に入った
  if (online !== was) return c.close(), true;
  online = c;
  was?.close();
  let answered = false;
  c.onMessage((m) => {
    if (answered || online !== c || (m.type !== "entered" && m.type !== "rejected" && m.type !== "error")) return;
    answered = true;
    $("relink").hidden = true;
    if (m.type === "entered") return;
    if (m.message === "no_room") book.drop(t.room);
    dropOnline();
    if (config) crash("connection", onlineNote(m.message));
    else (showTitle(), showError(onlineNote(m.message)));
  });
  // 対局は終わっていた（部屋は待機に戻った）：ここまでの画面のまま、つなぎ直しの窓だけ閉じる
  c.onMessage((m) => {
    if (online === c && m.type === "room" && m.state === "waiting" && config && !over) crash("connection", "対局は終わっていました。部屋には「友人と打つ」の「入った部屋」から戻れます");
  });
  wireOnline(c);
  c.rejoin(t);
  return true;
}

/** 対局の間の席の様子（ほかの人が切れた・戻った・代わりが打つ）を知らせる */
function showSeats(seats: PublicSeat[]): void {
  if (config && !over)
    for (const s of seats)
      if (s.kind === "human" && s.seat !== config.human_seat && seatsNow[s.seat]) {
        const text = seatNews(s.name ?? "", seatsNow[s.seat]!, s);
        if (text === null) continue;
        showError(text);
        setTimeout(() => $("error").textContent === text && showError(null), 8000);
      }
  seatsNow = seats;
  $("standin").hidden = !config || over || !seats.some((s) => s.seat === config!.human_seat && s.standin);
}

/** 対局が始まった：1 人の対局と同じ画面に入る。種・塩は持たない（サーバーだけ）。相手も待ちも画面は決めない */
function beginOnline(seat: number, { rules: detail }: RoomForm): void {
  for (const id of WINDOWS) $(id).hidden = true;
  $("title").hidden = true;
  // 長さ・持ち時間はルールの値（部屋の様子の rules_full。同じルールの部屋の様子がまだなければ、変えた値かプリセットの長さ）
  const same = roomNow && JSON.stringify(roomNow.rules) === JSON.stringify(detail) ? roomNow.rules_full : null;
  const length = (same?.table?.length as GameLength | undefined) ?? lengthOfRules(detail);
  const time = same?.time as unknown as TimeSetting | undefined;
  const rules = detail.base;
  config = { seed: "", salt: "", engine_git: "", game_id: "", human_seat: seat, players: [], rules: detail, length, time };
  // ③-5 の通算成績のタブ（今の対局のルールの鍵。S1-h）
  void setNowTab(detail);
  hideSeed = parseInt(randomHex(4), 16);
  reset();
  opponentsNow = null;
  onlineLog = null;
  showForm(config);
  // 待つ部屋を通らずに戻った人は、ここで初めて絵を読む。局の行は待ってくれないので、読めたら今の時点を描き直す
  const c = config;
  if (tilesFor?.fever !== (rules === "fever-sanma")) void tiles(rules === "fever-sanma").then(() => config === c && draw(false));
}

/** タイトル（§9.21、下図 1）：最初は「対局を始める」に枠 */
function showTitle(): void {
  // 落ちたときの窓は残す（「タイトルへ」でだけ閉じる。読み込みの間に落ちたときも、タイトルの上に出したまま）
  for (const id of WINDOWS) if (id !== "crash") $(id).hidden = true;
  panelOpen = false;
  panelPaused = false;
  $("rulesPanel").hidden = true;
  $("title").hidden = false;
  (!$("crash").hidden ? $("crashTitle") : $("titleStart")).focus();
}

/** 相手を選ぶ窓（タイトルの上に開く）。持ち時間はルールの値（詳細設定で変える）で、ここには今の値を 1 行で出す */
function showSetup(): void {
  paintRules();
  $("setupNote").textContent = "";
  $("setup").hidden = false;
  $("startBtn").focus();
}

/** 対局の形の短い字（卓の左の列・始めるときの 1 行） */
const LENGTH_JA: Record<GameLength, string> = { single: "1 局戦", tonpuu: "東風戦", hanchan: "半荘" };
/** 起家からの風（席の番号の順。席の数だけ使う） */
const WINDS = ["東", "南", "西", "北"];
const formText = (c: Pick<GameConfig, "rules" | "length">): string => `${RULES_JA[baseOf(c.rules)]}・${LENGTH_JA[c.length ?? "single"]}`;

/** 卓の左の列：対局の形の字 */
function showForm(c: GameConfig): void {
  $("formTag").textContent = formText(c);
}

/** 持ち時間の 1 行の文 */
function timeText(t: TimeSetting | undefined | "invalid"): string {
  if (t === "invalid") return "（URL の time= の値が正しくありません）";
  if (t === undefined) return "—";
  return t.enabled ? `1 手 ${t.per_action.toFixed(1)} 秒 ＋ 予備 ${t.reserve.toFixed(1)} 秒` : "なし";
}

// ---- 一時停止（§9.16-8・§9.21 P-1）：卓を不透明の幕で全部隠し、局を進める側（Worker）も止める ----
function pause(menu = true): void {
  if (paused || !config || online) return;
  paused = true;
  pausedAt = performance.now();
  client.pause();
  document.body.dataset.paused = "1";
  const v = states[shown];
  $("pauseRound").textContent = v ? `${roundName(v)}${$("clock").hidden ? "" : "　・　持ち時間は止まっています"}` : "";
  // 持ち時間がある対局だけ、止めた残りを出す
  const c = $("clock");
  const t = c.querySelector(".t")!.textContent ?? "";
  const m = /^(\d+\.\d) \+(\d+\.\d)$/.exec(t);
  $("pauseClock").textContent = c.hidden ? "" : m ? `1 手 ${m[1]} ＋ 予備 ${m[2]}` : `予備 ${t.replace("+", "")}`;
  $("pauseClock").hidden = c.hidden;
  $("pauseCover").hidden = false;
  // ルールのパネルを重ねて止めた時は、メニューを出さない（パネルを閉じると続く）
  $("menu").hidden = !menu;
  (menu ? $("menuClose") : $("rulesPanelClose")).focus();
}

/** 続ける：止めていた分を、画面の側の時間（描いてから押すまで・選ぶモード）からも引く。選ぶモードは止める前のまま */
function resume(): void {
  if (!paused) return;
  // パネルが重ねる形で止めていたなら、パネルも閉じる
  if (panelPaused) {
    panelPaused = false;
    panelOpen = false;
    $("rulesPanel").hidden = true;
    $("rulesBtn").setAttribute("aria-expanded", "false");
  }
  const d = performance.now() - pausedAt;
  paused = false;
  shownT += d;
  if (modeSince !== null) modeSince += d;
  for (const id of ["menu", "leave", "closeAsk", "prefs"] as const) $(id).hidden = true;
  $("pauseCover").hidden = true;
  delete document.body.dataset.paused;
  client.resume();
}

// ---- 設定の窓（§9.21、下図 2）：変えたらすぐ効いて、この PC に覚える ----
/** 設定の窓に、今の値を出す */
function syncPrefs(): void {
  const p = audio.get();
  for (const c of ["bgm", "se"] as const) {
    $(`${c}On`).setAttribute("aria-checked", String(p[c].on));
    $(`${c}On`).textContent = p[c].on ? "鳴らす" : "消している";
    $<HTMLInputElement>(`${c}Vol`).value = String(p[c].volume);
    $(`${c}Val`).textContent = String(p[c].volume);
  }
  // BGM の曲（GAME_UI §8.6-2）：自動と、打ち込みの入った曲だけを出す。覚えた鍵がまだ打ち込みのない曲なら、自動で鳴るので自動を選んだ形で出す
  const tracks = availableTracks();
  const sel = $<HTMLSelectElement>("bgmTrack");
  if (sel.options.length !== tracks.length) sel.replaceChildren(...tracks.map((t) => Object.assign(document.createElement("option"), { value: t, textContent: BGM_TRACK_NAMES[t] })));
  sel.value = tracks.includes(audio.track()) ? audio.track() : "auto";
  // 長い曲の名前は欄で切れるので、全部を指した時に出す
  sel.title = BGM_TRACK_NAMES[sel.value as BgmTrack];
  const full = !!document.fullscreenElement || (window.innerWidth === screen.width && window.innerHeight === screen.height);
  $("winMode").setAttribute("aria-pressed", String(!full));
  $("fullMode").setAttribute("aria-pressed", String(full));
  $("animYes").setAttribute("aria-pressed", String(animOn));
  $("animNo").setAttribute("aria-pressed", String(!animOn));
  for (const b of $("prefsAutos").querySelectorAll<HTMLElement>("button")) {
    b.setAttribute("aria-checked", String(isOn(b.dataset.auto as (typeof AUTO)[number])));
    // 卓の左で出していないもの（北抜きのないルールの自動北抜き）は、設定の窓にも出さない
    b.hidden = $(b.dataset.auto!).hidden;
  }
  renderKeys();
}

/** キーの一覧（行動・今のキー。押すと次に押したキーを割り当てる）。チーはルールにチーがあるときだけ（三麻では出さない） */
function renderKeys(): void {
  // チーがあるか：対局中はその対局のルール（calls.chi）、対局の前は選んでいるルールの卓の形（rules_shape）
  const chi = (lines.find((l) => l.type === "game_start") as { rules?: { calls?: { chi?: boolean } } } | undefined)?.rules?.calls?.chi ?? shapeNow?.chi ?? false;
  const rows: HTMLElement[] = [];
  const row = (cls: string, ...kids: (HTMLElement | string)[]) => {
    const r = Object.assign(document.createElement("div"), { className: cls });
    r.setAttribute("role", "listitem");
    r.append(...kids.map((k) => (typeof k === "string" ? Object.assign(document.createElement("span"), { textContent: k }) : k)));
    return r;
  };
  for (const { action, label: name } of KEY_ACTIONS) {
    if (action === "chi" && !chi) continue;
    const b = button(listening === action ? "キーを押してください" : keyLabel(keys[action], false, layoutMap), () => listen(action), { keyAction: action });
    if (listening === action) b.dataset.listening = "1";
    b.setAttribute("aria-label", `${name}のキー：${keyLabel(keys[action], false, layoutMap)}。押すと変えられます`);
    rows.push(row("krow", name, b));
  }
  for (const f of FIXED_KEYS) rows.push(row("krow fixed", f.label, `${f.keys}（変えられません）`));
  $("keyList").replaceChildren(...rows);
}

/** 行動を選んだ：次に押したキーを割り当てる（Esc でやめる）。ぶつかったら入れ替えて、窓に出す */
function listen(action: KeyAction): void {
  listening = action;
  $("keyNote").textContent = `「${KEY_ACTIONS.find((x) => x.action === action)!.label}」に割り当てるキーを押してください（Esc でやめる）`;
  renderKeys();
  $("keyList").querySelector<HTMLButtonElement>(`button[data-key-action="${action}"]`)?.focus();
}

/** 割り当てを待っている間のキー（ほかの keydown より先に受ける） */
function onListenKey(e: KeyboardEvent): void {
  if (!listening) return;
  // 日本語入力の変換の途中は受けない（code は位置なので、日本語入力がオンでも、変換していなければ同じキーになる）
  if (e.isComposing) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat) return;
  const action = listening;
  const name = KEY_ACTIONS.find((x) => x.action === action)!.label;
  if (e.code === "Escape") {
    listening = null;
    $("keyNote").textContent = "やめました";
  } else {
    const k = keyFromEvent(e);
    if ("refused" in k) {
      // 断ったら、そのまま次のキーを待つ
      $("keyNote").textContent = `${k.refused}。ほかのキーを押してください（Esc でやめる）`;
      return;
    }
    const r = assign(keys, action, k.key);
    keys = r.bindings;
    store.set("game.keys", saveKeys(keys));
    listening = null;
    const other = r.swapped ? KEY_ACTIONS.find((x) => x.action === r.swapped)!.label : null;
    $("keyNote").textContent = other
      ? `「${name}」を ${keyLabel(k.key, false, layoutMap)} にしました。「${other}」は ${keyLabel(keys[r.swapped!], false, layoutMap)} と入れ替えました`
      : `「${name}」を ${keyLabel(k.key, false, layoutMap)} にしました`;
  }
  renderKeys();
  $("keyList").querySelector<HTMLButtonElement>(`button[data-key-action="${action}"]`)?.focus();
  keysChanged();
}

/** キーが変わった：ボタンの隅のキーと、自動の設定の説明を作り直す */
function keysChanged(): void {
  AUTO.forEach((id, i) => {
    const e = $(id);
    e.title = e.title.replace(/（[^（）]*）$/, `（${label(`auto${i + 1}` as KeyAction, false)}）`);
  });
  if (config && !drawing) showControls();
}

function openPrefs(): void {
  listening = null;
  $("keyNote").textContent = "変えるには、行動のキーを押してから、割り当てるキーを押します。ほかの行動のキーなら入れ替わります。";
  syncPrefs();
  $("prefs").hidden = false;
  $("prefsClose").focus();
}

function closePrefs(): void {
  if (listening) {
    listening = null;
    renderKeys();
    return;
  }
  $("prefs").hidden = true;
  // 開いた所へ戻る：一時停止のメニュー・相手を選ぶ窓・待機部屋・タイトル
  if (!$("lobby").hidden) $("lobbyStart").focus();
  else if (!$("setup").hidden) showSetup();
  else (paused ? $("openPrefs") : $("titlePrefs")).focus();
}

/** 写したモデルの一覧（public/models/index.json）と、この対局で使えるか（エンジンが manifest を確かめる） */
interface ModelInfo {
  id: string;
  name: string;
  role: string;
  ok: boolean;
  problems: string[];
}
let models: ModelInfo[] = [];
/** 対局を始めようとして読めなかったモデル（この画面を開いている間は選べない。§9.23） */
const unreadable = new Map<string, string>();

/** keep：相手の欄は今選んでいるものを残す（詳細設定を変えた時。使えなくなった席は RuleBot にする） */
async function loadModels(keep = false): Promise<void> {
  // 卓の形は、モデルの一覧がなくても要る
  // ルールを続けて替えると、前のルールの答えが後から届くことがある（重い時。2026-12-26 の game-yonma.spec で、天鳳三麻の窓に
  // フィーバー三麻の持ち時間が出た）。答えが届いた時にルールが替わっていたら、その答えは捨てる（新しい方の呼び出しが描く）
  const key = rulesKey();
  const stale = () => key !== rulesKey();
  const picked = new Map(OPPONENTS.map(([i]) => [i, $<HTMLSelectElement>(`opp${i}`).value]));
  // 一覧の確かめ直しが終わるまで「始める」を押せない（前のルールで「使える」と決めた一覧のまま始めない。2026-12-27、GAME_UI §10.5）
  modelsFor = "";
  $<HTMLButtonElement>("startBtn").disabled = true;
  try {
    const got = await client.checkModels({}, lengthNow(), ruleSpec());
    if (stale()) return;
    shapeNow = got.shape;
    shapeFor = key;
  } catch {
    if (stale()) return;
    [shapeNow, shapeFor] = [null, ""];
  }
  // 相手の席の行：下家・（4 人なら）対面・上家。席の数はルールの人数
  for (const [i] of OPPONENTS) $(`oppRow${i}`).hidden = !seatOf(0, i, shapeNow?.num_players ?? 3).used;
  try {
    const res = await fetch(new URL("index.json", MODEL_BASE));
    if (!res.ok) throw new Error(String(res.status));
    const index = (await res.json()) as { models: { id: string; name: string; role: string }[] };
    const manifests: Record<string, string> = {};
    for (const m of index.models) manifests[m.id] = await (await fetch(new URL(`${m.id}/manifest.json`, MODEL_BASE))).text();
    const { results: checks } = await client.checkModels(manifests, lengthNow(), ruleSpec());
    if (stale()) return;
    models = index.models.map((m) => {
      const bad = unreadable.get(m.id);
      const problems = [...(checks[m.id]?.problems ?? ["not checked"]), ...(bad ? [`読み込めませんでした：${bad}`] : [])];
      return { id: m.id, name: m.name, role: m.role, ok: checks[m.id]?.ok === true && !bad, problems };
    });
  } catch {
    if (stale()) return;
    models = [];
  }
  // 学習していないルール → モデルが 1 つもない → このルールで使えるモデルがない（フィーバー三麻は fever2b から学習した。2026-12-31）
  $("modelsNote").textContent = UNTRAINED.includes(gameRules())
    ? `${RULES_JA[gameRules()]}の AI はまだ学習していません（相手は RuleBot です）`
    : models.length === 0
      ? "学習したモデルがありません（pnpm models で写すと選べます）。今は RuleBot だけ"
      : models.some((m) => m.ok)
        ? ""
        : `${RULES_JA[gameRules()]}で使えるモデルがありません（相手は RuleBot です）`;
  for (const [i] of OPPONENTS) {
    const sel = `opp${i}`;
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
    const want = keep ? picked.get(i)! : (params.get(sel) ?? (params.get("autostart") === "1" ? "rulebot" : (localStorage.getItem(`game.${sel}`) ?? models.filter((m) => m.ok).at(-1)?.id ?? "rulebot")));
    e.value = opts.some((o) => o.value === want && !o.disabled) ? want : "rulebot";
    const s = $<HTMLSelectElement>(`sel${i}`);
    s.value = params.get(`sel${i}`) ?? (params.get("autostart") === "1" ? "greedy" : (localStorage.getItem(`game.sel${i}`) ?? "greedy"));
  }
  modelsFor = key;
  $<HTMLButtonElement>("startBtn").disabled = false;
}

/** 選んだルール（知らない値は表の最初の基本） */
const pickRules = (v: string): GameRules => (forms.some((f) => f.base === v) ? (v as GameRules) : (forms[0]?.base ?? "tenhou-sanma"));
/** 基本設定の窓の形（出し方の表の order・basic：mj-wasm の rules_edit_basic。GAME_PROTOCOL §2 第29版）。読むまでは空 */
let forms: BasicForm[] = [];
const formOf = (base: GameRules): BasicForm | undefined => forms.find((f) => f.base === base);
/** 基本設定の窓で出す長さ（表の basic の table.length） */
const basicLengths = (base: GameRules): { value: string; text: string }[] => formOf(base)?.basic.find((b) => b.key === "table.length")?.values ?? [];
/** 長さが 1 つだけの基本なら、その説明（選ぶ欄の title）。選べるなら null */
const onlyLength = (rules: GameRules): string | null => {
  const ls = basicLengths(rules);
  const one = LENGTH_JA[ls[0]?.value as GameLength] ?? ls[0]?.text ?? "";
  // 数字の前だけ空ける（「フィーバー三麻は 1 局戦だけです」「天鳳四麻は半荘だけです」）
  return ls.length === 1 && gameLength() === ls[0]!.value ? `${RULES_JA[rules]}は${/^\d/.test(one) ? " " : ""}${one}だけです` : null;
};
/** 学習したモデルがまだないルール（相手を選ぶ窓に、相手は RuleBot と書く） */
const UNTRAINED: readonly GameRules[] = ["tenhou-yonma"];
/** 選んでいるルールの卓の形（モデルの確かめと一緒に受け取る。席の数・チーのキー）と、どの形のものか（`ルール:長さ`） */
let shapeNow: RulesShape | null = null;
let shapeFor = "";
/** モデルの一覧（models）と相手の欄を、どの形（`ルール:長さ`）で確かめたか。確かめ直している間は "" */
let modelsFor = "";
/** 相手の席の行（番号は game.html の opp・sel の番号と覚えるキー）と、人の席からの数え方：下家は次、上家は人数 − 1 先、対面はその間 */
const OPPONENTS = [
  [1, "下家"],
  [3, "対面"],
  [2, "上家"],
] as const;
/** 人の席 h から見た相手の行 i の席。used は、その人数の卓にその場所があるか */
const seatOf = (h: number, i: 1 | 2 | 3, n: number): { seat: number; used: boolean } => {
  const step = i === 1 ? 1 : i === 2 ? n - 1 : 2;
  return { seat: (h + step) % n, used: i !== 3 || n - 1 > 2 };
};
/** 選んだ基本（ルールの欄）。表を読むまでは、URL・前回の値（ruleWant） */
const gameRules = (): GameRules => (forms.length === 0 ? pickRuleWant() : pickRules($<HTMLSelectElement>("rules").value));
let ruleWant = "tenhou-sanma";
const pickRuleWant = (): GameRules => (GAME_RULES.includes(ruleWant as GameRules) ? (ruleWant as GameRules) : "tenhou-sanma");
/** 選んだルールの長さ（ルールの table.length。基本設定の窓の「対局」と詳細設定は同じ 1 つの値：GAME_RULES_EDIT Q12） */
const gameLength = (): GameLength => (ruleFull?.table?.length as GameLength | undefined) ?? "single";
/**
 * エンジンに渡す長さ：長さが 1 つだけの基本（フィーバー三麻・天鳳四麻。詳細設定で長さを変えていない時）はその長さ、ほかは gameLength。
 * 重い時に、前のルールの全部の値（ruleFull）が残ったまま、フィーバー三麻に半荘を渡して確かめが落ち、「始める」が黙って何もしなかった
 * （game-yonma.spec の setup window、2026-12-31。フィーバーのモデルを選べるようになって表に出た）
 */
const lengthNow = (): GameLength => {
  const ls = basicLengths(gameRules());
  return ls.length === 1 && !Object.keys(ruleEdits()).includes("table.length") ? (ls[0]!.value as GameLength) : gameLength();
};
/**
 * 人が選んだ長さ（覚えるのもこれ）。長さが 1 つだけの基本の間も覚えたままにして、長さを選べる基本に戻すと戻す
 * （オーナー 2026-12-27、GAME_UI §10.5）
 */
let lengthPicked = "single";
/** 詳細設定（基本ごと。プリセットと違う値だけ）。前に始めた対局のものを 1 つだけ PC に覚える（GAME_RULES_EDIT Q16） */
const editsOf = new Map<GameRules, Record<string, unknown>>();
/** 今のルールの全部の値（rules_full）と、詳細設定の窓の中身（詳細設定のない基本は null） */
let ruleFull: Record<string, Record<string, unknown>> | null = null;
let ruleView: RulesView | null = null;
const ruleEdits = (): Record<string, unknown> => editsOf.get(gameRules()) ?? {};
/** 対局に渡すルール：詳細設定のある基本は {base, edits}、ない基本（フィーバー三麻）は名前（GAME_PROTOCOL §2 第29版） */
const ruleSpec = (): RulesSpec => (formOf(gameRules())?.edit ? { base: gameRules(), edits: ruleEdits() } : gameRules());
/** 確かめた答えと突き合わせる、今のルールの字 */
const rulesKey = (): string => JSON.stringify(ruleSpec());

/** 基本設定の窓の形を読み、ルールの欄を作る（表の order の順。GAME_PROTOCOL §2 第29版） */
async function loadForms(): Promise<void> {
  forms = await client.rulesBasic();
  // 友人戦の一覧の長さ（変えていない部屋はプリセットの長さ）
  for (const f of forms) {
    const v = await client.rulesView(f.base, {}).catch(() => null);
    if (v?.full.table?.length) presetLength.set(f.base, v.full.table.length as GameLength);
  }
  const e = $<HTMLSelectElement>("rules");
  e.replaceChildren(...forms.map((f) => new Option(f.title, f.base)));
  e.value = pickRules(ruleWant);
  try {
    const last = JSON.parse(store.get("game.ruleEdits") ?? "null") as { base?: string; edits?: Record<string, unknown> } | null;
    if (last && formOf(last.base as GameRules)?.edit && last.edits && typeof last.edits === "object") editsOf.set(last.base as GameRules, last.edits);
  } catch {
    // 覚えたものが壊れていれば、基本の値のまま
  }
}

/** ルールの全部の値と詳細設定の窓の中身を読み直して描く（通らない詳細設定〔表が変わった〕は基本の値に戻す） */
async function refreshRules(): Promise<void> {
  const key = rulesKey();
  try {
    const { view, full } = await client.rulesView(gameRules(), ruleEdits());
    if (key !== rulesKey()) return;
    [ruleView, ruleFull] = [view, full];
  } catch {
    if (key !== rulesKey()) return;
    if (Object.keys(ruleEdits()).length > 0) {
      editsOf.delete(gameRules());
      return refreshRules();
    }
    [ruleView, ruleFull] = [null, null];
  }
  paintRules();
}

/** ルールの欄・対局の欄・持ち時間の行・詳細設定の窓を、今のルールで描く */
function paintRules(): void {
  const base = gameRules();
  const e = $<HTMLSelectElement>("length");
  // 基本設定の窓の長さ（表の basic）と、詳細設定で basic にない長さにした時はその長さも（選んだ形で見せる：GAME_PROTOCOL §2 第29版）
  const ls = [...basicLengths(base)];
  const now = gameLength();
  if (!ls.some((l) => l.value === now)) ls.push({ value: now, text: valueText(ruleView, "table.length", now) });
  // 字は今までの短い字（卓の左の列と同じ）。知らない長さはカタログの字
  e.replaceChildren(...ls.map((l) => new Option(l.value === "hanchan" ? "半荘（東南戦）" : (LENGTH_JA[l.value as GameLength] ?? l.text), l.value)));
  e.value = now;
  const only = onlyLength(base);
  e.disabled = only !== null || !formOf(base)?.edit;
  e.title = only ?? "";
  $("rulesOpen").hidden = !formOf(base)?.edit;
  $("timeNow").textContent = timeText(effectiveTime());
  const n = Object.keys(ruleEdits()).filter((k) => k !== "table.length").length;
  $("rulesNow").textContent = n > 0 ? `詳細設定で ${n} 個の項目を基本の値から変えています` : "";
  if (!$("rulesEdit").hidden) paintRulesEdit();
}

/** 対局で使う持ち時間：URL の time=（テスト用）か、ルールの time.* */
function effectiveTime(): TimeSetting | undefined | "invalid" {
  const t = timeParam();
  if (t !== undefined) return t;
  const r = ruleFull?.time as TimeSetting | undefined;
  return r ? { enabled: r.enabled, per_action: r.per_action, reserve: r.reserve } : undefined;
}

/** 詳細設定の窓を描く。友人戦の窓は部屋のルールで、ホストが待機中に変えるほかは見るだけ（GAME_RULES_EDIT §8 の S1-f） */
function paintRulesEdit(): void {
  const view = rulesOnline ? onlineView : ruleView;
  if (!view) return void ($("rulesEdit").hidden = true);
  const look = rulesOnline && !onlineHost();
  $("rulesEditBase").textContent = look ? `${view.title}・見るだけ` : view.title;
  const box = $("rulesGroups");
  const top = box.scrollTop;
  renderRulesView(box, view, (key, value) => void editRule(key, value));
  if (view.tiles) placeTiles(box, view, look);
  if (look) for (const e of box.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input, select, button")) e.disabled = true;
  // 畳む見出しは、見るだけの窓でも押せる
  const fold = box.querySelector<HTMLButtonElement>("#tilesGroup .fold");
  if (fold) fold.disabled = false;
  for (const id of ["rulesReset", "rulesImport"]) $(id).hidden = look;
  $<HTMLInputElement>("rulesString").readOnly = look;
  box.scrollTop = top;
}

/** 牌の設定のまとまりを開いているか（窓を描き直しても残す。初めは畳む：GAME_TILES_UI §1.1） */
let tilesOpen = false;

/**
 * 牌の設定のまとまり（GAME_TILES_UI §1）を「牌と王牌」のまとまりの下に置く。友人戦の部屋の窓では、待機中のホストだけが変えられる
 * （行の変更はエンジンの tiles_edit が直し、答えの edits を部屋に送る。サーバーは rules_full で確かめる：Q-対戦-13 の答え a）
 */
function placeTiles(box: HTMLElement, view: RulesView, look: boolean): void {
  if (!view.tiles) return;
  const sec = tilesSection(view.tiles, tilesOpen, {
    op: (o) => void editTiles(o),
    importFile: (f) => void importTilesCsv(f),
    exportCsv: () => void exportTilesCsv(view),
    fold: (o) => {
      tilesOpen = o;
      paintRulesEdit();
    },
  });
  const after = [...box.querySelectorAll<HTMLElement>(":scope > .ruleGroup")].find((g) => g.querySelector("h3")?.textContent === "牌と王牌");
  if (after) after.after(sec);
  else box.append(sec);
}

/** 牌の設定のまとまりの 1 つの変更（行の操作はエンジンの tiles_edit。答えと知らせは詳細設定の 1 つの項目と同じ） */
function editTiles(op: TileOp): Promise<void> {
  if (rulesOnline) return queued(() => doOnlineEdit("tiles.set", null, true, (b, e) => client.tilesEdit(b, e, op)));
  const base = gameRules();
  return queued(() => doEditRule(base, "tiles.set", null, true, (e) => client.tilesEdit(base, e, op)));
}

/** CSV を取り込む（GAME_TILES_UI §2.3）：読めない行が 1 つでもあれば何も変えず、全部の行の理由を出す。読めたら tiles.set を変える（validate が断れば、その理由） */
async function importTilesCsv(f: File): Promise<void> {
  const text = decodeCsv(await f.arrayBuffer());
  if (text === null) return void ($("rulesEditNote").textContent = `取り込めませんでした：${CSV_BAD_CODE}`);
  const r = await client.tilesCsvIn(text);
  if (!r.ok) return void ($("rulesEditNote").textContent = `取り込めませんでした：${r.errors.map((e) => e.message).join("／")}`);
  await editRule("tiles.set", r.rows);
  if ($("rulesEditNote").textContent === "") $("rulesEditNote").textContent = `CSV を取り込みました（${r.rows.length} 行）`;
}

/** CSV に書き出す（GAME_TILES_UI §2.4：BOM 付きの UTF-8・CRLF） */
async function exportTilesCsv(view: RulesView): Promise<void> {
  const rows = view.tiles?.rows;
  if (!rows) return;
  const { name, blob } = csvFile(await client.tilesCsvOut(rows), view.base, new Date());
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  $("rulesEditNote").textContent = `CSV に書き出しました（${name}）`;
}

/** 詳細設定の窓が友人戦の部屋のものか（待機部屋の「詳細設定」「ルールを見る」から開いた） */
let rulesOnline = false;
/** 友人戦の部屋のルールの、詳細設定の窓の中身（部屋のルールが変わるたびに Worker で作り直す）と、どのルールのものか */
let onlineView: RulesView | null = null;
let onlineViewFor = "";
/** 自分がホストで、部屋が待機中か（友人戦の詳細設定を変えられる） */
const onlineHost = (): boolean => !!online && !!roomNow && roomNow.host === online.member && roomNow.state === "waiting";

/** 届いた部屋のルールで、詳細設定の窓の中身を作り直す（開いていれば描き直す） */
async function refreshOnlineRules(r: RoomView): Promise<void> {
  const key = JSON.stringify(r.rules);
  if (key === onlineViewFor) {
    if (rulesOnline && !$("rulesEdit").hidden) paintRulesEdit();
    return;
  }
  onlineViewFor = key;
  const v = formOf(r.rules.base)?.edit ? await client.rulesView(r.rules.base, r.rules.edits).catch(() => null) : null;
  if (key !== onlineViewFor) return;
  onlineView = v?.view ?? null;
  if (rulesOnline && !$("rulesEdit").hidden) paintRulesEdit();
}

/**
 * 友人戦のホストが詳細設定を 1 つ変える：直すのはエンジン（rules_edit）、持ち時間なしは画面でも断る、全部の値を送る（サーバーは確かめるだけ）。
 * 直した項目はホストの画面にだけ知らせる（ほかの人には部屋の値が変わるだけ：GAME_PROTOCOL 第29版）。使えなくなった AI の席はサーバーが空けて全員に知らせる
 */
async function doOnlineEdit(key: string, value: unknown, notify: boolean, ask?: (base: GameRules, edits: Record<string, unknown>) => Promise<RulesEdited>): Promise<void> {
  const c = online;
  if (!c || !roomNow || !onlineHost()) return;
  const { base, edits } = hostRules();
  const before = onlineView;
  let r: RulesEdited;
  // 部屋に送るルールの大きさ（set_rules の上限 64 KB、サーバーと同じ値と物差し：GAME_PROTOCOL §5.6 第37版）。入れる値だけで越えれば、
  // エンジンに聞く前に断る（CSV の行の数には上限がない）。エンジンが直した後の値も送る前に測る
  const large = (e: Record<string, unknown>): string | null => {
    const n = c.setRulesBytes({ base, edits: e });
    return n > SET_RULES_MAX_BYTES ? `部屋に送るルールが大きすぎます（${n} バイト。上限は ${SET_RULES_MAX_BYTES} バイト）` : null;
  };
  const early = ask ? null : large({ ...edits, [key]: value });
  try {
    r = early ? { ok: false, refused: early } : await (ask ? ask(base, edits) : client.rulesEdit(base, edits, key, value));
  } catch (e) {
    r = { ok: false, refused: String(e) };
  }
  if (r.ok) {
    const late = large(r.edits);
    if (late) r = { ok: false, refused: late };
  }
  if (r.ok && !(await timed(base, r.edits))) r = { ok: false, refused: NEED_TIME };
  $("rulesEditNote").textContent = r.ok ? "" : `変えられませんでした：${r.refused}`;
  if (!r.ok) {
    // 押した値のままの欄を、部屋の値に戻す
    if (rulesOnline && !$("rulesEdit").hidden) paintRulesEdit();
    if (key === "table.length") showRoom(roomNow);
    return;
  }
  sendRoomRules({ base, edits: r.edits });
  if (notify) showRulesNotice(r.fixed.map((f) => `${itemTitle(before, f.key)}を「${valueText(before, f.key, f.from)}」から「${valueText(before, f.key, f.to)}」に直しました（${f.text}）`));
}

/** そのルールに持ち時間があるか（友人戦の決まり：オーナー 2026-12-29、案 A） */
async function timed(base: GameRules, edits: Record<string, unknown>): Promise<boolean> {
  const v = await client.rulesView(base, edits).catch(() => null);
  return v?.full.time?.enabled === true;
}

/** 知らせの窓（直した項目・外した AI。全部出す：CUSTOM_RULES_PLAN §2.3・§3.2） */
function showRulesNotice(lines: string[]): void {
  if (lines.length === 0) return;
  $("rulesNoticeList").replaceChildren(...lines.map((l) => Object.assign(document.createElement("li"), { textContent: l })));
  $("rulesNotice").hidden = false;
  $("rulesNoticeOk").focus();
}

/**
 * 詳細設定の 1 つの項目を変える（直すのも断るのもエンジン）。変えたら、座っている AI を確かめ直し、使えなくなった席は RuleBot にする。
 * notify：直した項目・外した AI を知らせの窓に出す（詳細設定の窓から。基本設定の窓の「対局」は今までどおり黙って相手の欄を合わせる：GAME_UI §10.5）
 */
function editRule(key: string, value: unknown, notify = true): Promise<void> {
  if (rulesOnline) return queued(() => doOnlineEdit(key, value, notify));
  // 押した時の基本に対して変える（答えを待つ間にルールの欄を替えても、その基本の詳細設定に入る）
  const base = gameRules();
  return queued(() => doEditRule(base, key, value, notify));
}

/**
 * ルールの頼み（基本の切り替え・項目の変更・基本の値に戻す）は 1 列に並べて、1 つずつ進める。重なると、答えの届く順で
 * 前の詳細設定に戻ることがあった（CI 52304874053 の game-yonma.spec：長さを替えた直後にルールを替えると、選んだ長さが入らなかった）
 */
let ruleOps: Promise<unknown> = Promise.resolve();
function queued<T>(f: () => Promise<T>): Promise<T> {
  const p = ruleOps.then(f);
  ruleOps = p.catch(() => undefined);
  return p;
}

/** ask：エンジンへの頼み（書かなければ項目 key を value にする rules_edit。牌の設定の行の変更は tiles_edit） */
async function doEditRule(base: GameRules, key: string, value: unknown, notify: boolean, ask?: (edits: Record<string, unknown>) => Promise<RulesEdited>): Promise<void> {
  const before = ruleView;
  let r: RulesEdited;
  try {
    const edits = editsOf.get(base) ?? {};
    r = await (ask ? ask(edits) : client.rulesEdit(base, edits, key, value));
  } catch (e) {
    r = { ok: false, refused: String(e) };
  }
  if (r.ok) editsOf.set(base, r.edits);
  // 人が選んだ長さは、エンジンが受けた値そのもの（窓を描き直す前の古い値から読まない：待つ間にルールの欄を替えると描き直しは捨てるため）
  if (key === "table.length" && r.ok) lengthPicked = String(value);
  // 待つ間にルールの欄を替えた：その基本の詳細設定には入れた。窓は今の基本のもの（替えた時の rulesChanged が描く）
  if (base !== gameRules()) return;
  $("rulesEditNote").textContent = r.ok ? "" : `変えられませんでした：${r.refused}`;
  const notices: string[] = [];
  if (r.ok) {
    for (const f of r.fixed) notices.push(`${itemTitle(before, f.key)}を「${valueText(before, f.key, f.from)}」から「${valueText(before, f.key, f.to)}」に直しました（${f.text}）`);
  }
  await refreshRules();
  notices.push(...(await recheckSeats()));
  if (notify) showRulesNotice(notices);
}

/** ルールを変えた後：相手の欄を確かめ直し（今の選びは残す）、使えなくなった AI の席を RuleBot にした知らせの文（GAME_RULES_EDIT §3） */
async function recheckSeats(): Promise<string[]> {
  const seated = OPPONENTS.filter(([i]) => !$(`oppRow${i}`).hidden).map(([i, where]) => [i, where, $<HTMLSelectElement>(`opp${i}`).value] as const);
  await loadModels(true);
  const out: string[] = [];
  for (const [i, where, id] of seated) {
    if (id === "rulebot" || $<HTMLSelectElement>(`opp${i}`).value !== "rulebot") continue;
    const m = models.find((x) => x.id === id);
    out.push(`${where}（${m?.name ?? id}）は、このルールでは使えません。RuleBot にしました${m && m.problems.length > 0 ? `（${m.problems.join("、")}）` : ""}`);
  }
  return out;
}

/** 今のルールを文字列にして欄に出し、写す（GAME_RULES_EDIT §5） */
function exportRules(): Promise<void> {
  const { base, edits } = rulesOnline && roomNow ? roomNow.rules : { base: gameRules(), edits: editsOf.get(gameRules()) ?? {} };
  return queued(async () => {
    const text = await client.rulesStringOut(base, edits);
    const e = $<HTMLInputElement>("rulesString");
    e.value = text;
    e.select();
    const note = (ok: boolean) => ($("rulesEditNote").textContent = ok ? `文字列にして写しました（${text.length} 字）` : "文字列にしました。選んである文字列を手で写してください");
    // 暗号なしの頁（家の LAN で試すとき）には navigator.clipboard がない
    if (navigator.clipboard) await navigator.clipboard.writeText(text).then(() => note(true), () => note(document.execCommand("copy")));
    else note(document.execCommand("copy"));
  });
}

/** 文字列を取り込む：1 つでも間違いがあれば何も変えず、知らせの窓に理由を 1 つ（GAME_RULES_EDIT §5）。基本が違えばルールの欄も替える */
function importRules(): Promise<void> {
  const text = $<HTMLInputElement>("rulesString").value;
  return queued(async () => {
    let r: RulesRead;
    try {
      r = await client.rulesStringIn(text);
    } catch (e) {
      r = { ok: false, reason: String(e) };
    }
    if (!r.ok) return showRulesNotice([`取り込めませんでした：${r.reason}`]);
    if (rulesOnline) {
      // 友人戦：持ち時間なしのルールは断る（何も変えない）。通れば全部の値を送る（基本が違えば部屋の基本も替わる）
      if (!online || !onlineHost()) return;
      if (!(await timed(r.base, r.edits))) return showRulesNotice([`取り込めませんでした：${NEED_TIME}`]);
      sendRoomRules({ base: r.base, edits: r.edits });
      $("rulesEditNote").textContent = `文字列を取り込みました（${RULES_JA[r.base]}）`;
      if (!formOf(r.base)?.edit) $("rulesEdit").hidden = true;
      return;
    }
    editsOf.set(r.base, r.edits);
    $<HTMLSelectElement>("rules").value = r.base;
    ruleWant = r.base;
    await refreshRules();
    lengthPicked = gameLength();
    $("rulesEditNote").textContent = `文字列を取り込みました（${RULES_JA[r.base]}）`;
    // 詳細設定のない基本（フィーバー三麻）なら窓は閉じる（入口がない）
    if (!ruleView) $("rulesEdit").hidden = true;
    showRulesNotice(await recheckSeats());
  });
}

/** ルールの欄を替えたとき：その基本の詳細設定と長さに合わせ、使えるモデルを確かめ直す */
function rulesChanged(): Promise<void> {
  return queued(changeRules);
}

async function changeRules(): Promise<void> {
  // エンジンが読めない間は形を読めない（起動は止めない。読めるようになった後の呼び出しで読む：GAME_UI §9.23）
  if (forms.length === 0) await loadForms().catch(() => undefined);
  const base = gameRules();
  ruleWant = base;
  await refreshRules();
  // 人が選んだ長さ（覚えた長さ・URL）に合わせる：基本設定の窓の長さにあるもの（URL の length= は詳細設定の値でもよい）
  if (formOf(base)?.edit && lengthPicked !== gameLength() && (basicLengths(base).some((l) => l.value === lengthPicked) || params.get("length") === lengthPicked)) {
    const r = await client.rulesEdit(base, ruleEdits(), "table.length", lengthPicked).catch(() => null);
    if (r?.ok && base === gameRules()) {
      editsOf.set(base, r.edits);
      await refreshRules();
    }
  }
  return loadModels();
}

/** 選んだ打ち手（下家・対面・上家） */
function chosen(i: 1 | 2 | 3): { spec: OpponentSpec; name: string } {
  const id = $<HTMLSelectElement>(`opp${i}`).value;
  const sel = $<HTMLSelectElement>(`sel${i}`).value === "sample" ? "sample" : "greedy";
  const m = models.find((x) => x.id === id && x.ok);
  if (!m) return { spec: { kind: "rulebot" }, name: NAMES.opponent };
  return { spec: { kind: "onnx", model: m.id, selection: sel }, name: sel === "sample" ? `${m.name}（抽選）` : m.name };
}

function startGame(): void {
  const time = effectiveTime();
  if (time === "invalid") {
    // URL の time= が正しくない（テスト用の口）：始めない
    showTitle();
    showSetup();
    $("setupNote").textContent = "URL の time= の値が正しくありません";
    return;
  }
  // 席の数は選んだルールの人数。まだ確かめていない形なら、確かめてから始める
  const form = rulesKey();
  if (!shapeNow || shapeFor !== form || modelsFor !== form) return void rulesChanged().then(() => shapeNow && startGame());
  const n = shapeNow.num_players;
  const rows = OPPONENTS.filter(([i]) => seatOf(0, i, n).used);
  // 始める時に、選んだモデルがこのルール・長さで使えるかを確かめ直す（使えなければ始めずに知らせる。Worker の makeOpponent も確かめる）
  const bad = rows.flatMap(([i, where]) => {
    const id = $<HTMLSelectElement>(`opp${i}`).value;
    return id === "rulebot" || models.some((m) => m.id === id && m.ok) ? [] : [`${where}（${id}）`];
  });
  if (bad.length > 0) {
    showSetup();
    $("setupNote").textContent = `${bad.join("・")}の相手は${formText({ rules: gameRules(), length: gameLength() })}では使えません。選び直してください`;
    return;
  }
  $("setup").hidden = true;
  $("title").hidden = true;
  for (const k of [...rows.flatMap(([i]) => [`opp${i}`, `sel${i}`]), "rules"]) localStorage.setItem(`game.${k}`, $<HTMLSelectElement>(k).value);
  // 長さは人が選んだもの（長さが 1 つだけのルールで始めても、選んであった長さを覚えたままにする。前と同じ）
  localStorage.setItem("game.length", lengthPicked);
  // 詳細設定は最後に始めたものを 1 つだけ覚える（GAME_RULES_EDIT Q16）
  if (formOf(gameRules())?.edit) store.set("game.ruleEdits", JSON.stringify({ base: gameRules(), edits: ruleEdits() }));
  config = newGameConfig({ seed: params.get("seed"), humanSeat: params.has("seat") ? Number(params.get("seat")) : null, names: NAMES, engineGit: buildInfo.sources_commit ?? "unknown", seats: n });
  // 長さはルールの table.length と同じ値（移る間の欄。GAME_PROTOCOL §2 第29版）
  config.length = lengthNow();
  const spec = ruleSpec();
  // URL の time=（テスト用）：{base, edits} なら edits に入れる、名前の形（フィーバー三麻）なら今までどおり上書き
  const urlTime = timeParam();
  if (typeof spec === "object" && urlTime && urlTime !== "invalid") config.rules = { base: spec.base, edits: { ...spec.edits, "time.enabled": urlTime.enabled, "time.per_action": urlTime.per_action, "time.reserve": urlTime.reserve } };
  else {
    config.rules = spec;
    if (urlTime && urlTime !== "invalid") config.time = urlTime;
  }
  // 相手の席：下家 = 人の次の席、上家 = 人の前の席、対面（4 人）= その間。席の名前にモデルの名前（例 s2d@u410）を出す
  const h = config.human_seat;
  const opponents: Record<number, OpponentSpec> = {};
  const names: string[] = [];
  for (const [i, where] of rows) {
    const seat = seatOf(h, i, n).seat;
    const c = chosen(i);
    opponents[seat] = c.spec;
    config.players[seat] = c.name;
    names.push(`${where} ${screenName(c.name)}`);
  }
  $("opponents").textContent = names.join("・");
  // 初めてモデルと打つとき、局を進める側が「読み込み中」を知らせる（GAME_PROTOCOL の loading）。読むモデルの名前はここで出す
  $("loadingWhat").textContent = [...new Set(Object.values(opponents).flatMap((o) => (o.kind === "onnx" ? [o.model] : [])))].join("・");
  // 卓の左の列にも短い形で出す（GAME_UI §9.10「対局の形」、S1 の残り 3。持ち時間は持ち時間の箱にあるので入れない）
  showForm(config);
  $("form").textContent = `${formText(config)}${config.length === "hanchan" ? "（東南戦）" : ""}${time?.enabled ? `・持ち時間 1 手 ${time.per_action.toFixed(1)} 秒 ＋ 予備 ${time.reserve.toFixed(1)} 秒` : timeParam() !== undefined ? "・持ち時間なし" : ""}`;
  hideSeed = params.has("hideseed") ? Number(params.get("hideseed")) : parseInt(randomHex(4), 16);
  reset();
  opponentsNow = { ...opponents };
  dropOnline();
  const c = config;
  const fever = baseOf(c.rules) === "fever-sanma";
  // 牌の絵がそろってから始める（天鳳三麻を続けて打つときは、もうそろっているのですぐ）
  if (tilesFor?.fever === fever) client.start(c, opponents, pacing, MODEL_BASE, settings());
  else void tiles(fever).then(() => config === c && client.start(c, opponents, pacing, MODEL_BASE, settings()));
}

/**
 * テスト用の持ち時間（URL の time=none・time=3.0,20.0）。なければ undefined（ルールの time.*）。範囲の外・0.1 刻みでない値は "invalid"。
 * PC ごとの持ち時間の設定は第29版でなくした（持ち時間はルールの値で、詳細設定で変える：GAME_RULES_EDIT §4.2 の Q13）
 */
function timeParam(): TimeSetting | undefined | "invalid" {
  const q = params.get("time");
  if (q === null) return undefined;
  if (q === "none") return { enabled: false, per_action: 0, reserve: 0 };
  const [per, reserve] = q.split(",").map(Number);
  const tenth = (x: number | undefined) => x !== undefined && Number.isFinite(x) && Math.abs(x * 10 - Math.round(x * 10)) < 1e-9;
  if (!tenth(per) || !tenth(reserve) || per! < 0 || per! > 600 || reserve! < 0 || reserve! > 3600 || (per === 0 && reserve === 0)) return "invalid";
  return { enabled: true, per_action: Math.round(per! * 10) / 10, reserve: Math.round(reserve! * 10) / 10 };
}

/** 前の対局の中身を消す */
function reset(): void {
  lines = [];
  states = [];
  endHeld = false;
  uses = [];
  shown = -1;
  choices = null;
  over = false;
  totalBase = null;
  totalsWarned = "";
  jump = false;
  $("standin").hidden = true;
  closedResult = false;
  win = null;
  again = { left: null, pressed: false, off: null };
  endCache = null;
  winWaits = [];
  sent = [];
  replies = [];
  autos = [];
  decision = null;
  shownFor = -1;
  modeMs = 0;
  modeSince = null;
  reserveFull = 0;
  $("clock").hidden = true;
  autoTook = false;
  cursor = null;
  rejected = [];
  flashes.clear();
  endPick();
  for (const id of ["menu", "leave", "closeAsk", "prefs"] as const) $(id).hidden = true;
  $("pauseCover").hidden = true;
  paused = false;
  delete document.body.dataset.paused;
  panelOpen = false;
  panelPaused = false;
  panelFor = "";
  $("rulesPanel").hidden = true;
  $("rulesBtn").setAttribute("aria-expanded", "false");
  showError(null);
}

async function fullLog(): Promise<string> {
  return onlineLog ?? client.finishedLog();
}

function setup(): void {
  for (const id of AUTO) {
    const e = $(id);
    const set = (on: boolean) => e.setAttribute("aria-checked", String(on));
    set(store.get(`game.${id}`) === "1");
    e.onclick = () => {
      set(!isOn(id));
      store.set(`game.${id}`, isOn(id) ? "1" : "0");
      if (!$("prefs").hidden) syncPrefs();
      // 値は局を進める側が持つ（今の判断の答えが決まれば、局を進める側が進める）
      sendAuto();
    };
    // 設定の窓にも同じ 4 つ（押すと卓の左のボタンを押したのと同じ）
    const p = button("", () => e.click(), { auto: id });
    p.className = "auto";
    p.setAttribute("role", "switch");
    p.append(Object.assign(document.createElement("span"), { className: "dot" }), e.textContent ?? "");
    $("prefsAutos").append(p);
  }
  keysChanged();
  // 割り当てを待っている間のキーは、ほかより先に受ける
  document.addEventListener("keydown", onListenKey, true);
  document.addEventListener("keydown", onKey);
  // 右上の「設定」は一時停止（メニューから設定の窓へ）、「退出」は対局をやめるかを聞く（その間も止める）
  $("settings").onclick = () => (online ? openPrefs() : pause());
  $("menuClose").onclick = () => resume();
  $("openPrefs").onclick = () => openPrefs();
  // ルールのパネル：右上の「ルール」で開け閉め。一時停止のメニューからは、メニューを閉じてパネルを出す（横に出せる大きさなら続ける、重ねる形なら止めたまま）
  $("rulesBtn").onclick = () => (panelOpen ? closePanel() : void openPanel());
  $("rulesPanelClose").onclick = () => closePanel();
  $("rulesPanelExport").onclick = () => exportPanel();
  $("menuRules").onclick = () => {
    $("menu").hidden = true;
    if (panelNow().over) panelPaused = true;
    else resume();
    void openPanel();
  };
  $("quit").onclick = () => {
    leaveFromExit = false;
    $("leave").hidden = false;
    $("stay").focus();
  };
  $("exit").onclick = () => {
    // オンラインは止めない（持ち時間も進む）
    pause();
    leaveFromExit = true;
    $("leaveNote").textContent = online && !over ? "対局は止まりません。やめると、あなたの席はすぐ RuleBot が打ちます。このタブを閉じるまでは、タイトルの「友人と打つ」の「入った部屋」から戻れます。" : "この対局の続きはできません。牌譜も残りません。";
    $("leave").hidden = false;
    $("stay").focus();
  };
  $("stay").onclick = () => {
    $("leave").hidden = true;
    if (leaveFromExit) resume();
    else $("quit").focus();
  };
  $("leaveOk").onclick = () => void leave();
  $("closeApp").hidden = !isApp;
  $("titleQuit").hidden = !isApp;
  $("closeApp").onclick = () => {
    $("closeAsk").hidden = false;
    $("closeStay").focus();
  };
  $("titleQuit").onclick = () => window.close();
  $("titleCredits").onclick = () => openCredits();
  $("creditsClose").onclick = () => closeCredits();
  $("crashTitle").onclick = () => void leave();
  $("crashSave").onclick = downloadCrash;
  $("crashRebuild").onclick = () => void window.open("rebuild.html", "_blank");
  $("closeStay").onclick = () => ($("closeAsk").hidden = true);
  $("closeOk").onclick = () => window.close();
  $("startBtn").onclick = () => startGame();
  $("setupBack").onclick = () => showTitle();
  $("titleStart").onclick = () => showSetup();
  $("titlePrefs").onclick = () => openPrefs();
  $("titleOnline").hidden = SERVER === null;
  $("relinkLeave").onclick = () => void leave();
  $("standinBack").onclick = () => online?.back();
  $("titleOnline").onclick = () => showOnline();
  $("onBack").onclick = () => {
    dropOnline();
    showTitle();
  };
  $("onJoin").onclick = () => void goOnline((c, name) => c.enter($<HTMLInputElement>("onRoom").value, name, myPlayer()), true);
  $("onCreate").onclick = () =>
    void goOnline((c, name) => {
      justMade = true;
      c.create({ name, player: myPlayer(), password: $<HTMLInputElement>("onPass").value || undefined });
    }, true);
  // 本体を { } で囲む：on〜 の受け手が false を返すと、キーの既定の動き（字を入れる）が取り消される
  for (const [id, go] of [["onRoom", "onJoin"], ["onPass", "onCreate"]] as const)
    $(id).onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) $(go).click();
    };
  // ② のルール（ホストだけ押せる）：変えたらすぐ送る。持ち時間は設定の窓で変え、閉じた時に送る
  $("lobbyRules").onchange = () => void sendRules();
  // 長さは詳細設定の table.length と同じ 1 つの値（Q12）。知らせの窓は出さない（基本設定の窓と同じ）
  $("lobbyLength").onchange = () => {
    store.set("game.onForm", JSON.stringify({ rules: $<HTMLSelectElement>("lobbyRules").value, length: $<HTMLSelectElement>("lobbyLength").value }));
    // 選んだ値をここで読む（sendRules と同じわけ）
    const length = $<HTMLSelectElement>("lobbyLength").value;
    void queued(() => doOnlineEdit("table.length", length, false));
  };
  $("lobbyStart").onclick = () => online?.start();
  $("startOk").onclick = () => pressStart();
  $("lobbyCopy").onclick = () => {
    const url = $<HTMLInputElement>("lobbyUrl");
    url.select();
    const note = (ok: boolean) => ($("lobbyNote").textContent = ok ? "URL を写しました" : "写せませんでした。選んである URL を手で写してください");
    // 暗号なしの頁（家の LAN で試すとき：http://住所）には navigator.clipboard がない。選んだ所を写す昔の形を使う
    if (navigator.clipboard) navigator.clipboard.writeText(url.value).then(() => note(true), () => note(document.execCommand("copy")));
    else note(document.execCommand("copy"));
  };
  $("lobbyLeave").onclick = () => {
    dropOnline();
    showOnline();
  };
  $("prefsClose").onclick = () => closePrefs();
  $("version").textContent = versionText(__SCREEN_COMMIT__, buildInfo);
  // 音：消す・戻す、音量（動かすとその場で効く。効果音は離したときに 1 回鳴らして聞かせる）
  for (const c of ["bgm", "se"] as const) {
    $(`${c}On`).onclick = () => {
      audio.set(c, { on: !audio.get()[c].on });
      syncPrefs();
    };
    const vol = $<HTMLInputElement>(`${c}Vol`);
    vol.oninput = () => {
      audio.set(c, { volume: Number(vol.value) });
      $(`${c}Val`).textContent = vol.value;
    };
    if (c === "se") vol.onchange = () => sound.se?.play("dahai");
  }
  $<HTMLSelectElement>("bgmTrack").onchange = (e) => {
    audio.setTrack((e.target as HTMLSelectElement).value as BgmTrack);
    syncPrefs();
  };
  // 表示：窓・フルスクリーン（アプリの F11・Alt+Enter と同じ見た目になる）、牌の動き
  $("fullMode").onclick = () => void document.documentElement.requestFullscreen?.().catch(() => {}).finally(syncPrefs);
  $("winMode").onclick = () => void (document.fullscreenElement ? document.exitFullscreen() : Promise.resolve()).catch(() => {}).finally(syncPrefs);
  document.addEventListener("fullscreenchange", () => !$("prefs").hidden && syncPrefs());
  for (const [id, on] of [["animYes", true], ["animNo", false]] as const) {
    $(id).onclick = () => {
      animOn = on;
      store.set("game.anim", on ? "1" : "0");
      syncPrefs();
    };
  }
  $("keyReset").onclick = () => {
    keys = { ...DEFAULT_KEYS };
    store.set("game.keys", saveKeys(keys));
    listening = null;
    $("keyNote").textContent = "キーを既定に戻しました";
    renderKeys();
    keysChanged();
  };
  // 対局の形（長さ）：詳細設定の table.length と同じ 1 つの値（GAME_RULES_EDIT Q12）。変えたら、使えるモデルを確かめ直す
  lengthPicked = params.get("length") ?? (params.get("autostart") === "1" ? "single" : (localStorage.getItem("game.length") ?? "single"));
  $("length").onchange = () => {
    lengthPicked = $<HTMLSelectElement>("length").value;
    void editRule("table.length", lengthPicked, false);
  };
  // ルール（基本）：選択肢は出し方の表から作る（loadForms）。それまでは URL・前回の値を持っておく
  ruleWant = params.get("rules") ?? (params.get("autostart") === "1" ? "tenhou-sanma" : (store.get("game.rules") ?? "tenhou-sanma"));
  $("rules").onchange = () => void rulesChanged();
  // 詳細設定の窓（フィーバー三麻には入口がない：CUSTOM_RULES_PLAN §2.1）
  $("rulesOpen").onclick = () => {
    if (!ruleView) return;
    rulesOnline = false;
    $("rulesEditNote").textContent = "";
    $("rulesEdit").hidden = false;
    paintRulesEdit();
    $("rulesClose").focus();
  };
  $("rulesClose").onclick = () => {
    $("rulesEdit").hidden = true;
    $(rulesOnline ? "lobbyDetail" : "rulesOpen").focus();
  };
  // 友人戦の部屋の詳細設定（ホストは変える、ほかの人は見るだけ）
  $("lobbyDetail").onclick = () => {
    if (!roomNow) return;
    rulesOnline = true;
    $("rulesEditNote").textContent = "";
    $("rulesEdit").hidden = false;
    paintRulesEdit();
    $("rulesClose").focus();
  };
  $("rulesReset").onclick = () =>
    void queued(async () => {
      if (rulesOnline) {
        // 友人戦：基本の値に戻しても、持ち時間は今のまま（友人戦では持ち時間が要る）
        if (!online || !roomNow || !onlineHost()) return;
        sendRoomRules(await carried(hostRules().base, hostTime()));
        $("rulesEditNote").textContent = "基本の値に戻しました（持ち時間はそのまま）";
        return;
      }
      editsOf.delete(gameRules());
      $("rulesEditNote").textContent = "基本の値に戻しました";
      await refreshRules();
      lengthPicked = gameLength();
      await loadModels(true);
    });
  $("rulesExport").onclick = () => void exportRules();
  $("rulesImport").onclick = () => void importRules();
  $("rulesString").onkeydown = (e) => {
    if (e.key === "Enter" && !e.isComposing) void importRules();
  };
  $("rulesNoticeOk").onclick = () => {
    $("rulesNotice").hidden = true;
    (!$("rulesEdit").hidden ? $("rulesClose") : $("startBtn")).focus();
  };
  // 窓をほかの画面へ動かすと devicePixelRatio だけが変わることがある（字の下限が変わる：GAME_UI §9.22）
  const watchDpr = () => {
    const mq = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    mq.addEventListener("change", () => {
      fit();
      watchDpr();
    }, { once: true });
  };
  watchDpr();
  // 画面より高くなった窓だけを、窓の中で送る（GAME_UI §9.25）
  watchTall($("screen"));
  let t: number | null = null;
  window.addEventListener("resize", () => {
    if (t !== null) clearTimeout(t);
    t = window.setTimeout(() => {
      fit();
      draw(false);
      // 描き直すと、牌の印・押せる区画・選んだ牌の上のボタンも作り直しになる
      if (!drawing) showControls();
    }, 60);
  });
  fit();
}

/** テスト（Playwright）用の入口 */
declare global {
  interface Window {
    __game: {
      ready: Promise<void>;
      config(): GameConfig | null;
      /** エンジンの詳細設定の窓の中身（パネル・成績のタブの言葉をテストが比べる） */
      rulesViewOf(base: GameRules, edits: Record<string, unknown>): Promise<RulesView | null>;
      /** 今出している人の選択肢（描き終わって、操作を出しているときだけ） */
      choices(): string[] | null;
      over(): boolean;
      /** テスト・調べ用：over() の中身（over と描いている途中か）と、描いた時点・届いた時点の数（2027-01-01：配信の通し打ちで、終わりの窓が出ているのに over() が 10 分 false のままだった件を調べるため） */
      drawState(): { over: boolean; drawing: boolean; shown: number; states: number; endHeld: boolean };
      view(): TableView | null;
      lines(): Record<string, unknown>[];
      sent(): string[];
      rejected(): string[];
      autos(): { choices: string[]; action: string }[];
      /** 今「全抜き」で抜ける枚数と、全抜きが止まったか（選択肢を出しているときだけ。ほかは 0・false） */
      nukiAll(): number;
      nukiStopped(): boolean;
      /** 「フィーバーリーチ」の候補の印（エンジンから来たまま。フィーバーのルールで選択肢を出しているときだけ） */
      feverReaches(): FeverReaches | null;
      /** 選ぶモード（なければ null）と、選んだ牌のキー */
      mode(): PickMode | null;
      picked(): string[];
      /** キーの印の牌（区画のキー。なければ null） */
      cursor(): string | null;
      /** 局を進める側に、選択肢を通さずに行動を送る（拒むことの確かめ用。decision は付ける判断の番号） */
      rawAct(action: string, decision?: number): void;
      /** テスト用：画面の送り方（send）で行動を送る（押したときと同じに、人の答えの列に入る）。選択肢にない・出していないときは送らずに false */
      act(action: string): boolean;
      /** テスト用：今の対局で落ちたことにする（落ちたときの窓と記録。§9.23） */
      crashNow(message: string): void;
      /** 最後に落ちたときの記録と、人の答えの列 */
      crashRecord(): CrashRecord | null;
      replies(): CrashReply[];
      fullLog(): Promise<string>;
      /** 考えた時間の記録（終わってからだけ） */
      timingLog(): Promise<string>;
      selfplay(games: number, seed: number, seats?: OpponentSpec[], length?: GameLength, rules?: GameRules): ReturnType<GameClient["selfplay"]>;
      /** 写したモデルの一覧と、使えるか */
      models(): ModelInfo[];
      verifyModel(id: string): ReturnType<GameClient["verifyModel"]>;
      timing(): ReturnType<GameClient["timing"]>;
      /** 局を進める側の時計を進める（URL の testclock=1 で始めたときだけ：実時間では進まない） */
      testClock(by: number | "next"): ReturnType<GameClient["testClock"]>;
      start(): void;
      /** 線が切れたのと同じにする（オンラインの受け口を閉じる） */
      dropLine(): void;
      /** 今描いている結果の窓（局を進める側が開けていて、その時点を描いている。なければ null） */
      resultWindow(): { kyoku_idx: number; event_idx: number; ok: boolean; open: boolean; pressed: boolean; left: number | null } | null;
      /** 一時停止しているか・今のキーの割り当て・音の設定と鳴らした数（§9.21） */
      paused(): boolean;
      /** 対局中のルールのパネル（開いていなければ null）：場所（画面の px）・重ねる形か・中身を描いたか */
      rulesPanel(): { over: boolean; x: number; y: number; w: number; h: number; by: string; shown: boolean } | null;
      /** 卓のルールの牌の絵の用意（useTableRules）と、その後の描き直しが済むまで */
      tableTiles(): Promise<void>;
      /** 詳細設定の 1 つの項目を変える（窓の欄を変えたのと同じ道。画面の操作では作れない大きさの値を送る確かめ：GAME_PROTOCOL §5.6 第37版） */
      editRule(key: string, value: unknown): Promise<void>;
      keys(): Bindings;
      sound(): { prefs: ReturnType<AudioSettings["get"]>; se: { state: string; volume: number; played: Record<string, number> } | null; bgm: { state: string; volume: number } | null };
      /** 届いた結果の窓の知らせ（届いたまま。left はオンラインだけ、演出の間は null。open は 1 人の対局で演出が終わった知らせ）。2 つは同じもの */
      winWaits(): { kyoku_idx: number; event_idx: number; left: number | null; show_ms: number; ok: boolean; open?: boolean }[];
      tableWaits(): { kyoku_idx: number; event_idx: number; left: number | null; show_ms: number; ok: boolean; open?: boolean }[];
      winOk(at: { kyoku_idx: number; event_idx: number }): void;
      modelBase: string;
      flashes: Flashes;
      hideSeed(): number;
      /** 全体の倍率と、今描いている画面（1920×1080 の座標の矩形・手がかりの点） */
      scale(): number;
      screen(): FixedScreen | null;
      /** 3D の卓（view=3d）：頼んだか・今どちらで描いているか・2D に戻した訳 */
      view3d(): { asked: boolean; mode: "2d" | "3d"; reason: string | null };
      /** 3D の卓の牌の一覧（描いた順）。見えない牌・伏せた牌は pai が null（名前を出さない） */
      screen3d(): { id: string; seat: number; pos: string; pai: string | null; stand: boolean; faceDown: boolean; sideways: boolean }[] | null;
      /** テストが置く：1 つの時点を描き終えるたびに呼ばれる（anim=0 では続けて描くので、時点ごとの位置はここで測る） */
      onDraw?: (v: TableView) => void;
    };
  }
}

// 同梱の字体（@mj/fonts、GAME_UI §8.4-6・§9.22）：アプリ（ネットにつながらない）でも同じ字で描く。読み終えてから最初の画面を出す（字の幅が後から変わらない）。
// 読めなかったときは PC の字体のまま（body の data-font が "false"）
const fontReady = useBundledFont().then((ok) => {
  document.body.dataset.font = String(ok);
  return ok;
});
setup();
const ready = (async () => {
  // 読み込み中（§9.23）：字体・牌の絵・エンジンの WASM・モデルの一覧・録音。読めなかったものは行に出す（WASM は落ちたときの窓も）
  const sounds = waitSounds();
  const font = fontReady.then((ok) => bootRow("font", ok ? "済み" : "読めませんでした（PC の字体で描きます）", ok ? "ok" : "ng"));
  const tiles = tilesReady.then((ok) => bootRow("tiles", ok ? "済み" : "読めませんでした", ok ? "ok" : "ng"));
  const engine = client.checkModels({}).then(
    () => (bootRow("wasm", "済み", "ok"), true),
    () => (bootRow("wasm", "読めませんでした", "ng"), false),
  );
  await Promise.all([font, tiles, engine]);
  await rulesChanged();
  if (await engine) bootRow("models", models.length === 0 ? "なし（RuleBot だけ）" : `${models.length} 個（使えるもの ${models.filter((m) => m.ok).length} 個）`, "ok");
  else bootRow("models", "—", "off");
  await sounds;
  $("boot").hidden = true;
  // 既定は相手を選ぶ窓を出す。autostart=1 なら選んだもの（URL・前回）で始める
  if (__TEST_HOOKS__ && navigator.webdriver && params.get("testclock") === "1") await client.testClock(0);
  if (params.get("autostart") === "1") startGame();
  else {
    showTitle();
    // 招待の URL で開いた：名前を入れて入る所から（同じ端末で前に入った部屋なら、同じメンバーとして入り直す）
    const room = SERVER === null ? null : roomFromHash(location.hash);
    if (room) showOnline();
  }
})();
/**
 * テスト用の入口 window.__game（GAME_UI §9.24）は、作るときに外せる（MJ_TEST_HOOKS=0 で vite build すると、この中身ごと消える）うえ、
 * 置くのは自動の操作（navigator.webdriver：Playwright・Electron の e2e）の下だけ。ふつうに開いた画面には置かない。
 * ここから読めるのは画面が持っているものだけ（局を進める側が渡さない牌山・他家の手牌は、画面にもない）。ただし config() は種と塩を返す
 * （1 人で遊ぶ今の形では、種は画面が作る：GAME_PROTOCOL §3）
 */
if (__TEST_HOOKS__ && navigator.webdriver) window.__game = {
  ready,
  config: () => config,
  rulesViewOf: async (base, edits) => (await client.rulesView(base, edits)).view,
  choices: () => (choices && !drawing ? choices : null),
  over: () => over && !drawing,
  drawState: () => ({ over, drawing, shown, states: states.length, endHeld }),
  view: () => states[shown] ?? null,
  lines: () => lines,
  sent: () => sent,
  rejected: () => rejected,
  autos: () => autos,
  nukiAll: () => (choices && !drawing ? nukiAll : 0),
  nukiStopped: () => !!choices && !drawing && nukiStopped,
  feverReaches: () => (choices && !drawing ? (feverMarks ?? null) : null),
  mode: () => mode,
  picked: () => picked,
  cursor: () => cursor,
  rawAct: (a, d) => (online ? online.act(a, { decision: d ?? decision ?? 0 }) : client.act(a, d === undefined ? {} : { decision: d })),
  act: (a) => {
    if (!choices || drawing || !choices.includes(a)) return false;
    send(a);
    return true;
  },
  crashNow: (m) => crash("game", m),
  crashRecord: () => lastCrash,
  replies: () => replies,
  fullLog,
  timingLog: () => client.timingLog(),
  selfplay: (g, s, seats, length, rules) => client.selfplay(g, s, seats, MODEL_BASE, length, rules),
  models: () => models,
  verifyModel: (id) => client.verifyModel(id, MODEL_BASE),
  timing: () => client.timing(),
  testClock: (by) => client.testClock(by),
  start: startGame,
  dropLine: () => online?.close(),
  resultWindow: () => {
    const v = states[shown];
    return drawing || !win || !v || !winAtNow(v) ? null : { ...win };
  },
  paused: () => paused,
  rulesPanel: () => (panelOpen ? { ...panelNow(), shown: !$("rulesPanel").hidden } : null),
  tableTiles: () => tableTiles,
  editRule: (key, value) => editRule(key, value),
  keys: () => keys,
  sound: () => ({ prefs: audio.get(), se: sound.se ? { ...sound.se.info } : null, bgm: sound.bgm ? { state: sound.bgm.info.state, volume: sound.bgm.info.volume } : null }),
  winWaits: () => [...winWaits],
  tableWaits: () => [...winWaits],
  winOk: (at) => link().winOk(at),
  modelBase: MODEL_BASE,
  flashes,
  hideSeed: () => hideSeed,
  scale: () => scale,
  screen: () => painted,
  view3d: () => ({ asked: view3dAsked, mode: gl3d ? "3d" : "2d", reason: view3dReason }),
  screen3d: () => last3d?.layout.tiles.map((t) => ({ id: t.id, seat: t.seat, pos: t.pos, pai: t.faceDown ? null : t.pai, stand: t.stand, faceDown: t.faceDown, sideways: t.sideways })) ?? null,
};
