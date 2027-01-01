// 画面 → サーバーの中身を確かめる（GAME_UI §10.2.4・§10.2.8・§10.2.11）。画面から来るものは全部疑う：
// 大きさ・形・欄の名前と型を決まりどおりに見て、知らない種類・知らない欄は拒む。どの席の人かは席の鍵で決め（rooms.ts）、
// 行動は「今その席に判断があるか」（match.ts）・「判断の番号が今のものか・選択肢にあるか」（@mj/engine の runTable とエンジン）を見る。
// サーバーでは受けない種類：selfplay・rebuild・verify_model（GAME_UI §9.24。手元の Worker だけのもの）
import { type GameAuto, readAuto } from "@mj/engine/auto";
import { GAME_RULES, type GameRules } from "@mj/engine/game-protocol";
import { MESSAGE_MAX_BYTES, messageBytes, messageMaxBytes, type RoomRules, SET_RULES_MAX_BYTES } from "@mj/engine/online";
import type { Length, SeatSet, TimeSetting } from "./rooms.ts";

/** 1 つの中身の大きさの上限（バイト）：画面と同じ @mj/engine/online の値（GAME_PROTOCOL §5.6 第37版）。set_rules は 64 KB、ほかは 16 KB */
export { MESSAGE_MAX_BYTES, messageMaxBytes, SET_RULES_MAX_BYTES };
/** 受け口（WebSocket の maxPayload）の上限：一番大きい種類の上限。これを越えるものは読む前に切る */
export const WIRE_MAX_BYTES = SET_RULES_MAX_BYTES;
/** set_rules の edits の項目の数の上限（カタログの全部の項目より多い。中身の値はエンジンが確かめる） */
export const EDITS_MAX = 400;

/** 画面の側で測った時間（GAME_PROTOCOL §3。記録だけに使い、持ち時間には使わない） */
interface Times {
  screen_ms?: number;
  mode_ms?: number;
  by?: "human" | "auto";
}

export type ClientMessage =
  | { type: "hello"; protocol: number; screen: string }
  /** 部屋を作る（①-1）。ルール・席・持ち時間は ② で決める（GAME_PROTOCOL §5.9） */
  | { type: "create"; name: string; player: string; password?: string }
  /** 招待で入る（②-1。席には座らない） */
  | { type: "enter"; room: string; name: string; player: string }
  /** 入室の鍵で戻る（①-2・つなぎ直し） */
  | { type: "rejoin"; room: string; member_key: string }
  | { type: "sit"; member_key: string; seat: number }
  | { type: "stand"; member_key: string }
  /** ホストだけ（②-3）。第24版は rules が {base, edits}。移る間は古い形（名前・length・time）も読む：hub.ts が {base, edits} に直す */
  | { type: "set_rules"; member_key: string; rules: GameRules | RoomRules; length?: Length; time?: TimeSetting }
  /** ホストだけ（②-4） */
  | { type: "set_seat"; member_key: string; seat: number; spec: SeatSet }
  | { type: "pass_host"; member_key: string; to: number }
  /** ホストが始める（席が全部埋まってから） */
  | { type: "start"; member_key: string }
  /** ③-1 の OK */
  | { type: "start_ok"; seat_key: string }
  | ({ type: "act"; seat_key: string; action: string; decision: number } & Times)
  | ({ type: "nuki"; seat_key: string; tiles: "all" | string[]; decision: number } & Times)
  | { type: "shown"; seat_key: string; decision: number }
  /** 4 つの切り替え（自動和了・鳴きなし・ツモ切り・自動北抜き。GAME_PROTOCOL §5.6）。サーバーが席ごとに持ち、決まる判断は聞かずに進める */
  | { type: "auto"; seat_key: string; auto: GameAuto }
  /** 配牌の時の往復の測り（ping の n をそのまま返す。2026-12-31） */
  | { type: "pong"; seat_key: string; n: number }
  /** 全情報版の牌譜：game_id なしは部屋の最後の対局（終わってから）、ありは ② の一覧の対局（部屋のメンバーならだれでも） */
  | { type: "log"; member_key: string; game_id?: string }
  /** ③-5「もう 1 ゲーム！」（対局に座っていた人だけ、押せる 10 秒の間だけ） */
  | { type: "again"; member_key: string }
  /** ③-5「待機場所に戻る」 */
  | { type: "to_lobby"; member_key: string }
  /** 通算成績（部屋のメンバーならだれでも） */
  | { type: "stats"; member_key: string }
  /** 結果の窓の OK（③-3。GAME_PROTOCOL §5.9）。OK のない窓・前の窓のものは捨てる */
  | { type: "win_ok"; seat_key: string; kyoku_idx: number; event_idx: number }
  /** 続けて時間切れで代わりの打ち手になった席を、次の判断から自分に戻す */
  | { type: "back"; seat_key: string }
  /** 対局の途中で自分からやめる：持ち時間を待たずに、すぐ代わりの打ち手に渡す（この後に rejoin で戻れる） */
  | { type: "leave"; seat_key: string };

