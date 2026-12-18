// 牌譜 0.9 の表示のテスト（../fever-reach.spec.ts）の牌譜を、本物のエンジンで作る：node tests/logs/make.mjs（web/apps/stream で。先に pnpm build:wasm）
// 作り方は web/apps/replay/tests/logs/make.mjs と同じ：全席 RuleBot（和了・抜き・立直ができればする）で種を順に打ち、欲しい形の最初の半荘を全情報版のまま書く
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { check_full_log, initSync, TableSession } from "@mj/engine/wasm";

initSync({ module: readFileSync(createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });

const play = (seed) => {
  const s = new TableSession(JSON.stringify({ rules: "fever-sanma", seed, salt: "00112233445566778899aabbccddeeff", game_id: `fever-v09-${seed}`, players: ["a", "b", "c"], engine_git: "test", length: "single", time: null }), new Uint8Array([0, 1, 2]));
  while (!s.is_over()) {
    const pick = ([x, c]) => [x, c.find((a) => a === "tsumo" || a === "ron") ?? c.find((a) => a.startsWith("kita")) ?? c.find((a) => a.startsWith("reach")) ?? s.rulebot(x)];
    s.act(JSON.stringify(JSON.parse(s.humans()).map(pick)));
  }
  const log = s.finished_log();
  s.free();
  return log;
};
// 局が続くツモ和了（和了者がその後にツモ切りする）
const tsumoGoesOn = (l) => l.some((e, i) => e.type === "hora" && e.continues && e.actor === e.target && l.slice(i + 1).find((x) => x.actor === e.actor && x.type !== "dora")?.type === "dahai");
const want = {
  // 立直の後の抜きでフィーバーに入り（次の行がロンでない）、同じ半荘に局が続くツモ和了がある
  "fever-kita": (l) => l.some((e, i) => e.type === "kita" && e.fever && !e.fever.double && l[i + 1]?.type !== "hora") && tsumoGoesOn(l),
  // フィーバーの人の抜きでダブルに上がる
  "fever-kita-double": (l) => l.some((e, i) => e.type === "kita" && e.fever?.double && l[i + 1]?.type !== "hora"),
  // 昇格の印の付いた抜きがロンされる（フィーバーに入らない）
  "fever-kita-ron": (l) => l.some((e, i) => e.type === "kita" && e.fever && l[i + 1]?.type === "hora"),
};
// 抜きの直後のロン（国士無双の 1m 待ち）は稀で、種 0x3181（12673 番目）で初めて出る
const limit = Number(process.argv[2] ?? 20000);
for (let n = 0; n < limit && Object.keys(want).length > 0; n++) {
  const text = play(`0x${n.toString(16)}`);
  const lines = text.trim().split("\n").map((x) => JSON.parse(x));
  for (const [name, f] of Object.entries(want)) {
    if (!f(lines)) continue;
    check_full_log(text);
    writeFileSync(new URL(`./${name}.mjlog.jsonl`, import.meta.url), text.endsWith("\n") ? text : `${text}\n`);
    console.log(name, `0x${n.toString(16)}`, lines.length, "lines", JSON.stringify(lines.filter((e) => e.type === "kita" && e.fever)));
    delete want[name];
  }
  if (n % 200 === 199) console.log("seed", n + 1, "left", Object.keys(want).join(","));
}
if (Object.keys(want).length > 0) console.log(`not found: ${Object.keys(want)}`);
