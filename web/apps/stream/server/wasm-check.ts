// 起動のときの確かめ（STREAM_UI §1）：WASM を作ったときのソースのコミット（pnpm build:wasm が書く web/packages/engine/pkg/build-info.json の
// sources_commit）と、今の作業フォルダ・main のコミットを比べる。違えば「WASM が古い可能性があります」。
// ソースの範囲は build:wasm と同じ web/scripts/wasm-sources.mjs の wasmSourcePaths（mj-wasm の依存を全部たどったクレート・rules/*.toml など。
// 2026-12-15 対戦の ade6de7 から。前は mj-core・mj-log・mj-wasm・Cargo.lock の固定の並びで、mj-features などを直すたびに誤って「古い」と出た）。
// 配信画面（dist/）の WASM が pkg/ の WASM と同じかも見る（WASM を作り直した後に画面を作り直していない）。
// 確かめられないとき（git がない・build-info.json がない）はその旨を出すだけで、起動は止めない。
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { wasmSourcePaths } from "../../../scripts/wasm-sources.mjs";

export interface BuildInfo {
  sources_commit: string | null;
  head?: string | null;
  dirty?: boolean;
  built_at?: string;
}

/** 比べた結果の文（起動の画面に出す）。何もなければ空 */
export function compareWasm(info: BuildInfo | null, now: { head: string | null; main: string | null }, sameDist: boolean | null): string[] {
  const short = (c: string | null | undefined) => (c ? c.slice(0, 7) : "?");
  const out: string[] = [];
  if (!info) {
    out.push("WASM を作ったときの情報（web/packages/engine/pkg/build-info.json）がありません。pnpm build:wasm で作り直すと、古いかどうかを確かめられます");
  } else {
    if (now.head && info.sources_commit && info.sources_commit !== now.head) {
      out.push(`WASM が古い可能性があります：WASM は mj-core などの ${short(info.sources_commit)} の時点で作られ、今の作業フォルダは ${short(now.head)} です。pnpm build:wasm と pnpm --filter @mj/stream build で作り直してください`);
    }
    if (now.main && info.sources_commit && info.sources_commit !== now.main && now.main !== now.head) {
      out.push(`main にもっと新しい mj-core などがあります（${short(now.main)}）。git pull --rebase のあと pnpm build:wasm で作り直してください（新しい牌譜のルールの項目を読めないことがあります）`);
    }
    if (info.dirty) out.push("WASM はコミットしていない変更のある mj-core などから作られています");
  }
  if (sameDist === false) out.push("配信画面（dist/）の WASM が web/packages/engine/pkg の WASM と違います。pnpm --filter @mj/stream build で画面を作り直してください");
  return out;
}

const git = (root: string, args: string[]): string | null => {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
};

/** 実際に確かめる（root はリポジトリの直下、pkg は web/packages/engine/pkg、dist は配信画面の dist） */
export function checkWasm(root: string, pkg: string, dist: string): string[] {
  let info: BuildInfo | null = null;
  try {
    info = JSON.parse(readFileSync(join(pkg, "build-info.json"), "utf8")) as BuildInfo;
  } catch {
    info = null;
  }
  // WASM の中身を決めるソースの道（build:wasm の sources_commit と同じたどり方。読めないときは確かめられない）
  let sources: string[] | null = null;
  try {
    sources = wasmSourcePaths(root);
  } catch {
    sources = null;
  }
  const head = sources ? git(root, ["log", "-1", "--format=%H", "--", ...sources]) : null;
  // main：手元にある origin/main（取り込んだ時点のもの。ここでネットには出ない）。道は今の作業フォルダからたどったもの
  const main = sources ? git(root, ["log", "-1", "--format=%H", "origin/main", "--", ...sources]) : null;
  let sameDist: boolean | null = null;
  try {
    const built = readFileSync(join(pkg, "mj_wasm_bg.wasm"));
    const assets = join(dist, "assets");
    const served = existsSync(assets) ? readdirSync(assets).filter((f) => f.endsWith(".wasm")) : [];
    if (served.length > 0) sameDist = served.some((f) => readFileSync(join(assets, f)).equals(built));
  } catch {
    sameDist = null;
  }
  return compareWasm(info, { head, main }, sameDist);
}
