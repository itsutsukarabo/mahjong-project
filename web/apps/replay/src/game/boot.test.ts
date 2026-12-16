import { describe, expect, it } from "vitest";
import { BOOT_ITEMS, crashText, soundRow } from "./boot";

describe("boot", () => {
  it("lists the font, the tiles, the WASM, the models and the two recordings", () => {
    expect(BOOT_ITEMS.map((x) => x.item)).toEqual(["font", "tiles", "wasm", "models", "se", "bgm"]);
  });
  it("a sound row: off, loading, loaded, or fell back to the synth", () => {
    expect(soundRow(null, true).state).toBe("off");
    expect(soundRow({ state: "loading", voice: "sampled" }, false).state).toBe("off");
    expect(soundRow({ state: "loading", voice: "sampled" }, true)).toEqual({ text: "読み込み中…", state: "wait" });
    expect(soundRow({ state: "ready", voice: "sampled" }, true).state).toBe("ok");
    expect(soundRow({ state: "blocked", voice: "sampled" }, true).state).toBe("ok");
    expect(soundRow({ state: "ready", voice: "synth" }, true).state).toBe("ng");
  });
  it("says what happened for each cause, with the model's id", () => {
    expect(crashText("wasm").what).toContain("WASM");
    expect(crashText("model", "s3@u560").what).toContain("s3@u560");
    expect(crashText("model").what).toContain("サーバーの AI");
    expect(crashText("worker").head).toBe("対局を続けられません");
    expect(crashText("game").what).toContain("続けられません");
  });
});
