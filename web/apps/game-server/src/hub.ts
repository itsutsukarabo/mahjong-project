// 受け口の 1 本ごとの扱い（GAME_UI §10.2.11・§10.2.21）。WebSocket から切り離してあるので、テストは send を渡すだけで試せる（tests/hub.test.ts）。
// 守ること：
// - どのメンバーかは、create・enter・rejoin で渡した入室の鍵で決め、その受け口に結び付ける。② の操作に付いた鍵が結び付けた鍵でなければ拒む
// - どの席かは、座った時（sit・戻った時）に渡した席の鍵で決める。対局の操作に付いた鍵が結び付けた席の鍵でなければ拒む
//   （ほかの人の鍵か、でたらめかは言い分けない）
// - 画面が言う席・メンバーの番号は、ホストの操作の相手（set_seat・pass_host）のほかは受け取らない
// - 送るのは、その人から見てよいものだけ。部屋の様子は名前・人か AI か・つながっているかだけ（鍵・プレイヤーの番号は出さない）。
//   局の行は match.ts が、guard.ts の確かめを通ったものだけを、その席の受け口にだけ渡す。座っていない人には局の行を送らない
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { AGAIN_SECONDS, ONLINE_PROTOCOL, type OnlineMessage, ROOM_GAMES_MAX, type StatsRow, type StatsTab, type RoomRules } from "@mj/engine/online";
import { type Clock, realClock } from "@mj/engine/pacing";
import type { GameLength } from "@mj/engine/game-protocol";
import { plainTabKey, tabKey } from "@mj/engine/stats-key";
import { detailOf, fullOf } from "./engine.ts";
import { Match, type MatchOptions } from "./match.ts";
import { Budget, type ClientMessage, parseClient } from "./messages.ts";
import type { RoomStore, StatLine, StoredGame } from "./room-store.ts";
import { derive, type Member, type Room, type Rooms, seatsOf } from "./rooms.ts";
import { keyHash, keyMatches, newSeatKey, logCode } from "./secrets.ts";

export type ServerMessage = OnlineMessage;
/** /status に出す、終わった対局の ping と平均の秒数の数 */
export const PACE_KEPT = 20;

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
  /** ③-1 の窓の時計（既定は実時間。局を進める時計とは分ける：テストが局の時計を替えても、窓は OK が届くまで待つ） */
  startClock?: Clock;
  /** 1 部屋に覚える対局の数（既定は ROOM_GAMES_MAX。テストだけが替える） */
  roomGames?: number;
  /** 待機中の部屋と成績を残す所（room-store.ts。なければメモリだけ） */
  store?: RoomStore;
  /** ② の一覧の牌譜を読む所（対局の記録 records.ts。なければ一覧の牌譜は「牌譜なし」） */
  records?: { has(id: string): boolean; read(id: string): Promise<string | null> };
  match: MatchOptions;
}

/** ③-1 開始の知らせの窓（GAME_FRIEND_FLOW ③-1、GAME_PROTOCOL §5.9）：画面が自分から OK を押すまでの秒と、サーバーが待つ長さ */
export const START_OK_SECONDS = 10;
export const START_WAIT_MS = 15_000;
/** 2 回目の対局（もう 1 ゲーム）の、OK のない窓の秒 */
export const START_QUIET_SECONDS = 2;

