#!/usr/bin/env node
// 貸しサーバーに置く前の、手元での通しの確かめ（GAME_SERVER_GUIDE §2.11。契約なしでできる所）。リポジトリの直下で：
//   node web/apps/game-server/deploy/rehearse.mjs [out/mj-game-<版>.tar.gz] [--next out/mj-game-<次の版>.tar.gz] [--models <フォルダ>] [--port 8805] [--keep]
// pack が作った 1 つのファイル（なければ out/ の一番新しいもの）を、貸しサーバーと同じ道で確かめる：
//   1. release.mjs の install（sha256 の確かめ・展開・current の付け替え・新しい版が /status で答えるまで待つ）を、一時のフォルダを /opt/mj-game の代わりにして回す
//   2. サーバーは貸しサーバーと同じ形の設定で起動する：MJ_GS_ORIGIN（https）・16 字以上の合言葉・127.0.0.1 だけで待つ（前に Caddy を置く形）、
//      MJ_GS_PAGES・MJ_GS_LOGS・MJ_GS_ROOMS は一時のフォルダの中（mj-game.service の Environment と同じ名前）
//   3. /health・画面（/game.html）・WebSocket の hello（正しい Origin は通り、違う Origin は 403）・部屋を作る（合言葉が違えば断る）
//   4. 同じ版をもう一度入れると断る・前の版がなければ戻せない（release.mjs の決まり）
//   5. 起動したサーバー（この台本が起動して PID を記録した 1 つ）だけを止め、一時のフォルダ（この台本が作ったもの）を消す（--keep なら残す）
//   --next：2 つ目の版を入れ替え、1 つ目に戻す（貸しサーバーの「入れ替える」「戻す」。どちらも /status の版の名前で確かめる）
//   --models：学習したモデルのフォルダ（MJ_GS_MODELS。mj-game.service と同じく包みの外に置く形）
//   Linux では、起動したサーバーの RSS（/proc/<PID>/status の VmRSS、一番高い所は VmHWM）を起動の後と止める前に出す
// 合言葉は起動のたびに作り、どこにも書かない。外にはつながない（127.0.0.1 だけ）。台本は全体で 240 秒たつと自分で止まる
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { WebSocket } from "ws";
import { out } from "./pack.mjs";
import { install, releases, rollback } from "./release.mjs";

const LIMIT_MS = 240_000;
const ORIGIN = "https://mj-game.example";
const PROTOCOL = Number(readFileSync(new URL("../../../packages/engine/src/online.ts", import.meta.url), "utf8").match(/export const ONLINE_PROTOCOL = (\d+);/)?.[1]);

/** out/ の一番新しい包み */
export function newestPack(dir = out) {
  const all = existsSync(dir) ? readdirSync(dir).filter((f) => /^mj-game-.+\.tar\.gz$/.test(f)) : [];
  all.sort((a, b) => statSync(join(dir, a)).mtimeMs - statSync(join(dir, b)).mtimeMs);
  return all.length ? join(dir, /** @type {string} */ (all.at(-1))) : null;
}

/** WebSocket で hello を送り、最初の答えを返す（origin が断られたら "403"） @param {number} port @param {string} origin */
function hello(port, origin, then = /** @type {((ws: WebSocket, m: any) => any) | null} */ (null)) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { origin } });
    const t = setTimeout(() => (ws.terminate(), reject(new Error("WebSocket の答えが 10 秒来ません"))), 10_000);
    ws.on("unexpected-response", (_q, r) => (clearTimeout(t), resolve(String(r.statusCode))));
    ws.on("error", (e) => (clearTimeout(t), reject(e)));
    ws.on("open", () => ws.send(JSON.stringify({ type: "hello", protocol: PROTOCOL, screen: "rehearse" })));
    let first = /** @type {any} */ (null);
    ws.on("message", (b) => {
      const m = JSON.parse(String(b));
      if (first === null) {
        first = m;
        if (!then) return clearTimeout(t), ws.close(), resolve(m);
        return void then(ws, m);
      }
      const r = then?.(ws, m);
      if (r !== undefined) clearTimeout(t), ws.close(), resolve(r);
    });
  });
}

/** Linux の /proc から RSS（MB）。ほかの OS では null @param {number | undefined} pid */
export function rssOf(pid) {
  if (!pid || !existsSync(`/proc/${pid}/status`)) return null;
  const s = readFileSync(`/proc/${pid}/status`, "utf8");
  const mb = (/** @type {string} */ k) => {
    const m = s.match(new RegExp(`^${k}:\\s+(\\d+) kB`, "m"));
    return m ? Math.round(Number(m[1]) / 102.4) / 10 : null;
  };
  return { rss: mb("VmRSS"), peak: mb("VmHWM") };
}

