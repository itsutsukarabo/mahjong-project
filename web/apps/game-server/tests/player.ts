// サーバーのテストの道具：画面の代わり（受け口につなぎ、選択肢が来たら答える）と、部屋を作る手順
import type { GameRules, GameUpdate } from "@mj/engine/game-protocol";
import { ONLINE_PROTOCOL } from "@mj/engine/online";
import { NO_PACING } from "@mj/engine/pacing";
import { check_full_log } from "@mj/engine/wasm";
import { randomBytes } from "node:crypto";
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
/** フィーバー三麻の持ち時間（プリセットのまま。フィーバーは持ち時間も変えない：CUSTOM_RULES_PLAN §2.1） */
export const FEVER_TIME = { enabled: true, per_action: 3, reserve: 20 };
export const tick = (n = 1) => new Promise<void>((r) => { let i = 0; const f = () => (++i > n ? r() : void setImmediate(f)); f(); });
export const until = async (f: () => boolean, what: string) => {
  for (let i = 0; i < 20_000 && !f(); i++) await new Promise((r) => setTimeout(r, 1));
  expect(f(), what).toBe(true);
};

/** 画面の代わり：選択肢が来たら答える */
export class Player {
  got: ServerMessage[] = [];
  closed: string[] = [];
  /** 席の鍵と入室の鍵 */
  key = "";
  memberKey = "";
  room = "";
  member = -1;
  seat = -1;
  /** プレイヤーの番号（ブラウザに覚えるものの代わり） */
  readonly player = randomBytes(16).toString("hex");
  /** ③-1 の窓が来たら OK を送る */
  autoStart = true;
  /** 答え方（既定：ツモ切り・見送り・最初の選択肢）。null なら答えない */
  pick: (u: Update) => string | null = (u) => u.choices!.find((c) => c.endsWith(":tsumogiri") && c.startsWith("dahai:")) ?? u.choices!.find((c) => c === "pass") ?? u.choices![0]!;
  /** 結果の窓（OK のある窓）の数えが始まったら OK を送る（画面が押すのと同じ。友人戦の F2） */
  autoOk = true;
  /** 配牌の時の ping に pong を返す */
  answerPing = true;
  /** OK を送った窓 */
  readonly pressed = new Set<string>();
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
        if (m.type === "entered") [this.memberKey, this.member, this.room] = [m.member_key, m.member, m.room];
        if (m.type === "seated") [this.key, this.seat] = [m.seat_key, m.seat];
        if (m.type === "started" || m.type === "resumed") this.seat = m.seat;
        if (m.type === "start_check" && this.autoStart) setImmediate(() => this.say({ type: "start_ok", seat_key: this.key }));
        // 往復の測り：画面の受け口と同じく、すぐ返す（answerPing を切ると返さない）
        if (m.type === "ping" && this.answerPing) this.say({ type: "pong", seat_key: this.key, n: m.n });
        if (m.type === "error" || (m.type === "update" && m.over)) end();
        if (m.type === "win_wait" && "show_ms" in m && m.ok && m.left !== null && this.autoOk && !this.pressed.has(`${m.kyoku_idx}:${m.event_idx}`)) {
          this.pressed.add(`${m.kyoku_idx}:${m.event_idx}`);
          setImmediate(() => this.say({ type: "win_ok", seat_key: this.key, kyoku_idx: m.kyoku_idx, event_idx: m.event_idx }));
        }
        if (m.type !== "update") return;
        const u = m as Update;
        const a = u.choices ? this.pick(u) : null;
        // 送り先の中から呼び返さない（本物の受け口と同じで、答えは後から届く）
        if (a !== null) setImmediate(() => this.say({ type: "act", seat_key: this.key, action: a, decision: u.decision }));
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
  /** この人の部屋の対局が終わっているか */
  over(): boolean {
    return this.of("update").some((u) => (u as Update).over);
  }
  /** p の入室の鍵で部屋に戻る（同じ人の別の画面・つなぎ直し）。座っていれば、新しい席の鍵が届く */
  rejoinAs(p: Player, room = p.room): void {
    this.say({ type: "rejoin", room, member_key: p.memberKey });
  }
  /** 入室の鍵を付けて送る（② の操作） */
  lobby(m: Record<string, unknown>): void {
    this.say({ ...m, member_key: this.memberKey });
  }
  lines(): Record<string, unknown>[] {
    return this.of("update").flatMap((u) => (u as Update).events);
  }
}

