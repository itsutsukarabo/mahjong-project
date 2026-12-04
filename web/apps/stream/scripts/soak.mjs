// 長時間の試験（STREAM_UI §3.10）：配信画面を早回しで流し、メモリ（JS のヒープ・DOM の要素の数）が増え続けないか、
// コマの時間がだんだん悪くならないかを見る。配信のサーバーを起動しておいてから：
//   node scripts/soak.mjs --url "http://127.0.0.1:5181/" --minutes 30 --speed 20 --out <結果.json>
// speed は 1 手の間隔（ms）。既定の配信（500ms）の何倍の早さかで「何時間ぶんの再生」になるかを出す。
// 最初の 2 割と最後の 2 割の区間を比べ、ヒープ・DOM・p95 の増え方を出す（GC の揺れがあるので、区間の中央値で比べる）
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const args = new Map();
for (let i = 2; i < process.argv.length; i++) {
  const raw = process.argv[i].replace(/^--/, "");
  const eq = raw.indexOf("=");
  if (eq > 0) args.set(raw.slice(0, eq), raw.slice(eq + 1));
  else args.set(raw, process.argv[++i]);
}
const base = args.get("url") ?? "http://127.0.0.1:5180/";
const minutes = Number(args.get("minutes") ?? 30);
const speed = Number(args.get("speed") ?? 20);
const out = args.get("out") ?? "soak-result.json";

const b = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required", "--mute-audio", "--js-flags=--expose-gc"] });
const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
// メモリは Chrome の正確な値（performance.memory は粗く丸められる）
const cdp = await p.context().newCDPSession(p);
await cdp.send("Performance.enable");
const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
const sep = base.includes("?") ? "&" : "?";
await p.goto(`${base}${sep}speed=${speed}&hold=200&perfsec=10&autolight=0`);
await p.waitForFunction(() => window.__stream && window.__stream.current(), null, { timeout: 60_000 });
const t0 = Date.now();
const points = [];
let games = new Set();
while (Date.now() - t0 < minutes * 60_000) {
  await p.waitForTimeout(30_000);
  // GC の後のヒープ（増え続けるものだけを見るため）
  await p.evaluate(() => window.gc?.());
  const cm = await metrics();
  const v = await p.evaluate(() => {
    const h = window.__perf.history;
    const last = h.slice(-3);
    return {
      domNodes: document.getElementsByTagName("*").length,
      p95: Math.max(0, ...last.map((x) => x.p95)),
      over50: last.reduce((a, x) => a + x.over50, 0),
      longTasks: last.reduce((a, x) => a + x.longTasks, 0),
      current: window.__stream.current(),
      event: window.__stream.event(),
    };
  });
  if (v.current) games.add(v.current);
  // nodes：文書から外れたものも含む Blink の DOM の数（外した要素が残り続けていないか）。listeners：イベントの受け手の数
  points.push({ min: Math.round((Date.now() - t0) / 600) / 100, heapMB: Math.round((cm.JSHeapUsedSize / 1048576) * 10) / 10, nodes: cm.Nodes, listeners: cm.JSEventListeners, ...v });
  console.log(JSON.stringify(points.at(-1)));
}
await b.close();
const med = (xs) => {
  const s = xs.filter((x) => x != null).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};
const k = Math.max(1, Math.floor(points.length / 5));
const first = points.slice(0, k);
const last = points.slice(-k);
const steps = Math.round((minutes * 60_000) / speed);
const summary = {
  minutes,
  speedMs: speed,
  approxSteps: steps,
  equivalentHoursAt500ms: Math.round(((steps * 500) / 3_600_000) * 10) / 10,
  samplesSeen: games.size,
  heapMB: { first: med(first.map((x) => x.heapMB)), last: med(last.map((x) => x.heapMB)), max: Math.max(...points.map((x) => x.heapMB ?? 0)) },
  nodes: { first: med(first.map((x) => x.nodes)), last: med(last.map((x) => x.nodes)), max: Math.max(...points.map((x) => x.nodes)) },
  listeners: { first: med(first.map((x) => x.listeners)), last: med(last.map((x) => x.listeners)) },
  p95: { first: med(first.map((x) => x.p95)), last: med(last.map((x) => x.p95)), worst: Math.max(...points.map((x) => x.p95)) },
  longTasksTotal: points.reduce((a, x) => a + x.longTasks, 0),
  errors,
};
writeFileSync(out, JSON.stringify({ summary, points }, null, 1));
console.log(JSON.stringify(summary, null, 1));
