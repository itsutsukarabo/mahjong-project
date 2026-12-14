// replay の dist が今のソースから作られたかを確かめるための、ソースの指紋（GAME_UI §8.5 S1-0b）。
// 手元では Playwright が vite preview で dist をそのまま出すので、ソースを直して作り直さずに回すと、古い画面を確かめて落ちる
// （版の表示のテスト、対戦のテスト 10 件の例）。vite.config.ts が作るときに dist/source-print.json に指紋を書き、
// tests/global-setup.ts が Playwright の前に今のソースの指紋と比べる。
// 指紋はファイルの中身の sha256 から作る（更新時刻は使わない：git の切り替えで中身が同じでも変わるため）。
// 作り直しの要らないもの（テスト・テストの結果・node_modules・dist）は入れない。WASM（engine/pkg）とモデルの写し（public/models）は入れる
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** 指紋を取る組（リポジトリの根からの道）。違ったときに、どの組が違うかを言うために分ける */
export function printGroups(root = repoRoot): string[] {
  const packages = readdirSync(join(root, "web", "packages"), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => `web/packages/${d.name}`);
  return ["web/apps/replay", ...packages.sort(), "pnpm-lock.yaml"];
}

const SKIP_DIRS = new Set(["node_modules", "dist", "tests", "test-results", "playwright-report", "out"]);
const skipFile = (name: string): boolean => /\.(test|spec)\.[cm]?[jt]sx?$/.test(name) || name === "source-print.json";

function files(path: string, acc: string[]): string[] {
  const st = statSync(path, { throwIfNoEntry: false });
  if (!st) return acc;
  if (st.isFile()) {
    acc.push(path);
    return acc;
  }
  for (const d of readdirSync(path, { withFileTypes: true })) {
    if (d.isDirectory() ? SKIP_DIRS.has(d.name) || d.name.startsWith(".") : skipFile(d.name)) continue;
    files(join(path, d.name), acc);
  }
  return acc;
}

export interface SourcePrint {
  /** 全体の指紋（組の指紋をまとめたもの） */
  print: string;
  /** 組ごとの指紋（16 桁） */
  groups: Record<string, string>;
  /** 作ったときの MJ_TEST_HOOKS（"0" で作ると対戦のテストが落ちるので比べる） */
  testHooks: boolean;
}

export function sourcePrint(root = repoRoot, testHooksEnv = process.env.MJ_TEST_HOOKS): SourcePrint {
  const groups: Record<string, string> = {};
  for (const g of printGroups(root)) {
    const h = createHash("sha256");
    for (const f of files(join(root, g), []).sort()) {
      h.update(relative(root, f).replaceAll("\\", "/"));
      h.update("\0");
      // 改行の違い（git の autocrlf）で指紋が変わらないように、文字のファイルは CRLF を LF にそろえる
      const buf = readFileSync(f);
      h.update(buf.includes(0) ? buf : Buffer.from(buf.toString("latin1").replaceAll("\r\n", "\n"), "latin1"));
      h.update("\0");
    }
    groups[g] = h.digest("hex").slice(0, 16);
  }
  const print = createHash("sha256").update(JSON.stringify(groups)).digest("hex").slice(0, 16);
  return { print, groups, testHooks: testHooksEnv !== "0" };
}

/** dist の指紋と今の指紋の違い。同じなら空 */
export function printDiff(built: SourcePrint, now: SourcePrint): string[] {
  const out: string[] = [];
  for (const g of new Set([...Object.keys(built.groups), ...Object.keys(now.groups)])) {
    if (built.groups[g] !== now.groups[g]) out.push(g);
  }
  if (built.testHooks !== now.testHooks) out.push(`MJ_TEST_HOOKS（作ったとき ${built.testHooks ? "1" : "0"}）`);
  return out;
}
