// 席の名前の見せ方：分けるところを @mj/table-model の parseModelName に移しても（GAME_UI §9.14-10）、配信の表示は変わらない
import { describe, expect, it } from "vitest";
import { displayName } from "../src/cards";

/** 移す前の displayName（2026-12-13 まで） */
function before(raw: string, runName: string | null): { short: string; long: string } {
  if (raw === "rulebot") return { short: "ボット", long: "ルールベースのボット" };
  const m = /^(.+)@u0*(\d+)$/.exec(raw);
  if (m) {
    const u = `u${m[2]}`;
    if (m[1] === "pool") return { short: `過去 ${u}`, long: `過去の AI（${u}）` };
    if (runName && m[1] === runName) return { short: `AI ${u}`, long: `最新の AI（${u}）` };
    return { short: `${m[1]} ${u}`, long: `AI（${m[1]} ${u}）` };
  }
  return { short: raw, long: raw };
}

describe("displayName", () => {
  it("shows the same names as before the split moved to the shared package", () => {
    for (const raw of ["s3c@u150", "s3c@u00150", "pool@u100", "pool@u0", "s1a@u2066", "rulebot", "rulebot-0", "seat1", "", "a@u1@u2", "s3c@u150（抽選）", "@u3"])
      for (const run of [null, "s3c", "a@u1"]) expect(displayName(raw, run), `${raw} ${run}`).toEqual(before(raw, run));
    expect(displayName("s3c@u150", "s3c")).toEqual({ short: "AI u150", long: "最新の AI（u150）" });
  });
});
