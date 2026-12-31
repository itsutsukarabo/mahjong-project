// 学習の run が止まった時の帯の言葉（src/run-end.ts、STREAM_UI §3.4、オーナー 2026-12-31）
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RunWatcher } from "../server/watch";
import type { TrainingEvent } from "../shared/protocol";
import { END_REASONS, HALT_REASONS, LENGTH_END_BY, runEnd, runEndText, WATCHDOG_STATUSES } from "../src/run-end";

const ev = (event: string, time: number, more: Partial<TrainingEvent> = {}): TrainingEvent => ({ event, update: 550, time, ...more });
const start = ev("start", 1, { update: 0 });

describe("runEnd", () => {
  it("says the run ended for the real ends (stop_at_update, pillar 2 plateau, gate), when the watchdog ended with done or has not ended yet", () => {
    const ends: Partial<TrainingEvent>[] = [{ reason: "length_end", by: "stop_at_update" }, ...END_REASONS.map((reason) => ({ reason, by: "STOP" }))];
    for (const more of ends) {
      expect(runEnd([start, ev("stop", 10, more)])).toEqual({ kind: "ended", update: 550 });
      expect(runEnd([start, ev("stop", 10, more), ev("watchdog_end", 11, { update: null, status: "done" })])).toEqual({ kind: "ended", update: 550 });
    }
    // ② の run の終わりの見込み（オーナー 2026-12-31）：柱 2 の傾き（pillar2_plateau、STOP の書き出し）か u1050（stop_at_update）。どちらでも終わりました
    expect(runEndText(runEnd([start, ev("stop", 10, { update: 1050, reason: "length_end", by: "stop_at_update" }), ev("watchdog_end", 11, { update: null, status: "done" })]))).toBe("学習は終わりました（更新 1,050）");
    expect(runEndText(runEnd([start, ev("stop", 10, { update: 812, reason: "pillar2_plateau", by: "STOP" }), ev("watchdog_end", 11, { update: null, status: "done" })]))).toBe("学習は終わりました（更新 812）");
  });
  it("says it is stopped when length_end came from the time frame (max_seconds) or a hand-given update count (max_updates)", () => {
    for (const by of ["max_seconds", "max_updates"]) expect(runEnd([start, ev("stop", 10, { reason: "length_end", by }), ev("watchdog_end", 11, { update: null, status: "done" })])).toEqual({ kind: "halted", update: 550 });
    expect(runEndText(runEnd([start, ev("stop", 10, { reason: "length_end", by: "max_seconds" })]))).toBe("止めています（更新 550）");
    // length_end の by が知らない値・ない時は決めない
    expect(runEnd([start, ev("stop", 10, { reason: "length_end", by: "new_by" })])).toBeNull();
    expect(runEnd([start, ev("stop", 10, { reason: "length_end" })])).toBeNull();
  });
  it("says it is stopped for a manual stop, a stop rule or an error, and when the watchdog ended with another known status", () => {
    for (const reason of HALT_REASONS) expect(runEnd([start, ev("stop", 10, { reason }), ev("watchdog_end", 11, { update: null, status: "done" })])).toEqual({ kind: "halted", update: 550 });
    for (const status of WATCHDOG_STATUSES.filter((s) => s !== "done"))
      expect(runEnd([start, ev("stop", 10, { reason: "length_end", by: "stop_at_update" }), ev("watchdog_end", 11, { update: null, status })])).toEqual({ kind: "halted", update: 550 });
    expect(runEndText(runEnd([start, ev("stop", 10, { reason: "manual" })]))).toBe("止めています（更新 550）");
  });
  it("decides nothing after a start or resume, for unknown reasons or statuses, for a stop row without a reason, and with no stop", () => {
    expect(runEnd([start, ev("stop", 10, { reason: "manual" }), ev("resume", 12)])).toBeNull();
    expect(runEnd([start, ev("stop", 10, { reason: "length_end", by: "stop_at_update" }), ev("start", 12, { update: 0 })])).toBeNull();
    expect(runEnd([start, ev("stop", 10, { reason: "some_new_reason" })])).toBeNull();
    expect(runEnd([start, ev("stop", 10, { reason: "length_end", by: "stop_at_update" }), ev("watchdog_end", 11, { update: null, status: "new_status" })])).toBeNull();
    expect(runEnd([start, ev("stop", 10, { reason: "length_end", by: "stop_at_update" }), ev("watchdog_end", 11, { update: null })])).toBeNull();
    expect(runEnd([start, ev("stop", 10)])).toBeNull();
    expect(runEnd([start])).toBeNull();
    expect(runEndText(null)).toBeNull();
  });
  it("compares by time across the two files: a watchdog_end from before the last stop does not count, and a resume from before it does not either", () => {
    // 前の回の見張りの終わり（gave_up）の後に再開して、更新の上限で終わった
    expect(runEnd([start, ev("watchdog_end", 5, { update: null, status: "gave_up" }), ev("stop", 10, { reason: "length_end", by: "stop_at_update" })])).toEqual({ kind: "ended", update: 550 });
    // 並びが時刻の順でなくても（watchdog の行は後ろに並ぶ）時刻で比べる
    expect(runEnd([start, ev("stop", 10, { reason: "manual" }), ev("resume", 12), ev("watchdog_end", 5, { update: null, status: "done" })])).toBeNull();
  });
  it("keeps the value lists the same as the learning code (train.py, watchdog.py)", () => {
    expect([...END_REASONS, ...HALT_REASONS, "length_end"].sort()).toEqual(["error", "gate", "length_end", "manual", "pillar2_plateau", "stop_rule"]);
    expect([...WATCHDOG_STATUSES].sort()).toEqual(["deadline_after_crash", "done", "eval_gave_up", "gave_up", "interrupted", "low_memory"]);
    // 学習のコードに書いてある値（読むだけ）：train の why の reason と stop_reason_of の返す値、watchdog の status
    const src = new URL("../../../../python/mjrl/src/mjrl/", import.meta.url);
    const train = readFileSync(new URL("train.py", src), "utf8");
    const fn = train.slice(train.indexOf("def stop_reason_of"), train.indexOf("\n\n\n", train.indexOf("def stop_reason_of")));
    const reasons = new Set([...train.matchAll(/why(?:: dict)? = \{"reason": "(\w+)"/g)].map((m) => m[1]!).concat([...fn.matchAll(/return "(\w+)"/g)].map((m) => m[1]!)));
    expect([...reasons].sort()).toEqual([...END_REASONS, ...HALT_REASONS, "length_end"].sort());
    // length_end の by
    const bys = new Set([...train.matchAll(/"reason": "length_end", "by": "(\w+)"/g)].map((m) => m[1]!));
    expect([...bys].sort()).toEqual(Object.keys(LENGTH_END_BY).sort());
    const wd = readFileSync(new URL("watchdog.py", src), "utf8");
    const statuses = new Set([...wd.matchAll(/status = "(\w+)"/g)].map((m) => m[1]!));
    expect([...statuses].sort()).toEqual([...WATCHDOG_STATUSES].sort());
  });
});

// 本物の run の記録の形（runs/fever2b、12/31 10:13 JST に u800 で止まった ② の、events.jsonl の 2・4・7・30・59〜61 行目と watchdog.jsonl の 13・29・46・47 行目をそのまま写した。
// 読むだけで写した。CURRICULUM_V2 §17.8.22）。再開で消えた stop の行（Q-学習-4）があるので、resume の前に stop がなく、前の回の見張りの終わり（done）が 2 つある
describe("the real record of the fever ② run (runs/fever2b)", () => {
  const EVENTS = [
    String.raw`{"event": "start", "update": 0, "time": 1798490900.7156653, "params": 4880442}`,
    String.raw`{"event": "resume", "update": 10, "from": "runs\\fever2b\\ckpt\\u0000010.pt", "time": 1798493629.5097396}`,
    String.raw`{"event": "resume", "update": 100, "from": "runs\\fever2b\\ckpt\\u0000100.pt", "time": 1798546975.9328341}`,
    String.raw`{"event": "resume", "update": 401, "from": "runs\\fever2b\\ckpt\\u0000401.pt", "time": 1798608625.0277908}`,
    String.raw`{"event": "eval_wait_start", "update": 800, "last_pillar2": 700, "lag": 100, "wait_lag_updates": 100, "gpu_allocated_mb": 433.6, "gpu_reserved_before_mb": 5850.0, "gpu_reserved_after_mb": 608.0, "time": 1798675858.796226}`,
    String.raw`{"event": "eval_wait_end", "update": 800, "last_pillar2": 750, "seconds": 3740.6, "stopped": true, "time": 1798679599.4325335}`,
    String.raw`{"event": "stop", "update": 800, "checkpoint": "runs\\fever2b\\ckpt\\u0000800.pt", "time": 1798679599.5844414, "reason": "pillar2_plateau", "by": "STOP", "stop_text": "pillar 2 plateau at u750: slope upper 0.0088 < eps 0.009823"}`,
  ];
  const WATCHDOG = [
    `{"time": 1798513136.3158746, "at": "2026-12-29 11:58:56", "event": "watchdog_end", "status": "done", "train_restarts": 0, "eval_restarts": 0}`,
    `{"time": 1798608511.5940528, "at": "2026-12-30 14:28:31", "event": "watchdog_end", "status": "done", "train_restarts": 0, "eval_restarts": 0}`,
    `{"time": 1798685583.5970128, "at": "2026-12-31 11:53:03", "event": "exit", "proc": "eval", "code": 0}`,
    `{"time": 1798685583.5970128, "at": "2026-12-31 11:53:03", "event": "watchdog_end", "status": "done", "train_restarts": 0, "eval_restarts": 0}`,
  ];
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  const eventsOf = (watchdog: readonly string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "mj-runend-real-"));
    dirs.push(dir);
    writeFileSync(join(dir, "events.jsonl"), `${EVENTS.join("\n")}\n`);
    if (watchdog.length > 0) writeFileSync(join(dir, "watchdog.jsonl"), `${watchdog.join("\n")}\n`);
    return new RunWatcher(dir, 0, false).poll().flatMap((m) => (m.type === "events" ? m.rows : []));
  };
  it("reads the stop line's reason and by through the server, and says the run ended at u800", () => {
    const rows = eventsOf(WATCHDOG);
    expect(rows.filter((r) => r.event === "stop")).toEqual([{ event: "stop", update: 800, time: 1798679599.5844414, reason: "pillar2_plateau", by: "STOP" }]);
    expect(rows.filter((r) => r.event === "watchdog_end").map((r) => r.time)).toEqual([1798513136.3158746, 1798608511.5940528, 1798685583.5970128]);
    expect(runEnd(rows)).toEqual({ kind: "ended", update: 800 });
    expect(runEndText(runEnd(rows))).toBe("学習は終わりました（更新 800）");
  });
  it("also says it ended before the watchdog has written its end (10:13 to 11:53 JST)", () => {
    expect(runEndText(runEnd(eventsOf(WATCHDOG.slice(0, 2))))).toBe("学習は終わりました（更新 800）");
  });
});
