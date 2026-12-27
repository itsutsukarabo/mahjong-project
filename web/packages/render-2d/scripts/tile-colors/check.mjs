// 色の絵の見分けやすさを数で確かめる（オーナー 2026-12-27。手順は assets/tiles/colors/README.md）。目で見る確かめは catalog.mjs の小さい大きさの画像。
//   node web/packages/render-2d/scripts/tile-colors/check.mjs [--set=fluffy] [--sets=設定のファイル] [--colors=色の絵のフォルダ]
// 出すもの（どれも知らせだけで、終了コードは 0。決めるのは人）：
//   1. 明るさの比：塗る色（recolor.mjs の PAINTS）の一つ一つと、表の地（sets.json の faceColor）の、WCAG の相対輝度での比。一番明るい所でも 3 以上を目安にする
//      （小さい牌で、細い線が地に溶けないように。銀・金はこれで暗い側に寄せた：SOURCE.md）
//   2. 色どうしの差：牌ごとに、元の絵・赤・銀・金を 23×31（他家の手牌の大きさ）に縮め、地でない画素の平均の色を OKLab で比べた差 × 100。牌ごとの一番近い組を、近い順に。8 を目安にする
//      （虹は平均の色では比べられないので 3 で数える）
//   3. 虹の色相の数：23×31 で、地でない・色の濃い（最大 − 最小 > 60）画素の色相を 60° ごとに分けた数。牌ごとの一番少ない数。4 以上を目安にする
// 縮め方：幅 32 の面（地の色で塗る）に模様を面の内側 6%・5% で描き、23×31 に縮める（2026-12-27 の報告の数と同じ作り）。
import { COLORS, PAINTS } from "./recolor.mjs";
import { DEFAULT_SETS, chromium, loadSet, pageWithRecolor, parseArgs, readIndexTiles } from "./lib.mjs";

const { opt } = parseArgs(process.argv.slice(2));
const set = loadSet(opt.set ?? "fluffy", opt.sets ?? DEFAULT_SETS);
const face = set.faceColor ?? "#ffffff";
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
console.log(`絵の組 ${set.name}、表の地 ${face}\n\n1. 明るさの比（表の地と。目安 3 以上）`);
for (const c of COLORS) {
  const p = PAINTS[c];
  const cs = p.type === "solid" ? [p.color] : p.stops.map((s) => s[1]);
  const rs = cs.map((x) => [x, ratio(x, face)]).sort((a, b) => a[1] - b[1]);
  console.log(`  ${c}：一番明るい所 ${rs[0][0]} ${rs[0][1].toFixed(2)}・一番暗い所 ${rs.at(-1)[0]} ${rs.at(-1)[1].toFixed(2)}${c !== "Rainbow" && rs[0][1] < 3 ? "  ← 目安より小さい" : ""}`);
}
const rows = readIndexTiles(set, opt.colors ?? set.outDir);
const b = await chromium().launch({ args: ["--disable-gpu"] });
let res;
try {
  const page = await pageWithRecolor(b);
  res = await page.evaluate(
    async ({ rows, face }) => {
      const [fr, fg, fb] = [1, 3, 5].map((i) => parseInt(face.slice(i, i + 2), 16));
      const lin = (v) => {
        v /= 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      };
      const oklab = ([R, G, B]) => {
        const [r, g, b] = [lin(R), lin(G), lin(B)];
        const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
        const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
        const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
        return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
      };
      const small = async (svg) => {
        const i = await window.draw.svgImage(svg);
        const a = document.createElement("canvas");
        a.width = 32;
        a.height = 43;
        const ga = a.getContext("2d");
        ga.fillStyle = face;
        ga.fillRect(0, 0, 32, 43);
        ga.drawImage(i, 32 * 0.06, 43 * 0.05, 32 * 0.88, 43 * 0.9);
        const c = document.createElement("canvas");
        c.width = 23;
        c.height = 31;
        const g = c.getContext("2d");
        g.imageSmoothingQuality = "high";
        g.drawImage(a, 0, 0, 23, 31);
        return g.getImageData(0, 0, 23, 31).data;
      };
      const ink = (d, q) => Math.hypot(d[q] - fr, d[q + 1] - fg, d[q + 2] - fb) > 40;
      const mean = (d) => {
        const s = [0, 0, 0];
        let n = 0;
        for (let q = 0; q < d.length; q += 4)
          if (ink(d, q)) {
            s[0] += d[q];
            s[1] += d[q + 1];
            s[2] += d[q + 2];
            n++;
          }
        return n ? s.map((x) => x / n) : null;
      };
      const hues = (d) => {
        const hs = new Set();
        for (let q = 0; q < d.length; q += 4) {
          const [R, G, B] = [d[q], d[q + 1], d[q + 2]];
          const mx = Math.max(R, G, B);
          const mn = Math.min(R, G, B);
          if (!ink(d, q) || mx - mn <= 60) continue;
          const h = mx === R ? ((G - B) / (mx - mn)) % 6 : mx === G ? (B - R) / (mx - mn) + 2 : (R - G) / (mx - mn) + 4;
          hs.add(Math.floor(((h * 60 + 360) % 360) / 60));
        }
        return hs.size;
      };
      const pairs = [];
      const rainbow = [];
      for (const r of rows) {
        const m = { orig: mean(await small(r.orig)) };
        for (const [c, cell] of Object.entries(r.cells)) {
          if (cell.none) continue;
          const d = await small(cell.svg);
          if (c === "Rainbow") rainbow.push([r.kind, hues(d)]);
          else m[c] = mean(d);
        }
        const ks = Object.keys(m).filter((k) => m[k]);
        for (let x = 0; x < ks.length; x++)
          for (let y = x + 1; y < ks.length; y++) {
            const A = oklab(m[ks[x]]);
            const B = oklab(m[ks[y]]);
            pairs.push([r.kind, `${ks[x]}-${ks[y]}`, Math.round(Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]) * 1000) / 10]);
          }
      }
      return { pairs, rainbow };
    },
    { rows, face },
  );
} finally {
  await b.close();
}
const near = [...res.pairs].sort((a, b) => a[2] - b[2]);
console.log("\n2. 色どうしの差（23×31、OKLab の差 × 100。目安 8 以上）：近い順に 12 組");
for (const [k, pr, v] of near.slice(0, 12)) console.log(`  ${k} ${pr}：${v}${v < 8 ? "  ← 目安より小さい" : ""}`);
const colorOnly = near.filter(([, pr]) => !pr.includes("orig"));
console.log(`  色どうし（元の絵を除く）で一番近い組：${colorOnly.slice(0, 3).map(([k, pr, v]) => `${k} ${pr} ${v}`).join("・")}`);
const rb = [...res.rainbow].sort((a, b) => a[1] - b[1]);
console.log(`\n3. 虹の色相の数（23×31、60° ごと。目安 4 以上）：一番少ない ${rb[0]?.[1]}（${rb.filter((x) => x[1] === rb[0]?.[1]).map((x) => x[0]).join("・")}）・一番多い ${rb.at(-1)?.[1]}`);
