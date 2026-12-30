import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { wasmSourcesCommit } from "../../../scripts/wasm-sources.mjs";
import { hourTicks } from "../src/charts";
import { gitEnv } from "../server/git-env";
import { checkRemoteMain, checkWasm, compareWasm, parseLsRemote, remoteMain } from "../server/wasm-check";

const execFileP = promisify(execFile);
/** テストされるコード（wasmSourcesCommit）に渡す、止める形の git */
const gitSync = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: gitEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

// git はどれも gitEnv()（server/git-env.ts）の環境で打つ：pre-push のフックの中で回っても、GIT_DIR などで本物のリポジトリを相手にしない（オーナー 2026-12-27）
// 一時のフォルダに git のリポジトリを作り、git を十数回（clone・fetch・merge を含む）起動するテストの、テストごとの上限。
// 止まった時の打ち切りだけ。速さは確かめない（オーナー 2026-12-30。GAME_UI の「経過時間で良し悪しを決めない。長さの上限は、止まったときの打ち切りだけに使う」と同じ）。
// 混んでいない時は 0.2〜1.3 秒（2026-12-30 手元）だが、ほかの検査と重なると 5 秒を超えた（フィーバーの push の検査、2026-12-19 13:04〜13:32）。
// 全体の testTimeout（5 秒）は変えない：git を起こさないテストは、今までどおり既定の上限で回る（フィーバーの依頼 2026-12-19）
const GIT_MS = 60_000;

describe("WASM build check at startup", () => {
  const info = { sources_commit: "aaaaaaa1111", dirty: false };
  it("is quiet when the WASM was built from the current sources", () => {
    expect(compareWasm(info, { head: "aaaaaaa1111", newer: null }, true)).toEqual([]);
  });
  it("warns when the sources moved on, locally or on main", () => {
    expect(compareWasm(info, { head: "bbbbbbb2222", newer: null }, true)[0]).toContain("WASM が古い可能性があります");
    const onlyMain = compareWasm(info, { head: "aaaaaaa1111", newer: "ccccccc3333" }, true);
    expect(onlyMain).toHaveLength(1);
    expect(onlyMain[0]).toContain("main にもっと新しい mj-core");
  });
  it("tells how to check when there is no build info, and when the page has another WASM", () => {
    expect(compareWasm(null, { head: "a", newer: null }, null)[0]).toContain("build-info.json");
    expect(compareWasm(info, { head: "aaaaaaa1111", newer: null }, false)[0]).toContain("pnpm --filter @mj/stream build");
  });
});

