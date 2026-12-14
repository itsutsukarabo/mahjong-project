// 長く流したときのメモリ（STREAM_UI §3.10「長く流したときのメモリ」、2026-12-15）：配信のサーバーを自分で起動し、オーナーの配信に近い形
// （今打った局を返す偽の牌譜作りのサーバー・統計の行と保存した牌譜が時間とともに増える）で流して、JS のヒープ・DOM の数・受け手の数・
// 画像や音の持ち物の数・Chrome の全部のプロセスの専用メモリ（Windows は Win32_Process、Linux は /proc）を取る。
//   pnpm exec vite build --outDir <dist>   （配信の画面を作っておく）
//   node scripts/soak-mem.mjs --dist <dist> --port 5795 --layout current|fixed --minutes 90 --speed 20 --every 60 --out <結果.json> [--judge]
// --judge：温まった後（真ん中の 2 割）と最後の 2 割を比べ、増え続けていたら終わりのコード 1（夜間・手元の見張り。上限は §3.10 の実測から）
// 1 手 20ms の 90 分で約 300 局（1 手 500ms の配信の 37.5 時間ぶん）。レンダラーは最初の約 40 分で温まって平らになる（§3.10）
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const args = new Map();
for (let i = 2; i < process.argv.length; i++) {
  const k = process.argv[i].replace(/^--/, "");
  if (k === "judge") args.set(k, "1");
  else args.set(k, process.argv[++i]);
}
const app = args.get("app") ?? join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = args.get("dist");
const port = Number(args.get("port"));
const layout = args.get("layout") ?? "current";
const minutes = Number(args.get("minutes") ?? 30);
const speed = Number(args.get("speed") ?? 20);
const out = args.get("out");
const every = Number(args.get("every") ?? 30);
const genOn = args.get("gen") !== "0";
const require = createRequire(join(app, "package.json"));
const { chromium } = require("@playwright/test");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const T0 = 1795860000;

// ---- 実験のフォルダ（学習のフォルダではない。一時のフォルダ）
const run = mkdtempSync(join(tmpdir(), "mj-memsoak-"));
writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s9" }));
let u = 0;
const statRow = (x) => JSON.stringify({ update: x, time: T0 + x * 40, elapsed: x * 40, stage: "3", totals: { kyokus: x * 1700 }, play: { latest: { hora_rate: 0.27 + (x % 7) / 300, deal_in_rate: 0.13, riichi_rate: 0.36, call_rate: 0.3, avg_hora_points: 8400 } } });
const rows = [];
for (; u < 600; ) rows.push(statRow(++u));
writeFileSync(join(run, "stats.jsonl"), `${rows.join("\n")}\n`);
const SRC = ["rl-s3-hanchan", "game-hanchan", "rl-u157"];
let sampleN = 0;
function addSamples() {
  const d = join(run, "samples", `u${String(u).padStart(7, "0")}`);
  mkdirSync(d, { recursive: true });
  for (const src of SRC) {
    const name = `mjpy-777-${100000000 + ++sampleN}.fresh.greedy`;
    copyFileSync(join(fixtures, `${src}.mjlog.jsonl`), join(d, `${name}.mjlog.jsonl`));
    copyFileSync(join(fixtures, `${src}.annot.jsonl`), join(d, `${name}.annot.jsonl`));
  }
}
addSamples();

// ---- 偽の牌譜作りのサーバー（STREAM_GEN.md §4 の形）
const texts = Object.fromEntries(SRC.map((s) => [s, { log: readFileSync(join(fixtures, `${s}.mjlog.jsonl`), "utf8"), annot: readFileSync(join(fixtures, `${s}.annot.jsonl`), "utf8") }]));
const lines = (t) => t.trim().split("\n").map((l) => JSON.parse(l));
let seed = 1000;
let genServed = 0;
const gen = createServer((req, res) => {
  if (req.url === "/api/status") return res.end(JSON.stringify({ model: "s9@u600", model_update: u, stage: "3", stage_label: "③", ready: 2, generated: seed, last_generated_at: "2026-12-05T00:53:21+00:00", last_error: null }));
  const s = seed++;
  const src = SRC[s % 2]; // 半荘 2 種を交互に
  genServed++;
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ game_id: `mjpy-9090-${s}`, counter: s, wall_seed: `0x${s.toString(16).padStart(16, "0")}`, selection: "greedy", model: `s9@u${u}`, players: [], stage: "3", stage_label: "③", created_at: new Date().toISOString(), served_at: new Date().toISOString(), mjlog: lines(texts[src].log), annot: lines(texts[src].annot) }));
});
await new Promise((r) => gen.listen(0, "127.0.0.1", r));
const genPort = gen.address().port;

