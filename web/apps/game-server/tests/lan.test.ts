// 家の LAN で試す台本（deploy/lan.mjs）：動かしてよいかの決め方と、check・start・status・stop を本物のサーバーのプロセスで。
// ネットワークとファイアウォールの答えだけをにせものにし、127.0.0.1 で動かす（設定には触らない）
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { soloFlow } from "./player.ts";
import { ONLINE_PROTOCOL } from "@mj/engine/online";
import { WebSocket } from "ws";
import { killChecked, lan, problems, windows } from "../deploy/lan.mjs";
import { fullOf } from "../src/engine.ts";
import { writeFakeModel } from "./fake-model.ts";

const net = (category: string, address = "192.168.0.5") => ({ address, alias: "Wi-Fi", category });
const rule = (action: string, ...profiles: string[]) => ({ name: "Node.js", action, profiles });
const why = (n: Parameters<typeof problems>[0], rs: Parameters<typeof problems>[1]) => problems(n, rs, "C:\\node.exe");

it("runs only on a private network whose firewall takes node on private networks and nowhere else", () => {
  expect(why(net("Private"), [rule("Allow", "Private")])).toEqual([]);
  expect(why(null, [])).toHaveLength(1);
  expect(why(net("Public"), [rule("Allow", "Private")])[0]).toContain("パブリック");
  for (const p of [["Private", "Public"], ["Any"]]) expect(why(net("Private"), [rule("Allow", ...p)]).join()).toContain("Set-NetFirewallRule -DisplayName 'Node.js' -Profile Private");
  expect(why(net("Private"), []).join()).toContain("New-NetFirewallRule");
  expect(why(net("Private"), [rule("Allow", "Public")])).toHaveLength(2);
  expect(why(net("Private"), [rule("Allow", "Private"), rule("Block", "Private")]).join()).toContain("断る規則");
});

