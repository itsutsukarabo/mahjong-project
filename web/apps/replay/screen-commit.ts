// 対戦の画面の版（GAME_UI §9.23、S1-6）：画面を作ったときの、画面のソースを最後に変えたコミット。
// エンジンの版（web/scripts/build-wasm.mjs の sources_commit）と同じ考え方で、ほかの場所（学習・docs）のコミットが進んでも変わらない。
// vite.config.ts が作るときに __SCREEN_COMMIT__ として埋め込み、テスト（game-menu.spec.ts）が同じ関数で答えを出して比べる
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** 画面の中身を決めるソース（リポジトリの根からの道。依存の版は pnpm-lock.yaml） */
export const SCREEN_SOURCES = ["web/apps/replay", "web/packages", "pnpm-lock.yaml"];

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const git = (args: string[]): string | null => {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
};

/** 7 桁のコミット。ソースに未コミットの変更があれば後ろに「+」。git が使えなければ null */
export function screenCommit(): string | null {
  const id = git(["log", "-1", "--format=%h", "--abbrev=7", "--", ...SCREEN_SOURCES]);
  if (!id) return null;
  const dirty = (git(["status", "--porcelain", "--", ...SCREEN_SOURCES]) ?? "") !== "";
  return `${id.slice(0, 7)}${dirty ? "+" : ""}`;
}
