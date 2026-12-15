// 包んだ形を out/mj-win/ に作る（試し。署名・インストーラ・アイコン・asar はまだ）。Electron の「手で包む」やり方のとおり、
// Electron の実行ファイル一式に、アプリ（resources/app）と、組み立てた画面（resources/web）・モデルの写し（resources/models）を置く。
//   MJ_TEST_HOOKS=0 pnpm --filter @mj/replay build && pnpm --filter @mj/desktop run pack [--models s3@u560,s3c@u150] [--test-hooks]
// 配る版にはテスト用の入口（window.__game、GAME_UI §9.24）を入れない：画面を MJ_TEST_HOOKS=0 で作っていなければ止まる。
// 包んだ exe で e2e を回すときだけ --test-hooks
// モデルは web/apps/replay/public/models から（git に入れない）。fixture（確かめの資料）は入れない
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
const replay = join(here, "..", "replay");
const dist = join(replay, "dist");
const models = join(replay, "public", "models");
const out = join(here, "out", "mj-win");
const electron = join(dirname(createRequire(import.meta.url).resolve("electron/package.json")), "dist");
if (!existsSync(join(electron, "electron.exe"))) throw new Error("Electron の実行ファイルがない：pnpm --filter @mj/desktop exec install-electron");
if (!existsSync(join(dist, "game.html"))) throw new Error("先に pnpm --filter @mj/replay build");

// テスト用の入口が組み込まれているか（入口の中の名前 crashNow は JS を縮めても残る。画面が描くたびに読む window.__game?.onDraw は外しても残る）
const hooked = readdirSync(join(dist, "assets")).some((f) => f.endsWith(".js") && readFileSync(join(dist, "assets", f), "utf8").includes("crashNow"));
if (hooked && !process.argv.includes("--test-hooks")) throw new Error("画面にテスト用の入口（window.__game）が入っている：MJ_TEST_HOOKS=0 pnpm --filter @mj/replay build で作り直す（e2e 用に包むなら --test-hooks）");
console.log(hooked ? "テスト用の入口あり（--test-hooks）" : "テスト用の入口なし");

const i = process.argv.indexOf("--models");
const want = i >= 0 ? process.argv[i + 1].split(",").filter(Boolean) : null;

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(electron, out, { recursive: true });
renameSync(join(out, "electron.exe"), join(out, "mj.exe"));
rmSync(join(out, "resources", "default_app.asar"), { force: true });
const res = join(out, "resources");
cpSync(join(here, "src"), join(res, "app", "src"), { recursive: true });
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
writeFileSync(join(res, "app", "package.json"), JSON.stringify({ name: pkg.name, version: pkg.version, type: pkg.type, main: pkg.main }));
// 画面：対戦と牌譜再生だけ（試験用の牌譜・見本のページ・モデルの写しは入れない）
cpSync(dist, join(res, "web"), { recursive: true, filter: (p) => !/[\\/](models|fixtures)$|[\\/](fixed|melds|tiles|fever|online)\.html$/.test(p.slice(dist.length)) });
mkdirSync(join(res, "models"), { recursive: true });
if (existsSync(join(models, "index.json"))) {
  const index = JSON.parse(readFileSync(join(models, "index.json"), "utf8"));
  index.models = index.models.filter((m) => !want || want.includes(m.id));
  for (const m of index.models) {
    mkdirSync(join(res, "models", m.id));
    for (const f of ["manifest.json", "model.onnx"]) cpSync(join(models, m.id, f), join(res, "models", m.id, f));
  }
  writeFileSync(join(res, "models", "index.json"), JSON.stringify(index, null, 1));
}

/** @param {string} p @returns {number} */
const size = (p) => (statSync(p).isDirectory() ? readdirSync(p).reduce((a, f) => a + size(join(p, f)), 0) : statSync(p).size);
const mb = (/** @type {number} */ n) => `${(n / 1e6).toFixed(1)} MB`;
const all = size(out);
const [web, mod] = [size(join(res, "web")), size(join(res, "models"))];
console.log(`${out}\n全部 ${mb(all)}：Electron ${mb(all - web - mod)}・画面 ${mb(web)}・モデル ${mb(mod)}`);
