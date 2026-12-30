// 受け口（src/hub.ts、GAME_UI §10.2.21、GAME_PROTOCOL §5.9）：版が合うまで何も受けない、入室の鍵と席の鍵は受け口に結び付く、
// ほかの人の鍵・でたらめな鍵は同じ言葉で拒む、部屋の様子に鍵は出ない、ホストだけの操作、ホストがいなくても部屋は残る、
// ③-1 開始の知らせの窓（OK を待つ・15 秒・OK のない席は始めから代わりの打ち手）、対局の後は待機部屋に戻る、合言葉、拒み続けたら切る
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ManualClock } from "@mj/engine/manual-clock";
import { AGAIN_SECONDS, ONLINE_PROTOCOL, ROOM_GAMES_MAX } from "@mj/engine/online";
import { NO_PACING } from "@mj/engine/pacing";
import { afterAll, describe, expect, it } from "vitest";
import { Hub, type HubOptions, START_OK_SECONDS, START_QUIET_SECONDS, type ServerMessage } from "../src/hub.ts";
import { Budget } from "../src/messages.ts";
import { Records } from "../src/records.ts";
import { NEED_TIME } from "../src/engine.ts";
import { DEFAULT_FORM, Rooms } from "../src/rooms.ts";
import { AI, FEVER_TIME, H, Player, table, tick, until } from "./player.ts";

