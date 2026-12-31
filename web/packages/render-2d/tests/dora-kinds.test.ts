// 結果の窓のドラの 2 つの欄（labels.ts の DORA_KINDS・doraHan、オーナー 2026-12-31）。本物の窓は apps/replay の tests/yonma-kita.spec.ts と配信の yonma.spec.ts
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DORA_COLUMNS, DORA_KINDS, YAKU_JA, doraHan } from "../src/labels";

describe("the dora columns of the result window", () => {
  it("are only ドラ and 裏ドラ", () => {
    expect(DORA_COLUMNS.map((c) => YAKU_JA[c])).toEqual(["ドラ", "裏ドラ"]);
  });
  it("add every dora kind but ura into ドラ: dora, red 5, red 7, rainbow 7 and the nuki dora", () => {
    const yaku = [
      { id: "riichi", han: 1 },
      { id: "dora", han: 2 },
      { id: "aka", han: 1 },
      { id: "red_seven", han: 2 },
      { id: "rainbow_seven", han: 1 },
      { id: "kita", han: 3 },
      { id: "ura", han: 1 },
    ];
    expect(doraHan(yaku)).toEqual({ dora: 9, ura: 1 });
    expect(doraHan([{ id: "riichi", han: 1 }])).toEqual({ dora: 0, ura: 0 });
  });
  it("are the same set of ids as the engine's Yaku::is_dora (a new dora kind needs one row in DORA_KINDS)", () => {
    const src = readFileSync(new URL("../../../../crates/mj-core/src/yaku.rs", import.meta.url), "utf8");
    const body = src.slice(src.indexOf("pub fn is_dora"), src.indexOf("}", src.indexOf("pub fn is_dora")));
    const variants = [...body.matchAll(/Yaku::(\w+)/g)].map((m) => m[1]!);
    expect(variants.length).toBeGreaterThan(0);
    const ids = variants.map((v) => {
      const m = new RegExp(`\\b${v} => "(\\w+)"`).exec(src);
      if (!m) throw new Error(`no id for Yaku::${v}`);
      return m[1]!;
    });
    expect(Object.keys(DORA_KINDS).sort()).toEqual(ids.sort());
    expect(Object.entries(DORA_KINDS).filter(([, c]) => c === "ura").map(([id]) => id)).toEqual(["ura"]);
  });
});
