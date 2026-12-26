// 打ち方の指標で出す指標（設定の behavior_metrics。STREAM_UI §1、オーナー 2026-12-25）：設定の読み方と、行に付ける一覧
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BEHAVIOR_FIELDS, RunWatcher, parseBehaviorMetrics, slimBehavior } from "../server/watch";

const row = () => ({
  update: 50,
  time: 1,
  candidate: "u0000050",
  riichi: { p_riichi: 0.88, by_wait: { "0-2": 0.7, "3-4": 0.85, "5-8": null, "9+": 0.97 }, by_dama_yaku: { yes: 0.93, no: 0.81 } },
  tenpai_max_wait: 0.7,
  pon: { p_pon_yaku_fixed: 0.76, p_pon_no_yaku_fixed: 0.17, after_pon_best_discard: 0.73, yakuless_end_other: null },
  defense: { p_not_genbutsu: 0.2, deal_in_to_riichi: 0.16 },
});

describe("behavior_metrics in the config file", () => {
  it("is optional, takes lists per rules, and names the unknown metrics", () => {
    expect(parseBehaviorMetrics(undefined)).toEqual({ map: null, unknown: [] });
    expect(parseBehaviorMetrics({ "tenhou-sanma": ["riichi"], "fever-sanma": ["riichi", "fever_rate", "fever_new", "x"] })).toEqual({ map: { "tenhou-sanma": ["riichi"], "fever-sanma": ["riichi", "fever_rate", "fever_new", "x"] }, unknown: ["fever_new", "x"] });
    expect(parseBehaviorMetrics({ "tenhou-sanma": [] })).toEqual({ map: { "tenhou-sanma": [] }, unknown: [] });
  });
  it("refuses a wrong shape", () => {
    expect(parseBehaviorMetrics(["riichi"])).toHaveProperty("error");
    expect(parseBehaviorMetrics("riichi")).toHaveProperty("error");
    expect(parseBehaviorMetrics({ "tenhou-sanma": "riichi" })).toEqual({ error: "behavior_metrics.tenhou-sanma must be a list of metric names" });
    expect(parseBehaviorMetrics({ "tenhou-sanma": ["riichi", 1] })).toHaveProperty("error");
  });
});

describe("the fever field of a behavior row (fever-sanma only, 2026-12-26)", () => {
  const fever = {
    riichi_by_dama_han: { no_yaku: { n: 4, p: 0.9 }, one_han: { n: 2, p: null }, two_plus: { n: 0, p: null } },
    riichi_opp_riichi: { opp_riichi: { n: 1, p: 1 }, no_opp_riichi: { n: 5, p: 0.8 } },
    riichi_fever_ready: { fever_ready: { n: 1, p: 1 }, no_fever: { n: 5, p: 0.8 } },
    riichi_fever_x_dama_han: { "fever_ready/no_yaku": { n: 1, p: 1 } },
    riichi_all: { n: 6, p: 0.83 },
    nuki: { "1m": { n: 1, p: 1 }, Fm: { n: 0, p: null }, Bm: { n: 2, p: 0.5 }, N: { n: 3, p: 1 }, all: { n: 6, p: 0.83 } },
    fever_rate: { n: 10, fever_kyokus: 1, p: 0.1, fever_entries: 1 },
    wins_per_fever_kyoku: { n: 1, hora: 2, mean: 2 },
    hora_rate: { n: 30, hora: 6, p: 0.2 },
    deal_in_rate: { n: 30, deal_in: 3, p: 0.1 },
    points_per_hora: { n: 6, mean: 12.5 },
    loss_per_deal_in: { n: 0, mean: null },
  };
  it("reads the values as written (p or mean) and leaves riichi_fever_x_dama_han out", () => {
    expect(slimBehavior({ ...row(), fever })!.fever).toEqual({
      byDamaHan: { noYaku: 0.9, oneHan: null, twoPlus: null },
      oppRiichi: { opp: 1, none: 0.8 },
      feverReady: { ready: 1, none: 0.8 },
      nuki: { "1m": 1, Fm: null, Bm: 0.5, N: 1, all: 0.83 },
      feverRate: 0.1,
      winsPerFeverKyoku: 2,
      horaRate: 0.2,
      dealInRate: 0.1,
      pointsPerHora: 12.5,
      lossPerDealIn: null,
    });
  });
  it("leaves a missing field out (not null), and the row without fever has no fever key", () => {
    const { nuki: _n, fever_rate: _f, ...part } = fever;
    const f = slimBehavior({ ...row(), fever: part })!.fever!;
    expect(f).not.toHaveProperty("nuki");
    expect(f).not.toHaveProperty("feverRate");
    expect(slimBehavior(row())).not.toHaveProperty("fever");
    expect(slimBehavior({ ...row(), fever: null })).not.toHaveProperty("fever");
    // 一覧に付けるのも、欄のあるものだけ
    expect(slimBehavior({ ...row(), fever: part }, ["riichi", "nuki", "fever_rate", "hora_rate", "loss_per_deal_in"])!.show).toEqual(["riichi", "hora_rate", "loss_per_deal_in"]);
  });
});

