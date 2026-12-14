import { describe, expect, it } from "vitest";
import { modelLabel, parseModelName } from "../src/index";

describe("parseModelName (GAME_UI 9.14-10)", () => {
  it("splits the experiment, the update and the sampling mark", () => {
    expect(parseModelName("s3c@u150")).toEqual({ run: "s3c", update: 150, sample: false });
    expect(parseModelName("s3c@u150（抽選）")).toEqual({ run: "s3c", update: 150, sample: true });
    expect(parseModelName("pool@u00100")).toEqual({ run: "pool", update: 100, sample: false });
    expect(parseModelName("s3@u0")).toEqual({ run: "s3", update: 0, sample: false });
    // 実験の名前に @u が入っていても、最後の @u で分ける
    expect(parseModelName("a@u1@u20")).toEqual({ run: "a@u1", update: 20, sample: false });
  });
  it("returns null for anything else", () => {
    for (const x of ["RuleBot", "rulebot", "", "あなた", "@u150", "s3c@u", "s3c@150", "s3c@u150 x", "（抽選）"]) expect(parseModelName(x), x).toBeNull();
  });
});

describe("modelLabel (GAME_UI 8.6-5)", () => {
  it("writes the decided form: with the experiment, without it, and sampled", () => {
    expect(modelLabel("s3c@u150")).toBe("AI（s3c u150）");
    expect(modelLabel("s3c@u150（抽選）")).toBe("AI（s3c u150・抽選）");
    expect(modelLabel("s3@u00560", (r) => r === "s3")).toBe("AI（u560）");
    expect(modelLabel("s3@u560（抽選）", (r) => r === "s3")).toBe("AI（u560・抽選）");
    // 過去の相手（pool）：配信は実験の名前を書かない（hideRun で pool を隠す）
    expect(modelLabel("pool@u1700", (r) => r === "pool")).toBe("AI（u1700）");
    expect(modelLabel("pool@u0", (r) => r === "pool")).toBe("AI（u0）");
    // 書かないのは hideRun が真の実験だけ
    expect(modelLabel("s3c@u150", (r) => r === "s3")).toBe("AI（s3c u150）");
  });
  it("returns null for names that are not models", () => {
    for (const x of ["rulebot", "RuleBot", "あなた", "", "@u1"]) expect(modelLabel(x), x).toBeNull();
  });
});