type Kind<T extends ServerMessage["type"]> = Extract<ServerMessage, { type: T }>;
const TIME = { enabled: true, per_action: 10, reserve: 20 };
/** 古い形の set_rules（天鳳三麻・1 局戦・TIME）を直した {base, edits} */
const TABLE_RULES = { base: "tenhou-sanma", edits: { "table.length": "single", "time.enabled": true, "time.per_action": 10, "time.reserve": 20 } };
const MATCH: HubOptions["match"] = { engineGit: "test", pacing: NO_PACING, seed: "0x5", log: () => {} };
/** このファイルが作った一時のフォルダ（終わったら消す） */
const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
/** 対局の記録（records.ts）を一時のフォルダに置き、② の一覧の牌譜をそこから読む（GAME_UI §10.2.21 の案 B） */
function withRecords(): { records: Records; match: HubOptions["match"] } {
  const dir = mkdtempSync(join(tmpdir(), "mj-hub-records-"));
  made.push(dir);
  const records = new Records(dir, { release: "test", pages: null, log: () => {} });
  return { records, match: { ...MATCH, record: (g) => records.save(g) } };
}
function setup(opts: Partial<HubOptions> = {}) {
  const hub = new Hub(new Rooms(() => 0), { hostPassword: "", screen: "test", lots: (n) => Array.from({ length: n }, (_, i) => i), match: MATCH, ...opts });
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
      rules: DEFAULT_FORM.rules,
      rules_full: expect.objectContaining({ table: expect.objectContaining({ length: "single" }), time: { enabled: true, per_action: 3, reserve: 20 } }),
      models: [],
      games: [],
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
    for (const m of [{ type: "set_rules", rules: "fever-sanma", length: "single", time: FEVER_TIME }, { type: "set_seat", seat: 1, spec: { kind: "ai", model: null } }, { type: "pass_host", to: 1 }, { type: "start" }]) {
      friend.lobby(m);
      expect(friend.last()).toMatchObject({ type: "rejected", message: m.type === "start" ? "only the host starts the game" : "only the host does this" });
    }
    host.lobby({ type: "set_rules", rules: "fever-sanma", length: "single", time: FEVER_TIME });
    host.lobby({ type: "set_seat", seat: 1, spec: { kind: "ai", model: null } });
    expect(friend.of("room").at(-1)).toMatchObject({ rules: { base: "fever-sanma", edits: {} }, rules_full: { time: FEVER_TIME }, seats: [{ kind: "human" }, { kind: "ai", name: null }, { kind: "open" }] });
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

  it("set_rules (GAME_PROTOCOL 29): the server checks {base, edits} and does not repair; the old form is read as {base, edits}; both forms that differ, and no time, are refused", () => {
    const { host, friend } = room();
    const rejected = (m: Record<string, unknown>) => {
      const seen = friend.got.length;
      host.lobby({ type: "set_rules", ...m });
      expect(friend.got.length).toBe(seen);
      return (host.last() as { type: string; message: string }).message;
    };
    const t = { "time.enabled": true, "time.per_action": 5, "time.reserve": 30 };
    host.lobby({ type: "set_rules", rules: { base: "tenhou-sanma", edits: { ...t, "table.length": "tonpuu", "chips.enabled": true } } });
    expect(friend.last()).toMatchObject({ type: "room", rules: { base: "tenhou-sanma", edits: { ...t, "table.length": "tonpuu", "chips.enabled": true } }, rules_full: { table: { length: "tonpuu" }, chips: { enabled: true }, time: { enabled: true, per_action: 5, reserve: 30 } } });
    // 直さない：つられて変わる項目がそろわない形（両方 0 の持ち時間）・知らない項目・持ち時間なしは断り、部屋は変えない
    expect(rejected({ rules: { base: "tenhou-sanma", edits: { ...t, "time.per_action": 0, "time.reserve": 0 } } })).toMatch(/per_action|reserve/);
    expect(rejected({ rules: { base: "tenhou-sanma", edits: { ...t, "no.such": 1 } } })).toBe("no.such is not a rules key");
    expect(rejected({ rules: { base: "tenhou-sanma", edits: { ...t, "time.enabled": false } } })).toBe(NEED_TIME);
    expect(rejected({ rules: { base: "tenhou-sanma", edits: {} } })).toBe(NEED_TIME);
    // 両方の形があって値が違えば断る。同じなら通る
    expect(rejected({ rules: { base: "tenhou-sanma", edits: t }, length: "single", time: TIME })).toBe("length single differs from table.length hanchan of the rules");
    expect(rejected({ rules: { base: "tenhou-sanma", edits: t }, length: "hanchan", time: TIME })).toBe("time differs from time.* of the rules");
    host.lobby({ type: "set_rules", rules: { base: "tenhou-sanma", edits: t }, length: "hanchan", time: { enabled: true, per_action: 5, reserve: 30 } });
    expect(friend.last()).toMatchObject({ type: "room", rules: { base: "tenhou-sanma", edits: t } });
    // 古い形は {base, edits} に直る（プリセットと同じ値は入らない）
    host.lobby({ type: "set_rules", rules: "tenhou-sanma", length: "single", time: TIME });
    expect(friend.last()).toMatchObject({ type: "room", rules: TABLE_RULES });
    host.lobby({ type: "set_rules", rules: "fever-sanma", length: "single", time: FEVER_TIME });
    expect(friend.last()).toMatchObject({ type: "room", rules: { base: "fever-sanma", edits: {} } });
  });

  it("tenhou-yonma gives four seats; going back to sanma stands up the person on the fourth seat, whose seat key stops working", () => {
    const { host, friend } = room();
    // 天鳳四麻のプリセットは持ち時間なし：友人戦では断る（何も変えない）
    host.lobby({ type: "set_rules", rules: { base: "tenhou-yonma", edits: {} } });
    expect(host.last()).toEqual({ type: "rejected", message: NEED_TIME });
    host.lobby({ type: "set_rules", rules: "tenhou-yonma", length: "hanchan", time: TIME });
    expect(friend.of("room").at(-1)).toMatchObject({ rules: { base: "tenhou-yonma" }, rules_full: { table: { length: "hanchan" } } });
    expect(friend.of("room").at(-1)!.seats.map((s) => s.kind)).toEqual(["open", "open", "open", "open"]);
    friend.lobby({ type: "sit", seat: 3 });
    const key = friend.of("seated").at(-1)!.seat_key;
    expect(friend.of("room").at(-1)!.seats[3]).toMatchObject({ kind: "human", member: 1 });
    friend.lobby({ type: "sit", seat: 4 });
    expect(friend.last()).toMatchObject({ type: "rejected", message: "bad_seats" });
    host.lobby({ type: "set_seat", seat: 4, spec: { kind: "ai", model: null } });
    expect(host.last()).toMatchObject({ type: "rejected", message: "bad_seats" });
    host.lobby({ type: "set_rules", rules: "tenhou-sanma", length: "single", time: TIME });
    expect(friend.of("room").at(-1)!.seats.map((s) => s.kind)).toEqual(["open", "open", "open"]);
    expect(friend.of("room").at(-1)!.members).toHaveLength(2);
    friend.say({ type: "start_ok", seat_key: key });
    expect(friend.last()).toEqual({ type: "rejected", message: "not your seat" });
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

  it("a tenhou-yonma hanchan: two people and two RuleBots play it to the end; the log has four players and chi is offered by the rules; the stats count four places", async () => {
    const { ps, start } = table([H, AI, H, AI], { rules: "tenhou-yonma", length: "hanchan" });
    const [a, b] = ps as [Player, Player];
    start();
    expect(a.of("start_check")[0]!.seats).toHaveLength(4);
    await Promise.all([a.ended, b.ended]);
    const lines = a.lines();
    const head = lines.find((l) => l.type === "game_start") as { players: unknown[]; rules: { calls: { chi: boolean } } };
    expect([head.players.length, head.rules.calls.chi]).toEqual([4, true]);
    const end = lines.find((l) => l.type === "game_end") as { scores: number[]; ranks: number[] };
    expect([end.scores.length, [...end.ranks].sort()]).toEqual([4, [1, 2, 3, 4]]);
    expect(lines.filter((l) => l.type === "kyoku_start").length).toBeGreaterThanOrEqual(8);
    await until(() => a.of("room").at(-1)!.state === "waiting", "back to the room");
    expect(a.of("room").at(-1)!.seats.map((s) => s.kind)).toEqual(["human", "ai", "human", "ai"]);
    a.lobby({ type: "stats" });
    await until(() => a.of("stats").length > 0, "stats");
    const tab = a.of("stats").at(-1)!.tabs.find((t) => t.rules.base === "tenhou-yonma")!;
    expect(tab.length).toBe("hanchan");
    expect(tab.rows.map((r) => r.ranks.length)).toEqual([4, 4]);
    expect(tab.rows.map((r) => r.ranks.reduce((x, y) => x + y, 0))).toEqual([1, 1]);
  });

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
    expect(a.of("started")[0]).toEqual({ type: "started", seat: 0, rules: TABLE_RULES });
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
    expect(b2.of("resumed")).toEqual([{ type: "resumed", room: a.room, seat: 1, rules: TABLE_RULES, over: false }]);
    expect(b2.of("update")[0]!.from).toBe(0);
    await Promise.all([a.ended, b2.ended]);
    await until(() => a.of("room").at(-1)!.state === "waiting", "back to the room");
    // 牌譜は、終わった後も入室の鍵で取れる
    b2.lobby({ type: "log" });
    expect(b2.of("log")).toHaveLength(1);
    const before = a.of("start_check").length;
    a.lobby({ type: "start" });
    expect(a.of("start_check")).toHaveLength(before + 1);
  });
});

