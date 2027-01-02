// 戻った人への全部の行（TableSession.update(seat, 0, to)、GAME_PROTOCOL §5.6 の resume）で WASM のメモリがどれだけ増えるか。
// WASM のメモリは一度増えると縮まないので、1 卓が戻るたびに一番大きい所で止まる（フィーバーの測り 2027-01-02 17:07）。
// 卓の状態の列を値の木に通していた時は、天鳳四麻の半荘 2 対局で 9.6 → 75.8〜103.6 MiB（対戦の測り。種・測り方で違う）。今は 41.2 MiB
import { readFileSync } from "node:fs";
import { beforeAll, expect, it } from "vitest";
import init, { TableSession } from "../pkg/mj_wasm.js";

let memory: WebAssembly.Memory;
beforeAll(async () => {
  memory = (await init({ module_or_path: readFileSync(new URL("../pkg/mj_wasm_bg.wasm", import.meta.url)) })).memory;
});

const mib = () => memory.buffer.byteLength / 2 ** 20;

it("the whole update for a seat coming back, after a hanchan of tenhou-yonma, grows the WASM memory by less than 50 MiB (it was 66〜94 MiB)", () => {
  let start: number | null = null;
  for (const seed of [1, 2]) {
    const s = new TableSession(JSON.stringify({ rules: { base: "tenhou-yonma", edits: {} }, seed: `0x${seed.toString(16)}`, salt: "0".repeat(32), game_id: "m", players: ["a", "b", "c", "d"], engine_git: "t", length: "hanchan", time: null }), new Uint8Array([0]));
    while (!s.is_over()) {
      const humans = JSON.parse(s.humans()) as [number, string[]][];
      const bots = (JSON.parse(s.opponents()) as [number, string[]][]).map(([x]): [number, string] => [x, s.rulebot(x)]);
      s.act(JSON.stringify([...humans.map(([x]): [number, string] => [x, s.rulebot(x)]), ...bots]));
    }
    start ??= mib();
    const u = JSON.parse(s.update(0, 0, undefined)) as { states: unknown[]; events: unknown[] };
    expect(u.states.length).toBeGreaterThan(500);
    s.free();
  }
  console.log(`resume memory: ${start!.toFixed(1)} -> ${mib().toFixed(1)} MiB`);
  expect(mib() - start!).toBeLessThan(50);
});
