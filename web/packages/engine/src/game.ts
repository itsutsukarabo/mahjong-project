// 対戦モードの画面の側の受け口（GAME_PROTOCOL）。局を進める側（game-worker.ts）に start・act・log を送り、update などを受け取る。
// Phase 3 で対戦サーバーに置き換えるときは、同じ形のメッセージを WebSocket でやり取りする別の実装に替える。
import type { GameAuto } from "./auto";
import { DEFAULT_PACING, type Pacing, type PacingStats } from "./pacing";
import type { BasicForm, CrashRecord, GameConfig, GameLength, GameMessage, GameRequest, GameRules, HumanReply, ModelCheck, OpponentSpec, RebuildResult, RulesEdited, RulesRead, RulesShape, RulesSpec, RulesView, SelfplayResult, TileOp, TileSetRow, TilesCsvRead, TilesView, TimingSummary, VerifyReport } from "./game-protocol";
import type { WinAt } from "./win-wait";

/** 行動に付けて送る、判断の番号と画面の側の時間（GAME_UI §9.16-6・§9.18） */
export type ReplyMeta = Omit<HumanReply, "action" | "at">;

export class GameClient {
  private worker: Worker;
  private listeners: ((m: GameMessage) => void)[] = [];
  /** check_models の問い合わせの番号（返事と突き合わせる） */
  private modelsAsked = 0;
  /** 局を進める側が止まった理由（止まった後の頼みは答えが来ないので、すぐ断る） */
  private stopped: string | null = null;

