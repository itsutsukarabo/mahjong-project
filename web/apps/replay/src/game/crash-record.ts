// 落ちたときの記録（GAME_UI §9.23 の案 A、GAME_PROTOCOL §5 の CrashRecord）。画面が持っているもの（対局の設定・相手・人の答えの列・
// 受け取った席視点版の行）だけで作る。種と塩が入るので、書くのは落ちた後だけ（その対局はもう続かない）。作り直すのは rebuild.html
import type { CrashRecord, CrashReply, ErrorCause, GameConfig, OpponentSpec } from "@mj/engine/game-protocol";

/** 壁時計の時刻（時差つき） */
export function localIso(d: Date): string {
  const off = -d.getTimezoneOffset();
  const p = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, "0");
  const local = new Date(d.getTime() + off * 60_000).toISOString().slice(0, 19);
  return `${local}${off >= 0 ? "+" : "-"}${p(off / 60)}:${p(off % 60)}`;
}

export interface CrashState {
  cause: ErrorCause;
  message: string;
  model?: string;
  config: GameConfig | null;
  opponents: Record<string, OpponentSpec> | null;
  replies: readonly CrashReply[];
  lines: readonly Record<string, unknown>[];
  screen: string | null;
  engine: { sources_commit?: string | null; dirty?: boolean };
  now: Date;
}

/** 記録を作る。対局がまだ始まっていない（受け取った行がない：WASM・モデルを読めなかったなど）ときは作らない（null） */
export function crashRecord(s: CrashState): CrashRecord | null {
  if (!s.config || !s.opponents || s.lines.length === 0) return null;
  return {
    format: "mj-crash/1",
    written_at: localIso(s.now),
    screen: s.screen,
    engine: { sources_commit: s.engine.sources_commit ?? null, dirty: !!s.engine.dirty },
    cause: s.cause,
    message: s.message,
    ...(s.model ? { model: s.model } : {}),
    config: structuredClone(s.config),
    opponents: structuredClone(s.opponents),
    replies: s.replies.map((r) => structuredClone(r)),
    lines: s.lines.map((l) => structuredClone(l)),
  };
}

/** 記録のファイルの名前（アプリはこの名前の保存を、アプリのデータのフォルダの crash/ へ置く：web/apps/desktop/src/main.mjs） */
export function crashFileName(r: CrashRecord): string {
  return `mj-crash-${r.config.game_id.replace(/[^\w-]/g, "_")}.json`;
}

/** 読み込んだ JSON が記録の形か（作り直す道具の入口。中身の正しさは作り直すときに確かめる） */
export function parseCrashRecord(text: string): CrashRecord {
  const r = JSON.parse(text) as Partial<CrashRecord>;
  if (r.format !== "mj-crash/1") throw new Error(`落ちたときの記録（mj-crash/1）ではありません（format: ${String(r.format)}）`);
  for (const k of ["config", "opponents", "replies", "lines"] as const) if (r[k] === undefined) throw new Error(`記録に ${k} がありません`);
  return r as CrashRecord;
}
