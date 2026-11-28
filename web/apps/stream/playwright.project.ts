import { devices, type Project } from "@playwright/test";

// 配信画面のテストの project（1920×1080 と 1280×720、dpr 1）。牌譜再生画面の playwright.config.ts からも読み、CI の web の
// Playwright（web/apps/replay）で一緒に回す。スナップショットは CI の成果物（replay-snapshots）に入るように、
// web/apps/replay/tests/__screenshots__/ に stream-<名前>-<project>.png で置く（docs/spec/STREAM_UI.md §4）
export const streamProjects = (here: "replay" | "stream"): Project[] =>
  (
    [
      ["stream", 1920, 1080],
      ["stream-720", 1280, 720],
    ] as const
  ).map(([name, width, height]) => ({
    name,
    testDir: here === "replay" ? "../stream/tests" : "tests",
    testMatch: "*.spec.ts",
    snapshotPathTemplate: `${here === "replay" ? "tests" : "../replay/tests"}/__screenshots__/stream-{arg}-{projectName}{ext}`,
    use: { ...devices["Desktop Chrome"], viewport: { width, height }, deviceScaleFactor: 1, timezoneId: "Asia/Tokyo", locale: "ja-JP" },
  }));
