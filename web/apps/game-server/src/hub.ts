// 受け口の 1 本ごとの扱い（GAME_UI §10.2.11）。WebSocket から切り離してあるので、テストは send を渡すだけで試せる（tests/hub.test.ts）。
// 守ること：
// - どの席の人かは、join・create・resume で渡した席の鍵で決め、その受け口に結び付ける。後の act などに付いた鍵が結び付けた席の鍵でなければ拒む
//   （ほかの席の鍵か、でたらめかは言い分けない）
// - 画面が言う席の番号は受け取らない（欄がない：messages.ts）
// - 送るのは、その席から見てよいものだけ。部屋の席の一覧は名前・人か AI か・つながっているかだけ（鍵は出さない）。
//   局の行は match.ts が、guard.ts の確かめを通ったものだけを、その席の受け口にだけ渡す
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { ONLINE_PROTOCOL, type OnlineMessage } from "@mj/engine/online";
import { noSuchForm } from "./engine.ts";
import { Match, type MatchOptions } from "./match.ts";
import { Budget, type ClientMessage, parseClient } from "./messages.ts";
import type { Room, Rooms } from "./rooms.ts";
import { keyMatches } from "./secrets.ts";

export type ServerMessage = OnlineMessage;

export interface HubOptions {
  /** 部屋を作れる合言葉（空なら誰でも） */
  hostPassword: string;
  /** サーバーの画面の版（hello で返す） */
  screen: string;
  /** 受け口ごとの数の上限 */
  budget?: () => Budget;
  /** 続けて拒んだら切る数 */
  maxRejects?: number;
  /** 始める時の席のくじ：新しい席 i に座る、待つ部屋の席の番号（既定はサーバーの乱数。テストだけが替える） */
  lots?: (n: number) => number[];
  match: MatchOptions;
}

const times = (m: { decision: number; screen_ms?: number; mode_ms?: number; by?: "human" | "auto" }) => ({ decision: m.decision, screen_ms: m.screen_ms, mode_ms: m.mode_ms, by: m.by });
/** 部屋の対局の形（席の人に知らせるもの） */
const form = (r: Room) => ({ rules: r.rules, length: r.length, time: r.time });
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest();

