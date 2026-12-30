import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HORA_NET_BY_STAGE, horaNet, JsonlTail, RunWatcher, slimBehavior, slimEval, slimLineage, slimStage3, slimStats } from "../server/watch";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mj-stream-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("JsonlTail", () => {
  it("waits for a line cut in the middle and skips broken lines without throwing", () => {
    const p = join(dir, "a.jsonl");
    writeFileSync(p, '{"update": 1}\n{"update": 2, "x":');
    const t = new JsonlTail(p);
    expect(t.poll().rows).toEqual([{ update: 1 }]);
    expect(t.pending).toBe(true);
    appendFileSync(p, ' 3}\nnot json\n[1,2]\n{"update": 3}\n');
    expect(t.poll().rows).toEqual([{ update: 2, x: 3 }, { update: 3 }]);
    expect(t.skipped).toBe(2);
    expect(t.poll().rows).toEqual([]);
  });

  it("keeps a multi-byte character split across two reads", () => {
    const p = join(dir, "b.jsonl");
    const bytes = Buffer.from('{"stage": "段"}\n', "utf8");
    writeFileSync(p, bytes.subarray(0, 12));
    const t = new JsonlTail(p);
    expect(t.poll().rows).toEqual([]);
    appendFileSync(p, bytes.subarray(12));
    expect(t.poll().rows).toEqual([{ stage: "段" }]);
  });

  it("reads again from the start when the file shrinks (resume truncated it)", () => {
    const p = join(dir, "c.jsonl");
    writeFileSync(p, '{"update": 1}\n{"update": 2}\n{"update": 3}\n');
    const t = new JsonlTail(p);
    t.poll();
    writeFileSync(p, '{"update": 1}\n');
    expect(t.poll()).toEqual({ reset: true, rows: [{ update: 1 }] });
  });

  it("reads again from the start when the file is rewritten larger (not appended)", () => {
    const p = join(dir, "d.jsonl");
    writeFileSync(p, '{"update": 1}\n{"update": 2, "ti');
    const t = new JsonlTail(p);
    expect(t.poll().rows).toEqual([{ update: 1 }]);
    writeFileSync(p, '{"update": 10}\n{"update": 20}\n{"update": 30}\n');
    expect(t.poll()).toEqual({ reset: true, rows: [{ update: 10 }, { update: 20 }, { update: 30 }] });
  });

  it("is quiet while the file does not exist", () => {
    const t = new JsonlTail(join(dir, "none.jsonl"));
    expect(t.poll()).toEqual({ reset: false, rows: [] });
  });
});

