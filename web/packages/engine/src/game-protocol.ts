// 対戦モードのやり取り（docs/spec/GAME_PROTOCOL.md）。画面はこの中身だけを使う（Phase 3 で対戦サーバーに置き換えても同じ）。
import type { GameAuto } from "./auto";
import type { TableView } from "@mj/log-types";
import type { Pacing, PacingStats } from "./pacing";

/** 対局の設定（GAME_PROTOCOL §3 の start.config）。種・塩・人の席は画面が crypto.getRandomValues で作る */
export interface GameConfig {
  /** 牌山の種（u64 の 16 進 "0x…"） */
  seed: string;
  human_seat: number;
  /** 牌山のコミットの塩（16 バイトの 16 進 32 文字） */
  salt: string;
  game_id: string;
  /** 席の名前（絶対席番号の順） */
  players: string[];
  engine_git: string;
  /** 対局の形（移る間だけ：GAME_PROTOCOL §2 第29版）。`{base, edits}` の形では、書くならルールの `table.length` と同じ値（違えば断られる） */
  length?: GameLength;
  /** ルール（GAME_PROTOCOL §2。既定は天鳳三麻）：名前か `{base, edits}`（第29版） */
  rules?: RulesSpec;
  /** 持ち時間（移る間だけ：GAME_PROTOCOL §5.3 第29版）。名前の形では上書き、`{base, edits}` の形ではルールの `time.*` と同じでなければ断られる */
  time?: TimeSetting | null;
}
export interface TimeSetting {
  enabled: boolean;
  per_action: number;
  reserve: number;
}

/** 人の行動と、画面の側で測った時間（GAME_UI §9.18）。at は局を進める側が受け取った時刻（Worker の時計） */
export interface HumanReply {
  action: string;
  /** 答えた判断の番号（update の decision）。違えば拒む */
  decision?: number;
  screen_ms?: number;
  mode_ms?: number;
  /** 自動の設定が決めた手は "auto" */
  by?: "human" | "auto";
  at?: number;
}

/** 考えた時間の記録の 1 行（GAME_UI §9.18、`<game_id>.timing.jsonl`）。時間は ms、持ち時間は秒（0.1 単位） */
export type TimingLine =
  | { type: "timing_start"; format: "mj-timing/1"; game_id: string; started_at: string; human_seat: number; time: TimeSetting }
  /** オンラインの対局（人の席が複数）。サーバーの中にだけ残す（GAME_UI §10.2.20） */
  | { type: "timing_start"; format: "mj-timing/2"; game_id: string; started_at: string; human_seats: number[]; time: TimeSetting }
  | {
      type: "decision";
      decision: number;
      kyoku_idx: number | null;
      event_idx: number | null;
      seat: number;
      by: "human" | "auto" | "nuki" | "ai";
      action: string;
      screen_ms?: number | null;
      side_ms?: number;
      used?: number | null;
      reserve_after?: number | null;
      timed_out?: boolean;
      mode_ms?: number | null;
      /** 選択肢を送ってから答えが届くまでに、一時停止していた長さ（screen_ms・side_ms からは引いてある。§9.21） */
      pause_ms?: number;
      /** AI の判断の全部の時間（観測を作る・推論・選ぶ。サーバーでは推論の糸とのやり取りと順番待ちも入る） */
      infer_ms?: number;
      /** サーバーの推論の糸の中の、推論の時間（session.run）と、前の頼みの推論を待った時間。mj-timing/2 の任意の欄（2026-12-27。古い記録・1 人の対局にはない） */
      run_ms?: number;
      queue_ms?: number;
      /**
       * 人の席の判断の場面（2026-12-31 の任意の欄。古い記録にはない）：turn ＝ 自分の手番（ツモ・鳴きの後の選択肢）、call ＝ ほかの人の牌への判断（見送りがある）。
       * 平均の秒数（pace.ts）の side_ms は turn だけで数える
       */
      scene?: "turn" | "call";
    }
  /** 配牌を配った時の、局を進める側とその人の画面との往復（ms。友人戦のサーバーの中にだけ残す。2026-12-31、pace.ts） */
  | { type: "ping"; seat: number; kyoku_idx: number; ms: number };

