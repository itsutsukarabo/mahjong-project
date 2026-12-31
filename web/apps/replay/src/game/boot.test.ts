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
    // オンラインで推論が上限に間に合わなかった（error の late、Q-対戦-1 の答え b'）：間に合わなかったと書き、動かなくなったとは書かない
    expect(crashText("model", undefined, false, true).what).toContain("考えが間に合わなかった");
    expect(crashText("model", undefined, false, true).what).not.toContain("動かなくなった");
    // ルールに合わないモデル（局を進める側が始める時に確かめ直した。2026-12-27）：始めていない、と書く
    expect(crashText("model", "s3@u560", true)).toEqual({ head: "対局を始められません", what: "相手のモデル（s3@u560）は、この対局のルールに合いません。ほかの相手を選んでください。" });
    expect(crashText("worker").head).toBe("対局を続けられません");
    expect(crashText("game").what).toContain("続けられません");
  });
});
