// 対局 1 つ（GAME_UI §10.2.11、GAME_PROTOCOL §5.6）：エンジン（TableSession）と輪（@mj/engine の runTable）を動かし、席ごとの受け口につなぐ。
// - 待ち（Pacer）はサーバーが持ち、範囲もサーバーが決める（PACING）。画面から範囲は受けない
// - 送る前に guard.ts で、その席の席視点版かを確かめる。違えば送らずに対局を止め、全員に「続けられない」とだけ伝える
// - 種・塩はサーバーの乱数。だれにも送らない（終わった後の全情報版の牌譜にだけ入る）
// - 自分から「退出」した席は、すぐ代わりの打ち手（quit）。切れた席は、その判断の持ち時間（1 手と予備）の間は待ち、過ぎたらその判断から代わりの打ち手（RuleBot）が打つ。続けて 3 回時間切れの席も、次の判断から代わり。
//   人が戻ったら、次の判断から返す。打った所は牌譜の standins に書く（オーナーの決定 2026-12-16）
// - 人が全員切れたら、代わりの打ち手で少しだけ続け、だれも戻らなければ止める
import { type GameAuto, SeatAutos } from "@mj/engine/auto";
import { paceOf, type SeatPace } from "@mj/engine/pace";
import { randomBytes } from "node:crypto";
import type { GameMessage, GameUpdate, HumanReply, TimingLine } from "@mj/engine/game-protocol";
import { type Clock, DEFAULT_PACING, Pacer, type Pacing, realClock } from "@mj/engine/pacing";
import type { Standin, StandinReason } from "@mj/engine/standins";
import type { Opponent } from "@mj/engine/policy";
import { runTable, type StandinLine, type TableEngine, type TableReply } from "@mj/engine/table-loop";
import type { WindowWaits, WinAt } from "@mj/engine/win-wait";
import { tableSession } from "./engine.ts";

/** 配牌の時の往復の測り（画面の受け口がすぐ pong を返す） */
export type PingMessage = { type: "ping"; n: number };
import { checkUpdate, LeakError } from "./guard.ts";
import { InferError, InferLate, type Models } from "./models.ts";
import type { GameEnd, GameRecord } from "./records.ts";
import type { Room } from "./rooms.ts";

/** 続けて何回時間切れになったら代わりの打ち手にするか（オーナーの決定 2026-12-16） */
export const TIMEOUTS_TO_STANDIN = 3;
/** 人が全員切れてから、対局を止めるまで */
export const ALL_GONE_MS = 60_000;

export interface MatchOptions {
  engineGit: string;
  /** 学習したモデル（AI の席に選べるもの。なければ RuleBot だけ） */
  models?: Pick<Models, "list" | "refusal" | "problems" | "fits" | "opponent" | "waits"> & Partial<Pick<Models, "inferStatus">>;
  /** 待ちの範囲（既定は 1 人の対局と同じ。テストだけが替える） */
  pacing?: Pacing;
  clock?: Clock;
  /** 結果の窓の長さ（テストだけが替える。既定は ③-3・③-4 の決まり：@mj/engine の WINDOW_WAITS） */
  waits?: WindowWaits;
  allGoneMs?: number;
  /** 内側の例外の記録（牌・鍵は入れない） */
  log?: (line: string) => void;
  /** 終わった・止まった対局をサーバーに残す（records.ts）。中身は全情報版なので、だれにも送らない */
  record?: (g: GameRecord) => void;
  /** テスト用：種を決める・エンジンを包む（送る前の確かめが止めることを見る） */
  seed?: string;
  wrap?: (e: TableEngine) => TableEngine;
}

type Meta = Omit<HumanReply, "action" | "at">;

interface Waiting {
  resolve: (r: TableReply) => void;
}

