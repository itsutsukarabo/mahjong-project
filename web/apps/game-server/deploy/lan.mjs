#!/usr/bin/env node
// 家の中の 2 台で試す台本（GAME_UI §10.2.16。Windows の PC で動かす）。リポジトリの直下で：
//   node web/apps/game-server/deploy/lan.mjs check   ネットワークとファイアウォールを見て、この PC だけで試しに動かす（ほかの機械は受けない）
//   node web/apps/game-server/deploy/lan.mjs start   家の LAN に向けて動かし、URL と合言葉を出す
//   node web/apps/game-server/deploy/lan.mjs status
//   node web/apps/game-server/deploy/lan.mjs stop    記録した PID と起動した時刻が合うものだけを、木ごと止める
//   … build   今のコミットから作り直す（start は、作ったものがなければ作る）
// 待ち受けるのは家の LAN の住所 1 つだけ。start は、ネットワークが「プライベート」で、ファイアウォールが「パブリック」で
// node を受けない形のときにだけ動く。設定は見るだけで、変えない。合言葉は起動のたびに作り、画面に出すだけでどこにも残さない
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build, commitNow, out } from "./pack.mjs";

const PORT = 8800;
const dir = join(out, "lan");
const record = join(dir, "running.json");
const logFile = join(dir, "server.log");

/**
 * @typedef {{ address: string, alias: string, category: string }} Network
 * @typedef {{ name: string, action: string, profiles: string[] }} Rule
 * @typedef {{ pid: number, started: string, url: string, release: string }} Running
 */

/** PowerShell の答え（JSON） @param {string} script */
function ps(script) {
  const text = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`], { encoding: "utf8", windowsHide: true }).trim();
  return text ? JSON.parse(text) : null;
}

/** インターネットへの出口になっているネットワーク（家の LAN）。VPN・仮想のものは出口ではないので選ばれない @returns {Network | null} */
function network() {
  return ps(`
    $r = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -AddressFamily IPv4 | Sort-Object { $_.RouteMetric + (Get-NetIPInterface -InterfaceIndex $_.InterfaceIndex -AddressFamily IPv4).InterfaceMetric } | Select-Object -First 1
    if ($r) {
      $a = Get-NetIPAddress -InterfaceIndex $r.InterfaceIndex -AddressFamily IPv4 | Select-Object -First 1
      $p = Get-NetConnectionProfile -InterfaceIndex $r.InterfaceIndex
      @{ address = $a.IPAddress; alias = $a.InterfaceAlias; category = [string]$p.NetworkCategory } | ConvertTo-Json -Compress
    }`);
}

/** この node.exe についての、受ける向きの生きている規則 @returns {Rule[]} */
function rules() {
  const exe = process.execPath.replaceAll("'", "''");
  const r = ps(`
    $x = @(Get-NetFirewallApplicationFilter -Program '${exe}' -ErrorAction SilentlyContinue | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Enabled -eq 'True' } | ForEach-Object { @{ name = $_.DisplayName; action = [string]$_.Action; profiles = @(([string]$_.Profile) -split ',\\s*') } })
    ConvertTo-Json -Compress -Depth 4 -InputObject $x`);
  return r ?? [];
}

/**
 * 家の LAN に向けて動かしてよいか。だめなら、直し方を書いた文の列
 * @param {Network | null} n @param {Rule[]} rs @param {string} exe
 */
export function problems(n, rs, exe) {
  if (!n) return ["家のネットワークにつながっていません"];
  const bad = [];
  if (n.category !== "Private")
    bad.push(`ネットワーク「${n.alias}」が「${n.category === "Public" ? "パブリック" : n.category}」です。家の Wi-Fi なら、Windows の「設定」→「ネットワークとインターネット」→ つないでいる Wi-Fi の「プロパティ」で「プライベート ネットワーク」を選んでください（外の Wi-Fi なら、そのままにして、ここでは動かさないでください）`);
  const on = (/** @type {Rule} */ r, /** @type {string} */ p) => r.profiles.includes(p) || r.profiles.includes("Any");
  const open = rs.filter((r) => r.action === "Allow" && on(r, "Public"));
  if (open.length) {
    const names = [...new Set(open.map((r) => r.name))];
    bad.push(`ファイアウォールが「パブリック」のネットワークでも node を受ける形です（${names.join("、")}）。管理者の PowerShell で：\n${names.map((x) => `    Set-NetFirewallRule -DisplayName '${x.replaceAll("'", "''")}' -Profile Private`).join("\n")}`);
  }
  if (rs.some((r) => r.action === "Block" && on(r, "Private"))) bad.push("ファイアウォールに「プライベート」で node を断る規則があります（断る方が勝つので、もう 1 台からつながりません）。「Windows Defender ファイアウォール」の「受信の規則」で、その node の規則を無効にしてください");
  else if (!rs.some((r) => r.action === "Allow" && on(r, "Private")))
    bad.push(`ファイアウォールに、家の中から受ける規則がありません。管理者の PowerShell で：\n    New-NetFirewallRule -DisplayName 'mj-game LAN' -Direction Inbound -Action Allow -Profile Private -RemoteAddress LocalSubnet -Protocol TCP -LocalPort ${PORT} -Program '${exe}'`);
  return bad;
}

/** 記録した PID が、記録した時刻に起動したそのプロセスか（PC を起動し直した後などに、番号だけ同じ別のものを止めない） @param {Running} r */
function alive(r) {
  const p = ps(`$p = Get-Process -Id ${Number(r.pid)} -ErrorAction SilentlyContinue; if ($p) { @{ started = $p.StartTime.ToUniversalTime().ToString('o'); path = $p.Path } | ConvertTo-Json -Compress }`);
  return p !== null && p.started === r.started && p.path === process.execPath;
}

/** @returns {Running | null} 動いていれば、その記録 */
function running() {
  if (!existsSync(record)) return null;
  const r = JSON.parse(readFileSync(record, "utf8"));
  return alive(r) ? r : null;
}

/** 作ってある形（app/）。なければ作る @param {boolean} again */
function app(again) {
  const to = join(dir, "app");
  if (again || !existsSync(join(to, "release.json"))) {
    console.log("画面とサーバーを作っています（1 分ほど）…");
    mkdirSync(dir, { recursive: true });
    const work = join(dir, "work");
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work);
    const { root } = build(work);
    rmSync(to, { recursive: true, force: true });
    renameSync(root, to);
    rmSync(work, { recursive: true, force: true });
  }
  const r = JSON.parse(readFileSync(join(to, "release.json"), "utf8"));
  if (r.commit !== commitNow()) console.log(`注意：作ってあるのは ${r.id}（今のコミットとは違う）。新しくするなら build`);
  return { to, id: r.id };
}

/** 起動して、答えるまで待つ @param {{ to: string, id: string }} a @param {string} host @param {string} password @param {boolean} selfOnly */
async function launch(a, host, password, selfOnly) {
  const log = openSync(logFile, "w");
  const child = spawn(process.execPath, [join(a.to, "main.js")], {
    cwd: a.to,
    detached: true,
    windowsHide: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, MJ_GS_HOST: host, MJ_GS_PORT: String(PORT), MJ_GS_ORIGIN: "", MJ_GS_HOST_PASSWORD: password, MJ_GS_PAGES: join(a.to, "pages"), MJ_GS_SELF_ONLY: selfOnly ? "1" : "", MJ_GS_TEST_NO_WAIT: "" },
  });
  closeSync(log);
  child.unref();
  const url = `http://${host}:${PORT}/`;
  const p = child.pid ? ps(`$p = Get-Process -Id ${child.pid} -ErrorAction SilentlyContinue; if ($p) { @{ started = $p.StartTime.ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress }`) : null;
  if (p) writeFileSync(record, JSON.stringify({ pid: child.pid, started: p.started, url, release: a.id }));
  for (let i = 0; p && i < 40; i++) {
    const s = await statusOf(url);
    if (s?.release === a.id) return url;
    await new Promise((r) => setTimeout(r, 250));
  }
  stop();
  throw new Error(`サーバーが答えません。記録（${logFile}）：\n${readFileSync(logFile, "utf8")}`);
}

