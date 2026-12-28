// 部屋・メンバー・席・招待（GAME_UI §10.2.3・§10.2.21、GAME_FRIEND_FLOW §1〜§3）。
// - 部屋を作る人（ホスト）は席に座らなくてよい。入る人は「メンバー」になり（入室の鍵）、打ちたい人が自分で席に座る（席の鍵）
// - 入室の鍵と席の鍵は分ける（GAME_FRIEND_FLOW §1、Q10）。どちらもサーバーはハッシュだけを持つ（secrets.ts）
// - どのメンバー・どの席の人かは、いつも鍵だけで決める（画面が言う番号は信じない）
// - プレイヤーの番号（ブラウザに覚えた乱数）はハッシュだけを持ち、だれにも送らない（成績の見分けにだけ使う：GAME_PROTOCOL §5.9）
// 時計は外から渡す（偽の時計で試す）。局を進めるのはここではない（match.ts）
import type { GameLength, TimeSetting } from "@mj/engine/game-protocol";
import type { RoomRules } from "@mj/engine/online";
import { onlineFull, type RulesFull, shapeOf } from "./engine.ts";
import { keyHash, keyMatches, newInviteCode, newSeatKey, normalizeInvite } from "./secrets.ts";

export type Length = GameLength;
export type { TimeSetting };
export type SeatSpec = { kind: "human" } | { kind: "ai"; model: string | null };
/** ホストが席に置くもの：AI（model が null なら RuleBot）か、空き（人を席から外す・AI を退かす） */
export type SeatSet = { kind: "ai"; model: string | null } | { kind: "open" };
/** 部屋のルール（第24版：{base, edits}。ホストが 1 項目ずつ直して全部の値を送り、サーバーは確かめるだけ） */
export interface RoomForm {
  rules: RoomRules;
}
/** 部屋のルールから決まる値（rules を変えた時に作り直す。ファイルには残さない） */
export interface RoomDerived {
  /** ルールの全部の値（エンジンの rules_full） */
  full: RulesFull;
  /** table.length */
  length: Length;
  /** time.*（友人戦では必ずある） */
  time: TimeSetting;
}

/** 作った時のルール（② でホストが変える）：天鳳三麻の 1 局戦に、オンラインの持ち時間の既定 1 手 3.0 秒 ＋ 予備 20.0 秒（GAME_UI §10.2.14、オーナー 2026-12-29 の案 A） */
export const DEFAULT_FORM: RoomForm = {
  rules: { base: "tenhou-sanma", edits: { "table.length": "single", "time.enabled": true, "time.per_action": 3, "time.reserve": 20 } },
};

/** ルールから決まる値。通らないルール（持ち時間なしも）は理由 */
export function derive(rules: RoomRules): RoomDerived | string {
  const full = onlineFull(rules);
  if (typeof full === "string") return full;
  const t = full.time!;
  return { full, length: full.table!.length as Length, time: { enabled: true, per_action: t.per_action as number, reserve: t.reserve as number } };
}
const derived = (rules: RoomRules): RoomDerived => {
  const d = derive(rules);
  if (typeof d === "string") throw new Error(`the rules of the room do not pass: ${d}`);
  return d;
};

export interface Member {
  /** 部屋の中の番号（0 から。ほかの人に見せる見分け） */
  id: number;
  name: string;
  /** 入室の鍵のハッシュ */
  key: Buffer;
  /** プレイヤーの番号のハッシュ（だれにも送らない） */
  player: Buffer;
  connected: boolean;
}

interface HumanSeat {
  kind: "human";
  /** 座っているメンバー（空きなら null） */
  member: number | null;
  /** 座っている人の名前（対局の札・牌譜の名前。空きなら null） */
  name: string | null;
  /** 席の鍵のハッシュ（空きなら null） */
  key: Buffer | null;
  connected: boolean;
}
interface AiSeat {
  kind: "ai";
  model: string | null;
}
export type Seat = HumanSeat | AiSeat;

export interface Room extends RoomForm, RoomDerived {
  code: string;
  seats: Seat[];
  members: Member[];
  /** ホストのメンバーの番号 */
  host: number;
  state: "waiting" | "playing";
  createdAt: number;
  /** 最後の入室（入室か戻る）の時刻。ここから 24 時間で消す（打っている間は消さない） */
  touchedAt: number;
}

export type Refusal = "no_room" | "full" | "started" | "bad_name" | "bad_seats" | "too_many_rooms" | "taken";
export type Result<T> = { ok: true; value: T } | { ok: false; reason: Refusal };

export const NAME_MAX = 16;
/** その対局の形の席の数（ルールの人数：エンジンの rules_shape。天鳳三麻・フィーバー三麻は 3、天鳳四麻は 4） */
export const seatsOf = (form: RoomForm): number => shapeOf(form.rules).num_players;
/** 部屋の寿命の既定（最後の入室から 24 時間。GAME_FRIEND_FLOW §1.1） */
export const ROOM_LIFE_MS = 24 * 60 * 60_000;

