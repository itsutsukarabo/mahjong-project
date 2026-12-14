// 席の名前の見せ方（STREAM_UI §3.3）：決めた形（GAME_UI §8.6-5）を共通の modelLabel で作り、カードの見出しだけ「最新の」「過去の」を足す
import { describe, expect, it } from "vitest";
import { displayName } from "../src/cards";

const s3 = { name: "s3" };
/** s3d1 は s3 の u560 から始めた（init_from。server/origin.ts がたどった元） */
const s3d1 = { name: "s3d1", origin: { run: "s3", update: 560 } };

describe("displayName", () => {
  it("plates (short) and card headers (long) use the decided form", () => {
    // 実験の名前なし（今の実験・過去の相手）
    expect(displayName("s3@u560", s3)).toEqual({ short: "AI（u560）", long: "最新の AI（u560）" });
    expect(displayName("s3@u00560", s3)).toEqual({ short: "AI（u560）", long: "最新の AI（u560）" });
    expect(displayName("pool@u1700", s3)).toEqual({ short: "AI（u1700）", long: "過去の AI（u1700）" });
    expect(displayName("pool@u1700", null)).toEqual({ short: "AI（u1700）", long: "過去の AI（u1700）" });
    // 実験の名前あり（今の実験でない）
    expect(displayName("s3c@u150", s3)).toEqual({ short: "AI（s3c u150）", long: "AI（s3c u150）" });
    expect(displayName("s3c@u150", null)).toEqual({ short: "AI（s3c u150）", long: "AI（s3c u150）" });
    // 抽選
    expect(displayName("s3c@u150（抽選）", s3)).toEqual({ short: "AI（s3c u150・抽選）", long: "AI（s3c u150・抽選）" });
    expect(displayName("s3@u560（抽選）", s3)).toEqual({ short: "AI（u560・抽選）", long: "最新の AI（u560・抽選）" });
  });
  it("pool@u0 is the starting model: named by the run and update it came from, or 「AI（u0）」 when that is not known (2026-12-15)", () => {
    expect(displayName("pool@u0", s3d1)).toEqual({ short: "AI（s3 u560）", long: "過去の AI（s3 u560）" });
    expect(displayName("pool@u00000", s3d1)).toEqual({ short: "AI（s3 u560）", long: "過去の AI（s3 u560）" });
    // 元がない（init_from のない run・たどれなかった）
    expect(displayName("pool@u0", s3)).toEqual({ short: "AI（u0）", long: "過去の AI（u0）" });
    expect(displayName("pool@u0", { name: "s3d1", origin: null })).toEqual({ short: "AI（u0）", long: "過去の AI（u0）" });
    // u0 でない過去の相手は今の実験の版
    expect(displayName("pool@u50", s3d1)).toEqual({ short: "AI（u50）", long: "過去の AI（u50）" });
  });
  it("keeps the bot and unknown names", () => {
    expect(displayName("rulebot", s3)).toEqual({ short: "ボット", long: "ルールベースのボット" });
    for (const raw of ["seat1", "", "rulebot-0", "@u3", "あなた"]) expect(displayName(raw, s3), raw).toEqual({ short: raw, long: raw });
  });
});