/**
 * AI の判断の時間の内わけ（記録の decision の行から）。AI の行でなければ null。run_ms・queue_ms のない行（古い記録・1 人の対局）は、
 * 内わけを null にする（全部の時間 infer_ms だけ）。other_ms：infer_ms − run_ms − queue_ms（観測を作る・糸とのやり取り・選ぶ）
 */
export function inferParts(l: { infer_ms?: number; run_ms?: number; queue_ms?: number }): { infer_ms: number; run_ms: number | null; queue_ms: number | null; other_ms: number | null } | null {
  if (l.infer_ms === undefined) return null;
  if (l.run_ms === undefined || l.queue_ms === undefined) return { infer_ms: l.infer_ms, run_ms: null, queue_ms: null, other_ms: null };
  return { infer_ms: l.infer_ms, run_ms: l.run_ms, queue_ms: l.queue_ms, other_ms: Math.round((l.infer_ms - l.run_ms - l.queue_ms) * 10) / 10 };
}

export type GameLength = "single" | "tonpuu" | "hanchan";
export type GameRules = "tenhou-sanma" | "fever-sanma" | "tenhou-yonma";
/** 詳細設定のルール（GAME_PROTOCOL §2 第29版）：基本の名前と、そのプリセットと違う値だけ（カタログのキー → 値） */
export interface RulesDetail {
  base: GameRules;
  edits?: Record<string, unknown>;
}
/** ルールの指定：名前（今までの形）か `{base, edits}` */
export type RulesSpec = GameRules | RulesDetail;
/** ルールの指定の基本の名前 */
export const baseOf = (r: RulesSpec | undefined): GameRules => (r === undefined ? "tenhou-sanma" : typeof r === "string" ? r : r.base);
/** mj-wasm に渡す字（名前か、`{base, edits}` の JSON） */
export const rulesArg = (r: RulesSpec | undefined): string | undefined => (r === undefined || typeof r === "string" ? r : JSON.stringify(r));

/** 基本設定の窓に出す形（mj-wasm の rules_edit_basic。出し方の表の order と basic：GAME_PROTOCOL §2 第29版） */
export interface BasicForm {
  base: GameRules;
  title: string;
  /** 詳細設定があるか（フィーバー三麻はない：入口を出さない） */
  edit: boolean;
  basic: { key: string; title: string; values: { value: string; text: string }[] }[];
}

/** 詳細設定の窓の項目の種類（mj-wasm の rules_edit_view） */
export type RuleKind =
  | { type: "bool"; on: string; off: string; on_short?: string; off_short?: string }
  | { type: "int"; min: number; max: number; unit: string }
  | { type: "seconds"; max: number }
  | { type: "per_rank"; min: number; max: number; unit: string }
  | { type: "enum"; values: RuleValue[] }
  | { type: "set"; values: RuleValue[] };
/** 選ぶ項目の値。short はパネルの短い言葉（`rules/edit/table.toml` の `[short]`、オーナー 2026-12-30。ない値は text のまま） */
export interface RuleValue {
  value: string;
  text: string;
  short?: string;
}
export interface RuleItem {
  key: string;
  title: string;
  kind: RuleKind;
  value: unknown;
  /** fixed：変えられない（出すだけ） */
  state: "editable" | "fixed";
  /** 効かない項目の理由（薄く出す。押せない：GAME_RULES_EDIT Q5） */
  inactive?: string;
}
/** 詳細設定の窓の中身（GAME_RULES_EDIT §1） */
export interface RulesView {
  base: GameRules;
  title: string;
  /** 通算成績のタブの短い名前（出し方の表の tab：「3麻」「4麻」。S1-h の B1。詳細設定のない基本は空） */
  tab?: string;
  groups: { title: string; items: RuleItem[] }[];
  edits: Record<string, unknown>;
  /** 牌の設定のまとまり（出し方の表の tiles = true の基本だけ。mj-wasm の tiles_view：GAME_TILES_UI §1） */
  tiles?: TilesView;
}
/** 牌の設定の 1 行（ルールの tiles.set の値。色は mj-core の名前、効果は [番号, 数]） */
export interface TileSetRow {
  tile: string;
  color: "plain" | "red" | "silver" | "gold" | "rainbow" | "pocchi" | "fi" | "ba";
  count: number;
  effects: [number, number][];
}
/** 今の牌の表（mj-wasm の tiles_view）：牌の設定を使っているか・その行（使っていなければ null）・牌山の合計と種類ごとの合計 */
export interface TilesView {
  using: boolean;
  rows: TileSetRow[] | null;
  totals: { tiles: number; kinds: { tile: string; count: number }[] };
  /** この対局の牌の行（牌の設定の行か、今の牌のキーを mj-core の tile_set_rows_of で直した行。対局中のパネルの「この対局の牌」：G3） */
  table_rows: TileSetRow[];
}
/** 牌の設定のまとまりの 1 つの変更（mj-wasm の tiles_edit の op：GAME_TILES_UI §1.3） */
export type TileOp =
  | { op: "add"; tile: string; color: TileSetRow["color"]; count?: number }
  | { op: "remove"; tile: string; color: TileSetRow["color"] }
  | { op: "count"; tile: string; color: TileSetRow["color"]; count: number }
  | { op: "effect"; tile: string; color: TileSetRow["color"]; id: number; value: number }
  | { op: "effect_remove"; tile: string; color: TileSetRow["color"]; id: number }
  /** 牌の設定を使う（今の牌を行に直す：mj-core の tile_set_rows_of、G6）・やめる（今の牌の項目を基本の値に戻す） */
  | { op: "use" }
  | { op: "stop" };