// ---- 配信のサーバー
const server = spawn(process.execPath, [join(app, "server", "main.ts"), "--gen", genOn ? `http://127.0.0.1:${genPort}` : "none", "--run", run, "--port", String(port), "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
console.log(`server pid=${server.pid}`);
server.stdout.resume();
server.stderr.resume();
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error("server did not start")), 30_000);
  server.stdout.on("data", (d) => String(d).includes("stream: http") && (clearTimeout(t), resolve()));
});

// ---- 学習が進むまね：10 秒ごとに統計 1 行、2 分ごとに保存した牌譜の新しい更新
const feeder = setInterval(() => {
  appendFileSync(join(run, "stats.jsonl"), `${statRow(++u)}\n`);
  if (u % 12 === 0) addSamples();
}, 10_000);

// ---- ブラウザ（自分だけの user-data-dir で、そのプロセスを OS から見分ける）
const udd = mkdtempSync(join(tmpdir(), "mj-memsoak-udd-"));
const ctx = await chromium.launchPersistentContext(udd, { channel: args.get("channel") ?? "chromium", viewport: { width: 1920, height: 1080 }, args: ["--autoplay-policy=no-user-gesture-required", "--mute-audio", "--js-flags=--expose-gc"] });
const p = ctx.pages()[0] ?? (await ctx.newPage());
await p.addInitScript(() => {
  const c = { blobMade: 0, blobFreed: 0, audioCtx: 0, nodes: 0, buffers: 0, decode: 0, images: 0 };
  window.__mem = c;
  const mk = URL.createObjectURL;
  URL.createObjectURL = (o) => (c.blobMade++, mk.call(URL, o));
  const rv = URL.revokeObjectURL;
  URL.revokeObjectURL = (x) => (c.blobFreed++, rv.call(URL, x));
  const AC = window.AudioContext;
  if (AC) {
    window.AudioContext = class extends AC { constructor(...a) { super(...a); c.audioCtx++; } };
    const B = window.BaseAudioContext.prototype;
    for (const k of Object.getOwnPropertyNames(B)) {
      if (!/^create/.test(k) || typeof Object.getOwnPropertyDescriptor(B, k).value !== "function") continue;
      const f = B[k];
      B[k] = function (...a) { if (k === "createBuffer") c.buffers++; else c.nodes++; return f.apply(this, a); };
    }
    const d = B.decodeAudioData;
    B.decodeAudioData = function (...a) { c.decode++; return d.apply(this, a); };
  }
  const I = window.Image;
  window.Image = class extends I { constructor(...a) { super(...a); c.images++; } };
});
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
const cdp = await ctx.newCDPSession(p);
await cdp.send("Performance.enable");
const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
const q = `speed=${speed}&hold=200&perfsec=10&autolight=0${layout === "fixed" ? "&layout=fixed" : ""}`;
await p.goto(`http://127.0.0.1:${port}/?${q}`);
await p.waitForFunction(() => window.__stream && window.__stream.current(), null, { timeout: 60_000 });

function procMem() {
  // この user-data-dir の Chrome のプロセス（ブラウザ・レンダラー・GPU・ユーティリティ）の専用メモリ
  const tag = basename(udd);
  try {
    let arr;
    if (process.platform === "win32") {
      const ps = `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' or Name='chrome-headless-shell.exe'" | Where-Object { $_.CommandLine -like '*${tag}*' } | ForEach-Object { $t = ($_.CommandLine -replace '.*--type=([a-z-]+).*','$1'); if ($t -eq $_.CommandLine) { $t='browser' }; [pscustomobject]@{t=$t; priv=$_.PrivatePageCount} } | ConvertTo-Json -Compress`;
      const j = JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-Command", ps], { encoding: "utf8" }) || "[]");
      arr = Array.isArray(j) ? j : [j];
    } else {
      arr = [];
      for (const pid of readdirSync("/proc").filter((x) => /^\d+$/.test(x))) {
        let cmd;
        try {
          cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ");
        } catch {
          continue;
        }
        if (!cmd.includes(tag)) continue;
        const st = readFileSync(`/proc/${pid}/status`, "utf8");
        const kb = (k) => Number(new RegExp(`${k}:\\s+(\\d+)`).exec(st)?.[1] ?? 0);
        const t = /--type=([a-z-]+)/.exec(cmd)?.[1] ?? "browser";
        arr.push({ t, priv: (kb("RssAnon") + kb("VmSwap")) * 1024 });
      }
    }
    const by = {};
    for (const x of arr) {
      const k = ["renderer", "gpu-process", "browser", "utility"].includes(x.t) ? x.t : "other";
      by[k] = (by[k] ?? 0) + x.priv;
    }
    const mb = (v) => Math.round(v / 1048576);
    return { procs: arr.length, privMB: mb(arr.reduce((a, x) => a + x.priv, 0)), byType: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, mb(v)])) };
  } catch (e) {
    return { error: String(e).slice(0, 200) };
  }
}