export type Parsed = { ok: true; msg: ClientMessage } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number) => typeof v === "string" && v.length >= 1 && v.length <= max;
const ms = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1e9;
const int = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
/** プレイヤーの番号：画面が作る 128 ビットの乱数（16 進 32 字） */
const player = (v: unknown) => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);

/**
 * 種類ごとの欄（要る欄・省ける欄）。ここにない欄があれば拒む。
 * 待ちの範囲（pacing）はどの種類にもない：サーバーが決めて全員に同じものを使う（GAME_PROTOCOL §5.6）
 */
const FIELDS: Record<ClientMessage["type"], { need: string[]; may?: string[] }> = {
  hello: { need: ["protocol", "screen"] },
  create: { need: ["name", "player"], may: ["password"] },
  enter: { need: ["room", "name", "player"] },
  rejoin: { need: ["room", "member_key"] },
  sit: { need: ["member_key", "seat"] },
  stand: { need: ["member_key"] },
  set_rules: { need: ["member_key", "rules"], may: ["length", "time"] },
  set_seat: { need: ["member_key", "seat", "spec"] },
  pass_host: { need: ["member_key", "to"] },
  start: { need: ["member_key"] },
  start_ok: { need: ["seat_key"] },
  act: { need: ["seat_key", "action", "decision"], may: ["screen_ms", "mode_ms", "by"] },
  nuki: { need: ["seat_key", "tiles", "decision"], may: ["screen_ms", "mode_ms", "by"] },
  shown: { need: ["seat_key", "decision"] },
  auto: { need: ["seat_key", "auto"] },
  pong: { need: ["seat_key", "n"] },
  log: { need: ["member_key"], may: ["game_id"] },
  again: { need: ["member_key"] },
  to_lobby: { need: ["member_key"] },
  stats: { need: ["member_key"] },
  win_ok: { need: ["seat_key", "kyoku_idx", "event_idx"] },
  back: { need: ["seat_key"] },
  leave: { need: ["seat_key"] },
};

