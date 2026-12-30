// git を打つ前に、リポジトリを指す git の環境変数を外す（server/git-env.ts、オーナー 2026-12-27）。
// pre-push のフックの中のように GIT_DIR が「本物」を指していても、一時のフォルダの git は一時のフォルダを相手にする。
// 「本物」も「一時」も使い捨てのリポジトリ（tmpdir の中）。本物のリポジトリには触らない
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LOCAL_GIT_ENV, gitEnv, localGitEnvVars } from "../server/git-env";
import { checkWasm } from "../server/wasm-check";

// 一時のリポジトリで git を何回も起動するテストの上限。wasm.test.ts と同じ。止まった時の打ち切りだけ。速さは確かめない（オーナー 2026-12-30。GAME_UI の「経過時間で良し悪しを決めない。長さの上限は、止まったときの打ち切りだけに使う」と同じ）
const GIT_MS = 60_000;
const dirs: string[] = [];
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  dirs.push(d);
  return d;
};
const saved = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** env をそのまま渡して git を打つ（直す前の形） */
const rawGit = (cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const ID = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
/** 「本物」のつもりの使い捨てのリポジトリ（commit 1 つ）。外した環境で作る */
const fakeReal = () => {
  const real = tmp("mj-git-env-real-");
  rawGit(real, gitEnv(), "init", "-q");
  writeFileSync(join(real, "a.txt"), "a\n");
  rawGit(real, gitEnv(), "add", "-A");
  rawGit(real, gitEnv(), ...ID, "commit", "-q", "-m", "real");
  return { real, gitDir: join(real, ".git"), state: () => [rawGit(real, gitEnv(), "rev-list", "--all", "--count"), readFileSync(join(real, ".git", "config"), "utf8")] as const };
};
/** pre-push のフックの中をまねた環境：git がフックに渡す GIT_DIR が「本物」の .git を指す（作業の木は今のフォルダになる） */
const hookEnv = (gitDir: string): NodeJS.ProcessEnv => ({ ...gitEnv(), GIT_DIR: gitDir });
/** 一時のフォルダで、テストの器を作るのと同じ git（init・add・commit） */
const makeTemp = (env: NodeJS.ProcessEnv) => {
  const t = tmp("mj-git-env-temp-");
  rawGit(t, env, "init", "-q");
  writeFileSync(join(t, "b.txt"), "b\n");
  rawGit(t, env, "add", "-A");
  rawGit(t, env, ...ID, "commit", "-q", "-m", "temp");
  return t;
};

describe("git env: the variables that point git at a repository are taken off", () => {
  it("covers every name the installed git lists, and keeps the rest of the env as it was", () => {
    const listed = execFileSync("git", ["rev-parse", "--local-env-vars"], { cwd: tmpdir(), env: gitEnv(), encoding: "utf8" }).split(/\r?\n/).filter(Boolean);
    expect(listed.length).toBeGreaterThan(10);
    for (const k of listed) expect(localGitEnvVars()).toContain(k);
    for (const k of LOCAL_GIT_ENV) expect(localGitEnvVars()).toContain(k);
    const env = { GIT_DIR: "/x/.git", GIT_WORK_TREE: "/x", GIT_INDEX_FILE: "/x/.git/index", GIT_TERMINAL_PROMPT: "0", PATH: "p", MJ_X: "1" };
    const got = gitEnv(env);
    for (const k of localGitEnvVars()) expect(got).not.toHaveProperty(k);
    expect(got).toMatchObject({ GIT_TERMINAL_PROMPT: "0", PATH: "p", MJ_X: "1" });
    expect(env.GIT_DIR).toBe("/x/.git"); // 渡した env は変えない
  }, GIT_MS);

  it(
    "before the fix, git in a temp folder under a hook's env writes to the repository GIT_DIR points at",
    () => {
      const r = fakeReal();
      const before = r.state();
      let failed = "";
      try {
        makeTemp(hookEnv(r.gitDir));
      } catch (e) {
        // 本物が bare にされると、続く git add が「must be run in a work tree」で落ちる（手元の Windows の git 2.55 で、この形になった）
        failed = String(e);
      }
      const after = r.state();
      // 本物が書き替わる：git init が本物の .git/config に core.bare = true を書くか、本物に commit が載る（2026-12-26 20:22 の事故と同じ形）
      expect(before[1]).toMatch(/bare = false/);
      expect(after, failed).not.toEqual(before);
      expect(/bare = true/.test(after[1]) || Number(after[0]) > Number(before[0])).toBe(true);
    },
    GIT_MS,
  );

  it(
    "after the fix, the same git with gitEnv() leaves that repository alone and works in the temp folder",
    () => {
      const r = fakeReal();
      const before = r.state();
      const t = makeTemp(gitEnv(hookEnv(r.gitDir)));
      expect(r.state()).toEqual(before); // commit の数も .git/config も 1 字も同じ
      expect(rawGit(t, gitEnv(), "log", "-1", "--format=%s")).toBe("temp");
      expect(rawGit(t, gitEnv(), "rev-parse", "--show-toplevel").replace(/\\/g, "/").toLowerCase()).toContain("mj-git-env-temp-");
    },
    GIT_MS,
  );

  it(
    "the WASM check of the stream server reads the folder it is given, even when GIT_DIR points elsewhere",
    () => {
      const files = [["Cargo.toml", "[workspace]\n"], ["Cargo.lock", "# lock\n"], ["crates/mj-wasm/Cargo.toml", '[package]\nname = "mj-wasm"\n'], ["crates/mj-wasm/src/lib.rs", "// v1\n"]] as const;
      const sources = (dir: string, mark: string) => {
        for (const [p, s] of files) {
          mkdirSync(join(dir, p, ".."), { recursive: true });
          writeFileSync(join(dir, p), s + mark);
        }
        rawGit(dir, gitEnv(), "add", "-A");
        rawGit(dir, gitEnv(), ...ID, "commit", "-q", "-m", `w${mark}`);
        return rawGit(dir, gitEnv(), "rev-parse", "HEAD");
      };
      // 「本物」にも同じ名前のソースを、違う commit で置く：GIT_DIR のほうを読むと、ソースの commit が違うので「古い」と出る
      const r = fakeReal();
      sources(r.real, "// real\n");
      const root = tmp("mj-git-env-wasm-");
      rawGit(root, gitEnv(), "init", "-q");
      const c = sources(root, "");
      const pkg = join(root, "pkg");
      mkdirSync(pkg);
      writeFileSync(join(pkg, "build-info.json"), JSON.stringify({ sources_commit: c, dirty: false }));
      expect(checkWasm(root, pkg, join(root, "dist"))).toEqual([]);
      const before = r.state();
      Object.assign(process.env, hookEnv(r.gitDir));
      expect(checkWasm(root, pkg, join(root, "dist"))).toEqual([]);
      expect(r.state()).toEqual(before);
    },
    GIT_MS,
  );
});
