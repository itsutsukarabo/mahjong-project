// WASM の中身を決めるソースの指紋（GAME_UI §8.5 S1-0c、web/scripts/wasm-sources.mjs）：依存をたどる・取り込むファイルも入る・テストは入らない
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { wasmCrates, wasmSourcesPrint } from "../../../../scripts/wasm-sources.mjs";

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
