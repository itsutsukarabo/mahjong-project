// 結果の窓の演出の長さ（GAME_FRIEND_FLOW §7.2、オーナー 2026-12-19）：式はここだけに置く。対戦のサーバー（game-server・engine）は
// 牌譜の行からこの式で待ちの秒数を出し、絵（render-2d の ResultShow）は同じ時間割（showSteps）で演出する。DOM は使わない（Node で読める）。
// 入力は牌譜の行だけ（画面の設定は入れない）。和了の行の裏ドラ表示牌の枚数と、アリスでめくった牌の枚数。流局は演出なし

// ---- 配信・牌譜再生の窓のめくり（今までの値。render-2d の fever-win.ts から移した。値は変えない） ----
/** 7 こまの並び（配信・牌譜再生）：全部を出す枚数の上限。8 枚以上は「最初の 3 枚 ＋ …ほか N 枚… ＋ 最後の 3 枚」の 7 こま */
export const ALICE_ALL_MAX = 7;
/** 7 こまの並びで、8 枚以上のときに両端に残す枚数 */
export const ALICE_ENDS = 3;
/** 7 こまの並びの 1 こまの間の上限（ms） */
export const ALICE_STEP_MS = 350;
/** 7 こまの並びのめくりの合計の上限（ms） */
export const ALICE_TOTAL_MS = 1200;
/** 窓を出している時間がこれより短いとき（ms）は、めくらずに最初から全部見せる（配信・牌譜再生、今の対戦の画面） */
export const ALICE_MIN_HOLD_MS = 2000;
/** 7 こまの並びの 1 こまの間（ms）：0.35 秒と「1.2 秒 ÷ こまの数」の短い方 */
export const aliceStepMs = (cells: number): number => (cells > 0 ? Math.min(ALICE_STEP_MS, ALICE_TOTAL_MS / cells) : 0);

// ---- 対戦の窓の演出（GAME_FRIEND_FLOW §7.2 の値） ----
/** 窓が出る（ms） */
export const SHOW_OPEN_MS = 300;
/** 裏ドラの表示牌 1 枚を返す（ms） */
export const SHOW_URA_MS = 400;
/** 全部を見せる並び（aliceAll）の 1 こまの間の上限（ms） */
export const ALICE_FULL_STEP_MS = 160;
/** 全部を見せる並びのめくりの合計の上限（ms） */
export const ALICE_FULL_TOTAL_MS = 2400;
/** 全部を見せる並びの 1 段の枚数（15 枚なら 8 ＋ 7 の 2 段） */
export const ALICE_FULL_ROW = 8;
/** 点が出る（ms） */
export const SHOW_VALUE_MS = 300;
/** 全部を見せる並びの 1 こまの間（ms）：0.16 秒と「2.4 秒 ÷ 枚数」の短い方 */
export const aliceFullStepMs = (tiles: number): number => (tiles > 0 ? Math.min(ALICE_FULL_STEP_MS, ALICE_FULL_TOTAL_MS / tiles) : 0);

/** 演出の入力：和了 1 つの裏ドラ表示牌の枚数と、アリスでめくった牌の枚数。null は流局（演出なし） */
export type ShowInput = { ura: number; alice: number } | null;

/** 窓の演出の進み：裏ドラを何枚目まで表にしたか・アリスを何こま目まで見せたか・点まで出したか（render-2d の resultStage） */
export interface ResultStage {
  ura: number;
  alice: number;
  done: boolean;
}

/** 時間割の 1 つ：窓が出てから at ms 目に、窓を stage の形にする */
export interface ShowStep {
  at: number;
  stage: ResultStage;
}

export interface ShowOptions {
  /** false なら演出なし（1 人の対局〔Worker〕・テストの pacing.win = 0）。時間割は最後の形 1 つだけで、長さは 0。既定 true */
  anim?: boolean;
}

const n0 = (x: unknown): number => (Array.isArray(x) ? x.length : 0);

/**
 * 牌譜の行から演出の入力を作る。hora なら裏ドラ表示牌（`ura_indicators`。立直していなければ空）とめくった牌（`alice_flipped`）の枚数、
 * それ以外（ryukyoku など）は null。aliceFlipped はめくった牌の欄の名前（render-2d の FEVER_FIELDS.aliceFlipped と同じ。名前が変わったら渡す）
 */
export function showInputOf(row: Readonly<Record<string, unknown>> & { type?: unknown }, aliceFlipped = "alice_flipped"): ShowInput {
  if (row.type !== undefined && row.type !== "hora") return null;
  // type のない行（卓の状態の result.horas・result.ryukyoku）：流局は reason と tenpai で見分ける
  if (row.type === undefined && "reason" in row && "tenpai" in row) return null;
  return { ura: n0(row.ura_indicators), alice: n0(row[aliceFlipped]) };
}

