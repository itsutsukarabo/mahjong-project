// BGM の CPU の使用率を測る（STREAM_UI §3.9）。配信のサーバーを起動しておいてから：
//   node scripts/measure-bgm.mjs http://127.0.0.1:5181/ [秒（既定 60）]
// Playwright の Chromium を、OBS と同じ「操作なしで音を出せる」設定で起動し、BGM なし（bgm=0）・ありを交互に 2 回ずつ、
// ブラウザの全プロセスの CPU 時間（Windows の Win32_Process）から使用率を出す。最初の 8 秒（立ち上がり）は除く
import { execSync } from "node:child_process";
import { cpus } from "node:os";
import { chromium } from "@playwright/test";

const base = process.argv[2] ?? "http://127.0.0.1:5180/";
const secs = Number(process.argv[3] ?? 60);

/** root とその子孫のプロセスの CPU 時間（秒） */
function cpuOf(root) {
  const out = execSync(`powershell -NoProfile -Command "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,KernelModeTime,UserModeTime | ConvertTo-Json -Compress"`, { maxBuffer: 1 << 26 }).toString();
  const ps = JSON.parse(out);
  const kids = new Map();
  for (const p of ps) {
    if (!kids.has(p.ParentProcessId)) kids.set(p.ParentProcessId, []);
    kids.get(p.ParentProcessId).push(p);
  }
  let t = 0;
  const st = [ps.find((p) => p.ProcessId === root)].filter(Boolean);
  while (st.length) {
    const p = st.pop();
    t += (Number(p.KernelModeTime) + Number(p.UserModeTime)) / 1e7;
    for (const k of kids.get(p.ProcessId) ?? []) st.push(k);
  }
  return t;
}

async function measure(query) {
  const srv = await chromium.launchServer({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const pid = srv.process().pid;
  const b = await chromium.connect(srv.wsEndpoint());
  const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
  await p.goto(base + query);
  await p.waitForTimeout(8000);
  const state = await p.evaluate(() => window.__bgm?.info.state ?? "off");
  const c0 = cpuOf(pid);
  const t0 = Date.now();
  await p.waitForTimeout(secs * 1000);
  const pct = ((cpuOf(pid) - c0) / ((Date.now() - t0) / 1000)) * 100;
  await b.close();
  await srv.close();
  return { query, state, oneCore: `${pct.toFixed(1)}%`, allCores: `${(pct / cpus().length).toFixed(2)}%` };
}

/** 機械の速さ（perf.spec.ts の machineBench と同じ処理。2 回目以降の中央値、ms。PC が重い日の値と分かるように一緒に出す） */
async function machineBench() {
  const b = await chromium.launch();
  const p = await b.newPage();
  const ms = await p.evaluate(() => {
    const once = () => {
      const t = performance.now();
      const a = [];
      for (let i = 0; i < 200_000; i++) a.push((i * 7919) % 100_003);
      a.sort((x, y) => x - y);
      let s = "";
      for (let i = 0; i < 20_000; i++) s += String.fromCharCode(48 + (a[i] % 40));
      const box = document.createElement("div");
      for (let i = 0; i < 2000; i++) {
        const d = document.createElement("div");
        d.textContent = s.slice(i, i + 8);
        box.appendChild(d);
      }
      document.body.appendChild(box);
      const h = box.offsetHeight;
      box.remove();
      return performance.now() - t + (h < 0 ? 1 : 0);
    };
    once();
    const xs = Array.from({ length: 5 }, once).sort((x, y) => x - y);
    return Math.round(xs[2] * 10) / 10;
  });
  await b.close();
  return ms;
}

// BGM なし・合成音（?bgm=synth）・楽器の録音（既定、2026-12-11）を 2 回ずつ
const res = [];
const before = await machineBench();
for (const q of ["?bgm=0", "?bgm=synth&bgmseed=11", "?bgmseed=11", "?bgm=0", "?bgm=synth&bgmseed=12", "?bgmseed=12"]) res.push(await measure(q));
const after = await machineBench();
console.log(`${cpus()[0].model.trim()}・${cpus().length} スレッド・${secs} 秒・機械の速さ ${before}ms → ${after}ms`);
console.table(res);
