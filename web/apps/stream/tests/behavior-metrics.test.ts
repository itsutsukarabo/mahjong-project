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
    expect(parseBehaviorMetrics({ "tenhou-sanma": ["riichi"], "fever-sanma": ["riichi", "fever_rate", "x"] })).toEqual({ map: { "tenhou-sanma": ["riichi"], "fever-sanma": ["riichi", "fever_rate", "x"] }, unknown: ["fever_rate", "x"] });
    expect(parseBehaviorMetrics({ "tenhou-sanma": [] })).toEqual({ map: { "tenhou-sanma": [] }, unknown: [] });
  });
  it("refuses a wrong shape", () => {
    expect(parseBehaviorMetrics(["riichi"])).toHaveProperty("error");
    expect(parseBehaviorMetrics("riichi")).toHaveProperty("error");
    expect(parseBehaviorMetrics({ "tenhou-sanma": "riichi" })).toEqual({ error: "behavior_metrics.tenhou-sanma must be a list of metric names" });
    expect(parseBehaviorMetrics({ "tenhou-sanma": ["riichi", 1] })).toHaveProperty("error");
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
    expect(slimBehavior(row(), Object.keys(BEHAVIOR_FIELDS))!.show).toEqual(Object.keys(BEHAVIOR_FIELDS));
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