export class Match {
  private readonly session: ReturnType<typeof tableSession>;
  private readonly seats: number[];
  private readonly clock: Clock;
  private readonly waiting = new Map<number, Waiting>();
  /** 受け口のない席 */
  private readonly gone = new Set<number>();
  /** 代わりの打ち手が打つ席と、そのわけ */
  private readonly away = new Map<number, StandinReason>();
  /** 代わりになったことを、まだほかの人に知らせていない席（その席の次のツモか局の終わりまで） */
  private readonly untold = new Set<number>();
  /** 続けて時間切れになった数 */
  private readonly late = new Map<number, number>();
  /** 席に送った最後の予備の残り */
  private readonly reserve = new Map<number, number>();
  /** 全員が切れた回（待っている間に戻ったら、前の待ちを無効にする） */
  private emptied = 0;
  private readonly cursor = new Map<number, number>();
  /** 席に送った最後の判断の番号 */
  private readonly asked = new Map<number, number>();
  /** 人の席の 4 つの切り替え（輪が読む） */
  private readonly autos = new SeatAutos();
  private readonly shownAt = new Map<string, number>();
  private readonly shownWait = new Map<string, (t: number) => void>();
  /**
   * 結果の窓（和了・流局のたび。GAME_PROTOCOL §5.9）：どの行か・OK を付けたか・全員が押した時の受け口・最後に送った残り。窓の間だけ。
   * 戻った人には last を送り直す
   */
  private win: { at: WinAt; ok: boolean; done: () => void; last: GameMessage | null } | null = null;
  private readonly winSeats = new Set<number>();
  private readonly standins: Standin[] = [];
  private stopped = false;
  private fullLog: string | null = null;
  private readonly gameId: string;
  private readonly startedAt = new Date().toISOString();
  /** 考えた時間の記録（GAME_UI §9.18・§10.2.20）。サーバーの中だけ */
  private readonly timing: (TimingLine | StandinLine)[] = [];
  private readonly room: Room;
  private readonly post: (seat: number, m: GameMessage | PingMessage) => void;
  private readonly tell: (seat?: number) => void;
  private readonly opts: MatchOptions;

  /** tell：席の一覧（代わりの打ち手か）が変わった。seat があれば、その席の人にだけ送る */
  constructor(room: Room, post: (seat: number, m: GameMessage | PingMessage) => void, tell: (seat?: number) => void, opts: MatchOptions) {
    this.room = room;
    this.post = post;
    this.tell = tell;
    this.opts = opts;
    this.clock = opts.clock ?? realClock;
    this.seats = room.seats.flatMap((s, i) => (s.kind === "human" ? [i] : []));
    const id = `online-${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${randomBytes(4).toString("hex")}`;
    this.gameId = id;
    this.timing.push({ type: "timing_start", format: "mj-timing/2", game_id: id, started_at: this.startedAt, human_seats: this.seats, time: room.time });
    this.session = tableSession(
      {
        seed: opts.seed ?? `0x${randomBytes(8).toString("hex")}`,
        salt: randomBytes(16).toString("hex"),
        game_id: id,
        players: room.seats.map((s) => (s.kind === "human" ? (s.name ?? "?") : (s.model ?? "RuleBot"))),
        engine_git: opts.engineGit,
        // 第29版の {base, edits}：長さ・持ち時間もルールの値（Worker の start.config と同じ形）
        rules: room.rules,
      },
      this.seats,
    );
  }

  get over(): boolean {
    return this.fullLog !== null;
  }

  /** 席 seat を代わりの打ち手が打っているか（viewer に見せてよい範囲で） */
  standingIn(seat: number, viewer: number): boolean {
    return this.away.has(seat) && (seat === viewer || !this.untold.has(seat));
  }

