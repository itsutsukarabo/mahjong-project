// 窓の大きさの決まり（electron に依存しないので vitest で試せる。GAME_UI §9.22・§9.23）。
// 最小の窓は実際の画素で 1280×720（オーナーの決定 2026-12-14、案 1）。Electron の窓の大きさは DIP（拡大をかける前の大きさ）で数えるので、
// 拡大の率で割る：150% なら 854×480、125% なら 1024×576。字の見え方は、拡大なしの 1280×720 と同じになる（倍率 0.667 × 拡大 = 実際の 12px の下限）

/** 実際の画素で数えた最小の中身（画面の描く所）の大きさ */
export const MIN_REAL = { width: 1280, height: 720 };
/** 初めて開くときの中身の大きさ（DIP）。画面の使える場所に入らなければ縮める */
export const FIRST_DIP = { width: 1280, height: 720 };

/**
 * 拡大の率 → 最小の中身の大きさ（DIP）。切り上げるので、実際の画素は 1280×720 か 1〜2px 大きい
 * @param {number} scaleFactor
 */
export function minContent(scaleFactor) {
  const f = scaleFactor > 0 && Number.isFinite(scaleFactor) ? scaleFactor : 1;
  return { width: Math.ceil(MIN_REAL.width / f - 1e-9), height: Math.ceil(MIN_REAL.height / f - 1e-9) };
}

/**
 * 初めて開くときの中身の大きさ（DIP）：1280×720 が使える場所（タスクバーを除く）に枠ごと入ればそのまま、入らなければ入る大きさへ縮める
 * （最小より小さくはしない）
 * @param {number} scaleFactor
 * @param {{ width: number, height: number }} workArea 使える場所（DIP）
 * @param {{ width: number, height: number }} frame 窓の枠の分（DIP。窓 − 中身）
 */
export function firstContent(scaleFactor, workArea, frame) {
  const min = minContent(scaleFactor);
  return {
    width: Math.max(min.width, Math.min(FIRST_DIP.width, workArea.width - frame.width)),
    height: Math.max(min.height, Math.min(FIRST_DIP.height, workArea.height - frame.height)),
  };
}
