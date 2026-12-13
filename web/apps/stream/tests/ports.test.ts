// Playwright のテストの番号（tests/ports.ts、GAME_UI §8.5 S1-0）：環境変数がなければ今までの番号のまま、あれば変わる、手で使う番号は断る
import { afterEach, describe, expect, it } from "vitest";
import { portOffset, pwPort, testPort } from "./ports";

const saved = { port: process.env.MJ_PW_PORT, offset: process.env.MJ_PW_PORT_OFFSET };
afterEach(() => {
  for (const [k, v] of [
    ["MJ_PW_PORT", saved.port],
    ["MJ_PW_PORT_OFFSET", saved.offset],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("ports", () => {
  it("without the variables, the numbers stay as they were (4173, base + worker)", () => {
    delete process.env.MJ_PW_PORT;
    delete process.env.MJ_PW_PORT_OFFSET;
    expect(pwPort()).toBe(4173);
    expect(portOffset()).toBe(0);
    expect(testPort(7470, 0)).toBe(7470);
    expect(testPort(5590, 3)).toBe(5593);
    process.env.MJ_PW_PORT = "";
    expect(pwPort()).toBe(4173);
  });

  it("MJ_PW_PORT and MJ_PW_PORT_OFFSET move the numbers (the game session: 4192 and 10000)", () => {
    process.env.MJ_PW_PORT = "4192";
    process.env.MJ_PW_PORT_OFFSET = "10000";
    expect(pwPort()).toBe(4192);
    expect(testPort(7470, 0)).toBe(17470);
    expect(testPort(5190, 2)).toBe(15192);
  });

  it("refuses numbers used by hand, out of range, or not integers", () => {
    for (const p of ["4173.5", "4190", "4191", "4193", "5180", "8790", "8791", "8792", "8793", "80", "70000", "41.5", "x"]) {
      process.env.MJ_PW_PORT = p;
      expect(() => pwPort(), p).toThrow();
    }
    delete process.env.MJ_PW_PORT;
    for (const o of ["-1", "60000", "1e"]) {
      process.env.MJ_PW_PORT_OFFSET = o;
      expect(() => portOffset(), o).toThrow();
    }
    // ずらした先が手で使う番号に当たるときも断る（5190 + 3600 = 8790、5190 + 3603 = 8793）
    for (const [base, worker, off] of [[5190, 0, "3600"], [5190, 2, "3600"], [5190, 3, "3600"], [5190, 0, "3603"]] as const) {
      process.env.MJ_PW_PORT_OFFSET = off;
      expect(() => testPort(base, worker), `${base}+${worker}+${off}`).toThrow();
    }
    process.env.MJ_PW_PORT_OFFSET = "60000";
    expect(() => testPort(7490, 0)).toThrow();
  });
});