/** 席のくじ（Fisher–Yates、node:crypto の乱数） */
export function drawLots(n: number): number[] {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** 受け口 1 本 */
export class Connection {
  room: Room | null = null;
  seat = -1;
  private seatKeyHash: Buffer | null = null;
  private helloOk = false;
  private rejects = 0;
  private readonly budget: Budget;
  closed = false;
  private readonly hub: Hub;
  readonly send: (m: ServerMessage) => void;
  private readonly close: (why: string) => void;

  constructor(hub: Hub, send: (m: ServerMessage) => void, close: (why: string) => void) {
    this.hub = hub;
    this.send = send;
    this.close = close;
    this.budget = hub.opts.budget?.() ?? new Budget();
  }

  receive(raw: string | Buffer): void {
    if (this.closed) return;
    if (!this.budget.take()) return this.reject("too many messages", true);
    const p = parseClient(raw);
    if (!p.ok) return this.reject(p.error);
    const m = p.msg;
    // 版が合うまでは何も受けない（画面は版が違えば始めずに止める：GAME_UI §10.2.6）
    if (m.type === "hello") {
      if (m.protocol !== ONLINE_PROTOCOL) {
        this.send({ type: "error", message: `protocol ${m.protocol} is not ${ONLINE_PROTOCOL}: reload the page`, fatal: true });
        return this.shut("protocol");
      }
      this.helloOk = true;
      this.send({ type: "hello", protocol: ONLINE_PROTOCOL, screen: this.hub.opts.screen, models: this.hub.opts.match.models?.list ?? [] });
      return;
    }
    if (!this.helloOk) return this.reject("hello first");
    this.handle(m);
  }

  private handle(m: Exclude<ClientMessage, { type: "hello" }>): void {
    const rooms = this.hub.rooms;
    switch (m.type) {
      case "create": {
        if (this.room) return this.reject("already in a room");
        const pw = this.hub.opts.hostPassword;
        if (pw && !(typeof m.password === "string" && timingSafeEqual(sha(m.password), sha(pw)))) return this.reject("wrong password");
        const no = noSuchForm(m.rules, m.length);
        if (no) return this.reject(no);
        // 使えないモデルは、黙って RuleBot にせず断る
        const { models } = this.hub.opts.match;
        for (const s of m.seats) {
          if (s.kind !== "ai" || s.model == null) continue;
          const why = models ? models.refusal(s.model, m.rules, m.length) : "no such model on the server";
          if (why) return this.reject(why);
        }
        const r = rooms.create({ rules: m.rules, length: m.length, seats: m.seats, name: m.name, time: m.time });
        if (!r.ok) return this.reject(r.reason);
        this.bind(r.value.room, r.value.seat, r.value.seatKey);
        this.send({ type: "created", room: r.value.room.code, seat: r.value.seat, seat_key: r.value.seatKey, ...form(r.value.room) });
        this.hub.broadcastSeats(r.value.room);
        return;
      }
      case "join": {
        if (this.room) return this.reject("already in a room");
        const r = rooms.join(m.room, m.name);
        if (!r.ok) return this.reject(r.reason);
        this.bind(r.value.room, r.value.seat, r.value.seatKey);
        this.send({ type: "joined", room: r.value.room.code, seat: r.value.seat, seat_key: r.value.seatKey, ...form(r.value.room) });
        this.hub.broadcastSeats(r.value.room);
        return;
      }
      case "resume":
      {
        if (this.room) return this.reject("already in a room");
        const r = rooms.seatOf(m.room, m.seat_key);
        const match = r && this.hub.match(r.room);
        // 部屋がない・鍵が違う・止まった対局は、言い分けない
        if (!r || !match || (r.room.state === "over" && !match.over)) return this.reject("no_seat");
        this.hub.replace(r.room, r.seat);
        this.bind(r.room, r.seat, m.seat_key);
        this.send({ type: "resumed", room: r.room.code, seat: r.seat, ...form(r.room), over: match.over });
        if (!match.over) match.resume(r.seat);
        this.hub.broadcastSeats(r.room);
        return;
      }
      default: {
        if (!this.room || !this.seatKeyHash || !keyMatches(m.seat_key, this.seatKeyHash)) return this.reject("not your seat");
        if (m.type === "start") {
          const why = this.hub.start(this);
          return why ? this.reject(why) : undefined;
        }
        const match = this.hub.match(this.room);
        if (!match) return this.reject("the game has not started");
        switch (m.type) {
          case "act":
            return match.act(this.seat, m.action, times(m));
          case "nuki":
            return match.nuki(this.seat, m.tiles, times(m));
          case "shown":
            return match.shown(this.seat, m.decision);
          case "next_kyoku":
            return match.next(this.seat);
          case "win_ok":
            return match.winOk(this.seat, m);
          case "back":
            return match.back(this.seat) ? undefined : this.reject("you are already playing");
          case "leave":
            match.quit(this.seat);
            return this.shut("left");
          case "log": {
            const text = match.log();
            return text === null ? this.reject("the full log is given only after the game ends") : this.send({ type: "log", text });
          }
        }
      }
    }
  }

  private bind(room: Room, seat: number, seatKey: string): void {
    this.room = room;
    this.seat = seat;
    this.seatKeyHash = sha(seatKey);
    const s = room.seats[seat];
    if (s?.kind === "human") s.connected = true;
    this.hub.attach(this);
  }

  private reject(message: string, hard = false): void {
    this.send({ type: "rejected", message });
    this.rejects++;
    if (hard || this.rejects >= (this.hub.opts.maxRejects ?? 20)) this.shut("too many rejects");
  }

  /** 受け口が閉じた（画面が閉じた・切れた） */
  gone(): void {
    if (this.closed) return;
    this.closed = true;
    this.hub.detach(this);
  }

  /** サーバーの側の都合で終わらせる（部屋がなくなった・同じ席の新しい受け口に替わった） */
  dismiss(why: string): void {
    this.room = null;
    this.send({ type: "error", message: why, fatal: true });
    this.shut(why);
  }

  private shut(why: string): void {
    this.gone();
    this.close(why);
  }
}

export class Hub {
  private bySeat = new Map<Room, Set<Connection>>();
  /** 部屋が消えれば一緒に消える */
  private matches = new WeakMap<Room, Match>();
  private running = new Set<Match>();
  readonly rooms: Rooms;
  readonly opts: HubOptions;
  constructor(rooms: Rooms, opts: HubOptions) {
    this.rooms = rooms;
    this.opts = opts;
  }

  connect(send: (m: ServerMessage) => void, close: (why: string) => void = () => {}): Connection {
    return new Connection(this, send, close);
  }

  attach(c: Connection): void {
    if (!c.room) return;
    const set = this.bySeat.get(c.room) ?? new Set<Connection>();
    set.add(c);
    this.bySeat.set(c.room, set);
  }

  detach(c: Connection): void {
    if (!c.room) return;
    const set = this.bySeat.get(c.room);
    set?.delete(c);
    this.matches.get(c.room)?.leave(c.seat);
    if (!set?.size) {
      this.bySeat.delete(c.room);
      // 終わった部屋は、決めた時間まで残す（戻った人が牌譜を取れる）。止まった対局の部屋は要らない
      if (c.room.state === "over" && !this.matches.get(c.room)?.over) this.rooms.remove(c.room);
      else this.rooms.touch(c.room);
    }
    // 対局の前に出た：席を空ける（読み直した人が入り直せる）。主が出たら部屋を閉じる（始める人がいない）
    if (c.room.state === "waiting") {
      if (c.seat === c.room.host) {
        this.rooms.remove(c.room);
        this.bySeat.delete(c.room);
        for (const o of set ?? []) o.dismiss("the host left the room");
        return;
      }
      this.rooms.vacate(c.room, c.seat);
    }
    const s = c.room.seats[c.seat];
    if (s?.kind === "human" && ![...(set ?? [])].some((o) => o.seat === c.seat)) s.connected = false;
    this.broadcastSeats(c.room);
  }

  /** 同じ席の前の受け口を、席を空けずに閉じる（新しい受け口に替える） */
  replace(room: Room, seat: number): void {
    const set = this.bySeat.get(room);
    for (const x of [...(set ?? [])]) if (x.seat === seat) (set!.delete(x), x.dismiss("this seat was opened on another screen"));
  }

  match(room: Room): Match | undefined {
    return this.matches.get(room);
  }

  /** 主が始める。始められなければ理由 */
  start(c: Connection): string | null {
    const room = c.room!;
    if (c.seat !== room.host) return "only the host starts the game";
    if (room.state !== "waiting") return "already started";
    if (!this.rooms.full(room)) return "seats are still open";
    const order = (this.opts.lots ?? drawLots)(room.seats.length);
    this.reseat(room, order);
    let match: Match;
    try {
      match = new Match(
        room,
        (seat, m) => {
          for (const x of this.bySeat.get(room) ?? []) if (x.seat === seat) x.send(m as ServerMessage);
        },
        (seat) => this.broadcastSeats(room, seat),
        this.opts.match,
      );
    } catch (e) {
      // 持ち時間の範囲など、エンジンが断った設定。席は待つ部屋の並びに戻す
      this.reseat(room, order.map((_, i) => order.indexOf(i)));
      return e instanceof Error ? e.message : String(e);
    }
    room.state = "playing";
    this.matches.set(room, match);
    for (const x of this.bySeat.get(room) ?? []) x.send({ type: "started", seat: x.seat, ...form(room) });
    this.broadcastSeats(room);
    this.running.add(match);
    void match.run().then(() => {
      this.running.delete(match);
      this.rooms.touch(room);
      if (!match.over && !this.bySeat.get(room)?.size) this.rooms.remove(room);
    });
    return null;
  }

  /** サーバーを止める：打っている対局を止めて、そこまでを残す */
  stop(): void {
    for (const m of this.running) m.halt("server_stopped");
  }

  /** 席を並べ替える（席の鍵・名前は席の中身と一緒に動く。受け口の席の番号と主の席も直す） */
  private reseat(room: Room, order: number[]): void {
    room.seats = order.map((i) => room.seats[i]!);
    room.host = order.indexOf(room.host);
    for (const c of this.bySeat.get(room) ?? []) c.seat = order.indexOf(c.seat);
  }

  /** 部屋の全員（only があればその席だけ）に席の一覧（名前・人か AI か・つながっているか・代わりの打ち手か） */
  broadcastSeats(room: Room, only?: number): void {
    const seats = this.rooms.publicSeats(room);
    const match = this.matches.get(room);
    for (const c of this.bySeat.get(room) ?? []) if (only === undefined || c.seat === only) c.send({ type: "seats", seats: seats.map((s) => ({ ...s, standin: match?.standingIn(s.seat, c.seat) ?? false })) });
  }
}
