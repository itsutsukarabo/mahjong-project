// 相手の打ち手の受け口（GAME_PROTOCOL §6）：席の観測を受け取り、行動（AI・ボットの表記）を返す。
// G1 は RuleBot。G3 でここに ONNX のモデルの打ち手（OnnxOpponent）を足す。どれも Worker の中で動く（メインのスレッドを止めない）。

/** mj-features の観測（GameSession.observation）：方策の入力と、325 個の合法手のマスク（ACTION_SPACE） */
export interface Observation {
  seat: number;
  choices: string[];
  policy: number[];
  mask: boolean[];
}

export interface OpponentInput {
  seat: number;
  /** 選択肢（AI・ボットの表記、DECISION_POINTS §5）。返すのはこのどれか */
  choices: string[];
  /** 観測（使う打ち手だけが呼ぶ。作るのは mj-features だけ：D-043） */
  observation(): Observation;
}

export interface Opponent {
  readonly name: string;
  choose(input: OpponentInput): Promise<string>;
}

/** エンジンの中の RuleBot（mj-bots）。観測は使わない */
export class RuleBotOpponent implements Opponent {
  readonly name = "RuleBot";
  constructor(private readonly rulebot: (seat: number) => string) {}

  async choose(input: OpponentInput): Promise<string> {
    return this.rulebot(input.seat);
  }
}
