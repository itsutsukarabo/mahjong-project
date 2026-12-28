// ルールの文字列の包み（GAME_RULES_EDIT §5、S1-e）：中身の JSON（mj-wasm の rules_string_json）を UTF-8 にして deflate し、
// base64url にして、頭に `mjr1.` を付ける。中身を確かめるのは mj-wasm（rules_string_read）。ここは包むだけ。
// CompressionStream はブラウザ（画面・Worker）と Node（友人戦のサーバー）の両方にある

/** 文字列の頭（包みの形の版。中身の版は JSON の v） */
export const RULES_STRING_HEAD = "mjr1.";

async function through(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

function toBase64url(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64url(t: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(t)) return null;
  try {
    const s = atob(t.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (t.length % 4)) % 4));
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** 中身の JSON を文字列にする */
export async function packRules(json: string): Promise<string> {
  return RULES_STRING_HEAD + toBase64url(await through(new TextEncoder().encode(json), new CompressionStream("deflate-raw")));
}

/** 文字列から中身の JSON を取り出す（前後の空白は除く）。読めなければ理由（画面に出す言葉） */
export async function unpackRules(text: string): Promise<{ ok: true; json: string } | { ok: false; reason: string }> {
  const t = text.trim();
  if (!t.startsWith(RULES_STRING_HEAD)) return { ok: false, reason: "文字列の頭が違います（mjr1. で始まる文字列を貼ってください）" };
  const bytes = fromBase64url(t.slice(RULES_STRING_HEAD.length));
  const unreadable = { ok: false as const, reason: "読めません（途中で切れているかもしれません）" };
  if (!bytes || bytes.length === 0) return unreadable;
  try {
    return { ok: true, json: new TextDecoder("utf-8", { fatal: true }).decode(await through(bytes, new DecompressionStream("deflate-raw"))) };
  } catch {
    return unreadable;
  }
}