/** @param {string} url @returns {Promise<{ release: string, playing: number, sockets: number } | null>} */
async function statusOf(url) {
  try {
    const r = await fetch(`${url}status`, { signal: AbortSignal.timeout(2000) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

/** 止めたら true */
function stop() {
  const r = running();
  if (r) execFileSync("taskkill", ["/PID", String(r.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  rmSync(record, { force: true });
  return r !== null;
}

/** @param {string} cmd */
async function main(cmd) {
  if (process.platform !== "win32") throw new Error("Windows の PC 用の台本です");
  const now = running();
  if (cmd === "status") {
    const s = now && (await statusOf(now.url));
    return console.log(now ? `動いています：${now.url}（PID ${now.pid}、版 ${now.release}、対局の途中 ${s?.playing ?? "?"} 卓、つながっている画面 ${s?.sockets ?? "?"}）` : "動いていません");
  }
  if (cmd === "stop") return console.log(stop() ? "止めました" : "動いていません（止めるものはありません）");
  if (!["check", "start", "build"].includes(cmd)) throw new Error("使い方：lan.mjs check ／ start ／ status ／ stop ／ build");
  if (now) throw new Error(`もう動いています（${now.url}、PID ${now.pid}）。先に stop`);
  if (cmd === "build") return void app(true);

  const n = network();
  const bad = problems(n, rules(), process.execPath);
  if (n) console.log(`この PC の住所 ${n.address}（${n.alias}、${n.category === "Private" ? "プライベート" : n.category === "Public" ? "パブリック" : n.category}）`);
  for (const b of bad) console.log(`✗ ${b}`);
  if (cmd === "start" && bad.length) throw new Error("上を直してから、もう一度 start してください（まだ何も動かしていません）");
  if (!n) process.exit(1);
  const a = app(false);
  const password = randomBytes(18).toString("base64url");
  if (cmd === "check") {
    try {
      for (const host of ["127.0.0.1", n.address]) {
        const url = await launch(a, host, password, true);
        const page = await fetch(`${url}game.html`);
        console.log(`✓ ${url} で動き、画面を配れました（この PC からだけ。${page.status}）`);
        stop();
      }
    } finally {
      stop();
    }
    if (bad.length) throw new Error("start の前に、✗ を直してください");
    return console.log("start で始められます");
  }
  const url = await launch(a, n.address, password, false);
  const r = /** @type {Running} */ (running());
  console.log(`\n動いています（PID ${r.pid}、版 ${r.release}）\n  1 台目（この PC）で開く：${url}\n  部屋を作る合言葉：${password}\n  2 台目：1 台目で部屋を作って出てきた URL を開く\n終わったら必ず：node web/apps/game-server/deploy/lan.mjs stop`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv[2] ?? "").catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
