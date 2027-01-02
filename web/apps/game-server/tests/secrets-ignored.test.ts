// 秘密の名前（env・.env・鍵・証明書）が、リポジトリのどこに置いても git に入らない（オーナー 2027-01-02 14:20 の 4）。
// リポジトリは公開なので、サーバーの /etc/mj-game/env と同じ名前のファイルを手元に書いても、add で拾われないことを git check-ignore で見る。
// git は非同期で立ち上げる（同期の起動は増やさない：sync-spawn.test.ts）
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const git = async (args: string[]): Promise<{ out: string; code: number }> => {
  try {
    return { out: (await run("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })).stdout, code: 0 };
  } catch (e) {
    const x = e as { stdout?: string; code?: number };
    return { out: x.stdout ?? "", code: typeof x.code === "number" ? x.code : -1 };
  }
};
/** 置きそうな所（根・サーバー・置く道具・ほかのセッションの所） */
const DIRS = ["", "web/apps/game-server/", "web/apps/game-server/deploy/", "web/", "python/", "crates/", "tools/", "docs/"];
const NAMES = ["env", ".env", ".env.local", ".env.production", "server.key", "cert.pem", "site.crt", "backup.p12", "store.pfx", "id_rsa", "id_ed25519", "id_ecdsa"];
/** paths のうち無視されるもの（git check-ignore は無視されるパスを 1 行ずつ出す。1 つもなければ終わりの番号 1） */
const ignoredOf = async (top: string, paths: string[]): Promise<Set<string>> => {
  const r = await git(["-C", top, "check-ignore", "--no-index", ...paths]);
  if (r.code !== 0 && r.code !== 1) throw new Error(`git check-ignore ended with ${r.code}`);
  return new Set(r.out.split("\n").filter((l) => l !== ""));
};

describe("secret names are never added to git", () => {
  it("every secret name in every folder is ignored, and the example is not", async () => {
    const top = (await git(["rev-parse", "--show-toplevel"])).out.trim();
    const all = DIRS.flatMap((d) => NAMES.map((n) => `${d}${n}`));
    const example = "web/apps/game-server/.env.example";
    const got = await ignoredOf(top, [...all, example]);
    expect(all.filter((p) => !got.has(p))).toEqual([]);
    // 例のファイルは、わざと git に入れてある
    expect(got.has(example)).toBe(false);
  });
  it("git does not hold a file with a secret name now", async () => {
    const top = (await git(["rev-parse", "--show-toplevel"])).out.trim();
    const held = (await git(["-C", top, "ls-files"])).out
      .split("\n")
      .filter((p) => /(^|\/)(env|\.env(\.(?!example$)[^/]*)?|id_(rsa|ed25519|ecdsa)[^/]*)$|\.(key|pem|crt|p12|pfx)$/.test(p));
    expect(held).toEqual([]);
  });
});
