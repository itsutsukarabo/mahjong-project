import { defineConfig } from "vitest/config";

// 単体テスト（tests/*.test.ts）だけ。tests/*.spec.ts は Playwright。落ちたテストの名前とエラーは unit-failures/ に残す（tests/keep-unit-failures.ts）
export default defineConfig({ test: { include: ["tests/**/*.test.ts"], reporters: ["default", "./tests/keep-unit-failures.ts"] } });
