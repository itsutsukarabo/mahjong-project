import { describe, expect, it } from "vitest";
import { ROOM_KEEP_MAX, ROOM_KEEP_MS, type RoomEntry, cleanName, dropRoom, inviteUrl, onlineNote, onlineTime, playerId, putRoom, readRooms, roomFromHash, roomLine, seatNews, serverUrl } from "./online";

const at = (url: string) => new URL(url);

describe("the online entrance", () => {
  it("connects only to the server of this page or to this PC: no address can be given in the URL", () => {
    expect(serverUrl(at("https://mj.example/game.html?online=1"))).toBe("wss://mj.example/ws");
    expect(serverUrl(at("http://127.0.0.1:4192/game.html?port=8800"))).toBe("ws://127.0.0.1:8800/ws");
    for (const q of ["", "?online=0", "?port=evil.example", "?port=8800@evil.example", "?port=0", "?port=99999", "?server=wss://evil.example/ws", "?port="])
      expect(serverUrl(at(`https://mj.example/game.html${q}`)), q).toBeNull();
    // アプリ（app://）には、まだ入口を出さない
    expect(serverUrl({ protocol: "app:", host: "web", origin: "app://web", pathname: "/game.html", search: "?online=1" })).toBeNull();
  });
  it("puts the invite after #, and reads it back; nothing else of the URL goes along", () => {
    for (const u of ["https://mj.example/game.html?online=1&seed=0x5", "http://127.0.0.1:4192/game.html?port=8800&seat=1"]) {
      const url = new URL(inviteUrl(at(u), "0123456789ABCDEF"));
      expect(url.search).not.toContain("0123456789ABCDEF");
      expect(url.search).not.toMatch(/seed|seat/);
      expect(roomFromHash(url.hash)).toBe("0123456789ABCDEF");
      expect(serverUrl(url)).toBe(serverUrl(at(u)));
    }
    for (const h of ["", "#", "#room=", "#room=<b>", `#room=${"A".repeat(25)}`]) expect(roomFromHash(h)).toBeNull();
  });
  it("names and reasons", () => {
    expect(cleanName("  友人\u0000\u202e  ")).toBe("友人");
    expect(cleanName(" \n ")).toBe("");
    expect(onlineNote("no_room")).toContain("ありません");
    expect(onlineNote("protocol 11 is not 12: reload the page")).toContain("読み込み直して");
    expect(onlineNote("the server is stopping")).toContain("サーバーを止めます");
    expect(onlineNote("x")).toContain("x");
  });
});

describe("what the others are told about a seat", () => {
  it("a lost line, the stand-in after the time, and the return, each once", () => {
    const [on, off, sub, late] = [{ connected: true, standin: false }, { connected: false, standin: false }, { connected: false, standin: true }, { connected: true, standin: true }];
    expect(seatNews("B", on, off)).toBe("B さんの回線が切れました。持ち時間の間は戻るのを待ちます");
    expect([seatNews("B", off, sub), seatNews("B", on, late)]).toEqual(Array(2).fill("B さんの代わりに RuleBot が打ちます"));
    expect([seatNews("B", off, on), seatNews("B", sub, on), seatNews("B", late, on)]).toEqual(Array(3).fill("B さんが戻りました"));
    expect([seatNews("B", on, on), seatNews("B", sub, sub), seatNews("B", late, sub)]).toEqual([null, null, null]);
  });
});

describe("the time limit of an online game", () => {
  it("is always there: the chosen one, or 3.0 + 20.0 seconds when the setting is none or the rules' own", () => {
    const own = { enabled: true, per_action: 5, reserve: 10 };
    expect(onlineTime(own)).toBe(own);
    for (const t of [undefined, { enabled: false, per_action: 0, reserve: 0 }]) expect(onlineTime(t)).toEqual({ enabled: true, per_action: 3, reserve: 20 });
  });
});

describe("the player number and the rooms this PC entered (GAME_FRIEND_FLOW 1, ①-2)", () => {
  const KEY = "k".repeat(43);
  const entry = (room: string, at: number, rules: RoomEntry["rules"] = "tenhou-sanma"): RoomEntry => ({ room, member_key: KEY, at, rules });
  it("keeps a saved player number, and makes a new one when it is missing or broken", () => {
    const made = "0123456789abcdef0123456789abcdef";
    expect(playerId(made.replace("0", "f"), () => "x")).toEqual({ id: made.replace("0", "f"), fresh: false });
    for (const saved of [null, "", "ABCDEF0123456789abcdef0123456789", "0".repeat(31), `${made} `]) expect(playerId(saved, () => made), String(saved)).toEqual({ id: made, fresh: true });
  });
  it("reads the list newest first; drops broken entries, rooms older than 24 hours and entries from the future", () => {
    const now = 10 * ROOM_KEEP_MS;
    const a = entry("A".repeat(16), now - 1000);
    const b = entry("B".repeat(16), now - 10, "fever-sanma");
    const old = entry("C".repeat(16), now - ROOM_KEEP_MS);
    const future = entry("D".repeat(16), now + ROOM_KEEP_MS);
    const broken = [{ ...a, room: "a".repeat(16) }, { ...a, member_key: "short" }, { ...a, at: "1" }, { ...a, rules: "mahjong" }, null, 5, "x"];
    expect(readRooms(JSON.stringify([a, old, b, future, ...broken]), now)).toEqual([b, a]);
    // 余計な欄は落とす（覚えたものを書き戻すときに増えない）
    expect(readRooms(JSON.stringify([{ ...a, extra: 1 }]), now)).toEqual([a]);
    for (const text of [null, "", "{", "{}", "null"]) expect(readRooms(text, now), String(text)).toEqual([]);
  });
  it("puts the same room once, newest first, and keeps at most the limit; drop forgets one room", () => {
    let list: RoomEntry[] = [];
    for (let i = 0; i < ROOM_KEEP_MAX + 3; i++) list = putRoom(list, entry(String(i).padStart(16, "0"), i));
    expect(list).toHaveLength(ROOM_KEEP_MAX);
    expect(list[0]!.at).toBe(ROOM_KEEP_MAX + 2);
    list = putRoom(list, entry(list[5]!.room, 999));
    expect(list).toHaveLength(ROOM_KEEP_MAX);
    expect(list[0]).toMatchObject({ at: 999 });
    expect(list.filter((e) => e.room === list[0]!.room)).toHaveLength(1);
    expect(dropRoom(list, list[0]!.room)).toHaveLength(ROOM_KEEP_MAX - 1);
  });
  it("shows only the first 4 characters of the room, the rules and the time (the member key is never shown)", () => {
    const e = entry("ABCD0123456789XY", 0, "fever-sanma");
    const text = roomLine(e, new Date(2026, 11, 19, 9, 5));
    expect(text).toBe("ABCD…・フィーバー三麻・12/19 09:05");
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("0123");
  });
});
