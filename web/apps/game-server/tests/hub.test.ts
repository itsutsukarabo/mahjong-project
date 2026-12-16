// 受け口（src/hub.ts）：版が合うまで何も受けない、席は鍵で決まり受け口に結び付く、ほかの席の鍵・でたらめな鍵は同じ言葉で拒む、
// 席の一覧に鍵は出ない、合言葉、拒み続けたら切る
import { ONLINE_PROTOCOL } from "@mj/engine/online";
import { describe, expect, it } from "vitest";
import { Hub, type ServerMessage } from "../src/hub.ts";
import { Budget } from "../src/messages.ts";
import { Rooms } from "../src/rooms.ts";

const SEATS = [{ kind: "human" }, { kind: "human" }, { kind: "ai", model: null }];
const TIME = { enabled: true, per_action: 10, reserve: 20 };
function setup(opts: { hostPassword?: string; maxRejects?: number; budget?: () => Budget } = {}) {
  const hub = new Hub(new Rooms(() => 0), { hostPassword: opts.hostPassword ?? "", screen: "test", match: { engineGit: "test" }, ...opts });
  const open = () => {
    const got: ServerMessage[] = [];
    const closed: string[] = [];
    const c = hub.connect(
      (m) => got.push(m),
      (why) => closed.push(why),
    );
    const say = (m: unknown) => c.receive(JSON.stringify(m));
    say({ type: "hello", protocol: ONLINE_PROTOCOL, screen: "test" });
    return { c, got, closed, say, last: () => got.at(-1) };
  };
  return { hub, open };
}
function room(s = setup()) {
  const host = s.open();
  host.say({ type: "create", rules: "tenhou-sanma", length: "single", seats: SEATS, name: "主", time: TIME });
  const created = host.got.find((m) => m.type === "created") as Extract<ServerMessage, { type: "created" }>;
  const friend = s.open();
  friend.say({ type: "join", room: created.room, name: "友人" });
  const joined = friend.got.find((m) => m.type === "joined") as Extract<ServerMessage, { type: "joined" }>;
  return { ...s, host, friend, created, joined };
}

describe("hub", () => {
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
    hub.connect((m) => got.push(m)).receive(JSON.stringify({ type: "join", room: "A", name: "a" }));
    expect(got).toEqual([{ type: "rejected", message: "hello first" }]);
  });
  it("creates a room and lets a friend join; everyone gets the seat list without any key", () => {
    const { host, friend, created, joined } = room();
    expect(created.seat).toBe(0);
    expect(joined.seat).toBe(1);
    const seats = host.got.filter((m) => m.type === "seats").at(-1);
    expect(seats).toEqual({
      type: "seats",
      seats: [
        { seat: 0, kind: "human", name: "主", connected: true, standin: false },
        { seat: 1, kind: "human", name: "友人", connected: true, standin: false },
        { seat: 2, kind: "ai", name: null, connected: true, standin: false },
      ],
    });
    // 主の受け口が受けたものに友人の鍵がなく、友人の受け口が受けたものに主の鍵がない
    expect(JSON.stringify(host.got)).not.toContain(joined.seat_key);
    expect(JSON.stringify(friend.got)).not.toContain(created.seat_key);
  });
  it("refuses an action with another seat's key with the same words as a made-up key", () => {
    const { host, joined, created } = room();
    host.say({ type: "act", seat_key: joined.seat_key, action: "5p", decision: 0 });
    const other = host.last();
    host.say({ type: "act", seat_key: "x".repeat(43), action: "5p", decision: 0 });
    expect(other).toEqual({ type: "rejected", message: "not your seat" });
    expect(host.last()).toEqual(other);
    // 自分の鍵なら、鍵の確かめは通る（対局はまだ始まっていない）
    host.say({ type: "act", seat_key: created.seat_key, action: "5p", decision: 0 });
    expect(host.last()).toEqual({ type: "rejected", message: "the game has not started" });
  });
  it("refuses a second room or seat on the same connection, and a full room", () => {
    const { host, friend, created, open } = room();
    host.say({ type: "join", room: created.room, name: "again" });
    expect(host.last()).toEqual({ type: "rejected", message: "already in a room" });
    friend.say({ type: "create", rules: "tenhou-sanma", length: "single", seats: SEATS, name: "b", time: TIME });
    expect(friend.last()).toEqual({ type: "rejected", message: "already in a room" });
    const third = open();
    third.say({ type: "join", room: created.room, name: "三人目" });
    expect(third.last()).toEqual({ type: "rejected", message: "full" });
  });
  it("before the game: a friend who goes frees the seat (the old key opens nothing); when the host goes the room closes and the others are told", () => {
    const { open, host, friend, created, joined } = room();
    friend.c.gone();
    expect(host.last()).toMatchObject({ type: "seats", seats: [{ connected: true }, { name: null, connected: false }, {}] });
    const again = open();
    again.say({ type: "join", room: created.room, name: "友人" });
    expect(again.last()).toMatchObject({ type: "seats", seats: [{}, { name: "友人", connected: true, standin: false }, {}] });
    again.say({ type: "next_kyoku", seat_key: joined.seat_key });
    expect(again.last()).toEqual({ type: "rejected", message: "not your seat" });
    host.c.gone();
    expect(again.last()).toEqual({ type: "error", message: "the host left the room", fatal: true });
    expect(again.closed).toEqual(["the host left the room"]);
    const late = open();
    late.say({ type: "join", room: created.room, name: "x" });
    expect(late.last()).toEqual({ type: "rejected", message: "no_room" });
  });
  it("needs the host password to create a room when one is set (compared by sha256, same time)", () => {
    const s = setup({ hostPassword: "p".repeat(20) });
    const a = s.open();
    a.say({ type: "create", rules: "tenhou-sanma", length: "single", seats: SEATS, name: "主", time: TIME });
    expect(a.last()).toEqual({ type: "rejected", message: "wrong password" });
    a.say({ type: "create", rules: "tenhou-sanma", length: "single", seats: SEATS, name: "主", time: TIME, password: "p".repeat(19) });
    expect(a.last()).toEqual({ type: "rejected", message: "wrong password" });
    a.say({ type: "create", rules: "tenhou-sanma", length: "single", seats: SEATS, name: "主", time: TIME, password: "p".repeat(20) });
    expect(a.last()?.type).toBe("seats");
  });
  it("closes a connection that keeps sending refused messages, or sends too many", () => {
    const s = setup({ maxRejects: 3 });
    const a = s.open();
    for (let i = 0; i < 3; i++) a.say({ type: "selfplay" });
    expect(a.closed).toEqual(["too many rejects"]);
    let now = 0;
    const b = setup({ budget: () => new Budget(1, 2, () => now) }).open();
    b.say({ type: "join", room: "A", name: "a" });
    expect(b.closed).toEqual([]);
    b.say({ type: "join", room: "A", name: "a" });
    expect(b.closed).toEqual(["too many rejects"]);
    expect(b.last()).toEqual({ type: "rejected", message: "too many messages" });
  });
});