const times = (m: { decision: number; screen_ms?: number; mode_ms?: number; by?: "human" | "auto" }) => ({ decision: m.decision, screen_ms: m.screen_ms, mode_ms: m.mode_ms, by: m.by });
/** 部屋の対局の形（席の人に知らせるもの） */
const form = (r: Room) => ({ rules: r.rules });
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
  member: Member | null = null;
  /** 座っている席（座っていなければ -1。対局の間は、くじの後の席） */
  seat = -1;
  private memberKeyHash: Buffer | null = null;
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
        const r = rooms.create(m.name, m.player);
        if (!r.ok) return this.reject(r.reason);
        this.enterRoom(r.value.room, r.value.member, r.value.memberKey);
        return;
      }
      case "enter": {
        if (this.room) return this.reject("already in a room");
        const r = rooms.enter(m.room, m.name, m.player);
        if (!r.ok) return this.reject(r.reason);
        this.enterRoom(r.value.room, r.value.member, r.value.memberKey);
        return;
      }
      case "rejoin": {
        if (this.room) return this.reject("already in a room");
        const r = rooms.rejoin(m.room, m.member_key);
        // 部屋がない・鍵が違うは、言い分けない
        if (!r) return this.reject("no_room");
        this.enterRoom(r.room, r.member, m.member_key);
        return;
      }
      case "sit":
      case "stand":
      case "set_rules":
      case "set_seat":
      case "pass_host":
      case "start":
      case "log":
      case "again":
      case "to_lobby":
      case "stats": {
        if (!this.room || !this.member || !this.memberKeyHash || !keyMatches(m.member_key, this.memberKeyHash)) return this.reject("not your room");
        if (m.type === "log" && m.game_id === undefined) {
          const g = this.hub.lastLog(this.room);
          return typeof g === "string" ? this.reject(g) : this.send({ type: "log", text: g.text });
        }
        if (m.type === "log") {
          const id = m.game_id!;
          // 一覧の対局は記録から読む（書いている途中なら書き終わるまで待つ）
          void this.hub.gameLog(this.room, id).then((g) => {
            if (this.closed) return;
            if (typeof g === "string") this.reject(g);
            else this.send({ type: "log", text: g.text, game_id: id });
          });
          return;
        }
        if (m.type === "stats") {
          void this.hub.statsOf(this.room).then((tabs) => {
            if (!this.closed) this.send({ type: "stats", tabs });
          });
          return;
        }
        if (m.type === "again") {
          const why = this.hub.again(this.room, this.member);
          return why ? this.reject(why) : undefined;
        }
        if (m.type === "to_lobby") return this.hub.toLobby(this.room);
        const why = this.hub.lobby(this, m);
        return why ? this.reject(why) : undefined;
      }
      default: {
        if (!this.room || !this.seatKeyHash || !keyMatches(m.seat_key, this.seatKeyHash)) return this.reject("not your seat");
        if (m.type === "start_ok") return this.hub.startOk(this.room, this.seat);
        const match = this.hub.match(this.room);
        // 切り替えは、対局がなければ捨てる（始める時の start_check・戻った時の resumed で画面が送り直す）
        if (m.type === "auto") return void match?.auto(this.seat, m.auto);
        if (m.type === "pong") return void match?.pong(this.seat, m.n);
        if (!match) return this.reject("the game has not started");
        switch (m.type) {
          case "act":
            return match.act(this.seat, m.action, times(m));
          case "nuki":
            return match.nuki(this.seat, m.tiles, times(m));
          case "shown":
            return match.shown(this.seat, m.decision);
          case "win_ok":
            return match.winOk(this.seat, m);
          case "back":
            return match.back(this.seat) ? undefined : this.reject("you are already playing");
          case "leave":
            match.quit(this.seat);
            return this.shut("left");
        }
      }
    }
  }

  /** 部屋に入った（作った・招待・入室の鍵）：同じメンバーの前の受け口を閉じ、座っていれば席の鍵を渡し直し、打っている対局なら送り直す */
  private enterRoom(room: Room, member: Member, memberKey: string): void {
    this.hub.replace(room, member);
    this.room = room;
    this.member = member;
    this.memberKeyHash = sha(memberKey);
    member.connected = true;
    this.hub.attach(this);
    this.send({ type: "entered", room: room.code, member: member.id, member_key: memberKey });
    const seat = rooms(this.hub).seatOfMember(room, member);
    if (seat >= 0) {
      const key = this.hub.reissueSeatKey(room, seat);
      this.seated(seat, key);
      const match = this.hub.match(room);
      if (room.state === "playing" && match && !match.over && this.hub.inMatch(room)) {
        this.send({ type: "resumed", room: room.code, seat, ...form(room), over: false });
        match.resume(seat);
      }
      // ③-1 の窓の間に戻った：窓をもう 1 度（OK は数えない：切れた時に待つのをやめている）
      this.hub.showCheck(this);
    }
    this.hub.broadcastRoom(room);
  }

  /** 席に座った：席の鍵をこの受け口に結び付けて渡す */
  seated(seat: number, seatKey: string): void {
    this.seat = seat;
    this.seatKeyHash = sha(seatKey);
    const s = this.room!.seats[seat];
    if (s?.kind === "human") s.connected = true;
    this.send({ type: "seated", seat, seat_key: seatKey });
  }

  /** 席から立った・外された：席の鍵を忘れる */
  unseat(): void {
    this.seat = -1;
    this.seatKeyHash = null;
  }

  reject(message: string, hard = false): void {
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

  /** サーバーの側の都合で終わらせる（部屋がなくなった・同じメンバーの新しい受け口に替わった） */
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

const rooms = (h: Hub) => h.rooms;

/** ③-5「もう 1 ゲーム！」の待ち：押した席と、終える時に呼ぶもの（why が null ならそろった） */
interface AgainWait {
  /** 押すのを待っている人の席（AI の席は初めから押したものに数える） */
  waiting: Set<number>;
  end: (why: "left" | "standin" | "timeout" | null) => void;
}

/** ③-1 の窓：OK を待っている席と、そろった時に呼ぶもの */
interface StartCheck {
  waiting: Set<number>;
  done: () => void;
  /** 送った窓（戻った人に送り直す） */
  shown: ServerMessage;
}

export class Hub {
  private byRoom = new Map<Room, Set<Connection>>();
  /** 部屋が消えれば一緒に消える。終わった対局も次の開始まで残す（牌譜を取れる） */
  private matches = new WeakMap<Room, Match>();
  /** 走っている対局（③-1 の窓の間は入らない） */
  private live = new WeakSet<Room>();
  private checks = new WeakMap<Room, StartCheck>();
  private agains = new WeakMap<Room, AgainWait>();
  /** この部屋で打った対局（部屋が残る間。古いものから忘れる：ROOM_GAMES_MAX）。牌譜は持たない：頼まれた時に記録から読む（案 B） */
  private games = new WeakMap<Room, StoredGame[]>();
  /** 成績の行（最後まで終わった対局。部屋が残る間、全部） */
  private stats = new WeakMap<Room, StatLine[]>();
  /** 前の成績の行の祝儀を牌譜から読んだ答え（game_id → 席ごとの枚数。null は分からない） */
  private chipsRead = new Map<string, number[] | null>();
  private running = new Set<Match>();
  /** 終わった対局の ping と平均の秒数（新しい順に PACE_KEPT まで。/status だけ。pace.ts） */
  private readonly paced: ReturnType<Match["pace"]>[] = [];

  /** /status の pace：打っている対局と、終わった対局（新しい PACE_KEPT 局）の、人の席ごとの値（オーナーだけが見る） */
  paceStatus(): { playing: ReturnType<Match["pace"]>[]; done: ReturnType<Match["pace"]>[] } {
    return { playing: [...this.running].map((m) => m.pace()), done: [...this.paced].reverse() };
  }
  readonly rooms: Rooms;
  readonly opts: HubOptions;
  private readonly clock: Clock;
  constructor(rooms: Rooms, opts: HubOptions) {
    this.rooms = rooms;
    this.opts = opts;
    this.clock = opts.startClock ?? realClock;
    // 残した部屋を読む（だれもつながっていない待機中の部屋）。部屋が消えたらファイルも消す
    const store = opts.store;
    if (store) {
      for (const r of store.loaded) {
        if (!rooms.restore(r.room)) {
          opts.match.log?.(`rooms: ${logCode(r.room.code)} not restored (too many rooms)`);
          continue;
        }
        this.games.set(r.room, r.games);
        this.stats.set(r.room, r.stats);
      }
      rooms.onDrop = (room) => store.drop(room.code);
    }
  }

  connect(send: (m: ServerMessage) => void, close: (why: string) => void = () => {}): Connection {
    return new Connection(this, send, close);
  }

  attach(c: Connection): void {
    if (!c.room) return;
    const set = this.byRoom.get(c.room) ?? new Set<Connection>();
    set.add(c);
    this.byRoom.set(c.room, set);
  }

  detach(c: Connection): void {
    const room = c.room;
    if (!room || !c.member) return;
    const set = this.byRoom.get(room);
    set?.delete(c);
    if (!set?.size) this.byRoom.delete(room);
    // 同じメンバーの受け口がほかになければ、切れたことにする（部屋も席もそのまま：ホストがいなくても部屋は残る）
    if (![...(set ?? [])].some((o) => o.member === c.member)) {
      c.member.connected = false;
      for (const s of room.seats) if (s.kind === "human" && s.member === c.member.id) s.connected = false;
      if (c.seat >= 0 && this.inMatch(room)) this.matches.get(room)?.leave(c.seat);
      // ③-1 の窓の間に切れた人の OK は待たない（配牌から切れた席として扱う）
      if (c.seat >= 0) this.startOk(room, c.seat);
      // ③-5 の待ちの間に切れた人は戻らないものとして、そろわないと知らせる（待機場所に戻ったのと同じ）
      if (c.seat >= 0) this.agains.get(room)?.end("left");
    }
    this.broadcastRoom(room);
  }

  /** 同じメンバーの前の受け口を閉じる（新しい受け口に替える。席は空けない） */
  replace(room: Room, member: Member): void {
    const set = this.byRoom.get(room);
    for (const x of [...(set ?? [])]) if (x.member === member) (set!.delete(x), x.dismiss("this seat was opened on another screen"));
  }

  match(room: Room): Match | undefined {
    return this.matches.get(room);
  }

  /** 対局が走っているか（③-1 の窓の間と、終わった後は false） */
  inMatch(room: Room): boolean {
    return this.live.has(room);
  }

  /** 座っている席の鍵を渡し直す（戻った時。前の鍵は使えなくなる） */
  reissueSeatKey(room: Room, seat: number): string {
    const s = room.seats[seat];
    if (s?.kind !== "human" || s.member === null) throw new Error("no one sits there");
    const member = room.members[s.member]!;
    if (room.state === "waiting") return (this.rooms.sit(room, member, seat) as { ok: true; value: { seatKey: string } }).value.seatKey;
    // 打っている間は席を動かさずに鍵だけ替える
    const key = newSeatKey();
    s.key = keyHash(key);
    return key;
  }

  /** ② の操作（sit・stand・set_rules・set_seat・pass_host・start）。できなければ理由 */
  lobby(c: Connection, m: Extract<ClientMessage, { type: "sit" | "stand" | "set_rules" | "set_seat" | "pass_host" | "start" }>): string | null {
    const room = c.room!;
    const me = c.member!;
    if (room.state !== "waiting") return "started";
    const host = me.id === room.host;
    // ③-5 の待ちの間に席・ルールを変えた・始めた：その人は待機場所に戻っている。もう 1 ゲームはそろわない
    if (m.type !== "pass_host") this.agains.get(room)?.end("left");
    /** 部屋の様子の後に送るもの（画面は部屋の様子で知らせの字を描き直すので、その後に） */
    let after = () => {};
    switch (m.type) {
      case "sit": {
        const r = this.rooms.sit(room, me, m.seat);
        if (!r.ok) return r.reason;
        c.seated(r.value.seat, r.value.seatKey);
        break;
      }
      case "stand":
        this.rooms.stand(room, me);
        c.unseat();
        break;
      case "set_rules": {
        if (!host) return "only the host does this";
        const rules = rulesOf(m);
        if (typeof rules === "string") return rules;
        // 確かめるだけで直さない（つられて変わる項目はホストの画面が直した：GAME_PROTOCOL 第29版）。持ち時間なしも断る
        const ok = derive(rules);
        if (typeof ok === "string") return ok;
        // 席の数はルールの人数（三麻 3・四麻 4）。なくなった席に座っていた人は席を立つ（席の鍵は使えない）
        const gone = this.rooms.setForm(room, { rules });
        for (const x of this.byRoom.get(room) ?? []) if (x.member && gone.includes(x.member.id)) x.unseat();
        // そのルールで使えなくなった AI の席は空き席にし、全員に知らせる（GAME_RULES_EDIT §3、Q9・Q10。RuleBot の席はそのまま）
        const models = this.opts.match.models;
        const cleared: { seat: number; model: string; problems: string[] }[] = [];
        room.seats.forEach((s, i) => {
          if (s.kind !== "ai" || s.model === null) return;
          const problems = models ? models.problems(s.model, rules) : ["no such model on the server"];
          if (!problems.length) return;
          cleared.push({ seat: i, model: s.model, problems });
          this.rooms.setSeat(room, i, { kind: "open" });
        });
        if (cleared.length) after = () => this.sendRoom(room, { type: "seat_cleared", seats: cleared });
        break;
      }
      case "set_seat": {
        if (!host) return "only the host does this";
        if (m.seat >= room.seats.length) return "bad_seats";
        if (m.spec.kind === "ai" && m.spec.model !== null) {
          // 使えないモデルは、黙って RuleBot にせず断る
          const { models } = this.opts.match;
          const why = models ? models.refusal(m.spec.model, room.rules) : "no such model on the server";
          if (why) return why;
        }
        const was = room.seats[m.seat];
        this.rooms.setSeat(room, m.seat, m.spec);
        // 席から外した人の席の鍵は使えない
        if (was?.kind === "human" && was.member !== null) for (const x of this.byRoom.get(room) ?? []) if (x.member?.id === was.member) x.unseat();
        break;
      }
      case "pass_host": {
        if (!host) return "only the host does this";
        if (!room.members[m.to]) return "no such member";
        room.host = m.to;
        break;
      }
      case "start":
        if (!host) return "only the host starts the game";
        if (!this.rooms.full(room)) return "seats are still open";
        return this.start(room, true);
    }
    this.broadcastRoom(room);
    after();
    return null;
  }

  /**
   * 始める：くじで席を並べ替えて対局を作り、③-1 の窓（start_check と残りの秒）を座っている人に送る。全員の OK か 15 秒の早い方で配牌。
   * OK が届かなかった席は、始めから代わりの打ち手（戻れば次の判断から本人）。ok が false なら OK のない 2 秒の窓（2 回目）
   */
  start(room: Room, ok: boolean): string | null {
    const order = (this.opts.lots ?? drawLots)(room.seats.length);
    this.reseat(room, order);
    let match: Match;
    try {
      match = new Match(
        room,
        (seat, m) => {
          for (const x of this.byRoom.get(room) ?? []) if (x.seat === seat) x.send(m as ServerMessage);
        },
        () => this.broadcastRoom(room),
        this.opts.match,
      );
    } catch (e) {
      // 持ち時間の範囲など、エンジンが断った設定。席は待つ部屋の並びに戻す
      this.reseat(room, order.map((_, i) => order.indexOf(i)));
      return e instanceof Error ? e.message : String(e);
    }
    room.state = "playing";
    this.matches.set(room, match);
    const people = room.seats.flatMap((s, i) => (s.kind === "human" ? [i] : []));
    // 席はくじの後。だれが自分かは、画面がメンバーの番号で見分ける（座った時の席の番号はくじで変わる）
    const seats = room.seats.map((s, seat) => ({ seat, kind: s.kind, member: s.kind === "human" ? s.member : null, name: s.kind === "human" ? s.name : s.model }));
    const shown: ServerMessage = { type: "start_check", seats, ok };
    this.toSeated(room, shown);
    this.broadcastRoom(room);
    void this.waitStart(room, match, people, ok, shown);
    return null;
  }

  private async waitStart(room: Room, match: Match, people: number[], ok: boolean, shown: ServerMessage): Promise<void> {
    const waiting = new Set(ok ? people : []);
    let done!: () => void;
    const all = new Promise<void>((r) => (done = r));
    this.checks.set(room, { waiting, done, shown });
    const t0 = this.clock.now();
    const seconds = ok ? START_OK_SECONDS : START_QUIET_SECONDS;
    let settled = false;
    void all.then(() => (settled = true));
    if (!waiting.size && ok) done();
    // 残りの秒はサーバーが送る（Q3）。全員の OK が届けば、そこで始める
    for (let left = seconds; left >= 0 && !(ok && settled); left--) {
      this.toSeated(room, { type: "start_wait", left });
      if (left > 0) await Promise.race([all, this.clock.sleep(t0 + (seconds - left + 1) * 1000 - this.clock.now())]);
    }
    if (ok && !settled) await Promise.race([all, this.clock.sleep(Math.max(0, t0 + START_WAIT_MS - this.clock.now()))]);
    this.checks.delete(room);
    for (const seat of waiting) match.standinFromStart(seat);
    this.live.add(room);
    for (const x of this.byRoom.get(room) ?? []) if (x.seat >= 0) x.send({ type: "started", seat: x.seat, ...form(room) });
    this.broadcastRoom(room);
    // 窓の間に切れた人は、配牌から切れた席として扱う
    for (const seat of people) {
      const s = room.seats[seat];
      if (s?.kind === "human" && !s.connected) match.leave(seat);
    }
    this.running.add(match);
    await match.run();
    this.running.delete(match);
    this.paced.push(match.pace());
    if (this.paced.length > PACE_KEPT) this.paced.shift();
    this.live.delete(room);
    this.keepGame(room, match);
    // 待機部屋に戻る（座っていた人は座ったまま。部屋の寿命は最後の入室から数えたまま：GAME_FRIEND_FLOW §1.1）
    room.state = "waiting";
    this.broadcastRoom(room);
    if (match.over) await this.waitAgain(room, match);
  }

  /**
   * 終わった・止まった対局を部屋の一覧に入れる（新しいものが後ろ。ROOM_GAMES_MAX を超えたら古いものから忘れる）。
   * 最後まで終わった対局は、成績の行も足す（人の席だけ。点と着順は牌譜の game_end のまま：エンジンが決めた値）
   */
  private keepGame(room: Room, match: Match): void {
    const r = match.result;
    if (!r) return;
    const list = this.games.get(room) ?? [];
    list.push({ game_id: r.game_id, rules: r.rules, ended_at: r.ended_at, end: r.end });
    this.games.set(room, list.slice(-(this.opts.roomGames ?? ROOM_GAMES_MAX)));
    const line = r.end === "finished" && r.log !== null ? statLineOf(room, r, r.log) : null;
    if (!line) return;
    this.stats.set(room, [...(this.stats.get(room) ?? []), line]);
    this.opts.store?.addStats(room, line);
  }

  /** 部屋の最後の対局の牌譜（終わってから。メモリにある、次の開始までの対局）。なければ断る理由 */
  lastLog(room: Room): { text: string } | string {
    const text = this.matches.get(room)?.log() ?? null;
    return text === null ? "the full log is given only after the game ends" : { text };
  }

  /**
   * 一覧の対局の牌譜（記録から読む：GAME_UI §10.2.21 の案 B）。なければ断る理由。
   * その部屋の一覧にある番号だけ（ほかの部屋の番号・一覧にない番号は no such game）。記録のフォルダの外を読まないことは records.ts の read も見る
   */
  async gameLog(room: Room, gameId: string): Promise<{ text: string } | string> {
    if (!(this.games.get(room) ?? []).some((x) => x.game_id === gameId)) return "no such game";
    const text = (await this.opts.records?.read(gameId)) ?? null;
    return text === null ? "no log for this game" : { text };
  }

  /**
   * 通算成績のタブ（GAME_PROTOCOL 第29版・第30版、GAME_RULES_EDIT §6.1・§6.2、S1-h）：ルールの値の指紋（stats-key.ts の tabKey）ごと、初めて打った順。
   * 持ち時間・牌譜の公開範囲だけが違う対局は同じタブ。rules はそのタブの最初の対局のルール。行はメンバーの番号の順、名前は今の名前。
   * 祝儀（C1）：祝儀のあるタブだけ数える。新しい行は席ごとの chips、前の行は残してある牌譜の game_end.chips_total から読む時に埋める（ファイルは書き替えない）。
   * どちらもない対局があれば、その人の chips_total は null
   */
  async statsOf(room: Room): Promise<StatsTab[]> {
    type Sum = { score: number; rank: number; chips: number | null };
    const tabs = new Map<string, StatsTab & { sums: Map<number, Sum> }>();
    const keys = new Map<string, { key: string; length: GameLength; chips: boolean }>();
    for (const line of this.stats.get(room) ?? []) {
      const id = JSON.stringify(line.rules);
      let k = keys.get(id);
      if (!k) {
        const full = fullOf(line.rules);
        // 読めたルールの行だけがここに来る（room-store が rules_full を通らない行を読まない）。通らなければ名前と長さで分ける
        k = typeof full === "string" ? { key: plainTabKey(line.rules.base), length: "single", chips: false } : { key: await tabKey(line.rules.base, full), length: full.table!.length as GameLength, chips: full.chips?.enabled === true };
        keys.set(id, k);
      }
      const tab = tabs.get(k.key) ?? { key: k.key, rules: line.rules, length: k.length, chips: k.chips, rows: [] as StatsRow[], sums: new Map<number, Sum>() };
      tabs.set(k.key, tab);
      const chips = tab.chips && line.seats.some((s) => s.chips === undefined) ? await this.chipsOf(line.game_id) : null;
      for (const s of line.seats) {
        let row = tab.rows.find((x) => x.member === s.member);
        if (!row) tab.rows.push((row = { member: s.member, name: "", games: 0, ranks: Array<number>(seatsOf(line)).fill(0), mean_rank: 0, mean_score: 0, total_score: 0, standin_games: 0, chips_total: 0 }));
        const sum = tab.sums.get(s.member) ?? { score: 0, rank: 0, chips: 0 };
        tab.sums.set(s.member, sum);
        row.games++;
        row.ranks[s.rank - 1]!++;
        if (s.standin) row.standin_games++;
        sum.score += s.score;
        sum.rank += s.rank;
        if (tab.chips) {
          const c = s.chips ?? chips?.[s.seat];
          sum.chips = sum.chips === null || c === undefined ? null : sum.chips + c;
        }
      }
    }
    return [...tabs.values()].map(({ sums, ...tab }) => ({
      ...tab,
      rows: tab.rows
        .sort((a, b) => a.member - b.member)
        .map((r) => {
          const sum = sums.get(r.member)!;
          return { ...r, name: room.members[r.member]?.name ?? "", mean_rank: round(sum.rank / r.games), mean_score: round(sum.score / r.games), total_score: sum.score, chips_total: tab.chips ? sum.chips : 0 };
        }),
    }));
  }

  /** 前の成績の行の祝儀：残してある牌譜の game_end.chips_total（席ごと）。牌譜がない・読めなければ null。読んだ答えは覚える（ファイルは書き替えない） */
  private async chipsOf(gameId: string): Promise<number[] | null> {
    if (this.chipsRead.has(gameId)) return this.chipsRead.get(gameId)!;
    const text = (await this.opts.records?.read(gameId).catch(() => null)) ?? null;
    let got: number[] | null = null;
    for (const t of text?.split("\n") ?? []) {
      if (!t.includes('"game_end"')) continue;
      try {
        const e = JSON.parse(t) as { type?: string; chips_total?: unknown };
        if (e.type === "game_end" && Array.isArray(e.chips_total) && e.chips_total.every((x) => Number.isInteger(x))) got = e.chips_total as number[];
      } catch {
        // 壊れた行は読まない
      }
    }
    this.chipsRead.set(gameId, got);
    return got;
  }

  /**
   * ③-5「もう 1 ゲーム！」の待ち（GAME_FRIEND_FLOW ③-5、GAME_PROTOCOL §5.9）。終局の update を送った時から 10 秒、残りを again_wait で送る。
   * 人の席の全員が押せば（AI の席は押したものに数える）、くじを引き直して OK のない ③-1（start_check {ok: false}）。ルールは前のまま。
   * 終局の時に代わりの打ち手か切れた人がいれば、待たずに again_off {why: "standin"}。だれかが戻った・切れた・席やルールを変えたら "left"、10 秒で "timeout"
   */
  private async waitAgain(room: Room, match: Match): Promise<void> {
    const people = room.seats.flatMap((s, i) => (s.kind === "human" ? [i] : []));
    if (match.anyAway() || people.some((i) => !(room.seats[i] as { connected: boolean }).connected)) return this.toSeated(room, { type: "again_off", why: "standin" });
    let why: "left" | "standin" | "timeout" | null | undefined;
    let wake!: () => void;
    const settled = new Promise<void>((r) => (wake = r));
    const w: AgainWait = {
      waiting: new Set(people),
      // そろわない知らせは決まったその場で送る（ホストが ② から始めた時に、新しい ③-1 の窓より後に届かないように）
      end: (x) => {
        if (why !== undefined) return;
        why = x;
        this.agains.delete(room);
        if (x !== null) this.toSeated(room, { type: "again_off", why: x });
        wake();
      },
    };
    this.agains.set(room, w);
    const t0 = this.clock.now();
    for (let left = AGAIN_SECONDS; left >= 0 && why === undefined; left--) {
      this.toSeated(room, { type: "again_wait", left });
      if (left > 0) await Promise.race([settled, this.clock.sleep(t0 + (AGAIN_SECONDS - left + 1) * 1000 - this.clock.now())]);
    }
    w.end("timeout");
    // そろった：くじを引き直して OK のない ③-1。エンジンが断った時（起きない見込み）は、そろわないと知らせる
    if (why === null && this.start(room, false)) this.toSeated(room, { type: "again_off", why: "left" });
  }

  /** 「もう 1 ゲーム！」：対局に座っていた人だけ、待ちの間だけ。できなければ理由 */
  again(room: Room, member: Member): string | null {
    const w = this.agains.get(room);
    if (!w) return "the time to play again is over";
    const seat = this.rooms.seatOfMember(room, member);
    if (seat < 0) return "you did not play this game";
    w.waiting.delete(seat);
    if (!w.waiting.size) w.end(null);
    return null;
  }

  /** 「待機場所に戻る」：待ちの間なら、そろわないと全員に知らせる（押した人の画面は自分で ② に替える） */
  toLobby(room: Room): void {
    this.agains.get(room)?.end("left");
  }

  /** ③-1 の窓の間に戻った人に、窓を送り直す */
  showCheck(c: Connection): void {
    const check = c.room && this.checks.get(c.room);
    if (check && c.seat >= 0) c.send(check.shown);
  }

  /** ③-1 の OK（窓の間だけ。前の窓のもの・2 回目の OK のない窓のものは捨てる） */
  startOk(room: Room, seat: number): void {
    const c = this.checks.get(room);
    if (!c || !c.waiting.delete(seat)) return;
    if (!c.waiting.size) c.done();
  }

  /** サーバーを止める：打っている対局を止めて、そこまでを残す */
  stop(): void {
    for (const m of this.running) m.halt("server_stopped");
  }

  /** 座っている人の受け口に送る */
  private toSeated(room: Room, m: ServerMessage): void {
    for (const x of this.byRoom.get(room) ?? []) if (x.seat >= 0) x.send(m);
  }

  /** 席を並べ替える（席の鍵・名前は席の中身と一緒に動く。受け口の席の番号も直す） */
  private reseat(room: Room, order: number[]): void {
    room.seats = order.map((i) => room.seats[i]!);
    for (const c of this.byRoom.get(room) ?? []) if (c.seat >= 0) c.seat = order.indexOf(c.seat);
  }

  /** 部屋の全員に部屋の様子（メンバー・席・ルール・代わりの打ち手か）。代わりの打ち手かは、見る人ごとに見せてよい範囲で */
  /** 部屋の全員に送る */
  sendRoom(room: Room, m: OnlineMessage): void {
    for (const c of this.byRoom.get(room) ?? []) c.send(m);
  }

  broadcastRoom(room: Room): void {
    const pub = this.rooms.publicRoom(room);
    const match = this.inMatch(room) ? this.matches.get(room) : undefined;
    // 牌譜があるか：記録に残っている（か書いている途中の）ものだけ。30 日・300 MB で消えたもの・書けなかったものは「牌譜なし」
    const records = this.opts.records;
    const games = (this.games.get(room) ?? []).map((g) => ({ ...g, log: records?.has(g.game_id) ?? false }));
    for (const c of this.byRoom.get(room) ?? [])
      c.send({
        type: "room",
        code: room.code,
        host: room.host,
        members: pub.members,
        seats: pub.seats.map((s) => ({ ...s, standin: match?.standingIn(s.seat, c.seat) ?? false })),
        state: room.state,
        ...form(room),
        rules_full: room.full,
        models: this.opts.match.models?.fits(room.rules) ?? [],
        games,
      });
    // 部屋の様子をファイルに（中身が前と同じなら書かない：つながった・切れただけの時）
    this.opts.store?.save(room, this.games.get(room) ?? []);
  }
}

/** 平均を小数 2 桁に（表に出す値） */
const round = (x: number) => Math.round(x * 100) / 100;

/** 最後まで終わった対局の成績の行（人の席だけ）。牌譜の game_end の点と着順と祝儀の枚数（chips_total、S1-h の C1）、game_start の standins（代わりの打ち手が打った席）から */
export function statLineOf(room: Room, r: { game_id: string; rules: Room["rules"]; ended_at: string }, log: string): StatLine | null {
  let end: { scores?: number[]; ranks?: number[]; chips_total?: number[] } | undefined;
  const away = new Set<number>();
  for (const text of log.split("\n")) {
    if (!text.trim()) continue;
    const e = JSON.parse(text) as { type?: string; scores?: number[]; ranks?: number[]; chips_total?: number[]; standins?: { seat: number }[]; standin?: { seat: number } };
    if (e.type === "game_start") for (const x of [...(e.standins ?? []), ...(e.standin ? [e.standin] : [])]) away.add(x.seat);
    if (e.type === "game_end") end = e;
  }
  if (!end?.scores || !end.ranks) return null;
  const seats = room.seats.flatMap((s, seat) => (s.kind === "human" && s.member !== null ? [{ seat, member: s.member, name: s.name ?? room.members[s.member]!.name, score: end!.scores![seat]!, rank: end!.ranks![seat]!, standin: away.has(seat), ...(Number.isInteger(end!.chips_total?.[seat]) ? { chips: end!.chips_total![seat]! } : {}) }] : []));
  return { game_id: r.game_id, rules: r.rules, ended_at: r.ended_at, seats };
}

/** set_rules のルール（第24版の {base, edits}。移る間の古い形〔名前・length・time〕は {base, edits} に直す。両方あって値が違えば断る） */
export function rulesOf(m: Extract<ClientMessage, { type: "set_rules" }>): RoomRules | string {
  if (typeof m.rules === "string") return detailOf(m.rules, m.length ?? "single", m.time);
  const d = derive(m.rules);
  if (typeof d === "string") return d;
  if (m.length !== undefined && m.length !== d.length) return `length ${m.length} differs from table.length ${d.length} of the rules`;
  if (m.time !== undefined && (m.time.per_action !== d.time.per_action || m.time.reserve !== d.time.reserve)) return "time differs from time.* of the rules";
  return m.rules;
}