describe("the metrics to show on a behavior row", () => {
  it("without a list the row is the same as before (no show)", () => {
    const r = slimBehavior(row())!;
    expect(r).not.toHaveProperty("show");
    expect(Object.keys(r)).toEqual(["update", "time", "candidate", "riichi", "tenpaiMaxWait", "pon", "defense"]);
  });
  it("keeps the listed metrics whose field is in the row; a null value still has its field", () => {
    expect(slimBehavior(row(), ["riichi"])!.show).toEqual(["riichi"]);
    // fever の欄がない行（天鳳・雀魂）：フィーバーの指標は欄がないので外れる
    const tenhou = Object.keys(BEHAVIOR_FIELDS).filter((k) => BEHAVIOR_FIELDS[k]![0] !== "fever");
    expect(tenhou).toHaveLength(10);
    expect(slimBehavior(row(), Object.keys(BEHAVIOR_FIELDS))!.show).toEqual(tenhou);
    // yakuless_end_other は null でも欄はある
    expect(slimBehavior(row(), ["yakuless"])!.show).toEqual(["yakuless"]);
    const r = row() as Record<string, unknown>;
    delete (r.defense as Record<string, unknown>).deal_in_to_riichi;
    delete (r.riichi as Record<string, unknown>).by_wait;
    delete r.tenpai_max_wait;
    expect(slimBehavior(r, ["riichi", "riichi_wait", "max_wait", "deal_in_riichi", "not_genbutsu", "nope"])!.show).toEqual(["riichi", "not_genbutsu"]);
    delete r.pon;
    expect(slimBehavior(r, ["pon_fixed", "after_pon"])!.show).toEqual([]);
  });
});

describe("RunWatcher reads the rules of the run from config.json", () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  const make = (config: unknown | null) => {
    const dir = mkdtempSync(join(tmpdir(), "mj-bmetrics-"));
    dirs.push(dir);
    if (config) writeFileSync(join(dir, "config.json"), JSON.stringify(config));
    writeFileSync(join(dir, "behavior.jsonl"), `${JSON.stringify(row())}\n`);
    return dir;
  };
  const rowsOf = (w: RunWatcher) => w.poll().flatMap((m) => (m.type === "behavior" ? m.rows : []));
  const map = { "tenhou-sanma": ["riichi"] };

  it("uses the list of the run's env.rules, and shows everything for other rules or without a list", () => {
    expect(rowsOf(new RunWatcher(make({ name: "a", env: { rules: "tenhou-sanma" } }), 0, false, map))[0]!.show).toEqual(["riichi"]);
    expect(rowsOf(new RunWatcher(make({ name: "b", env: { rules: "tenhou-sanma-v1" } }), 0, false, map))[0]).not.toHaveProperty("show");
    expect(rowsOf(new RunWatcher(make({ name: "c", env: { rules: "tenhou-sanma" } }), 0, false, null))[0]).not.toHaveProperty("show");
    expect(rowsOf(new RunWatcher(make({ name: "d" }), 0, false, map))[0]).not.toHaveProperty("show");
  });
  it("with a list, waits for config.json before reading behavior.jsonl (no row goes out without its list)", () => {
    const dir = make(null);
    const w = new RunWatcher(dir, 0, false, map);
    expect(rowsOf(w)).toEqual([]);
    writeFileSync(join(dir, "config.json"), JSON.stringify({ name: "late", env: { rules: "tenhou-sanma" } }));
    expect(rowsOf(w).map((r) => r.show)).toEqual([["riichi"]]);
  });
});