/** CSV を読んだ結果（mj-wasm の tiles_csv_read）：並べた行か、読めない行の番号と理由の全部（何も変えない） */
export type TilesCsvRead = { ok: true; rows: TileSetRow[] } | { ok: false; errors: { line: number; message: string }[] };
/** ルールの文字列を読んだ結果：基本と edits か、何も変えない理由（画面に出す言葉） */
export type RulesRead = { ok: true; base: GameRules; edits: Record<string, unknown> } | { ok: false; reason: string };
/** 1 つの項目を変えた結果（mj-wasm の rules_edit）。fixed：つられて直した項目（知らせの窓に全部出す） */
export type RulesEdited = { ok: true; edits: Record<string, unknown>; fixed: { key: string; from: unknown; to: unknown; because: string; text: string }[] } | { ok: false; refused: string };

/** 卓の形（mj-wasm の rules_shape、GAME_PROTOCOL §2）：人数・チーがあるか・北抜きがあるか。席の数・チーのキー・北抜きのボタンはこれで決める */
export interface RulesShape {
  num_players: number;
  chi: boolean;
  kita: boolean;
}

/** 対戦の基本の名前（出し方の表 rules/edit/table.toml の order と同じ順。合うことは game-server の tests/rules.test.ts が見る） */
export const GAME_RULES: readonly GameRules[] = ["tenhou-sanma", "fever-sanma", "tenhou-yonma"];

/** 相手の打ち手（GAME_PROTOCOL §6）：RuleBot か、学習したモデル（ONNX。model は public/models/ のフォルダ名 = index.json の id） */
export type OpponentSpec = { kind: "rulebot" } | { kind: "onnx"; model: string; selection: "greedy" | "sample" };

/** manifest.json の確かめの結果（mj-wasm の model_check） */
export interface ModelCheck {
  ok: boolean;
  problems: string[];
  /** 使えるかどうかに関わらない違い（持ち時間など、打ち方に効かないルールのキー） */
  notes?: string[];
  inputs?: string[];
}