export function parseClient(raw: string | Buffer): Parsed {
  const text = typeof raw === "string" ? raw : raw.toString("utf8");
  const bytes = typeof raw === "string" ? messageBytes(raw) : raw.length;
  if (bytes > WIRE_MAX_BYTES) return { ok: false, error: `too large (${bytes} > ${WIRE_MAX_BYTES} bytes)` };
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false, error: "not JSON" };
  }
  if (!isObj(v) || typeof v.type !== "string") return { ok: false, error: "no type" };
  const spec = FIELDS[v.type as ClientMessage["type"]];
  if (!Object.hasOwn(FIELDS, v.type) || !spec) return { ok: false, error: `unknown type ${JSON.stringify(v.type).slice(0, 40)}` };
  // 種類ごとの上限（set_rules は 64 KB、ほかは 16 KB）。越えた時はこの中身だけを断り、接続は切らない（オーナー 2027-01-01 23:15）
  const max = messageMaxBytes(v.type);
  if (bytes > max) return { ok: false, error: `${v.type} too large (${bytes} > ${max} bytes)` };
  for (const k of Object.keys(v)) if (k !== "type" && !spec.need.includes(k) && !spec.may?.includes(k)) return { ok: false, error: `unknown field ${k.slice(0, 40)}` };
  for (const k of spec.need) if (!(k in v)) return { ok: false, error: `missing ${k}` };
  const bad = (k: string) => ({ ok: false as const, error: `bad ${k}` });
  switch (v.type) {
    case "hello":
      if (!int(v.protocol)) return bad("protocol");
      if (!str(v.screen, 64)) return bad("screen");
      break;
    case "create":
      if (!str(v.name, 64)) return bad("name");
      if (!player(v.player)) return bad("player");
      if (v.password !== undefined && !str(v.password, 256)) return bad("password");
      break;
    case "enter":
      if (!str(v.room, 32)) return bad("room");
      if (!str(v.name, 64)) return bad("name");
      if (!player(v.player)) return bad("player");
      break;
    case "rejoin":
      if (!str(v.room, 32)) return bad("room");
      if (!str(v.member_key, 64)) return bad("member_key");
      break;
    case "sit":
      if (!str(v.member_key, 64)) return bad("member_key");
      // 席の数は部屋のルールで決まる（席の番号の上限は rooms.ts・hub.ts が部屋の席で確かめる）
      if (!int(v.seat)) return bad("seat");
      break;
    case "set_rules":
      if (!str(v.member_key, 64)) return bad("member_key");
      if (typeof v.rules === "string") {
        // 移る間の古い形：名前・長さ・持ち時間が全部要る
        if (!GAME_RULES.includes(v.rules as GameRules)) return bad("rules");
        if (!("length" in v)) return { ok: false, error: "missing length" };
        if (!("time" in v)) return { ok: false, error: "missing time" };
      } else {
        const r = v.rules;
        if (!isObj(r) || Object.keys(r).sort().join() !== "base,edits" || !GAME_RULES.includes(r.base as GameRules) || !isObj(r.edits)) return bad("rules");
        const keys = Object.keys(r.edits);
        if (keys.length > EDITS_MAX || keys.some((k) => !str(k, 64))) return bad("rules");
      }
      if ("length" in v && v.length !== "single" && v.length !== "tonpuu" && v.length !== "hanchan") return bad("length");
      if ("time" in v) {
        // 持ち時間は必ずある（オーナーの決定 2026-12-16・2026-12-29：1 人が考え続けて、ほかの人を待たせないため）
        const t = v.time;
        if (!isObj(t) || Object.keys(t).sort().join() !== "enabled,per_action,reserve" || t.enabled !== true || !ms(t.per_action) || !ms(t.reserve)) return bad("time");
      }
      break;
    case "set_seat": {
      if (!str(v.member_key, 64)) return bad("member_key");
      // 席の数は部屋のルールで決まる（席の番号の上限は rooms.ts・hub.ts が部屋の席で確かめる）
      if (!int(v.seat)) return bad("seat");
      const s = v.spec;
      if (!isObj(s)) return bad("spec");
      if (s.kind === "open" && Object.keys(s).length === 1) break;
      if (s.kind === "ai" && Object.keys(s).sort().join() === "kind,model" && (s.model === null || str(s.model, 64))) break;
      return bad("spec");
    }
    case "pass_host":
      if (!str(v.member_key, 64)) return bad("member_key");
      if (!int(v.to) || (v.to as number) > 1000) return bad("to");
      break;
    case "stand":
    case "start":
    case "again":
    case "to_lobby":
    case "stats":
      if (!str(v.member_key, 64)) return bad("member_key");
      break;
    case "log":
      if (!str(v.member_key, 64)) return bad("member_key");
      if (v.game_id !== undefined && !str(v.game_id, 64)) return bad("game_id");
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
    case "pong":
      if (!str(v.seat_key, 64)) return bad("seat_key");
      if (!int(v.n)) return bad("n");
      break;
    case "auto":
      if (!str(v.seat_key, 64)) return bad("seat_key");
      if (readAuto(v.auto) === null) return bad("auto");
      break;
    case "win_ok":
      if (!str(v.seat_key, 64)) return bad("seat_key");
      for (const k of ["kyoku_idx", "event_idx"]) if (!int(v[k])) return bad(k);
      break;
    case "start_ok":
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
