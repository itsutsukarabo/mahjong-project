// 配信画面のサーバー（server/）と画面（src/）の間で WebSocket で送る内容（docs/spec/STREAM_UI.md §3）。
// 学習のファイルの欄を、画面に要るものだけに絞って送る。PC のパス・ユーザー名は送らない（実験の名前は config.json の name だけ）。

export type Mode = "sample" | "greedy";

/** 打ち方の統計（stats.jsonl の play.latest、評価の metrics の a・b と同じ名前にそろえる） */
export interface PlayRates {
  hora_rate: number | null;
  deal_in_rate: number | null;
  riichi_rate: number | null;
  call_rate: number | null;
  avg_hora_points: number | null;
  /**
   * 和了局の収支：和了した局の、レーキを引いた後の持ち点の差の平均（学習の自己対戦の局。2026-12-30 オーナー）。stats.jsonl の
   * reward.terminal_by_outcome.hora.mean × config.json の reward.score_scale。報酬が点の差 ÷ score_scale の段（server/watch.ts の
   * HORA_NET_BY_STAGE）の run の stats の行にだけある（ない run では欄を出さない）。その更新で和了がなかった行は null
   */
  hora_net?: number | null;
}

/** stats.jsonl の1行（1更新）から */
export interface StatsRow {
  update: number;
  time: number | null;
  elapsed: number | null;
  stage: string | null;
  /** 段の名前（"新①"〜"⑨"。CURRICULUM_V2 §9.4）。旧の実験の行には無い */
  stage_name?: string;
  kyokus: number | null;
  kyokus_per_s: number | null;
  play: PlayRates;
}

/** 評価の1つの相手との結果（a = 候補、b = 相手） */
export interface EvalVs {
  a: PlayRates & { avg_rank: number | null };
  b: PlayRates & { avg_rank: number | null };
  /** 主な差と 95% の区間（a − b） */
  diff: Record<string, { diff: number; ci95: [number, number] | null }>;
}

/** eval.jsonl の1行から */
export interface EvalRow {
  update: number;
  time: number | null;
  candidate: string;
  /** 最良のモデルの更新に使った選び方（eval.rating_mode） */
  mode: Mode | string;
  best_before: string | null;
  became_best: boolean | null;
  /** 新①・新② の門（CURRICULUM_V2 §9.3・§9.4）。これがある行の became_best は「門で前の最良に有意に勝って置き換えた」（＝ won） */
  gate?: EvalGate;
  stage_name?: string;
  /** 選び方 → 相手（"rulebot"・"best"・others：ほかの相手。③ の出発点 "s3_init/…" など、jsonl の名前のまま） → 結果 */
  by_mode: Record<string, { rulebot?: EvalVs; best?: EvalVs; others?: Record<string, EvalVs> }>;
}

/** eval.jsonl の gate の欄（CURRICULUM_V2 §9.4）。best が null は段の始め（前の最良がなく、diff・ci95 も null で won は真） */
export interface EvalGate {
  /** "hora_rate"（新①）・"reward_1b"（新②） */
  metric: string;
  best: string | null;
  diff: number | null;
  ci95: [number, number] | null;
  won: boolean;
}

/** rating.jsonl の最後の行（全打ち手の今のレーティング。選び方ごと） */
export interface RatingSnapshot {
  update: number;
  time: number | null;
  mode: string;
  /** 選び方 → 打ち手（u0001725・rulebot など） → レーティング */
  by_mode: Record<string, Record<string, number>>;
}

/** 再生できる牌譜（samples/u<更新>/<名前>.<選び方>.mjlog.jsonl と注釈がそろい、書き終わったもの） */
export interface SampleEntry {
  /** サーバーに牌譜を頼むときの名前（"u0001700/mjpy-777-68.sample"） */
  id: string;
  update: number;
  mode: Mode;
  game: string;
  time: number;
  /**
   * 牌山：same = 同じ牌山（ほかの更新でも同じ牌山で打った牌譜）、new = 毎回新しい牌山。牌譜の名前に same・fixed／fresh・new の印が
   * あればそれ、なければ同じ名前（牌山の種）が2つ以上の更新にあるかで決める（STREAM_UI §3.8）
   */
  wall?: "same" | "new";
  /** 牌譜を作るサーバーが今打った局（live）。model はその局を打ったモデル */
  live?: boolean;
  model?: string | null;
  wallSeed?: string;
}