export type GameRequest =
  /** opponents：相手の席（絶対席番号の文字列）→ 打ち手。modelBase：モデルのフォルダの親の URL（…/models/） */
  | { op: "start"; config: GameConfig; opponents: Record<string, OpponentSpec>; pacing: Pacing; modelBase: string; /** 人の席の 4 つの切り替え（省けば全部切る。§5.6） */ auto?: GameAuto }
  | ({ op: "act" } & Omit<HumanReply, "at">)
  /** 全抜き（"all"）か、選んだ牌（人の表記の並び）をまとめて抜く（GAME_PROTOCOL §3）。局を進める側が 1 枚ずつ送り、止まるかを決める */
  | ({ op: "nuki"; tiles: "all" | string[] } & Omit<HumanReply, "at" | "action">)
  /** 画面がその判断の選択肢を描いた（持ち時間はこの時から数える。GAME_UI §9.16-3） */
  | { op: "shown"; decision: number }
  /** 4 つの切り替え（自動和了・鳴きなし・ツモ切り・自動北抜き）が変わった（GAME_PROTOCOL §5.6）。局を進める側が持ち、切り替えで決まる判断は聞かずに進める */
  | { op: "auto"; auto: GameAuto }
  /** 一時停止・続ける（GAME_PROTOCOL §5.4）：止めている間は時計・待ち・相手の手番を進めず、update・clock を送らない */
  | { op: "pause" }
  | { op: "resume" }
  /** 考えた時間の記録（対局が終わってからだけ。途中なら error） */
  | { op: "timing_log" }
  | { op: "log" }
  /** manifest.json（本文）が対局に合うか */
  | { op: "check_models"; manifests: Record<string, string>; length: GameLength | ""; rules?: RulesSpec; /** 問い合わせの番号（返事の models に同じ番号。問い合わせが重なっても取り違えない） */ id?: number }
  /** 基本設定の窓の形（rules_edit_basic） */
  | { op: "rules_basic"; id: number }
  /** 詳細設定の窓の中身（rules_edit_view）と、そのルールの全部の値（rules_full） */
  | { op: "rules_view"; base: GameRules; edits: Record<string, unknown>; id: number }
  /** 詳細設定の 1 つの項目を変える（rules_edit） */
  | { op: "rules_edit"; base: GameRules; edits: Record<string, unknown>; key: string; value: unknown; id: number }
  /** 牌の設定のまとまりの 1 つの変更（tiles_edit。答えは rules_edited） */
  | { op: "tiles_edit"; base: GameRules; edits: Record<string, unknown>; tileOp: TileOp; id: number }
  /** 今の牌の表（tiles_view。詳細設定のない基本でも：対局中のパネル） */
  | { op: "tiles_view"; base: GameRules; edits: Record<string, unknown>; id: number }
  /** 牌の設定の行を CSV に（tiles_csv_write。BOM は画面が付ける） */
  | { op: "tiles_csv_out"; rows: TileSetRow[]; id: number }
  /** CSV を読む（tiles_csv_read） */
  | { op: "tiles_csv_in"; text: string; id: number }
  /** ルールの文字列を作る（GAME_RULES_EDIT §5：rules_string_json を包む） */
  | { op: "rules_string_out"; base: GameRules; edits: Record<string, unknown>; id: number }
  /** ルールの文字列を読む（包みを外して rules_string_read） */
  | { op: "rules_string_in"; text: string; id: number }
  /** 結果の窓の OK（§5.8）。番号は win_wait のまま。今の窓のものでなければ捨てる */
  | { op: "win_ok"; kyoku_idx: number; event_idx: number }
  /** テスト用：Worker の中で n 対局回す。seats：3 席の打ち手（人の席も打ち手が打つ。省略すると全部 RuleBot） */
  | { op: "selfplay"; games: number; seed: number; seats?: OpponentSpec[]; modelBase?: string; length?: GameLength; rules?: GameRules }
  /** テスト用：モデルの fixture で、観測（WASM）と推論（onnxruntime-web）が書き出しのときと同じか */
  | { op: "verify_model"; id: string; modelBase: string }
  /** テスト用：1 回の判断にかかった時間（この Worker で今までにモデルが打った判断）と、今の対局の待ちの記録。対局の途中では断る（相手が判断したことが分かるため） */
  | { op: "timing" }
  /**
   * テスト用：対局の時計を、テストが進める時計（manual-clock.ts）で動かす。ms だけ進めるか、次に起きる所まで進め（"next"。人の行動を待っているときは進めない）、今の時刻を test_clock で返す。
   * 対局の前に 1 度送ると（by: 0）、次の start から効く。送らない対局はいつも実時間
   */
  | { op: "test_clock"; by: number | "next" }
  /**
   * 落ちたときの記録（CrashRecord）から全情報版の牌譜を作り直す（第11版、GAME_UI §9.23 の案 A）。作り直す道具（rebuild.html）だけが使い、
   * 対戦の画面は送らない。今の対局には触らない（別の GameSession で進める）
   */
  | { op: "rebuild"; record: CrashRecord; modelBase: string };

/** 北抜き・暗槓・加槓で「ツモった牌を使ったか」（@mj/table-model の DrawnUse と同じ形） */
export type DrawnUseJson = Record<string, unknown>;

/** 立直の選択肢 → ダブルか（GAME_PROTOCOL §5.7 の `update.fever_reaches`） */
export type FeverReaches = Readonly<Record<string, { double: boolean }>>;

