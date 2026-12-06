import { describe, expect, it } from "vitest";
import { DEFAULT_GEN, resolveGen, slimGame, slimStatus } from "../server/gen.ts";

// STREAM_GEN.md §4 の例の形
const game = {
  game_id: "mjpy-9090-123",
  counter: 123,
  wall_seed: "0x3a773faf275cfa6d",
  selection: "greedy",
  model: "s1b5@u930",
  players: ["s1b5@u930", "s1b5@u930", "s1b5@u930"],
  stage: "1b",
  stage_label: "①-b",
  created_at: "2026-12-05T00:53:21+00:00",
  served_at: "2026-12-05T00:55:02+00:00",
  mjlog: [{ type: "game_start", game_id: "mjpy-9090-123" }, { type: "game_end" }],
  annot: [{ game_id: "mjpy-9090-123", kyoku_idx: 0, event_idx: 1, seat: 0 }],
};

describe("generator responses (STREAM_GEN.md 4)", () => {
  it("turns /api/next into JSONL texts and the fields the page uses", () => {
    const g = slimGame(game)!;
    expect(g.log).toBe('{"type":"game_start","game_id":"mjpy-9090-123"}\n{"type":"game_end"}\n');
    expect(g.annot.split("\n").filter(Boolean)).toHaveLength(1);
    expect(g).toMatchObject({ id: "mjpy-9090-123", mode: "greedy", model: "s1b5@u930", wallSeed: "0x3a773faf275cfa6d", stage: "1b", stageLabel: "①-b" });
    expect(g.created).toBe(Date.parse("2026-12-05T00:53:21+00:00") / 1000);
    // 知らない欄（players・served_at・predict など）は渡さない
    expect(Object.keys(g).sort()).toEqual(["annot", "created", "id", "log", "mode", "model", "stage", "stageLabel", "wallSeed"]);
  });

  it("rejects a broken game (no log, no wall seed, unknown selection)", () => {
    expect(slimGame({ ...game, mjlog: [] })).toBeNull();
    expect(slimGame({ ...game, mjlog: "x" })).toBeNull();
    expect(slimGame({ ...game, wall_seed: undefined })).toBeNull();
    expect(slimGame({ ...game, selection: "argmax" })).toBeNull();
    expect(slimGame(null)).toBeNull();
    // 注釈がなくても流せる
    expect(slimGame({ ...game, annot: undefined })?.annot).toBe("");
  });

  it("reads /api/status, with last_error as an object", () => {
    expect(slimStatus({ model: "s1b5@u930", model_update: 930, stage_label: "①-b", ready: 3, generated: 57, last_generated_at: "2026-12-05T00:53:21+00:00", last_error: { time: "t", message: "cannot read <path>" } })).toEqual({
      model: "s1b5@u930",
      stageLabel: "①-b",
      ready: 3,
      generated: 57,
      lastGenerated: Date.parse("2026-12-05T00:53:21+00:00") / 1000,
      lastError: "cannot read <path>",
    });
    expect(slimStatus({ last_error: null }).lastError).toBeNull();
  });
});

describe("where to ask for games (--gen, STREAM_UI 1)", () => {
  it("asks the default generator when --gen is not given", () => {
    expect(resolveGen(undefined)).toEqual({ gen: "http://127.0.0.1:8790", source: "default" });
    expect(DEFAULT_GEN).toBe("http://127.0.0.1:8790");
    // テストだけが既定の先を替える（本物の 8790 番に触らないため）
    expect(resolveGen(undefined, "http://127.0.0.1:6123")).toEqual({ gen: "http://127.0.0.1:6123", source: "default" });
  });

  it("turns off with --gen none and takes another address on this PC with --gen <URL>", () => {
    expect(resolveGen("none")).toEqual({ gen: null, source: "none" });
    expect(resolveGen("NONE", "http://127.0.0.1:6123")).toEqual({ gen: null, source: "none" });
    expect(resolveGen("http://localhost:9000/x")).toEqual({ gen: "http://localhost:9000", source: "arg" });
  });

  it("refuses addresses outside this PC and broken URLs", () => {
    expect(resolveGen("http://192.168.0.5:8790")).toHaveProperty("error");
    expect(resolveGen("https://127.0.0.1:8790")).toHaveProperty("error");
    expect(resolveGen("8790")).toHaveProperty("error");
    expect(resolveGen(undefined, "http://example.com:1")).toHaveProperty("error");
  });
});
