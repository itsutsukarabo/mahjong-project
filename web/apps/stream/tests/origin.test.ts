// 始まりのモデルの元をたどる（server/origin.ts、STREAM_UI §3.3、2026-12-15 オーナー）。学習のフォルダの形を一時のフォルダにまねる
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ORIGIN_MAX_HOPS, resolveOrigin } from "../server/origin";
import { RunWatcher } from "../server/watch";

let root = "";
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = "";
});

/** <root>/runs/<run>/events.jsonl と、モデルの横の .json（中身は path → 記録） */
function make(run: string, initFrom: string | null, sidecars: Record<string, object>): string {
  root = mkdtempSync(join(tmpdir(), "mj-origin-"));
  const dir = join(root, "runs", run);
  mkdirSync(dir, { recursive: true });
  const rows = [{ event: "start", update: 0, time: 1 }, ...(initFrom ? [{ event: "init_from", path: initFrom, source_update: 0, source_name: "s3c_init", time: 2 }] : [])];
  writeFileSync(join(dir, "events.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  for (const [p, rec] of Object.entries(sidecars)) {
    const f = join(root, p.replace(/\\/g, "/").replace(/\.pt$/, ".json"));
    mkdirSync(join(f, ".."), { recursive: true });
    writeFileSync(f, JSON.stringify(rec));
  }
  return dir;
}

describe("resolveOrigin", () => {
  it("s3d1 → s3_ref/u560_h.pt → u560_h.json → s3's u560 (the real records of 2026-12-15)", () => {
    const dir = make("s3d1", "runs/s3_ref/u560_h.pt", { "runs/s3_ref/u560_h.pt": { init: "runs\\s3\\ckpt\\u0000560.pt", source_update: 560, source_name: null } });
    expect(resolveOrigin(dir)).toEqual({ run: "s3", update: 560 });
  });
  it("follows source as well as init, over two steps (s3b: u560_h_p3 → u560_h_raw → s3's u560)", () => {
    const dir = make("s3b", "runs/s3b_init/u560_h_p3.pt", {
      "runs/s3b_init/u560_h_p3.pt": { source: "runs\\s3_ref\\u560_h_raw.pt", source_update: 0 },
      "runs/s3_ref/u560_h_raw.pt": { init: "runs\\s3\\ckpt\\u0000560.pt", source_update: 560 },
    });
    expect(resolveOrigin(dir)).toEqual({ run: "s3", update: 560 });
  });
  it("init_from straight at a checkpoint needs no side record", () => {
    expect(resolveOrigin(make("x", "runs/s2d/ckpt/u0001087.pt", {}))).toEqual({ run: "s2d", update: 1087 });
  });
  it("stops at a loop, at the hop limit, at a missing record, and without init_from: null (the screen keeps 「AI（u0）」)", () => {
    expect(resolveOrigin(make("loop", "runs/a/m.pt", { "runs/a/m.pt": { init: "runs/b/m.pt" }, "runs/b/m.pt": { source: "runs\\a\\m.pt" } }))).toBeNull();
    rmSync(root, { recursive: true, force: true });
    // 上限より 1 つ長い鎖
    const chain: Record<string, object> = {};
    for (let i = 0; i <= ORIGIN_MAX_HOPS; i++) chain[`runs/c/m${i}.pt`] = { init: i === ORIGIN_MAX_HOPS ? "runs/s3/ckpt/u0000560.pt" : `runs/c/m${i + 1}.pt` };
    expect(resolveOrigin(make("long", "runs/c/m0.pt", chain))).toBeNull();
    rmSync(root, { recursive: true, force: true });
    // 上限ちょうどの鎖は着く
    const ok: Record<string, object> = {};
    for (let i = 0; i < ORIGIN_MAX_HOPS; i++) ok[`runs/c/m${i}.pt`] = { init: i === ORIGIN_MAX_HOPS - 1 ? "runs/s3/ckpt/u0000560.pt" : `runs/c/m${i + 1}.pt` };
    expect(resolveOrigin(make("five", "runs/c/m0.pt", ok))).toEqual({ run: "s3", update: 560 });
    rmSync(root, { recursive: true, force: true });
    expect(resolveOrigin(make("gone", "runs/s3_ref/none.pt", {}))).toBeNull();
    rmSync(root, { recursive: true, force: true });
    expect(resolveOrigin(make("fresh", null, {}))).toBeNull();
  });
});

describe("RunWatcher sends the origin once", () => {
  it("as an origin message after the init_from row, and in the snapshot", () => {
    const dir = make("s3d1", "runs/s3_ref/u560_h.pt", { "runs/s3_ref/u560_h.pt": { init: "runs\\s3\\ckpt\\u0000560.pt" } });
    const w = new RunWatcher(dir, 2, false);
    const first = w.poll().filter((m) => m.type === "origin");
    expect(first).toEqual([{ type: "origin", run: 2, origin: { run: "s3", update: 560 } }]);
    // 次の見回りでは読み直さない（記録を消しても覚えたまま）
    rmSync(join(root, "runs", "s3_ref"), { recursive: true, force: true });
    expect(w.poll().filter((m) => m.type === "origin")).toEqual([]);
    expect(w.snapshot().filter((m) => m.type === "origin")).toEqual([{ type: "origin", run: 2, origin: { run: "s3", update: 560 } }]);
  });
  it("null for a run without init_from", () => {
    const w = new RunWatcher(make("fresh", null, {}), 0, false);
    expect(w.poll().filter((m) => m.type === "origin")).toEqual([]);
    expect(w.snapshot().filter((m) => m.type === "origin")).toEqual([{ type: "origin", run: 0, origin: null }]);
  });
});
