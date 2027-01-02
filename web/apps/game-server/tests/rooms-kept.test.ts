// 待機中の部屋と通算成績が、サーバーを起動し直しても残ること（GAME_UI §10.2.21 の F4 の「入れ替えの後に戻ることのテスト」）。
// Hub A で部屋を作って打ち、同じフォルダから Hub B を作る → 入室の鍵で戻ると、同じメンバー・ホスト・ルール・席（新しい席の鍵）・一覧・成績。
// 打っている途中で止めた部屋は待機中に戻り、止めた対局は成績に入らない。成績のタブと表の数え方（GAME_FRIEND_FLOW §5）
import { INVITE_ALPHABET, INVITE_LENGTH } from "../src/secrets.ts";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ManualClock } from "@mj/engine/manual-clock";
import { NO_PACING } from "@mj/engine/pacing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hub, type HubOptions } from "../src/hub.ts";
import { Budget } from "../src/messages.ts";
import { Records } from "../src/records.ts";
import { RoomStore, type StatLine } from "../src/room-store.ts";
import { Rooms } from "../src/rooms.ts";
import { tabKey } from "@mj/engine/stats-key";
import { fullOf } from "../src/engine.ts";
import { Player, TIME, until } from "./player.ts";

let top: string;
let said: string[];
beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), "mj-rooms-kept-"));
  said = [];
});
afterEach(() => rmSync(top, { recursive: true, force: true }));
// サーバーの記録（journalctl）に、招待の符号そのもの（16 字）を出さない。出すのは頭の数文字だけ（オーナー 2027-01-02 14:20 の 3）
const WHOLE_CODE = new RegExp(`[${INVITE_ALPHABET}]{${INVITE_LENGTH}}`);
afterEach(() => expect(said.filter((l) => WHOLE_CODE.test(l))).toEqual([]));

const MATCH: HubOptions["match"] = { engineGit: "test", pacing: NO_PACING, seed: "0x5", log: (l) => said.push(l) };
const FORM = { rules: "tenhou-sanma", length: "single", time: { ...TIME, per_action: 7 } } as const;
/** FORM（古い形の set_rules）を直した {base, edits} */
const FORM_RULES = { base: "tenhou-sanma" as const, edits: { "table.length": "single", "time.enabled": true, "time.per_action": 7, "time.reserve": 20 } };
const SANMA1 = { base: "tenhou-sanma" as const, edits: { "table.length": "single" } };

/** stats を頼み、答えを待つ（成績の答えは、前の行の祝儀を牌譜から読むので後から届く：S1-h の C1） */
async function stats(p: Player) {
  const n = p.of("stats").length;
  p.lobby({ type: "stats" });
  await until(() => p.of("stats").length > n, "stats");
  return p.of("stats").at(-1)!.tabs;
}
/** ルールのタブの鍵（サーバーと画面が使う stats-key.ts の tabKey） */
async function keyOf(rules: StatLine["rules"]): Promise<string> {
  const full = fullOf(rules);
  if (typeof full === "string") throw new Error(full);
  return tabKey(rules.base, full);
}

/** 起動 1 回分：同じフォルダの部屋と記録を読む Hub */
function boot() {
  const rooms = new Rooms();
  const store = new RoomStore(join(top, "rooms"), { pages: null, log: (l) => said.push(l) });
  const records = new Records(join(top, "games"), { release: "t", pages: null, log: (l) => said.push(l) });
  const hub = new Hub(rooms, { hostPassword: "", screen: "t", lots: (n) => Array.from({ length: n }, (_, i) => i), budget: () => new Budget(1e6, 1e6), startClock: new ManualClock(), store, records, match: { ...MATCH, record: (g) => records.save(g) } });
  return { rooms, store, records, hub, idle: async () => (await records.idle(), await store.idle()) };
}

/** ホスト（主、席 0）と友人（席 1）と AI（席 2）の部屋 */
function seated(hub: Hub) {
  const a = new Player(hub);
  const b = new Player(hub);
  a.say({ type: "create", name: "主", player: a.player });
  a.lobby({ type: "set_rules", ...FORM });
  b.say({ type: "enter", room: a.room, name: "友人", player: b.player });
  a.lobby({ type: "sit", seat: 0 });
  b.lobby({ type: "sit", seat: 1 });
  a.lobby({ type: "set_seat", seat: 2, spec: { kind: "ai", model: null } });
  return { a, b };
}

