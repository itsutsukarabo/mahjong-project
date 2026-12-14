// 対戦モードのやり取り（docs/spec/GAME_PROTOCOL.md）。画面はこの中身だけを使う（Phase 3 で対戦サーバーに置き換えても同じ）。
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
  /** 対局の形：1 局戦（既定）か半荘（東南戦）。ルールは天鳳三麻のプリセット（GAME_PROTOCOL §2） */
  length?: GameLength;
  /** 持ち時間（秒、0.1 刻み）。省くとルールのまま（天鳳三麻はなし）。GAME_UI §9.16 */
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
      infer_ms?: number;
    };

export type GameLength = "single" | "hanchan";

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
  | { op: "start"; config: GameConfig; opponents: Record<string, OpponentSpec>; pacing: Pacing; modelBase: string }
  | ({ op: "act" } & Omit<HumanReply, "at">)
  /** 全抜き（"all"）か、選んだ牌（人の表記の並び）をまとめて抜く（GAME_PROTOCOL §3）。局を進める側が 1 枚ずつ送り、止まるかを決める */
  | ({ op: "nuki"; tiles: "all" | string[] } & Omit<HumanReply, "at" | "action">)
  /** 画面がその判断の選択肢を描いた（持ち時間はこの時から数える。GAME_UI §9.16-3） */
  | { op: "shown"; decision: number }
  /** 一時停止・続ける（GAME_PROTOCOL §5.4）：止めている間は時計・待ち・相手の手番を進めず、update・clock を送らない */
  | { op: "pause" }
  | { op: "resume" }
  /** 考えた時間の記録（対局が終わってからだけ。途中なら error） */
  | { op: "timing_log" }
  | { op: "log" }
  /** manifest.json（本文）が対局に合うか */
  | { op: "check_models"; manifests: Record<string, string>; length: GameLength }
  /** 半荘で、局の結果を見終えて次の局へ進む（局を進める側は、局が終わったらこれを待ってから相手を打たせる） */
  | { op: "next_kyoku" }
  /** テスト用：Worker の中で n 対局回す。seats：3 席の打ち手（人の席も打ち手が打つ。省略すると全部 RuleBot） */
  | { op: "selfplay"; games: number; seed: number; seats?: OpponentSpec[]; modelBase?: string; length?: GameLength }
  /** テスト用：モデルの fixture で、観測（WASM）と推論（onnxruntime-web）が書き出しのときと同じか */
  | { op: "verify_model"; id: string; modelBase: string }
  /** テスト用：1 回の判断にかかった時間（この Worker で今までにモデルが打った判断）と、今の対局の待ちの記録。対局の途中では断る（相手が判断したことが分かるため） */
  | { op: "timing" };

/** 北抜き・暗槓・加槓で「ツモった牌を使ったか」（@mj/table-model の DrawnUse と同じ形） */
export type DrawnUseJson = Record<string, unknown>;

export interface GameUpdate {
  from: number;
  /** 席視点版の牌譜の新しい行 */
  events: Record<string, unknown>[];
  /** events のうち局のイベントの、当てた直後の卓 */
  states: TableView[];
  uses: DrawnUseJson[];
  /** 人の選択肢（人の表記）。なければ null（全抜きを続けている途中も null） */
  choices: string[] | null;
  /** 今「全抜き」で抜ける枚数（2 以上のときだけ。ほかは 0。画面は手牌の北を数えない） */
  nuki_all: number;
  /** 全抜きが、抜く予定の牌を残して止まった（理由は渡さない） */
  nuki_stopped: boolean;
  /** 人の判断の番号（選択肢があるときだけ。act に付けて返す） */
  decision: number | null;
  over: boolean;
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

export type GameMessage =
  | ({ type: "update" } & GameUpdate)
  | { type: "rejected"; action: string; message: string }
  | { type: "log"; text: string }
  /** 持ち時間の残り（0.1 秒の整数）。decision が null なら人の判断の外（予備だけを出す）。持ち時間なしなら来ない */
  | { type: "clock"; decision: number | null; move: number | null; reserve: number; timed_out: boolean }
  /** 考えた時間の記録（JSONL） */
  | { type: "timing_log"; text: string }
  /**
   * 局を進められない・頼まれたことができない（§5、第10版）。fatal：その対局はもう続けられない（画面は何が起きたかと「タイトルへ」を出す）。
   * cause：wasm（エンジンの WASM を読めない）・model（相手のモデルを読めない。model にその id）・game（対局の途中の例外）・
   * worker（局を進める側そのものが止まった。Worker の error を画面の側の GameClient が同じ形にして渡す）
   */
  | { type: "error"; message: string; fatal?: boolean; cause?: ErrorCause; model?: string }
  | { type: "selfplay"; result: SelfplayResult }
  | { type: "models"; results: Record<string, ModelCheck> }
  | { type: "verify"; report: VerifyReport }
  | { type: "timing"; summary: TimingSummary; pacing: PacingStats }
  /** 相手のモデルを読み込んでいる・読み込んだ（見せ方用） */
  | { type: "loading"; done: boolean };
