// 固定レイアウト（?layout=fixed、STREAM_UI §3.13）の重ねる部品は、卓の DOM（render-2d の class）を読まない：
// 置き場所は renderFixed の返す矩形（rects）と牌の 4 隅（anchors.tile）だけから決める（GAME_UI §9.20 の決まり）。
// 卓の描き方（class の名前・入れ子）が変わっても、カード・学習の欄・状況の行・確率の置き場所は変わらない
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const fixedTs = readFileSync(join(src, "fixed.ts"), "utf8");
const mainTs = readFileSync(join(src, "main.ts"), "utf8");

/** main.ts の drawNowFixed の本体（次の top-level の function の手前まで） */
function body(name: string): string {
  const i = mainTs.indexOf(`function ${name}(`);
  expect(i, `${name} is in main.ts`).toBeGreaterThan(0);
  const j = mainTs.indexOf("\nfunction ", i + 10);
  const k = mainTs.indexOf("\nasync function ", i + 10);
  return mainTs.slice(i, Math.min(...[j, k].filter((x) => x > 0)));
}

/** 卓の DOM を読む書き方 */
const READS = [/querySelector/, /getElementsByClassName/, /getBoundingClientRect/, /offset(Width|Height|Left|Top)/, /client(Width|Height)/, /\.closest\(/, /#table\b/, /#fxScreen\s+\./];

describe("the fixed layout's overlays do not read the table DOM", () => {
  it("src/fixed.ts places everything from renderFixed's rects and anchors only", () => {
    for (const r of READS) expect(fixedTs, String(r)).not.toMatch(r);
    expect(fixedTs).toMatch(/renderFixed\(/);
    expect(fixedTs).toMatch(/anchors\.tile\(/);
    expect(fixedTs).toMatch(/placeOverlays\(|rects\[/);
  });
  it("drawNowFixed in main.ts reads no table class either", () => {
    const b = body("drawNowFixed");
    expect(b).toMatch(/drawFixed\(/);
    for (const r of READS) expect(b, String(r)).not.toMatch(r);
  });
});
