// オンライン対戦のサーバーを起動する（GAME_UI §10.2.11・§10.2.15）：設定は .env か環境変数（.env.example）。
// node がそのまま読めない部品（@mj/engine の TS）を使うので、vite で 1 つにまとめて動かす（pnpm serve）
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import buildInfo from "@mj/engine/build-info";
import { NO_PACING } from "@mj/engine/pacing";
import { WINDOW_WAITS } from "@mj/engine/win-wait";
import { loadConfig } from "./config.ts";
import { Budget } from "./messages.ts";
import { Models } from "./models.ts";
import { watchParent } from "./parent-watch.ts";
import { startServer } from "./server.ts";

const here = dirname(fileURLToPath(import.meta.url));
const cfg = loadConfig();
// 置いた版（deploy/pack.mjs）なら、その名前が隣の release.json にある
const file = join(here, "release.json");
const packed = existsSync(file);
const release = packed ? (JSON.parse(readFileSync(file, "utf8")) as { id: string }).id : "dev";
// 対局の記録の置き場所：置いた版では必ず渡す（版のフォルダの中に書くと、入れ替えで消える）。手元では data/games（.gitignore に入っている）
if (cfg.logs === null) {
  if (packed) throw new Error("MJ_GS_LOGS is not set: name a folder for the records of the games, outside the release");
  cfg.logs = join(here, "..", "data", "games");
}
// 待機中の部屋と通算成績の置き場所：記録と同じ決まり（置いた版では必ず渡す）。手元では data/rooms（.gitignore に入っている）
if (cfg.rooms === null) {
  if (packed) throw new Error("MJ_GS_ROOMS is not set: name a folder for the rooms and their stats, outside the release");
  cfg.rooms = join(here, "..", "data", "rooms");
}
// 待ちなし・受け口ごとの数の上限なし（Playwright のテスト用。待ちなしの対局は人よりずっと速く、上限に当たる）：外に出さないときにだけ効く。画面からは変えられない
const noWait = process.env.MJ_GS_TEST_NO_WAIT === "1" && cfg.origin === null;
// 学習したモデル：1 つでも使えなければ、ここで止まる
// 推論が上限を越えた・糸が落ちた時は、その対局だけを止めて糸を作り直し、ここ（サーバーの記録）に 1 行ずつ書く（GAME_SERVER_GUIDE §2.10）
const models = cfg.models ? await Models.load(cfg.models, { log: (l) => console.error(l) }) : undefined;
// 待ちなしのテストで結果の窓を出す：MJ_GS_TEST_WIN（ms）は、OK のある窓で画面が自分から押すまでの長さ（本当は 5 秒）。演出・余り・OK のない窓は本当の長さ
const testWin = noWait ? Number(process.env.MJ_GS_TEST_WIN ?? 0) : 0;
const server = await startServer(cfg, {
  release,
  hub: { budget: noWait ? () => new Budget(1e6, 1e6) : undefined, match: { models, pacing: noWait ? { ...NO_PACING, win: testWin } : undefined, waits: testWin ? { ...WINDOW_WAITS, result: { ...WINDOW_WAITS.result, okMs: testWin } } : undefined, seed: noWait ? process.env.MJ_GS_TEST_SEED || undefined : undefined, engineGit: buildInfo.sources_commit ?? "unknown", log: (l) => console.error(l) } },
});
console.log(`game-server ${release}: http://${cfg.host}:${server.port}/health, ws://${cfg.host}:${server.port}/ws (pid ${process.pid})${models ? `, models ${models.list.map((m) => m.id).join(" ")}` : ""}`);

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  void server.stop().then(() => process.exit(0));
};
for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, stop);
// テストが起動した時だけ：親（テストのプロセス）がいなくなったら止まる（parent-watch.ts）
const parent = Number(process.env.MJ_GS_PARENT_PID || 0);
if (parent)
  watchParent(parent, () => {
    console.log(`game-server: the parent (pid ${parent}) is gone, stopping`);
    stop();
  });
