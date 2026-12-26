// プロセスを同期で立ち上げる呼び方（execFileSync・execSync・spawnSync）の一覧（オーナー 2026-12-26。GAME_UI §8.5 S1-0e）。
// 同期で立ち上げると、終わるまで vitest の worker が止まる。PC が重いと、BelowNormal のプロセス（push の検査）は、ふつうの優先度の仕事に
// 押されて立ち上がりに 1 回数秒〜20 秒かかる（2026-12-26 に測った）。静かな時は短いので、時間の線（vitest-loop-lag.ts）では捕まらない。
// 範囲：対戦の vitest のテストと、それが読み込むフォルダ（Playwright は vitest の worker を使わないので外す）。
// 一覧にないファイルで増えた・数が変わった・減ったら落ちる。増やす・減らすときは、この一覧を直す（増やすなら、なぜ同期でよいかを書く）
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const web = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SCOPE = ["apps/game-server/src", "apps/game-server/tests", "apps/game-server/deploy", "packages/engine/src", "packages/engine/tests", "apps/replay/src/game", "scripts/wasm-sources.mjs"];
const CALL = /\b(?:execFileSync|execSync|spawnSync)\(/g;

/** 決まった一覧（ファイル → 呼ぶ所の数）。2026-12-26 の数。残りは直さない（オーナー 2026-12-26：誰が CPU を埋めていたかが分かってから決める） */
const KNOWN: Record<string, number> = {
  "apps/game-server/deploy/lan.mjs": 2, // 30 powershell、105 taskkill（lan.test が呼ぶ）
  "apps/game-server/deploy/pack.mjs": 3, // 19 git、38 vite build、65 tar（試しの版を作る道具）
  "apps/game-server/deploy/release.mjs": 3, // 113 tar、119 chmod、149 systemctl（release.test が呼ぶ）
  "apps/game-server/tests/config.test.ts": 1, // 54 git ls-files
  "apps/game-server/tests/lan.test.ts": 4, // 52 vite build、72 ps、162・166 サーバーを 1 回立ち上げる
  "apps/game-server/tests/records.test.ts": 1, // 160 書きかけで落ちるプロセス
  "apps/game-server/tests/release.test.ts": 1, // 32 tar
  "scripts/wasm-sources.mjs": 1, // 100 本物の git（テストは偽の git を渡す。build-wasm.mjs と配信の wasm.test.ts が使う）
};

const files = (p: string): string[] => {
  const full = join(web, p);
  if (/\.[cm]?[jt]s$/.test(p)) return [p];
  return readdirSync(full, { withFileTypes: true }).flatMap((e) => (e.name === "node_modules" || e.name === "dist" ? [] : e.isDirectory() ? files(`${p}/${e.name}`) : /\.[cm]?[jt]s$/.test(e.name) ? [`${p}/${e.name}`] : []));
};

/** 範囲の中の数（行の頭が // の注は数えない） */
export const countSyncSpawns = (read: (p: string) => string = (p) => readFileSync(join(web, p), "utf8")): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const f of SCOPE.flatMap(files).sort()) {
    if (f === relative(web, fileURLToPath(import.meta.url)).replaceAll("\\", "/")) continue;
    const n = read(f)
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("//"))
      .reduce((s, l) => s + (l.match(CALL)?.length ?? 0), 0);
    if (n > 0) out[f] = n;
  }
  return out;
};

it("the processes started synchronously in the game's vitest tests (and what they call) are exactly the known list", () => {
  const now = countSyncSpawns();
  console.log(`sync-spawn: ${Object.entries(now).map(([f, n]) => `${f} ${n}`).join("、")}`);
  expect(now, "一覧（KNOWN）と違う：増えたなら非同期にする（増やすなら一覧に足して理由を書く）、減ったなら一覧を直す").toEqual(KNOWN);
});

it("a new synchronous start in a file of the scope is caught, and so is one that went away", () => {
  const real = (p: string) => readFileSync(join(web, p), "utf8");
  const more = countSyncSpawns((p) => (p === "packages/engine/src/pacing.ts" ? `${real(p)}\nexecFileSync("git", []);\n` : real(p)));
  expect(more).not.toEqual(KNOWN);
  expect(more["packages/engine/src/pacing.ts"]).toBe(1);
  const less = countSyncSpawns((p) => (p === "apps/game-server/tests/config.test.ts" ? real(p).replace(/execFileSync\(/g, "run(") : real(p)));
  expect(less).not.toEqual(KNOWN);
  expect(less["apps/game-server/tests/config.test.ts"]).toBeUndefined();
});
