// 受け口（src/hub.ts、GAME_UI §10.2.21、GAME_PROTOCOL §5.9）：版が合うまで何も受けない、入室の鍵と席の鍵は受け口に結び付く、
// ほかの人の鍵・でたらめな鍵は同じ言葉で拒む、部屋の様子に鍵は出ない、ホストだけの操作、ホストがいなくても部屋は残る、
// ③-1 開始の知らせの窓（OK を待つ・15 秒・OK のない席は始めから代わりの打ち手）、対局の後は待機部屋に戻る、合言葉、拒み続けたら切る
import { randomBytes } from "node:crypto";
import { ManualClock } from "@mj/engine/manual-clock";
import { ONLINE_PROTOCOL } from "@mj/engine/online";
import { NO_PACING } from "@mj/engine/pacing";
import { describe, expect, it } from "vitest";
import { Hub, type HubOptions, START_OK_SECONDS, type ServerMessage } from "../src/hub.ts";
import { Budget } from "../src/messages.ts";
import { Rooms } from "../src/rooms.ts";
import { Player, tick, until } from "./player.ts";

type Kind<T extends ServerMessage["type"]> = Extract<ServerMessage, { type: T }>;
const TIME = { enabled: true, per_action: 10, reserve: 20 };
function setup(opts: Partial<HubOptions> = {}) {
  const hub = new Hub(new Rooms(() => 0), { hostPassword: "", screen: "test", lots: (n) => Array.from({ length: n }, (_, i) => i), match: { engineGit: "test", pacing: NO_PACING, seed: "0x5", log: () => {} }, ...opts });
  const open = () => {
    const got: ServerMessage[] = [];
    const closed: string[] = [];
    const c = hub.connect(
      (m) => got.push(m),
      (why) => closed.push(why),
    );
    const say = (m: unknown) => c.receive(JSON.stringify(m));
    say({ type: "hello", protocol: ONLINE_PROTOCOL, screen: "test" });
    const of = <T extends ServerMessage["type"]>(t: T) => got.filter((m): m is Kind<T> => m.type === t);
    const me = { player: randomBytes(16).toString("hex"), key: "" };
    const lobby = (m: object) => say({ ...m, member_key: me.key });
    const track = () => (me.key = of("entered").at(-1)?.member_key ?? me.key);
    return { c, got, closed, say: (m: unknown) => (say(m), track()), of, me, lobby, last: () => got.at(-1) };
  };
  return { hub, open };
}
function room(s = setup()) {
  const host = s.open();
  host.say({ type: "create", name: "主", player: host.me.player });
  const entered = host.of("entered")[0]!;
  const friend = s.open();
  friend.say({ type: "enter", room: entered.room, name: "友人", player: friend.me.player });
  return { ...s, host, friend, code: entered.room };
}

