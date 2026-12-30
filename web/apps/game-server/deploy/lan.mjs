#!/usr/bin/env node
// 家の中の端末で試す台本（GAME_UI §10.2.16、手順書は docs/spec/GAME_LAN_TRIAL.md。Windows の PC で動かす）。リポジトリの直下で：
//   node web/apps/game-server/deploy/lan.mjs check   ネットワークとファイアウォールを見て、この PC だけで試しに動かす（ほかの機械は受けない）
//   node web/apps/game-server/deploy/lan.mjs start   家の LAN に向けて動かし、URL と合言葉を出す
//   node web/apps/game-server/deploy/lan.mjs status
//   node web/apps/game-server/deploy/lan.mjs stop    記録した PID と起動した時刻・実行ファイルが合うもの 1 つだけを止める（途中の卓があれば止めない。--force で止める）
//   … build   今のコミットから作り直す（start は、作ったものがなければ作る）
// 待ち受けるのは家の LAN の住所 1 つだけ。start は、ネットワークが「プライベート」で、ファイアウォールが「パブリック」で
// node を受けない形のときにだけ動く。設定は見るだけで、変えない。合言葉は起動のたびに作り、画面に出すだけでどこにも残さない
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build, commitNow, out } from "./pack.mjs";

/**
 * @typedef {{ address: string, alias: string, category: string }} Network
 * @typedef {{ name: string, action: string, profiles: string[] }} Rule
 * @typedef {{ started: string, path: string }} Proc
 * @typedef {{
 *   dir: string, port: number, network: () => Network | null, rules: () => Rule[], proc: (pid: number) => Proc | null, kill: (pid: number) => void,
 *   app: (dir: string, again: boolean, say: (s: string) => void) => { to: string, id: string }, say: (s: string) => void,
 *   parent?: number,
 * }} Machine
 * parent：テストだけが渡す。サーバーはこの PID を見ていて、いなくなったら自分で止まる（src/parent-watch.ts）。本物の start（windows）にはないので、
 * オーナーが起動したサーバーは、今までどおりオーナーが止めるまで動く
 * @typedef {{ pid: number, started: string, url: string, release: string }} Running
 */

