// dist の古さを見る指紋（GAME_UI §8.5 S1-0b、source-print.ts）：変えたら違いが出る所・出ない所
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { printDiff, sourcePrint } from "../../source-print";

// 止める上限だけ（速さの決まりではない）：git や多くのファイルを作るので、学習と同じ PC で低い優先度で回すと 5 秒の既定を越えることがある
// （GAME_UI §8.5「PC の忙しさに頼らない」。手元の値は 30〜340 ms、2026-12-30）。遅くなったことは、この上限ではなく時間の記録で見る
const STOP_MS = 60_000;

let root = "";
const put = (path: string, body: string | Buffer): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), body);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mj-print-"));
  put("web/apps/replay/src/game/main.ts", "export const a = 1;\n");
  put("web/apps/replay/public/models/m/model.onnx", Buffer.from([0, 1, 2, 3]));
  put("web/packages/engine/src/index.ts", "export {};\n");
  put("web/packages/engine/pkg/mj_wasm_bg.wasm", Buffer.from([0, 97, 115, 109]));
  put("web/packages/render-2d/src/index.ts", "export {};\n");
  put("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("sourcePrint", () => {
  it("is the same when nothing changed, and when only CRLF/LF differs", () => {
    const before = sourcePrint(root, undefined);
    expect(printDiff(before, sourcePrint(root, undefined))).toEqual([]);
    put("web/apps/replay/src/game/main.ts", "export const a = 1;\r\n");
    expect(printDiff(before, sourcePrint(root, undefined))).toEqual([]);
  }, STOP_MS);

  it("names the group whose source, WASM or model changed", () => {
    const before = sourcePrint(root, undefined);
    put("web/apps/replay/src/game/main.ts", "export const a = 2;\n");
    expect(printDiff(before, sourcePrint(root, undefined))).toEqual(["web/apps/replay"]);
    const b2 = sourcePrint(root, undefined);
    put("web/packages/engine/pkg/mj_wasm_bg.wasm", Buffer.from([0, 97, 115, 110]));
    put("pnpm-lock.yaml", "lockfileVersion: '9.1'\n");
    expect(printDiff(b2, sourcePrint(root, undefined))).toEqual(["web/packages/engine", "pnpm-lock.yaml"]);
    const b3 = sourcePrint(root, undefined);
    put("web/apps/replay/public/models/m/model.onnx", Buffer.from([0, 1, 2, 4]));
    put("web/packages/audio/src/index.ts", "export {};\n"); // 増えた部品
    expect(printDiff(b3, sourcePrint(root, undefined))).toEqual(["web/apps/replay", "web/packages/audio"]);
  }, STOP_MS);

  it("ignores tests, test results, node_modules and dist", () => {
    const before = sourcePrint(root, undefined);
    put("web/apps/replay/tests/game.spec.ts", "x");
    put("web/apps/replay/src/game/layout.test.ts", "x");
    put("web/apps/replay/test-results/a.txt", "x");
    put("web/apps/replay/dist/game.html", "x");
    put("web/packages/engine/node_modules/a/index.js", "x");
    put("web/packages/engine/tests/a.test.ts", "x");
    expect(printDiff(before, sourcePrint(root, undefined))).toEqual([]);
  }, STOP_MS);

  it("tells a dist built with MJ_TEST_HOOKS=0 apart", () => {
    expect(printDiff(sourcePrint(root, "0"), sourcePrint(root, undefined))).toEqual(["MJ_TEST_HOOKS（作ったとき 0）"]);
  }, STOP_MS);
});
