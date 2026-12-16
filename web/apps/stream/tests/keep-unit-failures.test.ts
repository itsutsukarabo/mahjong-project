// 落ちた単体テストの記録（tests/keep-unit-failures.ts）：わざと落とした小さなテストを本物の vitest で回し、名前とエラーの文が残ること、
// 回し直しても消えないこと、通ったときは何も作らないこと
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const vitest = join(dirname(createRequire(import.meta.url).resolve("vitest/package.json")), "vitest.mjs");

it("keeps the name and the error of every failed unit test, over runs, and nothing when all pass", { timeout: 60_000 }, () => {
  const root = mkdtempSync(join(tmpdir(), "mj-unit-"));
  const out = join(root, "kept");
  try {
    const run = (body: string) => {
      mkdirSync(join(root, "t"), { recursive: true });
      writeFileSync(join(root, "t", "a.test.ts"), body);
      const { VITEST: _v, VITEST_POOL_ID: _p, VITEST_WORKER_ID: _w, ...env } = process.env;
      return spawnSync(process.execPath, [vitest, "run", "--root", root, "--globals", "--reporter=default", `--reporter=${join(here, "keep-unit-failures.ts")}`], { env: { ...env, MJ_UNIT_FAILURES_DIR: out }, encoding: "utf8" });
    };
    const ok = run(`it("fine", () => {});`);
    expect(ok.status, ok.stdout + ok.stderr).toBe(0);
    expect(existsSync(out)).toBe(false);
    expect(run(`describe("群", () => { it("fine", () => {}); it("落ちる 1", () => { expect(1 + 1).toBe(3); }); it("落ちる 2", () => { throw new Error("boom"); }); });`).status).toBe(1);
    const first = readdirSync(out);
    expect(first).toHaveLength(1);
    const log = readFileSync(join(out, first[0]!), "utf8");
    for (const x of ["a.test.ts › 群 > 落ちる 1", "expected 2 to be 3", "a.test.ts › 群 > 落ちる 2", "boom"]) expect(log).toContain(x);
    expect(log).not.toContain("fine");
    expect(run(`describe("前の準備", () => { beforeAll(() => { throw new Error("no server"); }); it("x", () => {}); });`).status).toBe(1);
    expect(run(`throw new Error("cannot load");`).status).toBe(1);
    const all = readdirSync(out);
    expect(all).toHaveLength(3);
    expect(all).toContain(first[0]);
    const rest = all.filter((f) => f !== first[0]).map((f) => readFileSync(join(out, f), "utf8")).join("");
    for (const x of ["前の準備", "no server", "cannot load"]) expect(rest).toContain(x);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
