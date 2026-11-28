import { defineConfig } from "vitest/config";

// 単体テスト（tests/*.test.ts）だけ。tests/*.spec.ts は Playwright
export default defineConfig({ test: { include: ["tests/**/*.test.ts"] } });