describe("hub: entering and the room", () => {
  it("answers hello with the protocol, and closes on a different protocol (the screen must reload)", () => {
    const { open, hub } = setup();
    const a = open();
    expect(a.got[0]).toEqual({ type: "hello", protocol: ONLINE_PROTOCOL, screen: "test", models: [] });
    const got: ServerMessage[] = [];
    const closed: string[] = [];
    hub.connect((m) => got.push(m), (w) => closed.push(w)).receive(JSON.stringify({ type: "hello", protocol: ONLINE_PROTOCOL - 1, screen: "old" }));
    expect(got[0]).toMatchObject({ type: "error", fatal: true });
    expect(closed).toEqual(["protocol"]);
  });

  it("takes nothing before hello", () => {
    const { hub } = setup();
    const got: ServerMessage[] = [];
    hub.connect((m) => got.push(m)).receive(JSON.stringify({ type: "enter", room: "A", name: "a", player: "0".repeat(32) }));
    expect(got).toEqual([{ type: "rejected", message: "hello first" }]);
  });

  it("create makes the maker the host member, seated nowhere; a friend enters; everyone gets the room without keys or player numbers", () => {
    const { host, friend, code } = room();
    expect(host.of("entered")[0]).toMatchObject({ room: code, member: 0 });
    expect(friend.of("entered")[0]).toMatchObject({ room: code, member: 1 });
    expect(host.last()).toEqual({
      type: "room",
      code,
      host: 0,
      members: [
        { member: 0, name: "主", connected: true },
        { member: 1, name: "友人", connected: true },
      ],
      seats: [0, 1, 2].map((seat) => ({ seat, kind: "open", member: null, name: null, connected: false, standin: false })),
      state: "waiting",
      rules: "tenhou-sanma",
      length: "single",
      time: { enabled: true, per_action: 3, reserve: 20 },
    });
    expect(friend.last()).toEqual(host.last());
    for (const secret of [friend.me.key, friend.me.player]) expect(JSON.stringify(host.got)).not.toContain(secret);
    for (const secret of [host.me.key, host.me.player]) expect(JSON.stringify(friend.got)).not.toContain(secret);
  });

  it("people sit themselves and get a seat key only they see; a taken seat is refused; stand frees it and the old seat key opens nothing", () => {
    const { host, friend } = room();
    host.lobby({ type: "sit", seat: 2 });
    const hs = host.of("seated")[0]!;
    expect(hs.seat).toBe(2);
    friend.lobby({ type: "sit", seat: 2 });
    expect(friend.last()).toEqual({ type: "rejected", message: "taken" });
    expect(JSON.stringify(friend.got)).not.toContain(hs.seat_key);
    expect(friend.of("room").at(-1)!.seats[2]).toMatchObject({ kind: "human", member: 0, name: "主", connected: true });
    host.lobby({ type: "stand" });
    expect(host.of("room").at(-1)!.seats[2]).toMatchObject({ kind: "open" });
    host.say({ type: "start_ok", seat_key: hs.seat_key });
    expect(host.last()).toEqual({ type: "rejected", message: "not your seat" });
  });

  it("refuses game actions with another seat's key with the same words as a made-up key, and room actions with another member's key", () => {
    const { host, friend } = room();
    host.lobby({ type: "sit", seat: 0 });
    friend.lobby({ type: "sit", seat: 1 });
    const fk = friend.of("seated")[0]!.seat_key;
    host.say({ type: "act", seat_key: fk, action: "5p", decision: 0 });
    const other = host.last();
    host.say({ type: "act", seat_key: "x".repeat(43), action: "5p", decision: 0 });
    expect(other).toEqual({ type: "rejected", message: "not your seat" });
    expect(host.last()).toEqual(other);
    host.say({ type: "act", seat_key: host.of("seated")[0]!.seat_key, action: "5p", decision: 0 });
    expect(host.last()).toEqual({ type: "rejected", message: "the game has not started" });
    host.say({ type: "stand", member_key: friend.me.key });
    expect(host.last()).toEqual({ type: "rejected", message: "not your room" });
    expect(host.of("room").at(-1)!.seats[1]).toMatchObject({ member: 1 });
  });

  it("only the host sets the rules, the seats and the host; set_seat can take a person off a seat (the person stays in the room)", () => {
    const { host, friend } = room();
    friend.lobby({ type: "sit", seat: 0 });
    for (const m of [{ type: "set_rules", rules: "fever-sanma", length: "single", time: TIME }, { type: "set_seat", seat: 1, spec: { kind: "ai", model: null } }, { type: "pass_host", to: 1 }, { type: "start" }]) {
      friend.lobby(m);
      expect(friend.last()).toMatchObject({ type: "rejected", message: m.type === "start" ? "only the host starts the game" : "only the host does this" });
    }
    host.lobby({ type: "set_rules", rules: "fever-sanma", length: "single", time: TIME });
    host.lobby({ type: "set_seat", seat: 1, spec: { kind: "ai", model: null } });
    expect(friend.of("room").at(-1)).toMatchObject({ rules: "fever-sanma", time: TIME, seats: [{ kind: "human" }, { kind: "ai", name: null }, { kind: "open" }] });
    host.lobby({ type: "set_seat", seat: 0, spec: { kind: "open" } });
    expect(friend.of("room").at(-1)!.seats[0]).toMatchObject({ kind: "open" });
    expect(friend.of("room").at(-1)!.members).toHaveLength(2);
    friend.say({ type: "start_ok", seat_key: friend.of("seated")[0]!.seat_key });
    expect(friend.last()).toEqual({ type: "rejected", message: "not your seat" });
    host.lobby({ type: "pass_host", to: 1 });
    expect(friend.of("room").at(-1)!.host).toBe(1);
    host.lobby({ type: "set_seat", seat: 0, spec: { kind: "open" } });
    expect(host.last()).toEqual({ type: "rejected", message: "only the host does this" });
    host.lobby({ type: "pass_host", to: 7 });
    friend.lobby({ type: "pass_host", to: 7 });
    expect(friend.last()).toEqual({ type: "rejected", message: "no such member" });
  });

  it("the room stays when the host goes; rejoin with the member key gives back the same member, the seat and a new seat key", () => {
    const { open, host, friend, code } = room();
    friend.lobby({ type: "sit", seat: 1 });
    const old = friend.of("seated")[0]!.seat_key;
    host.c.gone();
    expect(friend.closed).toEqual([]);
    expect(friend.of("room").at(-1)).toMatchObject({ host: 0, members: [{ connected: false }, { connected: true }] });
    friend.c.gone();
    const back = open();
    back.say({ type: "rejoin", room: code, member_key: friend.me.key });
    expect(back.of("entered")[0]).toMatchObject({ room: code, member: 1 });
    const seated = back.of("seated")[0]!;
    expect(seated.seat).toBe(1);
    expect(seated.seat_key).not.toBe(old);
    back.say({ type: "start_ok", seat_key: old });
    expect(back.last()).toEqual({ type: "rejected", message: "not your seat" });
    expect(back.of("room").at(-1)!.seats[1]).toMatchObject({ member: 1, connected: true });
    // 入室の鍵が違う・部屋がないは、言い分けない
    const x = open();
    x.say({ type: "rejoin", room: code, member_key: "x".repeat(43) });
    x.say({ type: "rejoin", room: "0".repeat(16), member_key: friend.me.key });
    expect(x.of("rejected").map((m) => m.message)).toEqual(["no_room", "no_room"]);
  });

  it("a second screen of the same member closes the first; entering again with the same player number is the same member", () => {
    const { open, friend, code } = room();
    const second = open();
    second.say({ type: "rejoin", room: code, member_key: friend.me.key });
    expect(friend.closed).toHaveLength(1);
    const third = open();
    third.me.player = friend.me.player;
    third.say({ type: "enter", room: code, name: "友人B", player: friend.me.player });
    expect(third.of("entered")[0]!.member).toBe(1);
    expect(second.closed).toHaveLength(1);
    expect(third.of("room").at(-1)!.members.map((m) => m.name)).toEqual(["主", "友人B"]);
  });

  it("refuses a second room on the same connection", () => {
    const { host, friend, code } = room();
    host.say({ type: "enter", room: code, name: "again", player: host.me.player });
    expect(host.last()).toEqual({ type: "rejected", message: "already in a room" });
    friend.say({ type: "create", name: "b", player: friend.me.player });
    expect(friend.last()).toEqual({ type: "rejected", message: "already in a room" });
  });

  it("needs the host password to create a room when one is set (compared by sha256, same time)", () => {
    const s = setup({ hostPassword: "p".repeat(20) });
    const a = s.open();
    a.say({ type: "create", name: "主", player: a.me.player });
    expect(a.last()).toEqual({ type: "rejected", message: "wrong password" });
    a.say({ type: "create", name: "主", player: a.me.player, password: "p".repeat(19) });
    expect(a.last()).toEqual({ type: "rejected", message: "wrong password" });
    a.say({ type: "create", name: "主", player: a.me.player, password: "p".repeat(20) });
    expect(a.last()?.type).toBe("room");
  });

  it("closes a connection that keeps sending refused messages, or sends too many", () => {
    const s = setup({ maxRejects: 3 });
    const a = s.open();
    for (let i = 0; i < 3; i++) a.say({ type: "selfplay" });
    expect(a.closed).toEqual(["too many rejects"]);
    let now = 0;
    const b = setup({ budget: () => new Budget(1, 2, () => now) }).open();
    b.say({ type: "enter", room: "A", name: "a", player: b.me.player });
    expect(b.closed).toEqual([]);
    b.say({ type: "enter", room: "A", name: "a", player: b.me.player });
    expect(b.closed).toEqual(["too many rejects"]);
    expect(b.last()).toEqual({ type: "rejected", message: "too many messages" });
  });
});