/** PowerShell の答え（JSON）。「いない」は答えなので、最後に exit 0（付けないと、SilentlyContinue で見つからないだけでも終了コードが 1 になる） @param {string} script */
function ps(script) {
  const text = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}; exit 0`], { encoding: "utf8", windowsHide: true }).trim();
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
    bad.push(`ファイアウォールに、家の中から受ける規則がありません。管理者の PowerShell で：\n    New-NetFirewallRule -DisplayName 'mj-game LAN' -Direction Inbound -Action Allow -Profile Private -RemoteAddress LocalSubnet -Protocol TCP -LocalPort ${windows.port} -Program '${exe}'`);
  return bad;
}

/** プロセスの起動した時刻と実行ファイル。いなければ null @param {number} pid @returns {Proc | null} */
function proc(pid) {
  return ps(`$p = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue; if ($p) { @{ started = $p.StartTime.ToUniversalTime().ToString('o'); path = $p.Path } | ConvertTo-Json -Compress }`);
}

/** 作ってある形（app/）。なければ作る @param {string} dir @param {boolean} again @param {(s: string) => void} say */
function app(dir, again, say) {
  const to = join(dir, "app");
  if (again || !existsSync(join(to, "release.json"))) {
    say("画面とサーバーを作っています（1 分ほど）…");
    const work = join(dir, "work");
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true });
    const { root } = build(work);
    rmSync(to, { recursive: true, force: true });
    renameSync(root, to);
    rmSync(work, { recursive: true, force: true });
  }
  const r = JSON.parse(readFileSync(join(to, "release.json"), "utf8"));
  if (r.commit !== commitNow()) say(`注意：作ってあるのは ${r.id}（今のコミットとは違う）。新しくするなら build`);
  return { to, id: r.id };
}

/** この PC（Windows）。テストでは一部を替える @type {Machine} */
export const windows = {
  dir: join(out, "lan"),
  port: 8800,
  network,
  rules,
  proc,
  // 照合した PID 1 つだけを止める（/T を付けない。オーナー 2026-12-30）。サーバーは子のプロセスを作らない（AI は worker_threads、
  // src/models.ts）ので、木ごと止める要はない。サーバーが子のプロセスを作るようになったら、止め方を考え直すこと
  // （tests/lan.test.ts の「the server makes no child processes」が落ちて知らせる）
  kill: (pid) => void execFileSync("taskkill", ["/PID", String(pid), "/F"], { stdio: "ignore", windowsHide: true }),
  app,
  say: (s) => console.log(s),
};

/**
 * 記録したサーバーを止める。止める直前に、起動した時刻と実行ファイルをもう一度照合し、違えば止めずに例外（オーナー 2026-12-30）
 * @param {Machine} m @param {Running} r
 */
export function killChecked(m, r) {
  const p = m.proc(r.pid);
  if (p === null || p.started !== r.started || p.path !== process.execPath)
    throw new Error(`止めませんでした：PID ${r.pid} は記録したサーバーではありません（記録：起動 ${r.started}、${process.execPath}／今：${p ? `起動 ${p.started}、${p.path}` : "いない"}）`);
  m.kill(r.pid);
}

/** @param {string} cmd @param {Machine} m @param {boolean} [force] 途中の卓があっても止める */
export async function lan(cmd, m, force = false) {
  const record = join(m.dir, "running.json");
  const logFile = join(m.dir, "server.log");
  // 対局の記録（GAME_UI §10.2.20）。app/ の外なので、build しても残る
  const games = join(m.dir, "games");
  // 待機中の部屋と通算成績（記録の隣。止めて起動し直しても部屋に戻れる）
  const roomsDir = join(m.dir, "rooms");
  // 学習した AI（GAME_UI §10.2.19）：下にモデルのフォルダを置けば使う。なければ RuleBot だけ。これも app/ の外
  const models = join(m.dir, "models");
  const hasAi = existsSync(models) && readdirSync(models).length > 0;
  /** 動かしたサーバーが読み込んだ AI（起動の行から。フォルダの名前ではなく、manifest の名前） */
  const aiText = () => {
    const loaded = readFileSync(logFile, "utf8").match(/, models (.+)/)?.[1];
    return loaded ? `${loaded.trim().replaceAll(" ", "・")} と RuleBot` : `RuleBot だけ（学習した AI を使うなら ${models} にモデルのフォルダを置く）`;
  };

  /** 動いていれば、その記録。PID が、記録した時刻に起動したそのプロセスのときだけ（PC を起動し直した後などに、番号だけ同じ別のものを止めない） @returns {Running | null} */
  const running = () => {
    if (!existsSync(record)) return null;
    const r = /** @type {Running} */ (JSON.parse(readFileSync(record, "utf8")));
    const p = m.proc(r.pid);
    return p !== null && p.started === r.started && p.path === process.execPath ? r : null;
  };

  /** @param {string} url @returns {Promise<{ release: string, playing: number, sockets: number, records?: object | null } | null>} */
  const statusOf = async (url) => {
    try {
      const r = await fetch(`${url}status`, { signal: AbortSignal.timeout(2000) });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  };

  /** 止めて、もう答えないことまで見る。止めたものの URL（なければ null） */
  const stop = async () => {
    const r = running();
    if (r) {
      killChecked(m, r);
      for (let i = 0; running() || (await statusOf(r.url)); i++) {
        if (i >= 20) throw new Error(`止まりません（PID ${r.pid}、${r.url}）`);
        await new Promise((x) => setTimeout(x, 250));
      }
    }
    rmSync(record, { force: true });
    return r?.url ?? null;
  };

  /** 起動して、答えるまで待つ @param {{ to: string, id: string }} a @param {string} host @param {string} password @param {boolean} selfOnly */
  const launch = async (a, host, password, selfOnly) => {
    mkdirSync(m.dir, { recursive: true });
    const log = openSync(logFile, "w");
    const child = spawn(process.execPath, [join(a.to, "main.js")], {
      cwd: a.to,
      detached: true,
      windowsHide: true,
      stdio: ["ignore", log, log],
      env: { ...process.env, MJ_GS_HOST: host, MJ_GS_PORT: String(m.port), MJ_GS_ORIGIN: "", MJ_GS_HOST_PASSWORD: password, MJ_GS_PAGES: join(a.to, "pages"), MJ_GS_LOGS: games, MJ_GS_ROOMS: roomsDir, MJ_GS_MODELS: hasAi ? models : "", MJ_GS_SELF_ONLY: selfOnly ? "1" : "", MJ_GS_TEST_NO_WAIT: "", MJ_GS_TEST_SEED: "", MJ_GS_PARENT_PID: m.parent ? String(m.parent) : "" },
    });
    closeSync(log);
    child.unref();
    const url = `http://${host}:${m.port}/`;
    const p = child.pid ? m.proc(child.pid) : null;
    if (child.pid && p) writeFileSync(record, JSON.stringify({ pid: child.pid, started: p.started, url, release: a.id }));
    // 同じ番号をほかのものが使っていれば、自分の子は起動できずに終わる。答えたのが自分の子かは、子が生きていることでも見る
    for (let i = 0; i < 40 && running(); i++) {
      if ((await statusOf(url))?.release === a.id && running()) return url;
      await new Promise((r) => setTimeout(r, 250));
    }
    await stop();
    throw new Error(`サーバーが答えません。記録（${logFile}）：\n${readFileSync(logFile, "utf8")}`);
  };

  const now = running();
  if (cmd === "status") {
    const s = now && (await statusOf(now.url));
    return m.say(now ? `動いています：${now.url}（PID ${now.pid}、版 ${now.release}、対局の途中 ${s?.playing ?? "?"} 卓、つながっている画面 ${s?.sockets ?? "?"}）` : "動いていません");
  }
  if (cmd === "stop") {
    // 止め方は強制終了なので、途中の対局は記録に残らない
    const playing = (now && (await statusOf(now.url))?.playing) || 0;
    if (playing && !force) throw new Error(`対局の途中です（${playing} 卓）。今止めると、その対局の記録は残りません。終わってからか、stop --force で止めてください（まだ動いています）`);
    const url = await stop();
    return m.say(url ? `止めました（${url} は、もう答えません）` : "動いていません（止めるものはありません）");
  }
  if (!["check", "start", "build"].includes(cmd)) throw new Error("使い方：lan.mjs check ／ start ／ status ／ stop ／ build");
  if (now) throw new Error(`もう動いています（${now.url}、PID ${now.pid}）。先に stop`);
  if (cmd === "build") return void m.app(m.dir, true, m.say);

  const n = m.network();
  const bad = problems(n, m.rules(), process.execPath);
  if (n) m.say(`この PC の住所 ${n.address}（${n.alias}、${n.category === "Private" ? "プライベート" : n.category === "Public" ? "パブリック" : n.category}）`);
  for (const b of bad) m.say(`✗ ${b}`);
  if (!bad.length) m.say("✓ ネットワークは「プライベート」、ファイアウォールは「プライベート」だけで受ける形です");
  if (cmd === "start" && bad.length) throw new Error("上を直してから、もう一度 start してください（まだ何も動かしていません）");
  if (!n) throw new Error("ネットワークにつないでから、もう一度");
  const a = m.app(m.dir, false, m.say);
  const password = randomBytes(18).toString("base64url");
  if (cmd === "check") {
    for (const host of new Set(["127.0.0.1", n.address])) {
      const url = await launch(a, host, password, true);
      try {
        const page = await fetch(`${url}game.html`);
        if (!page.ok) throw new Error(`${url} が画面を配れません（${page.status}）`);
        m.say(`✓ ${url} で動き、画面を配れました（この PC からだけ）`);
      } finally {
        await stop();
      }
    }
    if (bad.length) throw new Error("start の前に、✗ を直してください");
    m.say(`AI：${aiText()}`);
    return m.say("start で始められます");
  }
  const url = await launch(a, n.address, password, false);
  const kept = (await statusOf(url))?.records;
  m.say(`\n動いています（PID ${running()?.pid}、版 ${a.id}）\n  この PC で開く：${url}\n  部屋を作る合言葉：${password}\n  ほかの端末：この PC で部屋を作って出てきた「招待」の URL を開く\n  手順：docs/spec/GAME_LAN_TRIAL.md\n  AI：${aiText()}\n  対局の記録：${kept ? games : "この版は残しません（作り直した版から）"}\n終わったら必ず：node web/apps/game-server/deploy/lan.mjs stop`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  (process.platform === "win32" ? lan(process.argv[2] ?? "", windows, process.argv.includes("--force")) : Promise.reject(new Error("Windows の PC 用の台本です"))).catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
