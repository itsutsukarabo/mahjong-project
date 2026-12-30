// WASM の中身を決めるソースの指紋（GAME_UI §8.5 S1-0c、web/scripts/wasm-sources.mjs）：依存をたどる・取り込むファイルも入る・テストは入らない
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type GitRun, wasmCrates, wasmSourcePaths, wasmSourcesCommit, wasmSourcesPrint } from "../../../../scripts/wasm-sources.mjs";

// 止める上限だけ（速さの決まりではない）：git や多くのファイルを作るので、学習と同じ PC で低い優先度で回すと 5 秒の既定を越えることがある
// （GAME_UI §8.5「PC の忙しさに頼らない」。手元の値は 30〜340 ms、2026-12-30）。遅くなったことは、この上限ではなく時間の記録で見る
const STOP_MS = 60_000;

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
}, STOP_MS);

it("does not change for tests, crates mj-wasm does not use, files not included, or CRLF", () => {
  const p0 = wasmSourcesPrint(root);
  put("crates/mj-core/tests/a.rs", "#[test] fn t() {}\n");
  put("crates/mj-py/src/lib.rs", "// py\n");
  put("rules/other.toml", "b = 2\n");
  put("crates/mj-wasm/src/lib.rs", "pub fn a() {}\r\n");
  expect(wasmSourcesPrint(root)).toEqual(p0);
  expect(p0.files).toBe(11); // 4 クレートの src と Cargo.toml、rules/t.toml、Cargo.toml・Cargo.lock
}, STOP_MS);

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

// 偽の git（オーナー 2026-12-26 の (イ)）：本物の git を立ち上げない。前は 1 つの it で git を 25 回立ち上げ、PC が重いと（BelowNormal の
// プロセスがふつうの優先度の仕事に押されて）1 回が数秒かかり、worker の連絡（onTaskUpdate）とテストの上限の 30 秒を越えた。
// 本物の git での動きは、CI の web-setup の `pnpm build:wasm`（.github/actions/web-setup/action.yml）と配信の apps/stream/tests/wasm.test.ts が通す。
//
// 合わせた根拠：wasmSourcesCommit（web/scripts/wasm-sources.mjs）が呼ぶのは次の 2 つだけで、答えの受け方は wasm-sources.mjs の git()
// （出力の前後の空白を除く。終了コードが 0 でなければ null）。ほかの呼び方が来たら、偽の git は投げる（関数の呼び方が変わったら、ここを合わせ直す）
// - `log -1 --format=%H -- <paths>`：<paths>（ファイルかフォルダ）の下のどれかを変えた一番新しいコミットの 40 字の番号。どのコミットも変えていなければ空
// - `status --porcelain -- <paths>`：<paths> の下で、今のコミットと作業の木で違う・新しいファイルごとに 1 行。同じなら空
// - 倉庫がない（init の前）：本物の git は「not a git repository」で終了コード 128 → null
type Snap = Map<string, string>;
const snap = (): Snap => {
  const out: Snap = new Map();
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.set(relative(root, p).replaceAll("\\", "/"), readFileSync(p, "utf8"));
    }
  };
  walk(root);
  return out;
};
const under = (file: string, paths: string[]) => paths.some((p) => file === p || file.startsWith(`${p}/`));
const changed = (a: Snap, b: Snap) => [...new Set([...a.keys(), ...b.keys()])].filter((f) => a.get(f) !== b.get(f));
let repo: { commits: { id: string; snap: Snap }[] } | null = null;
const fakeGit: GitRun = (_root, args) => {
  if (!repo) return null;
  const [cmd, ...rest] = args;
  const dash = rest.indexOf("--");
  const opts = rest.slice(0, dash).join(" ");
  const paths = rest.slice(dash + 1);
  if (cmd === "log" && opts === "-1 --format=%H") {
    const hits = repo.commits.filter((c, i) => changed(repo!.commits[i - 1]?.snap ?? new Map(), c.snap).some((f) => under(f, paths)));
    return hits.at(-1)?.id ?? "";
  }
  if (cmd === "status" && opts === "--porcelain") return changed(repo.commits.at(-1)?.snap ?? new Map(), snap()).filter((f) => under(f, paths)).map((f) => ` M ${f}`).join("\n");
  throw new Error(`偽の git が知らない呼び方：${args.join(" ")}`);
};
const init = () => (repo = { commits: [] });
const commitAll = (msg: string) => {
  const id = createHash("sha1").update(`${repo!.commits.length}:${msg}`).digest("hex");
  repo!.commits.push({ id, snap: snap() });
  return id;
};
beforeEach(() => (repo = null));

it("wasmSourcesCommit moves on a commit that changes only mj-bots (or only an included rules file), and not on other commits", () => {
  put("crates/mj-wasm/Cargo.toml", "[dependencies]\nmj-log.workspace = true\nmj-bots.workspace = true\n");
  put("crates/mj-bots/Cargo.toml", "[dependencies]\nmj-core.workspace = true\n");
  put("crates/mj-bots/src/lib.rs", "// bot 1\n");
  init();
  const c1 = commitAll("first");
  expect(wasmSourcesCommit(root, fakeGit)).toEqual({ commit: c1, dirty: false });
  put("crates/mj-bots/src/lib.rs", "// bot 2\n");
  expect(wasmSourcesCommit(root, fakeGit)).toEqual({ commit: c1, dirty: true });
  const c2 = commitAll("only mj-bots");
  expect(wasmSourcesCommit(root, fakeGit).commit).toBe(c2);
  put("rules/t.toml", "a = 3\n");
  const c3 = commitAll("only an included rules file");
  expect(wasmSourcesCommit(root, fakeGit).commit).toBe(c3);
  // 使っていないクレート・取り込まないファイル・テストだけのコミットでは進まない
  put("crates/mj-py/src/lib.rs", "// py 2\n");
  put("rules/other.toml", "b = 3\n");
  put("crates/mj-core/tests/a.rs", "// t\n");
  commitAll("unrelated");
  expect(wasmSourcesCommit(root, fakeGit)).toEqual({ commit: c3, dirty: false });
}, STOP_MS);

it("wasmSourcesCommit is null without git", () => {
  expect(wasmSourcesCommit(root, fakeGit)).toEqual({ commit: null, dirty: false });
});

it("the fake git refuses a call wasmSourcesCommit does not make (so a change in the calls shows here)", () => {
  init();
  expect(() => fakeGit(root, ["rev-parse", "HEAD"])).toThrow("偽の git が知らない呼び方");
});