// ソースの範囲は build:wasm と同じ（web/scripts/wasm-sources.mjs の wasmSourcePaths。2026-12-15 オーナー・対戦の ade6de7）：
// mj-wasm の依存をたどった mj-features だけを直したコミットで、作り直した WASM なら「古い」と出ない・作り直していなければ出る
describe("WASM build check follows the same sources as build:wasm", () => {
  // git は待つ形で呼ぶ（止める形で続けて呼ぶと、その間 vitest の worker が返事をできず、混んだ時に 60 秒を越えて「Timeout calling "onTaskUpdate"」で
  // 落ちた：対戦の push.sh 25ba0b81、2026-12-31 05:05。テストされる checkWasm・wasmSourcesCommit の中の git は止める形のまま）
  const git = async (cwd: string, ...args: string[]) => (await execFileP("git", args, { cwd, env: gitEnv(), encoding: "utf8" })).stdout.trim();
  const put = (root: string, path: string, text: string) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const commit = async (root: string, msg: string) => {
    await git(root, "add", "-A");
    await git(root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", msg);
    return await git(root, "rev-parse", "HEAD");
  };
  const stale = (msgs: string[]) => msgs.some((m) => m.includes("WASM が古い可能性があります"));
  // wasmSourcesCommit の git も、外した環境で打つ（既定の git は受け継いだ環境のまま。web/scripts/wasm-sources.mjs は配信の持ち物の外）
  const run = (cwd: string, args: string[]): string | null => {
    try {
      return gitSync(cwd, ...args);
    } catch {
      return null;
    }
  };

  it("a commit that only changes mj-features: quiet after rebuilding, a warning without rebuilding", async () => {
    const root = mkdtempSync(join(tmpdir(), "mj-wasm-check-"));
    try {
      await git(root, "init", "-q");
      put(root, "Cargo.toml", "[workspace]\n");
      put(root, "Cargo.lock", "# lock\n");
      put(root, "crates/mj-wasm/Cargo.toml", '[package]\nname = "mj-wasm"\n\n[dependencies]\nmj-core = { path = "../mj-core" }\nmj-features = { path = "../mj-features" }\n');
      put(root, "crates/mj-wasm/src/lib.rs", "// wasm\n");
      put(root, "crates/mj-core/Cargo.toml", '[package]\nname = "mj-core"\n');
      put(root, "crates/mj-core/src/lib.rs", "// core\n");
      put(root, "crates/mj-features/Cargo.toml", '[package]\nname = "mj-features"\n\n[dependencies]\nmj-core = { path = "../mj-core" }\n');
      put(root, "crates/mj-features/src/lib.rs", "// features v1\n");
      put(root, "docs/x.md", "doc\n");
      const a = await commit(root, "a");
      const pkg = join(root, "pkg");
      const built = (c: string) => writeFileSync(join(pkg, "build-info.json"), JSON.stringify({ sources_commit: c, dirty: false }));
      mkdirSync(pkg);
      // build:wasm と同じ決め方（wasmSourcesCommit）で、今のソースのコミットは a
      expect(wasmSourcesCommit(root, run).commit).toBe(a);
      built(a);
      expect(stale(checkWasm(root, pkg, join(root, "dist")))).toBe(false);
      // ソースでないファイルだけを直したコミット：古くない
      put(root, "docs/x.md", "doc 2\n");
      await commit(root, "docs only");
      expect(stale(checkWasm(root, pkg, join(root, "dist")))).toBe(false);
      // mj-features だけを直したコミット（前の固定の並び mj-core・mj-log・mj-wasm・Cargo.lock には入っていなかった）
      put(root, "crates/mj-features/src/lib.rs", "// features v2\n");
      const b = await commit(root, "features only");
      expect(stale(checkWasm(root, pkg, join(root, "dist"))), "not rebuilt: warns").toBe(true);
      expect(wasmSourcesCommit(root, run).commit).toBe(b);
      built(b);
      expect(stale(checkWasm(root, pkg, join(root, "dist"))), "rebuilt: quiet").toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, GIT_MS);
});

// 「main にもっと新しい」は、main にあって手元に入っていないときだけ（2026-12-17。学習の起動で、もう入っている 5eaf026 を「新しい」と出した）
describe("WASM build check against main", () => {
  // git は待つ形で呼ぶ（止める形で続けて呼ぶと、その間 vitest の worker が返事をできず、混んだ時に 60 秒を越えて「Timeout calling "onTaskUpdate"」で
  // 落ちた：対戦の push.sh 25ba0b81、2026-12-31 05:05。テストされる checkWasm・wasmSourcesCommit の中の git は止める形のまま）
  const git = async (cwd: string, ...args: string[]) => (await execFileP("git", args, { cwd, env: gitEnv(), encoding: "utf8" })).stdout.trim();
  const isNewer = (m: string[]) => m.filter((x) => x.includes("main にもっと新しい"));
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  const write = (where: string, path: string, text: string) => {
    mkdirSync(join(where, path, ".."), { recursive: true });
    writeFileSync(join(where, path), text);
  };
  const commit = async (where: string, path: string, text: string) => {
    write(where, path, text);
    await git(where, "add", "-A");
    await git(where, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", text);
    return await git(where, "rev-parse", "HEAD");
  };

  // GitHub の代わりの器（hub）・その写し（work）・作った WASM の印（pkg）の元は、1 回だけ git で作る（init・2 回の commit・clone）。
  // 各テストにはフォルダごとの写しを渡す（git を起動しない）。push の検査で、混んだ中で git の起動が遅くなり、テストごとに作り直すと
  // 30 秒を超えた（学習の push の検査 2026-12-23 14:01。同じ形で手元は 1.4〜2.9 秒）。work の origin は「../hub」で、写しの中の器を指す
  let base = "";
  let first = "";
  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), "mj-wasm-base-"));
    const hub = join(base, "hub");
    mkdirSync(hub);
    await git(hub, "init", "-q", "-b", "main");
    write(hub, "Cargo.toml", "[workspace]\n");
    write(hub, "Cargo.lock", "# lock\n");
    write(hub, "crates/mj-wasm/Cargo.toml", '[package]\nname = "mj-wasm"\n');
    first = await commit(hub, "crates/mj-wasm/src/lib.rs", "v1");
    await git(base, "clone", "-q", hub, join(base, "work"));
    await git(join(base, "work"), "remote", "set-url", "origin", "../hub");
    mkdirSync(join(base, "pkg"));
    writeFileSync(join(base, "pkg", "build-info.json"), JSON.stringify({ sources_commit: first, dirty: false }));
  }, GIT_MS);
  afterAll(() => {
    if (base) rmSync(base, { recursive: true, force: true });
  });

  /** GitHub の代わりの器と、その写し（作業フォルダ）。元（base）をフォルダごと写す */
  function setup() {
    const top = mkdtempSync(join(tmpdir(), "mj-wasm-main-"));
    dirs.push(top);
    cpSync(base, top, { recursive: true });
    const hub = join(top, "hub");
    const root = join(top, "work");
    const pkg = join(top, "pkg");
    const built = (c: string) => writeFileSync(join(pkg, "build-info.json"), JSON.stringify({ sources_commit: c, dirty: false }));
    return { top, hub, root, pkg, built, core: (w: string, t: string) => commit(w, "crates/mj-wasm/src/lib.rs", t), doc: (w: string, t: string) => commit(w, "docs/x.md", t), check: () => checkWasm(root, pkg, join(top, "dist")) };
  }

  it("gives every test its own copy: a commit in one copy does not reach another copy or the base", async () => {
    const a = setup();
    const b = setup();
    expect(a.top).not.toBe(b.top);
    const tip = await a.core(a.hub, "v2");
    a.built(tip);
    await git(a.root, "fetch", "-q");
    // a の作業フォルダの origin は a の器（写しの中の ../hub）を指す
    expect(await git(a.root, "rev-parse", "origin/main")).toBe(tip);
    // b と元は v1 のまま（器・作業フォルダ・WASM の印のどれも）
    for (const top of [b.top, base]) {
      expect(await git(join(top, "hub"), "rev-parse", "HEAD")).toBe(first);
      expect(await git(join(top, "work"), "rev-parse", "origin/main")).toBe(first);
      expect((await git(join(top, "work"), "ls-remote", "origin", "refs/heads/main")).slice(0, 40)).toBe(first);
    }
    expect(b.check()).toEqual([]);
  }, GIT_MS);

  it("says nothing when the local origin/main is the older one (the false notice of 2026-12-17)", async () => {
    const s = setup();
    s.built(await s.core(s.root, "v2")); // 作業フォルダの方が進んでいて、WASM もそこから作った。手元の origin/main は v1 のまま
    expect(s.check()).toEqual([]);
  }, GIT_MS);
  it("says so when main has a source commit the folder lacks, and not for a commit of documents", async () => {
    const s = setup();
    await s.doc(s.hub, "doc");
    await git(s.root, "fetch", "-q");
    expect(s.check()).toEqual([]);
    const c = await s.core(s.hub, "v2");
    await git(s.root, "fetch", "-q");
    expect(isNewer(s.check())).toHaveLength(1);
    expect(isNewer(s.check())[0]).toContain(c.slice(0, 7));
    // 取り込んだだけで作り直していない：「WASM が古い」の方だけ
    await git(s.root, "merge", "-q", "--ff-only", "origin/main");
    expect(isNewer(s.check())).toEqual([]);
    expect(s.check()[0]).toContain("WASM が古い可能性があります");
  }, GIT_MS);
  it("asks the main of the remote without moving the local one; unfetched commits are not called a newer mj-core", async () => {
    const s = setup();
    const local = await git(s.root, "rev-parse", "origin/main");
    // GitHub の main の先頭は、本物の ls-remote を呼ばずに hub の main から取る（読み方は parseLsRemote のテスト。案 a）
    expect(checkRemoteMain(s.root, s.pkg, await git(s.hub, "rev-parse", "main"))).toEqual([]);
    const tip = await s.core(s.hub, "v2");
    expect(await git(s.hub, "rev-parse", "main")).toBe(tip);
    const got = checkRemoteMain(s.root, s.pkg, tip);
    expect(got).toHaveLength(1);
    expect(got[0]).toContain(`取ってきていないコミットがあります（${tip.slice(0, 7)}）`);
    expect(await git(s.root, "rev-parse", "origin/main")).toBe(local);
    // 中身だけ手元にあり、origin/main は古い：入っていない mj-core だと分かる
    await git(s.root, "fetch", "-q", s.hub, "main:refs/tmp/main");
    await git(s.root, "update-ref", "refs/remotes/origin/main", local);
    expect(isNewer(checkRemoteMain(s.root, s.pkg, tip))).toHaveLength(1);
    // その後に取ってくれば、起動のときの確かめが知らせるので、裏の確かめはくり返さない
    await git(s.root, "fetch", "-q");
    expect(isNewer(s.check())).toHaveLength(1);
    expect(checkRemoteMain(s.root, s.pkg, tip)).toEqual([]);
  }, GIT_MS);
  it("reads the tip of main from the ls-remote output", async () => {
    const a = "0123456789abcdef0123456789abcdef01234567";
    // main の先頭がある（Windows の改行でも）
    expect(parseLsRemote(`${a}\trefs/heads/main\n`)).toBe(a);
    expect(parseLsRemote(`${a}\trefs/heads/main\r\n`)).toBe(a);
    // main がない（空の出力、ほかの枝だけ）
    expect(parseLsRemote("")).toBeNull();
    expect(parseLsRemote(`${a}\trefs/heads/mainline\n${a}\trefs/heads/dev\n`)).toBeNull();
    // 形が違う（桁が足りない・多い、大文字、区切りが空白、エラーの文）
    expect(parseLsRemote(`${a.slice(1)}\trefs/heads/main\n`)).toBeNull();
    expect(parseLsRemote(`${a}abcd\trefs/heads/main\n`)).toBeNull();
    expect(parseLsRemote(`${a.toUpperCase()}\trefs/heads/main\n`)).toBeNull();
    expect(parseLsRemote(`${a} refs/heads/main\n`)).toBeNull();
    expect(parseLsRemote("fatal: 'origin' does not appear to be a git repository\n")).toBeNull();
  });
  it("offline: compares with the local origin/main only and says so", async () => {
    const s = setup();
    await git(s.root, "remote", "set-url", "origin", join(s.top, "nowhere"));
    const tip = await remoteMain(s.root);
    expect(tip).toBeNull();
    const got = checkRemoteMain(s.root, s.pkg, tip);
    expect(got).toHaveLength(1);
    expect(got[0]).toContain("確かめられませんでした");
  }, GIT_MS);
});

describe("hour ticks", () => {
  it("thins ticks so their labels do not overlap on a narrow chart", () => {
    // 0〜0.9 時間：広ければ 0.25 時間ごと、狭ければ間引く
    expect(hourTicks(0, 0.9, 600, 10)).toEqual([0, 0.25, 0.5, 0.75]);
    const narrow = hourTicks(0, 0.9, 90, 10);
    expect(narrow.length).toBeLessThan(4);
    const labelW = 5 * 10 * 0.9 * 0.62 + 10; // 「0.75h」の幅の見積もり
    for (let i = 1; i < narrow.length; i++) expect(((narrow[i]! - narrow[i - 1]!) / 0.9) * 90).toBeGreaterThanOrEqual(labelW - 1e-9);
    expect(hourTicks(0, 10, 400, 10)).toEqual([0, 3, 6, 9]);
  });
});
