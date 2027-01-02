// 待機中の部屋と成績をファイルに残す（src/room-store.ts、GAME_UI §10.2.21 の F4）：書いて読むと同じ、鍵そのもの・プレイヤーの番号そのものは入らない、
// 中身が同じなら書かない、書いている途中で落ちても前のものが読める、24 時間を過ぎた部屋は起動の時に消える、消すのは自分の形のフォルダだけ、
// 読めない room.json は残して部屋を作らない、成績の行の壊れた行は飛ばす、配る画面のフォルダと重なれば起動しない
import { INVITE_ALPHABET, INVITE_LENGTH, logCode } from "../src/secrets.ts";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RoomRules as RulesDetail } from "@mj/engine/online";
import { RoomStore, type StatLine } from "../src/room-store.ts";
import { type Room, Rooms } from "../src/rooms.ts";

const DAY = 86_400_000;
let top: string;
let dir: string;
let said: string[];
let now: number;
beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), "mj-room-store-"));
  dir = join(top, "rooms");
  said = [];
  now = Date.parse("2026-12-20T00:00:00Z");
});
afterEach(() => rmSync(top, { recursive: true, force: true }));
// サーバーの記録（journalctl）に、招待の符号そのもの（16 字）を出さない。出すのは頭の数文字だけ（オーナー 2027-01-02 14:20 の 3）
const WHOLE_CODE = new RegExp(`[${INVITE_ALPHABET}]{${INVITE_LENGTH}}`);
afterEach(() => expect(said.filter((l) => WHOLE_CODE.test(l))).toEqual([]));

const store = (o: { pages?: string | null; idleMs?: number } = {}) => new RoomStore(dir, { pages: o.pages ?? null, log: (l) => said.push(l), clock: () => now, idleMs: o.idleMs ?? DAY });

/** 部屋を作る：ホスト（席 0）・友人（席 1）・AI（席 2、モデル x）。鍵とプレイヤーの番号も返す */
function makeRoom(): { rooms: Rooms; room: Room; keys: string[]; players: string[] } {
  const rooms = new Rooms(() => now);
  const players = ["a".repeat(32), "b".repeat(32)];
  const made = rooms.create("主", players[0]!);
  if (!made.ok) throw new Error(made.reason);
  const room = made.value.room;
  const entered = rooms.enter(room.code, "友人", players[1]!);
  if (!entered.ok) throw new Error(entered.reason);
  rooms.setForm(room, { rules: SANMA_5_30 });
  rooms.sit(room, made.value.member, 0);
  rooms.sit(room, entered.value.member, 1);
  rooms.setSeat(room, 2, { kind: "ai", model: "x" });
  room.host = 1;
  return { rooms, room, keys: [made.value.memberKey, entered.value.memberKey], players };
}
/** 天鳳三麻の 1 局戦、持ち時間 5 秒 ＋ 30 秒 */
const SANMA_5_30: RulesDetail = { base: "tenhou-sanma", edits: { "table.length": "single", "time.enabled": true, "time.per_action": 5, "time.reserve": 30 } };
const FEVER: RulesDetail = { base: "fever-sanma", edits: {} };
const GAMES = [{ game_id: "online-20261220000000-0123abcd", rules: FEVER, ended_at: "2026-12-20T00:00:00.000Z", end: "finished" as const }];
const LINE: StatLine = { game_id: GAMES[0]!.game_id, rules: FEVER, ended_at: GAMES[0]!.ended_at, seats: [{ seat: 0, member: 0, name: "主", score: 30, rank: 1, standin: false }, { seat: 1, member: 1, name: "友人", score: -10, rank: 2, standin: true }] };

