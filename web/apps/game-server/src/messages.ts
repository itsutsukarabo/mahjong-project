// 画面 → サーバーの中身を確かめる（GAME_UI §10.2.4・§10.2.8・§10.2.11）。画面から来るものは全部疑う：
// 大きさ・形・欄の名前と型を決まりどおりに見て、知らない種類・知らない欄は拒む。どの席の人かは席の鍵で決め（rooms.ts）、
// 行動は「今その席に判断があるか・判断の番号が今のものか・選択肢にあるか」を見る（checkAct）。
// サーバーでは受けない種類：selfplay・rebuild・verify_model（GAME_UI §9.24。手元の Worker だけのもの）
import type { Length, SeatSpec } from "./rooms.ts";

/** 1 つの中身の大きさの上限（バイト） */
export const MESSAGE_MAX_BYTES = 4096;
/** やり取りの版（GAME_PROTOCOL の版。オンラインの口を足す第 12 版で上げる。画面の版と違えば画面は始めずに止める：GAME_UI §10.2.6） */
export const ONLINE_PROTOCOL = 12;

export type ClientMessage =
  | { type: "hello"; protocol: number; screen: string }
  | { type: "create"; length: Length; seats: SeatSpec[]; name: string; password?: string }
  | { type: "join"; room: string; name: string }
  | { type: "resume"; room: string; seat_key: string }
  | { type: "act"; seat_key: string; action: string; decision: number }
  | { type: "next_kyoku"; seat_key: string };

export type Parsed = { ok: true; msg: ClientMessage } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number) => typeof v === "string" && v.length >= 1 && v.length <= max;
const int = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** 種類ごとの欄（要る欄・省ける欄）。ここにない欄があれば拒む */
const FIELDS: Record<ClientMessage["type"], { need: string[]; may?: string[] }> = {
  hello: { need: ["protocol", "screen"] },
  create: { need: ["length", "seats", "name"], may: ["password"] },
  join: { need: ["room", "name"] },
  resume: { need: ["room", "seat_key"] },
  act: { need: ["seat_key", "action", "decision"] },
  next_kyoku: { need: ["seat_key"] },
};

export function parseClient(raw: string | Buffer): Parsed {
  const bytes = typeof raw === "string" ? Buffer.byteLength(raw, "utf8") : raw.length;
  if (bytes > MESSAGE_MAX_BYTES) return { ok: false, error: `too large (${bytes} > ${MESSAGE_MAX_BYTES} bytes)` };
  let v: unknown;
  try {
    v = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"));
  } catch {
    return { ok: false, error: "not JSON" };
  }
  if (!isObj(v) || typeof v.type !== "string") return { ok: false, error: "no type" };
  const spec = FIELDS[v.type as ClientMessage["type"]];
  if (!Object.hasOwn(FIELDS, v.type) || !spec) return { ok: false, error: `unknown type ${JSON.stringify(v.type).slice(0, 40)}` };
  for (const k of Object.keys(v)) if (k !== "type" && !spec.need.includes(k) && !spec.may?.includes(k)) return { ok: false, error: `unknown field ${k.slice(0, 40)}` };
  for (const k of spec.need) if (!(k in v)) return { ok: false, error: `missing ${k}` };
  const bad = (k: string) => ({ ok: false as const, error: `bad ${k}` });
  switch (v.type) {
    case "hello":
      if (!int(v.protocol)) return bad("protocol");
      if (!str(v.screen, 64)) return bad("screen");
      break;
    case "create":
      if (v.length !== "single" && v.length !== "hanchan") return bad("length");
      if (!Array.isArray(v.seats) || v.seats.length !== 3) return bad("seats");
      for (const s of v.seats) {
        if (!isObj(s)) return bad("seats");
        if (s.kind === "human" && Object.keys(s).length === 1) continue;
        if (s.kind === "ai" && Object.keys(s).every((k) => k === "kind" || k === "model") && (s.model === undefined || s.model === null || str(s.model, 64))) continue;
        return bad("seats");
      }
      if (!str(v.name, 64)) return bad("name");
      if (v.password !== undefined && !str(v.password, 256)) return bad("password");
      break;
    case "join":
      if (!str(v.room, 32)) return bad("room");
      if (!str(v.name, 64)) return bad("name");
      break;
    case "resume":
      if (!str(v.room, 32)) return bad("room");
      if (!str(v.seat_key, 64)) return bad("seat_key");
      break;
    case "act":
      if (!str(v.seat_key, 64)) return bad("seat_key");
      if (!str(v.action, 64)) return bad("action");
      if (!int(v.decision)) return bad("decision");
      break;
    case "next_kyoku":
      if (!str(v.seat_key, 64)) return bad("seat_key");
      break;
  }
  return { ok: true, msg: v as unknown as ClientMessage };
}

/** その席が今答えるべき判断（ない席は undefined） */
export interface Pending {
  decision: number;
  choices: string[];
}

/** 行動を受けてよいか。seat は席の鍵から決めた席（画面が言う席ではない）。null なら受けてよい */
export function checkAct(pending: ReadonlyMap<number, Pending>, seat: number, msg: { action: string; decision: number }): string | null {
  const p = pending.get(seat);
  if (!p) return "no decision for this seat now";
  if (msg.decision !== p.decision) return `decision ${msg.decision} is not the current one (${p.decision})`;
  if (!p.choices.includes(msg.action)) return `${msg.action.slice(0, 40)} is not a choice now`;
  return null;
}

/** 受け口ごとの数の上限（1 秒に rate 個まで、ためられるのは burst 個まで）。超えた分は拒み、続けば切る */
export class Budget {
  private tokens: number;
  private at: number;
  private readonly rate: number;
  private readonly burst: number;
  private readonly clock: () => number;
  constructor(rate = 20, burst = 40, clock: () => number = Date.now) {
    this.rate = rate;
    this.burst = burst;
    this.clock = clock;
    this.tokens = burst;
    this.at = clock();
  }
  take(): boolean {
    const now = this.clock();
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.at) / 1000) * this.rate);
    this.at = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}
