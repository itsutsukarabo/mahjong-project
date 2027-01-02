// 卓の見せ方をルールから決める所（src/table-rules.ts）：抜きの言葉・置き場（nukiMany）と、牌の絵・出どころ（feverTiles）と、抜きドラの有無（nukiDora）と、祝儀の有無（chips）は別の問い
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type LogRules, chipsEnabled, logRules, nukiCells, tableKind, tileSetOf } from "../src/table-rules";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
// 見本の牌譜を全部（25 本）読むテストの上限。止まった時の打ち切りだけ。速さは確かめない（オーナー 2026-12-30。GAME_UI の「経過時間で良し悪しを決めない。長さの上限は、止まったときの打ち切りだけに使う」と同じ）
const STOP_MS = 60_000;
const log = (...p: string[]) => logRules(readFileSync(join(root, ...p), "utf8"));
const FIXTURES = ["web", "apps", "replay", "public", "fixtures"];
/** 天鳳三麻の牌譜のルールに、キーを足す・替える */
const base = log(...FIXTURES, "rulebot.mjlog.jsonl")!;
const withKeys = (more: LogRules): LogRules => {
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(more)) out[k] = { ...out[k], ...v };
  return out;
};
const NORTH = { nukiMany: false, feverTiles: false, nukiDora: true, chips: false };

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
      expect(tableKind(withKeys({ tiles })), JSON.stringify(tiles)).toEqual({ ...NORTH, feverTiles: true });
    }
  });

  it("1m is pulled with ordinary tiles: the words and the place change, the art does not", () => {
    expect(tableKind(withKeys({ kita: { tiles: ["N", "1m"] } }))).toEqual({ ...NORTH, nukiMany: true });
  });

  it("the whole of fever sanma (the sample logs of LOG_FORMAT): both", () => {
    for (const f of ["fever_full", "fever_seat1", "fever_public"]) {
      expect(tableKind(log("docs", "spec", "samples", `${f}.jsonl`)), f).toEqual({ ...NORTH, nukiMany: true, feverTiles: true });
    }
  });

  it("an old log without these keys, or no rules at all", () => {
    const old = structuredClone(base);
    for (const k of ["fever", "alice", "pocchi", "rake"]) delete old[k];
    for (const k of ["red_sevens", "rainbow_sevens", "pocchi"]) delete old.tiles![k];
    delete old.kita!.tiles;
    for (const r of [old, {}, null, undefined]) expect(tableKind(r)).toEqual(NORTH);
  });

  it("nukiDora reads kita.mode only: none for tenhou yonma, nukidora for tenhou sanma and fever sanma, and a missing key reads as today's sanma", () => {
    expect(tableKind(withKeys({ kita: { mode: "none" } })).nukiDora).toBe(false);
    expect(tableKind(withKeys({ kita: { mode: "nukidora" } })).nukiDora).toBe(true);
    const noMode = structuredClone(base);
    delete noMode.kita!.mode;
    expect(tableKind(noMode)).toEqual(NORTH);
    // 抜きドラの有無は、ほかの 2 つの問いを変えない
    expect(tableKind(withKeys({ kita: { mode: "none" } }))).toEqual({ ...NORTH, nukiDora: false });
    // 天鳳四麻の牌譜（配信の S-1 の 6 つ・牌譜再生の見本）は none
    for (const f of ["rulebot-double-ron-21", "rulebot-west-1"]) expect(tableKind(log("web", "apps", "stream", "tests", "logs", "tenhou-yonma", `${f}.mjlog.jsonl`)), f).toEqual({ ...NORTH, nukiDora: false });
  });

  it("chips reads chips.enabled only: true only when the key is true; a missing key, false and any other value read as no chips", () => {
    expect(tableKind(withKeys({ chips: { enabled: true } }))).toEqual({ ...NORTH, chips: true });
    expect(tableKind(withKeys({ chips: { enabled: false } }))).toEqual(NORTH);
    const noKey = structuredClone(base);
    delete noKey.chips;
    expect(tableKind(noKey)).toEqual(NORTH);
    for (const v of [1, "true", null]) expect(chipsEnabled(withKeys({ chips: { enabled: v } })), String(v)).toBe(false);
    for (const r of [{}, null, undefined]) expect(chipsEnabled(r)).toBe(false);
    // 祝儀は、ほかの 3 つの問いを変えない（フィーバー三麻の見本の牌譜に祝儀を足しても、抜き・牌の絵・抜きドラは同じ）
    const fever = log("docs", "spec", "samples", "fever_full.jsonl")!;
    expect(tableKind({ ...fever, chips: { ...fever.chips, enabled: true } })).toEqual({ ...tableKind(fever), chips: true });
    // 祝儀ありの見本（エンジンの自己対戦、crates/mj-log/tests/f19_chips_view.rs）は true。天鳳四麻のほうは抜きドラなし
    const chipsLog = (f: string) => log("web", "apps", "stream", "tests", "logs", "chips", `${f}.mjlog.jsonl`);
    expect(tableKind(chipsLog("tenhou-sanma-chips-1"))).toEqual({ ...NORTH, chips: true });
    expect(tableKind(chipsLog("tenhou-yonma-chips-1"))).toEqual({ ...NORTH, nukiDora: false, chips: true });
  });

  it("every log the replay screen ships with (tenhou, mahjong soul, four players) is as today, but the four-player one has no 抜きドラ", { timeout: STOP_MS }, () => {
    const logs = readdirSync(join(root, ...FIXTURES)).filter((f) => f.endsWith(".mjlog.jsonl"));
    expect(logs.length).toBeGreaterThan(5);
    for (const f of logs) {
      const rules = log(...FIXTURES, f);
      expect(rules, f).not.toBeNull();
      expect(tableKind(rules), f).toEqual(f === "yonma.mjlog.jsonl" ? { ...NORTH, nukiDora: false } : NORTH);
    }
    expect(logs).toContain("yonma.mjlog.jsonl");
  });
});

