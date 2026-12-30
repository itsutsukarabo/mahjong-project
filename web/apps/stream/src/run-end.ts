// 学習の run が止まった時の帯の言葉（オーナー 2026-12-31。STREAM_UI §3.4）。
// stop の行は、手で STOP を置いた時（あとで再開することがある：② では u100・u401 で止めて再開し、u401 は再開まで 2 時間半）にも出るので、
// 「最後が stop」だけでは決めない。stop の行の reason と、その後の watchdog.jsonl の watchdog_end の status で分ける：
// - 本当の終わり（reason が length_end で by が stop_at_update、pillar2_plateau、gate）で、見張りが done で終わった（または見張りの行がまだない）
//   → 「学習は終わりました（更新 N）」
// - 時間の枠・手で渡した更新の数で止まった（length_end で by が max_seconds・max_updates：watchdog.py の train_args が --max-minutes を渡し、
//   後で再開することがある）、手で止めた・止める決まりで止めた・落ちた（reason が manual・stop_rule・error）、または見張りが done 以外の
//   知っている status で終わった → 「止めています（更新 N）」（オーナー 2026-12-31）
// - stop の後に start・resume がある → 止めていない（今までどおり）
// - 知らない reason・status、reason のない stop の行（前の版の学習） → 決めない（今までの「⏸ 学習は休止中」）
// 値の一覧は学習のコードから読んだ：reason は python/mjrl/src/mjrl/train.py の train（667〜731 行）と stop_reason_of（741 行）、
// status は python/mjrl/src/mjrl/watchdog.py の main（318〜458 行）
import type { TrainingEvent } from "../shared/protocol.ts";

/** 本当の終わり：柱 2 の止め時・門に届いた。length_end は by で分ける（LENGTH_END_BY） */
export const END_REASONS: readonly string[] = ["pillar2_plateau", "gate"];
/** 手で止めた（manual）・止める決まり（stop_rule：ぶれの帯・見張り・D-117）・落ちた（error） */
export const HALT_REASONS: readonly string[] = ["manual", "stop_rule", "error"];
/** length_end の by（train.py の train）：stop_at_update は本当の終わり、max_seconds（時間の枠）・max_updates（手で渡した数）は止めている */
export const LENGTH_END_BY: Readonly<Record<string, "ended" | "halted">> = { stop_at_update: "ended", max_seconds: "halted", max_updates: "halted" };
/** 見張りの終わりの status。done だけが学習が自分で終わった形 */
export const WATCHDOG_STATUSES: readonly string[] = ["done", "interrupted", "low_memory", "deadline_after_crash", "gave_up", "eval_gave_up"];

export type RunEnd = { kind: "ended" | "halted"; update: number | null } | null;

/** run の出来事（events.jsonl と watchdog_end の行）から、終わったか・止めているかを決める。決めない時は null */
export function runEnd(events: readonly TrainingEvent[]): RunEnd {
  const timed = events.filter((e) => e.time !== null);
  // 時刻の順（events.jsonl と watchdog.jsonl は別のファイルなので、並びでなく時刻で比べる）。同じ時刻は元の並び
  const rows = timed.map((e, i) => ({ e, i })).sort((a, b) => a.e.time! - b.e.time! || a.i - b.i).map((x) => x.e);
  let at = -1;
  for (let i = rows.length - 1; i >= 0; i--)
    if (rows[i]!.event === "stop") {
      at = i;
      break;
    }
  if (at < 0) return null;
  const after = rows.slice(at + 1);
  if (after.some((e) => e.event === "start" || e.event === "resume")) return null;
  const stop = rows[at]!;
  const reason = stop.reason;
  const wd = after.filter((e) => e.event === "watchdog_end").at(-1);
  if (wd && (wd.status === undefined || !WATCHDOG_STATUSES.includes(wd.status))) return null;
  const update = stop.update;
  const kind: "ended" | "halted" | null =
    reason === undefined ? null
    : HALT_REASONS.includes(reason) ? "halted"
    : END_REASONS.includes(reason) ? "ended"
    : reason === "length_end" && stop.by !== undefined ? (LENGTH_END_BY[stop.by] ?? null)
    : null;
  if (kind === null) return null;
  return { kind: kind === "ended" && wd && wd.status !== "done" ? "halted" : kind, update };
}

/** 帯の言葉。null なら今までの「⏸ 学習は休止中」 */
export function runEndText(end: RunEnd): string | null {
  if (!end) return null;
  const n = end.update !== null ? `（更新 ${end.update.toLocaleString("ja-JP")}）` : "";
  return end.kind === "ended" ? `学習は終わりました${n}` : `止めています${n}`;
}
