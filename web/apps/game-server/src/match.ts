// 対局 1 つ（GAME_UI §10.2.11、GAME_PROTOCOL §5.6）：エンジン（TableSession）と輪（@mj/engine の runTable）を動かし、席ごとの受け口につなぐ。
// - 待ち（Pacer）はサーバーが持ち、範囲もサーバーが決める（PACING）。画面から範囲は受けない
// - 送る前に guard.ts で、その席の席視点版かを確かめる。違えば送らずに対局を止め、全員に「続けられない」とだけ伝える
// - 種・塩はサーバーの乱数。だれにも送らない（終わった後の全情報版の牌譜にだけ入る）
// - 切れた席は代わりの打ち手（RuleBot）が最後まで打つ（戻るのは O2）。人が全員いなくなったら止める
import { randomBytes } from "node:crypto";
import type { GameMessage, GameUpdate, HumanReply } from "@mj/engine/game-protocol";
import { type Clock, DEFAULT_PACING, Pacer, type Pacing, realClock } from "@mj/engine/pacing";
import { runTable, type TableEngine, type TableReply } from "@mj/engine/table-loop";
import { tableSession } from "./engine.ts";
import { checkUpdate, LeakError } from "./guard.ts";
import type { Room } from "./rooms.ts";

/** 局の間、全員が「次の局へ」を押すのを待つ上限 */
export const NEXT_KYOKU_MAX_MS = 30_000;

export interface MatchOptions {
  engineGit: string;
  /** 待ちの範囲（既定は 1 人の対局と同じ。テストだけが替える） */
  pacing?: Pacing;
  clock?: Clock;
  nextKyokuMaxMs?: number;
  /** 内側の例外の記録（牌・鍵は入れない） */
  log?: (line: string) => void;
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
  private readonly gone = new Set<number>();
  private readonly cursor = new Map<number, number>();
  /** 席に送った最後の判断の番号 */
  private readonly asked = new Map<number, number>();
  private readonly shownAt = new Map<string, number>();
  private readonly shownWait = new Map<string, (t: number) => void>();
  private nextDone: (() => void) | null = null;
  private readonly nextSeats = new Set<number>();
  private standin: { seat: number; from_decision: number; after: unknown; by: string } | null = null;
  private stopped = false;
  private fullLog: string | null = null;
  private readonly room: Room;
  private readonly post: (seat: number, m: GameMessage) => void;
  private readonly opts: MatchOptions;

  constructor(room: Room, post: (seat: number, m: GameMessage) => void, opts: MatchOptions) {
    this.room = room;
    this.post = post;
    this.opts = opts;
    this.clock = opts.clock ?? realClock;
    this.seats = room.seats.flatMap((s, i) => (s.kind === "human" ? [i] : []));
    const id = `online-${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${randomBytes(4).toString("hex")}`;
    this.session = tableSession(
      {
        seed: opts.seed ?? `0x${randomBytes(8).toString("hex")}`,
        salt: randomBytes(16).toString("hex"),
        game_id: id,
        players: room.seats.map((s) => (s.kind === "human" ? (s.name ?? "?") : "RuleBot")),
        engine_git: opts.engineGit,
        length: room.length,
        time: room.time,
      },
      this.seats,
    );
  }

  get over(): boolean {
    return this.fullLog !== null;
  }

