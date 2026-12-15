// 長い測り（soak-mem.mjs）のための Chrome の起動と操作。Playwright は使わず、DevTools の口（CDP）に直につなぐ。
// 理由：Playwright はページごとに Network.enable を送り、Chrome は届いた通信の中身（1 局の牌譜と注釈で数 MB）をレンダラーの中に
// 控え続ける。長い測りではそれが「配信の画面のメモリの増え」に見える（2026-12-16、STREAM_UI §3.10）。
// ここでは Network を使わないので、ふつうに開いた配信の画面と同じメモリになる。Network.enable を足さないこと（tests/raw-chrome.spec.ts）
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Chrome を 1 つ起動し、1 枚のページにつなぐ。udd：自分だけの user-data-dir（プロセスの見分けに使う） */
export async function openRawChrome({ executablePath, udd, width = 1920, height = 1080, initScript = null }) {
  const flags = ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${udd}`, "--no-first-run", "--no-default-browser-check", "--mute-audio", "--autoplay-policy=no-user-gesture-required", "--js-flags=--expose-gc", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling", "--disable-extensions", "--disable-sync", "--disable-background-networking", `--window-size=${width},${height}`];
  if (process.platform === "linux") flags.push("--no-sandbox");
  const proc = spawn(executablePath, [...flags, "about:blank"], { stdio: "ignore" });
  const portFile = join(udd, "DevToolsActivePort");
  for (let i = 0; !(existsSync(portFile) && readFileSync(portFile, "utf8").includes("\n")); i++) {
    if (i > 150 || proc.exitCode !== null) throw new Error("chrome did not start");
    await sleep(200);
  }
  const port = readFileSync(portFile, "utf8").split("\n")[0];
  let target;
  for (let i = 0; !target && i < 50; i++) {
    target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === "page");
    if (!target) await sleep(100);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, x) => ((ws.onopen = r), (ws.onerror = x)));
  let id = 0;
  const waiting = new Map();
  const errors = [];
  let trace = null;
  const closed = (why) => {
    for (const [, x] of waiting.values()) x(new Error(why));
    waiting.clear();
  };
  ws.onclose = () => closed("chrome closed");
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) {
      const [ok, ng] = waiting.get(d.id) ?? [];
      waiting.delete(d.id);
      if (d.error) ng?.(new Error(d.error.message));
      else ok?.(d.result);
    } else if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
    else if (d.method === "Tracing.dataCollected") trace?.events.push(...d.params.value);
    else if (d.method === "Tracing.tracingComplete") trace?.done();
  };
  const send = (method, params = {}) =>
    new Promise((ok, ng) => {
      if (ws.readyState !== WebSocket.OPEN) return ng(new Error("chrome closed"));
      waiting.set(++id, [ok, ng]);
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send("Runtime.enable");
  await send("Performance.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  if (initScript) await send("Page.addScriptToEvaluateOnNewDocument", { source: `(${initScript})()` });
  const evaluate = async (f) => {
    const r = await send("Runtime.evaluate", { expression: `(${f})()`, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  return {
    pid: proc.pid,
    errors,
    send,
    evaluate,
    goto: (url) => send("Page.navigate", { url }),
    async waitFor(f, timeout = 60_000) {
      for (const t = Date.now(); ; await sleep(200)) {
        if (await evaluate(f).catch(() => false)) return;
        if (Date.now() - t > timeout) throw new Error("waitFor timed out");
      }
    },
    /** レンダラーのメモリの内訳（MB）。buffer：文字列・通信の中身の置き場。予備のレンダラー（ページなし・大きさは変わらない）も含めて足す */
    async breakdown() {
      trace = { events: [], done: () => {} };
      const done = new Promise((r) => (trace.done = r));
      await send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { recordMode: "recordAsMuchAsPossible", includedCategories: ["disabled-by-default-memory-infra"], excludedCategories: ["*"], memoryDumpConfig: { triggers: [] } } });
      await send("Tracing.requestMemoryDump", { levelOfDetail: "detailed" });
      await send("Tracing.end");
      await done;
      const per = {};
      for (const e of trace.events) if (e.args?.dumps?.allocators) Object.assign((per[e.pid] ??= {}), e.args.dumps.allocators);
      trace = null;
      const size = (al, k) => parseInt(al[k]?.attrs?.size?.value ?? "0", 16) / 1048576;
      const all = Object.values(per).filter((al) => size(al, "blink_gc") > 0);
      const mb = (k) => Math.round(all.reduce((a, al) => a + size(al, k), 0) * 10) / 10;
      return { buffer: mb("partition_alloc/partitions/buffer"), v8: mb("v8"), blinkGc: mb("blink_gc"), malloc: mb("malloc") };
    },
    async close() {
      const gone = new Promise((r) => (proc.exitCode !== null ? r() : proc.once("exit", r)));
      await send("Browser.close").catch(() => {});
      await Promise.race([gone, sleep(5000).then(() => proc.kill())]);
      ws.close();
    },
  };
}