  /** 対局を最後まで進める */
  async run(): Promise<void> {
    const s = this.session;
    const engine = this.opts.wrap?.(s as unknown as TableEngine) ?? (s as unknown as TableEngine);
    const pacer = new Pacer(this.opts.pacing ?? DEFAULT_PACING, this.clock);
    try {
      const bot: Opponent = { name: "RuleBot", choose: async (i) => s.rulebot(i.seat) };
      const ai = this.room.seats.map((x) => (x.kind === "ai" && x.model !== null ? this.opts.models!.opponent(x.model, this.gameId) : null));
      await runTable(engine, this.seats, (seat) => ai[seat] ?? bot, pacer, {
        // サーバーの中で数えるだけ（だれにも送らない）
        aiDone: (x) => x.seats.some((i) => ai[i]) && this.opts.models!.waits.add(x),
        post: (seat, m) => this.send(seat, m),
        human: (seat, decision) =>
          new Promise((resolve) => {
            if (this.away.has(seat)) {
              this.standinPlays(seat, decision);
              // 1 手ごとに、ほかの受け口の中身を先に見る（代わりの打ち手が続けて打つ間も、サーバーを止めない）
              setImmediate(() => resolve({ standin: true }));
            } else {
              this.personPlays(seat);
              this.waiting.set(seat, { resolve });
            }
          }),
        cancelHuman: (seat) => {
          this.waiting.delete(seat);
          if (!this.gone.has(seat)) return;
          // 切れたまま持ち時間が過ぎた：この判断から代わり。替わった時が判断の時なので、ほかの人に知らせるのは時間切れと同じく遅らせる
          this.away.set(seat, "disconnected");
          this.untold.add(seat);
          this.standinPlays(seat, this.asked.get(seat)!);
          return { standin: true };
        },
        shown: (seat, d) =>
          new Promise((resolve) => {
            const t = this.shownAt.get(`${seat}:${d}`);
            if (t !== undefined) resolve(t);
            else this.shownWait.set(`${seat}:${d}`, resolve);
          }),
        windowOpen: (at, ok) =>
          new Promise((done) => {
            this.winSeats.clear();
            this.win = { at, ok, done, last: null };
            if (ok) this.checkWin();
          }),
        windowClosed: (at, pressed) => this.windowClosed(at, pressed),
        waits: this.opts.waits,
        alive: () => !this.stopped,
        record: (line) => void this.timing.push(line),
        autos: this.autos,
      }, this.clock);
      if (!this.stopped) {
        const rows = this.standinRows();
        this.fullLog = rows === undefined ? s.finished_log() : s.finished_log_with_standins(rows);
        this.keep("finished", this.fullLog);
      }
    } catch (e) {
      const late = this.stopped;
      this.stopped = true;
      this.opts.log?.(`match ${this.gameId} stopped: ${e instanceof LeakError ? "LEAK " : ""}${e instanceof Error ? e.message : String(e)}`);
      // もう止めた対局（全員が切れた・サーバーを止めた）：記録は止めた時に残してある
      if (late) return;
      this.keep(e instanceof LeakError ? "leak" : e instanceof InferError ? "model_error" : "error");
      // 理由は送らない（中身から、ほかの席のことが分かるかもしれない）。AI が打てなくなったことだけは分ける（黙って RuleBot に替えない。GAME_UI §10.2.19）
      for (const seat of this.seats) if (!this.gone.has(seat)) this.post(seat, { type: "error", message: "the game cannot go on", fatal: true, cause: e instanceof InferError ? "model" : "game", ...(e instanceof InferLate ? { late: true as const } : {}) });
    } finally {
      // 部屋の状態（待機に戻す）は hub が決める
      try {
        s.free();
      } catch (e) {
        // エンジンが例外で壊れていると、片付けも例外になる。ここで受けないと、サーバーごと（ほかの卓も）落ちる
        this.opts.log?.(`match ${this.gameId}: the engine could not be freed (${e instanceof Error ? e.message : String(e)})`);
      }
    }
  }

  /** 代わりの打ち手の一覧（LOG_FORMAT §4.1 の形と順）。なければ undefined */
  private standinRows(): string | undefined {
    if (!this.standins.length) return undefined;
    return JSON.stringify([...this.standins].sort((x, y) => x.after[0] - y.after[0] || x.after[1] - y.after[1] || x.seat - y.seat));
  }

