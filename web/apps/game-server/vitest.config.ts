import { defineConfig } from "vitest/config";

// 単体テスト（tests/*.test.ts）だけ。2〜3 人の画面を同時に動かす Playwright（tests/*.spec.ts）は O1 の 1 段目で足す
export default defineConfig({ test: { include: ["tests/**/*.test.ts"] } });
