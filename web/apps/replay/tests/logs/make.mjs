// フィーバーリーチの掛け声のテスト（../fever-reach.spec.ts）の牌譜を、本物のエンジンで作る：node tests/logs/make.mjs
// 全席 RuleBot（和了・立直ができればする）で種を順に打ち、欲しい形の最初の局を全情報版のまま書く。画面の字や点は見ない
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { check_full_log, initSync, TableSession } from "@mj/engine/wasm";

initSync({ module: readFileSync(createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });

const play = (seed) => {
  const s = new TableSession(JSON.stringify({ rules: "fever-sanma", seed, salt: "00112233445566778899aabbccddeeff", game_id: `fever-reach-${seed}`, players: ["a", "b", "c"], engine_git: "test", length: "single", time: null }), new Uint8Array([0, 1, 2]));
  while (!s.is_over()) {
    const pick = ([x, c]) => [x, c.find((a) => a === "tsumo" || a === "ron") ?? c.find((a) => a.startsWith("kita")) ?? c.find((a) => a.startsWith("reach")) ?? s.rulebot(x)];
    s.act(JSON.stringify(JSON.parse(s.humans()).map(pick)));
  }
  const log = s.finished_log();
  s.free();
  return log;
};
const want = {
  // フィーバーになる立直の宣言牌がロンされる（立直もフィーバーも成り立たない）
  "fever-declared-ron": (l) => l.some((e, i) => e.type === "reach" && e.fever && !e.fever.double && l[i + 1]?.type === "dahai" && l[i + 2]?.type === "hora"),
  // ダブルフィーバーの宣言が成り立つ
  "fever-double": (l) => l.some((e, i) => e.type === "reach" && e.fever?.double && l[i + 2]?.type === "reach_accepted"),
};
for (let n = 0; n < 3000 && Object.keys(want).length > 0; n++) {
  const text = play(`0x${n.toString(16)}`);
  const lines = text.trim().split("\n").map((x) => JSON.parse(x));
  for (const [name, f] of Object.entries(want)) {
    if (!f(lines)) continue;
    check_full_log(text);
    writeFileSync(new URL(`./${name}.mjlog.jsonl`, import.meta.url), text.endsWith("\n") ? text : `${text}\n`);
    console.log(name, `0x${n.toString(16)}`, lines.length, "lines", JSON.stringify(lines.filter((e) => e.type === "reach")));
    delete want[name];
  }
}
if (Object.keys(want).length > 0) throw new Error(`not found: ${Object.keys(want)}`);