  /** 記録に残す。log がなければ、今の時点までの牌譜をエンジンに出させる（エンジンが壊れていれば、牌譜なしで残す） */
  private keep(end: GameEnd, log: string | null = null): void {
    if (log === null)
      try {
        log = this.session.server_log(this.standinRows());
      } catch (e) {
        this.opts.log?.(`match ${this.gameId}: no log (${e instanceof Error ? e.message : String(e)})`);
      }
    const { rules } = this.room;
    const ended_at = new Date().toISOString();
    this.result = { game_id: this.gameId, rules, ended_at, end, log };
    this.opts.record?.({ game_id: this.gameId, rules, started_at: this.startedAt, ended_at, end, log, timing: `${this.timing.map((l) => JSON.stringify(l)).join("\n")}\n` });
  }

  /** 終わった・止まった対局（② の「この部屋で打った対局」に入れる。牌譜は全情報版）。走っている間は null */
  result: { game_id: string; rules: Room["rules"]; ended_at: string; end: GameEnd; log: string | null } | null = null;

  /** 終局の時に、代わりの打ち手が打っている人の席か、切れている人の席があるか（③-5 の「もう 1 ゲーム！」をすぐ「そろわない」にする） */
  anyAway(): boolean {
    return this.seats.some((x) => this.gone.has(x) || this.away.has(x));
  }

  /** 途中で止めて、そこまでを残す */
  halt(end: "abandoned" | "server_stopped"): void {
    if (this.over || this.stopped) return;
    this.stopped = true;
    this.keep(end);
    this.win?.done();
    // 待っている判断があれば、輪をすぐ終わらせる（止まった対局では、この答えは使われない）
    for (const w of this.waiting.values()) w.resolve({ standin: true });
    this.waiting.clear();
  }

  private send(seat: number, m: GameMessage): void {
    if (this.stopped) return;
    if (m.type === "update") {
      const { type: _, ...u } = m;
      const mine = (JSON.parse(this.session.humans()) as [number, string[]][]).find(([x]) => x === seat)?.[1] ?? null;
      const at = this.cursor.get(seat) ?? 0;
      checkUpdate(seat, u as GameUpdate, mine, at);
      this.cursor.set(seat, at + u.events.length);
      if (m.decision !== null) this.asked.set(seat, m.decision);
    } else if (m.type === "win_wait") {
      if (this.win) this.win.last = m;
    } else if (m.type !== "clock" && m.type !== "rejected") throw new LeakError(`${m.type} is not sent during a game`);
    // 配牌を配った時に往復を測る（pace.ts。どの席にも同じ時に送るので、手牌・判断には関係がない）
    if (m.type === "update" && !this.gone.has(seat)) for (const e of m.events) if (e.type === "kyoku_start") this.ping(seat, Number(e.kyoku_idx));
    // 時間切れで替わったことは、この席のツモ・局の終わりの行と一緒に知らせる（その場で知らせると、鳴けた・和了れたことが分かる）
    if (m.type === "update") for (const x of this.untold) if (m.events.some((e) => e.type === "kyoku_end" || (e.type === "tsumo" && e.actor === x))) (this.untold.delete(x), this.tell());
    if (!this.gone.has(seat)) this.post(seat, m);
    if (m.type !== "clock") return;
    this.reserve.set(seat, m.reserve);
    // 切れている席の時間切れは cancelHuman が受ける
    if (!m.timed_out || this.away.has(seat) || this.gone.has(seat)) return;
    const n = (this.late.get(seat) ?? 0) + 1;
    this.late.set(seat, n);
    if (n < TIMEOUTS_TO_STANDIN) return;
    this.away.set(seat, "timeouts");
    this.untold.add(seat);
    this.tell(seat);
  }

  private reply(seat: number, r: (at: number) => TableReply, what: string): void {
    const w = this.waiting.get(seat);
    if (!w) return this.post(seat, { type: "rejected", action: what, message: "no decision is waiting for you" });
    this.waiting.delete(seat);
    this.late.set(seat, 0);
    w.resolve(r(this.clock.now()));
  }

  act(seat: number, action: string, meta: Meta): void {
    this.reply(seat, (at) => ({ ...meta, action, at }), action);
  }

