// 手元で一部だけを回す引数（scripts/pw-pick.mjs）のテスト。Playwright の --list で、選んだ引数で回るファイルを数える（ブラウザ・サーバーは起動しない）。
// 2026-12-31 22:20 の件：対戦を除いたつもりの引数に perf.spec.ts（stream-perf、pc・phone に dependencies）が入っていて、
// Playwright がファイルの絞り込みを dependencies の project に当てないので、対戦の game*.spec.ts が全部回った
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { pick } from "../scripts/pw-pick.mjs";

const replay = fileURLToPath(new URL("../../replay/", import.meta.url));
// 止まった時の打ち切りだけ（--list は全部の spec を読むので、ふだんで 10 秒ほど）
const STOP_MS = 180_000;
const execFileP = promisify(execFile);
const listed = async (args: string[]) => {
  const bin = fileURLToPath(new URL("../../replay/node_modules/@playwright/test/cli.js", import.meta.url));
  const { stdout } = await execFileP(process.execPath, [bin, "test", "--list", ...args], { cwd: replay, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, CI: "" } });
  // 出る名前は replay の tests から見た形（配信画面のものは ..\..\stream\tests\x.spec.ts）。pick の形（replay から見た ../stream/tests/x）にそろえる
  const files = new Set([...stdout.matchAll(/› ((?:\.\.[\\/]){2}stream[\\/]tests[\\/])?([\w.-]+\.spec\.ts):\d+/g)].map((m) => (m[1] ? `../stream/tests/${m[2]}` : m[2]!)));
  return [...files];
};

describe("pw-pick no-game", () => {
  it("lists no game*.spec.ts and no perf.spec.ts, but every other replay and stream spec", async () => {
    const args = pick("no-game");
    expect(args).toContain("--no-deps");
    const files = await listed(args);
    expect(files.filter((f) => /^game/.test(f))).toEqual([]);
    expect(files).not.toContain("../stream/tests/perf.spec.ts");
    expect(files).toContain("fever-result.spec.ts");
    expect(files).toContain("../stream/tests/yonma.spec.ts");
    expect(files.length).toBe(args.length - 1);
  }, STOP_MS);
  it("the old form (perf.spec.ts in the list, no --no-deps) pulls in the game specs through the dependencies", async () => {
    const old = [...pick("no-game").filter((a) => a !== "--no-deps"), "../stream/tests/perf.spec.ts"];
    const files = await listed(old);
    expect(files.filter((f) => /^game/.test(f)).length).toBeGreaterThan(0);
  }, STOP_MS);
});
