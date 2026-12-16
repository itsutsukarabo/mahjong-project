// サーバーのテストの道具：画面の代わり（受け口につなぎ、選択肢が来たら答える）と、部屋を作る手順
import type { GameRules, GameUpdate } from "@mj/engine/game-protocol";
import { ONLINE_PROTOCOL } from "@mj/engine/online";
import { NO_PACING } from "@mj/engine/pacing";
import { check_full_log } from "@mj/engine/wasm";
import { expect } from "vitest";
import { Hub, type ServerMessage } from "../src/hub.ts";
import type { MatchOptions } from "../src/match.ts";
import { Budget } from "../src/messages.ts";
import { Rooms, type SeatSpec } from "../src/rooms.ts";

export type Update = GameUpdate & { type: "update" };
type Kind<T extends ServerMessage["type"]> = Extract<ServerMessage, { type: T }>;
export const H: SeatSpec = { kind: "human" };
export const AI: SeatSpec = { kind: "ai", model: null };

/** 持ち時間（オンラインには必ずある）。答える人は待たせない長さ */
export const TIME = { enabled: true, per_action: 10, reserve: 20 };
export const tick = (n = 1) => new Promise<void>((r) => { let i = 0; const f = () => (++i > n ? r() : void setImmediate(f)); f(); });
export const until = async (f: () => boolean, what: string) => {
  for (let i = 0; i < 20_000 && !f(); i++) await new Promise((r) => setTimeout(r, 1));
  expect(f(), what).toBe(true);
};

/** 画面の代わり：選択肢が来たら答える */
export class Player {
  got: ServerMessage[] = [];
  closed: string[] = [];
  key = "";
  seat = -1;
  /** 答え方（既定：ツモ切り・見送り・最初の選択肢）。null なら答えない */
  pick: (u: Update) => string | null = (u) => u.choices!.find((c) => c.endsWith(":tsumogiri") && c.startsWith("dahai:")) ?? u.choices!.find((c) => c === "pass") ?? u.choices![0]!;
  autoNext = true;
  /** 届くたびに呼ぶ */
  on: (m: ServerMessage) => void = () => {};
  readonly conn;
  readonly ended: Promise<void>;
  constructor(hub: Hub) {
    let end!: () => void;
    this.ended = new Promise((r) => (end = r));
    this.conn = hub.connect(
      (m) => {
        this.got.push(m);
        this.on(m);
        if (m.type === "created" || m.type === "joined") [this.key, this.seat] = [m.seat_key, m.seat];
        if (m.type === "started") this.seat = m.seat;
        if (m.type === "error" || (m.type === "update" && m.over)) end();
        if (m.type !== "update") return;
        const u = m as Update;
        const a = u.choices ? this.pick(u) : null;
        // 送り先の中から呼び返さない（本物の受け口と同じで、答えは後から届く）
        if (a !== null) setImmediate(() => this.say({ type: "act", seat_key: this.key, action: a, decision: u.decision }));
        if (this.autoNext && !u.over && u.events.some((e) => e.type === "kyoku_end")) setImmediate(() => this.say({ type: "next_kyoku", seat_key: this.key }));
      },
      (why) => this.closed.push(why),
    );
    this.say({ type: "hello", protocol: ONLINE_PROTOCOL, screen: "test" });
  }
  say(m: unknown): void {
    this.conn.receive(JSON.stringify(m));
  }
  of<T extends ServerMessage["type"]>(type: T): Kind<T>[] {
    return this.got.filter((m): m is Kind<T> => m.type === type);
  }
  /** この人の部屋の対局が終わっているか（部屋の帳面から） */
  over(): boolean {
    return this.conn.room?.state === "over";
  }
  lines(): Record<string, unknown>[] {
    return this.of("update").flatMap((u) => (u as Update).events);
  }
}

// 受け口の数の上限は外す：待ちなしの対局は人よりずっと速い（上限の動きは hub.test.ts）
export function table(seats: SeatSpec[], o: Partial<MatchOptions> & { rules?: GameRules; length?: "single" | "hanchan"; time?: unknown; lots?: (n: number) => number[] } = {}) {
  const { rules = "tenhou-sanma", length = "single", time = TIME, lots = (n) => Array.from({ length: n }, (_, i) => i), ...match } = o;
  const logs: string[] = [];
  const hub = new Hub(new Rooms(), { hostPassword: "", screen: "test", lots, budget: () => new Budget(1e6, 1e6), match: { engineGit: "test", pacing: NO_PACING, seed: "0x5", log: (l) => logs.push(l), ...match } });
  const ps = seats.filter((s) => s.kind === "human").map(() => new Player(hub));
  ps[0]!.say({ type: "create", rules, length, seats, name: "主", time });
  const room = ps[0]!.of("created")[0]!.room;
  ps.slice(1).forEach((p, i) => p.say({ type: "join", room, name: `友人${i + 1}` }));
  return { hub, ps, room, logs, start: () => ps[0]!.say({ type: "start", seat_key: ps[0]!.key }) };
}

/** 全情報版を取り、牌譜の検査に通して、standins を返す */
export function standinsOfLog(p: Player): unknown[] | undefined {
  p.say({ type: "log", seat_key: p.key });
  const text = p.of("log").at(-1)!.text;
  expect(() => check_full_log(text)).not.toThrow();
  return JSON.parse(text.split("\n")[0]!).standins;
}
/** ほかの人に知らせた、席 x の「代わりの打ち手か」の移り変わり */
export const told = (p: Player, x: number) => p.of("seats").map((m) => m.seats[x]!.standin).filter((v, i, a) => i === 0 || v !== a[i - 1]);
/** n 回目に聞かれたら止まる人 */
export function stopAt(p: Player, n: number): () => boolean {
  const usual = p.pick;
  let k = 0;
  p.pick = (u) => (++k === n ? null : usual(u));
  return () => k >= n;
}
