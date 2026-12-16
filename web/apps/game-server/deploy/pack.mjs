// 貸しサーバーに置く 1 つのファイル（out/mj-game-<版>.tar.gz）を手元で作る（GAME_UI §10.2.15）。サーバーの上では何も組み立てない。
//   pnpm --filter @mj/game-server run pack [--dirty]
// 先に cd web && pnpm build:wasm。コミットしていない変更があれば止まる（--dirty は試し用。版の名前に -dirty が付く）。
// 入れるもの：まとめたサーバー・ws・WASM・画面（テスト用の入口なし。見本のページ・確かめの資料・学習したモデルは入れない）。秘密は入れない
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { staleWasmMessage } from "./stale.mjs";

const server = join(dirname(fileURLToPath(import.meta.url)), "..");
const replay = join(server, "..", "replay");
const engine = join(server, "..", "..", "packages", "engine", "pkg");
export const out = join(server, "out");

/** @param {string[]} a */
const git = (...a) => execFileSync("git", a, { cwd: server, encoding: "utf8" }).trim();
export const isDirty = () => git("status", "--porcelain", "--untracked-files=no") !== "";
export const commitNow = () => git("rev-parse", "HEAD");

/**
 * work の中に、動かせる形のフォルダを作る（lan.mjs も使う）
 * @param {string} work
 * @returns {{ id: string, root: string }}
 */
export function build(work) {
  if (!existsSync(join(engine, "mj_wasm_bg.wasm"))) throw new Error("WASM がない：cd web && pnpm build:wasm");
  const stale = staleWasmMessage();
  if (stale) throw new Error(stale);
  const commit = commitNow();
  const now = new Date().toISOString();
  const id = `${now.slice(0, 16).replace(/[-:]/g, "").replace("T", "-")}-${commit.slice(0, 7)}${isDirty() ? "-dirty" : ""}`;
  const root = join(work, id);
  const built = join(work, "screen");
  /** @param {string} dir @param {string} to @param {Record<string, string>} env */
  const vite = (dir, to, env = {}) => execFileSync(process.execPath, [join(dir, "node_modules", "vite", "bin", "vite.js"), "build", "--logLevel", "error", "--outDir", to, "--emptyOutDir"], { cwd: dir, env: { ...process.env, ...env }, stdio: "inherit" });
  vite(server, root);
  vite(replay, built, { MJ_TEST_HOOKS: "0" });
  // 入口の中の名前 crashNow は JS を縮めても残る（desktop の pack.mjs と同じ見分け方）
  if (readdirSync(join(built, "assets")).some((f) => f.endsWith(".js") && readFileSync(join(built, "assets", f), "utf8").includes("crashNow"))) throw new Error("画面にテスト用の入口が入っている");
  cpSync(built, join(root, "pages"), { recursive: true, filter: (p) => !/^[\\/]((models|fixtures)|(fixed|melds|tiles|fever)\.html|source-print\.json)$/.test(p.slice(built.length)) });
  // 学習したモデルは入れない。1 人の対局（ブラウザの中で動く）の相手は RuleBot だけになる
  mkdirSync(join(root, "pages", "models"));
  writeFileSync(join(root, "pages", "models", "index.json"), JSON.stringify({ models: [] }));
  cpSync(join(engine, "mj_wasm_bg.wasm"), join(root, "mj_wasm_bg.wasm"));
  // 推論の部品（モデルは入れない：サーバーの MJ_GS_MODELS のフォルダに別に置く。GAME_UI §10.2.19）
  cpSync(createRequire(join(server, "package.json")).resolve("onnxruntime-web/ort-wasm-simd-threaded.wasm"), join(root, "ort-wasm-simd-threaded.wasm"));
  cpSync(realpathSync(join(server, "node_modules", "ws")), join(root, "node_modules", "ws"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "mj-game", private: true, type: "module" }));
  writeFileSync(join(root, "release.json"), JSON.stringify({ id, commit, made_at: now }));
  rmSync(built, { recursive: true, force: true });
  return { id, root };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (isDirty() && !process.argv.includes("--dirty")) throw new Error("コミットしていない変更がある：コミットしてから包む（試しなら --dirty）");
  mkdirSync(out, { recursive: true });
  const work = mkdtempSync(join(out, "pack-"));
  try {
    const { id } = build(work);
    const name = `mj-game-${id}.tar.gz`;
    // 道に C: があると GNU tar が別の機械の名前と読むので、フォルダの中で相対の名前で作る
    execFileSync("tar", ["-czf", name, id], { cwd: work, stdio: "inherit" });
    cpSync(join(work, name), join(out, name));
    const sha = createHash("sha256").update(readFileSync(join(out, name))).digest("hex");
    console.log(`${join(out, name)}\n${(statSync(join(out, name)).size / 1e6).toFixed(1)} MB\nsha256 ${sha}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
