import { defineConfig } from "vite";

// 画面は dist/ に作り、server/main.ts が配る（WASM は @mj/engine の pkg/ を Worker から読む。牌譜再生画面と同じ）
export default defineConfig({
  base: "./",
  worker: { format: "es" },
  build: { target: "es2022" },
  server: { fs: { allow: ["../.."] } },
});
