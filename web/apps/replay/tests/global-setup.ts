// テストの前に 1 回（GAME_UI §8.5 S1-0）：baseURL のサーバーが、この作業フォルダの dist を出しているかを確かめる。
// 手元では reuseExistingServer なので、同じ番号で別の作業フォルダのサーバーが動いていると、その画面を確かめてしまう
// （2 つの作業フォルダから同時に回すときは MJ_PW_PORT で番号を分ける。tests/ports.ts）。
// 確かめ方：game.html・index.html を取り、手元の dist の同じファイルと比べる（中に組み立てた JS の名前〔中身の hash〕が入る）。
// その前に、dist が今のソースから作られたかを指紋で確かめる（S1-0b、source-print.ts）。CI は毎回作り直すので比べない。
// WASM も、作ったときの crates の指紋（pkg/build-info.json の sources_print、web/scripts/wasm-sources.mjs）と今の crates を比べる（S1-0c）。
// わざと古い dist・WASM で回すときは MJ_PW_STALE_DIST_OK=1
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FullConfig } from "@playwright/test";
import { wasmSourcesPrint } from "../../../scripts/wasm-sources.mjs";
import { printDiff, type SourcePrint, sourcePrint } from "../source-print";

const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

/** WASM（engine/pkg）が今の crates から作られていなければ、その文（S1-0c）。build-info.json がない・指紋のない古い形も古いと言う */
export function staleWasmMessage(root = repo): string | null {
  const rebuild = "作り直してから回してください：cd web && pnpm build:wasm、続けて cd apps/replay && pnpm build（GAME_UI §8.5 S1-0c）";
  const infoPath = join(root, "web", "packages", "engine", "pkg", "build-info.json");
  if (!existsSync(infoPath)) return `WASM を作ったときの情報（${infoPath}）がありません。${rebuild}`;
  const built = (JSON.parse(readFileSync(infoPath, "utf8")) as { sources_print?: { print: string } }).sources_print;
  if (!built) return `WASM に crates の指紋（build-info.json の sources_print）がありません。指紋を書く前の WASM です。${rebuild}`;
  const now = wasmSourcesPrint(root);
  if (built.print === now.print) return null;
  return `WASM が古いです：作ったあとに crates（${now.crates.join("・")}）・Cargo.lock・取り込むルールのファイルのどれかが変わりました。${rebuild}`;
}

/** dist が今のソースから作られていなければ、違う組と作り直しの手順を書いた文。作られていれば null */
export function staleDistMessage(): string | null {
  const stamp = join(dist, "source-print.json");
  const rebuild = "作り直してから回してください：cd web/apps/replay && pnpm build（WASM を変えたなら先に web で pnpm build:wasm）";
  if (!existsSync(join(dist, "game.html"))) return `replay の dist がありません（${dist}）。${rebuild}`;
  if (!existsSync(stamp)) return `replay の dist に指紋（source-print.json）がありません。指紋を書く前の古い dist です。${rebuild}`;
  const diff = printDiff(JSON.parse(readFileSync(stamp, "utf8")) as SourcePrint, sourcePrint());
  if (diff.length === 0) return null;
  return `replay の dist が古いです：作ったあとに ${diff.join("・")} が変わりました。${rebuild}（GAME_UI §8.5 S1-0b）`;
}

export default async function globalSetup(config: FullConfig): Promise<void> {
  if (!process.env.CI && process.env.MJ_PW_STALE_DIST_OK !== "1") {
    const stale = staleWasmMessage() ?? staleDistMessage();
    if (stale) throw new Error(stale);
  }
  const base = config.projects.find((p) => p.name === "pc")?.use.baseURL ?? config.webServer?.url;
  if (!base) return;
  for (const page of ["game.html", "index.html"]) {
    const local = readFileSync(join(dist, page), "utf8");
    const served = await (await fetch(new URL(page, `${base}/`))).text();
    if (served !== local) {
      throw new Error(
        `${base}/${page} is not this folder's build (${dist}). Another server (another working folder?) is using this port, or dist is stale: ` +
          "rebuild with `pnpm build`, or set MJ_PW_PORT to a free port (docs/spec/GAME_UI.md §8.5 S1-0)",
      );
    }
  }
}
