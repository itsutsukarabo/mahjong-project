// 学習のセッションが書き出したモデル（ONNX、docs/spec/ONNX_EXPORT.md）を、対戦の画面が読む場所へ写す（段 G3）。
// 元（exports）は読むだけで書き込まない。写し先 web/apps/replay/public/models/ は git に入れない（.gitignore）。
//
//   pnpm models                         # 既定の元 C:\Users\tetsu\mahjong-dev\exports から、実験ごとに一番新しい更新を写す
//   pnpm models -- --from <exports のフォルダ> [--from <もう 1 つ>…] [--all] [--no-fixture]
//     --from は何度でも書ける（全部を写して 1 つの一覧にする。例：③ の書き出しが exports に移る前の mj-exports-next）
//     --all：全部の更新を写す　--no-fixture：確かめの資料（fixture、1 モデル 5MB ほど）を写さない（テストの推論の確かめに要る）
//
// 写し先：public/models/<実験>@u<更新>/{model.onnx, manifest.json, fixture/}、一覧 public/models/index.json
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "apps", "replay", "public", "models");
const args = process.argv.slice(2);
const opt = (k) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : null;
};
const froms = args.flatMap((a, i) => (a === "--from" ? [args[i + 1]] : []));
if (froms.length === 0) froms.push(process.env.MJ_EXPORTS ?? "C:/Users/tetsu/mahjong-dev/exports");
const all = args.includes("--all");
const withFixture = !args.includes("--no-fixture");

for (const from of froms) {
  if (!existsSync(from)) {
    console.error(`no exports directory: ${from}（--from で指定する）`);
    process.exit(1);
  }
}

/** 実験ごとの呼び名（画面の一覧の説明） */
const ROLE = { "s2b-B": "基準", s2c: "s2c の最良", s2d: "s2d の最新", s3_init: "③ の出発点", s3: "③（半荘）", fever2b: "フィーバー ②" };
const sha256 = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

const entries = [];
for (const from of froms)
for (const exp of readdirSync(from).sort()) {
  const ed = join(from, exp);
  if (!statSync(ed).isDirectory()) continue;
  const ups = readdirSync(ed)
    .filter((u) => /^u\d+$/.test(u) && existsSync(join(ed, u, "manifest.json")) && existsSync(join(ed, u, "model.onnx")))
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  for (const u of all ? ups : ups.slice(-1)) {
    const src = join(ed, u);
    const manifest = JSON.parse(readFileSync(join(src, "manifest.json"), "utf8"));
    // 書き出しの確かめに通ったものだけ。model.onnx は manifest の sha256 と同じこと（写し間違い・書きかけを防ぐ）
    if (manifest.verification?.ok !== true) {
      console.warn(`skip ${exp}/${u}: verification is not ok`);
      continue;
    }
    if (manifest.onnx?.sha256 && sha256(join(src, "model.onnx")) !== manifest.onnx.sha256) {
      console.warn(`skip ${exp}/${u}: model.onnx does not match manifest.onnx.sha256`);
      continue;
    }
    const id = `${exp}@${u}`;
    const dst = join(out, id);
    rmSync(dst, { recursive: true, force: true });
    mkdirSync(dst, { recursive: true });
    copyFileSync(join(src, "model.onnx"), join(dst, "model.onnx"));
    copyFileSync(join(src, "manifest.json"), join(dst, "manifest.json"));
    if (withFixture && existsSync(join(src, "fixture"))) {
      mkdirSync(join(dst, "fixture"));
      for (const f of readdirSync(join(src, "fixture"))) copyFileSync(join(src, "fixture", f), join(dst, "fixture", f));
    }
    entries.push({
      id,
      name: `${exp}@u${manifest.update}`,
      experiment: exp,
      update: manifest.update,
      role: ROLE[exp] ?? exp,
      inputs: manifest.inputs.map((i) => i.name),
      fixture: withFixture && existsSync(join(src, "fixture")),
      bytes: statSync(join(src, "model.onnx")).size,
    });
    console.log(`copied ${exp}/${u} → public/models/${id}`);
  }
}
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "index.json"), `${JSON.stringify({ from: "exports", copied_at: new Date().toISOString(), models: entries }, null, 1)}\n`);
console.log(`${entries.length} models, index: web/apps/replay/public/models/index.json`);
