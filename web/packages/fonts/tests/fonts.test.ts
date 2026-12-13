// 同梱の字体（@mj/fonts）：ファイルが woff2 で、大きさが SOURCE.md と同じ。使用許諾（OFL）と出どころの文書が一緒にある。
// 画面の素材の一覧（@mj/credits・ASSETS.md）に載っている。画面で読み込んで同梱の字で描くことは apps/replay の tests/fixed.spec.ts
import { readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CREDITS } from "@mj/credits";
import { FONT_FAMILY, FONT_WEIGHTS, fontFaceCss } from "../src/index";

const here = dirname(fileURLToPath(import.meta.url));
const files = join(here, "..", "files");
const doc = readFileSync(join(here, "..", "..", "..", "..", "docs", "spec", "ASSETS.md"), "utf8");

describe("bundled font", () => {
  it("is a woff2 file of the size and hash in SOURCE.md, with the OFL text beside it", () => {
    const font = readFileSync(join(files, "NotoSansJP-wght400-900.woff2"));
    expect(font.subarray(0, 4).toString("latin1")).toBe("wOF2");
    const source = readFileSync(join(files, "SOURCE.md"), "utf8");
    expect(source).toContain(`${font.length.toLocaleString("en-US")} バイト`);
    expect(source).toContain(createHash("sha256").update(font).digest("hex"));
    expect(statSync(join(files, "NotoSansJP-wght400-900.woff2")).size).toBeLessThan(5_000_000);
    const ofl = readFileSync(join(files, "OFL-NotoSansJP.txt"), "utf8");
    expect(ofl).toContain("SIL Open Font License, Version 1.1");
    expect(ofl).toContain("Reserved Font Name 'Source'");
  });

  it("is in the credits on the screen and in the asset list, with where it is kept", () => {
    const c = CREDITS.find((x) => x.id === "font-noto-sans-jp");
    expect(c?.name).toBe(FONT_FAMILY);
    expect(c?.license).toBe("SIL Open Font License 1.1");
    const sec = doc.slice(doc.indexOf("### font-noto-sans-jp"));
    expect(sec.slice(0, sec.indexOf("\n### ", 1))).toContain("web/packages/fonts/files/");
  });

  it("declares the face with the weights used on the screens (400 to 900)", () => {
    expect(fontFaceCss("x.woff2")).toBe(`@font-face { font-family: "Noto Sans JP"; src: url("x.woff2") format("woff2"); font-weight: ${FONT_WEIGHTS[0]} ${FONT_WEIGHTS[1]}; font-style: normal; font-display: block; }`);
    expect(FONT_WEIGHTS).toEqual([400, 900]);
  });
});
