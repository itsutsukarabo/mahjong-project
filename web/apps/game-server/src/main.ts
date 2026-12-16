// オンライン対戦のサーバーを起動する（GAME_UI §10.2.11・§10.2.15）：設定は .env か環境変数（.env.example）。
// node がそのまま読めない部品（@mj/engine の TS）を使うので、vite で 1 つにまとめて動かす（pnpm serve）
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import buildInfo from "@mj/engine/build-info";
import { NO_PACING } from "@mj/engine/pacing";
import { loadConfig } from "./config.ts";
import { Budget } from "./messages.ts";
import { Models } from "./models.ts";
import { startServer } from "./server.ts";

const here = dirname(fileURLToPath(import.meta.url));
const cfg = loadConfig();
// 置いた版（deploy/pack.mjs）なら、その名前が隣の release.json にある
const file = join(here, "release.json");
const release = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { id: string }).id : "dev";
// 待ちなし・受け口ごとの数の上限なし（Playwright のテスト用。待ちなしの対局は人よりずっと速く、上限に当たる）：外に出さないときにだけ効く。画面からは変えられない
const noWait = process.env.MJ_GS_TEST_NO_WAIT === "1" && cfg.origin === null;
// 学習したモデル：1 つでも使えなければ、ここで止まる
const models = cfg.models ? await Models.load(cfg.models) : undefined;
const server = await startServer(cfg, {
  release,
  hub: { budget: noWait ? () => new Budget(1e6, 1e6) : undefined, match: { models, pacing: noWait ? NO_PACING : undefined, seed: noWait ? process.env.MJ_GS_TEST_SEED || undefined : undefined, engineGit: buildInfo.sources_commit ?? "unknown", log: (l) => console.error(l) } },
});
console.log(`game-server ${release}: http://${cfg.host}:${server.port}/health, ws://${cfg.host}:${server.port}/ws (pid ${process.pid})${models ? `, models ${models.list.map((m) => m.id).join(" ")}` : ""}`);

let stopping = false;
for (const s of ["SIGTERM", "SIGINT"] as const)
  process.on(s, () => {
    if (stopping) return;
    stopping = true;
    void server.stop().then(() => process.exit(0));
  });
