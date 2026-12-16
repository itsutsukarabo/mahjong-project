import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Hora } from "@mj/log-types";
import { REASON_JA, YAKU_JA, actionLabel, limitName, shoutLabel } from "../src/labels";
import { useTableRules } from "../src/atlas";

const hora = (han: number, fu: number, yakuman = 0, limit?: string, yaku: Hora["yaku"] = []): Hora => ({
  actor: 0, target: 1, pai: "1m", hand: { tehai: [], melds: [] }, yaku, han, fu, yakuman,
  ...(limit === undefined ? {} : { limit }),
  points: 0, ura_indicators: [], deltas: [], scores: [],
});

describe("the words for pulling a tile (table-model の tableKind の nukiMany)", () => {
  const words = async (rules: Parameters<typeof useTableRules>[0]) => {
    await useTableRules(rules);
    return [shoutLabel("kita"), actionLabel("kita").verb, shoutLabel("pon")];
  };
  it("north only: キタ・北抜き（アリスだけのルールも）、ほかの牌も抜く卓: 抜き。卓を替えれば戻る", async () => {
    expect(await words(null)).toEqual(["キタ", "北抜き", "ポン"]);
    expect(await words({ kita: { tiles: ["1m", "Fm", "Bm"] } })).toEqual(["抜き", "抜き", "ポン"]);
    expect(await words({ kita: { tiles: ["N"] }, alice: { enabled: true } })).toEqual(["キタ", "北抜き", "ポン"]);
  });
});

describe("the words for a reach that starts a fever (オーナー 2026-12-16)", () => {
  it("the call: フィーバーリーチ・ダブルフィーバーリーチ by the mark only, リーチ without it", () => {
    expect([shoutLabel("reach"), shoutLabel("reach", null), shoutLabel("reach", { double: false }), shoutLabel("reach", { double: true })]).toEqual(["リーチ", "リーチ", "フィーバーリーチ", "ダブルフィーバーリーチ"]);
    expect(shoutLabel("ron", { double: true })).toBe("ロン");
  });
  it("the choice: フィーバー立直・ダブルフィーバー立直, the tile stays a tile; other actions never change", () => {
    expect(actionLabel("reach:9s", { double: false })).toEqual({ verb: "フィーバー立直", tiles: ["9s"], tsumogiri: false, extra: "" });
    expect(actionLabel("reach:7mr:tsumogiri", { double: true })).toEqual({ verb: "ダブルフィーバー立直", tiles: ["7mr"], tsumogiri: true, extra: "" });
    expect([actionLabel("reach:9s").verb, actionLabel("reach:7m", null).verb, actionLabel("dahai:7m", { double: true }).verb]).toEqual(["立直", "立直", "打"]);
  });
});

describe("limitName", () => {
  it("uses hora.limit when present (including 3・4 han mangan)", () => {
    expect(limitName(hora(4, 30, 0, "mangan"))).toBe("満貫");
    expect(limitName(hora(3, 70, 0, "mangan"))).toBe("満貫");
    expect(limitName(hora(4, 30, 0, "none"))).toBeNull();
    expect(limitName(hora(6, 30, 0, "haneman"))).toBe("跳満");
    expect(limitName(hora(8, 30, 0, "baiman"))).toBe("倍満");
    expect(limitName(hora(11, 30, 0, "sanbaiman"))).toBe("三倍満");
    expect(limitName(hora(0, 0, 2, "yakuman"))).toBe("2倍役満");
    expect(limitName(hora(13, 30, 1, "kazoe_yakuman"))).toBe("数え役満");
  });
  it("falls back to han only for old logs without limit", () => {
    expect(limitName(hora(4, 40))).toBeNull();
    expect(limitName(hora(5, 30))).toBe("満貫");
    expect(limitName(hora(7, 30))).toBe("跳満");
    expect(limitName(hora(13, 30, 1))).toBe("数え役満");
    expect(limitName(hora(0, 0, 1, undefined, [{ id: "daisangen", yakuman: 1 }]))).toBe("役満");
  });
});

describe("YAKU_JA", () => {
  it("has the display names of the fever yaku (2026-12-14), and the old names stay", () => {
    expect({
      chiitoi_quads: YAKU_JA.chiitoi_quads, red_seven: YAKU_JA.red_seven, rainbow_seven: YAKU_JA.rainbow_seven, chiitoi_three_quads: YAKU_JA.chiitoi_three_quads,
      sevens_doukou: YAKU_JA.sevens_doukou, daisharin: YAKU_JA.daisharin, manzu_honitsu: YAKU_JA.manzu_honitsu, riichi_only: YAKU_JA.riichi_only,
    }).toEqual({
      chiitoi_quads: "七対子 4 枚使い", red_seven: "赤 7", rainbow_seven: "虹 7", chiitoi_three_quads: "4 枚使い 3 種の七対子",
      sevens_doukou: "7 の三色同刻", daisharin: "大車輪", manzu_honitsu: "萬子のホンイツ", riichi_only: "リーチのみ",
    });
    expect([YAKU_JA.riichi, YAKU_JA.chiitoitsu, YAKU_JA.honitsu, YAKU_JA.kita, YAKU_JA.daisangen]).toEqual(["立直", "七対子", "混一色", "抜きドラ", "大三元"]);
    expect(Object.keys(YAKU_JA).length).toBe(new Set(Object.values(YAKU_JA)).size);
  });
});

describe("YAKU_JA covers the engine", () => {
  it("every yaku id of mj-core (Yaku::id in crates/mj-core/src/yaku.rs) has a display name", () => {
    const rs = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "crates", "mj-core", "src", "yaku.rs"), "utf8");
    const i = rs.indexOf("pub fn id(self)");
    const body = rs.slice(i, rs.indexOf("\n    }\n", i));
    const ids = [...body.matchAll(/=> "([a-z0-9_]+)"/g)].map((m) => m[1]!);
    expect(ids.length).toBeGreaterThan(50);
    expect(ids.filter((id) => !(id in YAKU_JA))).toEqual([]);
  });
});

describe("REASON_JA covers the engine", () => {
  it("every ryukyoku reason of mj-core (RyukyokuReason::as_str in crates/mj-core/src/event.rs) has its own display name", () => {
    const rs = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "crates", "mj-core", "src", "event.rs"), "utf8");
    const i = rs.indexOf("impl RyukyokuReason");
    const body = rs.slice(i, rs.indexOf("\n    }\n", i));
    const ids = [...body.matchAll(/=> "([a-z0-9_]+)"/g)].map((m) => m[1]!);
    expect(ids).toContain("nagashi_yakuman");
    expect(ids.filter((id) => !(id in REASON_JA))).toEqual([]);
    expect(REASON_JA.nagashi_yakuman).toBe("流し役満");
    expect(new Set(Object.values(REASON_JA)).size).toBe(Object.keys(REASON_JA).length);
  });
});
