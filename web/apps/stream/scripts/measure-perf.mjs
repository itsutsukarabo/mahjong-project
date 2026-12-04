// 配信画面の重さを実際の環境で測る（STREAM_UI §3.10）。配信のサーバー（--perf-log 付き）を起動しておいてから：
//   node scripts/measure-perf.mjs --url "http://127.0.0.1:5181/?perflog=1&perflabel=chrome" --minutes 10 --out <結果.json> [--trace <trace.json>] [--headless]
//     自分で Chrome（入っていなければ Playwright の Chromium）を画面ありで開き、その間のプロセスを測る
//     --chrome-args="--disable-gpu-vsync" のように Chrome の起動の引数を足せる（GPU の取り合いの対策を試す）
//   node scripts/measure-perf.mjs --obs --minutes 10 --out <結果.json>
//     ブラウザは開かず、動いている OBS（obs64.exe とその子のブラウザソース）を測る。OBS のブラウザソースの URL に
//     ?perflog=1&perflabel=obs を付けておくと、画面の側のコマの時間は配信のサーバーの --perf-log に入る
// 測るもの：10 秒ごとに、そのプロセスの木の CPU（1 コアに対する %、CPU 時間の差から）・GPU（Windows の GPU Engine の
// 使用率をプロセスごとに足したもの、3D のエンジン）・メモリ（Working Set の合計）と、GPU 全体（nvidia-smi：使用率・VRAM）
import { execSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { chromium } from "@playwright/test";

const args = new Map();
for (let i = 2; i < process.argv.length; i++) {
  const raw = process.argv[i].replace(/^--/, "");
  const eq = raw.indexOf("=");
  if (eq > 0) args.set(raw.slice(0, eq), raw.slice(eq + 1));
  else args.set(raw, process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[++i] : "1");
}
const minutes = Number(args.get("minutes") ?? 10);
const out = args.get("out") ?? "perf-result.json";
const obs = args.has("obs");

const ps = (cmd) => execSync(`powershell -NoProfile -Command "${cmd}"`, { maxBuffer: 1 << 26 }).toString();
const procs = () => JSON.parse(ps("Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,KernelModeTime,UserModeTime,WorkingSetSize | ConvertTo-Json -Compress"));
/** root（複数可）とその子孫 */
function tree(all, roots) {
  const kids = new Map();
  for (const p of all) {
    if (!kids.has(p.ParentProcessId)) kids.set(p.ParentProcessId, []);
    kids.get(p.ParentProcessId).push(p);
  }
  const outp = [];
  const st = all.filter((p) => roots.includes(p.ProcessId));
  while (st.length) {
    const p = st.pop();
    outp.push(p);
    for (const k of kids.get(p.ProcessId) ?? []) st.push(k);
  }
  return outp;
}
function gpuByPid() {
  const rows = JSON.parse(ps("Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | Select-Object Name,UtilizationPercentage | ConvertTo-Json -Compress") || "[]");
  const m = new Map();
  for (const r of rows) {
    const g = /pid_(\d+)_.*engtype_3D/.exec(r.Name);
    if (g) m.set(Number(g[1]), (m.get(Number(g[1])) ?? 0) + Number(r.UtilizationPercentage));
  }
  return m;
}
function nvsmi() {
  try {
    const [u, used, total] = execSync("nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits").toString().trim().split(",").map(Number);
    return { gpuUtil: u, vramUsedMB: used, vramTotalMB: total };
  } catch {
    return null;
  }
}

let browser = null;
let server = null;
let page = null;
let roots;
if (obs) {
  roots = procs().filter((p) => p.Name === "obs64.exe").map((p) => p.ProcessId);
  if (roots.length === 0) throw new Error("OBS (obs64.exe) is not running");
} else {
  const url = args.get("url");
  if (!url) throw new Error("--url is required");
  const launch = { headless: args.has("headless"), args: ["--autoplay-policy=no-user-gesture-required", "--mute-audio", ...(args.get("chrome-args") ?? "").split(" ").filter(Boolean)] };
  try {
    server = await chromium.launchServer({ ...launch, channel: "chrome" });
  } catch {
    server = await chromium.launchServer(launch);
  }
  roots = [server.process().pid];
  browser = await chromium.connect(server.wsEndpoint());
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  page = await ctx.newPage();
  await page.goto(url);
  await page.waitForTimeout(8000);
}

const samples = [];
let prev = null;
const t0 = Date.now();
let traced = false;
while (Date.now() - t0 < minutes * 60_000) {
  const all = procs();
  const mine = tree(all, roots);
  const gpu = gpuByPid();
  const cpu = mine.reduce((a, p) => a + (Number(p.KernelModeTime) + Number(p.UserModeTime)) / 1e7, 0);
  const now = Date.now();
  if (prev) {
    samples.push({
      t: now - t0,
      cpuPctOneCore: Math.round(((cpu - prev.cpu) / ((now - prev.now) / 1000)) * 1000) / 10,
      gpu3dPct: Math.round(mine.reduce((a, p) => a + (gpu.get(p.ProcessId) ?? 0), 0) * 10) / 10,
      memMB: Math.round(mine.reduce((a, p) => a + Number(p.WorkingSetSize), 0) / 1048576),
      procs: mine.length,
      ...nvsmi(),
    });
  }
  prev = { cpu, now };
  // 最初の 1 分の後に 15 秒だけ Performance のトレースを取る（Chrome の Performance パネルで開ける）
  if (page && args.get("trace") && !traced && now - t0 > 60_000) {
    traced = true;
    await browser.startTracing(page, { path: args.get("trace"), screenshots: false, categories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame", "toplevel", "blink", "v8.execute", "disabled-by-default-v8.cpu_profiler"] });
    await new Promise((r) => setTimeout(r, 15_000));
    await browser.stopTracing();
  }
  await new Promise((r) => setTimeout(r, 10_000));
}
const pagePerf = page ? await page.evaluate(() => window.__perf?.history ?? []) : [];
if (browser) await browser.close();
if (server) await server.close();

const avg = (xs) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);
const maxOf = (xs) => (xs.length ? Math.max(...xs) : null);
const vis = pagePerf.filter((s) => !s.hidden);
const summary = {
  mode: obs ? "obs" : "browser",
  minutes,
  cpu: `${cpus()[0].model.trim()} / ${cpus().length} threads`,
  procCpuPctOneCore: { avg: avg(samples.map((s) => s.cpuPctOneCore)), max: maxOf(samples.map((s) => s.cpuPctOneCore)) },
  procGpu3dPct: { avg: avg(samples.map((s) => s.gpu3dPct)), max: maxOf(samples.map((s) => s.gpu3dPct)) },
  procMemMB: { first: samples[0]?.memMB, last: samples.at(-1)?.memMB, max: maxOf(samples.map((s) => s.memMB)) },
  gpuAll: { utilAvg: avg(samples.map((s) => s.gpuUtil).filter((x) => x != null)), vramUsedMaxMB: maxOf(samples.map((s) => s.vramUsedMB).filter((x) => x != null)), vramTotalMB: samples[0]?.vramTotalMB },
  page: vis.length
    ? {
        windows: vis.length,
        fpsAvg: avg(vis.map((s) => s.fps)),
        p50Avg: avg(vis.map((s) => s.p50)),
        p95Avg: avg(vis.map((s) => s.p95)),
        p95Worst: maxOf(vis.map((s) => s.p95)),
        p99Worst: maxOf(vis.map((s) => s.p99)),
        frameMax: maxOf(vis.map((s) => s.max)),
        over50Total: vis.reduce((a, s) => a + s.over50, 0),
        longTasksTotal: vis.reduce((a, s) => a + s.longTasks, 0),
        longMax: maxOf(vis.map((s) => s.longMax)),
        heapMB: { first: vis[0]?.heapMB, last: vis.at(-1)?.heapMB },
        nodes: { first: vis[0]?.nodes, last: vis.at(-1)?.nodes },
        // 30ms 以上かかった画面の仕事（名前 → 回数・一番長い ms）
        slow: vis.reduce((acc, w) => {
          for (const [k, v] of Object.entries(w.slow ?? {})) {
            const e = (acc[k] ??= { n: 0, max: 0 });
            e.n += v.n;
            e.max = Math.max(e.max, v.max);
          }
          return acc;
        }, {}),
      }
    : null,
};
writeFileSync(out, JSON.stringify({ summary, samples, pagePerf }, null, 1));
console.log(JSON.stringify(summary, null, 1));