describe("room-store", () => {
  it("writes and reads back the same room: members with the hashes, host, rules, time, seats and games; no key or player number itself in the file", async () => {
    const { room, keys, players } = makeRoom();
    const s = store();
    s.save(room, GAMES);
    s.addStats(room, LINE);
    await s.idle();
    const text = readFileSync(join(dir, room.code, "room.json"), "utf8");
    for (const secret of [...keys, ...players]) expect(text).not.toContain(secret);
    expect(readdirSync(join(dir, room.code)).sort()).toEqual(["room.json", "stats.jsonl"]);
    const back = store().loaded;
    expect(back).toHaveLength(1);
    const r = back[0]!;
    expect(r.games).toEqual(GAMES);
    expect(r.stats).toEqual([LINE]);
    expect({ ...r.room, members: r.room.members.map((m) => ({ ...m, key: m.key.toString("hex"), player: m.player.toString("hex") })) }).toEqual({
      ...room,
      // 戻るまでは、だれもつながっていない。席の鍵は戻った時に渡し直す（それまでは、どの鍵でも打てない）
      members: room.members.map((m) => ({ ...m, key: m.key.toString("hex"), player: m.player.toString("hex"), connected: false })),
      seats: room.seats.map((x) => (x.kind === "human" ? { ...x, key: null, connected: false } : x)),
      state: "waiting",
    });
    expect(s.summary()).toEqual({ rooms: 1, saved: 2, failed: 0 });
  });

  it("a room that was playing is written as waiting (after a restart the games do not go on: GAME_FRIEND_FLOW §6.1 the 5)", async () => {
    const { room } = makeRoom();
    room.state = "playing";
    const s = store();
    s.save(room, []);
    await s.idle();
    expect(store().loaded[0]!.room.state).toBe("waiting");
  });

  it("does not write again when nothing it keeps has changed (someone came or went)", async () => {
    const { room } = makeRoom();
    const s = store();
    s.save(room, []);
    await s.idle();
    const at = join(dir, room.code, "room.json");
    writeFileSync(at, readFileSync(at, "utf8").replace('"主"', '"主"  '));
    room.members[0]!.connected = true;
    if (room.seats[0]!.kind === "human") room.seats[0]!.connected = true;
    s.save(room, []);
    await s.idle();
    expect(readFileSync(at, "utf8")).toContain('"主"  ');
    expect(s.summary().saved).toBe(1);
    room.members[0]!.name = "主2";
    s.save(room, []);
    await s.idle();
    expect(readFileSync(at, "utf8")).toContain('"主2"');
  });

  it("a crash while writing leaves the last room.json readable (the half-written file is the temporary one)", async () => {
    const { room } = makeRoom();
    const s = store();
    s.save(room, GAMES);
    await s.idle();
    writeFileSync(join(dir, room.code, "room.json.tmp"), '{"format":"mj-room/1","co');
    const back = store().loaded;
    expect(back.map((r) => [r.room.code, r.games])).toEqual([[room.code, GAMES]]);
    expect(said).toEqual([]);
  });

  it("a folder with only the temporary file (a crash before the first room.json) is removed at start", () => {
    const code = "0123456789ABCDEF";
    mkdirSync(join(dir, code), { recursive: true });
    writeFileSync(join(dir, code, "room.json.tmp"), "{");
    const s = store();
    expect(s.loaded).toEqual([]);
    return s.idle().then(() => expect(existsSync(join(dir, code))).toBe(false));
  });

  it("rooms past 24 hours since the last entry are removed at start; the others are loaded", async () => {
    const old = makeRoom().room;
    const fresh = makeRoom().room;
    const s = store();
    s.save(old, []);
    s.addStats(old, LINE);
    now += DAY / 2;
    fresh.touchedAt = now;
    s.save(fresh, []);
    await s.idle();
    now += DAY / 2;
    const t = store();
    expect(t.loaded.map((r) => r.room.code)).toEqual([fresh.code]);
    await t.idle();
    expect(readdirSync(dir)).toEqual([fresh.code]);
  });

  it("removes only folders of its own shape: a folder with an unknown file, an odd name, or another format is left alone and told", async () => {
    const { room } = makeRoom();
    const s = store();
    s.save(room, []);
    await s.idle();
    writeFileSync(join(dir, room.code, "notes.txt"), "mine");
    const odd = join(dir, "not-a-room");
    mkdirSync(odd);
    const other = "ABCDEFGHJKMNPQRS";
    mkdirSync(join(dir, other));
    writeFileSync(join(dir, other, "room.json"), JSON.stringify({ format: "something-else/1", code: other }));
    now += 2 * DAY;
    const t = store();
    expect(t.loaded).toEqual([]);
    t.drop(room.code);
    t.drop(other);
    await t.idle();
    expect(readdirSync(dir).sort()).toEqual([room.code, other, "not-a-room"].sort());
    expect(readFileSync(join(dir, room.code, "notes.txt"), "utf8")).toBe("mine");
    expect(said.filter((l) => l.includes("left alone"))).toHaveLength(5);
  });

  it("a tenhou-yonma room keeps its four seats and its four-place stats; seats or places that do not match the rules are refused", async () => {
    const { rooms, room } = makeRoom();
    const yonma: RulesDetail = { base: "tenhou-yonma", edits: { "time.enabled": true, "time.per_action": 5, "time.reserve": 30 } };
    rooms.setForm(room, { rules: yonma });
    rooms.setSeat(room, 3, { kind: "ai", model: null });
    const line: StatLine = { ...LINE, rules: yonma, seats: [{ ...LINE.seats[0]!, seat: 3, rank: 4 }, LINE.seats[1]!] };
    const s = store();
    s.save(room, []);
    s.addStats(room, line);
    await s.idle();
    const r = store().loaded[0]!;
    expect(r.room.seats.map((x) => x.kind)).toEqual(["human", "human", "ai", "ai"]);
    expect([r.room.rules, r.room.length]).toEqual([yonma, "hanchan"]);
    expect(r.stats).toEqual([line]);
    const at = join(dir, room.code, "room.json");
    const good = JSON.parse(readFileSync(at, "utf8")) as { seats: unknown[] };
    // 四麻の部屋に 3 席・持ち時間のない古い形・新しい形に古い欄（length）が残ったものは読まない
    for (const bad of [{ ...good, seats: good.seats.slice(0, 3) }, { ...good, rules: "tenhou-sanma", length: "single" }, { ...good, length: "single" }]) {
      writeFileSync(at, JSON.stringify(bad));
      said = [];
      expect(store().loaded).toEqual([]);
      expect(said).toHaveLength(1);
    }
    // 成績の行：三麻の行に席 3・着順 4 は読まない（飛ばして知らせる）
    writeFileSync(at, JSON.stringify(good));
    writeFileSync(join(dir, room.code, "stats.jsonl"), `${JSON.stringify(line)}\n${JSON.stringify({ ...line, rules: "tenhou-sanma" })}\n`);
    said = [];
    expect(store().loaded[0]!.stats).toEqual([line]);
    expect(said).toHaveLength(1);
  });

  it("an old room.json (rules as a name, length, time: before GAME_PROTOCOL 29) is read as {base, edits}, and written in the new form", async () => {
    const { room } = makeRoom();
    const s = store();
    s.save(room, []);
    await s.idle();
    const at = join(dir, room.code, "room.json");
    const good = JSON.parse(readFileSync(at, "utf8")) as Record<string, unknown>;
    const old = (rules: string, length: string, time: object, seats = good.seats) => {
      const { rules: _, ...rest } = good;
      return { ...rest, rules, length, time, seats, games: [{ game_id: GAMES[0]!.game_id, rules, length, ended_at: GAMES[0]!.ended_at, end: "finished" }] };
    };
    const ai3 = [...(good.seats as unknown[]), { kind: "ai", model: null }];
    for (const [file, want] of [
      [old("tenhou-sanma", "single", { enabled: true, per_action: 5, reserve: 30 }), SANMA_5_30],
      [old("tenhou-sanma", "hanchan", { enabled: true, per_action: 3, reserve: 20 }), { base: "tenhou-sanma", edits: { "time.enabled": true, "time.per_action": 3, "time.reserve": 20 } }],
      [old("tenhou-yonma", "hanchan", { enabled: true, per_action: 3, reserve: 20 }, ai3), { base: "tenhou-yonma", edits: { "time.enabled": true, "time.per_action": 3, "time.reserve": 20 } }],
      // フィーバー三麻の持ち時間は、もとからプリセットの 3.0 ＋ 20.0（変えた値はない）
      [old("fever-sanma", "single", { enabled: true, per_action: 3, reserve: 20 }), FEVER],
    ] as const) {
      writeFileSync(at, JSON.stringify(file));
      writeFileSync(join(dir, room.code, "stats.jsonl"), `${JSON.stringify({ ...LINE, rules: file.rules, length: file.length })}\n`);
      said = [];
      const r = store().loaded[0]!;
      expect(said).toEqual([]);
      expect(r.room.rules).toEqual(want);
      expect([r.room.length, r.room.time]).toEqual([file.length, file.time]);
      expect(r.games).toEqual([{ ...GAMES[0], rules: { ...want, edits: Object.fromEntries(Object.entries(want.edits as Record<string, unknown>).filter(([k]) => !k.startsWith("time."))) } }]);
      expect(r.stats.map((l) => l.rules)).toEqual([r.games[0]!.rules]);
      // 書き直すと新しい形（length・time の欄はない。読んだままなら書かないので、名前を 1 つ変える）
      const t = store();
      r.room.members[0]!.name = "主2";
      t.save(r.room, r.games);
      await t.idle();
      const back = JSON.parse(readFileSync(at, "utf8")) as Record<string, unknown>;
      expect(back.rules).toEqual(want);
      expect(["length" in back, "time" in back]).toEqual([false, false]);
    }
    // 直せない古い形は読まない：持ち時間なし（友人戦は持ち時間が要る）
    // 読まない部屋のファイル（部屋・対局の一覧・成績の行）は消さず、1 バイトも変えない（過去の対局の記録を消さない。オーナー 2026-12-29）
    for (const bad of [old("tenhou-sanma", "single", { enabled: false, per_action: 0, reserve: 0 })]) {
      writeFileSync(at, JSON.stringify(bad));
      const stats = join(dir, room.code, "stats.jsonl");
      writeFileSync(stats, `${JSON.stringify({ ...LINE, rules: bad.rules, length: bad.length })}\n`);
      const before = [readFileSync(at, "utf8"), readFileSync(stats, "utf8")];
      said = [];
      const t = store();
      expect(t.loaded).toEqual([]);
      expect(said).toHaveLength(1);
      expect(said[0]).toContain("left alone");
      await t.idle();
      expect([readFileSync(at, "utf8"), readFileSync(stats, "utf8")]).toEqual(before);
    }
  });

  it("an old fever room with a changed time is read with the time of fever-sanma (3.0 + 20.0), told in one line; its games and stats are shown and no file is changed", async () => {
    const { room } = makeRoom();
    const s = store();
    s.save(room, []);
    await s.idle();
    const at = join(dir, room.code, "room.json");
    const stats = join(dir, room.code, "stats.jsonl");
    const good = JSON.parse(readFileSync(at, "utf8")) as Record<string, unknown>;
    const { rules: _, ...rest } = good;
    // 第23版までのフィーバーの部屋：持ち時間を変えて作れた（対局の一覧・成績の行には持ち時間の欄はない）
    const file = { ...rest, rules: "fever-sanma", length: "single", time: { enabled: true, per_action: 5, reserve: 10 }, games: [{ game_id: GAMES[0]!.game_id, rules: "fever-sanma", length: "single", ended_at: GAMES[0]!.ended_at, end: "finished" }] };
    writeFileSync(at, JSON.stringify(file));
    writeFileSync(stats, `${JSON.stringify({ ...LINE, rules: "fever-sanma", length: "single" })}\n`);
    const before = [readFileSync(at), readFileSync(stats)];
    said = [];
    const t = store();
    const r = t.loaded[0]!;
    expect(r.room.rules).toEqual(FEVER);
    expect(r.room.time).toEqual({ enabled: true, per_action: 3, reserve: 20 });
    expect(r.games).toEqual([{ ...GAMES[0], rules: FEVER }]);
    expect(r.stats.map((l) => [l.game_id, l.rules])).toEqual([[LINE.game_id, FEVER]]);
    expect(said).toEqual([`rooms: ${logCode(room.code)}/room.json is an old fever room with time {"enabled":true,"per_action":5,"reserve":10}: read with the time of fever-sanma {"enabled":true,"per_action":3,"reserve":20}`]);
    // 読んだだけでは何も書かない（部屋の様子が変わって書く時だけ、新しい形で書く。成績の前の行は足すだけで書き換えない）
    await t.idle();
    expect([readFileSync(at), readFileSync(stats)]).toEqual(before);
  });

  it("a room.json that cannot be read is left alone and no room is made from it", async () => {
    const { room } = makeRoom();
    const s = store();
    s.save(room, []);
    await s.idle();
    const at = join(dir, room.code, "room.json");
    const good = JSON.parse(readFileSync(at, "utf8")) as Record<string, unknown>;
    for (const bad of [{ ...good, host: 9 }, { ...good, seats: [] }, { ...good, members: [{ id: 0, name: "主", key_sha256: "00", player_sha256: "00" }] }, { ...good, code: "ZZZZZZZZZZZZZZZZ" }, { ...good, rules: "mahjong" }]) {
      writeFileSync(at, JSON.stringify(bad));
      said = [];
      expect(store().loaded).toEqual([]);
      expect(said).toHaveLength(1);
      expect(existsSync(at)).toBe(true);
    }
  });

  it("a broken last line of the stats (a crash while adding it) is skipped and told; the other lines are read", async () => {
    const { room } = makeRoom();
    const s = store();
    s.save(room, []);
    s.addStats(room, LINE);
    await s.idle();
    writeFileSync(join(dir, room.code, "stats.jsonl"), `${readFileSync(join(dir, room.code, "stats.jsonl"), "utf8")}{"game_id":"x","ru`);
    expect(store().loaded[0]!.stats).toEqual([LINE]);
    expect(said).toEqual([`rooms: ${logCode(room.code)}/stats.jsonl has 1 line(s) that cannot be read: skipped`]);
  });

  it("drop removes the folder of a room that went away (24 hours after the last entry)", async () => {
    const { rooms, room } = makeRoom();
    const s = store();
    rooms.onDrop = (r) => s.drop(r.code);
    s.save(room, GAMES);
    s.addStats(room, LINE);
    await s.idle();
    now += DAY;
    rooms.sweep();
    await s.idle();
    expect(existsSync(join(dir, room.code))).toBe(false);
    expect(s.summary().rooms).toBe(0);
  });

  it("a failed write is counted and told, and the room goes on; the next save tries again", async () => {
    const { room } = makeRoom();
    const s = store();
    // 部屋のフォルダの所にファイルを置いて、書けなくする
    writeFileSync(join(dir, room.code), "in the way");
    s.save(room, []);
    await s.idle();
    expect(s.summary()).toMatchObject({ saved: 0, failed: 1 });
    expect(said).toHaveLength(1);
    rmSync(join(dir, room.code));
    s.save(room, []);
    await s.idle();
    expect(s.summary()).toMatchObject({ saved: 1, failed: 1 });
  });

  it("does not start when the folder overlaps the folder that is served", () => {
    const pages = join(top, "pages");
    mkdirSync(pages);
    expect(() => new RoomStore(join(pages, "rooms"), { pages, log: () => {} })).toThrow(/overlaps MJ_GS_PAGES/);
    expect(() => new RoomStore(top, { pages, log: () => {} })).toThrow(/overlaps MJ_GS_PAGES/);
  });

  it("loads at most 50 rooms, the newest ones; the rest are left alone", async () => {
    const s = store();
    const made: Room[] = [];
    for (let i = 0; i < 52; i++) {
      const { room } = makeRoom();
      room.touchedAt = now - (52 - i) * 1000;
      s.save(room, []);
      made.push(room);
    }
    await s.idle();
    said = [];
    const t = store();
    expect(t.loaded.map((r) => r.room.code).sort()).toEqual(made.slice(2).map((r) => r.code).sort());
    expect(said).toHaveLength(2);
    expect(readdirSync(dir)).toHaveLength(52);
  });
});