/** 名前：前後の空白を落として 1〜16 字。制御文字・書式の字（向きを変える字など）は拒む */
export function cleanName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const s = name.normalize("NFC").trim();
  const n = [...s].length;
  if (n < 1 || n > NAME_MAX) return null;
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s)) return null;
  return s;
}

const openSeat = (): HumanSeat => ({ kind: "human", member: null, name: null, key: null, connected: false });

/** 部屋と席の帳面。clock は ms を返す */
export class Rooms {
  private rooms = new Map<string, Room>();
  /** 部屋が消えた時に呼ぶ（ファイルに残した部屋を消す：room-store.ts） */
  onDrop: (room: Room) => void = () => {};
  private readonly clock: () => number;
  private readonly limits: { maxRooms: number; idleMs: number };
  constructor(clock: () => number = Date.now, limits = { maxRooms: 50, idleMs: ROOM_LIFE_MS }) {
    this.clock = clock;
    this.limits = limits;
  }

  /** 打っている部屋の数（入れ替えの台本が見る） */
  get playing(): number {
    return [...this.rooms.values()].filter((r) => r.state === "playing").length;
  }
  get size(): number {
    return this.rooms.size;
  }

  /** 部屋を作り、作った人をホストのメンバーにする（席には座らない）。上限に当たれば断る（古い部屋は消さない：Q8） */
  create(name: unknown, player: string): Result<{ room: Room; member: Member; memberKey: string }> {
    this.sweep();
    if (this.rooms.size >= this.limits.maxRooms) return { ok: false, reason: "too_many_rooms" };
    const n = cleanName(name);
    if (!n) return { ok: false, reason: "bad_name" };
    let code = newInviteCode();
    while (this.rooms.has(code)) code = newInviteCode();
    const now = this.clock();
    const room: Room = { code, ...structuredClone(DEFAULT_FORM), ...derived(DEFAULT_FORM.rules), seats: Array.from({ length: seatsOf(DEFAULT_FORM) }, openSeat), members: [], host: 0, state: "waiting", createdAt: now, touchedAt: now };
    this.rooms.set(code, room);
    const { member, memberKey } = this.addMember(room, n, player);
    room.host = member.id;
    return { ok: true, value: { room, member, memberKey } };
  }

  /** 招待で入る（②-1）。同じプレイヤーの番号の人は同じメンバーのまま、入室の鍵だけ新しくする（前の鍵は使えなくなる） */
  enter(invite: unknown, name: unknown, player: string): Result<{ room: Room; member: Member; memberKey: string }> {
    const room = this.find(invite);
    if (!room) return { ok: false, reason: "no_room" };
    const n = cleanName(name);
    if (!n) return { ok: false, reason: "bad_name" };
    const p = keyHash(player);
    const same = room.members.find((m) => m.player.equals(p));
    room.touchedAt = this.clock();
    if (same) {
      const memberKey = newSeatKey();
      same.key = keyHash(memberKey);
      this.rename(room, same, n);
      return { ok: true, value: { room, member: same, memberKey } };
    }
    return { ok: true, value: { room, ...this.addMember(room, n, player) } };
  }

  /** 入室の鍵で戻る（①-2・つなぎ直し）。最後の入室の時刻も数え直す */
  rejoin(invite: unknown, memberKey: unknown): { room: Room; member: Member } | null {
    const room = this.find(invite);
    if (!room) return null;
    const member = this.memberOf(room, memberKey);
    if (!member) return null;
    room.touchedAt = this.clock();
    return { room, member };
  }

  /** 入室の鍵からメンバーを決める（どのメンバーとも同じ手間で比べる） */
  memberOf(room: Room, memberKey: unknown): Member | null {
    let found: Member | null = null;
    for (const m of room.members) if (keyMatches(memberKey, m.key) && !found) found = m;
    return found;
  }

  /** 席に座る（②-2）。ほかの席に座っていれば立ってから。席の鍵を返す */
  sit(room: Room, member: Member, seat: unknown): Result<{ seat: number; seatKey: string }> {
    if (room.state !== "waiting") return { ok: false, reason: "started" };
    if (typeof seat !== "number" || !Number.isInteger(seat) || seat < 0 || seat >= room.seats.length) return { ok: false, reason: "bad_seats" };
    const s = room.seats[seat]!;
    if (s.kind !== "human" || (s.member !== null && s.member !== member.id)) return { ok: false, reason: "taken" };
    this.stand(room, member);
    const seatKey = newSeatKey();
    room.seats[seat] = { kind: "human", member: member.id, name: member.name, key: keyHash(seatKey), connected: member.connected };
    return { ok: true, value: { seat, seatKey } };
  }

