// 卓の見せ方を、牌譜の 1 行目（game_start）のルールから決める、ただ 1 つの場所（オーナー 2026-12-16）。卓の状態（TableView）の欄の
// 有無や、画面が選んだルールの名前では見分けない。問いは 4 つで、見るキーが違う：
// - nukiMany：北以外も抜く卓か。`kita.tiles` だけを見る。「抜き」の言葉と、抜いた牌の置き場が従う
// - feverTiles：フィーバーの牌（赤 7・虹 7・白ポッチ・フィ萬・バ萬）が山に入る卓か。牌の枚数のキーだけを見る。牌の絵と、絵の出どころの表記が従う
// - nukiDora：抜きドラのある卓か。`kita.mode` だけを見る（天鳳四麻は "none"、天鳳三麻・フィーバー三麻は "nukidora"）。和了の窓のドラの欄の「抜きドラ」の行が従う（S-1、オーナー 2026-12-27）
//   北の置き場を前もって取っておくか（render-2d の kitaSlot・stripLength。三麻か四麻かでは決めない、オーナー 2026-12-28）も従う
// - chips：祝儀のある卓か。`chips.enabled` だけを見る（chipsEnabled。今のプリセットはどれも false）。局の結果の窓の祝儀の欄と、
//   対局の終わりの窓の祝儀の列が従う（CUSTOM_RULES_PLAN §7、オーナー 2026-12-28）。「フィーバーなら」とは決めない
// 「牌譜 v0.7 か」はこのどちらとも違う問いで、決めるのは mj-log の format_version_for だけ（LOG_FORMAT §3.1。アリスだけのルールも 0.7）。
// 足す前の動作と同じ値のキーは牌譜に書かれないことがあるので、ないキーは「今の三麻・四麻と同じ」と読む。

/** game_start.rules の形（log-types の GameStart.rules） */
export type LogRules = Record<string, Record<string, unknown>>;

export interface TableKind {
  nukiMany: boolean;
  feverTiles: boolean;
  nukiDora: boolean;
  chips: boolean;
}

const positive = (v: unknown): boolean => typeof v === "number" && v > 0;
/** 色ごとの枚数（`{ m, p, s }`）のどれかが 1 枚以上 */
const anySuit = (v: unknown): boolean => typeof v === "object" && v !== null && Object.values(v).some(positive);

/** 祝儀のあるルールか（`chips.enabled`）。ないキーは祝儀なし（RULES_CATALOG の既定 false）と読む */
export const chipsEnabled = (rules: LogRules | null | undefined): boolean => rules?.chips?.enabled === true;

export function tableKind(rules: LogRules | null | undefined): TableKind {
  const { tiles = {}, kita = {} } = rules ?? {};
  return {
    nukiMany: Array.isArray(kita.tiles) && kita.tiles.some((t) => t !== "N"),
    feverTiles: tiles.manzu === "ones_sevens_fi_ba" || anySuit(tiles.red_sevens) || anySuit(tiles.rainbow_sevens) || positive(tiles.pocchi),
    // ないキーは今の三麻と同じ（抜きドラがある）と読む
    nukiDora: kita.mode !== "none",
    chips: chipsEnabled(rules),
  };
}

/** 牌譜（JSONL）の 1 行目（game_start）のルール。1 行目が game_start でなければ null（牌譜の検査はエンジンがする） */
export function logRules(text: string): LogRules | null {
  const end = text.indexOf("\n");
  try {
    const e = JSON.parse(end < 0 ? text : text.slice(0, end)) as { type?: string; rules?: LogRules } | null;
    return e?.type === "game_start" && e.rules ? e.rules : null;
  } catch {
    return null;
  }
}