export interface GameUpdate {
  from: number;
  /** 席視点版の牌譜の新しい行 */
  events: Record<string, unknown>[];
  /** events のうち局のイベントの、当てた直後の卓 */
  states: TableView[];
  uses: DrawnUseJson[];
  /** 人の選択肢（人の表記）。なければ null（全抜きを続けている途中も null） */
  choices: string[] | null;
  /**
   * choices の立直のうち「フィーバーリーチ」になるもの（鍵は choices の表記そのまま。なる候補がなければ {}）。フィーバーのルールで choices が
   * あるときだけの欄で、その席の人にだけ届く（GAME_PROTOCOL §5.7）。画面はこれでボタンを分け、自分では数えない
   */
  fever_reaches?: FeverReaches;
  /** 今「全抜き」で抜ける枚数（2 以上のときだけ。ほかは 0。画面は手牌の北を数えない） */
  nuki_all: number;
  /** 全抜きが、抜く予定の牌を残して止まった（理由は渡さない） */
  nuki_stopped: boolean;
  /** 人の判断の番号（選択肢があるときだけ。act に付けて返す） */
  decision: number | null;
  over: boolean;
  /**
   * 局を進める側が、その席の切り替え（GAME_PROTOCOL §5.6 の auto）で決めて、聞かずに進めた手（choices の 1 つ）。その席にだけ届く。
   * 画面はボタンを出さず、答えを送らない（送っても拒まれる）。エンジン（mj-wasm）の update にはなく、局を進める側が足す
   */
  auto?: string;
}

export interface SelfplayResult {
  games: number;
  events: number;
  errors: string[];
  /** 終わり方の数（hora・exhaustive など） */
  ends: Record<string, number>;
  /** 和了した席の打ち手の名前ごとの数 */
  wins?: Record<string, number>;
}

export interface TimingSummary {
  count: number;
  mean: number;
  p95: number;
  max: number;
}

/** verify_model の結果 */
export interface VerifyReport {
  id: string;
  /** WASM で fixture の局面を作り直した結果（mj-wasm の match_fixture） */
  observation: Record<string, unknown>;
  /** 判定は max_prob_diff_legal ≤ prob_tolerance（manifest の verification.prob_tolerance、なければ 1e-4）と argmax_agree = rows。max_abs_diff_legal（logits）は記録だけ */
  inference: { rows: number; max_abs_diff_legal: number; max_prob_diff_legal: number; prob_tolerance: number; argmax_agree: number; timing: TimingSummary };
}

/** 落ちた理由（§5、第10版） */
export type ErrorCause = "wasm" | "model" | "game" | "worker";

/**
 * 人の答え 1 つ（落ちたときの記録。d は update の decision）：送った行動・まとめて抜く・時間切れ。拒まれた行動も入る
 * （作り直すときに、局を進める側と同じ確かめで飛ばす）
 */
export type CrashReply = { d: number; a: string } | { d: number; nuki: "all" | string[] } | { d: number; timeout: true };

/**
 * 落ちたときの記録（GAME_UI §9.23 の案 A、第11版）：画面が持っているものだけ。対局の設定（種・塩を含む）・相手・人の答えの列・
 * 受け取った席視点版の行。書くのは落ちた後だけ（その対局はもう続かない）
 */
export interface CrashRecord {
  format: "mj-crash/1";
  /** 書いた時刻（時差つき） */
  written_at: string;
  /** 画面とエンジンの版（タイトルの版と同じ） */
  screen: string | null;
  engine: { sources_commit: string | null; dirty: boolean };
  cause: ErrorCause;
  message: string;
  model?: string;
  config: GameConfig;
  opponents: Record<string, OpponentSpec>;
  replies: CrashReply[];
  /** 受け取った席視点版の牌譜の行（update の events をつないだもの） */
  lines: Record<string, unknown>[];
}

/** rebuild の結果 */
export interface RebuildResult {
  /**
   * 全情報版の牌譜（JSONL）。記録が対局の途中で終わっていれば、その後は代わりの打ち手（RuleBot）が人の席を打って最後まで進めたもので、
   * game_start に印 `standins`（LOG_FORMAT §4.1 の注）の 1 行が入る。最後まで記録の答えなら印はない
   */
  log: string;
  /** 記録の答えで最後まで進んだか */
  complete: boolean;
  /** 代わりの打ち手が打ち始めた所（その直前の最後のイベントの [kyoku_idx, event_idx]。complete なら null） */
  standin_from: [number, number] | null;
  /** 使った答え・飛ばした答え（局を進める側も拒んだもの）の数 */
  used: number;
  skipped: number;
  /** 作り直した席視点版の行の初めが、記録の lines と同じか（違えば、その行の番号） */
  lines_match: boolean;
  lines_mismatch_at: number | null;
  /** mj_log の validate_full・replay_strict（mj-wasm の check_full_log） */
  check: { ok: true; events: number; kyoku: number; decisions: number } | { ok: false; error: string };
}

