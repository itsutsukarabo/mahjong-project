// 柱の形の評価（CURRICULUM_V2 §17.8）を右の欄に出す（STREAM_UI §3.4、オーナー 2026-12-23）：記録の読み取り（server/watch.ts）と言い方（src/pillars.ts）。
// 行の形は runs/new3 の pillar1.jsonl・pillar2.jsonl（2026-12-23 に読んだ実物）と同じ欄で、値は作り物
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RunWatcher, slimPillar1, slimPillar2, slimPillarMeta } from "../server/watch";
import type { Pillar1Row, Pillar2Row, PillarMeta, ServerMessage } from "../shared/protocol";
import { growthHtml, pillar1Html, pillarHappenings, slopeText, verdict1 } from "../src/pillars";

const P1 = {
  update: 75,
  candidate: "u0000075",
  adopted_before: "u0000050",
  time: 1797912619.7,
  seconds: 490.5,
  walls: 3300,
  wall_base: 50900076,
  mode: "greedy",
  metric: "reward",
  diff: 0.005112,
  ci95: [-0.005767, 0.015992],
  sd_per_wall: 0.3188,
  weaker: false,
  adopted: true,
  weak_streak: 0,
  rollback: null,
  stage_name: "新③",
};
const SLOPE = { points: [50, 100, 150, 200, 250, 300], slope: 0.0101, ci95: [-0.0021, 0.0213], eps: 0.0128, stop: false };
const P2 = {
  update: 300,
  time: 1797913626.4,
  walls: 2000,
  mode: "greedy",
  metric: "reward",
  opponents: {
    new2_u900: { diff: 0.0024, ci95: [-0.0086, 0.0134], sd_per_wall: 0.25, a: -0.009, b: -0.011 },
    rulebot: { diff: 0.0207, ci95: [0.009, 0.0324], sd_per_wall: 0.27, a: 0.0001, b: -0.0206 },
  },
  self_avg: { opponents: ["new2_u900", "new2_u600", "new2_u400", "new2_u225"], diff: 0.0054, ci95: [-0.0013, 0.0122], sd_per_wall: 0.15 },
  slope: SLOPE,
  stage_name: "新③",
};
const short = (n: string) => (/^u\d+$/.test(n) ? `u${Number(n.slice(1))}` : n);
const p1 = (o: Record<string, unknown> = {}) => slimPillar1({ ...P1, ...o })!;
const p2 = (o: Record<string, unknown> = {}) => slimPillar2({ ...P2, ...o })!;
const META: PillarMeta = { span: 200, p3After: 2, eps: 0.0128, points: 6, scoreScale: null };

describe("records of the pillar evaluation (pillar1.jsonl, pillar2.jsonl, pillars/meta.json)", () => {
  it("reads the fields of pillar 1 as written", () => {
    expect(p1()).toEqual({
      update: 75,
      time: 1797912619.7,
      candidate: "u0000075",
      adoptedBefore: "u0000050",
      metric: "reward",
      mode: "greedy",
      walls: 3300,
      diff: 0.005112,
      ci95: [-0.005767, 0.015992],
      adopted: true,
      weakStreak: 0,
      rollbackTo: null,
      p3After: null,
      stage_name: "新③",
    });
    expect(p1({ adopted: false, weak_streak: 2, rollback: { to_update: 50, ckpt: "x", at_eval: 100, time: 1 } }).rollbackTo).toBe(50);
    expect(slimPillar1({ candidate: "u1" })).toBeNull();
  });

  it("reads pillar 2: the average of the past selves, RuleBot, and the slope only once it is written", () => {
    const r = p2();
    expect(r.selfAvg).toEqual({ diff: 0.0054, ci95: [-0.0013, 0.0122], opponents: ["new2_u900", "new2_u600", "new2_u400", "new2_u225"] });
    expect(r.rulebot).toEqual({ diff: 0.0207, ci95: [0.009, 0.0324] });
    expect(r.slope).toEqual({ ...SLOPE, span: null });
    expect(p2({ slope: undefined }).slope).toBeNull();
    expect(p2({ slope: { ...SLOPE, span: 200 } }).slope?.span).toBe(200);
  });

  it("meta.json fills span, p3_after and eps; the number of points comes from meta or config.json", () => {
    expect(slimPillarMeta({ span: 200, p3_after: 2, eps: 0.0128 }, { eval: { p2_points: 6 } })).toEqual(META);
    expect(slimPillarMeta(null, { eval: { p2_points: 6 } })).toEqual({ span: null, p3After: null, eps: null, points: 6, scoreScale: null });
    expect(slimPillarMeta(null, null)).toBeNull();
    // score_scale は config.json の reward.score_scale から（決め打ちにしない。0 以下・数でないものは読めない扱い）
    expect(slimPillarMeta(null, { reward: { score_scale: 20 } })?.scoreScale).toBe(20);
    expect(slimPillarMeta(null, { reward: { score_scale: 10000 } })?.scoreScale).toBe(10000);
    expect(slimPillarMeta(null, { reward: { score_scale: 0 } })).toBeNull();
    expect(slimPillarMeta(null, { reward: { score_scale: "20" } })).toBeNull();
  });
});

