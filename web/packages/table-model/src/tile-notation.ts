// フィーバーの牌の表記（LOG_FORMAT §3、牌譜 v0.7）。絵（render-2d の tile-faces.ts）と名前（下の tileLabel）が
// 同じ表から引く。表記が変わったら、ここだけを直す。

export const FEVER_NOTATION = {
  /** フィ萬・バ萬（v0.7 の牌譜では `3m`・`5m` とは書かない） */
  fi: "Fm",
  ba: "Bm",
  /** 白ポッチ（mj-core の tile.rs） */
  pocchi: "Pp",
  /** 虹 7 の後ろに付く印（`7mn`・`7pn`・`7sn`。v0.7 より前の試しの `7mR` は読み替えない） */
  rainbow: "n",
} as const;

/** 牌の色の接尾（mj-core の tile.rs の Variant。段 2 の T4）：赤 `r`・銀 `v`・金 `g`・虹 `n`。数牌にも字牌にも付く（`5pg`・`Nv`・`Pn`） */
export const COLOR_SUFFIX = { red: "r", silver: "v", gold: "g", rainbow: FEVER_NOTATION.rainbow } as const;
export type TileColor = keyof typeof COLOR_SUFFIX;
const COLOR_NAMES: Record<TileColor, string> = { red: "赤", silver: "銀", gold: "金", rainbow: "虹" };
/** 接尾の字 → 色 */
export const COLOR_OF_SUFFIX: Record<string, TileColor> = Object.fromEntries(Object.entries(COLOR_SUFFIX).map(([c, x]) => [x, c as TileColor]));

/** tileLabelOf・tileFace の口：colors は「新しい色の絵を使う卓か」（新しい版の牌譜の時だけ真。REPLAY_TILES_UI §2.1・§4.3） */
export interface TileOpts {
  colors?: boolean;
}

const HONORS: Record<string, string> = { E: "東", S: "南", W: "西", N: "北", P: "白", F: "發", C: "中" };
const SUITS: Record<string, string> = { m: "萬", p: "筒", s: "索" };
const SPECIAL: Record<string, string> = {
  [FEVER_NOTATION.fi]: "フィ萬",
  [FEVER_NOTATION.ba]: "バ萬",
  [FEVER_NOTATION.pocchi]: "白ポッチ",
};

/**
 * 牌の表記 → 画面の言葉。colors が真の時だけ、色の前置きをどの牌にも付ける（「金5筒」「銀北」「虹白」。REPLAY_TILES_UI §4.3）。
 * 偽の時は tileLabel と同じ（今の牌譜の名前を変えない）。tileLabel は .map(tileLabel) で渡されるので、口を分けた
 */
export function tileLabelOf(t: string, opts: TileOpts): string {
  if (opts.colors) {
    const c = colorLabel(t);
    if (c) return c;
  }
  return tileLabel(t);
}

/** 牌の表記 → 画面の言葉（`5sr` は「赤5索」、虹 7 は「虹7萬」）。知らない表記は、違う牌の名前にせずそのまま返す */
export function tileLabel(t: string): string {
  const name = SPECIAL[t] ?? HONORS[t];
  if (name) return name;
  const n = t[0] ?? "";
  const suit = SUITS[t[1] ?? ""];
  if (!/^[1-9]$/.test(n) || !suit) return t;
  const mark = t.slice(2);
  if (mark === "") return `${n}${suit}`;
  if (mark === "r" && (n === "5" || n === "7")) return `赤${n}${suit}`;
  if (mark === FEVER_NOTATION.rainbow && n === "7") return `虹${n}${suit}`;
  return t;
}

/** 色の付いた牌の名前（数牌・字牌 ＋ 色の接尾）。白ポッチ・フィ萬・バ萬・知らない表記は null（呼ぶ側で今の名前にする） */
function colorLabel(t: string): string | null {
  const m = /^([1-9][mps]|[ESWNPFC])(.)$/.exec(t);
  const color = m ? COLOR_OF_SUFFIX[m[2]!] : undefined;
  // 中の赤はエンジンが断る（tile.rs の Tile::colored。絵もない）ので、知らない表記と同じに扱う
  if (!m || !color || SPECIAL[t] || (m[1] === "C" && color === "red")) return null;
  const k = m[1]!;
  const base = HONORS[k] ?? `${k[0]}${SUITS[k[1]!]}`;
  return `${COLOR_NAMES[color]}${base}`;
}