describe("logRules", () => {
  it("text that does not start with game_start has no rules", () => {
    for (const t of ["", "x", "null", '{"type":"tsumo"}\n', '{"type":"game_start"}']) expect(logRules(t)).toBeNull();
  });
});

// REPLAY_TILES_UI §6.1 の 5（区切り R-2 の前半）：牌の設定の新しい形（tiles.set、LOG_FORMAT §3.1）を読む。
// 行の形は mj-core の rules.rs の TileSetRow（tile・color・count・effects）。牌譜の見本（版 1.0）はまだないので、
// crates/mj-log/tests/t4_set_log.rs の set_table の色の行と同じ行を手で置く［仮：見本の牌譜ができたら、その 1 行目で確かめる］
describe("tileSetOf on the sample tiles.set log (web/apps/replay/tests/tile-set)", () => {
  it("reads colors and the 41 rows of the sample: 34 plain kinds and 7 coloured rows with their effects", () => {
    const v = tileSetOf(log("web", "apps", "replay", "tests", "tile-set", "tenhou-yonma-set.mjlog.jsonl"));
    expect(v.colors).toBe(true);
    expect(v.rows).toHaveLength(41);
    expect(v.rows.filter((r) => r.effects.length > 0).map((r) => [r.tile, r.count, r.effects])).toEqual([
      ["5mr", 1, [[1, 1]]],
      ["5pg", 1, [[1, 1], [2, 2]]],
      ["5sr", 1, [[1, 1], [2, 1]]],
      ["1pg", 2, [[8, 0]]],
      ["7sn", 2, [[7, 0]]],
      ["Nv", 1, [[2, 1]]],
      ["Eg", 1, [[1, 2]]],
    ]);
    expect(v.rows.reduce((a, r) => a + r.count, 0)).toBe(136);
  });
});