describe("the latest evaluation (pillar 1)", () => {
  const html = (r: Pillar1Row, m: PillarMeta | null = META) => pillar1Html(r, m, short, "14:05").replace(/<[^>]+>/g, "");
  it("the three ways to say the result", () => {
    expect(html(p1())).toBe("最新の評価（採用の比べ・最大確率・3,300 牌山）14:05u75 と前の採用 u50 の報酬の差 +0.005［−0.006, +0.016］ → 採用した");
    expect(verdict1(p1({ adopted: false, weak_streak: 1 }), META)).toBe("採用しなかった（続けて 1 回目。2 回続くと後戻り）");
    expect(verdict1(p1({ adopted: false, weak_streak: 2, rollback: { to_update: 50 } }), META)).toBe("採用しなかった・u50 に戻す");
  });
  it("the row's p3_after wins over meta; with neither, the words are left out", () => {
    expect(verdict1(p1({ adopted: false, weak_streak: 1, p3_after: 3 }), META)).toBe("採用しなかった（続けて 1 回目。3 回続くと後戻り）");
    expect(verdict1(p1({ adopted: false, weak_streak: 1 }), null)).toBe("採用しなかった（続けて 1 回目）");
    expect(verdict1(p1({ adopted: false, weak_streak: null }), null)).toBe("採用しなかった");
  });
  it("only says 報酬 for the reward measures (no rule names)", () => {
    for (const m of ["reward", "reward_1b", "fever_reward"]) expect(html(p1({ metric: m }))).toContain("の報酬の差");
  });
  it("fever_score (point difference after the rake ÷ score_scale) is shown in points: the written value times score_scale of config.json, never the English name", () => {
    const row = p1({ metric: "fever_score", diff: 0.0513, ci95: [0.0369, 0.0657] });
    const at = (scale: number | null) => pillar1Html(row, { ...META, scoreScale: scale }, short, "14:05").replace(/<[^>]+>/g, "");
    expect(at(20)).toContain("u75 と前の採用 u50 の点の差 +1.03 点［+0.74, +1.31］ → 採用した");
    // 決め打ちでなく config の score_scale を掛ける（フィーバーの① は 10000）
    expect(at(10)).toContain("の点の差 +0.51 点［+0.37, +0.66］");
    expect(at(10000)).toContain("の点の差 +513.00 点");
    expect(at(20)).not.toContain("fever_score");
    expect(at(20)).not.toContain("点を 1");
    // score_scale が読めないときは記録の名前のまま（サーバーが知らせを出す）
    expect(at(null)).toContain("のfever_scoreの差 +0.051［+0.037, +0.066］");
    // 報酬の行は前と同じ（score_scale があっても掛けない）
    expect(pillar1Html(p1(), { ...META, scoreScale: 20 }, short, "14:05").replace(/<[^>]+>/g, "")).toBe("最新の評価（採用の比べ・最大確率・3,300 牌山）14:05u75 と前の採用 u50 の報酬の差 +0.005［−0.006, +0.016］ → 採用した");
  });
});

describe("the growth watch page (pillar 2)", () => {
  it("before the points are complete: the number needed (meta or config) and how many there are", () => {
    expect(slopeText(p2({ slope: undefined }), 1, META)).toBe("傾きは 6 点そろってから（今 1 点）");
    expect(slopeText(p2({ slope: undefined }), 3, null)).toBe("傾きは点がそろってから（今 3 点）");
  });
  it("after: slope, per how many updates, interval, ε from the row, and still growing / stopped", () => {
    const t = (r: Pillar2Row, m: PillarMeta | null) => slopeText(r, 6, m).replace(/<[^>]+>/g, "");
    expect(t(p2(), META)).toBe("直近 6 点の傾き +0.010（200 更新あたり）［−0.002, +0.021］・ε 0.0128 → まだ伸びている");
    expect(t(p2({ slope: { ...SLOPE, stop: true } }), META)).toContain("→ 伸びが止まった");
    // 行の eps を出す（meta の値と違っても行のまま）
    expect(t(p2({ slope: { ...SLOPE, eps: 0.0133 } }), META)).toContain("ε 0.0133");
    // span も eps もどこにもなければ、その言葉を出さない
    expect(t(p2({ slope: { ...SLOPE, eps: undefined } }), null)).toBe("直近 6 点の傾き +0.010［−0.002, +0.021］ → まだ伸びている");
  });
  it("the two lines: the average of the past selves (with their count) and RuleBot", () => {
    const h = growthHtml([p2({ update: 250 }), p2()], META, 60);
    expect(h).toContain("過去の自分 4 つの平均との差");
    expect(h).toContain("RuleBot との差");
    expect(h).toContain("+0.005");
    expect(h).toContain("+0.021");
    expect(h).toContain('data-part="growth-slope"');
    expect(growthHtml([], META, 60)).toContain("まだありません");
  });
  it("fever_score on the growth page is in points too (values, the change, intervals, slope and ε times score_scale); reward rows are as before", () => {
    const f = (o: Record<string, unknown> = {}) => p2({ metric: "fever_score", ...o });
    const plain = (x: string) => x.replace(/<[^>]+>/g, "");
    const h = plain(growthHtml([f({ update: 250 }), f()], { ...META, scoreScale: 20 }, 60));
    // 過去の自分の平均 0.0054［−0.0013, +0.0122］、RuleBot 0.0207［0.009, 0.0324］、傾き 0.0101［−0.0021, 0.0213］、ε 0.0128 を 20 倍
    expect(h).toContain("+0.11 点");
    expect(h).toContain("［−0.03, +0.24］");
    expect(h).toContain("+0.41 点");
    expect(h).toContain("［+0.18, +0.65］");
    expect(h).toContain("直近 6 点の傾き +0.20 点（200 更新あたり）［−0.04, +0.43］・ε 0.26 点 → まだ伸びている");
    expect(h).not.toContain("fever_score");
    // 同じ値の行どうしなので前回からの差は「→」（点の単位）
    expect(h).toContain("→");
    // 読めないときは記録のまま、報酬の行は前と同じ
    expect(plain(growthHtml([f()], META, 60))).toContain("+0.005");
    expect(plain(growthHtml([p2()], { ...META, scoreScale: 20 }, 60))).toContain("+0.021");
    expect(plain(growthHtml([p2()], { ...META, scoreScale: 20 }, 60))).toContain("・ε 0.0128 →");
    expect(plain(growthHtml([p2()], { ...META, scoreScale: 20 }, 60))).not.toMatch(/[0-9]\.[0-9]+ 点/);
  });
});

