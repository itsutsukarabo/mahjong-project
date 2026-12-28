// 部屋・メンバー・席（src/rooms.ts、GAME_UI §10.2.21）：作った人はホストのメンバーで席には座らない、招待で入るのはメンバー、
// 席には自分で座る（席の鍵）、同じプレイヤーの番号は同じメンバー、鍵はハッシュだけ、最後の入室から 24 時間で消える、打っている部屋は消さない、上限は断る
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { cleanName, ROOM_LIFE_MS, Rooms } from "../src/rooms.ts";

const player = () => randomBytes(16).toString("hex");
const make = (clock = () => 0, limits = { maxRooms: 50, idleMs: ROOM_LIFE_MS }) => {
  const rooms = new Rooms(clock, limits);
  const r = rooms.create("主", player());
  if (!r.ok) throw new Error(r.reason);
  return { rooms, ...r.value };
};
const ok = <T>(r: { ok: true; value: T } | { ok: false; reason: string }): T => {
  if (!r.ok) throw new Error(r.reason);
  return r.value;
};

describe("rooms", () => {
  it("the maker is the host member and sits nowhere; the rules start at the default; every seat is open", () => {
    const { rooms, room, member } = make();
    expect(room.host).toBe(member.id);
    expect(room.members.map((m) => m.name)).toEqual(["主"]);
    expect(rooms.publicRoom(room).seats.map((s) => s.kind)).toEqual(["open", "open", "open"]);
    expect([room.rules, room.length, room.time]).toEqual([{ base: "tenhou-sanma", edits: { "table.length": "single", "time.enabled": true, "time.per_action": 3, "time.reserve": 20 } }, "single", { enabled: true, per_action: 3, reserve: 20 }]);
    expect(rooms.full(room)).toBe(false);
  });

  it("people enter as members, then take a seat themselves; a taken seat is refused; sitting elsewhere leaves the first seat", () => {
    const { rooms, room, member } = make();
    const f = ok(rooms.enter(room.code, "友人", player()));
    expect(f.member.id).toBe(1);
    const a = ok(rooms.sit(room, member, 0));
    expect(rooms.sit(room, f.member, 0)).toEqual({ ok: false, reason: "taken" });
    ok(rooms.sit(room, f.member, 1));
    ok(rooms.sit(room, f.member, 2));
    expect(rooms.publicRoom(room).seats.map((s) => [s.kind, s.member])).toEqual([["human", 0], ["open", null], ["human", 1]]);
    expect(rooms.seatOfKey(room, a.seatKey)).toBe(0);
    rooms.stand(room, member);
    expect(rooms.seatOfKey(room, a.seatKey)).toBe(-1);
    expect(rooms.sit(room, member, 3)).toEqual({ ok: false, reason: "bad_seats" });
    room.state = "playing";
    expect(rooms.sit(room, member, 0)).toEqual({ ok: false, reason: "started" });
  });

  it("the host may put AI on a seat or open it; a person taken off a seat stays a member; full means every seat is a person or AI", () => {
    const { rooms, room, member } = make();
    ok(rooms.sit(room, member, 0));
    rooms.setSeat(room, 1, { kind: "ai", model: null });
    expect(rooms.sit(room, member, 1)).toEqual({ ok: false, reason: "taken" });
    rooms.setSeat(room, 2, { kind: "ai", model: "s3@u560" });
    expect(rooms.full(room)).toBe(true);
    rooms.setSeat(room, 0, { kind: "open" });
    expect(rooms.full(room)).toBe(false);
    expect(room.members).toHaveLength(1);
    expect(rooms.seatOfMember(room, member)).toBe(-1);
  });

  it("the seats are the players of the rules (3 for sanma, 4 for tenhou-yonma); a form with fewer seats takes the last ones away and stands the people there up", () => {
    const { rooms, room, member } = make();
    const f = ok(rooms.enter(room.code, "友人", player()));
    const time = { "time.enabled": true, "time.per_action": 3, "time.reserve": 20 };
    expect(rooms.setForm(room, { rules: { base: "tenhou-yonma", edits: time } })).toEqual([]);
    expect(rooms.publicRoom(room).seats.map((s) => s.kind)).toEqual(["open", "open", "open", "open"]);
    ok(rooms.sit(room, member, 0));
    const fk = ok(rooms.sit(room, f.member, 3));
    expect(rooms.sit(room, member, 4)).toEqual({ ok: false, reason: "bad_seats" });
    rooms.setSeat(room, 1, { kind: "ai", model: null });
    expect(rooms.full(room)).toBe(false);
    rooms.setSeat(room, 2, { kind: "ai", model: null });
    expect(rooms.full(room)).toBe(true);
    // 三麻に戻す：席 3 がなくなり、座っていた友人はメンバーのまま席を立つ（席の鍵は使えない）
    expect(rooms.setForm(room, { rules: { base: "fever-sanma", edits: {} } })).toEqual([f.member.id]);
    expect([room.rules.base, room.length]).toEqual(["fever-sanma", "single"]);
    expect(rooms.publicRoom(room).seats.map((s) => [s.kind, s.member])).toEqual([["human", 0], ["ai", null], ["ai", null]]);
    expect(rooms.seatOfKey(room, fk.seatKey)).toBe(-1);
    expect(rooms.seatOfMember(room, f.member)).toBe(-1);
    expect(room.members).toHaveLength(2);
    // 同じ人数の形どうしでは席はそのまま
    expect(rooms.setForm(room, { rules: { base: "tenhou-sanma", edits: time } })).toEqual([]);
    expect(rooms.publicRoom(room).seats.map((s) => s.kind)).toEqual(["human", "ai", "ai"]);
  });

  it("the same player number is the same member: the name is updated, an old member key stops working, the seat stays", () => {
    const { rooms, room } = make();
    const me = player();
    const first = ok(rooms.enter(room.code, "友人", me));
    ok(rooms.sit(room, first.member, 1));
    const again = ok(rooms.enter(room.code, "友人2", me));
    expect(again.member).toBe(first.member);
    expect(room.members.map((m) => m.name)).toEqual(["主", "友人2"]);
    expect(rooms.publicRoom(room).seats[1]).toMatchObject({ member: 1, name: "友人2" });
    expect(rooms.memberOf(room, first.memberKey)).toBeNull();
    expect(rooms.memberOf(room, again.memberKey)).toBe(first.member);
  });

  it("finds members only from the member key; a made-up key, a wrong room and a seat key give nothing", () => {
    const { rooms, room, memberKey, member } = make();
    expect(rooms.rejoin(room.code, memberKey)?.member).toBe(member);
    // 最後の 1 字を必ず別の字に（鍵は乱数なので、決まった字に替えると元と同じになることがある。CI の run 49518513939 の赤）
    expect(rooms.rejoin(room.code, memberKey.slice(0, -1) + (memberKey.endsWith("A") ? "E" : "A"))).toBeNull();
    expect(rooms.rejoin(room.code, undefined)).toBeNull();
    expect(rooms.rejoin("0".repeat(16), memberKey)).toBeNull();
    // 席の鍵は入室の鍵にならない
    const s = ok(rooms.sit(room, member, 0));
    expect(rooms.rejoin(room.code, s.seatKey)).toBeNull();
  });

  it("keeps no keys and no player numbers: only sha256; the public view has names and numbers only", () => {
    const me = player();
    const rooms = new Rooms();
    const { room, memberKey, member } = ok(rooms.create("主", me));
    const { seatKey } = ok(rooms.sit(room, member, 2));
    for (const secret of [memberKey, seatKey, me]) {
      expect(JSON.stringify(room)).not.toContain(secret);
      expect(JSON.stringify(rooms.publicRoom(room))).not.toContain(secret);
    }
    expect(rooms.publicRoom(room)).toEqual({
      members: [{ member: 0, name: "主", connected: false }],
      seats: [
        { seat: 0, kind: "open", member: null, name: null, connected: false },
        { seat: 1, kind: "open", member: null, name: null, connected: false },
        { seat: 2, kind: "human", member: 0, name: "主", connected: false },
      ],
    });
  });

  it("refuses wrong invites and bad names; a mistyped invite is put right first", () => {
    const { rooms, room } = make();
    expect(rooms.enter("nope", "a", player())).toEqual({ ok: false, reason: "no_room" });
    expect(rooms.enter(room.code, "", player())).toEqual({ ok: false, reason: "bad_name" });
    expect(new Rooms().create(" ", player())).toEqual({ ok: false, reason: "bad_name" });
    expect(rooms.enter(room.code.toLowerCase().replace(/(.{4})/g, "$1-"), "a", player()).ok).toBe(true);
  });

  it("forgets a room 24 hours after the last enter or rejoin, not while playing; at the cap a new room is refused, old rooms are kept", () => {
    let now = 0;
    const { rooms, room, memberKey } = make(() => now, { maxRooms: 2, idleMs: ROOM_LIFE_MS });
    now = ROOM_LIFE_MS - 1;
    expect(rooms.rejoin(room.code, memberKey)).not.toBeNull();
    now += ROOM_LIFE_MS - 1;
    expect(rooms.enter(room.code, "友人", player()).ok).toBe(true);
    room.state = "playing";
    now += ROOM_LIFE_MS * 3;
    rooms.sweep();
    expect(rooms.size).toBe(1);
    room.state = "waiting";
    expect(rooms.rejoin(room.code, memberKey)).toBeNull();
    expect(rooms.size).toBe(0);
    expect(rooms.create("a", player()).ok).toBe(true);
    expect(rooms.create("b", player()).ok).toBe(true);
    expect(rooms.create("c", player())).toEqual({ ok: false, reason: "too_many_rooms" });
    expect(rooms.size).toBe(2);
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