export type GameMessage =
  | ({ type: "update" } & GameUpdate)
  | { type: "rejected"; action: string; message: string }
  | { type: "log"; text: string }
  /** 持ち時間の残り（0.1 秒の整数）。decision が null なら人の判断の外（予備だけを出す）。持ち時間なしなら来ない */
  | { type: "clock"; decision: number | null; move: number | null; reserve: number; timed_out: boolean }
  /**
   * 結果の窓（GAME_PROTOCOL §5.8・§5.9）。番号は窓の行（和了か流局）。show_ms は演出の長さ（ms）、ok は OK を付けるか。閉じたことは次の update で分かる。
   * - オンラインの卓（友人戦の F2）：left は演出が終わってからの残りの秒（OK のある窓は画面が自分から押すまで、OK のない窓は閉じるまで）。
   *   演出の間は null（窓の始めの 1 つ）。OK のある窓は left が 0 の後も、余りの間は OK を待つ
   * - 1 人の対局（Worker。オーナー 2026-12-19）：どの窓も OK を付け、残りの秒は出さない（left はいつも null）。演出の間は open がなく、
   *   演出が終わると open: true がもう 1 つ届く（ここから OK を押せる）。局を終える窓は OK まで待ち、局が続く和了・同時のロンの 1 人目は
   *   演出 ＋ 2 秒で閉じる（OK で早く閉じる）
   */
  | { type: "win_wait"; kyoku_idx: number; event_idx: number; show_ms: number; ok: boolean; left: number | null; open?: boolean }
  /** 考えた時間の記録（JSONL） */
  | { type: "timing_log"; text: string }
  /**
   * 局を進められない・頼まれたことができない（§5、第10版）。fatal：その対局はもう続けられない（画面は何が起きたかと「タイトルへ」を出す）。
   * cause：wasm（エンジンの WASM を読めない）・model（相手のモデルを読めない。model にその id）・game（対局の途中の例外）・
   * worker（局を進める側そのものが止まった。Worker の error を画面の側の GameClient が同じ形にして渡す）
   */
  /** mismatch：相手のモデルが対局のルール・長さに合わないので始めなかった（cause は "model"。モデルは読めている。GAME_PROTOCOL §5） */
  | { type: "error"; message: string; fatal?: boolean; cause?: ErrorCause; model?: string; mismatch?: true; late?: true }
  | { type: "selfplay"; result: SelfplayResult }
  /** shape：そのルールの卓の形（第29版で time をなくした：持ち時間は rules_view の full の time） */
  | { type: "models"; results: Record<string, ModelCheck>; shape: RulesShape; /** 問い合わせ（check_models）の番号 */ id?: number }
  | { type: "rules_basic"; forms: BasicForm[]; id: number }
  /** view：詳細設定の窓（フィーバー三麻は null）。full：全部の値（table.length・time など） */
  | { type: "rules_view"; view: RulesView | null; full: Record<string, Record<string, unknown>>; id: number }
  | { type: "rules_edited"; result: RulesEdited; id: number }
  | { type: "tiles_view"; view: TilesView; id: number }
  | { type: "tiles_csv"; text: string; id: number }
  | { type: "tiles_csv_read"; result: TilesCsvRead; id: number }
  | { type: "rules_string"; text: string; id: number }
  | { type: "rules_string_read"; result: RulesRead; id: number }
  | { type: "verify"; report: VerifyReport }
  | { type: "rebuilt"; result: RebuildResult }
  /** テスト用：test_clock の答え（進めて、その続きが済んだ後）。asked：人の行動を待っているか */
  | { type: "test_clock"; now: number; asked: boolean }
  | { type: "timing"; summary: TimingSummary; pacing: PacingStats }
  /** 相手のモデルを読み込んでいる・読み込んだ（見せ方用） */
  | { type: "loading"; done: boolean };