describe("slimming", () => {
  it("keeps only the numbers the screen needs", () => {
    const s = slimStats({ update: 5, elapsed: 60, stage: "1a", totals: { kyokus: 10 }, throughput: { kyokus_per_s: 2.5 }, play: { latest: { hora_rate: 0.2 } }, train: { loss: 1 } });
    expect(s).toEqual({ update: 5, time: null, elapsed: 60, stage: "1a", kyokus: 10, kyokus_per_s: 2.5, play: { hora_rate: 0.2, deal_in_rate: null, riichi_rate: null, call_rate: null, avg_hora_points: null } });
    expect(slimStats({ nothing: true })).toBeNull();
  });
  it("hora_net (和了局の収支): terminal_by_outcome.hora.mean × config.json's reward.score_scale, only for the stages in the table, none for a row without wins", () => {
    // 見本：runs/fever2b の stats.jsonl の行の欄（2026-12-30 に読んだ値。score_scale 20）
    const row = (mean: number, n: number) => ({ update: 7, stage: "f2", reward: { terminal_by_outcome: { hora: { mean, n }, deal_in: { mean: -1.34, n: 632 }, other: { mean: -0.39, n: 1364 } } }, play: { latest: { avg_hora_points: 22.6 } } });
    const f2 = { reward: { stage: "f2", score_scale: 20 } };
    expect(slimStats(row(1.321236559139785, 930), f2)!.play.hora_net).toBeCloseTo(26.4247, 3);
    // score_scale は config.json から読む（決め打ちにしない）
    expect(slimStats(row(1.5, 10), { reward: { stage: "f2", score_scale: 8 } })!.play.hora_net).toBe(12);
    // その更新で和了がなかった行は値なし（0 にしない）。欄はある
    const none = slimStats(row(0, 0), f2)!;
    expect("hora_net" in none.play).toBe(true);
    expect(none.play.hora_net).toBeNull();
    // 出す段は表で 1 か所：f2 だけ。ほかの段・表にない段・段の書いていない config では欄ごとない
    expect(Object.entries(HORA_NET_BY_STAGE).filter(([, v]) => v).map(([k]) => k)).toEqual(["f2"]);
    for (const stage of ["f1", "1a", "1b", "2", "3", "f9", null]) {
      const s = slimStats(row(1.3, 930), { reward: { stage, score_scale: 20 } })!;
      expect("hora_net" in s.play, String(stage)).toBe(false);
    }
    expect("hora_net" in slimStats(row(1.3, 930))!.play).toBe(false);
    // score_scale が読めない・0 以下なら出さない（点の意味にできない）
    expect(horaNet(row(1.3, 930), { reward: { stage: "f2" } })).toEqual({});
    expect(horaNet(row(1.3, 930), { reward: { stage: "f2", score_scale: 0 } })).toEqual({});
  });
  it("reads eval results per mode with RuleBot and the best model", () => {
    const vs = (a: number, b: number) => ({ metrics: { hora_rate: { a, b, diff: a - b, ci95: [0, 0.1] } }, counts: { a: { hora: 2, hora_points: 16000 }, b: { hora: 1, hora_points: 8000 } } });
    const e = slimEval({ update: 25, candidate: "u0000025", mode: "sample", best_before: "u0000000", became_best: true, results: { rulebot: vs(0.2, 0.4), u0000000: vs(0.2, 0.1) }, results_by_mode: { greedy: { rulebot: vs(0.25, 0.4) } } })!;
    expect(e.by_mode.sample?.rulebot?.a.hora_rate).toBe(0.2);
    expect(e.by_mode.sample?.rulebot?.a.avg_hora_points).toBe(8000);
    expect(e.by_mode.sample?.best?.diff.hora_rate?.ci95).toEqual([0, 0.1]);
    expect(e.by_mode.greedy?.rulebot?.a.hora_rate).toBe(0.25);
  });
});

describe("RunWatcher samples", () => {
  const log = (end: boolean) => `{"type":"game_start"}\n${end ? '{"type":"game_end"}\n' : ""}`;
  it("lists a log only after it ends with game_end, has annotations and stopped growing", () => {
    const d = join(dir, "samples", "u0000050");
    mkdirSync(d, { recursive: true });
    const w = new RunWatcher(dir);
    writeFileSync(join(d, "g-1.greedy.mjlog.jsonl"), log(false));
    w.poll();
    w.poll();
    expect(w.sampleList()).toEqual([]);
    appendFileSync(join(d, "g-1.greedy.mjlog.jsonl"), '{"type":"game_end"}\n');
    w.poll();
    expect(w.sampleList()).toEqual([]); // 注釈がまだない
    writeFileSync(join(d, "g-1.greedy.annot.jsonl"), '{"a":1}\n');
    w.poll(); // 大きさを覚える
    expect(w.sampleList()).toEqual([]);
    const msgs = w.poll(); // 変わっていない → 書き終わった
    expect(msgs.some((m) => m.type === "samples")).toBe(true);
    expect(w.sampleList().map((s) => [s.id, s.update, s.mode])).toEqual([["u0000050/g-1.greedy", 50, "greedy"]]);
    expect(w.readSample("u0000050/g-1.greedy", "log")).toContain("game_end");
    expect(w.readSample("../config", "log")).toBeNull();
  });
});

