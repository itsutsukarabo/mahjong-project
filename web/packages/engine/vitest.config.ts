import { defineConfig } from "vitest/config";

// 時間の上限は、止まったときの番だけ（GAME_UI §8.5：PC の忙しさに頼らない。仮の時計で進むので、長さは確かめの対象ではない）
export default defineConfig({ test: { include: ["tests/**/*.test.ts"], testTimeout: 300_000, setupFiles: ["../../scripts/vitest-loop-lag.ts"] } });
