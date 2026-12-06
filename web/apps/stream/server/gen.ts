// 配信用の牌譜を作るサーバー（学習のセッションが作る mjrl.stream_gen。D-125・D-126、docs/spec/STREAM_GEN.md）への取り次ぎ（STREAM_UI §2.3）。
// 画面は同じオリジンの /api/gen/next・/api/gen/status だけを読む（別のポートへ直接つながない）。取り次ぎは時間を区切り、
// 知っている欄だけを渡す（STREAM_GEN.md §4）：
//   GET <gen>/api/next   → { game_id, counter, wall_seed: "0x…", selection: "greedy"|"sample", model, players, stage, stage_label,
//                            created_at, served_at, mjlog: [牌譜の行…], annot: [注釈の行…] }。作り置きがなければ 503 { status: "not_ready", retry_after }
//   GET <gen>/api/status → { model, model_update, stage, stage_label, ready, generated, last_generated_at, last_error: { time, message } | null, … }
import type { GenGame, GenStatus } from "../shared/protocol.ts";

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** 行の配列 → JSONL の文字列（画面の WASM は JSONL を読む） */
const jsonl = (v: unknown): string | null => (Array.isArray(v) && v.length > 0 && v.every((x) => x && typeof x === "object") ? `${v.map((x) => JSON.stringify(x)).join("\n")}\n` : null);
/** ISO の時刻 → 秒 */
const isoSec = (v: unknown): number | null => {
  const t = typeof v === "string" ? Date.parse(v) : Number.NaN;
  return Number.isFinite(t) ? t / 1000 : null;
};

/** /api/next の応答を、知っている欄だけの形に。牌譜・牌山の種・選び方のどれかがなければ null（壊れた返事） */
export function slimGame(v: unknown): GenGame | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const log = jsonl(r.mjlog);
  const annot = jsonl(r.annot) ?? "";
  const seed = typeof r.wall_seed === "number" || typeof r.wall_seed === "string" ? String(r.wall_seed) : null;
  const mode = r.selection === "greedy" || r.selection === "sample" ? r.selection : null;
  if (!log || !seed || !mode) return null;
  return { id: str(r.game_id), log, annot, model: str(r.model), mode, wallSeed: seed, created: isoSec(r.created_at), stage: str(r.stage), stageLabel: str(r.stage_label) };
}

export function slimStatus(v: unknown): GenStatus {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const e = r.last_error && typeof r.last_error === "object" ? (r.last_error as Record<string, unknown>) : null;
  return { model: str(r.model), stageLabel: str(r.stage_label), ready: num(r.ready), generated: num(r.generated), lastGenerated: isoSec(r.last_generated_at), lastError: e ? str(e.message) : null };
}

/** 作り置きがない（503）。retry_after 秒たってから頼み直す */
export class NotReady extends Error {
  // Node の型の取り除きは引数のプロパティ（constructor(readonly x)）を扱えないので、欄を分けて書く
  readonly retryAfter: number;
  constructor(retryAfter: number) {
    super("not_ready");
    this.retryAfter = retryAfter;
  }
}

/** 時間を区切って JSON を取ってくる（つながらない・遅い・エラーは例外） */
export async function fetchJson(url: string, timeoutMs: number): Promise<unknown> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ac.signal, headers: { accept: "application/json" } });
    if (res.status === 503) {
      const b = (await res.json().catch(() => ({}))) as { retry_after?: unknown };
      throw new NotReady(num(b.retry_after) ?? (Number(res.headers.get("retry-after")) || 5));
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as unknown;
  } finally {
    clearTimeout(t);
  }
}

/** 牌譜を作るサーバーの既定の場所（STREAM_GEN.md §2）。--gen がなければここに頼む（2026-12-06 オーナーの決定） */
export const DEFAULT_GEN = "http://127.0.0.1:8790";

/**
 * --gen の値から、頼む先を決める（STREAM_UI §1）。
 * - なし：既定（DEFAULT_GEN）。envDefault（環境変数 MJ_STREAM_DEFAULT_GEN）は、テストが既定の先を試験用のサーバーに替えるためだけのもの
 * - `none`：頼まない（保存した牌譜だけ）
 * - URL：その先。この PC の中（127.0.0.1・localhost・[::1]）の http だけ
 */
export function resolveGen(raw: string | undefined, envDefault?: string): { gen: string | null; source: "default" | "arg" | "none" } | { error: string } {
  if (raw !== undefined && raw.trim().toLowerCase() === "none") return { gen: null, source: "none" };
  const source = raw === undefined || raw === "" ? "default" : "arg";
  const text = source === "default" ? envDefault || DEFAULT_GEN : raw!;
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { error: `bad --gen url: ${text}` };
  }
  if (u.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) return { error: "--gen must be http://127.0.0.1:<port> (this PC only) or none" };
  return { gen: u.origin, source };
}
