// O1 の前の見積もり（GAME_UI §10.2.2c。Linux での測り方は §10.2.11）：Node ＋ mj-wasm で卓を回したときのメモリと CPU。
// 1 つの Node の中で、卓（GameSession）を tables 個、同時に（交互に）回す。人の席は RuleBot（作り直しの道具 rebuild.ts の asHuman と同じ）、
// 相手の席のうち ai 個を学習したモデル（ONNX、onnxruntime-web の WASM、1 スレッド、同じモデルは 1 つの InferenceSession を使い回す：
// 画面の Worker と同じ）、残りを RuleBot。待ち時間（考える間・牌の動き）は入れない：CPU を使い切る形（上限の見積もり）。
// 使い方（web/apps/game-server で）：node --expose-gc bench/bench.mjs --tables 1 --ai 0 --games 4 --length single --model s3c@u150
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// リポジトリの根（このファイルは web/apps/game-server/bench/）
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url)).replace(/[\\/]$/, "");
const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i < 0 ? d : process.argv[i + 1];
};
const TABLES = Number(arg("tables", 1));
const AI = Number(arg("ai", 0));
const GAMES = Number(arg("games", TABLES));
const LENGTH = arg("length", "single");
const MODEL = arg("model", "s3c@u150");

const mb = (x) => Math.round((x / 1048576) * 10) / 10;
const mem = () => {
  globalThis.gc?.();
  const m = process.memoryUsage();
  return { rss: mb(m.rss), heap: mb(m.heapUsed), external: mb(m.external), arrayBuffers: mb(m.arrayBuffers) };
};
const out = { tables: TABLES, ai: AI, games: GAMES, length: LENGTH, model: AI ? MODEL : null, node: process.version };
out.mem0 = mem();

const wasm = await import(pathToFileURL(`${ROOT}/web/packages/engine/pkg/mj_wasm.js`).href);
wasm.initSync({ module: readFileSync(`${ROOT}/web/packages/engine/pkg/mj_wasm_bg.wasm`) });
out.memWasm = mem();

