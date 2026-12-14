import { describe, expect, it } from "vitest";
import type { GameConfig } from "@mj/engine/game-protocol";
import { crashFileName, crashRecord, localIso, parseCrashRecord } from "./crash-record";

const config: GameConfig = { seed: "0x5", human_seat: 0, salt: "00".repeat(16), game_id: "game-20261214-ab12", players: ["あなた", "RuleBot", "RuleBot"], engine_git: "abc" };
const base = { cause: "game" as const, message: "boom", config, opponents: { "1": { kind: "rulebot" as const }, "2": { kind: "rulebot" as const } }, replies: [{ d: 0, a: "dahai:1m" }], lines: [{ type: "game_start" }], screen: "1234567", engine: { sources_commit: "abcdef0", dirty: true }, now: new Date(Date.UTC(2026, 11, 14, 3, 4, 5)) };

describe("the crash record (GAME_UI §9.23, plan A)", () => {
  it("is made only once a game has lines, and copies what the screen holds", () => {
    expect(crashRecord({ ...base, lines: [] })).toBeNull();
    expect(crashRecord({ ...base, config: null })).toBeNull();
    const r = crashRecord(base)!;
    expect(r.format).toBe("mj-crash/1");
    expect(r.config).toEqual(config);
    expect(r.config).not.toBe(config);
    expect(r.replies).toEqual([{ d: 0, a: "dahai:1m" }]);
    expect(r.engine).toEqual({ sources_commit: "abcdef0", dirty: true });
    expect(r).not.toHaveProperty("model");
    expect(crashRecord({ ...base, cause: "model", model: "s3@u1" })!.model).toBe("s3@u1");
    expect(r.written_at).toMatch(/^2026-12-1[34]T\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
    expect(localIso(new Date(0))).toMatch(/[+-]\d\d:\d\d$/);
  });

  it("names the file by the game id and reads only its own format back", () => {
    const r = crashRecord(base)!;
    expect(crashFileName(r)).toBe("mj-crash-game-20261214-ab12.json");
    expect(crashFileName({ ...r, config: { ...config, game_id: "a/b:c" } })).toBe("mj-crash-a_b_c.json");
    expect(parseCrashRecord(JSON.stringify(r))).toEqual(r);
    expect(() => parseCrashRecord(JSON.stringify({ format: "mj-timing/1" }))).toThrow(/mj-crash\/1/);
    expect(() => parseCrashRecord(JSON.stringify({ ...r, replies: undefined }))).toThrow(/replies/);
  });
});
