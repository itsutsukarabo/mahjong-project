// プロセスを同期で立ち上げる所の決まった一覧（apps/game-server/tests/sync-spawn.test.ts が数えて比べる。GAME_UI §8.5 S1-0e）。
// vitest-loop-lag.ts も読む：この一覧にあるテストのファイルは、止まりの線で落とさない（記録には出す）。同期の起動を直して一覧から消えれば、線が自然に戻る
// （オーナー 2026-12-26：lan.test・release.test は、この一覧からだけ外してよい。手で書く除外の一覧は作らない）
/** 決まった一覧（ファイル → 呼ぶ所の数）。2026-12-26 の数。残りは直さない（オーナー 2026-12-26：誰が CPU を埋めていたかが分かってから決める） */
export const KNOWN: Record<string, number> = {
  "apps/game-server/deploy/lan.mjs": 2, // 30 powershell、105 taskkill（lan.test が呼ぶ）
  "apps/game-server/deploy/pack.mjs": 3, // 19 git、38 vite build、65 tar（試しの版を作る道具）
  "apps/game-server/deploy/release.mjs": 3, // 113 tar、119 chmod、149 systemctl（release.test が呼ぶ）
  "apps/game-server/tests/config.test.ts": 1, // 54 git ls-files
  "apps/game-server/tests/lan.test.ts": 4, // 52 vite build、72 ps、162・166 サーバーを 1 回立ち上げる
  "apps/game-server/tests/records.test.ts": 1, // 160 書きかけで落ちるプロセス
  "apps/game-server/tests/release.test.ts": 1, // 32 tar
  "scripts/wasm-sources.mjs": 1, // 100 本物の git（テストは偽の git を渡す。build-wasm.mjs と配信の wasm.test.ts が使う）
};

/** 止まりの線で落とさないファイルか（web/ からの道のり）：一覧にあるテストのファイル */
export const loopLagExempt = (path: string, known: Record<string, number> = KNOWN): boolean => /\.test\.[cm]?[jt]s$/.test(path) && path in known;
