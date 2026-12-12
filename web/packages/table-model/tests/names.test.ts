import { describe, expect, it } from "vitest";
import { parseModelName } from "../src/index";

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
