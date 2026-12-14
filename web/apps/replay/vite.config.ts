import { defineConfig } from "vite";
import { screenCommit } from "./screen-commit";

// WASM は @mj/engine の pkg/（pnpm build:wasm で作る）を Worker から読む
export default defineConfig({
  base: "./",
  worker: { format: "es" },
  // melds.html：副露の晒し方の見本（テスト用。REPLAY_UI §2.4）。game.html：AI と打つ対戦モード（段 G1、GAME_UI・GAME_PROTOCOL）。
  // fixed.html：固定レイアウトの見本（テスト用。GAME_UI §9.10・§9.19）。rebuild.html：落ちたときの記録から牌譜を作り直す道具（GAME_UI §9.23）
  build: { target: "es2022", rollupOptions: { input: { main: "index.html", melds: "melds.html", tiles: "tiles.html", game: "game.html", fixed: "fixed.html", rebuild: "rebuild.html" } } },
  server: { fs: { allow: ["../.."] } },
  // 対戦の画面の版（GAME_UI §9.23）：作ったときの画面のソースのコミット
  define: { __SCREEN_COMMIT__: JSON.stringify(screenCommit()) },
});
