// 起動のときの確かめ（STREAM_UI §1）：WASM を作ったときのソースのコミット（pnpm build:wasm が書く web/packages/engine/pkg/build-info.json の
// sources_commit）と、今の作業フォルダ・main のコミットを比べる。違えば「WASM が古い可能性があります」。
// ソースの範囲は build:wasm と同じ web/scripts/wasm-sources.mjs の wasmSourcePaths（mj-wasm の依存を全部たどったクレート・rules/*.toml など。
// 2026-12-15 対戦の ade6de7 から。前は mj-core・mj-log・mj-wasm・Cargo.lock の固定の並びで、mj-features などを直すたびに誤って「古い」と出た）。
// main の方は「違う」ではなく「main にあって、作業フォルダにも WASM にも入っていないコミット」があるときだけ知らせる（2026-12-17。前は手元の
// origin/main が古いだけで「もっと新しい」と出た）。手元の origin/main が古いかもしれないので、起動の後に裏で GitHub の main の先頭も聞く。
// 配信画面（dist/）の WASM が pkg/ の WASM と同じかも見る（WASM を作り直した後に画面を作り直していない）。
// 確かめられないとき（git がない・build-info.json がない）はその旨を出すだけで、起動は止めない。
import { execFile, execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { wasmSourcePaths } from "../../../scripts/wasm-sources.mjs";
import { gitEnv } from "./git-env.ts";

export interface BuildInfo {
  sources_commit: string | null;
  head?: string | null;
  dirty?: boolean;
  built_at?: string;
}

/** WASM を作ったソースのコミットが、今の作業フォルダのソースのコミットと違う（起動の画面の「WASM が古い可能性があります」の決まり） */
const builtFromOther = (info: BuildInfo, head: string | null): boolean => !!(head && info.sources_commit && info.sources_commit !== head);

/** WASM を作り直す要があるか（5180 の写しを新しくする台本 scripts/update-screen.ps1 が使う。起動の画面と同じ決まり：compareWasm が
 * 「情報がない」「古い可能性」「コミットしていない変更から作った」と出す時）。ソースのコミットが分からない時（git が使えない）は null */
export function needsWasmBuild(info: BuildInfo | null, head: string | null): boolean | null {
  if (!info || !info.sources_commit) return true;
  if (!head) return null;
  return builtFromOther(info, head) || !!info.dirty;
}

const newerText = (c: string) =>
  `main にもっと新しい mj-core などがあります（${c.slice(0, 7)}）。git pull --rebase のあと pnpm build:wasm で作り直してください（新しい牌譜のルールの項目を読めないことがあります）`;

/** 比べた結果の文（起動の画面に出す）。何もなければ空。newer：main にあって、作業フォルダにも WASM にも入っていないソースのコミット */
export function compareWasm(info: BuildInfo | null, now: { head: string | null; newer: string | null }, sameDist: boolean | null): string[] {
  const short = (c: string | null | undefined) => (c ? c.slice(0, 7) : "?");
  const out: string[] = [];
  if (!info) {
    out.push("WASM を作ったときの情報（web/packages/engine/pkg/build-info.json）がありません。pnpm build:wasm で作り直すと、古いかどうかを確かめられます");
  } else {
    if (builtFromOther(info, now.head)) {
      out.push(`WASM が古い可能性があります：WASM は mj-core などの ${short(info.sources_commit)} の時点で作られ、今の作業フォルダは ${short(now.head)} です。pnpm build:wasm と pnpm --filter @mj/stream build で作り直してください`);
    }
    if (now.newer) out.push(newerText(now.newer));
    if (info.dirty) out.push("WASM はコミットしていない変更のある mj-core などから作られています");
  }
  if (sameDist === false) out.push("配信画面（dist/）の WASM が web/packages/engine/pkg の WASM と違います。pnpm --filter @mj/stream build で画面を作り直してください");
  return out;
}

const git = (root: string, args: string[]): string | null => {
  try {
    return execFileSync("git", args, { cwd: root, env: gitEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
};

const readInfo = (pkg: string): BuildInfo | null => {
  try {
    return JSON.parse(readFileSync(join(pkg, "build-info.json"), "utf8")) as BuildInfo;
  } catch {
    return null;
  }
};
/** WASM の中身を決めるソースの道（build:wasm の sources_commit と同じたどり方。読めないときは null：確かめられない） */
const sourcesOf = (root: string): string[] | null => {
  try {
    return wasmSourcePaths(root);
  } catch {
    return null;
  }
};
const hasCommit = (root: string, c: string | null | undefined): boolean => !!c && git(root, ["cat-file", "-t", c]) === "commit";

/** tip（main の先頭）にあって、今の作業フォルダにも WASM を作ったときのソースにも入っていない、ソースを変えた一番新しいコミット */
function newerOn(root: string, tip: string, info: BuildInfo | null, sources: readonly string[]): string | null {
  const have = ["HEAD", ...(hasCommit(root, info?.sources_commit) ? [info!.sources_commit!] : [])];
  return git(root, ["log", "-1", "--format=%H", tip, "--not", ...have, "--", ...sources]);
}

/** `git ls-remote origin refs/heads/main` の出力から main の先頭を読む（「<40 桁>\trefs/heads/main」の行）。main がない・形が違うときは null。
 * 問い合わせ（remoteMain）と分けて、テストは本物の ls-remote を呼ばずに確かめる（混んだ PC で 5 秒を超えて null になったため。案 a、オーナー 2026-12-23） */
export function parseLsRemote(out: string): string | null {
  return /^([0-9a-f]{40})\trefs\/heads\/main\r?$/m.exec(out)?.[1] ?? null;
}

/** GitHub の main の今の先頭（読むだけ。手元の origin/main は動かさない）。5 秒で答えがない・ネットに出られないときは null */
export const remoteMain = (root: string): Promise<string | null> =>
  new Promise((resolve) => {
    execFile("git", ["ls-remote", "origin", "refs/heads/main"], { cwd: root, encoding: "utf8", timeout: 5000, windowsHide: true, env: { ...gitEnv(), GIT_TERMINAL_PROMPT: "0" } }, (e, out) => resolve(e ? null : parseLsRemote(out)));
  });

/** 起動の後の確かめ：手元の origin/main が古いときの穴をふさぐ。tip は remoteMain の答え。checkWasm がもう知らせたものは出さない */
export function checkRemoteMain(root: string, pkg: string, tip: string | null): string[] {
  const sources = sourcesOf(root);
  const local = git(root, ["rev-parse", "origin/main"]);
  if (!sources || !local || tip === local) return [];
  if (tip === null) return [`GitHub の main を確かめられませんでした（ネットに出られないなど）。手元の origin/main（${git(root, ["log", "-1", "--format=%cd", "--date=format:%Y-%m-%d %H:%M", local]) ?? "?"} のコミット）とだけ比べています`];
  // 手元にないコミットの中身は、取ってくるまで分からない（mj-core などが変わったとは言わない）
  if (!hasCommit(root, tip)) return [`main に、手元にまだ取ってきていないコミットがあります（${tip.slice(0, 7)}）。mj-core などが変わったかは git fetch の後に分かります`];
  const info = readInfo(pkg);
  const newer = newerOn(root, tip, info, sources);
  return newer && newer !== newerOn(root, local, info, sources) ? [newerText(newer)] : [];
}

export interface WasmFacts {
  info: BuildInfo | null;
  /** 今の作業フォルダで、WASM のソースを最後に変えたコミット（build:wasm の sources_commit と同じたどり方）。分からない時は null */
  head: string | null;
  newer: string | null;
  /** 配信画面（dist/）の WASM が pkg/ の WASM と同じか。dist に WASM がない・読めない時は null */
  sameDist: boolean | null;
}

/** 確かめるための事実を集める（root はリポジトリの直下、pkg は web/packages/engine/pkg、dist は配信画面の dist） */
export function wasmFacts(root: string, pkg: string, dist: string): WasmFacts {
  const info = readInfo(pkg);
  const sources = sourcesOf(root);
  const head = sources ? git(root, ["log", "-1", "--format=%H", "--", ...sources]) : null;
  // main：手元にある origin/main（取り込んだ時点のもの。ここでネットには出ない）。道は今の作業フォルダからたどったもの
  const newer = sources ? newerOn(root, "origin/main", info, sources) : null;
  let sameDist: boolean | null = null;
  try {
    const built = readFileSync(join(pkg, "mj_wasm_bg.wasm"));
    const assets = join(dist, "assets");
    const served = existsSync(assets) ? readdirSync(assets).filter((f) => f.endsWith(".wasm")) : [];
    if (served.length > 0) sameDist = served.some((f) => readFileSync(join(assets, f)).equals(built));
  } catch {
    sameDist = null;
  }
  return { info, head, newer, sameDist };
}

/** 実際に確かめる（起動のときの確かめ。文の列を返す） */
export function checkWasm(root: string, pkg: string, dist: string): string[] {
  const f = wasmFacts(root, pkg, dist);
  return compareWasm(f.info, { head: f.head, newer: f.newer }, f.sameDist);
}
