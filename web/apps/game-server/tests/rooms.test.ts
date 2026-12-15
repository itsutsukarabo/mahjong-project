// 部屋・席（src/rooms.ts）：主が席の形を決める、招待の符号で座る、席は鍵だけで決まる、満席・始まった後・名前、誰もいない部屋は消える
import { describe, expect, it } from "vitest";
import { cleanName, Rooms, type SeatSpec } from "../src/rooms.ts";

const H: SeatSpec = { kind: "human" };
const AI: SeatSpec = { kind: "ai", model: null };
const TIME = { enabled: true, per_action: 10, reserve: 20 };
const make = (seats: SeatSpec[] = [H, H, AI], clock = () => 0, limits = { maxRooms: 50, idleMs: 60_000 }) => {
  const rooms = new Rooms(clock, limits);
  const r = rooms.create({ rules: "tenhou-sanma", length: "single", time: TIME, seats, name: "主" });
  if (!r.ok) throw new Error(r.reason);
  return { rooms, ...r.value };
};

describe("rooms", () => {
  it("seats the host at the first human seat and a friend at the next free one; the room is full after that", () => {
    const { rooms, room, seat } = make([AI, H, H]);
    expect(seat).toBe(1);
    const j = rooms.join(room.code, "友人");
    expect(j.ok && j.value.seat).toBe(2);
    expect(rooms.full(room)).toBe(true);
    expect(rooms.join(room.code, "三人目")).toEqual({ ok: false, reason: "full" });
  });
  it("finds the seat only from the seat key; another seat's key gives that seat, a made-up key gives nothing", () => {
    const { rooms, room, seatKey } = make();
    const j = rooms.join(room.code, "友人");
    if (!j.ok) throw new Error();
    expect(rooms.seatOf(room.code, seatKey)?.seat).toBe(0);
    expect(rooms.seatOf(room.code, j.value.seatKey)?.seat).toBe(1);
    // 最後の 1 字を必ず別の字に（鍵は乱数なので、決まった字に替えると 1/16 で元と同じになる。CI の run 49518513939 の赤）
    expect(rooms.seatOf(room.code, seatKey.slice(0, -1) + (seatKey.endsWith("A") ? "E" : "A"))).toBeNull();
    expect(rooms.seatOf(room.code, undefined)).toBeNull();
    expect(rooms.seatOf("0".repeat(16), seatKey)).toBeNull();
  });
  it("does not keep seat keys: the room holds only their sha256, and the public seat list has names only", () => {
    const { rooms, room, seatKey } = make();
    expect(JSON.stringify(room)).not.toContain(seatKey);
    expect(rooms.publicSeats(room)).toEqual([
      { seat: 0, kind: "human", name: "主", connected: false },
      { seat: 1, kind: "human", name: null, connected: false },
      { seat: 2, kind: "ai", name: null, connected: true },
    ]);
  });
  it("refuses wrong invites, a started room, bad names and bad seat shapes", () => {
    const { rooms, room } = make();
    expect(rooms.join("nope", "a")).toEqual({ ok: false, reason: "no_room" });
    expect(rooms.join(room.code, "")).toEqual({ ok: false, reason: "bad_name" });
    room.state = "playing";
    expect(rooms.join(room.code, "a")).toEqual({ ok: false, reason: "started" });
    const r = new Rooms();
    expect(r.create({ rules: "tenhou-sanma", length: "single", time: TIME, seats: [AI, AI, AI], name: "a" })).toEqual({ ok: false, reason: "bad_seats" });
    expect(r.create({ rules: "tenhou-sanma", length: "single", time: TIME, seats: [H, H], name: "a" })).toEqual({ ok: false, reason: "bad_seats" });
    expect(r.create({ rules: "tenhou-sanma", length: "single", time: TIME, seats: [H, H, { kind: "bot" } as unknown as SeatSpec], name: "a" })).toEqual({ ok: false, reason: "bad_seats" });
  });
  it("forgets rooms nobody touched for the idle time, and caps the number of rooms", () => {
    let now = 0;
    const { rooms, room } = make([H, H, AI], () => now, { maxRooms: 2, idleMs: 60_000 });
    now = 59_999;
    expect(rooms.join(room.code, "友人").ok).toBe(true);
    now = 59_999 + 60_000;
    expect(rooms.join(room.code, "三人目")).toEqual({ ok: false, reason: "no_room" });
    expect(rooms.size).toBe(0);
    const opts = { rules: "tenhou-sanma" as const, length: "single" as const, time: TIME, seats: [H, H, AI], name: "a" };
    expect(rooms.create(opts).ok).toBe(true);
    expect(rooms.create(opts).ok).toBe(true);
    expect(rooms.create(opts)).toEqual({ ok: false, reason: "too_many_rooms" });
  });
  it("names: 1–16 characters after trimming; control and format characters (like direction overrides) are refused", () => {
    expect(cleanName("  友人  ")).toBe("友人");
    expect(cleanName("a".repeat(16))).toBe("a".repeat(16));
    expect(cleanName("a".repeat(17))).toBeNull();
    expect(cleanName("   ")).toBeNull();
    expect(cleanName("a‮b")).toBeNull();
    expect(cleanName("a\nb")).toBeNull();
    expect(cleanName(5)).toBeNull();
  });
});
