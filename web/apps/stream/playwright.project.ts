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
  ).map(([name, width, height]) => ({ ...base(name, width, height), testIgnore: ["perf.spec.ts", "autolight.spec.ts"] }));
  // 重いときの手当てのテスト（tests/autolight.spec.ts）は、project「stream」のテストが終わってから一人で回す（オーナー 2026-12-23 の案 1-1）。
  // 本物のコマの間隔で判断を確かめるので、同時に動くほかのテストに重くされると前提（30 fps で描けている）が崩れる：CI 50958928735（12/22 11:59 JST）・
  // 50976206568（12/22 13:55 JST）で、同時に動いた cards.spec.ts のために 30 fps のページが 20 fps に落ちて落ちた（判断そのものは正しかった。STREAM_UI §3.10）。
  // わざと CPU を回すので、ほかのテストを重くしないためでもある。CI では配信の組（tools/ci_groups.py の stream）の中で stream の後に回る。
  // trace は重さを測る間も記録を取るので、stream-perf と同じく使わない
  const lightBase = base("stream-light", 1920, 1080);
  const light: Project = { ...lightBase, use: { ...lightBase.use, trace: "off" }, testMatch: "autolight.spec.ts", dependencies: ["stream"] };
  // 重さのテスト（tests/perf.spec.ts）は、ほかの project のテスト（stream-light を含む）が全部終わってから一人で回す（STREAM_UI §3.10「CI の見張り」。
  // 2026-12-06 オーナーの判断：案 B。同時に動くほかのテストと CPU を取り合わないため）。ほかのテストが失敗したときは回らない
  // trace は重さを測る間も記録を取るので、ここでは使わない（落ちたときの画面の写し・枠の値・測った値は残る）
  const one = base("stream-perf", 1920, 1080);
  const perf: Project = { ...one, use: { ...one.use, trace: "off" }, testMatch: "perf.spec.ts", dependencies: [...others, ...screens.map((p) => p.name!), light.name!] };
  return [...screens, light, perf];
};
