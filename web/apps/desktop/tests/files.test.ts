import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ORIGIN, fileFor } from "../src/files.mjs";

const roots = { web: resolve("w"), models: resolve("m") };

describe("app:// URLs (GAME_UI §8.5 S1-7)", () => {
  it("maps the screen and the models to their folders, with the types the browser needs", () => {
    expect(fileFor(`${ORIGIN}/game.html?seed=0x1#x`, roots)).toEqual({ path: join(roots.web, "game.html"), type: "text/html; charset=utf-8" });
    expect(fileFor(`${ORIGIN}/assets/a-1.js`, roots)?.type).toMatch(/^text\/javascript/);
    expect(fileFor(`${ORIGIN}/assets/mj.wasm`, roots)?.type).toBe("application/wasm");
    for (const id of ["s3@u560", "s3%40u560"]) expect(fileFor(`${ORIGIN}/models/${id}/model.onnx`, roots)?.path).toBe(join(roots.models, "s3@u560", "model.onnx"));
  });

  it("never leaves the two folders", () => {
    for (const p of ["/..%2f..%2fsecret", "/%2e%2e%5csecret", "/models/..%2f..%2fsecret", "/models/%2e%2e%2fgame.html", "/C:/Windows/win.ini", "/", "/models/", "/a%00.html", "/%E0%A4%A"]) expect(fileFor(ORIGIN + p, roots), p).toBeNull();
    for (const u of ["app://other/game.html", "file:///C:/x", "https://mj/game.html", "nonsense"]) expect(fileFor(u, roots), u).toBeNull();
  });
});