  /** 席から立つ（座っていなければ何もしない）。席の鍵は使えなくなる */
  stand(room: Room, member: Member): void {
    room.seats.forEach((s, i) => {
      if (s.kind === "human" && s.member === member.id) room.seats[i] = openSeat();
    });
  }

  /**
   * ホストがルールを変える（②-3。確かめた後：derive が通ること）。席の数はそのルールの人数：増えれば後ろに空き席を足し、減れば後ろの席をなくす。
   * なくした席に座っていた人はメンバーのまま席を立つ（席の鍵は使えなくなる）。その人のメンバーの番号を返す
   */
  setForm(room: Room, form: RoomForm): number[] {
    Object.assign(room, { rules: structuredClone(form.rules) }, derived(form.rules));
    const n = seatsOf(form);
    const gone = room.seats.splice(n).flatMap((s) => (s.kind === "human" && s.member !== null ? [s.member] : []));
    while (room.seats.length < n) room.seats.push(openSeat());
    return gone;
  }

  /** ホストが席に AI を置く・席を空ける（②-4）。人を外しても、部屋のメンバーのまま */
  setSeat(room: Room, seat: number, spec: SeatSet): void {
    room.seats[seat] = spec.kind === "ai" ? { kind: "ai", model: spec.model } : openSeat();
  }

  /** メンバーが座っている席（なければ -1） */
  seatOfMember(room: Room, member: Member): number {
    return room.seats.findIndex((s) => s.kind === "human" && s.member === member.id);
  }

  /** 席の鍵から席を決める（合わなければ -1。どの席とも同じ手間で比べる） */
  seatOfKey(room: Room, seatKey: unknown): number {
    let found = -1;
    room.seats.forEach((s, i) => {
      if (s.kind === "human" && s.key && keyMatches(seatKey, s.key) && found < 0) found = i;
    });
    return found;
  }

  /** 全員がそろったか（席が全部、人か AI で埋まった） */
  full(room: Room): boolean {
    return room.seats.every((s) => s.kind === "ai" || s.member !== null);
  }

  /** 最後の入室から決めた時間がたった部屋を消す（打っている部屋は消さない） */
  sweep(): void {
    const now = this.clock();
    for (const [code, r] of this.rooms)
      if (r.state !== "playing" && now - r.touchedAt >= this.limits.idleMs) {
        this.rooms.delete(code);
        this.onDrop(r);
      }
  }

  /** ファイルから読んだ部屋を入れる（起動の時：room-store.ts。だれもつながっていない待機中の部屋）。上限・同じ符号なら入れない */
  restore(room: Room): boolean {
    if (this.rooms.size >= this.limits.maxRooms || this.rooms.has(room.code)) return false;
    this.rooms.set(room.code, room);
    return true;
  }

  /** 名前を替える（待っている間は、座っている席の名前も。その部屋で最後に使った名前を出す：§6.1 の 4） */
  private rename(room: Room, member: Member, name: string): void {
    member.name = name;
    for (const s of room.seats) if (s.kind === "human" && s.member === member.id && room.state === "waiting") s.name = name;
  }

  /** 部屋の様子（ほかの人に見せてよいものだけ。鍵・プレイヤーの番号は出さない） */
  publicRoom(room: Room): { members: PublicMember[]; seats: PublicRoomSeat[] } {
    return {
      members: room.members.map((m) => ({ member: m.id, name: m.name, connected: m.connected })),
      seats: room.seats.map((s, seat): PublicRoomSeat =>
        s.kind === "ai" ? { seat, kind: "ai", member: null, name: s.model, connected: true } : s.member === null ? { seat, kind: "open", member: null, name: null, connected: false } : { seat, kind: "human", member: s.member, name: s.name, connected: s.connected },
      ),
    };
  }

  private find(invite: unknown): Room | undefined {
    this.sweep();
    const code = typeof invite === "string" ? normalizeInvite(invite) : null;
    return code ? this.rooms.get(code) : undefined;
  }

  private addMember(room: Room, name: string, player: string): { member: Member; memberKey: string } {
    const memberKey = newSeatKey();
    const member: Member = { id: room.members.length, name, key: keyHash(memberKey), player: keyHash(player), connected: false };
    room.members.push(member);
    room.touchedAt = this.clock();
    return { member, memberKey };
  }
}

export interface PublicMember {
  member: number;
  name: string;
  connected: boolean;
}
export interface PublicRoomSeat {
  seat: number;
  kind: "human" | "ai" | "open";
  /** 座っているメンバーの番号（人の席だけ） */
  member: number | null;
  /** 人の名前。AI の席は学習したモデルの id（RuleBot なら null） */
  name: string | null;
  connected: boolean;
}
