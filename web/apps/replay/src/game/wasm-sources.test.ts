// WASM の中身を決めるソースの指紋（GAME_UI §8.5 S1-0c、web/scripts/wasm-sources.mjs）：依存をたどる・取り込むファイルも入る・テストは入らない
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { wasmCrates, wasmSourcePaths, wasmSourcesCommit, wasmSourcesPrint } from "../../../../scripts/wasm-sources.mjs";

let root = "";
const put = (p: string, body: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), body);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mj-wasm-print-"));
  put("Cargo.toml", "[workspace]\n");
  put("Cargo.lock", "# lock\n");
  put("crates/mj-wasm/Cargo.toml", '[dependencies]\nmj-log = { workspace = true, default-features = false }\nmj-features.workspace = true\nserde_json.workspace = true\n\n[dev-dependencies]\nmj-test-only.workspace = true\n');
  put("crates/mj-wasm/src/lib.rs", "pub fn a() {}\n");
  put("crates/mj-log/Cargo.toml", "[dependencies]\nmj-core.workspace = true\n");
  put("crates/mj-log/src/lib.rs", "\n");
  put("crates/mj-features/Cargo.toml", "[dependencies]\nmj-core.workspace = true\n");
  put("crates/mj-features/src/lib.rs", "\n");
  put("crates/mj-core/Cargo.toml", "[package]\nname = \"mj-core\"\n");
  put("crates/mj-core/src/rules.rs", 'pub const T: &str = include_str!("../../../rules/t.toml");\n');
  put("rules/t.toml", "a = 1\n");
  put("rules/other.toml", "b = 1\n");
  put("crates/mj-py/Cargo.toml", "[dependencies]\nmj-core.workspace = true\n");
  put("crates/mj-py/src/lib.rs", "\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("follows the mj-* dependencies of mj-wasm (not dev-dependencies, not other crates)", () => {
  expect(wasmCrates(root)).toEqual(["mj-core", "mj-features", "mj-log", "mj-wasm"]);
});

it("changes when a used crate, Cargo.lock or an included rules file changes", () => {
  const p0 = wasmSourcesPrint(root).print;
  for (const [file, body] of [
    ["crates/mj-features/src/lib.rs", "// obs\n"],
    ["Cargo.lock", "# lock 2\n"],
    ["rules/t.toml", "a = 2\n"],
    ["crates/mj-core/Cargo.toml", "[package]\nname = \"mj-core\"\nversion = \"2\"\n"],
  ] as const) {
    const before = wasmSourcesPrint(root).print;
    put(file, body);
    expect(wasmSourcesPrint(root).print, file).not.toBe(before);
  }
  expect(wasmSourcesPrint(root).print).not.toBe(p0);
});

it("does not change for tests, crates mj-wasm does not use, files not included, or CRLF", () => {
  const p0 = wasmSourcesPrint(root);
  put("crates/mj-core/tests/a.rs", "#[test] fn t() {}\n");
  put("crates/mj-py/src/lib.rs", "// py\n");
  put("rules/other.toml", "b = 2\n");
  put("crates/mj-wasm/src/lib.rs", "pub fn a() {}\r\n");
  expect(wasmSourcesPrint(root)).toEqual(p0);
  expect(p0.files).toBe(11); // 4 クレートの src と Cargo.toml、rules/t.toml、Cargo.toml・Cargo.lock
});

// --- 関数の決まり（対戦の build-wasm.mjs と、配信の wasm-check.ts の両方が使う。変えるなら両方のセッションに知らせる） ---

it("wasmSourcePaths returns repo-relative, '/'-separated, sorted paths: each used crate's src folder, Cargo.toml (and build.rs), the included files, and the workspace Cargo.toml/Cargo.lock", () => {
  put("crates/mj-log/build.rs", "fn main() {}\n");
  expect(wasmSourcePaths(root)).toEqual([
    "Cargo.lock",
    "Cargo.toml",
    "crates/mj-core/Cargo.toml",
    "crates/mj-core/src",
    "crates/mj-features/Cargo.toml",
    "crates/mj-features/src",
    "crates/mj-log/Cargo.toml",
    "crates/mj-log/build.rs",
    "crates/mj-log/src",
    "crates/mj-wasm/Cargo.toml",
    "crates/mj-wasm/src",
    "rules/t.toml",
  ]);
});

const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const commitAll = (msg: string) => {
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", msg);
  return git("rev-parse", "HEAD");
};

it("wasmSourcesCommit moves on a commit that changes only mj-bots (or only an included rules file), and not on other commits", () => {
  put("crates/mj-wasm/Cargo.toml", "[dependencies]\nmj-log.workspace = true\nmj-bots.workspace = true\n");
  put("crates/mj-bots/Cargo.toml", "[dependencies]\nmj-core.workspace = true\n");
  put("crates/mj-bots/src/lib.rs", "// bot 1\n");
  git("init", "-q");
  const c1 = commitAll("first");
  expect(wasmSourcesCommit(root)).toEqual({ commit: c1, dirty: false });
  put("crates/mj-bots/src/lib.rs", "// bot 2\n");
  expect(wasmSourcesCommit(root)).toEqual({ commit: c1, dirty: true });
  const c2 = commitAll("only mj-bots");
  expect(wasmSourcesCommit(root).commit).toBe(c2);
  put("rules/t.toml", "a = 3\n");
  const c3 = commitAll("only an included rules file");
  expect(wasmSourcesCommit(root).commit).toBe(c3);
  // 使っていないクレート・取り込まないファイル・テストだけのコミットでは進まない
  put("crates/mj-py/src/lib.rs", "// py 2\n");
  put("rules/other.toml", "b = 3\n");
  put("crates/mj-core/tests/a.rs", "// t\n");
  commitAll("unrelated");
  expect(wasmSourcesCommit(root)).toEqual({ commit: c3, dirty: false });
  // git を 20 回ほど呼ぶ。push の検査で pytest 3 組と並ぶと既定の 5 秒を超えた（o43、2026-12-20）ので、上限だけ延ばす（確かめる中身は同じ）
}, 30_000);

it("wasmSourcesCommit is null without git", () => {
  expect(wasmSourcesCommit(root)).toEqual({ commit: null, dirty: false });
});
