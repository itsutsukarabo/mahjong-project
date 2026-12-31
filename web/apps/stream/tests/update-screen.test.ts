// 5180 の写しを新しくする台本（scripts/update-screen.ps1、オーナー 2026-12-31。STREAM_UI §1.1）のテスト。git の動きは一時の repo で作る
// （origin の bare repo と、写しにあたる clone。commit の名前は環境変数で渡し、git の設定は変えない）。作り直しのコマンドは -DryRun で回さない
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { wasmSourcesCommit } from "../../../scripts/wasm-sources.mjs";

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
  // 用意は git を 10 回ほど起動するので、フックの既定の 10 秒では重い時に届かない（12/31 14:16〜14:26 JST、CPU 100% のフィーバーの push の検査）。
  // テストと同じ、止まった時の打ち切りだけの上限 STOP_MS を付ける（SESSION_RULES §2.1 の 1）
  root = mkdtempSync(join(tmpdir(), "mj-update-screen-"));
  const origin = join(root, "origin.git");
  seed = join(root, "seed");
  screen = join(root, "screen");
  await git(root, "init", "--bare", origin);
  mkdirSync(seed);
  await git(seed, "init");
  // WASM のソースの形（web/scripts/wasm-sources.mjs がたどる：ワークスペースと mj-wasm のクレート）と、印・作った WASM を置く所の .gitignore
  for (const [f, t] of [
    ["README.md", "a\n"],
    ["pnpm-lock.yaml", "lock: 1\n"],
    ["Cargo.toml", "[workspace]\n"],
    ["Cargo.lock", "# lock\n"],
    ["crates/mj-wasm/Cargo.toml", '[package]\nname = "mj-wasm"\n'],
    ["crates/mj-wasm/src/lib.rs", "// v1\n"],
    ["web/x.ts", "1\n"],
    [".gitignore", "node_modules/\nweb/packages/engine/pkg/\n"],
  ] as const) {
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
}, STOP_MS);
afterEach(() => {
  // 打ち切られた git・PowerShell が少しの間フォルダをつかんでいる時（EPERM）は、やり直して消す
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}, STOP_MS);

