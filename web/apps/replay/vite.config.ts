/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import { screenCommit } from "./screen-commit";
import { sourcePrint } from "./source-print";

// WASM は @mj/engine の pkg/（pnpm build:wasm で作る）を Worker から読む
export default defineConfig({
  base: "./",
  worker: { format: "es" },
  // melds.html：副露の晒し方の見本（テスト用。REPLAY_UI §2.4）。game.html：AI と打つ対戦モード（段 G1、GAME_UI・GAME_PROTOCOL）。
  // fixed.html：固定レイアウトの見本（テスト用。GAME_UI §9.10・§9.19）。rebuild.html：落ちたときの記録から牌譜を作り直す道具（GAME_UI §9.23）。
  // fever.html：フィーバーの部品の見本（テスト用。GAME_UI §10.1.8）。bench3d.html：3D の卓の測り（推奨の端末の表を決める。第三段階の S8）
  build: { target: "es2022", rollupOptions: { input: { main: "index.html", melds: "melds.html", tiles: "tiles.html", game: "game.html", fixed: "fixed.html", rebuild: "rebuild.html", fever: "fever.html", bench3d: "bench3d.html" } } },
  // dist が今のソースから作られたかの指紋（GAME_UI §8.5 S1-0b）。tests/global-setup.ts が Playwright の前に比べる
  plugins: [
    {
      name: "source-print",
      apply: "build",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "source-print.json", source: JSON.stringify(sourcePrint()) });
      },
    },
  ],
  server: { fs: { allow: ["../.."] } },
  // 対戦の画面の版（GAME_UI §9.23）：作ったときの画面のソースのコミット
  // テスト用の入口（対戦の画面の window.__game・道具の __rebuild、GAME_UI §9.24）：MJ_TEST_HOOKS=0 で作ると中身ごと外す。配る版はこれで作る
  // 単体テスト（vitest run src）：event loop の止まりを測る（GAME_UI §8.5 S1-0e）。測る・落とすのは対戦の src/game/ のファイルだけ（ほかは配信のテスト）
  test: { setupFiles: ["../../scripts/vitest-loop-lag.ts"], env: { MJ_LOOP_LAG_ONLY: "/src/game/" } },
  define: { __SCREEN_COMMIT__: JSON.stringify(screenCommit()), __TEST_HOOKS__: JSON.stringify(process.env.MJ_TEST_HOOKS !== "0") },
});
