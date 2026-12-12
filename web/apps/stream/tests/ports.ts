// Playwright のテストが使う番号（GAME_UI §8.5 S1-0、2026-12-12 オーナーの決定）。2 つの作業フォルダから同時にテストを回すときに、
// 互いのサーバーを使わない・ぶつからないように、環境変数で変える。なければ今までの番号のまま（CI・配信のセッションは何も変えない）。
// - MJ_PW_PORT：牌譜再生・対戦の画面を出すサーバー（web/apps/replay/playwright.config.ts、既定 4173）。対戦のセッションは 4192
// - MJ_PW_PORT_OFFSET：配信のテスト（web/apps/stream/tests/*.spec.ts）が自分で起動するサーバーの番号に足す数（既定 0）。
//   配信のテストの番号は 5190〜7499（始まりの番号＋worker の番号）。対戦のセッションは 10000（15190〜17499：Chrome が通さない番号も、
//   Windows が取っておく番号〔netsh int ipv4 show excludedportrange〕もない）
// 使わない番号：4173（配信のセッションの Playwright）・4190（オーナーの確かめ）・4191（対戦のセッションの確かめ）・5180・8790・8791（配信）

/** 手で使う番号（ここに当たる値は断る） */
const RESERVED = [4173, 4190, 4191, 5180, 8790, 8791];

const int = (name: string, fallback: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const v = Number(raw);
  if (!Number.isInteger(v)) throw new Error(`${name}=${raw} is not an integer`);
  return v;
};

/** 牌譜再生・対戦の画面を出すサーバーの番号（MJ_PW_PORT、既定 4173） */
export function pwPort(): number {
  const p = int("MJ_PW_PORT", 4173);
  if (p !== 4173 && (p < 1024 || p > 65535 || RESERVED.includes(p))) throw new Error(`MJ_PW_PORT=${p} is out of range or reserved (${RESERVED.join(", ")})`);
  return p;
}

/** 配信のテストのサーバーの番号に足す数（MJ_PW_PORT_OFFSET、既定 0） */
export function portOffset(): number {
  const o = int("MJ_PW_PORT_OFFSET", 0);
  if (o < 0 || o > 50000) throw new Error(`MJ_PW_PORT_OFFSET=${o} must be between 0 and 50000`);
  return o;
}

/** 配信のテストが起動するサーバーの番号：始まりの番号＋worker の番号＋MJ_PW_PORT_OFFSET */
export function testPort(base: number, workerIndex: number): number {
  const p = base + workerIndex + portOffset();
  if (p > 65535 || (portOffset() > 0 && RESERVED.includes(p))) throw new Error(`test port ${p} (base ${base}, worker ${workerIndex}, offset ${portOffset()}) is out of range or reserved`);
  return p;
}