  /** 対局を最後まで進める */
  async run(): Promise<void> {
    const s = this.session;
    const engine = this.opts.wrap?.(s as unknown as TableEngine) ?? (s as unknown as TableEngine);
    const pacer = new Pacer(this.opts.pacing ?? DEFAULT_PACING, this.clock);
    try {
      await runTable(engine, this.seats, () => ({ name: "RuleBot", choose: async (i) => s.rulebot(i.seat) }), pacer, {
        post: (seat, m) => this.send(seat, m),
        human: (seat) =>
          new Promise((resolve) => {
            if (this.gone.has(seat)) {
              this.markStandin(seat);
              resolve({ standin: true });
            } else this.waiting.set(seat, { resolve });
          }),
        cancelHuman: (seat) => void this.waiting.delete(seat),
        shown: (seat, d) =>
          new Promise((resolve) => {
            const t = this.shownAt.get(`${seat}:${d}`);
            if (t !== undefined) resolve(t);
            else this.shownWait.set(`${seat}:${d}`, resolve);
          }),
        nextKyoku: () => this.nextKyoku(),
        alive: () => !this.stopped,
      }, this.clock);
      if (!this.stopped) {
        this.fullLog = this.standin ? s.finished_log_with_standin(JSON.stringify(this.standin)) : s.finished_log();
        this.room.state = "over";
      }
    } catch (e) {
      this.stopped = true;
      this.room.state = "over";
      this.opts.log?.(`match stopped: ${e instanceof LeakError ? "LEAK " : ""}${e instanceof Error ? e.message : String(e)}`);
      // 理由は送らない（中身から、ほかの席のことが分かるかもしれない）
      for (const seat of this.seats) if (!this.gone.has(seat)) this.post(seat, { type: "error", message: "the game cannot go on", fatal: true, cause: "game" });
    } finally {
      s.free();
    }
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
    } else if (m.type !== "clock" && m.type !== "rejected") throw new LeakError(`${m.type} is not sent during a game`);
    if (!this.gone.has(seat)) this.post(seat, m);
  }

  private reply(seat: number, r: (at: number) => TableReply, what: string): void {
    const w = this.waiting.get(seat);
    if (!w) return this.post(seat, { type: "rejected", action: what, message: "no decision is waiting for you" });
    this.waiting.delete(seat);
    w.resolve(r(this.clock.now()));
  }

  act(seat: number, action: string, meta: Meta): void {
    this.reply(seat, (at) => ({ ...meta, action, at }), action);
  }

  nuki(seat: number, tiles: "all" | string[], meta: Meta): void {
    this.reply(seat, (at) => ({ ...meta, nuki: tiles, at }), "nuki");
  }

  /** 画面が選択肢を描いた。今の判断の 1 回目だけ（まだ送っていない番号・前の番号は捨てる） */
  shown(seat: number, decision: number): void {
    const key = `${seat}:${decision}`;
    if (this.asked.get(seat) !== decision || this.shownAt.has(key)) return;
    const t = this.clock.now();
    this.shownAt.set(key, t);
    this.shownWait.get(key)?.(t);
    this.shownWait.delete(key);
  }

  private nextKyoku(): Promise<void> {
    this.nextSeats.clear();
    return new Promise((resolve) => {
      const done = () => {
        if (this.nextDone !== done) return;
        this.nextDone = null;
        resolve();
      };
      this.nextDone = done;
      void this.clock.sleep(this.opts.nextKyokuMaxMs ?? NEXT_KYOKU_MAX_MS).then(done);
      this.checkNext();
    });
  }

  next(seat: number): void {
    this.nextSeats.add(seat);
    this.checkNext();
  }

  private checkNext(): void {
    if (this.seats.every((x) => this.gone.has(x) || this.nextSeats.has(x))) this.nextDone?.();
  }

  private markStandin(seat: number): void {
    this.standin ??= { seat, from_decision: this.asked.get(seat) ?? 0, after: JSON.parse(this.session.position()), by: "RuleBot" };
  }

  /** 席の受け口が切れた：この後は代わりの打ち手。人が全員いなくなったら止める */
  leave(seat: number): void {
    if (this.over || this.gone.has(seat)) return;
    this.gone.add(seat);
    if (this.gone.size === this.seats.length) this.stopped = true;
    const w = this.waiting.get(seat);
    if (w) {
      this.waiting.delete(seat);
      if (!this.stopped) this.markStandin(seat);
      w.resolve({ standin: true });
    }
    if (this.stopped) {
      for (const x of this.waiting.values()) x.resolve({ standin: true });
      this.waiting.clear();
    }
    this.checkNext();
  }

  /** 全情報版の牌譜。終わってからだけ */
  log(): string | null {
    return this.fullLog;
  }
}