/**
 * 演出の時間割：窓が出る 300 ms → 裏ドラを 1 枚 400 ms ずつ返す → アリスを 1 こま min(160, 2400 ÷ 枚数) ms ずつ見せる → 点が出る 300 ms。
 * 各段は at の時に始まる（その時に stage を当てる）。流局（null）は演出なしで、最後の形 1 つだけ
 */
export function showSteps(x: ShowInput, o: ShowOptions = {}): ShowStep[] {
  const end: ResultStage = { ura: x?.ura ?? 0, alice: x?.alice ?? 0, done: true };
  if (x === null || o.anim === false) return [{ at: 0, stage: end }];
  const out: ShowStep[] = [{ at: 0, stage: { ura: 0, alice: 0, done: false } }];
  let t = SHOW_OPEN_MS;
  for (let i = 1; i <= x.ura; i++, t += SHOW_URA_MS) out.push({ at: t, stage: { ura: i, alice: 0, done: false } });
  const step = aliceFullStepMs(x.alice);
  for (let i = 1; i <= x.alice; i++, t += step) out.push({ at: t, stage: { ura: x.ura, alice: i, done: false } });
  out.push({ at: t, stage: end });
  return out;
}

/** 演出の長さ（ms）：最後の段（点が出る）が終わるまで。流局と演出なしは 0 */
export function showMs(x: ShowInput, o: ShowOptions = {}): number {
  if (x === null || o.anim === false) return 0;
  return SHOW_OPEN_MS + x.ura * SHOW_URA_MS + x.alice * aliceFullStepMs(x.alice) + SHOW_VALUE_MS;
}

/** 時間割で、窓が出てから t ms 目の形 */
export function stageAt(steps: readonly ShowStep[], t: number): ResultStage {
  let s = steps[0]!.stage;
  for (const x of steps) if (x.at <= t) s = x.stage;
  return s;
}

export interface WaitOptions extends ShowOptions {
  /** 最後の窓で、演出の後に待つ長さ（ms）。③-3 は 5000（画面が自分で押すまで）、③-4（フィーバー中の和了）は 2000 */
  okMs: number;
  /** 最後でない窓で、演出の後に待つ長さ（ms）。③-3 は 2000 */
  gapMs: number;
  /** 最後の窓に足す余り（ms）。③-3 は 7000（そこまでに届かない人を RuleBot に替える）、③-4 は 0 */
  spareMs: number;
}

/** ③-3（フィーバー中でない和了・流局の窓）の待ち（オーナー 2026-12-19） */
export const RESULT_WAIT: Readonly<WaitOptions> = { okMs: 5000, gapMs: 2000, spareMs: 7000 };
/** ③-4（フィーバー中の和了。OK なし）の待ち：演出 ＋ 2 秒（オーナー 2026-12-19） */
export const FEVER_WIN_WAIT: Readonly<WaitOptions> = { okMs: 2000, gapMs: 2000, spareMs: 0 };

/**
 * 窓を続けて出す時の待ち：最後でない窓は「演出 ＋ gapMs」、最後の窓は「演出 ＋ okMs ＋ spareMs」。windows は窓ごとの待ち（ms）、total はその合計。
 * 例：③-3 のダブロンで演出が 2.0 秒と 3.0 秒なら (2000 ＋ 2000) ＋ (3000 ＋ 5000 ＋ 7000)。窓が 0 なら total 0
 */
export function resultWaitMs(windows: readonly ShowInput[], o: WaitOptions): { windows: number[]; total: number } {
  const ms = windows.map((x, i) => showMs(x, o) + (i === windows.length - 1 ? o.okMs + o.spareMs : o.gapMs));
  return { windows: ms, total: ms.reduce((a, b) => a + b, 0) };
}

// ---- 和了牌の入れ替え（オーナー 2026-12-31 の割り込みの 4、LOG_FORMAT の hora.drawn） ----
/** 引いた牌（hora.drawn）と和了牌（hora.pai）が違う時に、窓の和了牌の所で 2 つを入れ替える間（ms）。ルールによらずこの 1 つ */
export const WIN_SWAP_MS = 500;
/** 窓の和了牌の所に出す牌：[和了牌] か、引いた牌が違えば [和了牌, 引いた牌]（この順に WIN_SWAP_MS ずつ入れ替える） */
export const winTiles = (h: { pai: string; drawn?: string | null }): [string] | [string, string] =>
  h.drawn && h.drawn !== h.pai ? [h.pai, h.drawn] : [h.pai];
