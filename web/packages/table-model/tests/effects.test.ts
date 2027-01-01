// 牌の効果の名前と言葉（src/effects.ts。REPLAY_TILES_UI §6.1 の 6：名前の表は生成した表で、手で写していない）
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EFFECTS } from "@mj/log-types";
import { describe, expect, it } from "vitest";
import { effectOf, effectText, effectTitle } from "../src/effects";

const here = dirname(fileURLToPath(import.meta.url));

describe("effects（生成した表 @mj/log-types の EFFECTS を引くだけ）", () => {
  it("表の全部の行を、同じ行の物で返す（写しでなく、生成した表そのもの）", () => {
    expect(EFFECTS.length).toBeGreaterThan(0);
    for (const e of EFFECTS) {
      expect(effectOf(e.id)).toBe(e);
      expect(effectTitle(e.id)).toBe(e.title);
    }
  });

  it("知らない番号は「効果 <番号>」（画面は壊さない。§4.1）", () => {
    const unknown = Math.max(...EFFECTS.map((e) => e.id)) + 1;
    expect(effectOf(unknown)).toBeNull();
    expect(effectTitle(unknown)).toBe(`効果 ${unknown}`);
    expect(effectText(unknown, 2)).toBe(`効果 ${unknown} 2`);
    expect(effectText(unknown, 0)).toBe(`効果 ${unknown}`);
  });

  it("効果の言葉：ドラは「＋数」、祝儀は「数 枚」、数のない効果（max 0）は名前だけ、ほかは「名前 数」", () => {
    const by = (name: string) => EFFECTS.find((e) => e.name === name);
    const dora = by("dora");
    const chips = by("chips");
    if (dora) expect(effectText(dora.id, 2)).toBe(`${dora.title} ＋2`);
    if (chips) expect(effectText(chips.id, 1)).toBe(`${chips.title} 1 枚`);
    for (const e of EFFECTS) {
      const t = effectText(e.id, 3);
      if (e.max === 0) expect(t).toBe(e.title);
      else if (e.name !== "dora" && e.name !== "chips") expect(t).toBe(`${e.title} 3`);
    }
    // 今の表（fixtures/effects/effects.txt と同じ 1〜8）での見え方
    expect([1, 2, 3, 6].map((id) => effectText(id, 2))).toEqual(["ドラ ＋2", "祝儀 2 枚", "転落カウント 2", "自動ツモ"]);
  });

  it("table-model の src に、効果の表の名前・言葉を手で写していない（§4.2）", () => {
    const src = join(here, "..", "src");
    // 「ドラ」「祝儀」と dora・chips はほかの言葉・ルールのキーにも使う（言葉の付け方も name で見る）ので、それ以外の名前・言葉を探す
    const words = EFFECTS.flatMap((e) => [e.name, e.title]).filter((w) => w.length >= 5 && w !== "chips");
    expect(words.length).toBeGreaterThan(0);
    for (const f of readdirSync(src).filter((n) => n.endsWith(".ts"))) {
      const text = readFileSync(join(src, f), "utf8");
      for (const w of words) expect(text.includes(w), `${f} に ${w}`).toBe(false);
    }
  });
});
