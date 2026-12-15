#!/usr/bin/env node
// サーバーの上で使う、版の入れ替えの台本（GAME_UI §10.2.15）。node だけで動く（部品は要らない）。
//   sudo node release.mjs status                                今の版・打っている対局の数
//   sudo node release.mjs install <mj-game-….tar.gz> --sha256 <手元の pack が出した値> [--force]
//   sudo node release.mjs rollback [--force]                    1 つ前の版に戻す
// - 対局の途中なら止まる（--force で、対局を切って入れ替える）
// - 新しい版が動いたことを /status の版の名前で確かめ、だめなら自分で前の版に戻す
// - 残すのは新しい方から 3 つ。消すのは releases/ の中の、release.json の名前がフォルダの名前と同じものだけ
// 置き場所：/opt/mj-game/releases/<版>/ と、今の版を指す /opt/mj-game/current
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

const ID = /^\d{8}-\d{4}-[0-9a-f]{7}(-dirty)?$/;
const KEEP = 3;

/**
 * @typedef {{ release: string, playing: number }} Status
 * @typedef {object} Env
 * @property {string} root 置き場所（/opt/mj-game）
 * @property {() => void} restart サーバーを起動し直す
 * @property {() => Promise<Status | null>} status 動いているサーバーに聞く（答えがなければ null）
 * @property {(line: string) => void} log
 * @property {number} [waitMs] 新しい版を待つ時間
 */

/** @param {Env} env */
function current(env) {
  try {
    return basename(readlinkSync(join(env.root, "current")));
  } catch {
    return null;
  }
}

/** 置いてある版（古い順。名前の頭が作った時刻） @param {Env} env */
export function releases(env) {
  const dir = join(env.root, "releases");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => ID.test(n) && nameIn(join(dir, n)) === n)
    .sort();
}

/** @param {string} dir */
function nameIn(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, "release.json"), "utf8")).id;
  } catch {
    return null;
  }
}

/** current を差し替える（Linux では rename が 1 度で置き換えるので、途中の形が見えない） @param {Env} env @param {string} id */
function point(env, id) {
  const link = join(env.root, "current");
  const next = `${link}.next`;
  rmSync(next, { force: true });
  symlinkSync(join(env.root, "releases", id), next, "junction");
  // Windows（テスト）は、あるものの上に rename できない
  if (process.platform === "win32") rmSync(link, { force: true, recursive: false });
  renameSync(next, link);
}

/** @param {Env} env @param {string} id */
async function waitFor(env, id) {
  const until = Date.now() + (env.waitMs ?? 20_000);
  do {
    if ((await env.status())?.release === id) return true;
    await new Promise((r) => setTimeout(r, 250));
  } while (Date.now() < until);
  return false;
}

/** 対局の途中なら断る @param {Env} env @param {boolean} force */
async function idle(env, force) {
  const s = await env.status();
  if (s && s.playing > 0 && !force) throw new Error(`対局の途中です（${s.playing} 卓）。終わってからか、--force で切って入れ替えてください`);
}

/** id に替えて、動いたかを見る。だめなら前に戻す @param {Env} env @param {string} id */
async function switchTo(env, id) {
  const before = current(env);
  const restart = () => {
    try {
      env.restart();
    } catch (e) {
      env.log(`起動し直せません：${e instanceof Error ? e.message : e}`);
    }
  };
  point(env, id);
  restart();
  if (await waitFor(env, id)) return env.log(`${id} が動いています${before ? `（前は ${before}）` : ""}`);
  if (before === null || before === id) throw new Error(`${id} が動きません（戻す前の版はありません）。journalctl -u mj-game を見てください`);
  point(env, before);
  restart();
  const back = await waitFor(env, before);
  throw new Error(`${id} が動かないので ${before} に戻しました${back ? "" : "。前の版も動いていません。journalctl -u mj-game を見てください"}`);
}

/** @param {Env} env @param {string} file @param {{ sha256: string, force?: boolean }} o */
export async function install(env, file, o) {
  const sha = createHash("sha256").update(readFileSync(file)).digest("hex");
  if (sha !== o.sha256.toLowerCase()) throw new Error(`ファイルの sha256 が違います（${sha}）。送り直してください`);
  await idle(env, o.force === true);
  const dir = join(env.root, "releases");
  mkdirSync(dir, { recursive: true });
  const work = mkdtempSync(join(dir, ".new-"));
  let id;
  try {
    execFileSync("tar", ["-xz", "--no-same-owner", "-C", basename(work)], { cwd: dir, input: readFileSync(file), stdio: ["pipe", "ignore", "pipe"] });
    const found = readdirSync(work);
    id = found[0];
    if (found.length !== 1 || !id || !ID.test(id) || nameIn(join(work, id)) !== id) throw new Error("mj-game の版のファイルではありません");
    if (existsSync(join(dir, id))) throw new Error(`${id} はもう置いてあります`);
    // サーバーを動かす利用者（mj-game）が読めるように
    if (process.platform !== "win32") execFileSync("chmod", ["-R", "u=rwX,go=rX", join(work, id)]);
    renameSync(join(work, id), join(dir, id));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  await switchTo(env, id);
  const now = current(env);
  for (const old of releases(env).filter((x) => x !== now).slice(0, -(KEEP - 1))) {
    rmSync(join(dir, old), { recursive: true, force: true });
    env.log(`古い版 ${old} を消しました`);
  }
  return id;
}

/** @param {Env} env @param {{ force?: boolean }} o */
export async function rollback(env, o = {}) {
  const now = current(env);
  const before = releases(env).filter((x) => now !== null && x < now).at(-1);
  if (!before) throw new Error("戻せる前の版がありません");
  await idle(env, o.force === true);
  await switchTo(env, before);
  return before;
}

/** @param {string[]} argv */
async function main(argv) {
  const port = Number(process.env.MJ_GS_PORT || 8800);
  /** @type {Env} */
  const env = {
    root: "/opt/mj-game",
    restart: () => void execFileSync("systemctl", ["restart", "mj-game"], { stdio: "inherit" }),
    status: async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/status`, { signal: AbortSignal.timeout(2000) });
        return r.ok ? await r.json() : null;
      } catch {
        return null;
      }
    },
    log: (l) => console.log(l),
  };
  const [cmd, file] = argv;
  const force = argv.includes("--force");
  const i = argv.indexOf("--sha256");
  if (cmd === "status") {
    const s = await env.status();
    console.log(s ? `動いている版 ${s.release}・対局の途中 ${s.playing} 卓` : "サーバーは答えません");
    console.log(`置いてある版：${releases(env).join("、") || "なし"}（今 ${current(env) ?? "なし"}）`);
  } else if (cmd === "install" && file && i > 0 && argv[i + 1]) await install(env, file, { sha256: /** @type {string} */ (argv[i + 1]), force });
  else if (cmd === "rollback") await rollback(env, { force });
  else throw new Error("使い方：release.mjs status ／ install <ファイル> --sha256 <値> [--force] ／ rollback [--force]");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