describe("rooms kept in files: back after a restart", () => {
  it("the same members, host, rules, time, seats (new seat keys; the old ones do not work), games and stats; the log by game_id; a new game can start", async () => {
    const A = boot();
    const { a, b } = seated(A.hub);
    a.lobby({ type: "start" });
    await Promise.all([a.ended, b.ended]);
    await until(() => a.of("again_wait").length === 1, "the play-again wait");
    a.lobby({ type: "to_lobby" });
    a.lobby({ type: "pass_host", to: b.member });
    await until(() => a.of("room").at(-1)!.host === b.member && a.of("room").at(-1)!.games.length === 1, "host passed");
    a.lobby({ type: "log" });
    const log = a.of("log").at(-1)!.text;
    const end = log.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { type: string; scores?: number[]; ranks?: number[]; chips_total?: number[] }).find((e) => e.type === "game_end")!;
    const statsA = await stats(a);
    // 新しい成績の行には、牌譜の game_end の chips_total を席ごとに書く（S1-h の C1。祝儀なしのルールは 0）
    await A.idle();
    const kept = readFileSync(join(top, "rooms", a.room, "stats.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as StatLine);
    expect(kept.map((l) => l.seats.map((x) => x.chips))).toEqual([[0, 1].map((seat) => end.chips_total![seat])]);
    const roomA = a.of("room").at(-1)!;
    const oldKeys = [a.key, b.key];
    await A.idle();

    const B = boot();
    expect(B.rooms.size).toBe(1);
    const a2 = new Player(B.hub);
    const b2 = new Player(B.hub);
    a2.rejoinAs(a);
    b2.rejoinAs(b);
    expect([a2.member, b2.member]).toEqual([a.member, b.member]);
    // 座っていた席に戻り、新しい席の鍵をもらう。前の鍵は使えない
    expect([a2.seat, b2.seat]).toEqual([0, 1]);
    expect(oldKeys).not.toContain(a2.key);
    expect(oldKeys).not.toContain(b2.key);
    a2.say({ type: "start_ok", seat_key: oldKeys[0] });
    expect(a2.of("rejected").at(-1)!.message).toBe("not your seat");
    const roomB = b2.of("room").at(-1)!;
    expect(roomB).toEqual({ ...roomA, members: roomA.members.map((m) => ({ ...m, connected: true })), seats: roomA.seats.map((s) => ({ ...s, connected: true })) });
    expect([roomB.host, roomB.rules, roomB.state]).toEqual([b.member, FORM_RULES, "waiting"]);
    // 成績も同じ。人の席だけ（AI の席は入らない）。点と着順は牌譜の game_end のまま
    const statsB = await stats(b2);
    expect(statsB).toEqual(statsA);
    expect(statsB).toEqual([
      {
        key: await keyOf(FORM_RULES),
        rules: FORM_RULES,
        length: FORM.length,
        chips: false,
        rows: [0, 1].map((seat) => ({ member: seat, name: ["主", "友人"][seat], games: 1, ranks: [1, 2, 3].map((r) => (end.ranks![seat] === r ? 1 : 0)), mean_rank: end.ranks![seat], mean_score: end.scores![seat], total_score: end.scores![seat], standin_games: 0, chips_total: 0 })),
      },
    ]);
    // 一覧の牌譜は記録から取れる（前の起動の対局）
    a2.lobby({ type: "log", game_id: roomB.games[0]!.game_id });
    await until(() => a2.of("log").length === 1, "the log by game_id");
    expect(a2.of("log")[0]!.text).toBe(log);
    // 新しいホストが、そのまま始められる
    b2.lobby({ type: "start" });
    expect(b2.of("start_check")).toHaveLength(1);
    await Promise.all([a2.ended, b2.ended]);
    await B.idle();
  });

  it("a room stopped during a game comes back waiting, with the seated people still seated; the stopped game is listed but not in the stats", async () => {
    const A = boot();
    const { a, b } = seated(A.hub);
    b.pick = () => null;
    a.lobby({ type: "start" });
    await until(() => a.of("update").length > 2, "playing");
    A.hub.stop();
    await until(() => a.of("room").at(-1)!.state === "waiting" && a.of("room").at(-1)!.games.length === 1, "stopped");
    await A.idle();
    const B = boot();
    const a2 = new Player(B.hub);
    a2.rejoinAs(a);
    const room = a2.of("room").at(-1)!;
    expect(room.state).toBe("waiting");
    expect(room.seats.map((s) => [s.kind, s.member])).toEqual([["human", a.member], ["human", b.member], ["ai", null]]);
    expect(room.games.map((g) => g.end)).toEqual(["server_stopped"]);
    expect(await stats(a2)).toEqual([]);
    await B.idle();
  });

  it("only a member of the room gets the stats", async () => {
    const A = boot();
    const { a } = seated(A.hub);
    const stranger = new Player(A.hub);
    stranger.say({ type: "stats", member_key: "x".repeat(43) });
    expect(stranger.of("rejected").at(-1)!.message).toBe("not your room");
    expect(stranger.of("stats")).toEqual([]);
    expect(await stats(a)).toEqual([]);
    await A.idle();
  });
});

describe("the stats: tabs by rules and length, rows by member", () => {
  it("counts games, places, means and stand-in games per tab; the name is the member's name now", async () => {
    // 部屋と成績の行をファイルに書いてから起動する（行の中身を決めて数え方を見る）
    const rooms = new Rooms();
    const made = rooms.create("主", "a".repeat(32));
    if (!made.ok) throw new Error(made.reason);
    const room = made.value.room;
    const friend = rooms.enter(room.code, "友人", "b".repeat(32));
    if (!friend.ok) throw new Error(friend.reason);
    const at = "2026-12-20T00:00:00.000Z";
    const line = (rules: StatLine["rules"], seats: [number, number, number, boolean][]): StatLine => ({ game_id: `online-20261220000000-${Math.random().toString(16).slice(2, 10).padEnd(8, "0")}`, rules, ended_at: at, seats: seats.map(([member, score, rank, standin], seat) => ({ seat, member, name: ["昔の主", "友人"][member]!, score, rank, standin })) });
    const store = new RoomStore(join(top, "rooms"), { pages: null, log: (l) => said.push(l) });
    store.save(room, []);
    for (const l of [
      line(SANMA1, [[0, 40, 1, false], [1, -20, 3, true]]),
      line(SANMA1, [[1, 30, 1, false], [0, -10, 2, false]]),
      line({ base: "fever-sanma", edits: {} }, [[1, 5, 2, false]]),
    ])
      store.addStats(room, l);
    await store.idle();
    const B = boot();
    const p = new Player(B.hub);
    p.say({ type: "rejoin", room: room.code, member_key: made.value.memberKey });
    // 通算（total_score）は送る時に成績の行から足す：前の版のファイル（total_score の欄はない）から読んでも、点の合計（40 − 10 ＝ 30 など）
    expect(await stats(p)).toEqual([
      {
        key: await keyOf(SANMA1),
        rules: SANMA1,
        length: "single",
        chips: false,
        rows: [
          { member: 0, name: "主", games: 2, ranks: [1, 1, 0], mean_rank: 1.5, mean_score: 15, total_score: 30, standin_games: 0, chips_total: 0 },
          { member: 1, name: "友人", games: 2, ranks: [1, 0, 1], mean_rank: 2, mean_score: 5, total_score: 10, standin_games: 1, chips_total: 0 },
        ],
      },
      { key: await keyOf({ base: "fever-sanma", edits: {} }), rules: { base: "fever-sanma", edits: {} }, length: "single", chips: false, rows: [{ member: 1, name: "友人", games: 1, ranks: [0, 1, 0], mean_rank: 2, mean_score: 5, total_score: 5, standin_games: 0, chips_total: 0 }] },
    ]);
    expect(said, said.join(' | ')).toEqual([]);
  });

  it("a tab is the rules without time.* and log_visibility.*: time alone does not split a tab, a chips value or the length does; the tab keeps the first game's rules", async () => {
    const { room, made } = twoMembers();
    const chips = (aka: number) => ({ base: "tenhou-sanma" as const, edits: { "table.length": "single", "chips.enabled": true, "chips.values.aka": aka } });
    const lines = [
      line(SANMA1, [[0, 10, 1, false]]),
      line({ base: "tenhou-sanma", edits: { "table.length": "single", "time.enabled": true, "time.per_action": 7, "time.reserve": 20, "log_visibility.ankan": "closed" } }, [[0, 20, 2, false]]),
      line(chips(1), [[0, 30, 1, false]], [3]),
      line(chips(2), [[0, 40, 1, false]], [5]),
      line({ base: "tenhou-sanma", edits: { "table.length": "hanchan" } }, [[0, 50, 3, false]]),
    ];
    const p = await bootWith(room, made, lines);
    const tabs = await stats(p);
    // 初めて打った順。持ち時間・牌譜の公開範囲だけが違う 2 つ目は 1 つ目のタブ（rules は 1 つ目の対局のもの）
    expect(tabs.map((t) => [t.key, t.rules, t.length, t.chips, t.rows[0]!.games])).toEqual([
      [await keyOf(SANMA1), SANMA1, "single", false, 2],
      [await keyOf(chips(1)), chips(1), "single", true, 1],
      [await keyOf(chips(2)), chips(2), "single", true, 1],
      [await keyOf({ base: "tenhou-sanma", edits: { "table.length": "hanchan" } }), { base: "tenhou-sanma", edits: { "table.length": "hanchan" } }, "hanchan", false, 1],
    ]);
    expect(new Set(tabs.map((t) => t.key)).size).toBe(4);
    expect(tabs[0]!.key).toMatch(/^tenhou-sanma:[0-9a-f]{12}$/);
    // 祝儀のあるタブは枚数の合計、ないタブは 0
    expect(tabs.map((t) => t.rows[0]!.chips_total)).toEqual([0, 3, 5, 0]);
  });

  it("chips of old lines come from the kept log's game_end.chips_total, or are unknown (null) without the log; the stats file is not rewritten", async () => {
    const { room, made } = twoMembers();
    const rules = { base: "tenhou-sanma" as const, edits: { "table.length": "single", "chips.enabled": true } };
    const fresh = line(rules, [[0, 10, 1, false], [1, -10, 2, false]], [2, -1]);
    const old = line(rules, [[0, 10, 1, false], [1, -10, 2, false]]);
    const lost = line(rules, [[1, 5, 1, false]]);
    // old の牌譜は残っている（席 0 が 4 枚・席 1 が −2 枚）。lost の牌譜はない
    const records = new Records(join(top, "games"), { release: "t", pages: null, log: (l) => said.push(l) });
    const log = [{ type: "game_start" }, { type: "game_end", scores: [10, -10, 0], ranks: [1, 2, 3], chips_total: [4, -2, -2] }].map((e) => JSON.stringify(e)).join("\n") + "\n";
    records.save({ game_id: old.game_id, rules, started_at: "2026-12-20T00:00:00.000Z", ended_at: "2026-12-20T00:10:00.000Z", end: "finished", log, timing: "" });
    await records.idle();
    const file = join(top, "rooms", room.code, "stats.jsonl");
    const p = await bootWith(room, made, [fresh, old, lost]);
    const before = readFileSync(file, "utf8");
    const tab = (await stats(p))[0]!;
    expect(tab.chips).toBe(true);
    // 主：新しい行の 2 ＋ 牌譜の 4 ＝ 6。友人：−1 ＋ −2 に、牌譜のない lost があるので分からない
    expect(tab.rows.map((r) => [r.member, r.games, r.chips_total])).toEqual([
      [0, 2, 6],
      [1, 3, null],
    ]);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(before.split("\n").filter(Boolean).map((l) => (JSON.parse(l) as StatLine).seats.map((x) => x.chips))).toEqual([[2, -1], [undefined, undefined], [undefined]]);
  });
});

/** 主と友人の 2 人の部屋（成績の行は、ファイルに書いてから起動して読ませる） */
function twoMembers() {
  const rooms = new Rooms();
  const made = rooms.create("主", "a".repeat(32));
  if (!made.ok) throw new Error(made.reason);
  const friend = rooms.enter(made.value.room.code, "友人", "b".repeat(32));
  if (!friend.ok) throw new Error(friend.reason);
  return { room: made.value.room, made: made.value };
}

/** 成績の 1 行（席 0 から順。chips は席ごとの祝儀の枚数〔新しい行〕。なければ前の行の形） */
function line(rules: StatLine["rules"], seats: [number, number, number, boolean][], chips?: number[]): StatLine {
  return { game_id: `online-20261220000000-${Math.random().toString(16).slice(2, 10).padEnd(8, "0")}`, rules, ended_at: "2026-12-20T00:00:00.000Z", seats: seats.map(([member, score, rank, standin], seat) => ({ seat, member, name: ["主", "友人"][member]!, score, rank, standin, ...(chips ? { chips: chips[seat]! } : {}) })) };
}

/** 部屋と成績の行をファイルに書いてから起動し、主として戻る */
async function bootWith(room: ReturnType<typeof twoMembers>["room"], made: ReturnType<typeof twoMembers>["made"], lines: StatLine[]): Promise<Player> {
  const store = new RoomStore(join(top, "rooms"), { pages: null, log: (l) => said.push(l) });
  store.save(room, []);
  for (const l of lines) store.addStats(room, l);
  await store.idle();
  const p = new Player(boot().hub);
  p.say({ type: "rejoin", room: room.code, member_key: made.memberKey });
  return p;
}
