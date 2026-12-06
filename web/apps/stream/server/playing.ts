// 配信のサーバーのコンソールに、1 局ごとに「どこから取ったか・モデル名・更新の番号」を 1 行で出す（STREAM_UI §2.3）。
// 画面が局を流し始めたときに POST /api/playing で送ってくる（src/fallback.ts の PlayingInfo）。送られた文字は記号を除いて短く切る

const clean = (v: unknown, max = 80): string | null => (typeof v === "string" && v !== "" ? v.replace(/[^\w@.\-/+:]/g, "_").slice(0, max) : null);

const REASON: Record<string, string> = { "no-gen": "--gen none", busy: "generator has no game ready", down: "generator unreachable", waiting: "waiting for the generator" };

/** 1 行（読めなければ null） */
export function playingLine(v: unknown, now = new Date()): string | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  const source = o.source === "gen" ? "gen" : o.source === "samples" ? "samples" : null;
  const id = clean(o.id, 120);
  if (!source || !id) return null;
  const reason = typeof o.reason === "string" ? REASON[o.reason] : undefined;
  const update = typeof o.update === "number" && Number.isFinite(o.update) ? String(Math.trunc(o.update)) : "-";
  const p = (n: number) => String(n).padStart(2, "0");
  const time = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`;
  const from = source === "gen" ? "gen (latest model, just played)" : `samples (${reason ?? "fallback"})`;
  return `play ${time} from=${from} model=${clean(o.model) ?? "-"} update=${update} game=${id}`;
}
