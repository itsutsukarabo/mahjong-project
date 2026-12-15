// フィーバーの牌の表記（数字＋色・赤 r・字牌は LOG_FORMAT §3）。絵（render-2d の tile-faces.ts）と名前（下の tileLabel）が
// 同じ表から引く。牌譜 v0.7 で表記が変わったら、ここだけを直す（オーナー 2026-12-16：虹 7 は `7mn`。LOG_FORMAT に入ってから）。

export const FEVER_NOTATION = {
  /** フィ萬・バ萬（LOG_FORMAT に入るまで仮。オーナーの決定は `Fm`・`Bm`） */
  fi: "Fm",
  ba: "Bm",
  /** 白ポッチ（mj-core の tile.rs） */
  pocchi: "Pp",
  /** 虹 7 の後ろに付く印（今の tile.rs は `7mR`） */
  rainbow: "R",
} as const;

const HONORS: Record<string, string> = { E: "東", S: "南", W: "西", N: "北", P: "白", F: "發", C: "中" };
const SUITS: Record<string, string> = { m: "萬", p: "筒", s: "索" };
const SPECIAL: Record<string, string> = {
  [FEVER_NOTATION.fi]: "フィ萬",
  [FEVER_NOTATION.ba]: "バ萬",
  [FEVER_NOTATION.pocchi]: "白ポッチ",
};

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