/** events.jsonl の1行（学習の開始・再開・停止・記念のモデルの保存）と、watchdog.jsonl の watchdog_end の行。種類・更新の番号・時刻・止めた理由・見張りの終わりの status だけ（チェックポイントのパスは送らない） */
export interface TrainingEvent {
  event: string;
  update: number | null;
  time: number | null;
  /** 後戻り（rollback）の戻した先の更新 */
  to_update?: number;
  /** stop の行の止めた理由（length_end・pillar2_plateau・gate・stop_rule・manual・error。python/mjrl/src/mjrl/train.py の train） */
  reason?: string;
  /** stop の行の by（length_end の時の max_updates・max_seconds・stop_at_update、manual の時の sigint・STOP） */
  by?: string;
  /** watchdog_end の行（watchdog.jsonl から）の status（done・interrupted・low_memory・deadline_after_crash・gave_up・eval_gave_up） */
  status?: string;
}

/** curriculum.jsonl の最後の行と、その段で初めて目安に達した行（出来事の表示に使う） */
export interface CurriculumState {
  update: number;
  stage: string | null;
  target: string | null;
  reached: boolean;
  reached_at: { update: number; time: number | null } | null;
  stage_name?: string;
  /**
   * 門のある段（新①・新②）の conditions（CURRICULUM_V2 §9.4）：前の最良に続けて勝てなかった回数、次の段へ進む回数、最短の更新が済んだか。
   * 続けて勝てなかった回数は、画面で数えずにこの値を出す（数える所を 1 つにする。オーナー 2026-12-19）
   */
  gate?: { noWinStreak: number; needed: number | null; minUpdatesDone: boolean | null };
}

/**
 * stage3_watch.jsonl の1行（③ の見張り。STAGE3_PLAN §6.4。評価のたびに学習の側が測る）。値は書かれたままで、ない欄は null
 */
export interface Stage3Row {
  update: number;
  time: number | null;
  candidate: string | null;
  /** 着順の予測の当たり（rank.last_retrain）：検証の Brier・正解率と、点数の順位だけで当てたときの値 */
  rank: { brier: number | null; ruleBrier: number | null; accuracy: number | null; ruleAccuracy: number | null; version: number | null };
  /** 親の第 1 ツモの北抜き（kita_first）：北を抜く確率の平均・最大確率で抜く割合 */
  kita: { p: number | null; argmax: number | null };
  /**
   * 字牌の暗刻で 4 枚目が出たとき（yardsticks の honor_triplet_pon の split）：場面の数と、ポン・大明槓・見送りの割合（3 つで全部）。
   * split のない古い記録は null（0 ではない）
   */
  honorTriplet: { n: number | null; pon: number | null; daiminkan: number | null; pass: number | null } | null;
}

/** 差と 95% の区間（値は記録のまま） */
export interface DiffCi {
  diff: number | null;
  ci95: [number, number] | null;
}

/**
 * pillar1.jsonl の1行（柱 1：採用の比べ。CURRICULUM_V2 §17.8）。最新（candidate）と前に採用したモデル（adoptedBefore）と相手 X を同じ卓で打たせた差。
 * 値は書かれたまま、ない欄は null
 */
export interface Pillar1Row extends DiffCi {
  update: number;
  time: number | null;
  candidate: string | null;
  adoptedBefore: string | null;
  /** 比べた量の名前（"reward" など） */
  metric: string | null;
  mode: string | null;
  walls: number | null;
  adopted: boolean | null;
  /** 有意に弱いが続いた回数（この行を含む） */
  weakStreak: number | null;
  /** 後戻りを決めた行：戻す先の更新 */
  rollbackTo: number | null;
  /** 何回続けて弱いと後戻りするか（行にあれば。③ の記録にはなく、pillars/meta.json の p3_after から読む） */
  p3After: number | null;
  stage_name?: string;
}