  nuki(seat: number, tiles: "all" | string[], meta: Meta): void {
    this.reply(seat, (at) => ({ ...meta, nuki: tiles, at }), "nuki");
  }

  /** 画面が選択肢を描いた。今の判断の 1 回目だけ（まだ送っていない番号・前の番号は捨てる） */
  /** 往復の測り：送った時刻（番号 → 席・局・時刻） */
  private readonly pings = new Map<number, { seat: number; kyoku_idx: number; at: number }>();
  private pingNo = 0;

  private ping(seat: number, kyoku_idx: number): void {
    const n = ++this.pingNo;
    this.pings.set(n, { seat, kyoku_idx, at: this.clock.now() });
    // update の後に送る（同じ受け口なので、届く順も update の後）
    queueMicrotask(() => {
      if (!this.stopped && !this.gone.has(seat)) this.post(seat, { type: "ping", n });
    });
  }

  /** 往復の答え（その席に送った番号だけ。2 回目・ほかの席の番号は捨てる）。記録（timing）に ping の行を足す */
  pong(seat: number, n: number): void {
    const p = this.pings.get(n);
    if (!p || p.seat !== seat) return;
    this.pings.delete(n);
    this.timing.push({ type: "ping", seat, kyoku_idx: p.kyoku_idx, ms: Math.round((this.clock.now() - p.at) * 10) / 10 });
  }

  /** 人の席ごとの ping と平均の秒数（オーナーだけが見る：/status と記録。pace.ts） */
  pace(): { game_id: string; over: boolean; seats: SeatPace[] } {
    return { game_id: this.gameId, over: this.over || this.stopped, seats: paceOf(this.timing as TimingLine[]) };
  }

  /** 4 つの切り替えが届いた（GAME_PROTOCOL §5.6）。今その席が待っている判断の答えが決まれば、その答えで進む */
  auto(seat: number, a: GameAuto): void {
    if (this.seats.includes(seat)) this.autos.set(seat, a);
  }

  shown(seat: number, decision: number): void {
    const key = `${seat}:${decision}`;
    if (this.asked.get(seat) !== decision || this.shownAt.has(key)) return;
    const t = this.clock.now();
    this.shownAt.set(key, t);
    this.shownWait.get(key)?.(t);
    this.shownWait.delete(key);
  }

  /** 結果の窓の OK（③-3）。押したことは、本人を含めてだれにも送らない。OK のない窓・前の窓への遅れた OK は捨てる */
  winOk(seat: number, at: WinAt): void {
    if (!this.win?.ok || this.win.at.kyoku_idx !== at.kyoku_idx || this.win.at.event_idx !== at.event_idx) return;
    this.winSeats.add(seat);
    this.checkWin();
  }

  /** 切れた席・代わりの打ち手の席は、押したものとして数える（待たせない） */
  private checkWin(): void {
    if (this.win?.ok && this.seats.every((x) => this.gone.has(x) || this.away.has(x) || this.winSeats.has(x))) this.win.done();
  }

  /**
   * 窓が閉じた。OK のある窓で、余りまで待っても OK の届かなかった席は、次の判断から代わりの打ち手（③-3：12 秒で RuleBot。
   * 戻るのは今の時間切れと同じ `back`）。窓は全員に同じ時に閉じるので、替わったことはすぐ全員に知らせる（判断の時のことは何も分からない）
   */
  private windowClosed(at: WinAt, pressed: boolean): void {
    const w = this.win;
    this.win = null;
    if (pressed || !w?.ok || w.at.kyoku_idx !== at.kyoku_idx || w.at.event_idx !== at.event_idx) return;
    const late = this.seats.filter((x) => !this.gone.has(x) && !this.away.has(x) && !this.winSeats.has(x));
    for (const x of late) {
      this.away.set(x, "disconnected");
      this.untold.delete(x);
    }
    if (late.length) this.tell();
  }

  private position(): [number, number] {
    return (JSON.parse(this.session.position()) as [number, number] | null) ?? [0, 0];
  }

