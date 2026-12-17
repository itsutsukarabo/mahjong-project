// 画面 → サーバーの中身を確かめる（GAME_UI §10.2.4・§10.2.8・§10.2.11）。画面から来るものは全部疑う：
// 大きさ・形・欄の名前と型を決まりどおりに見て、知らない種類・知らない欄は拒む。どの席の人かは席の鍵で決め（rooms.ts）、
// 行動は「今その席に判断があるか」（match.ts）・「判断の番号が今のものか・選択肢にあるか」（@mj/engine の runTable とエンジン）を見る。
// サーバーでは受けない種類：selfplay・rebuild・verify_model（GAME_UI §9.24。手元の Worker だけのもの）
import type { GameRules } from "@mj/engine/game-protocol";
import type { Length, SeatSpec, TimeSetting } from "./rooms.ts";

/** 1 つの中身の大きさの上限（バイト） */
export const MESSAGE_MAX_BYTES = 4096;

/** 画面の側で測った時間（GAME_PROTOCOL §3。記録だけに使い、持ち時間には使わない） */
interface Times {
  screen_ms?: number;
  mode_ms?: number;
  by?: "human" | "auto";
}

export type ClientMessage =
  | { type: "hello"; protocol: number; screen: string }
  | { type: "create"; rules: GameRules; length: Length; seats: SeatSpec[]; name: string; password?: string; time: TimeSetting }
  | { type: "join"; room: string; name: string }
  | { type: "resume"; room: string; seat_key: string }
  /** 主が始める（人の席が全部埋まってから） */
  | { type: "start"; seat_key: string }
  | ({ type: "act"; seat_key: string; action: string; decision: number } & Times)
  | ({ type: "nuki"; seat_key: string; tiles: "all" | string[]; decision: number } & Times)
  | { type: "shown"; seat_key: string; decision: number }
  /** 全情報版の牌譜（終わってからだけ） */
  | { type: "log"; seat_key: string }
  | { type: "next_kyoku"; seat_key: string }
  /** 和了のたびの結果の窓の「確認」（GAME_PROTOCOL §5.8） */
  | { type: "win_ok"; seat_key: string; kyoku_idx: number; event_idx: number }
  /** 続けて時間切れで代わりの打ち手になった席を、次の判断から自分に戻す */
  | { type: "back"; seat_key: string }
  /** 対局の途中で自分からやめる：持ち時間を待たずに、すぐ代わりの打ち手に渡す（この後に resume で戻れる） */
  | { type: "leave"; seat_key: string };

export type Parsed = { ok: true; msg: ClientMessage } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number) => typeof v === "string" && v.length >= 1 && v.length <= max;
const ms = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1e9;
const int = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/**
 * 種類ごとの欄（要る欄・省ける欄）。ここにない欄があれば拒む。
 * 待ちの範囲（pacing）はどの種類にもない：サーバーが決めて全員に同じものを使う（GAME_PROTOCOL §5.6）
 */
const FIELDS: Record<ClientMessage["type"], { need: string[]; may?: string[] }> = {
  hello: { need: ["protocol", "screen"] },
  create: { need: ["rules", "length", "seats", "name", "time"], may: ["password"] },
  join: { need: ["room", "name"] },
  resume: { need: ["room", "seat_key"] },
  start: { need: ["seat_key"] },
  act: { need: ["seat_key", "action", "decision"], may: ["screen_ms", "mode_ms", "by"] },
  nuki: { need: ["seat_key", "tiles", "decision"], may: ["screen_ms", "mode_ms", "by"] },
  shown: { need: ["seat_key", "decision"] },
  log: { need: ["seat_key"] },
  next_kyoku: { need: ["seat_key"] },
  win_ok: { need: ["seat_key", "kyoku_idx", "event_idx"] },
  back: { need: ["seat_key"] },
  leave: { need: ["seat_key"] },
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
      if (v.rules !== "tenhou-sanma" && v.rules !== "fever-sanma") return bad("rules");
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
      {
        // 持ち時間は必ずある（オーナーの決定 2026-12-16：1 人が考え続けて、ほかの人を待たせないため）
        const t = v.time;
        if (!isObj(t) || Object.keys(t).sort().join() !== "enabled,per_action,reserve" || t.enabled !== true || !ms(t.per_action) || !ms(t.reserve)) return bad("time");
      }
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
    case "nuki":
      if (!str(v.seat_key, 64)) return bad("seat_key");
      if (v.type === "act" && !str(v.action, 64)) return bad("action");
      if (v.type === "nuki" && v.tiles !== "all" && !(Array.isArray(v.tiles) && v.tiles.length >= 2 && v.tiles.length <= 14 && v.tiles.every((t) => str(t, 64)))) return bad("tiles");
      if (!int(v.decision)) return bad("decision");
      for (const k of ["screen_ms", "mode_ms"]) if (v[k] !== undefined && !ms(v[k])) return bad(k);
      if (v.by !== undefined && v.by !== "human" && v.by !== "auto") return bad("by");
      break;
    case "shown":
      if (!str(v.seat_key, 64)) return bad("seat_key");
      if (!int(v.decision)) return bad("decision");
      break;
    case "win_ok":
      if (!str(v.seat_key, 64)) return bad("seat_key");
      for (const k of ["kyoku_idx", "event_idx"]) if (!int(v[k])) return bad(k);
      break;
    case "start":
    case "log":
    case "next_kyoku":
    case "back":
    case "leave":
      if (!str(v.seat_key, 64)) return bad("seat_key");
      break;
  }
  return { ok: true, msg: v as unknown as ClientMessage };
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
