// 受け口の 1 本ごとの扱い（GAME_UI §10.2.11）。WebSocket から切り離してあるので、テストは send を渡すだけで試せる（tests/hub.test.ts）。
// 守ること：
// - どの席の人かは、join・create・resume で渡した席の鍵で決め、その受け口に結び付ける。後の act などに付いた鍵が結び付けた席の鍵でなければ拒む
//   （ほかの席の鍵か、でたらめかは言い分けない）
// - 画面が言う席の番号は受け取らない（欄がない：messages.ts）
// - 送るのは、その席から見てよいものだけ。部屋の席の一覧は名前・人か AI か・つながっているかだけ（鍵は出さない）。
//   局の行は、O1 の 1 段目で人の席が複数ある GameSession をつなぐときに、席視点版（redact の seat_view）だけを送る形で足す
import { createHash, timingSafeEqual } from "node:crypto";
import { Budget, type ClientMessage, ONLINE_PROTOCOL, parseClient } from "./messages.ts";
import type { Room, Rooms } from "./rooms.ts";
import { keyMatches } from "./secrets.ts";

export type ServerMessage =
  | { type: "hello"; protocol: number; screen: string }
  | { type: "created"; room: string; seat: number; seat_key: string }
  | { type: "joined"; room: string; seat: number; seat_key: string }
  | { type: "seats"; seats: ReturnType<Rooms["publicSeats"]> }
  | { type: "rejected"; message: string }
  | { type: "error"; message: string; fatal?: boolean };

export interface HubOptions {
  /** 部屋を作れる合言葉（空なら誰でも） */
  hostPassword: string;
  /** サーバーの画面の版（hello で返す） */
  screen: string;
  /** 受け口ごとの数の上限 */
  budget?: () => Budget;
  /** 続けて拒んだら切る数 */
  maxRejects?: number;
}

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest();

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
      this.send({ type: "hello", protocol: ONLINE_PROTOCOL, screen: this.hub.opts.screen });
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
        const r = rooms.create({ rules: "tenhou-sanma", length: m.length, seats: m.seats, name: m.name });
        if (!r.ok) return this.reject(r.reason);
        this.bind(r.value.room, r.value.seat, r.value.seatKey);
        this.send({ type: "created", room: r.value.room.code, seat: r.value.seat, seat_key: r.value.seatKey });
        this.hub.broadcastSeats(r.value.room);
        return;
      }
      case "join": {
        if (this.room) return this.reject("already in a room");
        const r = rooms.join(m.room, m.name);
        if (!r.ok) return this.reject(r.reason);
        this.bind(r.value.room, r.value.seat, r.value.seatKey);
        this.send({ type: "joined", room: r.value.room.code, seat: r.value.seat, seat_key: r.value.seatKey });
        this.hub.broadcastSeats(r.value.room);
        return;
      }
      case "resume":
        // 席の鍵で戻る（S2）は O2
        return this.reject("resume is not ready yet (O2)");
      case "act":
      case "next_kyoku": {
        if (!this.room || !this.seatKeyHash || !keyMatches(m.seat_key, this.seatKeyHash)) return this.reject("not your seat");
        // 局を進めるのは O1 の 1 段目（人の席が複数ある GameSession）
        return this.reject("the game is not ready yet (O1)");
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

  private shut(why: string): void {
    this.gone();
    this.close(why);
  }
}

export class Hub {
  private bySeat = new Map<Room, Set<Connection>>();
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
    const s = c.room.seats[c.seat];
    if (s?.kind === "human" && ![...(set ?? [])].some((o) => o.seat === c.seat)) s.connected = false;
    this.broadcastSeats(c.room);
  }

  /** 部屋の全員に席の一覧（名前・人か AI か・つながっているか） */
  broadcastSeats(room: Room): void {
    const seats = this.rooms.publicSeats(room);
    for (const c of this.bySeat.get(room) ?? []) c.send({ type: "seats", seats });
  }
}
