// 推論の入力の型（policy.ts の toInputs）：広い卓のモデル（fever2b、2026-12-31）の float16・int8 と、観測の版 3 の欄
import { describe, expect, it } from "vitest";
import { f32ToF16, observationRow, toInputs, type ModelManifest, type Observation } from "../src/policy";

const manifest = (inputs: [string, string, (string | number)[]][]): ModelManifest => ({
  experiment: "t",
  update: 1,
  inputs: inputs.map(([name, dtype, shape]) => ({ name, dtype, shape })),
  outputs: [{ name: "logits" }],
  actions: { count: 370 },
  observation: { max_events: 192 },
});

describe("the inputs of the wide model", () => {
  it("half floats round to the nearest even bit pattern (as mj-wasm round_f16)", () => {
    expect([1, -2, 0, 65504, 6.103515625e-5, 0.5].map(f32ToF16)).toEqual([0x3c00, 0xc000, 0, 0x7bff, 0x0400, 0x3800]);
    // 1 + 2^-11 はちょうど中：偶数の 1 へ。少し上なら 1 + 2^-10 へ
    expect(f32ToF16(1 + 2 ** -11)).toBe(0x3c00);
    expect(f32ToF16(1 + 2 ** -11 + 2 ** -20)).toBe(0x3c01);
    // 最も小さい非正規数、それより小さいもの、大きすぎるもの
    expect(f32ToF16(5.960464477539063e-8)).toBe(1);
    expect(f32ToF16(1e-9)).toBe(0);
    expect(f32ToF16(1e6)).toBe(0x7c00);
  });

  it("float16 numbers become bits, float16 bits pass as they are, int8 becomes Int8Array", () => {
    const m = manifest([["tile_x3", "float16", ["batch", 2]], ["tile_ids3", "int8", ["batch", 3]], ["act_x3", "float16", ["batch", 1]]]);
    const x = toInputs(m, { tile_x3: [1, 0.5], tile_ids3: [3, -1, -1], act_x3: new Uint16Array([0x3c00]) });
    expect(x.tile_x3).toEqual({ dtype: "float16", data: new Uint16Array([0x3c00, 0x3800]), dims: [1, 2] });
    expect(x.tile_ids3!.data).toBeInstanceOf(Int8Array);
    expect(Array.from(x.tile_ids3!.data as Int8Array)).toEqual([3, -1, -1]);
    expect(x.act_x3!.data).toEqual(new Uint16Array([0x3c00]));
  });

  it("the row has the version 3 inputs only when the observation has them", () => {
    const base: Observation = { seat: 1, choices: [], policy: [0], events: [], events_len: 0, mask: [true], cand_x: [], cand_waits: [], opp_facts: [], table_facts: [], opp_facts_ext: [] };
    expect(Object.keys(observationRow(base))).not.toContain("state_x3");
    const wide = observationRow({ ...base, state_x3: [1], events_x: [0], tile_ids3: [2], tile_x3: [0.25], act_x3: [0], fever_x: [1] });
    expect(Object.keys(wide)).toEqual(expect.arrayContaining(["state_x3", "events_x", "tile_ids3", "tile_x3", "act_x3", "fever_x"]));
  });
});