/** pillar2.jsonl の1行（柱 2：伸びと忘れの見張り）。過去の自分の相手の平均との差・RuleBot との差・直近の点の傾き */
export interface Pillar2Row {
  update: number;
  time: number | null;
  metric: string | null;
  walls: number | null;
  /** 過去の自分の相手（RuleBot 以外）の平均との差。opponents は相手の名前 */
  selfAvg: (DiffCi & { opponents: string[] }) | null;
  rulebot: DiffCi | null;
  /** 直近の点の傾き（点がそろってから）。span：何更新あたりの傾きか、eps：止まったとみなす上の端の線（行になければ null） */
  slope: { points: number[]; slope: number | null; ci95: [number, number] | null; eps: number | null; stop: boolean; span: number | null } | null;
  stage_name?: string;
}

/** pillars/meta.json（③ の間だけ学習が 1 回書く。行に欄がないときに使う） */
export interface PillarMeta {
  span: number | null;
  p3After: number | null;
  eps: number | null;
  /** 傾きを出すのに要る点の数 */
  points: number | null;
  /** config.json の reward.score_scale（fever_score ＝ レーキの後の点の差 ÷ score_scale の割る数。CURRICULUM_V2 §17.8.19）。読めなければ null */
  scoreScale: number | null;
}

/** behavior.jsonl の1行（評価のたびの打ち方の指標。RL_TRAINING §14.1）。値が null はその判断が1回もなかった */
export interface BehaviorRow {
  update: number;
  time: number | null;
  candidate: string | null;
  riichi: { p: number | null; byWait: Record<string, number | null>; byDamaYaku: { yes: number | null; no: number | null } };
  tenpaiMaxWait: number | null;
  pon: { yakuFixed: number | null; noYakuFixed: number | null; afterPonBest: number | null; yakulessEnd: number | null };
  defense: { notGenbutsu: number | null; dealInToRiichi: number | null };
  /**
   * フィーバーのルールの卓だけ（behavior.jsonl の fever の欄、学習の 91d6d9ed・2bac32d5。オーナー 2026-12-26）。値は割合（p）か平均（mean）のまま。
   * 行にない欄は undefined（画面に出さない）、欄があって値が null は「—」
   */
  fever?: FeverBehavior;
  /**
   * 出す指標の key（src/behavior.ts の METRICS と立直の下の riichi_wait・riichi_yaku）。設定の behavior_metrics にこの実験のルール
   * （config.json の env.rules）の一覧があるときだけ付く：一覧にあって、この行に欄があるもの（オーナー 2026-12-25）。ないときは全部出す（今まで）
   */
  show?: string[];
}

/**
 * フィーバーの指標の 1 行（behavior.jsonl の fever の欄のある行、または ② の behavior_fever.jsonl の行〔behavior.jsonl と同じ形：update・candidate・time・fever〕）。
 * show は BehaviorRow と同じ（設定の一覧のうち、この行に欄があるもの）
 */
export interface FeverRow {
  update: number;
  time: number | null;
  candidate: string | null;
  fever: FeverBehavior;
  show?: string[];
}

/** behavior.jsonl の fever の欄（measure.py の fever_summary）から画面に出すもの。riichi_fever_x_dama_han は細かすぎるので読まない（オーナー 2026-12-26） */
export interface FeverBehavior {
  /** 立直の確率をダマの翻で：役なし・1 翻（昇格して 10 翻）・2 翻以上 */
  byDamaHan?: { noYaku: number | null; oneHan: number | null; twoPlus: number | null };
  /** 相手の立直がある時・ない時の立直の確率 */
  oppRiichi?: { opp: number | null; none: number | null };
  /** フィーバーの条件がそろう手・そろわない手の立直の確率 */
  feverReady?: { ready: number | null; none: number | null };
  /** 抜ける時に抜く確率（1m・Fm・Bm・N・all） */
  nuki?: Record<"1m" | "Fm" | "Bm" | "N" | "all", number | null>;
  feverRate?: number | null;
  winsPerFeverKyoku?: number | null;
  horaRate?: number | null;
  dealInRate?: number | null;
  /** 和了 1 回あたりの点・放銃 1 回あたりの失点（レーキの後） */
  pointsPerHora?: number | null;
  lossPerDealIn?: number | null;
}