describe("behavior and lineage", () => {
  it("reads behavior.jsonl rows (RL_TRAINING 14.1) and keeps null as no decision", () => {
    const b = slimBehavior({
      update: 100, candidate: "u0000100", time: 5,
      riichi: { p_riichi: 0.93, by_wait: { "0-2": 0.87, "3-4": 0.94, "5-8": 0.95, "9+": null }, by_dama_yaku: { yes: 0.92, no: 0.94 } },
      tenpai_max_wait: 0.51,
      pon: { p_pon_yaku_fixed: 0.72, p_pon_no_yaku_fixed: 0.18, after_pon_best_discard: 0.74, yakuless_end_other: 0.35 },
      defense: { p_not_genbutsu: 0.67, deal_in_to_riichi: 0.21 },
    })!;
    expect(b.riichi.p).toBe(0.93);
    expect(b.riichi.byWait).toEqual({ "0-2": 0.87, "3-4": 0.94, "5-8": 0.95, "9+": null });
    expect(b.pon).toEqual({ yakuFixed: 0.72, noYakuFixed: 0.18, afterPonBest: 0.74, yakulessEnd: 0.35 });
    expect(b.defense).toEqual({ notGenbutsu: 0.67, dealInToRiichi: 0.21 });
    expect(slimBehavior({ update: 1 })!.tenpaiMaxWait).toBeNull();
    expect(slimBehavior({})).toBeNull();
  });
  it("reads stage_name and the gate of the new stages (CURRICULUM_V2 9.4), and leaves old rows as they were", () => {
    const gate = { kind: "vs_past_best", metric: "hora_rate", best: "u0000025", diff: 0.019, ci95: [0.004, 0.034], won: true };
    const e = slimEval({ update: 50, candidate: "u0000050", best_before: "u0000025", became_best: true, gate, stage_name: "新①", results: {} })!;
    expect(e.gate).toEqual({ metric: "hora_rate", best: "u0000025", diff: 0.019, ci95: [0.004, 0.034], won: true });
    expect(e.stage_name).toBe("新①");
    // 段の始め：前の最良がなく、diff・ci95 は null で won は真
    expect(slimEval({ update: 0, candidate: "u0000000", gate: { ...gate, best: null, diff: null, ci95: null, won: true }, results: {} })!.gate).toEqual({ metric: "hora_rate", best: null, diff: null, ci95: null, won: true });
    // 形の違う gate は付けない（今までの行として見せる）。旧の行には gate・stage_name の欄がない
    expect(slimEval({ update: 1, candidate: "u1", gate: { kind: "other", won: true }, results: {} })!.gate).toBeUndefined();
    const old = slimEval({ update: 1, candidate: "u1", became_best: false, results: {} })!;
    expect("gate" in old || "stage_name" in old).toBe(false);
    expect(slimStats({ update: 5, stage: "1a", stage_name: "新①" })!.stage_name).toBe("新①");
    expect("stage_name" in slimStats({ update: 5, stage: "1a", stage_name: "" })!).toBe(false);
  });
  it("keeps the other eval opponents (③'s starting point) by their jsonl name", () => {
    const vs = (d: number) => ({ metrics: { avg_rank: { a: 1.9, b: 2.1, diff: d, ci95: [-0.175, -0.107] } } });
    const e = slimEval({ update: 400, candidate: "u0000400", mode: "greedy", best_before: "u0000300", results: { u0000300: vs(0.01), rulebot: vs(-0.1), "s3_init/s2d_u1087": vs(-0.14) } })!;
    const r = e.by_mode.greedy!;
    expect(r.rulebot?.diff.avg_rank?.diff).toBe(-0.1);
    expect(r.best?.diff.avg_rank?.diff).toBe(0.01);
    expect(Object.keys(r.others ?? {})).toEqual(["s3_init/s2d_u1087"]);
    expect(r.others?.["s3_init/s2d_u1087"]?.diff.avg_rank?.ci95).toEqual([-0.175, -0.107]);
    expect(slimEval({ update: 1, candidate: "u1", results: { rulebot: vs(0) } })!.by_mode.sample!.others).toBeUndefined();
  });
  it("reads stage3_watch.jsonl rows (STAGE3_PLAN 6.4) as written, null where missing", () => {
    const s = slimStage3({
      update: 400, candidate: "u0000400", time: 9,
      kita_first: { n: 1320, p_kita_mean: 0.1696, share_argmax_kita: 0.172 },
      yardsticks: {
        items: [
          { key: "oorasu_first_riichi", n: 151, share: 0.7616 },
          { key: "honor_triplet_pon", n: 237, chosen: 140, share: 0.5907, split: { pon: { chosen: 140, share: 0.5907, p_mean: 0.56 }, daiminkan: { chosen: 27, share: 0.1139, p_mean: 0.11 }, pass: { chosen: 70, share: 0.2954, p_mean: 0.33 } } },
        ],
      },
      rank: { last_retrain: { version: 15, val_brier: 0.6925, rule_brier: 1.1988, val_accuracy: 0.4048, rule_accuracy: 0.4006 } },
    })!;
    expect(s).toEqual({
      update: 400, time: 9, candidate: "u0000400",
      rank: { brier: 0.6925, ruleBrier: 1.1988, accuracy: 0.4048, ruleAccuracy: 0.4006, version: 15 },
      kita: { p: 0.1696, argmax: 0.172 },
      honorTriplet: { n: 237, pon: 0.5907, daiminkan: 0.1139, pass: 0.2954 },
    });
    // 内訳のない古い記録・物差しのない記録は null（0 にしない）。場面がなかった評価は数が 0 で割合が null
    const triplet = (item: object) => slimStage3({ update: 1, yardsticks: { items: [{ key: "honor_triplet_pon", ...item }] } })!.honorTriplet;
    expect(triplet({ n: 237, chosen: 140, share: 0.5907 })).toBeNull();
    expect(slimStage3({ update: 1 })!.honorTriplet).toBeNull();
    const none = { chosen: 0, share: null, p_mean: null };
    expect(triplet({ n: 0, share: null, split: { pon: none, daiminkan: none, pass: none } })).toEqual({ n: 0, pon: null, daiminkan: null, pass: null });
    // u0 の行は着順の予測がまだ（rank: null）
    expect(slimStage3({ update: 0, rank: null, kita_first: { p_kita_mean: 0.136 } })!.rank.brier).toBeNull();
    expect(slimStage3({})).toBeNull();
  });
  it("reads rating_lineage.jsonl rows (RL_TRAINING 12.1)", () => {
    const l = slimLineage({ update: 100, mode: "sample", runs: ["s1a2", "s1b"], links: { "s1b/u0000000": "s1a2/u0000175" }, ratings: { rulebot: 1000, "s1b/u0000100": 1003.2 }, by_mode: { greedy: { rulebot: 1000 } } })!;
    expect(l.runs).toEqual(["s1a2", "s1b"]);
    expect(l.links).toEqual({ "s1b/u0000000": "s1a2/u0000175" });
    expect(l.by_mode.sample).toEqual({ rulebot: 1000, "s1b/u0000100": 1003.2 });
    expect(l.by_mode.greedy).toEqual({ rulebot: 1000 });
  });
});

