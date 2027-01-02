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
// 牌の設定の新しい形（`tiles.set`。段 2 の T4）は tileSetOf が読む（REPLAY_TILES_UI §4.1）。

import { COLOR_SUFFIX, FEVER_NOTATION } from "./tile-notation";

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

/** 抜きの効果の番号（mj-core の effect.rs の 4・5。名前は生成した表 EFFECTS にある） */
const NUKI_EFFECTS = [4, 5];

/**
 * その卓で抜ける牌の一番多い数（抜いた牌の欄を始めから空けておく数。Q-配信-12 の答え、オーナー 2027-01-02 07:50）。北抜きのない卓
 * （kita.mode が "none"）は 0。牌の設定の卓（tiles.set）は、効果 4・5 の付いた行の枚数の合計。今の形の卓は、抜ける牌（kita.tiles、
 * ないキーは北だけ）の種類ごとの枚数の合計：枚数は tiles.copies の上書き、なければ萬子の欄（mj-core の wall.rs の copies_of と同じ：
 * kind_in_use と同じ：三麻〔terminals_only〕は 1・9 萬だけ、フィ萬・バ萬の卓は 1・7 萬 4 枚とフィ萬・バ萬 2 枚、ほかは 4 枚）。天鳳三麻 4・フィーバー三麻 8
 */
export function nukiCells(rules: LogRules | null | undefined): number {
  const { tiles = {}, kita = {} } = rules ?? {};
  if (kita.mode === "none") return 0;
  const set = tileSetOf(rules);
  if (set.colors) return set.rows.filter((r) => r.effects.some(([id]) => NUKI_EFFECTS.includes(id))).reduce((a, r) => a + r.count, 0);
  const names = Array.isArray(kita.tiles) ? kita.tiles.filter((t): t is string => typeof t === "string") : ["N"];
  // 表記 → 種類（フィ萬は 3 萬、バ萬は 5 萬の場所。赤などの印は種類に数えない）
  const kindOf = (t: string): string => (t === FEVER_NOTATION.fi ? "3m" : t === FEVER_NOTATION.ba ? "5m" : t.slice(0, /^[1-9][mps]/.test(t) ? 2 : 1));
  const copies = (typeof tiles.copies === "object" && tiles.copies !== null ? tiles.copies : {}) as Record<string, unknown>;
  const count = (k: string): number => {
    for (const [name, c] of Object.entries(copies)) if (kindOf(name) === k && typeof c === "number") return c;
    const man = Number(/^([1-9])m$/.exec(k)?.[1] ?? 0);
    // wall.rs の kind_in_use・copies_of：三麻は 1・9 萬だけ、フィ萬・バ萬の卓は 1・フィ（3）・バ（5）・7 萬だけ
    if (man && tiles.manzu === "terminals_only") return man === 1 || man === 9 ? 4 : 0;
    if (man && tiles.manzu === "ones_sevens_fi_ba") return man === 3 || man === 5 ? 2 : man === 1 || man === 7 ? 4 : 0;
    return 4;
  };
  return [...new Set(names.map(kindOf))].reduce((a, k) => a + count(k), 0);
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

/** 牌の設定の 1 行（`tiles.set` の行を、牌の表記を鍵にした形に直したもの。REPLAY_TILES_UI §4.1） */
export interface TileRow {
  /** 牌の表記（`5pg`・`Nv`・`Pp`・`1m`。tile.rs の表記と同じ） */
  tile: string;
  count: number;
  /** 効果の番号と数の組（番号は mj-core の effect.rs の表） */
  effects: [number, number][];
}

export interface TileSetView {
  /** 新しい色の絵を使う卓か（tileFace・tileLabelOf の colors に渡す） */
  colors: boolean;
  /** tiles.set の行（牌譜の並びのまま）。今の牌譜では空 */
  rows: TileRow[];
}

/** tiles.set の色（LOG_FORMAT §3.1 の `tiles.set`）→ 表記の接尾。白ポッチ・フィ萬・バ萬は表記そのものが変わる */
const SET_COLOR: Record<string, (tile: string) => string | null> = {
  plain: (t) => t,
  red: (t) => `${t}${COLOR_SUFFIX.red}`,
  silver: (t) => `${t}${COLOR_SUFFIX.silver}`,
  gold: (t) => `${t}${COLOR_SUFFIX.gold}`,
  rainbow: (t) => `${t}${COLOR_SUFFIX.rainbow}`,
  pocchi: (t) => (t === "P" ? FEVER_NOTATION.pocchi : null),
  fi: (t) => (t === "3m" ? FEVER_NOTATION.fi : null),
  ba: (t) => (t === "5m" ? FEVER_NOTATION.ba : null),
};

/**
 * 牌の設定の新しい形（`rules.tiles.set`）を読む。読むだけ：枚数の合計・断る組み合わせ・効果の効き方は確かめない（エンジンの仕事、原則 1）。
 * colors は tiles.set が空でない時だけ真。版 1.0 と tiles.set が空でないことは mj-log が 1 対 1 に確かめる（LOG_FORMAT §3.1 の「読む版」：
 * 合わない牌譜は断る）ので、画面は版の番号を見ない。形の読めない行は、違う牌にせず読めない印の表記（`5p?purple`・`?`）にして残す（画面は壊さない）
 */
export function tileSetOf(rules: LogRules | null | undefined): TileSetView {
  const set = rules?.tiles?.set;
  if (!Array.isArray(set) || set.length === 0) return { colors: false, rows: [] };
  const rows = set.map((r): TileRow => {
    const o = (typeof r === "object" && r !== null ? r : {}) as Record<string, unknown>;
    const tile = typeof o.tile === "string" ? o.tile : null;
    const color = typeof o.color === "string" ? o.color : "plain";
    // 牌のない行は裏（`?`）、知らない色・その種類に付かない印は `<牌>?<色>`（どれも絵は null、名前はそのまま）
    const name = tile === null ? "?" : (SET_COLOR[color]?.(tile) ?? `${tile}?${color}`);
    const effects = Array.isArray(o.effects) ? o.effects.filter((e): e is [number, number] => Array.isArray(e) && e.length === 2 && e.every((x) => typeof x === "number")) : [];
    return { tile: name, count: typeof o.count === "number" ? o.count : 0, effects };
  });
  return { colors: true, rows };
}