  /** 席 seat の、代わりの打ち手が打っている最中の行 */
  private openRow(seat: number): Standin | undefined {
    return this.standins.find((r) => r.seat === seat && r.until === null);
  }

  private standinPlays(seat: number, decision: number): void {
    if (!this.openRow(seat)) this.standins.push({ seat, from_decision: decision, after: this.position(), until: null, by: "RuleBot", reason: this.away.get(seat)! });
  }

  private personPlays(seat: number): void {
    const r = this.openRow(seat);
    if (r) r.until = this.position();
  }

  /** 席の受け口が切れた：待っている判断も、この後の判断も、持ち時間が過ぎるまでは本人の答えを待つ。人が全員切れたら、少し待って止める */
  leave(seat: number): void {
    if (this.over || this.stopped || this.gone.has(seat)) return;
    this.gone.add(seat);
    this.checkWin();
    if (this.gone.size < this.seats.length) return;
    const n = ++this.emptied;
    void this.clock.sleep(this.opts.allGoneMs ?? ALL_GONE_MS).then(() => {
      if (n === this.emptied) this.halt("abandoned");
    });
  }

  /**
   * 自分からやめた：待っている判断も、この後の判断も、すぐ代わりの打ち手（持ち時間を待たない）。受け口はこの後に閉じて leave に来る。
   * 替わったのは本人がやめた時で、判断の時ではないので、ほかの人にもすぐ知らせてよい
   */
  quit(seat: number): void {
    if (this.over || this.stopped) return;
    if (!this.away.has(seat)) this.away.set(seat, "disconnected");
    this.untold.delete(seat);
    this.checkWin();
    const w = this.waiting.get(seat);
    if (!w) return;
    this.waiting.delete(seat);
    this.standinPlays(seat, this.asked.get(seat)!);
    w.resolve({ standin: true });
  }

  /**
   * ③-1 の窓で OK が届かなかった席：始めから代わりの打ち手（GAME_FRIEND_FLOW ③-1）。始める時のことなので、ほかの人にもすぐ知らせる。
   * 牌譜の standins の行は、その席の最初の判断の時に書く（standinPlays）。戻れば次の判断から本人
   */
  standinFromStart(seat: number): void {
    if (!this.seats.includes(seat)) return;
    this.away.set(seat, "disconnected");
    this.untold.delete(seat);
  }

  /** つながったまま代わりになった人が戻る：次の判断から。代わりの打ち手が打っていなければ false */
  back(seat: number): boolean {
    if (!this.away.delete(seat)) return false;
    this.late.set(seat, 0);
    this.untold.delete(seat);
    this.tell();
    return true;
  }

  /**
   * 新しい受け口で戻った：これまでにこの席に送った所までの行と、時計を送り直す。送る前の確かめは対局の途中と同じ。
   * 選択肢は、この席の答えをまだ待っているとき（持ち時間の中で戻った・生きている受け口から替えた）だけ。代わりの打ち手が引き受けた判断は返さない
   */
  resume(seat: number): void {
    this.emptied++;
    this.gone.delete(seat);
    this.away.delete(seat);
    this.untold.delete(seat);
    this.late.set(seat, 0);
    const to = this.cursor.get(seat) ?? 0;
    if (to === 0) return;
    const u = JSON.parse(this.session.update(seat, 0, to)) as GameUpdate;
    if (!this.waiting.has(seat)) {
      [u.choices, u.decision, u.nuki_all, u.nuki_stopped] = [null, null, 0, false];
      delete u.fever_reaches;
    }
    checkUpdate(seat, u, u.choices, 0);
    this.post(seat, { type: "update", ...u });
    if (this.win?.last) this.post(seat, this.win.last);
    const reserve = this.reserve.get(seat);
    if (reserve !== undefined) this.post(seat, { type: "clock", decision: null, move: null, reserve, timed_out: false });
  }

  /** 全情報版の牌譜。終わってからだけ */
  log(): string | null {
    return this.fullLog;
  }
}