/** 写しの WASM を「今のソースから作った」形にする（build:wasm が書く build-info.json と同じ中身。決め方は wasmSourcesCommit） */
const gitSync = (cwd: string, args: string[]): string | null => {
  try {
    return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
};
const buildWasm = (commit?: string) => {
  const pkg = join(screen, "web", "packages", "engine", "pkg");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "build-info.json"), JSON.stringify({ sources_commit: commit ?? wasmSourcesCommit(screen, gitSync).commit, dirty: false }));
};
const markFile = () => join(screen, "node_modules", ".mj-update-screen-built");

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
  it("the mark's commit is checked with git cat-file -e as it is (not taken for -ErrorAction / -ErrorVariable): a mark at an older commit picks by the diff, a mark at a commit not in the repo rebuilds everything, and neither shows an error", async () => {
    // 2026-12-31 22:25 オーナーが見つけた件：Git-Out が高度な関数で、-e が共通の引数の略と取り違えられ、git が回らなかった（前の git の終了コード 0 が残り、
    // 印の commit がない時も「ある」として、全部の作り直しを選ばなかった）
    const noError = (out: string) => expect(out).not.toMatch(/Git-Out|あいまい|ambiguous|ParameterBinding/);
    buildWasm();
    const old = await git(screen, "rev-parse", "HEAD");
    await advance("web/x.ts");
    mkdirSync(join(screen, "node_modules"), { recursive: true });
    // ① 印の commit がある（前の位置）：差のファイルから選ぶ（web/x.ts だけ：replay・stream）
    writeFileSync(markFile(), `${old}\n`);
    let r = await run();
    expect(r.code, r.out).toBe(0);
    noError(r.out);
    expect(line(r.out, "PLAN:"), r.out).toBe("PLAN: replay stream");
    // ② 印の commit がリポジトリにない（40 桁の形だけ正しい）：全部
    writeFileSync(markFile(), `${"0123456789abcdef".repeat(3).slice(0, 40)}\n`);
    r = await run();
    expect(r.code, r.out).toBe(0);
    noError(r.out);
    expect(line(r.out, "PLAN:"), r.out).toBe("PLAN: install wasm replay stream");
  }, STOP_MS);
  it("an error inside the script stops it with STOP: error and exit code 7, instead of going on", async () => {
    const r = await run(["-DryRunFail", "error"]);
    expect(r.code, r.out).toBe(7);
    expect(line(r.out, "STOP:")).toBe("STOP: error");
    expect(line(r.out, "PLAN:")).toBeNull();
  }, STOP_MS);
  it("with no mark of a passed rebuild, rebuilds everything; with the mark at HEAD and a fresh WASM, nothing", async () => {
    buildWasm();
    // 印がない（初めて）：全部
    let r = await run();
    expect(r.code, r.out).toBe(0);
    expect(line(r.out, "PLAN:"), r.out).toBe("PLAN: install wasm replay stream");
    expect(line(r.out, "SERVE:")).toBe("SERVE: corepack pnpm --filter @mj/stream serve -- --run C:/runs/a --gen http://127.0.0.1:1 --gen-timeout 30000");
    // 印が書かれ（-DryRun は通ったものとして書く）、今の HEAD と同じ。WASM も新しい：作り直さない
    expect(readFileSync(markFile(), "utf8").trim()).toBe(await git(screen, "rev-parse", "HEAD"));
    r = await run();
    expect(line(r.out, "PLAN:")?.trim(), r.out).toBe("PLAN:");
    // 印が読めない：全部
    writeFileSync(markFile(), "not a commit\n");
    expect(line((await run()).out, "PLAN:")).toBe("PLAN: install wasm replay stream");
    // 印の置き場は git status に出ない（台本の 1 に引っかからない）
    expect(await git(screen, "status", "--porcelain")).toBe("");
  }, STOP_MS);
  it("after a pull by hand, compares with the last passed rebuild, not with the position before the pull", async () => {
    buildWasm();
    await run(); // 印を今の HEAD に
    await advance("web/x.ts");
    await git(screen, "pull", "-q", "--ff-only", "origin", "main"); // 手で pull した（台本の pull の前後の差は 0）
    let r = await run();
    expect(line(r.out, "PLAN:"), r.out).toBe("PLAN: replay stream");
    // pnpm-lock.yaml → install も
    await advance("pnpm-lock.yaml");
    await git(screen, "pull", "-q", "--ff-only", "origin", "main");
    r = await run();
    expect(line(r.out, "PLAN:"), r.out).toBe("PLAN: install replay stream");
    // 引数のファイルがない：作り直しの後で止まる
    rmSync(argsFile);
    r = await run();
    expect(r.code, r.out).toBe(5);
    expect(line(r.out, "STOP:")).toBe("STOP: args");
  }, STOP_MS);
  it("after a rebuild that failed part way, chooses the failed step and the ones after it again", async () => {
    buildWasm();
    await run();
    const passed = readFileSync(markFile(), "utf8").trim();
    await advance("web/x.ts");
    let r = await run(["-DryRunFail", "stream"]);
    expect(r.code, r.out).toBe(4);
    expect(line(r.out, "STOP:")).toBe("STOP: build stream");
    expect(readFileSync(markFile(), "utf8").trim()).toBe(passed); // 落ちた時は印を書かない
    r = await run(); // 取り込む物はもうない
    expect(r.out).toContain("写しの位置：");
    expect(line(r.out, "PLAN:"), r.out).toBe("PLAN: replay stream");
  }, STOP_MS);
  it("rebuilds the WASM and the screens when the WASM is older than the sources, by the same rule as the serve check", async () => {
    buildWasm();
    await run();
    // 印は今の HEAD と同じだが、WASM は前のソースから作られている
    buildWasm("0".repeat(40));
    let r = await run();
    expect(line(r.out, "PLAN:"), r.out).toBe("PLAN: wasm replay stream");
    expect(r.out).toContain("DRY: corepack pnpm build:wasm");
    // crates/ が変わった（印から見ても、WASM の古さから見ても）
    buildWasm();
    await advance("crates/mj-wasm/src/lib.rs");
    r = await run();
    expect(line(r.out, "PLAN:"), r.out).toBe("PLAN: wasm replay stream");
    // 2 つ溜まってから回すと、両方
    buildWasm();
    await run();
    await advance("pnpm-lock.yaml");
    await advance("crates/mj-wasm/src/lib.rs");
    expect(line((await run()).out, "PLAN:")).toBe("PLAN: install wasm replay stream");
  }, STOP_MS);
});
