// テストの前に 1 回（GAME_UI §8.5 S1-0）：baseURL のサーバーが、この作業フォルダの dist を出しているかを確かめる。
// 手元では reuseExistingServer なので、同じ番号で別の作業フォルダのサーバーが動いていると、その画面を確かめてしまう
// （2 つの作業フォルダから同時に回すときは MJ_PW_PORT で番号を分ける。tests/ports.ts）。
// 確かめ方：game.html・index.html を取り、手元の dist の同じファイルと比べる（中に組み立てた JS の名前〔中身の hash〕が入る）。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FullConfig } from "@playwright/test";

const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");

export default async function globalSetup(config: FullConfig): Promise<void> {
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
