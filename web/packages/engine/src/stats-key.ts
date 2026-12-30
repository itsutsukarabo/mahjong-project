// 通算成績のタブの鍵（GAME_PROTOCOL 第29版の stats の key、GAME_RULES_EDIT §6.1、S1-h）。サーバー（hub.ts の statsOf）と画面（③-5 の今の対局のタブ）が
// 同じ関数を使う（2 か所に書かない）。中はルールの全部の値（mj-wasm の rules_full）を並べて sha256 するだけで、ルールの決まりは書かない

/** 鍵に入れない項目（持ち時間・牌譜の公開範囲だけが違う対局は同じタブ：PLAN §6） */
const SKIP = ["time.", "log_visibility."];

/** rules_full の入れ子を「キー → 値」に開く（配列は値のまま） */
export function flatRules(full: Readonly<Record<string, unknown>>, at = ""): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(full)) {
    const key = at ? `${at}.${k}` : k;
    if (v !== null && typeof v === "object" && !Array.isArray(v)) Object.assign(out, flatRules(v as Record<string, unknown>, key));
    else out[key] = v;
  }
  return out;
}

/** 鍵に入れる文字列：time.*・log_visibility.* を除いた全部のキーと値を、キーの順に並べた JSON */
export function tabKeyText(full: Readonly<Record<string, unknown>>): string {
  const flat = flatRules(full);
  const keys = Object.keys(flat)
    .filter((k) => !SKIP.some((p) => k.startsWith(p)))
    .sort();
  return JSON.stringify(Object.fromEntries(keys.map((k) => [k, flat[k]])));
}

/** タブの鍵：基本の名前 ＋ ":" ＋ tabKeyText の sha256 の頭 12 字（16 進） */
export async function tabKey(base: string, full: Readonly<Record<string, unknown>>): Promise<string> {
  const bytes = new TextEncoder().encode(tabKeyText(full));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `${base}:${[...hash].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 12)}`;
}

/**
 * rules_full が断るルール（詳細設定のない基本〔フィーバー三麻〕に変えた値の付いた形）のタブの鍵：基本 ＋ ":single"（フィーバー三麻はいつも 1 局戦、FS §1）。
 * ふつうは来ない（フィーバー三麻の部屋は edits が空で rules_full を通り、tabKey の鍵になる。room-store は rules_full を通らない行を読まない）。
 * 来た時もサーバーの成績（hub.ts の statsOf）・画面の今の対局のタブ（main.ts の setNowTab）・テストの偽の部屋で同じ鍵にする
 */
export const plainTabKey = (base: string): string => `${base}:single`;