describe("tileSetOf", () => {
  const set = [
    { tile: "1m", color: "plain", count: 4, effects: [] },
    { tile: "5p", color: "plain", count: 2 },
    { tile: "5p", color: "gold", count: 2, effects: [[1, 1], [2, 2]] },
    { tile: "7s", color: "silver", count: 1, effects: [[7, 0]] },
    { tile: "E", color: "rainbow", count: 1, effects: [[8, 0]] },
    { tile: "P", color: "red", count: 1, effects: [[1, 2]] },
    { tile: "P", color: "pocchi", count: 1, effects: [[6, 1]] },
    { tile: "3m", color: "fi", count: 1 },
    { tile: "5m", color: "ba", count: 1 },
  ];

  it("a table with tiles.set uses the new colors and keeps its rows in order, keyed by the notation", () => {
    const v = tileSetOf(withKeys({ tiles: { set } }));
    expect(v.colors).toBe(true);
    expect(v.rows).toEqual([
      { tile: "1m", count: 4, effects: [] },
      { tile: "5p", count: 2, effects: [] },
      { tile: "5pg", count: 2, effects: [[1, 1], [2, 2]] },
      { tile: "7sv", count: 1, effects: [[7, 0]] },
      { tile: "En", count: 1, effects: [[8, 0]] },
      { tile: "Pr", count: 1, effects: [[1, 2]] },
      { tile: "Pp", count: 1, effects: [[6, 1]] },
      { tile: "Fm", count: 1, effects: [] },
      { tile: "Bm", count: 1, effects: [] },
    ]);
    // 新しい形の卓でも、ほかの問い（抜き・フィーバーの牌・祝儀）は今のキーだけで決まる
    expect(tableKind(withKeys({ tiles: { set } }))).toEqual(NORTH);
  });

  it("rows it cannot read are kept as they are, not turned into another tile (the engine is the one that refuses them)", () => {
    const v = tileSetOf(withKeys({ tiles: { set: [{ tile: "5p", color: "purple", count: 1 }, { tile: "E", color: "pocchi", count: 1 }, { color: "gold" }, 7] } }));
    expect(v.rows.map((r) => r.tile)).toEqual(["5p?purple", "E?pocchi", "?", "?"]);
  });

  it("today's logs (an empty or missing tiles.set, every fixture of the replay screen) do not use the new colors", { timeout: STOP_MS }, () => {
    for (const r of [null, undefined, {}, base, withKeys({ tiles: { set: [] } })]) expect(tileSetOf(r)).toEqual({ colors: false, rows: [] });
    const logs = readdirSync(join(root, ...FIXTURES)).filter((f) => f.endsWith(".mjlog.jsonl"));
    expect(logs.length).toBeGreaterThan(5);
    for (const f of logs) expect(tileSetOf(log(...FIXTURES, f)), f).toEqual({ colors: false, rows: [] });
  });
});

// 抜いた牌の欄の枚数（Q-配信-12 の答え、オーナー 2027-01-02 07:50：決め打ちにせず、その卓で抜ける牌の一番多い数）
describe("nukiCells", () => {
  it("tenhou sanma 4, fever sanma 8 (1m 4, Fm 2, Bm 2), tenhou yonma 0", () => {
    expect(nukiCells(base)).toBe(4);
    for (const f of ["fever_full", "fever_seat1", "fever_public"]) expect(nukiCells(log("docs", "spec", "samples", `${f}.jsonl`)), f).toBe(8);
    expect(nukiCells(withKeys({ kita: { mode: "none" } }))).toBe(0);
    expect(nukiCells(log(...FIXTURES, "yonma.mjlog.jsonl"))).toBe(0);
  });

  it("an old log without the keys reads as tenhou sanma (north only, 4)", () => {
    expect(nukiCells(null)).toBe(4);
    expect(nukiCells({})).toBe(4);
  });

  it("the count of each kind follows tiles.manzu and tiles.copies (wall.rs copies_of / kind_in_use)", () => {
    expect(nukiCells(withKeys({ kita: { tiles: ["N", "1m"] } }))).toBe(8);
    // 三麻の萬子は 1・9 萬だけ（2 萬は山にない）
    expect(nukiCells(withKeys({ kita: { tiles: ["N", "2m"] }, tiles: { manzu: "terminals_only" } }))).toBe(4);
    expect(nukiCells(withKeys({ kita: { tiles: ["N", "2m"] }, tiles: { manzu: "all" } }))).toBe(8);
    expect(nukiCells(withKeys({ kita: { tiles: ["N"] }, tiles: { copies: { N: 6 } } }))).toBe(6);
    // 同じ種類を 2 度書いても 1 度に数える
    expect(nukiCells(withKeys({ kita: { tiles: ["N", "N"] } }))).toBe(4);
  });

  it("a tiles.set table counts the rows with effect 4 or 5 (the sample with kita: 3 black norths and 1 silver)", () => {
    const kita = log("web", "apps", "replay", "tests", "tile-set", "tenhou-yonma-kita-set.mjlog.jsonl")!;
    expect(nukiCells(kita)).toBe(4);
    // 北抜きのない tiles.set の見本は 0
    expect(nukiCells(log("web", "apps", "replay", "tests", "tile-set", "tenhou-yonma-set.mjlog.jsonl"))).toBe(0);
    const set = [
      { tile: "N", color: "plain", count: 1, effects: [[4, 1]] },
      { tile: "N", color: "silver", count: 2, effects: [[2, 1], [4, 1]] },
      { tile: "N", color: "gold", count: 1, effects: [[2, 2], [5, 1]] },
      { tile: "1m", color: "plain", count: 4, effects: [] },
    ];
    expect(nukiCells({ tiles: { set }, kita: { mode: "nukidora" } })).toBe(4);
  });
});
