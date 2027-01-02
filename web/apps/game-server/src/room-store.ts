// 待機中の部屋と通算成績をファイルに残す（GAME_UI §10.2.21 の F4、GAME_FRIEND_FLOW §1.1・§5・§6.1 の 5）。
// 部屋ごとに 1 つのフォルダ <招待の符号>/ に、room.json（部屋・メンバー・席・この部屋で打った対局の一覧）と stats.jsonl（成績。1 対局 1 行）。
// - 鍵とプレイヤーの番号はハッシュだけ（16 進）。席の鍵・つながっているかは入れない（戻った時に渡し直す）
// - room.json は一時のファイルに書き切ってから名前を替える（途中で落ちても前のものが読める）。中身が前と同じなら書かない
// - 部屋ごとに順に書く。書けなくても部屋と対局は止めない（知らせて、/status の数に出す）
// - 消すのは、自分が書いた形のフォルダだけ（名前が符号の形で、中が決めた名前のふつうのファイルだけ）。知らないものは残して知らせる
// - 牌譜は入れない（② の一覧の牌譜は、対局の記録 records.ts から頼まれた時に読む：案 B）
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { appendFile, mkdir, open, rename, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { GAME_RULES, type GameRules } from "@mj/engine/game-protocol";
import type { RoomGame, RoomRules } from "@mj/engine/online";
import { real, within } from "./records.ts";
import { detailOf, fullOf } from "./engine.ts";
import { cleanName, derive, type Length, type Member, ROOM_LIFE_MS, type Room, type Seat, seatsOf, type TimeSetting } from "./rooms.ts";
import { INVITE_ALPHABET, INVITE_LENGTH, logCode } from "./secrets.ts";

const FORMAT = "mj-room/1";
const ROOM = "room.json";
const STATS = "stats.jsonl";
const TMP = "room.json.tmp";
const FILES = new Set([ROOM, STATS, TMP]);
const CODE = new RegExp(`^[${INVITE_ALPHABET}]{${INVITE_LENGTH}}$`);
const HEX = /^[0-9a-f]{64}$/;
const RULES: readonly GameRules[] = GAME_RULES;
/** 古い形（第23版まで）の長さ */
const LENGTHS: readonly Length[] = ["single", "hanchan"];
/** 部屋の数の上限（rooms.ts の既定と同じ。書かれている部屋がこれを超えていれば、新しい方だけ読む） */
const MAX_ROOMS = 50;

/** 一覧の 1 局（牌譜があるかは記録を見て、送る時に決める） */
export type StoredGame = Omit<RoomGame, "log">;
/** 成績の 1 行の 1 席（人の席だけ） */
export interface StatSeat {
  seat: number;
  member: number;
  name: string;
  score: number;
  rank: number;
  standin: boolean;
  /** その対局の祝儀の枚数（牌譜の game_end.chips_total の、この席の分。S1-h の C1 から書く。前の行にはない：読む時に牌譜から埋める） */
  chips?: number;
}
/** 成績の 1 行（最後まで終わった対局だけ） */
export interface StatLine {
  game_id: string;
  rules: RoomRules;
  ended_at: string;
  seats: StatSeat[];
}
export interface StoredRoom {
  room: Room;
  games: StoredGame[];
  stats: StatLine[];
}

export interface RoomStoreOptions {
  /** 配る画面のフォルダ（重なっていれば断る） */
  pages: string | null;
  log: (line: string) => void;
  clock?: () => number;
  /** 最後の入室から消すまで（rooms.ts と同じ値を渡す） */
  idleMs?: number;
}

/** room.json の中身（部屋の様子のうち、残すものだけ） */
function toJson(room: Room, games: StoredGame[]): string {
  return `${JSON.stringify({
    format: FORMAT,
    code: room.code,
    created_at: new Date(room.createdAt).toISOString(),
    touched_at: new Date(room.touchedAt).toISOString(),
    host: room.host,
    rules: room.rules,
    seats: room.seats.map((s) => (s.kind === "ai" ? { kind: "ai", model: s.model } : { kind: "human", member: s.member })),
    members: room.members.map((m) => ({ id: m.id, name: m.name, key_sha256: m.key.toString("hex"), player_sha256: m.player.toString("hex") })),
    games: games.map((g) => ({ game_id: g.game_id, rules: g.rules, ended_at: g.ended_at, end: g.end })),
  })}\n`;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isTime = (x: unknown): x is string => typeof x === "string" && Number.isFinite(Date.parse(x));
const isInt = (x: unknown, lo: number, hi: number): x is number => Number.isInteger(x) && (x as number) >= lo && (x as number) < hi;

/**
 * ルールの欄を読む（GAME_PROTOCOL 第29版）。新しい形は {base, edits}。古い形（rules が名前・length・time）は {base, edits} に直す
 * （length は table.length、time は time.*。プリセットと同じ値は edits に入れない）。どちらでもなければ理由
 */
function rulesIn(j: Record<string, unknown>): RoomRules | string {
  if (typeof j.rules === "string") {
    if (!RULES.includes(j.rules as GameRules) || !LENGTHS.includes(j.length as Length)) return "bad rules";
    let time: TimeSetting | undefined;
    if ("time" in j) {
      const t = j.time;
      if (!isObj(t) || typeof t.enabled !== "boolean" || typeof t.per_action !== "number" || typeof t.reserve !== "number") return "bad time";
      time = { enabled: t.enabled, per_action: t.per_action, reserve: t.reserve };
    }
    const d = detailOf(j.rules as GameRules, j.length as string, time);
    return typeof d === "string" ? `bad rules: ${d}` : d;
  }
  const x = j.rules;
  if ("length" in j || "time" in j || !isObj(x) || Object.keys(x).sort().join() !== "base,edits" || !RULES.includes(x.base as GameRules) || !isObj(x.edits)) return "bad rules";
  const d = { base: x.base as GameRules, edits: x.edits };
  const f = fullOf(d);
  return typeof f === "string" ? `bad rules: ${f}` : d;
}

/** room.json を読む。形が違えば理由（部屋は作らない） */
export function fromJson(text: string, code: string, log: (s: string) => void = () => {}): StoredRoom | string {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return "not json";
  }
  if (!isObj(j) || j.format !== FORMAT) return "not mj-room/1";
  if (j.code !== code) return "code differs from the folder";
  if (!isTime(j.created_at) || !isTime(j.touched_at)) return "bad times";
  // 古い形の部屋（第23版まで）はどれも持ち時間がある（友人戦の決まり）。直した形が友人戦のルールとして通らなければ読まない
  if (typeof j.rules === "string" && !isObj(j.time)) return "bad time";
  // 古いフィーバー三麻の部屋の持ち時間は、プリセットの値に直して読む（フィーバーは持ち時間も変えない：PLAN §2.1。持ち時間は打ち方の項目ではないので
  // AI が使えるかには関わらない。対局の一覧・成績の行・終わった対局の記録は書き換えない。オーナー 2026-12-29）
  if (j.rules === "fever-sanma" && isObj(j.time)) {
    const preset = (fullOf({ base: "fever-sanma", edits: {} }) as unknown as { time: TimeSetting }).time;
    const t = j.time;
    if (t.enabled !== preset.enabled || t.per_action !== preset.per_action || t.reserve !== preset.reserve) {
      log(`rooms: ${logCode(code)}/${ROOM} is an old fever room with time ${JSON.stringify(t)}: read with the time of fever-sanma ${JSON.stringify(preset)}`);
      // 読んだ中身（このサーバーが JSON から作ったもの）の欄だけを替える。ファイルは書き換えない
      j.time = preset;
    }
  }
  const rules = rulesIn(j);
  if (typeof rules === "string") return rules;
  const derived = derive(rules);
  if (typeof derived === "string") return `bad rules: ${derived}`;
  if (!Array.isArray(j.members) || !j.members.length) return "bad members";
  const members: Member[] = [];
  for (const [i, m] of j.members.entries()) {
    if (!isObj(m) || m.id !== i || cleanName(m.name) !== m.name || typeof m.key_sha256 !== "string" || !HEX.test(m.key_sha256) || typeof m.player_sha256 !== "string" || !HEX.test(m.player_sha256)) return "bad members";
    members.push({ id: i, name: m.name as string, key: Buffer.from(m.key_sha256, "hex"), player: Buffer.from(m.player_sha256, "hex"), connected: false });
  }
  if (!isInt(j.host, 0, members.length)) return "bad host";
  // 席の数はそのルールの人数
  if (!Array.isArray(j.seats) || j.seats.length !== seatsOf({ rules })) return "bad seats";
  const seats: Seat[] = [];
  const sitting = new Set<number>();
  for (const s of j.seats) {
    if (isObj(s) && s.kind === "ai" && (s.model === null || typeof s.model === "string")) seats.push({ kind: "ai", model: s.model as string | null });
    else if (isObj(s) && s.kind === "human" && s.member === null) seats.push({ kind: "human", member: null, name: null, key: null, connected: false });
    else if (isObj(s) && s.kind === "human" && isInt(s.member, 0, members.length) && !sitting.has(s.member)) {
      sitting.add(s.member);
      // 席の鍵は戻った時に渡し直す（それまでは、どの鍵でも打てない）
      seats.push({ kind: "human", member: s.member, name: members[s.member]!.name, key: null, connected: false });
    } else return "bad seats";
  }
  if (!Array.isArray(j.games)) return "bad games";
  const games: StoredGame[] = [];
  for (const g of j.games) {
    if (!isObj(g) || typeof g.game_id !== "string" || !isTime(g.ended_at) || typeof g.end !== "string") return "bad games";
    const gr = rulesIn(g);
    if (typeof gr === "string") return "bad games";
    games.push({ game_id: g.game_id, rules: gr, ended_at: g.ended_at, end: g.end as StoredGame["end"] });
  }
  const room: Room = {
    code,
    rules,
    ...derived,
    seats,
    members,
    host: j.host,
    // 入れ替えの後は待機中に戻る（対局は残らない：§6.1 の 5）
    state: "waiting",
    createdAt: Date.parse(j.created_at),
    touchedAt: Date.parse(j.touched_at),
  };
  return { room, games, stats: [] };
}

/** stats.jsonl の 1 行。形が違えば null */
function statOf(line: string, members: number): StatLine | null {
  let j: unknown;
  try {
    j = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObj(j) || typeof j.game_id !== "string" || !isTime(j.ended_at) || !Array.isArray(j.seats)) return null;
  const rules = rulesIn(j);
  if (typeof rules === "string") return null;
  const seats: StatSeat[] = [];
  const n = seatsOf({ rules });
  for (const s of j.seats) {
    if (!isObj(s) || !isInt(s.seat, 0, n) || !isInt(s.member, 0, members) || typeof s.name !== "string" || typeof s.score !== "number" || !isInt(s.rank, 1, n + 1) || typeof s.standin !== "boolean") return null;
    if (s.chips !== undefined && !Number.isInteger(s.chips)) return null;
    seats.push({ seat: s.seat, member: s.member, name: s.name, score: s.score, rank: s.rank, standin: s.standin, ...(s.chips === undefined ? {} : { chips: s.chips as number }) });
  }
  return { game_id: j.game_id, rules, ended_at: j.ended_at, seats };
}

export class RoomStore {
  private readonly dir: string;
  private readonly o: Required<RoomStoreOptions>;
  /** 部屋ごとの書き込みの順番と、最後に書いた中身 */
  private readonly queues = new Map<string, Promise<void>>();
  private readonly written = new Map<string, string>();
  private saved = 0;
  private failed = 0;
  /** 起動の時に読めた部屋 */
  readonly loaded: StoredRoom[] = [];

  /** 置き場所を用意して、書かれている部屋を読む（24 時間を過ぎたものは消す）。書けない・配るフォルダと重なっているなら例外（起動しない） */
  constructor(dir: string, o: RoomStoreOptions) {
    this.o = { ...o, clock: o.clock ?? Date.now, idleMs: o.idleMs ?? ROOM_LIFE_MS };
    const at = real(dir);
    if (o.pages !== null) {
      const pages = real(o.pages);
      if (within(pages, at) || within(at, pages)) throw new Error(`MJ_GS_ROOMS ${dir} overlaps MJ_GS_PAGES ${o.pages}: the rooms hold the hashes of the keys and must stay outside the folder that is served`);
    }
    this.dir = at;
    try {
      mkdirSync(at, { recursive: true, mode: 0o700 });
      writeFileSync(join(at, ".write-test"), "", { mode: 0o600 });
      rmSync(join(at, ".write-test"));
    } catch (e) {
      throw new Error(`MJ_GS_ROOMS ${dir} cannot be written: ${code(e)}`);
    }
    const found: StoredRoom[] = [];
    for (const e of readdirSync(at, { withFileTypes: true })) {
      if (!e.isDirectory() || !CODE.test(e.name)) {
        this.o.log(`rooms: ${logCode(e.name)} is not as this server wrote it: left alone`);
        continue;
      }
      if (!this.ours(e.name)) {
        this.o.log(`rooms: ${logCode(e.name)} is not as this server wrote it (or its ${ROOM} cannot be read): left alone`);
        continue;
      }
      if (!existsSync(join(at, e.name, ROOM))) {
        // 初めの room.json を書く前に落ちた（一時のファイルだけ）：消す
        this.drop(e.name);
        continue;
      }
      const r = fromJson(readFileSync(join(at, e.name, ROOM), "utf8"), e.name, this.o.log);
      if (typeof r === "string") {
        this.o.log(`rooms: ${logCode(e.name)}/${ROOM} cannot be read (${r}): left alone`);
        continue;
      }
      if (this.o.clock() - r.room.touchedAt >= this.o.idleMs) {
        this.drop(e.name);
        continue;
      }
      r.stats = this.readStats(e.name, r.room.members.length);
      found.push(r);
    }
    // 新しい方から上限まで（起きない見込み）
    found.sort((a, b) => b.room.touchedAt - a.room.touchedAt);
    for (const r of found.slice(MAX_ROOMS)) this.o.log(`rooms: ${logCode(r.room.code)} is over the ${MAX_ROOMS} rooms: not loaded, left alone`);
    for (const r of found.slice(0, MAX_ROOMS)) {
      this.loaded.push(r);
      this.written.set(r.room.code, toJson(r.room, r.games));
    }
  }

  summary(): { rooms: number; saved: number; failed: number } {
    return { rooms: this.written.size, saved: this.saved, failed: this.failed };
  }

  /** 書き終える（消すのも）まで待つ */
  async idle(): Promise<void> {
    while (this.queues.size) await Promise.all([...this.queues.values()]);
  }

  /** 部屋の様子を書く（中身が前と同じなら書かない） */
  save(room: Room, games: StoredGame[]): void {
    const text = toJson(room, games);
    if (this.written.get(room.code) === text) return;
    this.written.set(room.code, text);
    this.add(room.code, async () => {
      const folder = join(this.dir, room.code);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const h = await open(join(folder, TMP), "w", 0o600);
      try {
        await h.writeFile(text);
        await h.sync();
      } finally {
        await h.close();
      }
      await rename(join(folder, TMP), join(folder, ROOM));
    });
  }

  /** 成績の行を足す（足していくだけ） */
  addStats(room: Room, line: StatLine): void {
    this.add(room.code, async () => {
      await mkdir(join(this.dir, room.code), { recursive: true, mode: 0o700 });
      await appendFile(join(this.dir, room.code, STATS), `${JSON.stringify(line)}\n`, { mode: 0o600 });
    });
  }

  /** 部屋が消えた：フォルダを消す（自分が書いた形のものだけ） */
  drop(roomCode: string): void {
    this.written.delete(roomCode);
    this.add(roomCode, async () => {
      if (!CODE.test(roomCode) || !existsSync(join(this.dir, roomCode))) return;
      if (!this.ours(roomCode)) return this.o.log(`rooms: ${logCode(roomCode)} is not as this server wrote it: left alone`);
      for (const f of readdirSync(join(this.dir, roomCode))) await unlink(join(this.dir, roomCode, f));
      await rmdir(join(this.dir, roomCode));
    }, false);
  }

  /** 部屋ごとに順に。書けなければ数えて知らせる（部屋は止めない） */
  private add(roomCode: string, f: () => Promise<void>, count = true): void {
    const q = (this.queues.get(roomCode) ?? Promise.resolve()).then(f).then(
      () => void (count && this.saved++),
      (e) => {
        this.failed++;
        // 次に同じ中身でも書き直す
        this.written.delete(roomCode);
        this.o.log(`rooms: ${logCode(roomCode)} not written: ${code(e)}`);
      },
    );
    this.queues.set(roomCode, q);
    void q.then(() => {
      if (this.queues.get(roomCode) === q) this.queues.delete(roomCode);
    });
  }

  /** 成績の行を読む（形の違う行は飛ばして知らせる：書いている途中で落ちた最後の行など） */
  private readStats(roomCode: string, members: number): StatLine[] {
    const at = join(this.dir, roomCode, STATS);
    if (!existsSync(at)) return [];
    const out: StatLine[] = [];
    let bad = 0;
    for (const line of readFileSync(at, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const s = statOf(line, members);
      if (s) out.push(s);
      else bad++;
    }
    if (bad) this.o.log(`rooms: ${logCode(roomCode)}/${STATS} has ${bad} line(s) that cannot be read: skipped`);
    return out;
  }

  /** 本物のフォルダで、中が決めた名前のふつうのファイルだけで、room.json があればこのサーバーの形（mj-room/1、同じ符号）か */
  private ours(roomCode: string): boolean {
    const at = join(this.dir, roomCode);
    if (!lstatSync(at).isDirectory()) return false;
    const all = readdirSync(at, { withFileTypes: true });
    if (!all.every((e) => e.isFile() && FILES.has(e.name))) return false;
    if (!all.some((e) => e.name === ROOM)) return true;
    try {
      const j = JSON.parse(readFileSync(join(at, ROOM), "utf8")) as { format?: unknown; code?: unknown };
      return j.format === FORMAT && j.code === roomCode;
    } catch {
      return false;
    }
  }
}

/** 記録に出すのは、道や中身を含まない短いわけだけ */
const code = (e: unknown) => (e as NodeJS.ErrnoException).code ?? (e instanceof Error ? e.message : String(e));
