import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { wasmSourcesCommit } from "../../../scripts/wasm-sources.mjs";
import { hourTicks } from "../src/charts";
import { checkRemoteMain, checkWasm, compareWasm, remoteMain } from "../server/wasm-check";

// 一時のフォルダに git のリポジトリを作り、git を十数回（clone・fetch・merge を含む）起動するテストの、テストごとの上限。
// 混んでいない時でも 1.3〜3.6 秒かかり、ほかの検査と重なると 5 秒を超えた（フィーバーの push の検査、2026-12-19 13:04〜13:32）。
// 全体の testTimeout（5 秒）は変えない：ほかのテストの遅れは 5 秒で見つける（フィーバーの依頼 2026-12-19）
const GIT_MS = 30_000;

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
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const put = (root: string, path: string, text: string) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const commit = (root: string, msg: string) => {
    git(root, "add", "-A");
    git(root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", msg);
    return git(root, "rev-parse", "HEAD");
  };
  const stale = (msgs: string[]) => msgs.some((m) => m.includes("WASM が古い可能性があります"));

  it("a commit that only changes mj-features: quiet after rebuilding, a warning without rebuilding", () => {
    const root = mkdtempSync(join(tmpdir(), "mj-wasm-check-"));
    try {
      git(root, "init", "-q");
      put(root, "Cargo.toml", "[workspace]\n");
      put(root, "Cargo.lock", "# lock\n");
      put(root, "crates/mj-wasm/Cargo.toml", '[package]\nname = "mj-wasm"\n\n[dependencies]\nmj-core = { path = "../mj-core" }\nmj-features = { path = "../mj-features" }\n');
      put(root, "crates/mj-wasm/src/lib.rs", "// wasm\n");
      put(root, "crates/mj-core/Cargo.toml", '[package]\nname = "mj-core"\n');
      put(root, "crates/mj-core/src/lib.rs", "// core\n");
      put(root, "crates/mj-features/Cargo.toml", '[package]\nname = "mj-features"\n\n[dependencies]\nmj-core = { path = "../mj-core" }\n');
      put(root, "crates/mj-features/src/lib.rs", "// features v1\n");
      put(root, "docs/x.md", "doc\n");
      const a = commit(root, "a");
      const pkg = join(root, "pkg");
      const built = (c: string) => writeFileSync(join(pkg, "build-info.json"), JSON.stringify({ sources_commit: c, dirty: false }));
      mkdirSync(pkg);
      // build:wasm と同じ決め方（wasmSourcesCommit）で、今のソースのコミットは a
      expect(wasmSourcesCommit(root).commit).toBe(a);
      built(a);
      expect(stale(checkWasm(root, pkg, join(root, "dist")))).toBe(false);
      // ソースでないファイルだけを直したコミット：古くない
      put(root, "docs/x.md", "doc 2\n");
      commit(root, "docs only");
      expect(stale(checkWasm(root, pkg, join(root, "dist")))).toBe(false);
      // mj-features だけを直したコミット（前の固定の並び mj-core・mj-log・mj-wasm・Cargo.lock には入っていなかった）
      put(root, "crates/mj-features/src/lib.rs", "// features v2\n");
      const b = commit(root, "features only");
      expect(stale(checkWasm(root, pkg, join(root, "dist"))), "not rebuilt: warns").toBe(true);
      expect(wasmSourcesCommit(root).commit).toBe(b);
      built(b);
      expect(stale(checkWasm(root, pkg, join(root, "dist"))), "rebuilt: quiet").toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, GIT_MS);
});

// 「main にもっと新しい」は、main にあって手元に入っていないときだけ（2026-12-17。学習の起動で、もう入っている 5eaf026 を「新しい」と出した）
describe("WASM build check against main", () => {
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const isNewer = (m: string[]) => m.filter((x) => x.includes("main にもっと新しい"));
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  /** GitHub の代わりの器と、その写し（作業フォルダ） */
  function setup() {
    const top = mkdtempSync(join(tmpdir(), "mj-wasm-main-"));
    dirs.push(top);
    const hub = join(top, "hub");
    const root = join(top, "work");
    const write = (where: string, path: string, text: string) => {
      mkdirSync(join(where, path, ".."), { recursive: true });
      writeFileSync(join(where, path), text);
    };
    const commit = (where: string, path: string, text: string) => {
      write(where, path, text);
      git(where, "add", "-A");
      git(where, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", text);
      return git(where, "rev-parse", "HEAD");
    };
    mkdirSync(hub);
    git(hub, "init", "-q", "-b", "main");
    write(hub, "Cargo.toml", "[workspace]\n");
    write(hub, "Cargo.lock", "# lock\n");
    write(hub, "crates/mj-wasm/Cargo.toml", '[package]\nname = "mj-wasm"\n');
    const first = commit(hub, "crates/mj-wasm/src/lib.rs", "v1");
    git(top, "clone", "-q", hub, root);
    const pkg = join(top, "pkg");
    mkdirSync(pkg);
    const built = (c: string) => writeFileSync(join(pkg, "build-info.json"), JSON.stringify({ sources_commit: c, dirty: false }));
    built(first);
    return { top, hub, root, pkg, built, core: (w: string, t: string) => commit(w, "crates/mj-wasm/src/lib.rs", t), doc: (w: string, t: string) => commit(w, "docs/x.md", t), check: () => checkWasm(root, pkg, join(top, "dist")) };
  }

  it("says nothing when the local origin/main is the older one (the false notice of 2026-12-17)", () => {
    const s = setup();
    s.built(s.core(s.root, "v2")); // 作業フォルダの方が進んでいて、WASM もそこから作った。手元の origin/main は v1 のまま
    expect(s.check()).toEqual([]);
  }, GIT_MS);
  it("says so when main has a source commit the folder lacks, and not for a commit of documents", () => {
    const s = setup();
    s.doc(s.hub, "doc");
    git(s.root, "fetch", "-q");
    expect(s.check()).toEqual([]);
    const c = s.core(s.hub, "v2");
    git(s.root, "fetch", "-q");
    expect(isNewer(s.check())).toHaveLength(1);
    expect(isNewer(s.check())[0]).toContain(c.slice(0, 7));
    // 取り込んだだけで作り直していない：「WASM が古い」の方だけ
    git(s.root, "merge", "-q", "--ff-only", "origin/main");
    expect(isNewer(s.check())).toEqual([]);
    expect(s.check()[0]).toContain("WASM が古い可能性があります");
  }, GIT_MS);
  it("asks the main of the remote without moving the local one; unfetched commits are not called a newer mj-core", async () => {
    const s = setup();
    const local = git(s.root, "rev-parse", "origin/main");
    expect(checkRemoteMain(s.root, s.pkg, await remoteMain(s.root))).toEqual([]);
    const tip = s.core(s.hub, "v2");
    const got = checkRemoteMain(s.root, s.pkg, await remoteMain(s.root));
    expect(got).toHaveLength(1);
    expect(got[0]).toContain(`取ってきていないコミットがあります（${tip.slice(0, 7)}）`);
    expect(git(s.root, "rev-parse", "origin/main")).toBe(local);
    // 中身だけ手元にあり、origin/main は古い：入っていない mj-core だと分かる
    git(s.root, "fetch", "-q", s.hub, "main:refs/tmp/main");
    git(s.root, "update-ref", "refs/remotes/origin/main", local);
    expect(isNewer(checkRemoteMain(s.root, s.pkg, tip))).toHaveLength(1);
    // その後に取ってくれば、起動のときの確かめが知らせるので、裏の確かめはくり返さない
    git(s.root, "fetch", "-q");
    expect(isNewer(s.check())).toHaveLength(1);
    expect(checkRemoteMain(s.root, s.pkg, tip)).toEqual([]);
  }, GIT_MS);
  it("offline: compares with the local origin/main only and says so", async () => {
    const s = setup();
    git(s.root, "remote", "set-url", "origin", join(s.top, "nowhere"));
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