describe("training events of the pillar stages", () => {
  it("adopted / not adopted from pillar 1, stopped growing from pillar 2", () => {
    const h = pillarHappenings([p1(), p1({ update: 100, candidate: "u0000100", adopted: false, time: 1797913000 })], [p2(), p2({ update: 350, slope: { ...SLOPE, stop: true }, time: 1797914000 })], short);
    expect(h.map((x) => x.text)).toEqual(["採用した（u75）", "採用しなかった（u100）", "伸びが止まって段を終えた（u350）"]);
  });
});

describe("RunWatcher with pillar records", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mj-stream-pillars-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("sends pillar1, pillar2 and the meta (meta.json, else config.json's p2_points), also in the snapshot", () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ name: "new3", eval: { p2_points: 6 } }));
    writeFileSync(join(dir, "pillar1.jsonl"), `${JSON.stringify(P1)}\n`);
    writeFileSync(join(dir, "pillar2.jsonl"), `${JSON.stringify({ ...P2, slope: undefined })}\n`);
    const w = new RunWatcher(dir);
    const first = w.poll();
    const of = (ms: ServerMessage[], t: string) => ms.find((m) => m.type === t) as Extract<ServerMessage, { type: "pillar1" | "pillar2" | "pillarMeta" }> | undefined;
    expect((of(first, "pillar1") as { rows: Pillar1Row[] }).rows.map((r) => r.update)).toEqual([75]);
    expect((of(first, "pillar2") as { rows: Pillar2Row[] }).rows[0]!.slope).toBeNull();
    expect((of(first, "pillarMeta") as { meta: PillarMeta }).meta).toEqual({ span: null, p3After: null, eps: null, points: 6, scoreScale: null });
    // 学習が meta.json を書いたら読み直して送る
    mkdirSync(join(dir, "pillars"));
    writeFileSync(join(dir, "pillars", "meta.json"), JSON.stringify({ span: 200, p3_after: 2, eps: 0.0128 }));
    expect((of(w.poll(), "pillarMeta") as { meta: PillarMeta }).meta).toEqual(META);
    expect(of(w.poll(), "pillarMeta")).toBeUndefined();
    const snap = w.snapshot();
    expect((of(snap, "pillarMeta") as { meta: PillarMeta }).meta).toEqual(META);
    expect((of(snap, "pillar1") as { rows: Pillar1Row[] }).rows).toHaveLength(1);
  });

  it("a run of the gate form (no pillar files) sends no pillar rows and no meta", () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ name: "new2" }));
    writeFileSync(join(dir, "eval.jsonl"), "");
    const w = new RunWatcher(dir);
    expect(w.poll().filter((m) => m.type.startsWith("pillar"))).toEqual([]);
  });

  it("the rollback event keeps where it went back to", () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ name: "new3" }));
    writeFileSync(join(dir, "events.jsonl"), `${JSON.stringify({ event: "rollback", update: 101, to_update: 50, ckpt: "runs/x.pt", at_eval: 100, time: 5 })}\n${JSON.stringify({ event: "stop", update: 120, checkpoint: "x", time: 6 })}\n`);
    const w = new RunWatcher(dir);
    const ev = w.poll().find((m) => m.type === "events") as { rows: unknown[] };
    expect(ev.rows).toEqual([
      { event: "rollback", update: 101, time: 5, to_update: 50 },
      { event: "stop", update: 120, time: 6 },
    ]);
  });
});