describe("hub: the start window (③-1) and back to the room", () => {
  /** 人 2 人と AI 1 席の部屋（主が席 0、友人が席 1） */
  const seated = (opts: Partial<HubOptions> = {}, time: object = TIME) => {
    const clock = new ManualClock();
    const s = setup({ startClock: clock, ...opts });
    const hub = s.hub;
    const a = new Player(hub);
    const b = new Player(hub);
    a.say({ type: "create", name: "主", player: a.player });
    a.lobby({ type: "set_rules", rules: "tenhou-sanma", length: "single", time });
    b.say({ type: "enter", room: a.room, name: "友人", player: b.player });
    a.lobby({ type: "sit", seat: 0 });
    b.lobby({ type: "sit", seat: 1 });
    a.lobby({ type: "set_seat", seat: 2, spec: { kind: "ai", model: null } });
    return { hub, clock, a, b };
  };

  it("start needs every seat; then everyone seated gets the window, the seconds left from the server, and the deal comes when all said OK", async () => {
    const { hub, a, b } = seated();
    a.autoStart = b.autoStart = false;
    // 席に座っていないメンバーには、窓も局の行も届かない
    const watcher = new Player(hub);
    watcher.say({ type: "enter", room: a.room, name: "見る人", player: watcher.player });
    a.lobby({ type: "set_seat", seat: 2, spec: { kind: "open" } });
    a.lobby({ type: "start" });
    expect(a.of("rejected").at(-1)!.message).toBe("seats are still open");
    a.lobby({ type: "set_seat", seat: 2, spec: { kind: "ai", model: null } });
    a.lobby({ type: "start" });
    for (const p of [a, b]) {
      expect(p.of("start_check")).toEqual([{ type: "start_check", ok: true, seats: [{ seat: 0, kind: "human", member: 0, name: "主" }, { seat: 1, kind: "human", member: 1, name: "友人" }, { seat: 2, kind: "ai", member: null, name: null }] }]);
      expect(p.of("start_wait")).toEqual([{ type: "start_wait", left: START_OK_SECONDS }]);
    }
    expect(a.of("room").at(-1)!.state).toBe("playing");
    a.lobby({ type: "start" });
    expect(a.of("rejected").at(-1)!.message).toBe("started");
    a.say({ type: "start_ok", seat_key: a.key });
    await tick(5);
    expect(a.of("started")).toEqual([]);
    b.say({ type: "start_ok", seat_key: b.key });
    await until(() => a.of("started").length === 1 && b.of("started").length === 1, "started");
    expect(a.of("started")[0]).toMatchObject({ seat: 0, rules: "tenhou-sanma", length: "single", time: TIME });
    await Promise.all([a.ended, b.ended]);
    await until(() => a.of("room").at(-1)!.state === "waiting", "back to the room");
    expect(a.of("room").at(-1)!.seats.map((s) => s.kind)).toEqual(["human", "human", "ai"]);
    expect(watcher.of("start_check")).toEqual([]);
    expect(watcher.of("update")).toEqual([]);
    expect(watcher.of("room").at(-1)!.state).toBe("waiting");
  });

  it("the window shows the seats after the draw, with the member numbers (the seat numbers change with the draw)", async () => {
    const { a, b } = seated({ lots: () => [1, 0, 2] });
    a.lobby({ type: "start" });
    expect(a.of("start_check")[0]!.seats.map((x) => [x.seat, x.member, x.name])).toEqual([[0, 1, "友人"], [1, 0, "主"], [2, null, null]]);
    await until(() => a.of("started").length === 1, "started");
    expect([a.of("started")[0]!.seat, b.of("started")[0]!.seat]).toEqual([1, 0]);
    await Promise.all([a.ended, b.ended]);
  });

  it("a seat with no OK in 15 seconds starts with a stand-in; it plays from its next decision when the person comes back (back)", async () => {
    const { hub, a, b, clock } = seated();
    b.autoStart = false;
    b.pick = () => null;
    a.lobby({ type: "start" });
    await tick(5);
    expect(a.of("started")).toEqual([]);
    for (let i = 0; i < START_OK_SECONDS; i++) await clock.advance(1000);
    expect(b.of("start_wait").map((m) => m.left)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
    expect(a.of("started")).toEqual([]);
    await clock.advance(5000);
    await until(() => b.of("started").length === 1, "started after 15 seconds");
    await until(() => b.of("room").some((m) => m.seats[1]!.standin), "the person is told the stand-in plays");
    b.say({ type: "back", seat_key: b.key });
    b.pick = new Player(hub).pick;
    await Promise.all([a.ended, b.ended]);
    expect(b.of("rejected")).toEqual([]);
  });

  it("a person who goes during the window is not waited for; an OK after the window is ignored", async () => {
    // 切れた席は持ち時間が過ぎてから代わりが打つ：待たないよう短く
    const { hub, a, b, clock } = seated({}, { enabled: true, per_action: 0.1, reserve: 0 });
    b.autoStart = false;
    a.lobby({ type: "start" });
    const key = b.key;
    b.conn.gone();
    await until(() => a.of("started").length === 1, "started without waiting");
    expect(clock.now()).toBe(0);
    const x = new Player(hub);
    x.say({ type: "start_ok", seat_key: key });
    expect(x.of("rejected").at(-1)!.message).toBe("not your seat");
    await a.ended;
  });

  it("a person who comes back during the window gets it again, and plays from the deal", async () => {
    const { hub, a, b } = seated();
    a.autoStart = b.autoStart = false;
    a.lobby({ type: "start" });
    b.conn.gone();
    const b2 = new Player(hub);
    b2.autoStart = false;
    b2.rejoinAs(b);
    expect(b2.of("start_check")).toEqual([a.of("start_check")[0]]);
    a.say({ type: "start_ok", seat_key: a.key });
    await until(() => b2.of("started").length === 1, "started");
    await Promise.all([a.ended, b2.ended]);
    expect(b2.of("room").some((m) => m.state === "playing" && m.seats[1]!.standin)).toBe(false);
  });

  it("rejoin during the game gives resumed and the lines so far; after the game the room is waiting and a new start can be made", async () => {
    const { hub, a, b } = seated();
    let n = 0;
    b.pick = (u) => (++n === 3 ? null : u.choices!.find((c) => c.endsWith(":tsumogiri")) ?? u.choices!.find((c) => c === "pass") ?? u.choices![0]!);
    a.lobby({ type: "start" });
    await until(() => n >= 3, "the third decision");
    b.conn.gone();
    const b2 = new Player(hub);
    b2.rejoinAs(b);
    expect(b2.of("resumed")).toEqual([{ type: "resumed", room: a.room, seat: 1, rules: "tenhou-sanma", length: "single", time: TIME, over: false }]);
    expect(b2.of("update")[0]!.from).toBe(0);
    await Promise.all([a.ended, b2.ended]);
    await until(() => a.of("room").at(-1)!.state === "waiting", "back to the room");
    // 牌譜は、終わった後も席の鍵で取れる
    b2.say({ type: "log", seat_key: b2.key });
    expect(b2.of("log")).toHaveLength(1);
    const before = a.of("start_check").length;
    a.lobby({ type: "start" });
    expect(a.of("start_check")).toHaveLength(before + 1);
  });
});
