// 固定レイアウトの名前の札（190×56・自分 190×52、@mj/table-overlay の SHARED_ROWS_2D）の、名前の字の大きさの決め方（GAME_UI §8.4、2026-12-14）。
// 札の幅は決まっているので、名前が長いときは字を小さくする（15px → 12px まで）。それでも入らないときは「…」で切り、title で全部を見せる。
// 字の幅は DOM で測らずに見積もる（描くたびに測ると、1 手ごとにレイアウトの計算が増える。STREAM_UI §3.10）。
// 見積もりは実測（2026-12-14、1920×1080、Noto Sans CJK JP の太さ 600）より少し大きめ：「AI（s3c u150）」16px で 115.5px → 見積もり 7.8em、
// 「AI（s3d2 u12345・抽選）」16px で 193.7px（12.1em）→ 見積もり 12.4em

/** 札の中の幅（px）：190 − 枠 1px × 2 − 左右の余白 8px × 2（style.ts の .fx-overlay > .plate） */
export const PLATE_INNER = 172;
/** 名前の字の大きさの上限・下限（px） */
export const PLATE_FONT_MAX = 15;
export const PLATE_FONT_MIN = 12;
/** 風の字と名前の間（.plate-line の gap）、「親」の印の幅と間（12px の字＋余白。実測 22px） */
const GAP = 4;
const OYA = 22;

/** 文字列の幅の見積もり（em）：半角は 0.64em、それ以外（かな・漢字・全角の記号）は 1em */
export function textEm(s: string): number {
  let em = 0;
  for (const ch of s) em += ch.charCodeAt(0) < 0x2000 ? 0.64 : 1;
  return em;
}

/**
 * 名前の字の大きさ（px、0.5 刻み）。風の字（1em）と同じ大きさにそろえる。
 * minFont：字の下限の口（GAME_UI §8.4-13、--mj-min-font と同じ値）。下限は max(PLATE_FONT_MIN, minFont)。渡さなければ今の 12px。
 * 下限が上がると入らない名前が増え、「…」で切れる（札は 190×56 のまま）
 */
export function plateNameSize(name: string, oya: boolean, minFont = 0): number {
  const room = PLATE_INNER - GAP - (oya ? OYA : 0);
  const fs = Math.floor((room / (textEm(name) + 1)) * 2) / 2;
  return Math.max(PLATE_FONT_MIN, minFont, Math.min(PLATE_FONT_MAX, fs));
}
