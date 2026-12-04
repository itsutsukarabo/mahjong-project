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

const res = [];
for (const q of ["?bgm=0", "?bgmseed=11", "?bgm=0", "?bgmseed=12"]) res.push(await measure(q));
console.log(`${cpus()[0].model.trim()}・${cpus().length} スレッド・${secs} 秒`);
console.table(res);