/** @param {string[]} argv */
async function main(argv) {
  const arg = (/** @type {string} */ k, /** @type {string} */ d) => (argv.includes(`--${k}`) ? (argv[argv.indexOf(`--${k}`) + 1] ?? d) : d);
  const file = argv.find((a) => a.endsWith(".tar.gz")) ?? newestPack();
  if (!file) throw new Error("包みがありません。先に pnpm --filter @mj/game-server run pack");
  const next = arg("next", "");
  const models = arg("models", "");
  const port = Number(arg("port", "8805"));
  const keep = argv.includes("--keep");
  const root = mkdtempSync(join(tmpdir(), "mj-rehearse-"));
  const data = join(root, "var");
  mkdirSync(data);
  const password = randomBytes(12).toString("base64url");
  /** @type {import("node:child_process").ChildProcess | null} */
  let child = null;
  const ok = (/** @type {string} */ s) => console.log(`[rehearse] 通った：${s}`);
  const stop = () => {
    if (child && child.exitCode === null) {
      console.log(`[rehearse] 起動したサーバー（PID ${child.pid}）を止めます`);
      child.kill();
    }
    child = null;
  };
  const deadline = setTimeout(() => {
    console.log("[rehearse] 240 秒たったので止めます");
    stop();
    process.exit(3);
  }, LIMIT_MS);
  /** @type {import("./release.mjs").Env} */
  const env = {
    root,
    restart: () => {
      stop();
      const dir = join(root, "current");
      const log = openSync(join(root, "server.log"), "a");
      child = spawn(process.execPath, [join(dir, "main.js")], {
        cwd: dir,
        stdio: ["ignore", log, log],
        env: {
          ...process.env,
          MJ_GS_HOST: "127.0.0.1",
          MJ_GS_PORT: String(port),
          MJ_GS_ORIGIN: ORIGIN,
          MJ_GS_HOST_PASSWORD: password,
          MJ_GS_PAGES: join(dir, "pages"),
          MJ_GS_LOGS: join(data, "games"),
          MJ_GS_ROOMS: join(data, "rooms"),
          MJ_GS_MODELS: models,
        },
      });
      console.log(`[rehearse] サーバーを起動しました（PID ${child.pid}、${new Date().toLocaleTimeString("ja-JP")}、127.0.0.1:${port}）`);
    },
    status: async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/status`, { signal: AbortSignal.timeout(2000) });
        return r.ok ? await r.json() : null;
      } catch {
        return null;
      }
    },
    log: (l) => console.log(`[release] ${l}`),
    waitMs: 30_000,
  };
  try {
    const sha = createHash("sha256").update(readFileSync(file)).digest("hex");
    console.log(`[rehearse] 包み ${file}（sha256 ${sha}）、置き場所 ${root}`);
    const id = await install(env, file, { sha256: sha });
    ok(`install ${id}（/status の版が ${id}）`);
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    if (!health.ok || (await health.text()).trim() !== "ok") throw new Error("/health が ok を返しません");
    ok("/health");
    const page = await fetch(`http://127.0.0.1:${port}/game.html`);
    if (!page.ok || !(await page.text()).includes("<html")) throw new Error(`/game.html が ${page.status}`);
    ok("画面 /game.html");
    const st = /** @type {any} */ (await env.status());
    if (st?.release !== id || st.playing !== 0 || (!models && (st.ai_waits !== null || st.infer !== null))) throw new Error(`/status の中身が違います：${JSON.stringify(st)}`);
    ok(`/status（打っている卓 0・${models ? "モデルあり" : "モデルなし"}）`);
    const mem = () => {
      const r = rssOf(child?.pid);
      if (r) console.log(`[rehearse] RSS ${r.rss} MB（一番高い所 ${r.peak} MB、PID ${child?.pid}）`);
    };
    mem();
    const h = await hello(port, ORIGIN);
    if (h?.type !== "hello" || h.protocol !== PROTOCOL) throw new Error(`hello の答えが違います：${JSON.stringify(h)}`);
    ok(`WebSocket の hello（Origin ${ORIGIN}、版 ${PROTOCOL}）`);
    const bad = await hello(port, "https://other.example");
    if (bad !== "403") throw new Error(`違う Origin が断られません（${JSON.stringify(bad)}）`);
    ok("違う Origin は 403");
    const create = (/** @type {string} */ pw) => hello(port, ORIGIN, (ws, m) => {
      if (m.type === "hello") return void ws.send(JSON.stringify({ type: "create", name: "確かめ", player: randomBytes(16).toString("hex"), password: pw }));
      if (m.type === "entered" || m.type === "rejected") return m.type;
      return undefined;
    });
    const wrong = await create("wrong-password-0000");
    if (wrong !== "rejected") throw new Error(`違う合言葉で部屋を作れました（${wrong}）`);
    const right = await create(password);
    if (right !== "entered") throw new Error(`合言葉で部屋を作れません（${right}）`);
    ok("部屋を作る（違う合言葉は断る）");
    const again = await install(env, file, { sha256: sha }).then(() => null, (e) => String(e.message));
    if (!again?.includes("もう置いてあります")) throw new Error(`同じ版をもう一度入れられました（${again}）`);
    ok("同じ版はもう一度入れない");
    const back = await rollback(env).then(() => null, (e) => String(e.message));
    if (!back?.includes("戻せる前の版がありません")) throw new Error(`前の版がないのに戻しました（${back}）`);
    ok(`前の版がなければ戻さない（置いてある版：${releases(env).join("、")}）`);
    if (next) {
      const sha2 = createHash("sha256").update(readFileSync(next)).digest("hex");
      console.log(`[rehearse] 次の包み ${next}（sha256 ${sha2}）`);
      const id2 = await install(env, next, { sha256: sha2 });
      if (id2 === id || (/** @type {any} */ (await env.status()))?.release !== id2) throw new Error(`入れ替えた版が動いていません（${id2}）`);
      ok(`入れ替える ${id} → ${id2}（/status の版が ${id2}）`);
      mem();
      const was = await rollback(env);
      if ((/** @type {any} */ (await env.status()))?.release !== id) throw new Error(`戻した版が動いていません（${was}）`);
      ok(`戻す ${id2} → ${id}（/status の版が ${id}、置いてある版：${releases(env).join("、")}）`);
      mem();
    }
    console.log("[rehearse] 全部通りました");
  } finally {
    clearTimeout(deadline);
    stop();
    // Windows では止めた直後はファイルを放さないことがある
    await new Promise((r) => setTimeout(r, 500));
    if (keep) console.log(`[rehearse] 置き場所を残しました：${root}（サーバーの記録は server.log）`);
    else rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).then(
    () => process.exit(0),
    (e) => {
      console.error(`[rehearse] 止まりました：${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    },
  );
