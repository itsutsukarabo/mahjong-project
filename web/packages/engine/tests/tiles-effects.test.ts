// 牌の効果の番号表（GAME_TILES_UI §6 の effects()、§6.1・G7）：mj-wasm の tiles_effects() と、log-types の生成の表
// generated/effects.ts（Q-配信-4 の答え a。どちらも mj-core の EFFECTS から作る）が、同じ行を同じ順に持つ（オーナー 2027-01-01 07:55）
import { readFileSync } from "node:fs";
import { EFFECTS } from "@mj/log-types";
import { beforeAll, describe, expect, it } from "vitest";
import init, { tiles_effects } from "../pkg/mj_wasm.js";

beforeAll(async () => {
  await init({ module_or_path: readFileSync(new URL("../pkg/mj_wasm_bg.wasm", import.meta.url)) });
});

describe("the effects table", () => {
  it("tiles_effects() has the same rows in the same order as generated/effects.ts", () => {
    const fromWasm = JSON.parse(tiles_effects());
    expect(fromWasm).toEqual(EFFECTS.map((r) => ({ ...r })));
    expect(fromWasm.map((r: { id: number }) => r.id)).toEqual(EFFECTS.map((r) => r.id));
    expect(fromWasm.length).toBeGreaterThan(0);
  });
});