describe("RunWatcher events and the watchdog end (STREAM_UI §3.4)", () => {
  it("sends the stop reason and the watchdog_end status, and nothing else of watchdog.jsonl", () => {
    const w = new RunWatcher(dir);
    writeFileSync(join(dir, "events.jsonl"), `${JSON.stringify({ event: "start", update: 0, time: 1 })}\n${JSON.stringify({ event: "stop", update: 9, checkpoint: "c:/x.pt", time: 5, reason: "length_end", by: "max_updates" })}\n`);
    writeFileSync(join(dir, "watchdog.jsonl"), `${JSON.stringify({ event: "train_finished", time: 6 })}\n${JSON.stringify({ event: "watchdog_end", status: "done", time: 7, train_restarts: 0 })}\n`);
    const ev = w.poll().filter((m) => m.type === "events");
    const rows = ev.flatMap((m) => (m.type === "events" ? m.rows : []));
    expect(rows).toEqual([
      { event: "start", update: 0, time: 1 },
      { event: "stop", update: 9, time: 5, reason: "length_end", by: "max_updates" },
      { event: "watchdog_end", update: null, time: 7, status: "done" },
    ]);
    // 後から来た行だけを送り、つなぎ直した時（snapshot）は両方のファイルの行を全部
    appendFileSync(join(dir, "events.jsonl"), `${JSON.stringify({ event: "resume", update: 9, time: 8 })}\n`);
    const more = w.poll().flatMap((m) => (m.type === "events" ? m.rows : []));
    expect(more).toEqual([{ event: "resume", update: 9, time: 8 }]);
    const snap = w.snapshot().flatMap((m) => (m.type === "events" ? m.rows : []));
    expect(snap.map((e) => e.event)).toEqual(["start", "stop", "resume", "watchdog_end"]);
  });
});