  constructor() {
    this.worker = new Worker(new URL("./game-worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (ev: MessageEvent<GameMessage>) => this.emit(ev.data);
    // 局を進める側そのものが止まった（読み込めない・捕まえていない例外）：その対局は続けられない（GAME_PROTOCOL §5、第10版）
    this.worker.onerror = (ev: ErrorEvent) => {
      ev.preventDefault();
      this.stopped = ev.message || "the game worker stopped";
      this.emit({ type: "error", message: this.stopped, fatal: true, cause: "worker" });
    };
    this.worker.onmessageerror = () => this.emit({ type: "error", message: "a message from the game worker could not be read", fatal: true, cause: "worker" });
  }

  private emit(m: GameMessage): void {
    for (const l of [...this.listeners]) l(m);
  }

  private send(r: GameRequest): void {
    this.worker.postMessage(r);
  }

  /** update・rejected・error を受け取る */
  onMessage(f: (m: GameMessage) => void): void {
    this.listeners.push(f);
  }

  private once<T extends GameMessage["type"]>(type: T, mine: (m: Extract<GameMessage, { type: T }>) => boolean = () => true): Promise<Extract<GameMessage, { type: T }>> {
    return new Promise((resolve, reject) => {
      if (this.stopped !== null) return reject(new Error(this.stopped));
      const f = (m: GameMessage) => {
        if ((m.type === type && mine(m as Extract<GameMessage, { type: T }>)) || m.type === "error") {
          this.listeners = this.listeners.filter((x) => x !== f);
          if (m.type === "error") reject(new Error(m.message));
          else resolve(m as Extract<GameMessage, { type: T }>);
        }
      };
      this.listeners.push(f);
    });
  }

  /** opponents：相手の席（絶対席番号）→ 打ち手。pacing：待ちの長さ。modelBase：モデルのフォルダの親の URL（…/models/） */
  start(config: GameConfig, opponents: Record<number, OpponentSpec>, pacing: Pacing = DEFAULT_PACING, modelBase = "", auto?: GameAuto): void {
    this.send({ op: "start", config, opponents: Object.fromEntries(Object.entries(opponents)), pacing, modelBase, ...(auto ? { auto } : {}) });
  }

  /** 4 つの切り替えが変わった（局を進める側が持つ。GAME_PROTOCOL §5.6） */
  auto(a: GameAuto): void {
    this.send({ op: "auto", auto: a });
  }

  /**
   * manifest.json（本文）ごとに、この対局で使えるか（エンジンが確かめる）と、そのルールの卓の形（人数・チー・北抜き）。
   * rules が `{base, edits}` なら長さはルールの table.length（length は渡さない：GAME_PROTOCOL §2 第29版）
   */
  async checkModels(manifests: Record<string, string>, length: GameLength = "single", rules?: RulesSpec): Promise<{ results: Record<string, ModelCheck>; shape: RulesShape }> {
    // 番号で返事と突き合わせる（ルールを続けて替えると問い合わせが重なり、種類だけで受けると先に着いた返事を両方が受けた。2026-12-26）
    const id = ++this.modelsAsked;
    const p = this.once("models", (m) => m.id === id);
    this.send({ op: "check_models", manifests, length: typeof rules === "object" ? "" : length, rules, id });
    const { results, shape } = await p;
    return { results, shape };
  }

  /** 基本設定の窓の形（出し方の表の order と basic。GAME_PROTOCOL §2 第29版） */
  async rulesBasic(): Promise<BasicForm[]> {
    const id = ++this.modelsAsked;
    const p = this.once("rules_basic", (m) => m.id === id);
    this.send({ op: "rules_basic", id });
    return (await p).forms;
  }

  /** 詳細設定の窓の中身（詳細設定のない基本は null）と、そのルールの全部の値 */
  async rulesView(base: GameRules, edits: Record<string, unknown>): Promise<{ view: RulesView | null; full: Record<string, Record<string, unknown>> }> {
    const id = ++this.modelsAsked;
    const p = this.once("rules_view", (m) => m.id === id);
    this.send({ op: "rules_view", base, edits, id });
    const { view, full } = await p;
    return { view, full };
  }

  /** ルールの文字列を作る（GAME_RULES_EDIT §5） */
  async rulesStringOut(base: GameRules, edits: Record<string, unknown>): Promise<string> {
    const id = ++this.modelsAsked;
    const p = this.once("rules_string", (m) => m.id === id);
    this.send({ op: "rules_string_out", base, edits, id });
    return (await p).text;
  }

  /** ルールの文字列を読む（読めなければ理由。何も変えない） */
  async rulesStringIn(text: string): Promise<RulesRead> {
    const id = ++this.modelsAsked;
    const p = this.once("rules_string_read", (m) => m.id === id);
    this.send({ op: "rules_string_in", text, id });
    return (await p).result;
  }

  /** 詳細設定の 1 つの項目を変える（直した項目は fixed、断りは refused） */
  async rulesEdit(base: GameRules, edits: Record<string, unknown>, key: string, value: unknown): Promise<RulesEdited> {
    const id = ++this.modelsAsked;
    const p = this.once("rules_edited", (m) => m.id === id);
    this.send({ op: "rules_edit", base, edits, key, value, id });
    return (await p).result;
  }

  /** 牌の設定のまとまりの 1 つの変更（答えは rulesEdit と同じ形：GAME_TILES_UI §1.3） */
  async tilesEdit(base: GameRules, edits: Record<string, unknown>, tileOp: TileOp): Promise<RulesEdited> {
    const id = ++this.modelsAsked;
    const p = this.once("rules_edited", (m) => m.id === id);
    this.send({ op: "tiles_edit", base, edits, tileOp, id });
    return (await p).result;
  }

  /** 今の牌の表（詳細設定のない基本でも。対局中のパネルの「この対局の牌」：GAME_TILES_UI §4） */
  async tilesView(base: GameRules, edits: Record<string, unknown>): Promise<TilesView> {
    const id = ++this.modelsAsked;
    const p = this.once("tiles_view", (m) => m.id === id);
    this.send({ op: "tiles_view", base, edits, id });
    return (await p).view;
  }

  /** 牌の設定の行を CSV の文字列に（BOM なし・CRLF：GAME_TILES_UI §2） */
  async tilesCsvOut(rows: TileSetRow[]): Promise<string> {
    const id = ++this.modelsAsked;
    const p = this.once("tiles_csv", (m) => m.id === id);
    this.send({ op: "tiles_csv_out", rows, id });
    return (await p).text;
  }

  /** CSV を読む（読めない行があれば全部の行の番号と理由。何も変えない：GAME_TILES_UI §2.3） */
  async tilesCsvIn(text: string): Promise<TilesCsvRead> {
    const id = ++this.modelsAsked;
    const p = this.once("tiles_csv_read", (m) => m.id === id);
    this.send({ op: "tiles_csv_in", text, id });
    return (await p).result;
  }

  /** テスト用：モデルの fixture で、観測と推論が書き出しのときと同じか */
  async verifyModel(id: string, modelBase: string): Promise<VerifyReport> {
    const p = this.once("verify");
    this.send({ op: "verify_model", id, modelBase });
    return (await p).report;
  }

  /** モデルが打った判断の時間と、今の対局の待ちの記録（対局の途中では断られる） */
  async timing(): Promise<TimingSummary & { pacing: PacingStats }> {
    const p = this.once("timing");
    this.send({ op: "timing" });
    const r = await p;
    return { ...r.summary, pacing: r.pacing };
  }

  /** テスト用：対局の時計を、テストが進める時計にする・進める（GAME_PROTOCOL の test_clock） */
  async testClock(by: number | "next"): Promise<{ now: number; asked: boolean }> {
    const p = this.once("test_clock");
    this.send({ op: "test_clock", by });
    const { now, asked } = await p;
    return { now, asked };
  }

  /** 結果の窓の OK（番号は win_wait のまま） */
  winOk(at: WinAt): void {
    this.send({ op: "win_ok", kyoku_idx: at.kyoku_idx, event_idx: at.event_idx });
  }

  /** 人の行動（人の表記） */
  act(action: string, meta: ReplyMeta = {}): void {
    this.send({ op: "act", action, ...meta });
  }

  /** 全抜き（"all"）か、選んだ牌をまとめて抜く。拒まれたら rejected（action は "nuki"） */
  nuki(tiles: "all" | string[], meta: ReplyMeta = {}): void {
    this.send({ op: "nuki", tiles, ...meta });
  }

  /** 選択肢を描いた（持ち時間はこの時から数える） */
  shown(decision: number): void {
    this.send({ op: "shown", decision });
  }

  /** 一時停止（局を進める側も止める）と、続ける */
  pause(): void {
    this.send({ op: "pause" });
  }
  resume(): void {
    this.send({ op: "resume" });
  }

  /** 考えた時間の記録（JSONL。終わってからだけ） */
  async timingLog(): Promise<string> {
    const p = this.once("timing_log");
    this.send({ op: "timing_log" });
    return (await p).text;
  }

  /** 全情報版の牌譜（終わってからだけ） */
  async finishedLog(): Promise<string> {
    const p = this.once("log");
    this.send({ op: "log" });
    return (await p).text;
  }

  /** テスト用：Worker の中で RuleBot 同士を回す */
  async selfplay(games: number, seed: number, seats?: OpponentSpec[], modelBase?: string, length?: GameLength, rules?: GameRules): Promise<SelfplayResult> {
    const p = this.once("selfplay");
    this.send({ op: "selfplay", games, seed, seats, modelBase, length, rules });
    return (await p).result;
  }

  /** 落ちたときの記録から全情報版の牌譜を作り直す（作り直す道具だけが使う。GAME_UI §9.23） */
  async rebuild(record: CrashRecord, modelBase: string): Promise<RebuildResult> {
    const p = this.once("rebuilt");
    this.send({ op: "rebuild", record, modelBase });
    return (await p).result;
  }

  terminate(): void {
    this.worker.terminate();
  }
}

/** 16 進の乱数（crypto.getRandomValues） */
export function randomHex(bytes: number): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** 新しい対局の設定：種・塩・人の席は crypto.getRandomValues（GAME_PROTOCOL §3）。テストでは種と席を決められる */
export function newGameConfig(opts: { seed?: string | null; humanSeat?: number | null; names: { human: string; opponent: string }; engineGit: string; seats: number }): GameConfig {
  const seed = opts.seed ?? `0x${randomHex(8)}`;
  const seatByte = new Uint8Array(1);
  crypto.getRandomValues(seatByte);
  // 席の数はルールの人数（rules_shape の num_players）。256 は 3 でも 4 でも割り切れないが、偏りは 1 % 未満（三麻は前と同じ値）
  const human = opts.humanSeat ?? seatByte[0]! % opts.seats;
  const players = Array.from({ length: opts.seats }, (_, s) => (s === human ? opts.names.human : opts.names.opponent));
  return { seed, human_seat: human, salt: randomHex(16), game_id: `game-${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${randomHex(4)}`, players, engine_git: opts.engineGit };
}
