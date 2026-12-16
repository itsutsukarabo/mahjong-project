import { devices, type Project } from "@playwright/test";

// 配信画面のテストの project（1920×1080 と 1280×720、dpr 1）。牌譜再生画面の playwright.config.ts からも読み、CI の web の
// Playwright（web/apps/replay）で一緒に回す。スナップショットは CI の成果物（replay-snapshots）に入るように、
// web/apps/replay/tests/__screenshots__/ に stream-<名前>-<project>.png で置く（docs/spec/STREAM_UI.md §4）
/**
 * 落ちたときだけ残す記録（2026-12-16 オーナー）：trace（操作ごとの DOM・通信・console）と画面の写し。通ったテストの分は Playwright が捨てる。
 * 枠の値は tests/fixture.ts、手元で次の回に消えないように写すのは tests/keep-failures.ts
 */
const onFailure = { trace: "retain-on-failure", screenshot: "only-on-failure" } as const;

export const streamProjects = (here: "replay" | "stream", others: string[] = []): Project[] => {
  const base = (name: string, width: number, height: number): Project => ({
    name,
    testDir: here === "replay" ? "../stream/tests" : "tests",
    testMatch: "*.spec.ts",
    snapshotPathTemplate: `${here === "replay" ? "tests" : "../replay/tests"}/__screenshots__/stream-{arg}-{projectName}{ext}`,
    use: { ...devices["Desktop Chrome"], viewport: { width, height }, deviceScaleFactor: 1, timezoneId: "Asia/Tokyo", locale: "ja-JP", ...onFailure },
  });
  const screens = (
    [
      ["stream", 1920, 1080],
      ["stream-720", 1280, 720],
    ] as const
  ).map(([name, width, height]) => ({ ...base(name, width, height), testIgnore: "perf.spec.ts" }));
  // 重さのテスト（tests/perf.spec.ts）は、ほかの project のテストが全部終わってから一人で回す（STREAM_UI §3.10「CI の見張り」。
  // 2026-12-06 オーナーの判断：案 B。同時に動くほかのテストと CPU を取り合わないため）。ほかのテストが失敗したときは回らない
  // trace は重さを測る間も記録を取るので、ここでは使わない（落ちたときの画面の写し・枠の値・測った値は残る）
  const one = base("stream-perf", 1920, 1080);
  const perf: Project = { ...one, use: { ...one.use, trace: "off" }, testMatch: "perf.spec.ts", dependencies: [...others, ...screens.map((p) => p.name!)] };
  return [...screens, perf];
};
