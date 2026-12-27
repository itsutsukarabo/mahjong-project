// git を打つ前に、リポジトリを指す git の環境変数を外す（オーナー 2026-12-27。check.sh の外で回した時の二重の守り）。
// きっかけ：2026-12-26 20:22 JST、pre-push のフックの中で回った wasm.test.ts の git init・commit が、フックから受け継いだ GIT_DIR などのせいで
// 一時のフォルダでなく本物のリポジトリを相手に動き、共有の .git/config に core.bare = true が書かれた。check.sh は 92ff1440・90fdc6e0 で外している
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";

/** `git rev-parse --local-env-vars` が出す名前（git 2.55。check.sh と同じ一覧） */
export const LOCAL_GIT_ENV = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_OBJECT_DIRECTORY",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_GRAFT_FILE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE",
  "GIT_PREFIX",
  "GIT_SHALLOW_FILE",
  "GIT_COMMON_DIR",
] as const;

let asked: string[] | null = null;

/** 外す名前：上の一覧と、今の git が `--local-env-vars` で出すもの（版が上がって増えた名前も外す）。git がなければ上の一覧だけ */
export function localGitEnvVars(): string[] {
  if (asked === null) {
    const base: NodeJS.ProcessEnv = { ...process.env };
    for (const k of LOCAL_GIT_ENV) delete base[k];
    let more: string[] = [];
    try {
      more = execFileSync("git", ["rev-parse", "--local-env-vars"], { cwd: tmpdir(), env: base, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    } catch {
      more = [];
    }
    asked = [...new Set([...LOCAL_GIT_ENV, ...more])];
  }
  return asked;
}

/** git に渡す環境：env の写しから、リポジトリを指す変数を外したもの（env 自体は変えない） */
export function gitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const k of localGitEnvVars()) delete out[k];
  return out;
}
