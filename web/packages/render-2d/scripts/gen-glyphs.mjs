// 牌の絵に使う字（萬子の漢数字・萬・字牌）の形を、フォントから SVG のパスにして src/tile-glyphs.ts に書く。
// 実行時にフォントを読まない（OBS や他の PC でも同じ形で描け、どの大きさでもくっきり）。
// フォント：Noto Serif JP Bold（SIL Open Font License 1.1。ライセンスの文は assets/fonts/OFL-NotoSerifJP.txt）
//   入手：https://github.com/notofonts/noto-cjk/raw/main/Serif/SubsetOTF/JP/NotoSerifJP-Bold.otf
//   実行：node scripts/gen-glyphs.mjs <NotoSerifJP-Bold.otf のパス>
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import opentype from "opentype.js";

const CHARS = "一二三四五六七八九萬東南西北發中123456789";
const font = opentype.loadSync(process.argv[2]);
const upm = font.unitsPerEm;
const out = {};
for (const ch of CHARS) {
  const g = font.charToGlyph(ch);
  // 1 em = 100 の座標（原点は字の箱の左上、y は下向き）。描く側で拡大・移動する
  const path = g.getPath(0, (font.ascender / upm) * 100, 100);
  const b = path.getBoundingBox();
  out[ch] = { d: path.toPathData(1), box: [b.x1, b.y1, b.x2, b.y2].map((v) => Math.round(v * 10) / 10) };
}
const here = dirname(fileURLToPath(import.meta.url));
const asc = Math.round((font.ascender / upm) * 1000) / 10;
const desc = Math.round((-font.descender / upm) * 1000) / 10;
const body = Object.entries(out)
  .map(([k, v]) => `  "${k}": { d: "${v.d}", box: [${v.box.join(", ")}] },`)
  .join("\n");
writeFileSync(
  join(here, "..", "src", "tile-glyphs.ts"),
  `// 生成したファイル（scripts/gen-glyphs.mjs）。手で直さない。
// 字の形：${font.names.fullName.en}（${font.names.copyright.en} SIL Open Font License 1.1。
// 全文は assets/fonts/OFL-NotoSerifJP.txt）から、使う字だけをパスにしたもの。
// 座標：1 em = 100、字の箱の左上が原点、y は下向き。箱の高さ = ascender ${asc} + descender ${desc}
export const GLYPH_BOX = { ascender: ${asc}, descender: ${desc} };
/** 字ごとの形（d）と、形の外枠（box：x1, y1, x2, y2） */
export const GLYPHS: Record<string, { d: string; box: [number, number, number, number] }> = {
${body}
};
`,
);
console.log(`wrote ${Object.keys(out).length} glyphs`);