describe("check, start, status, stop with a real server", () => {
  const server = join(dirname(fileURLToPath(import.meta.url)), "..");
  let top: string;
  let m: typeof windows;
  let said: string[];
  let n: ReturnType<typeof net>;
  const text = () => said.join("\n");
  const record = () => JSON.parse(readFileSync(join(m.dir, "running.json"), "utf8")) as { pid: number; started: string; url: string };
  // 答えるか。つながらなければ 250 ms おきに 3 回まで聞き直す（検査で重い処理が並ぶと、1 回目のつながりだけが切れることがある：
  // push.sh の検査 2026-12-26 06:37 JST、起動を確かめた直後の 1 回が false）。止めたサーバーは何度聞いても答えない
  const answers = async (url: string) => {
    for (let i = 0; ; i++) {
      if (await fetch(`${url}health`).then((r) => r.ok, () => false)) return true;
      if (i >= 2) return false;
      await new Promise((r) => setTimeout(r, 250));
    }
  };

  beforeAll(() => {
    // まとめたサーバー（ws は、この下からたどって見つかる）。画面は小さな頁で代える
    mkdirSync(join(server, "out"), { recursive: true });
    top = mkdtempSync(join(server, "out", "lan-test-"));
    execFileSync(process.execPath, [join(server, "node_modules", "vite", "bin", "vite.js"), "build", "--logLevel", "error", "--outDir", join(top, "app")], { cwd: server, stdio: "pipe" });
    writeFileSync(join(top, "app", "release.json"), JSON.stringify({ id: "lan-test" }));
    mkdirSync(join(top, "app", "pages"));
    writeFileSync(join(top, "app", "pages", "game.html"), "<p>game</p>");
  });
  afterAll(() => rmSync(top, { recursive: true, force: true }));

  beforeEach(async () => {
    const port = await new Promise<number>((resolve) => {
      const s = createServer().listen(0, "127.0.0.1", () => {
        const p = (s.address() as { port: number }).port;
        s.close(() => resolve(p));
      });
    });
    [said, n] = [[], net("Private", "127.0.0.1")];
    // parent：テストが途中で強く止められても、サーバーが自分で止まる（src/parent-watch.ts。本物の start にはない）
    m = { ...windows, dir: join(top, "lan"), port, network: () => n, rules: () => [rule("Allow", "Private")], app: () => ({ to: join(top, "app"), id: "lan-test" }), say: (s) => void said.push(s), parent: process.pid };
    if (process.platform !== "win32") {
      // CI（Linux）では、プロセスを見る・止める口だけ替える
      m.proc = (pid) => {
        try {
          const started = execFileSync("ps", ["-o", "lstart=,stat=", "-p", String(pid)], { encoding: "utf8" }).trim();
          return started && !/\sZ\S*$/.test(started) ? { started: started.replace(/\s\S+$/, ""), path: process.execPath } : null;
        } catch {
          return null;
        }
      };
      m.kill = (pid) => void process.kill(pid, "SIGKILL");
    }
  });
  afterEach(() => lan("stop", m, true));

  it("start gives the URL and a new long password, status counts the screens, stop ends it and says so", async () => {
    await lan("start", m);
    const { url, pid } = record();
    // テストで動かす本物のサーバーは、この PC の中（127.0.0.1）だけで待ち受ける
    expect(url).toBe(`http://127.0.0.1:${m.port}/`);
    expect(readFileSync(join(m.dir, "server.log"), "utf8")).toContain(`http://127.0.0.1:${m.port}/health`);
    expect(await answers(url)).toBe(true);
    expect(await (await fetch(`${url}game.html`)).text()).toBe("<p>game</p>");
    const pass = text().match(/合言葉：(\S+)/)![1]!;
    expect(pass.length).toBeGreaterThanOrEqual(16);
    expect(text()).toContain(`この PC で開く：${url}`);
    // 合言葉はどのファイルにも残さない
    for (const f of ["running.json", "server.log"]) expect(readFileSync(join(m.dir, f), "utf8")).not.toContain(pass);
    await expect(lan("start", m)).rejects.toThrow(/もう動いています/);
    await lan("status", m);
    expect(said.at(-1)).toContain(`PID ${pid}`);
    expect(said.at(-1)).toContain("対局の途中 0 卓、つながっている画面 0");
    await lan("stop", m);
    expect(said.at(-1)).toBe(`止めました（${url} は、もう答えません）`);
    expect([await answers(url), m.proc(pid), existsSync(join(m.dir, "running.json"))]).toEqual([false, null, false]);
    await lan("status", m);
    expect(said.at(-1)).toBe("動いていません");
    await lan("start", m);
    expect(text().match(/合言葉：(\S+)/g)![1]).not.toContain(pass);
  });

  it("check runs it for a moment and leaves nothing running; with something to fix, start does not run at all", async () => {
    await lan("check", m);
    expect(text()).toContain("✓ ネットワークは「プライベート」");
    expect(said.at(-1)).toBe("start で始められます");
    expect([await answers(`http://127.0.0.1:${m.port}/`), existsSync(join(m.dir, "running.json"))]).toEqual([false, false]);
    n = net("Public", "127.0.0.1");
    await expect(lan("check", m)).rejects.toThrow(/✗ を直して/);
    await expect(lan("start", m)).rejects.toThrow(/まだ何も動かしていません/);
    expect([await answers(`http://127.0.0.1:${m.port}/`), existsSync(join(m.dir, "running.json"))]).toEqual([false, false]);
  });

  it("stop waits for the game unless forced, and says where the records are", async () => {
    await lan("start", m);
    const { url } = record();
    const games = join(m.dir, "games");
    expect(text()).toContain(`対局の記録：${games}`);
    expect(existsSync(games)).toBe(true);
    // 待機中の部屋と成績は記録の隣（止めて起動し直しても部屋に戻れる：GAME_UI §10.2.21 の F4）
    expect(existsSync(join(m.dir, "rooms"))).toBe(true);
    const pass = text().match(/合言葉：(\S+)/)![1]!;
    const ws = new WebSocket(`${url.replace("http", "ws")}ws`, { origin: new URL(url).origin });
    const started = new Promise<void>((resolve) =>
      ws.on("message", (d) => {
        const r = JSON.parse(String(d));
        soloFlow(r, (x) => ws.send(JSON.stringify(x)), { length: "hanchan", password: pass, time: { enabled: true, per_action: 30, reserve: 0 } });
        if (r.type === "started") resolve();
      }),
    );
    ws.on("open", () => ws.send(JSON.stringify({ type: "hello", protocol: ONLINE_PROTOCOL, screen: "t" })));
    ws.on("error", () => {});
    await started;
    await expect(lan("stop", m)).rejects.toThrow(/対局の途中です（1 卓）.*--force/);
    expect(await answers(url)).toBe(true);
    await lan("stop", m, true);
    expect(await answers(url)).toBe(false);
  });

  it("uses the learned models put in its models folder, and says which; a wrong one stops it before anyone can sit", async () => {
    await lan("check", m);
    expect(said.at(-2)).toBe(`AI：RuleBot だけ（学習した AI を使うなら ${join(m.dir, "models")} にモデルのフォルダを置く）`);
    // フォルダの名前ではなく、manifest の名前を出す（偽のモデルを書くのに WASM が要るので、先に読ませる）
    fullOf({ base: "tenhou-sanma", edits: {} });
    const ids = [writeFakeModel(join(m.dir, "models"), "hanchan", 1, "x"), writeFakeModel(join(m.dir, "models"), "single", 2, "y")];
    await lan("start", m);
    expect(text()).toContain(`AI：${ids.join("・")} と RuleBot`);
    await lan("stop", m);
    writeFileSync(join(m.dir, "models", "x", "model.onnx"), "broken");
    await expect(lan("check", m)).rejects.toThrow(/model x: model\.onnx is not the file of its manifest/);
    expect(existsSync(join(m.dir, "running.json"))).toBe(false);
    rmSync(join(m.dir, "models"), { recursive: true });
  });

  it("a packed release without a folder for the records does not start", () => {
    const p = spawnSync(process.execPath, [join(top, "app", "main.js")], { env: { ...process.env, MJ_GS_HOST: "127.0.0.1", MJ_GS_PORT: "0", MJ_GS_LOGS: "", MJ_GS_PARENT_PID: String(process.pid) }, encoding: "utf8", timeout: 20_000 });
    expect(p.status).toBe(1);
    expect(p.stderr).toContain("MJ_GS_LOGS is not set");
    // 部屋のフォルダも同じ（版のフォルダの中に書くと、入れ替えで消える）
    const q = spawnSync(process.execPath, [join(top, "app", "main.js")], { env: { ...process.env, MJ_GS_HOST: "127.0.0.1", MJ_GS_PORT: "0", MJ_GS_LOGS: join(top, "games-x"), MJ_GS_ROOMS: "", MJ_GS_PARENT_PID: String(process.pid) }, encoding: "utf8", timeout: 20_000 });
    expect(q.status).toBe(1);
    expect(q.stderr).toContain("MJ_GS_ROOMS is not set");
    expect(existsSync(join(top, "games-x"))).toBe(false);
  });

  it("stop does not touch another process that has the recorded number", async () => {
    const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    try {
      mkdirSync(m.dir, { recursive: true });
      writeFileSync(join(m.dir, "running.json"), JSON.stringify({ pid: other.pid, started: "2026-01-01T00:00:00.0000000Z", url: "http://127.0.0.1:1/", release: "x" }));
      await lan("stop", m);
      expect(said.at(-1)).toContain("止めるものはありません");
      expect(m.proc(other.pid!)).not.toBeNull();
    } finally {
      other.kill();
    }
  });

  it("stop kills only the recorded process, and only when its start time and executable still match; not its children (2026-12-30)", async () => {
    // 記録したプロセスの代わり：子の node を 1 つ作り、その PID を出してから眠る。子は detached で作る（Windows では、detached でない子は
    // node〔libuv〕の job に入り、親が止まると一緒に止まるため。木ごと止めたか〔taskkill /T〕を見分けられない）
    const parent = spawn(process.execPath, ["-e", `const c = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: true, windowsHide: true }); console.log(c.pid); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "ignore"] });
    let child = 0;
    try {
      child = await new Promise<number>((resolve) => parent.stdout!.once("data", (d) => resolve(Number(String(d).trim()))));
      const started = m.proc(parent.pid!)?.started;
      expect([started, m.proc(child)]).not.toContain(null);
      const r = { pid: parent.pid!, started: started!, url: "http://127.0.0.1:1/", release: "x" };
      let kills = 0;
      const counted = { ...m, kill: (pid: number) => void (kills++, m.kill(pid)) };
      // 起動した時刻が違う・実行ファイルが違う・いない：止めずに例外
      expect(() => killChecked(counted, { ...r, started: "2026-01-01T00:00:00.0000000Z" })).toThrow(/止めませんでした：PID \d+ は記録したサーバーではありません/);
      expect(() => killChecked({ ...counted, proc: (pid) => { const p = m.proc(pid); return p && { ...p, path: "C:\\other\\node.exe" }; } }, r)).toThrow(/止めませんでした/);
      expect(() => killChecked({ ...counted, proc: () => null }, r)).toThrow(/いない/);
      expect([kills, m.proc(parent.pid!) !== null]).toEqual([0, true]);
      // 合えば、その 1 つだけを止める。子は残る（木ごと止めない：/T を付けない）
      killChecked(counted, r);
      expect(kills).toBe(1);
      for (let i = 0; m.proc(parent.pid!); i++) {
        expect(i, "the recorded process is still running 5 s after the kill").toBeLessThan(20);
        await new Promise((x) => setTimeout(x, 250));
      }
      await new Promise((x) => setTimeout(x, 500));
      expect(m.proc(child), "the child of the recorded process was killed too").not.toBeNull();
    } finally {
      parent.kill();
      if (child) try { process.kill(child); } catch { /* もういない */ }
    }
  });

  it("the server makes no child processes (the AI runs in worker_threads), so stop needs to kill only the one (2026-12-30)", async () => {
    // 子のプロセスを作るようになったら、lan.mjs の止め方（1 つだけを止める）を考え直すこと
    const src = join(server, "src");
    const uses = readdirSync(src).filter((f) => /child_process|cluster/.test(readFileSync(join(src, f), "utf8")));
    expect(uses, "the server now uses child processes: rethink how lan.mjs stops it").toEqual([]);
    if (process.platform !== "win32") return;
    await lan("start", m);
    const { pid } = record();
    // 起動した時に Windows が付ける conhost（画面のない console）のほかに、子はない
    // 非同期で聞く（同期で立ち上げると vitest の worker が止まる：sync-spawn.test.ts）
    const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `@(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}' | Where-Object { $_.Name -ne 'conhost.exe' } | ForEach-Object { $_.Name }) -join ','`], { encoding: "utf8", windowsHide: true });
    expect(stdout.trim()).toBe("");
  });

  it("a server started by a test stops by itself when the test's process is gone (killed before its clean-up); the real start does not watch (2026-12-27)", async () => {
    // 本物の start（windows）は親を見ない：オーナーが起動したサーバーは、オーナーが止めるまで動く
    expect(windows.parent).toBeUndefined();
    // テストのプロセスの代わり：これが強く止められても、サーバーは残らない（前は残った：12/19 の 2 つ、手元の試しで worker だけを止めた時）
    const parent = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    try {
      await lan("start", { ...m, parent: parent.pid });
      const { url, pid } = record();
      expect(await answers(url)).toBe(true);
      // 親が生きている間は止まらない
      await new Promise((r) => setTimeout(r, 2500));
      expect(m.proc(pid)).not.toBeNull();
      process.kill(parent.pid!, "SIGKILL");
      for (let i = 0; m.proc(pid); i++) {
        expect(i, "the server is still running 10 s after its parent was killed").toBeLessThan(40);
        await new Promise((r) => setTimeout(r, 250));
      }
      expect(await answers(url)).toBe(false);
      expect(readFileSync(join(m.dir, "server.log"), "utf8")).toContain(`the parent (pid ${parent.pid}) is gone, stopping`);
      await lan("status", m);
      expect(said.at(-1)).toBe("動いていません");
    } finally {
      parent.kill();
    }
  });

  it("a port in use: start says so and does not take the other server for its own", async () => {
    const other = createServer((s) => s.destroy());
    await new Promise<void>((r) => other.listen(m.port, "127.0.0.1", r));
    await expect(lan("start", m)).rejects.toThrow(/EADDRINUSE/);
    expect(existsSync(join(m.dir, "running.json"))).toBe(false);
    await new Promise((r) => other.close(r));
  });
});
