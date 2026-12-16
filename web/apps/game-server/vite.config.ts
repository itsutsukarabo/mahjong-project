import { defineConfig } from "vite";

// サーバーを 2 つのファイル（dist/main.js と、推論のスレッドの dist/infer.js）にまとめる。@mj/engine の TS（待ち・輪）を画面と同じままで使うため（GAME_UI §10.2.11・§10.2.19）。
// ws と node の部品は外のまま。WASM は 2 つとも実行のときに読む（src/engine.ts・src/models.ts）
export default defineConfig({
  build: { ssr: true, outDir: "dist", target: "node24", emptyOutDir: true, rollupOptions: { input: { main: "src/main.ts", infer: "src/infer.ts" }, output: { entryFileNames: "[name].js" } } },
  ssr: { noExternal: [/^@mj\//, "onnxruntime-web"], external: ["ws"] },
});