const t0 = Date.now();
const points = [];
const games = new Set();
let lastGame = null;
let gameCount = 0;
while (Date.now() - t0 < minutes * 60_000) {
  // 30 秒の間も 2 秒ごとに今の牌譜を見て、流した局の数を数える
  const until = Date.now() + every * 1000;
  while (Date.now() < until) {
    await p.waitForTimeout(2000);
    const cur = await p.evaluate(() => window.__stream.current());
    if (cur && cur !== lastGame) (lastGame = cur), gameCount++, games.add(cur);
  }
  await p.evaluate(() => window.gc?.());
  const cm = await metrics();
  const dc = await cdp.send("Memory.getDOMCounters");
  const v = await p.evaluate(() => ({
    domNodes: document.getElementsByTagName("*").length,
    imgs: document.images.length,
    canvases: document.getElementsByTagName("canvas").length,
    audios: document.getElementsByTagName("audio").length,
    svgs: document.getElementsByTagName("svg").length,
    styleSheets: document.styleSheets.length,
    styles: document.getElementsByTagName("style").length,
    workers: 0,
    resources: performance.getEntriesByType("resource").length,
    mem: { ...window.__mem },
    p95: Math.max(0, ...window.__perf.history.slice(-3).map((x) => x.p95)),
  }));
  const pm = procMem();
  points.push({ min: Math.round((Date.now() - t0) / 600) / 100, games: gameCount, heapMB: Math.round((cm.JSHeapUsedSize / 1048576) * 10) / 10, heapTotalMB: Math.round((cm.JSHeapTotalSize / 1048576) * 10) / 10, nodes: cm.Nodes, documents: dc.documents, listeners: cm.JSEventListeners, frames: cm.Frames, workersPage: p.workers().length, ...v, ...pm, u, genServed });
  console.log(JSON.stringify(points.at(-1)));
}
clearInterval(feeder);
await ctx.close();
server.kill();
gen.close();
const med = (xs) => { const s = xs.filter((x) => x != null).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const k = Math.max(1, Math.floor(points.length / 5));
const cmp = (f) => ({ first: med(points.slice(0, k).map(f)), last: med(points.slice(-k).map(f)), max: Math.max(...points.map((x) => f(x) ?? 0)) });
const summary = { layout, minutes, speedMs: speed, games: gameCount, distinctGames: games.size, genServed, equivalentHoursAt500ms: Math.round(((minutes * 60_000 / speed) * 500) / 360_000) / 10, heapMB: cmp((x) => x.heapMB), nodes: cmp((x) => x.nodes), documents: cmp((x) => x.documents), listeners: cmp((x) => x.listeners), privMB: cmp((x) => x.privMB), rendererMB: cmp((x) => x.byType?.renderer), gpuMB: cmp((x) => x.byType?.["gpu-process"]), browserMB: cmp((x) => x.byType?.browser), p95: cmp((x) => x.p95), errors };
// 増え続けていないか：温まった後（真ん中の 2 割）と最後の 2 割の中央値を比べる。上限は §3.10 の実測（レンダラー +3%・ヒープ +0.3 MB）に余裕を見たもの
const mid = points.slice(Math.floor(points.length * 0.4), Math.floor(points.length * 0.6));
const tail = points.slice(-k);
const m = (xs, f) => med(xs.map(f));
const judge = {
  heap: { mid: m(mid, (x) => x.heapMB), last: m(tail, (x) => x.heapMB), limit: "最後 ≤ 真ん中 × 1.25 + 2 MB" },
  renderer: { mid: m(mid, (x) => x.byType?.renderer), last: m(tail, (x) => x.byType?.renderer), limit: "最後 ≤ 真ん中 × 1.10" },
  nodes: { max: summary.nodes.max, limit: "≤ 60,000" },
  listeners: { max: summary.listeners.max, limit: "≤ 1,000" },
};
const bad = [];
if (judge.heap.last > judge.heap.mid * 1.25 + 2) bad.push("heap");
if (judge.renderer.mid && judge.renderer.last > judge.renderer.mid * 1.1) bad.push("renderer");
if (judge.nodes.max > 60000) bad.push("nodes");
if (judge.listeners.max > 1000) bad.push("listeners");
if (errors.length > 0) bad.push("errors");
summary.judge = { ...judge, bad };
writeFileSync(out, JSON.stringify({ summary, points }, null, 1));
console.log(JSON.stringify(summary));
rmSync(run, { recursive: true, force: true });
rmSync(udd, { recursive: true, force: true });
process.exit(args.get("judge") && bad.length > 0 ? 1 : 0);
