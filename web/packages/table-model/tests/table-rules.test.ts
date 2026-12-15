// 卓の見せ方をルールから決める所（src/table-rules.ts）：抜きの言葉・置き場（nukiMany）と、牌の絵・出どころ（feverTiles）は別の問い
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type LogRules, logRules, tableKind } from "../src/table-rules";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const log = (...p: string[]) => logRules(readFileSync(join(root, ...p), "utf8"));
const FIXTURES = ["web", "apps", "replay", "public", "fixtures"];
/** 天鳳三麻の牌譜のルールに、キーを足す・替える */
const base = log(...FIXTURES, "rulebot.mjlog.jsonl")!;
const withKeys = (more: LogRules): LogRules => {
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(more)) out[k] = { ...out[k], ...v };
  return out;
};
const NORTH = { nukiMany: false, feverTiles: false };

describe("tableKind", () => {
  it("today's games: tenhou sanma, and the same rules with every fever key at its default value", () => {
    expect(tableKind(base)).toEqual(NORTH);
    expect(
      tableKind(withKeys({
        kita: { tiles: ["N"] },
        tiles: { red_sevens: { m: 0, p: 0, s: 0 }, rainbow_sevens: { m: 0, p: 0, s: 0 }, pocchi: 0 },
        fever: { trigger_sevens: 0, trigger_nuki: [] },
        alice: { enabled: false },
      })),
    ).toEqual(NORTH);
  });

  it("alice only: the log is v0.7, but the words, the place and the tile art stay as they are", () => {
    expect(tableKind(withKeys({ alice: { enabled: true } }))).toEqual(NORTH);
  });

  it("a fever trigger only: nothing on the table looks different either", () => {
    expect(tableKind(withKeys({ fever: { trigger_sevens: 3 } }))).toEqual(NORTH);
  });

  it("rainbow 7 only (or red 7, or pocchi): the art changes, the words of the north do not", () => {
    for (const tiles of [{ rainbow_sevens: { m: 0, p: 1, s: 0 } }, { red_sevens: { m: 0, p: 0, s: 3 } }, { pocchi: 1 }]) {
      expect(tableKind(withKeys({ tiles })), JSON.stringify(tiles)).toEqual({ nukiMany: false, feverTiles: true });
    }
  });

  it("1m is pulled with ordinary tiles: the words and the place change, the art does not", () => {
    expect(tableKind(withKeys({ kita: { tiles: ["N", "1m"] } }))).toEqual({ nukiMany: true, feverTiles: false });
  });

  it("the whole of fever sanma (the sample logs of LOG_FORMAT): both", () => {
    for (const f of ["fever_full", "fever_seat1", "fever_public"]) {
      expect(tableKind(log("docs", "spec", "samples", `${f}.jsonl`)), f).toEqual({ nukiMany: true, feverTiles: true });
    }
  });

  it("an old log without these keys, or no rules at all", () => {
    const old = structuredClone(base);
    for (const k of ["fever", "alice", "pocchi", "rake"]) delete old[k];
    for (const k of ["red_sevens", "rainbow_sevens", "pocchi"]) delete old.tiles![k];
    delete old.kita!.tiles;
    for (const r of [old, {}, null, undefined]) expect(tableKind(r)).toEqual(NORTH);
  });

  it("every log the replay screen ships with (tenhou, mahjong soul, four players) is as today", () => {
    const logs = readdirSync(join(root, ...FIXTURES)).filter((f) => f.endsWith(".mjlog.jsonl"));
    expect(logs.length).toBeGreaterThan(5);
    for (const f of logs) {
      const rules = log(...FIXTURES, f);
      expect(rules, f).not.toBeNull();
      expect(tableKind(rules), f).toEqual(NORTH);
    }
  });
});

describe("logRules", () => {
  it("text that does not start with game_start has no rules", () => {
    for (const t of ["", "x", "null", '{"type":"tsumo"}\n', '{"type":"game_start"}']) expect(logRules(t)).toBeNull();
  });
});
