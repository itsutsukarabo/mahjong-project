// 対戦モードのやり取り（docs/spec/GAME_PROTOCOL.md）。画面はこの中身だけを使う（Phase 3 で対戦サーバーに置き換えても同じ）。
import type { TableView } from "@mj/log-types";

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
}

export type OpponentKind = "rulebot";

export type GameRequest =
  | { op: "start"; config: GameConfig; opponent: OpponentKind; botDelayMs: number }
  | { op: "act"; action: string }
  | { op: "log" }
  /** テスト用：Worker の中で RuleBot 同士を n 対局回す（人の席も RuleBot） */
  | { op: "selfplay"; games: number; seed: number };

/** 北抜き・暗槓・加槓で「ツモった牌を使ったか」（@mj/table-model の DrawnUse と同じ形） */
export type DrawnUseJson = Record<string, unknown>;

export interface GameUpdate {
  from: number;
  /** 席視点版の牌譜の新しい行 */
  events: Record<string, unknown>[];
  /** events のうち局のイベントの、当てた直後の卓 */
  states: TableView[];
  uses: DrawnUseJson[];
  /** 人の選択肢（人の表記）。なければ null */
  choices: string[] | null;
  waiting: number[];
  over: boolean;
}

export interface SelfplayResult {
  games: number;
  events: number;
  errors: string[];
  /** 終わり方の数（hora・exhaustive など） */
  ends: Record<string, number>;
}

export type GameMessage =
  | ({ type: "update" } & GameUpdate)
  | { type: "rejected"; action: string; message: string }
  | { type: "log"; text: string }
  | { type: "error"; message: string }
  | { type: "selfplay"; result: SelfplayResult };
