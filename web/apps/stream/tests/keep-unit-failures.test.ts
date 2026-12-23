// 落ちた単体テストの記録（tests/keep-unit-failures.ts）：わざと落とした小さなテストを本物の vitest で回し、名前とエラーの文が残ること、
// 回し直しても消えないこと、通ったときは何も作らないこと。読み込みの準備で落ちたのと読み込みで落ちたのを、同じ回でも別々に見分けること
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
    // 回すたびに t/ を作り直し、渡したファイルだけを置く（名前 → 中身）
    const run = (files: Record<string, string>) => {
      rmSync(join(root, "t"), { recursive: true, force: true });
      mkdirSync(join(root, "t"), { recursive: true });
      for (const [name, body] of Object.entries(files)) writeFileSync(join(root, "t", name), body);
      const { VITEST: _v, VITEST_POOL_ID: _p, VITEST_WORKER_ID: _w, ...env } = process.env;
      return spawnSync(process.execPath, [vitest, "run", "--root", root, "--globals", "--reporter=default", `--reporter=${join(here, "keep-unit-failures.ts")}`], { env: { ...env, MJ_UNIT_FAILURES_DIR: out }, encoding: "utf8" });
    };
    // vitest の起動は 3 回（前は 4 回）。読み込みの準備（beforeAll）で落ちるのと読み込みで落ちるのは 3 回目にまとめ、記録の中でそれぞれの
    // 名前で見分ける。片方だけの形は 2 回目（落ちるテストと、読み込みの準備で落ちるファイル。読み込みで落ちるものはない）で見る。
    // 起動のたびに 1.5〜2 秒かかり、混んだ push の検査で 60 秒を超えた（学習の push の検査 2026-12-23 14:01。手元は 6.3〜7.4 秒）
    const ok = run({ "a.test.ts": `it("fine", () => {});` });
    expect(ok.status, ok.stdout + ok.stderr).toBe(0);
    expect(existsSync(out)).toBe(false);
    const setupFails = `describe("前の準備", () => { beforeAll(() => { throw new Error("no server"); }); it("x", () => {}); });`;
    const loadFails = `throw new Error("cannot load");`;
    expect(run({ "a.test.ts": `describe("群", () => { it("fine", () => {}); it("落ちる 1", () => { expect(1 + 1).toBe(3); }); it("落ちる 2", () => { throw new Error("boom"); }); });`, "s.test.ts": setupFails }).status).toBe(1);
    const first = readdirSync(out);
    expect(first).toHaveLength(1);
    const log = readFileSync(join(out, first[0]!), "utf8");
    // 記録の 1 件ずつ（「■ 名前」から次の「■」まで）
    const entries = (text: string) => text.split(/^■ /m).slice(1);
    const named = (text: string, head: string) => entries(text).filter((e) => e.startsWith(head));
    for (const x of ["a.test.ts › 群 > 落ちる 1", "expected 2 to be 3", "a.test.ts › 群 > 落ちる 2", "boom"]) expect(log).toContain(x);
    expect(log).not.toContain("fine");
    // 片方だけ：読み込みの準備で落ちたものはまとまりの名前で残り、読み込みで落ちたものはない
    expect(named(log, "s.test.ts › 前の準備（まとまり）")).toHaveLength(1);
    expect(named(log, "s.test.ts › 前の準備（まとまり）")[0]).toContain("no server");
    expect(entries(log).filter((e) => e.includes("（ファイル）") || e.includes("cannot load"))).toEqual([]);
    // 両方：別のファイルで同時に。それぞれの名前で 1 件ずつ、エラーの文が入れ違わない
    expect(run({ "s.test.ts": setupFails, "l.test.ts": loadFails }).status).toBe(1);
    const all = readdirSync(out);
    expect(all).toHaveLength(2);
    expect(all).toContain(first[0]);
    const rest = readFileSync(join(out, all.find((f) => f !== first[0])!), "utf8");
    const setupEntry = named(rest, "s.test.ts › 前の準備（まとまり）");
    const loadEntry = named(rest, "l.test.ts（ファイル）");
    expect(setupEntry).toHaveLength(1);
    expect(loadEntry).toHaveLength(1);
    expect(setupEntry[0]).toContain("no server");
    expect(setupEntry[0]).not.toContain("cannot load");
    expect(loadEntry[0]).toContain("cannot load");
    expect(loadEntry[0]).not.toContain("no server");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