describe("hub: the end screen (③-5): play again, back to the room, the games of this room", () => {
  /** 人 2 人と AI 1 席の部屋（主が席 0、友人が席 1）。③-5 の待ちは startClock で進める。続けて打つので受け口の数の上限は外す（上限は上のテスト） */
  const seated = (opts: Partial<HubOptions> = {}) => {
    const clock = new ManualClock();
    const s = setup({ startClock: clock, budget: () => new Budget(1e6, 1e6), ...withRecords(), ...opts });
    const a = new Player(s.hub);
    const b = new Player(s.hub);
    a.say({ type: "create", name: "主", player: a.player });
    a.lobby({ type: "set_rules", rules: "tenhou-sanma", length: "single", time: TIME });
    b.say({ type: "enter", room: a.room, name: "友人", player: b.player });
    a.lobby({ type: "sit", seat: 0 });
    b.lobby({ type: "sit", seat: 1 });
    a.lobby({ type: "set_seat", seat: 2, spec: { kind: "ai", model: null } });
    return { hub: s.hub, clock, a, b };
  };
  const overs = (p: Player) => p.of("update").filter((u) => u.over).length;
  /** 1 局目を最後まで打ち、③-5 の待ちが始まるまで */
  const firstGame = async (x: ReturnType<typeof seated>) => {
    x.a.lobby({ type: "start" });
    await Promise.all([x.a.ended, x.b.ended]);
    await until(() => x.a.of("again_wait").length === 1 && x.b.of("again_wait").length === 1, "the play-again wait");
  };

  it("when everyone presses, the seats are drawn again and the next game starts with the quiet window (no OK, 2 seconds); the rules stay", async () => {
    let draws = 0;
    const x = seated({ lots: (n) => (draws++ === 0 ? Array.from({ length: n }, (_, i) => i) : [1, 0, 2]) });
    const { a, b, clock } = x;
    await firstGame(x);
    expect(a.of("again_wait")).toEqual([{ type: "again_wait", left: AGAIN_SECONDS }]);
    expect(a.of("room").at(-1)!.state).toBe("waiting");
    a.lobby({ type: "again" });
    await tick(5);
    expect(a.of("start_check")).toHaveLength(1);
    b.lobby({ type: "again" });
    await until(() => a.of("start_check").length === 2, "the second window");
    // 2 回目の ③-1：OK なし・くじの後の席
    expect(a.of("start_check")[1]).toEqual({ type: "start_check", ok: false, seats: [{ seat: 0, kind: "human", member: 1, name: "友人" }, { seat: 1, kind: "human", member: 0, name: "主" }, { seat: 2, kind: "ai", member: null, name: null }] });
    expect(a.of("again_off")).toEqual([]);
    expect(a.of("start_wait").map((m) => m.left).slice(-1)).toEqual([START_QUIET_SECONDS]);
    for (let i = 0; i < START_QUIET_SECONDS; i++) await clock.advance(1000);
    await until(() => a.of("started").length === 2, "the second game started");
    expect(a.of("started")[1]).toEqual({ type: "started", seat: 1, rules: TABLE_RULES });
    expect(b.of("started")[1]!.seat).toBe(0);
    await until(() => overs(a) === 2 && overs(b) === 2, "the second game ended");
    // 一覧は 2 局。どちらの牌譜も game_id で取れる
    await until(() => a.of("room").at(-1)!.games.length === 2, "two games in the room");
    const games = a.of("room").at(-1)!.games;
    expect(games.map((g) => [g.rules, g.end, g.log])).toEqual([[TABLE_RULES, "finished", true], [TABLE_RULES, "finished", true]]);
    expect(new Set(games.map((g) => g.game_id)).size).toBe(2);
    for (const [i, g] of games.entries()) {
      b.lobby({ type: "log", game_id: g.game_id });
      // 一覧の牌譜は記録から読む（書き終わるまで待つ）ので、返事は後から届く
      await until(() => b.of("log").filter((m) => m.game_id !== undefined).length === i + 1, "the log by game_id");
      expect(b.of("log").at(-1)).toMatchObject({ type: "log", game_id: g.game_id });
      expect(JSON.parse(b.of("log").at(-1)!.text.split("\n")[0]!).game_id).toBe(g.game_id);
    }
  });

  it("an AI seat counts as pressed: one person and two AIs start again with one press", async () => {
    const clock = new ManualClock();
    const s = setup({ startClock: clock, budget: () => new Budget(1e6, 1e6) });
    const a = new Player(s.hub);
    a.say({ type: "create", name: "主", player: a.player });
    a.lobby({ type: "set_rules", rules: "tenhou-sanma", length: "single", time: TIME });
    a.lobby({ type: "sit", seat: 0 });
    for (const seat of [1, 2]) a.lobby({ type: "set_seat", seat, spec: { kind: "ai", model: null } });
    a.lobby({ type: "start" });
    await a.ended;
    await until(() => a.of("again_wait").length === 1, "the play-again wait");
    a.lobby({ type: "again" });
    await until(() => a.of("start_check").length === 2, "the second window");
    expect(a.of("start_check").map((m) => m.ok)).toEqual([true, false]);
  });

  it("in 10 seconds without everyone: the seconds come from the server, then again_off timeout; a late press is refused", async () => {
    const x = seated();
    const { a, b, clock } = x;
    await firstGame(x);
    a.lobby({ type: "again" });
    for (let i = 0; i < AGAIN_SECONDS; i++) await clock.advance(1000);
    for (const p of [a, b]) {
      expect(p.of("again_wait").map((m) => m.left)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
      expect(p.of("again_off")).toEqual([{ type: "again_off", why: "timeout" }]);
    }
    b.lobby({ type: "again" });
    expect(b.of("rejected").at(-1)!.message).toBe("the time to play again is over");
    expect(a.of("start_check")).toHaveLength(1);
    // そろわなかった後も ② から始められる
    a.lobby({ type: "start" });
    expect(a.of("start_check")).toHaveLength(2);
  });

  it("back to the room (to_lobby) tells everyone at once, without waiting for 10 seconds; so does a person who goes", async () => {
    const x = seated();
    const { a, b } = x;
    await firstGame(x);
    a.lobby({ type: "again" });
    b.lobby({ type: "to_lobby" });
    for (const p of [a, b]) expect(p.of("again_off")).toEqual([{ type: "again_off", why: "left" }]);
    expect(a.of("again_wait")).toHaveLength(1);
    // 待ちの外の to_lobby は何もしない
    b.lobby({ type: "to_lobby" });
    expect(a.of("again_off")).toHaveLength(1);
    expect(b.of("rejected")).toEqual([]);

    const y = seated();
    await firstGame(y);
    y.b.conn.gone();
    expect(y.a.of("again_off")).toEqual([{ type: "again_off", why: "left" }]);
  });

  it("a game that ended with a stand-in playing for a person: again_off standin at once, no seconds", async () => {
    const x = seated();
    const { hub, a, b, clock } = x;
    b.autoStart = false;
    a.lobby({ type: "start" });
    await tick(5);
    for (let i = 0; i < START_OK_SECONDS; i++) await clock.advance(1000);
    await clock.advance(5000);
    await Promise.all([a.ended, b.ended]);
    await until(() => a.of("again_off").length === 1, "told");
    for (const p of [a, b]) {
      expect(p.of("again_off")).toEqual([{ type: "again_off", why: "standin" }]);
      expect(p.of("again_wait")).toEqual([]);
    }
    a.lobby({ type: "again" });
    expect(a.of("rejected").at(-1)!.message).toBe("the time to play again is over");
    void hub;
  });

  it("the host starting from the room during the wait: everyone hears again_off before the new window", async () => {
    const x = seated();
    const { a, b } = x;
    await firstGame(x);
    a.lobby({ type: "start" });
    const order = b.got.filter((m) => m.type === "again_off" || m.type === "start_check").map((m) => m.type);
    expect(order).toEqual(["start_check", "again_off", "start_check"]);
    expect(b.of("start_check")[1]!.ok).toBe(true);
  });

  it("logs: a member who did not sit can take any game of the room; a made-up game_id and the log before the end are refused", async () => {
    const x = seated();
    const { hub, a, b } = x;
    const watcher = new Player(hub);
    watcher.say({ type: "enter", room: a.room, name: "見る人", player: watcher.player });
    a.lobby({ type: "start" });
    await until(() => a.of("update").length > 0, "playing");
    watcher.lobby({ type: "log" });
    expect(watcher.of("rejected").at(-1)!.message).toBe("the full log is given only after the game ends");
    await Promise.all([a.ended, b.ended]);
    await until(() => watcher.of("room").at(-1)!.games.length === 1, "the game in the list");
    const [g] = watcher.of("room").at(-1)!.games;
    expect(g!.log).toBe(true);
    watcher.lobby({ type: "log" });
    watcher.lobby({ type: "log", game_id: g!.game_id });
    await until(() => watcher.of("log").length === 2, "both logs");
    const [last, byId] = watcher.of("log");
    expect(byId!.text).toBe(last!.text);
    const refused = async (p: Player, id: string) => {
      const n = p.of("rejected").length;
      p.lobby({ type: "log", game_id: id });
      await until(() => p.of("rejected").length === n + 1, `refused ${id}`);
      return p.of("rejected").at(-1)!.message;
    };
    // 一覧にない番号（記録の名前の形でも）・記録のフォルダの外を指す番号は、記録を見ずに断る（オーナー 2026-12-20）
    expect(await refused(watcher, "online-00000000000000-00000000")).toBe("no such game");
    for (const id of ["../x", `../${g!.game_id}`, `${g!.game_id}/../${g!.game_id}`, "..\\x", "/etc/passwd", "C:\\x"]) expect(await refused(watcher, id)).toBe("no such game");
    // ほかの部屋の人は、game_id を知っていても取れない（入室の鍵が違う。記録は同じ所でも、その部屋の一覧にない）
    const other = seated();
    expect(await refused(other.a, g!.game_id)).toBe("no such game");
    // 部屋のメンバーでない受け口は、鍵が合わずに断られる
    const stranger = new Player(hub);
    stranger.say({ type: "log", member_key: a.key, game_id: g!.game_id });
    expect(stranger.of("rejected").at(-1)!.message).toBe("not your room");
    expect(stranger.of("log")).toEqual([]);
  });

  it("a game whose record is gone (30 days, 300 MB, or not written) shows no log in the list and is refused with no log for this game", async () => {
    const r = withRecords();
    let gone = false;
    const x = seated({ records: { has: (id) => !gone && r.records.has(id), read: async (id) => (gone ? null : r.records.read(id)) }, match: r.match });
    const { a, b } = x;
    await firstGame(x);
    gone = true;
    a.lobby({ type: "to_lobby" });
    b.lobby({ type: "stand" });
    await until(() => a.of("room").at(-1)!.games.length === 1 && a.of("room").at(-1)!.games[0]!.log === false, "no log in the list");
    a.lobby({ type: "log", game_id: a.of("room").at(-1)!.games[0]!.game_id });
    await until(() => a.of("rejected").at(-1)?.message === "no log for this game", "refused");
    // 今の対局の牌譜（メモリにある、次の開始まで）は、記録と関わりなく取れる
    a.lobby({ type: "log" });
    expect(a.of("log")).toHaveLength(1);
  });

  it("without records (a server that keeps none) the list says no log for every game", async () => {
    const x = seated({ match: MATCH, records: undefined });
    await firstGame(x);
    x.a.lobby({ type: "to_lobby" });
    x.b.lobby({ type: "stand" });
    await until(() => x.a.of("room").at(-1)!.games.length === 1, "the game in the list");
    expect(x.a.of("room").at(-1)!.games[0]!.log).toBe(false);
  });

  it(`the room keeps the last games (${ROOM_GAMES_MAX} on the server; 3 here), the newest at the end`, async () => {
    const clock = new ManualClock();
    const s = setup({ startClock: clock, roomGames: 3, budget: () => new Budget(1e6, 1e6), ...withRecords() });
    const a = new Player(s.hub);
    a.say({ type: "create", name: "主", player: a.player });
    a.lobby({ type: "set_rules", rules: "tenhou-sanma", length: "single", time: TIME });
    a.lobby({ type: "sit", seat: 0 });
    for (const seat of [1, 2]) a.lobby({ type: "set_seat", seat, spec: { kind: "ai", model: null } });
    const ids: string[] = [];
    for (let k = 1; k <= 4; k++) {
      a.lobby({ type: "start" });
      await until(() => overs(a) === k && a.of("again_wait").length === k, `game ${k}`);
      a.lobby({ type: "to_lobby" });
      a.lobby({ type: "log" });
      ids.push(JSON.parse(a.of("log").at(-1)!.text.split("\n")[0]!).game_id);
    }
    expect(a.of("room").at(-1)!.games.map((g) => g.game_id)).toEqual(ids.slice(1));
    // 一覧から落ちた対局は、記録に残っていても取れない（その部屋の一覧にある番号だけ）
    a.lobby({ type: "log", game_id: ids[0] });
    await until(() => a.of("rejected").at(-1)?.message === "no such game", "refused");
  });
});