let model = null;
let model2 = null;
let ort = null;
const MODEL2 = arg("model2", null);
if (AI > 0) {
  ort = await import(pathToFileURL(join(dirname(createRequire(`${ROOT}/web/packages/engine/package.json`).resolve("onnxruntime-web")), "ort.wasm.mjs")).href);
  ort.env.wasm.numThreads = 1;
  const dir = `${ROOT}/web/apps/replay/public/models/${MODEL}`;
  const manifest = JSON.parse(readFileSync(`${dir}/manifest.json`, "utf8"));
  const session = await ort.InferenceSession.create(new Uint8Array(readFileSync(`${dir}/model.onnx`)), { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
  model = { manifest, session };
  out.memModel = mem();
  if (MODEL2) {
    const d2 = `${ROOT}/web/apps/replay/public/models/${MODEL2}`;
    model2 = { manifest: JSON.parse(readFileSync(`${d2}/manifest.json`, "utf8")), session: await ort.InferenceSession.create(new Uint8Array(readFileSync(`${d2}/model.onnx`)), { executionProviders: ["wasm"], graphOptimizationLevel: "all" }) };
    out.model2 = MODEL2;
    out.memModel2 = mem();
  }
}

/** opponent.ts の toFeeds と同じ */
function feeds(manifest, o) {
  const row = { policy: o.policy, events: o.events, events_len: [o.events_len], mask: o.mask, cand_x: o.cand_x, cand_waits: o.cand_waits, opp_facts: o.opp_facts, table_facts: o.table_facts, opp_facts_ext: o.opp_facts_ext };
  const f = {};
  for (const inp of manifest.inputs) {
    const dims = inp.shape.map((d) => (typeof d === "number" ? d : 1));
    const v = row[inp.name];
    const T = { float32: Float32Array, int16: Int16Array, int32: Int32Array }[inp.dtype];
    if (T) f[inp.name] = new ort.Tensor(inp.dtype, T.from(v), dims);
    else if (inp.dtype === "int64") f[inp.name] = new ort.Tensor("int64", BigInt64Array.from(Array.from(v, (x) => BigInt(x))), dims);
    else if (inp.dtype === "bool") f[inp.name] = new ort.Tensor("bool", Uint8Array.from(v, (x) => (x ? 1 : 0)), dims);
    else throw new Error(inp.dtype);
  }
  return f;
}

const aiMs = [];
async function onnxChoose(s, seat, m = model) {
  const model = m;
  const t = performance.now();
  const o = JSON.parse(s.observation(seat));
  const res = await model.session.run(feeds(model.manifest, o));
  const lg = res[model.manifest.outputs[0]?.name ?? "logits"].data;
  let pick = -1;
  o.mask.forEach((m, i) => {
    if (m && (pick < 0 || lg[i] > lg[pick])) pick = i;
  });
  aiMs.push(performance.now() - t);
  return wasm.action_name(pick);
}

const asHuman = (a, choices) => (a === "kita" ? (choices.includes("kita:tsumogiri") ? "kita:tsumogiri" : "kita") : a);
let decisions = 0;
let midMem = null;
let started = 0;
let finished = 0;
let peak = 0;
const sampler = setInterval(() => {
  peak = Math.max(peak, process.memoryUsage().rss);
}, 50);

async function playOne(n) {
  const human = n % 3;
  const cfg = { seed: `0x${(0x1000 + n).toString(16)}`, human_seat: human, salt: (BigInt(n + 1) * 0x9e3779b97f4a7c15n).toString(16).padStart(32, "0").slice(-32), game_id: `bench-${n}`, players: ["P0", "P1", "P2"], engine_git: "bench", length: LENGTH };
  const s = new wasm.GameSession(JSON.stringify(cfg));
  // 相手の席：人の次の席から ai 個をモデルに
  const aiSeats = new Set([1, 2].slice(0, AI).map((i) => (human + i) % 3));
  let seen = 0;
  let k = 0;
  for (;;) {
    // 1 つ目の対局の 10 判断目で、全部の卓がそろうのを待ち、そろったらメモリを測る（全部の卓が対局の途中の状態を持つ時）
    if (n < TABLES && ++k === 10) await barrier();
    const u = JSON.parse(s.update(seen));
    seen += u.events.length;
    if (u.over || s.is_over()) break;
    const bots = [];
    for (const [seat] of JSON.parse(s.opponents())) bots.push([seat, aiSeats.has(seat) ? await onnxChoose(s, seat, model2 && seat === (human + 2) % 3 ? model2 : model) : s.rulebot(seat)]);
    decisions++;
    if (u.choices === null) {
      const next = s.nuki_next();
      s.act(JSON.stringify(next === undefined ? bots : [...bots, [human, next]]));
    } else s.act(JSON.stringify([...bots, [human, asHuman(s.rulebot(human), u.choices)]]));
    // ほかの卓に順番を回す（1 つの Node の中で同時に進む卓）
    if (TABLES > 1) await new Promise((r) => setImmediate(r));
  }
  const lines = s.finished_log().split("\n").length;
  s.free();
  finished++;
  return lines;
}

let waiting = 0;
let release = null;
const gate = new Promise((r) => (release = r));
async function barrier() {
  waiting++;
  if (waiting === TABLES) {
    midMem = mem();
    release();
  }
  await gate;
}

/** 卓ごとの回し手：自分の番の対局を次々に打つ。卓が全部で同時に「対局の途中」の状態を持つ */
async function table() {
  while (started < GAMES) {
    const n = started++;
    await playOne(n);
  }
}
const cpu0 = process.cpuUsage();
const t0 = performance.now();
await Promise.all(Array.from({ length: TABLES }, table));
const wall = performance.now() - t0;
const cpu = process.cpuUsage(cpu0);
clearInterval(sampler);
out.memMid = midMem;
out.memEnd = mem();
out.peakRss = mb(peak);
out.wallS = Math.round(wall / 100) / 10;
out.cpuS = Math.round((cpu.user + cpu.system) / 1e5) / 10;
out.decisions = decisions;
out.cpuMsPerDecision = Math.round(((cpu.user + cpu.system) / 1000 / decisions) * 100) / 100;
out.cpuSPerGame = Math.round(((cpu.user + cpu.system) / 1e6 / GAMES) * 100) / 100;
if (aiMs.length) {
  const s = [...aiMs].sort((a, b) => a - b);
  out.aiMs = { n: s.length, mean: Math.round((s.reduce((a, b) => a + b, 0) / s.length) * 10) / 10, p95: Math.round(s[Math.floor(0.95 * s.length)] * 10) / 10, max: Math.round(s.at(-1) * 10) / 10 };
}
console.log(JSON.stringify(out));
