import { defineConfig } from "vitest/config";

// 単体テスト（tests/*.test.ts）だけ。2〜3 人の画面を同時に動かすのは Playwright（web/apps/replay/tests/game-online.spec.ts）。
// 時間の上限は、止まったときの番だけ（GAME_UI §8.5）。テストごとには書かない
export default defineConfig({ test: { include: ["tests/**/*.test.ts"], testTimeout: 300_000, hookTimeout: 300_000, setupFiles: ["../../scripts/vitest-loop-lag.ts"] } });
