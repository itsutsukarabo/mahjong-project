import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RunWatcher } from "../server/watch";
import { groupSamples } from "../src/controls";
import type { SampleEntry } from "../shared/protocol";

const e = (update: number, mode: "greedy" | "sample", game: string, wall: "same" | "new"): SampleEntry => ({ id: `u${update}/${game}.${mode}`, update, mode, game, time: 0, wall });

describe("sample list (STREAM_UI 3.8)", () => {
  const list = [e(10, "sample", "g-2", "new"), e(20, "greedy", "g-9", "new"), e(20, "sample", "g-1", "same"), e(20, "greedy", "g-1", "same"), e(10, "greedy", "g-1", "same")];

  it("groups by update (newest first), greedy before sample, same wall before new", () => {
    const g = groupSamples(list, "all", "all");
    expect(g.map((x) => x.update)).toEqual([20, 10]);
    expect(g[0]!.items.map((x) => `${x.mode}:${x.wall}:${x.game}`)).toEqual(["greedy:same:g-1", "greedy:new:g-9", "sample:same:g-1"]);
  });

  it("filters by mode and wall", () => {
    expect(groupSamples(list, "sample", "all").flatMap((x) => x.items.map((i) => i.id))).toEqual(["u20/g-1.sample", "u10/g-2.sample"]);
    expect(groupSamples(list, "all", "new").flatMap((x) => x.items.map((i) => i.id))).toEqual(["u20/g-9.greedy", "u10/g-2.sample"]);
  });
});

describe("same or new wall", () => {
  let dir = "";
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const put = (u: number, name: string, mode: string) => {
    const d = join(dir, "samples", `u${String(u).padStart(7, "0")}`);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, `${name}.${mode}.mjlog.jsonl`), '{"type":"game_start"}\n{"type":"game_end"}\n');
    writeFileSync(join(d, `${name}.${mode}.annot.jsonl`), "{}\n");
  };
  it("calls a log 'same' when its name (wall seed) appears in two updates, or when the name says so", () => {
    dir = mkdtempSync(join(tmpdir(), "mj-samples-"));
    put(10, "mjpy-777-28", "greedy");
    put(20, "mjpy-777-28", "greedy");
    put(20, "mjpy-777-40741", "greedy");
    put(20, "mjpy-777-5.fixed", "sample");
    const w = new RunWatcher(dir);
    w.poll();
    w.poll(); // 大きさが変わらなくなってから一覧に出る
    const wall = Object.fromEntries(w.sampleList().map((x) => [x.id, x.wall]));
    expect(wall).toEqual({
      "u0000010/mjpy-777-28.greedy": "same",
      "u0000020/mjpy-777-28.greedy": "same",
      "u0000020/mjpy-777-40741.greedy": "new",
      "u0000020/mjpy-777-5.fixed.sample": "same",
    });
  });
});
