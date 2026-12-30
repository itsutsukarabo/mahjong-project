// 5180 の写しを新しくする台本（scripts/update-screen.ps1、オーナー 2026-12-31。STREAM_UI §1.1）のテスト。git の動きは一時の repo で作る
// （origin の bare repo と、写しにあたる clone。commit の名前は環境変数で渡し、git の設定は変えない）。作り直しのコマンドは -DryRun で回さない
import { execFile, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../scripts/update-screen.ps1", import.meta.url));
// 止まった時の打ち切りだけ（速さは確かめない）。PowerShell の起動と git で、ふだんは 1 本 数秒
const STOP_MS = 120_000;
const ps = (() => {
  for (const exe of process.platform === "win32" ? ["powershell.exe", "pwsh"] : ["pwsh"]) {
    const r = spawnSync(exe, ["-NoProfile", "-Command", "exit 0"], { stdio: "ignore" });
    if (r.status === 0) return exe;
  }
  return null;
})();
const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid", GIT_CONFIG_NOSYSTEM: "1" };
// git と PowerShell は待つ形で呼ぶ（止める形で続けて呼ぶと、その間 vitest の worker が返事をできず、混んだ時に 60 秒を越えて
// 「Timeout calling "onTaskUpdate"」で落ちる：2026-12-31 05:0x、wasm.test.ts と同じ）
const execFileP = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await execFileP("git", ["-c", "init.defaultBranch=main", "-c", "core.autocrlf=false", ...args], { cwd, env, encoding: "utf8" })).stdout.trim();

let root = "";
let seed = "";
let screen = "";
let argsFile = "";
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "mj-update-screen-"));
  const origin = join(root, "origin.git");
  seed = join(root, "seed");
  screen = join(root, "screen");
  await git(root, "init", "--bare", origin);
  mkdirSync(seed);
  await git(seed, "init");
  for (const [f, t] of [["README.md", "a\n"], ["pnpm-lock.yaml", "lock: 1\n"], ["crates/x.rs", "fn a() {}\n"], ["web/x.ts", "1\n"]] as const) {
    mkdirSync(join(seed, f, ".."), { recursive: true });
    writeFileSync(join(seed, f), t);
  }
  await git(seed, "add", ".");
  await git(seed, "commit", "-q", "-m", "seed");
  await git(seed, "remote", "add", "origin", origin);
  await git(seed, "push", "-q", "origin", "HEAD:refs/heads/main");
  await git(root, "clone", "-q", origin, screen);
  // 写しは HEAD を切り離した形（本物の写しと同じ：main は別の作業の木が使っている）
  await git(screen, "checkout", "-q", "--detach");
  argsFile = join(root, "serve-args.txt");
  writeFileSync(argsFile, "# 見本\n--run C:/runs/a\n--gen http://127.0.0.1:1  --gen-timeout 30000\n");
});
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

/** origin の main に、ファイルを変えた commit を 1 つ足す */
const advance = async (file: string) => {
  writeFileSync(join(seed, file), `changed ${Date.now()}\n`);
  await git(seed, "commit", "-q", "-am", `change ${file}`);
  await git(seed, "push", "-q", "origin", "HEAD:main");
};
const run = async (extra: string[] = []) => {
  try {
    const r = await execFileP(ps!, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-Repo", screen, "-ArgsFile", argsFile, "-DryRun", ...extra], { encoding: "utf8", env });
    return { code: 0, out: `${r.stdout}${r.stderr}` };
  } catch (e) {
    const x = e as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof x.code === "number" ? x.code : null, out: `${x.stdout ?? ""}${x.stderr ?? ""}` };
  }
};
const line = (out: string, head: string) => out.split(/\r?\n/).find((l) => l.startsWith(head)) ?? null;

describe.skipIf(!ps)("update-screen.ps1", () => {
  it("stops before fetching when a file was changed by hand (also an untracked one)", async () => {
    const before = await git(screen, "rev-parse", "origin/main");
    await advance("README.md");
    writeFileSync(join(screen, "web", "x.ts"), "by hand\n");
    let r = await run();
    expect(r.code, r.out).toBe(2);
    expect(line(r.out, "STOP:")).toBe("STOP: dirty");
    expect(await git(screen, "rev-parse", "origin/main")).toBe(before); // fetch していない
    await git(screen, "checkout", "-q", "--", "web/x.ts");
    writeFileSync(join(screen, "new.txt"), "x\n");
    r = await run();
    expect(r.code, r.out).toBe(2);
  }, STOP_MS);
  it("stops when it cannot fast-forward (the copy has a commit main does not)", async () => {
    writeFileSync(join(screen, "README.md"), "local\n");
    await git(screen, "commit", "-q", "-am", "local");
    const head = await git(screen, "rev-parse", "HEAD");
    await advance("web/x.ts");
    const r = await run();
    expect(r.code, r.out).toBe(3);
    expect(line(r.out, "STOP:")).toBe("STOP: ff");
    expect(await git(screen, "rev-parse", "HEAD")).toBe(head);
  }, STOP_MS);
  it("chooses the rebuilds by what changed, and prints the serve line from the args file", async () => {
    // 何も変わっていない：作り直さない
    let r = await run();
    expect(r.code, r.out).toBe(0);
    expect(line(r.out, "PLAN:")?.trim()).toBe("PLAN:");
    expect(line(r.out, "SERVE:")).toBe("SERVE: corepack pnpm --filter @mj/stream serve -- --run C:/runs/a --gen http://127.0.0.1:1 --gen-timeout 30000");
    // web だけ → replay・stream
    await advance("web/x.ts");
    r = await run();
    expect(line(r.out, "PLAN:"), r.out).toBe("PLAN: replay stream");
    expect(await git(screen, "rev-parse", "HEAD")).toBe(await git(seed, "rev-parse", "HEAD"));
    // pnpm-lock.yaml → install も
    await advance("pnpm-lock.yaml");
    expect(line((await run()).out, "PLAN:")).toBe("PLAN: install replay stream");
    // crates/ → build:wasm も
    await advance("crates/x.rs");
    r = await run();
    expect(line(r.out, "PLAN:")).toBe("PLAN: wasm replay stream");
    expect(r.out).toContain("DRY: corepack pnpm build:wasm");
    // 2 つ溜まってから回すと、両方
    await advance("pnpm-lock.yaml");
    await advance("crates/x.rs");
    expect(line((await run()).out, "PLAN:")).toBe("PLAN: install wasm replay stream");
    // 引数のファイルがない：作り直しの後で止まる
    rmSync(argsFile);
    r = await run();
    expect(r.code, r.out).toBe(5);
    expect(line(r.out, "STOP:")).toBe("STOP: args");
  }, STOP_MS);
});
