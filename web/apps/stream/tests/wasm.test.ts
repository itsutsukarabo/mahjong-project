import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { wasmSourcesCommit } from "../../../scripts/wasm-sources.mjs";
import { hourTicks } from "../src/charts";
import { checkWasm, compareWasm } from "../server/wasm-check";

describe("WASM build check at startup", () => {
  const info = { sources_commit: "aaaaaaa1111", dirty: false };
  it("is quiet when the WASM was built from the current sources", () => {
    expect(compareWasm(info, { head: "aaaaaaa1111", main: "aaaaaaa1111" }, true)).toEqual([]);
  });
  it("warns when the sources moved on, locally or on main", () => {
    expect(compareWasm(info, { head: "bbbbbbb2222", main: "bbbbbbb2222" }, true)[0]).toContain("WASM が古い可能性があります");
    const onlyMain = compareWasm(info, { head: "aaaaaaa1111", main: "ccccccc3333" }, true);
    expect(onlyMain).toHaveLength(1);
    expect(onlyMain[0]).toContain("main にもっと新しい mj-core");
  });
  it("tells how to check when there is no build info, and when the page has another WASM", () => {
    expect(compareWasm(null, { head: "a", main: "a" }, null)[0]).toContain("build-info.json");
    expect(compareWasm(info, { head: "aaaaaaa1111", main: "aaaaaaa1111" }, false)[0]).toContain("pnpm --filter @mj/stream build");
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
  });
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
