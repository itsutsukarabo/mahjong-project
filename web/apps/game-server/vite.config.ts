import { defineConfig } from "vite";

// サーバーを 1 つのファイル（dist/main.js）にまとめる。@mj/engine の TS（待ち・輪）を画面と同じままで使うため（GAME_UI §10.2.11）。
// ws と node の部品は外のまま。WASM は実行のときに @mj/engine の pkg から読む（src/engine.ts）
export default defineConfig({
  build: { ssr: "src/main.ts", outDir: "dist", target: "node24", emptyOutDir: true, rollupOptions: { output: { entryFileNames: "main.js" } } },
  ssr: { noExternal: [/^@mj\//], external: ["ws"] },
});
