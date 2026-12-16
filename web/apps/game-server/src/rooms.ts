// 部屋・席・招待（GAME_UI §10.2.3）。部屋を作る人（主）が席の形（人か AI か）を決め、招待の符号を友人に送る。
// 入る人は名前だけで座り、席の鍵を受け取る（アカウントは作らない）。どの席の人かは、いつも席の鍵だけで決める（画面が言う席の番号は信じない）。
// 時計は外から渡す（偽の時計で試す）。局を進めるのはここではない（O1 の 1 段目で、人の席が複数ある GameSession をつなぐ）
import type { GameRules } from "@mj/engine/game-protocol";
import { keyHash, keyMatches, newInviteCode, newSeatKey, normalizeInvite } from "./secrets.ts";

export type Length = "single" | "hanchan";
export type SeatSpec = { kind: "human" } | { kind: "ai"; model: string | null };
/** 持ち時間（秒、0.1 刻み。範囲はエンジンが確かめる。オンラインの対局には必ずある） */
export interface TimeSetting {
  enabled: boolean;
  per_action: number;
  reserve: number;
}
export interface RoomOptions {
  rules: GameRules;
  length: Length;
  time: TimeSetting;
  /** 席の形（絶対席番号の順、3 つ）。人の席は 1 つ以上 */
  seats: SeatSpec[];
  /** 主の名前（主は人の席の最初に座る） */
  name: string;
}

interface HumanSeat {
  kind: "human";
  name: string | null;
  key: Buffer | null;
  connected: boolean;
}
interface AiSeat {
  kind: "ai";
  model: string | null;
}
export type Seat = HumanSeat | AiSeat;

export interface Room {
  code: string;
  rules: GameRules;
  length: Length;
  time: TimeSetting;
  seats: Seat[];
  host: number;
  state: "waiting" | "playing" | "over";
  createdAt: number;
  /** 最後に誰かが何かをした時刻（誰もいない部屋を消す） */
  touchedAt: number;
}

export type Refusal = "no_room" | "full" | "started" | "bad_name" | "bad_seats" | "too_many_rooms";
export type Result<T> = { ok: true; value: T } | { ok: false; reason: Refusal };

export const NAME_MAX = 16;
export const SEATS = 3;

/** 名前：前後の空白を落として 1〜16 字。制御文字・書式の字（向きを変える字など）は拒む */
export function cleanName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const s = name.normalize("NFC").trim();
  const n = [...s].length;
  if (n < 1 || n > NAME_MAX) return null;
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s)) return null;
  return s;
}

/** 部屋と席の帳面。clock は ms を返す */
export class Rooms {
  private rooms = new Map<string, Room>();
  private readonly clock: () => number;
  private readonly limits: { maxRooms: number; idleMs: number };
  constructor(clock: () => number = Date.now, limits = { maxRooms: 50, idleMs: 30 * 60_000 }) {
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

  create(opts: RoomOptions): Result<{ room: Room; seat: number; seatKey: string }> {
    this.sweep();
    if (this.rooms.size >= this.limits.maxRooms) return { ok: false, reason: "too_many_rooms" };
    const name = cleanName(opts.name);
    if (!name) return { ok: false, reason: "bad_name" };
    if (!Array.isArray(opts.seats) || opts.seats.length !== SEATS) return { ok: false, reason: "bad_seats" };
    const seats: Seat[] = [];
    for (const s of opts.seats) {
      if (s?.kind === "human") seats.push({ kind: "human", name: null, key: null, connected: false });
      else if (s?.kind === "ai") seats.push({ kind: "ai", model: typeof s.model === "string" ? s.model : null });
      else return { ok: false, reason: "bad_seats" };
    }
    const host = seats.findIndex((s) => s.kind === "human");
    if (host < 0) return { ok: false, reason: "bad_seats" };
    let code = newInviteCode();
    while (this.rooms.has(code)) code = newInviteCode();
    const now = this.clock();
    const room: Room = { code, rules: opts.rules, length: opts.length, time: opts.time, seats, host, state: "waiting", createdAt: now, touchedAt: now };
    this.rooms.set(code, room);
    const seatKey = this.sit(room, host, name);
    return { ok: true, value: { room, seat: host, seatKey } };
  }

  /** 招待の符号で空いた人の席に座る */
  join(invite: unknown, name: unknown): Result<{ room: Room; seat: number; seatKey: string }> {
    const room = this.find(invite);
    if (!room) return { ok: false, reason: "no_room" };
    if (room.state !== "waiting") return { ok: false, reason: "started" };
    const n = cleanName(name);
    if (!n) return { ok: false, reason: "bad_name" };
    const seat = room.seats.findIndex((s) => s.kind === "human" && s.key === null);
    if (seat < 0) return { ok: false, reason: "full" };
    return { ok: true, value: { room, seat, seatKey: this.sit(room, seat, n) } };
  }

  /** 席の鍵から席を決める（合わなければ null。どの席とも同じ手間で比べる） */
  seatOf(invite: unknown, seatKey: unknown): { room: Room; seat: number } | null {
    const room = this.find(invite);
    if (!room) return null;
    let found = -1;
    room.seats.forEach((s, i) => {
      if (s.kind === "human" && s.key && keyMatches(seatKey, s.key) && found < 0) found = i;
    });
    if (found < 0) return null;
    room.touchedAt = this.clock();
    return { room, seat: found };
  }

  /** 全員がそろったか（人の席が全部埋まった） */
  full(room: Room): boolean {
    return room.seats.every((s) => s.kind === "ai" || s.key !== null);
  }

  /** 誰もいない部屋・終わった部屋を、決めた時間の後に消す */
  sweep(): void {
    const now = this.clock();
    for (const [code, r] of this.rooms) if (r.state !== "playing" && now - r.touchedAt >= this.limits.idleMs) this.rooms.delete(code);
  }

  /** 誰もいない部屋を消すまでの時間を、今から数え直す */
  touch(room: Room): void {
    room.touchedAt = this.clock();
  }

  /** 部屋を消す（対局の途中で人が全員いなくなった） */
  remove(room: Room): void {
    this.rooms.delete(room.code);
  }

  /** 対局の前に出た人の席を空ける（鍵も忘れる） */
  vacate(room: Room, seat: number): void {
    if (room.seats[seat]?.kind === "human") room.seats[seat] = { kind: "human", name: null, key: null, connected: false };
  }

  /** 席の名前と人か AI か（ほかの人に見せてよいものだけ。鍵は出さない） */
  publicSeats(room: Room): { seat: number; kind: "human" | "ai"; name: string | null; connected: boolean }[] {
    return room.seats.map((s, seat) => (s.kind === "human" ? { seat, kind: "human", name: s.name, connected: s.connected } : { seat, kind: "ai", name: s.model, connected: true }));
  }

  private find(invite: unknown): Room | undefined {
    this.sweep();
    const code = typeof invite === "string" ? normalizeInvite(invite) : null;
    return code ? this.rooms.get(code) : undefined;
  }

  private sit(room: Room, seat: number, name: string): string {
    const key = newSeatKey();
    const s = room.seats[seat] as HumanSeat;
    s.name = name;
    s.key = keyHash(key);
    room.touchedAt = this.clock();
    return key;
  }
}
