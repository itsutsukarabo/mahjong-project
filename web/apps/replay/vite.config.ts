import { defineConfig } from "vite";

// WASM は @mj/engine の pkg/（pnpm build:wasm で作る）を Worker から読む
export default defineConfig({
  base: "./",
  worker: { format: "es" },
  // melds.html：副露の晒し方の見本（テスト用。REPLAY_UI §2.4）
  build: { target: "es2022", rollupOptions: { input: { main: "index.html", melds: "melds.html", tiles: "tiles.html" } } },
  server: { fs: { allow: ["../.."] } },
});