/** rating_lineage.jsonl の最後の行（実験をつないだレーティング。RL_TRAINING §12.1）。名前は「<実験>/u<7桁>」と rulebot */
export interface LineageSnapshot {
  update: number;
  time: number | null;
  mode: string;
  runs: string[];
  links: Record<string, string>;
  by_mode: Record<string, Record<string, number>>;
}

/** 配信用の牌譜を作るサーバーが今打った1局（/api/gen/next。STREAM_UI §2.3） */
export interface GenGame {
  id: string | null;
  log: string;
  annot: string;
  model: string | null;
  mode: Mode;
  /** 牌山の種（同じ牌山の局を続けて流さないための確かめ） */
  wallSeed: string;
  /** 作った時刻（秒） */
  created: number | null;
  stage: string | null;
  /** 段の名前（「①-b」） */
  stageLabel: string | null;
  /** 配信のサーバーが覚えておく名前（/api/log?id= で牌譜をもう一度読める。直近 30 局） */
  key?: string;
}

/** 配信用の牌譜を作るサーバーの様子（/api/gen/status） */
/** 牌譜を作るサーバーの状態（STREAM_GEN.md §4 の /api/status から、画面で使う欄だけ） */
export interface GenStatus {
  model: string | null;
  stageLabel: string | null;
  /** 作り置きの局の数 */
  ready: number | null;
  generated: number | null;
  /** 最後に局を作った時刻（秒） */
  lastGenerated: number | null;
  /** 直近のエラーの文（パスは向こうで伏せてある） */
  lastError: string | null;
}

/** 実験の始まりのモデル（init_from）の元：どの実験のどの更新か（server/origin.ts。pool@u0 の見せ方、STREAM_UI §3.3） */
export interface ModelOrigin {
  run: string;
  update: number;
}

export type ServerMessage =
  /** runs：指定した実験の名前（config.json の name）を指定の順に。最後が今の実験（牌譜はそこから） */
  | { type: "hello"; runs: (string | null)[]; defaultMode: Mode; gen: boolean }
  // run：その実験の番号（runs の中の位置）
  | { type: "stats"; run: number; reset: boolean; rows: StatsRow[] }
  | { type: "eval"; run: number; reset: boolean; rows: EvalRow[] }
  | { type: "rating"; run: number; latest: RatingSnapshot | null }
  | { type: "curriculum"; run: number; latest: CurriculumState | null }
  | { type: "samples"; list: SampleEntry[] }
  | { type: "events"; run: number; reset: boolean; rows: TrainingEvent[] }
  | { type: "behavior"; run: number; reset: boolean; rows: BehaviorRow[] }
  | { type: "stage3"; run: number; reset: boolean; rows: Stage3Row[] }
  /** ② の behavior_fever.jsonl（評価の行とは別に snap の更新ごと。ファイルがなければ行なし） */
  | { type: "behaviorFever"; run: number; reset: boolean; rows: FeverRow[] }
  /** 柱の形の評価（CURRICULUM_V2 §17.8）。pillar1.jsonl がある実験は柱の形 */
  | { type: "pillar1"; run: number; reset: boolean; rows: Pillar1Row[] }
  | { type: "pillar2"; run: number; reset: boolean; rows: Pillar2Row[] }
  | { type: "pillarMeta"; run: number; meta: PillarMeta | null }
  | { type: "lineage"; run: number; latest: LineageSnapshot | null }
  /** origin：始まりのモデルの元（たどれなければ null）。実験ごとに 1 回だけたどる */
  | { type: "origin"; run: number; origin: ModelOrigin | null };

/** 画面に出す段の名前：stage_name（"新①" など、CURRICULUM_V2 §9.4）があればそれ、なければ stage から（旧の実験） */
export function stageText(stage: string | null | undefined, name?: string | null): string {
  return name ? name : stageLabel(stage);
}

/** 段の名前（"1a" → "①-a"） */
export function stageLabel(stage: string | null | undefined): string {
  if (!stage) return "—";
  const m = /^(\d)([a-z]?)$/.exec(stage);
  if (!m) return stage;
  const circled = "⓪①②③④⑤⑥⑦⑧⑨"[Number(m[1])] ?? m[1];
  return m[2] ? `${circled}-${m[2]}` : circled!;
}