// 受け口の数の上限は外す：待ちなしの対局は人よりずっと速い（上限の動きは hub.test.ts）
export function table(seats: SeatSpec[], o: Partial<MatchOptions> & { rules?: GameRules; length?: "single" | "hanchan"; time?: unknown; lots?: (n: number) => number[] } = {}) {
  const { rules = "tenhou-sanma", length = "single", time = rules === "fever-sanma" ? FEVER_TIME : TIME, lots = (n) => Array.from({ length: n }, (_, i) => i), ...match } = o;
  const logs: string[] = [];
  const hub = new Hub(new Rooms(), { hostPassword: "", screen: "test", lots, budget: () => new Budget(1e6, 1e6), match: { engineGit: "test", pacing: NO_PACING, seed: "0x5", log: (l) => logs.push(l), ...match } });
  const ps = seats.filter((s) => s.kind === "human").map(() => new Player(hub));
  const [host] = ps;
  host!.say({ type: "create", name: "主", player: host!.player });
  const room = host!.room;
  host!.lobby({ type: "set_rules", rules, length, time });
  ps.slice(1).forEach((p, i) => p.say({ type: "enter", room, name: `友人${i + 1}`, player: p.player }));
  // 人は席の順に座り（主が最初の人の席）、AI の席は主が置く
  let k = 0;
  seats.forEach((s, seat) => (s.kind === "human" ? ps[k++]!.lobby({ type: "sit", seat }) : host!.lobby({ type: "set_seat", seat, spec: { kind: "ai", model: s.model } })));
  return { hub, ps, room, logs, start: () => host!.lobby({ type: "start" }) };
}

/** 全情報版を取り、牌譜の検査に通して、standins を返す */
export function standinsOfLog(p: Player): unknown[] | undefined {
  p.lobby({ type: "log" });
  const text = p.of("log").at(-1)!.text;
  expect(() => check_full_log(text)).not.toThrow();
  return JSON.parse(text.split("\n")[0]!).standins;
}
/** ほかの人に知らせた、席 x の「代わりの打ち手か」の移り変わり */
export const told = (p: Player, x: number) => p.of("room").filter((m) => m.state === "playing").map((m) => m.seats[x]!.standin).filter((v, i, a) => i === 0 || v !== a[i - 1]);
/** n 回目に聞かれたら止まる人 */
export function stopAt(p: Player, n: number): () => boolean {
  const usual = p.pick;
  let k = 0;
  p.pick = (u) => (++k === n ? null : usual(u));
  return () => k >= n;
}

/**
 * 受け口を直に使うテスト（WebSocket）：1 人 ＋ AI 2 席の部屋を作って始める手順。届いたものごとに呼ぶ。
 * 部屋を作る → 形を決める・席 0 に座る・ほかの席に RuleBot を置く・始める → ③-1 の窓に OK
 */
export function soloFlow(m: { type: string; [k: string]: unknown }, send: (x: object) => void, o: { time: unknown; length?: "single" | "hanchan"; password?: string; name?: string }, st: { memberKey?: string; seatKey?: string } = {}): void {
  if (m.type === "hello") send({ type: "create", name: o.name ?? "a", player: randomBytes(16).toString("hex"), ...(o.password && { password: o.password }) });
  if (m.type === "entered") {
    st.memberKey = m.member_key as string;
    const ai = { kind: "ai", model: null };
    for (const x of [{ type: "set_rules", rules: "tenhou-sanma", length: o.length ?? "single", time: o.time }, { type: "sit", seat: 0 }, { type: "set_seat", seat: 1, spec: ai }, { type: "set_seat", seat: 2, spec: ai }, { type: "start" }]) send({ ...x, member_key: st.memberKey });
  }
  if (m.type === "seated") st.seatKey = m.seat_key as string;
  if (m.type === "start_check") send({ type: "start_ok", seat_key: st.seatKey });
}
