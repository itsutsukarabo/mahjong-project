// 招待の符号と席の鍵（GAME_UI §10.2.3・§10.2.11）。リポジトリは公開なので、作り方を読まれても当てられないこと：
// どちらも node:crypto の randomBytes（OS の乱数）から作り、決まった鍵・時刻・連番は使わない。
// サーバーは席の鍵そのものを持たず、sha256 だけを持つ（記録・メモリの写しから鍵が漏れない）。比べるのは同じ時間で比べる関数
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** 招待の符号の字（Crockford の base32：0・O・1・I・L・U の見間違いを避ける。32 字なので 1 字 5 ビット、偏りなし） */
export const INVITE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** 招待の符号の長さ：16 字 = 80 ビット（友人の数卓なら、総当たりで当てる見込みは無いに等しい。受け口の数の上限も掛ける） */
export const INVITE_LENGTH = 16;
/** 席の鍵：32 バイト = 256 ビットを base64url で 43 字 */
export const SEAT_KEY_BYTES = 32;

/**
 * サーバーの記録（journalctl）に書く時の招待の符号：頭の 4 字と「…」だけ（符号を知れば部屋に入れるので、そのものは書かない。オーナー 2027-01-02 14:20 の 3）。
 * 符号の形でない名前（部屋のフォルダの、知らない名前など）も同じに切る
 */
export const logCode = (code: string): string => `${code.slice(0, 4)}…`;

export function newInviteCode(): string {
  const b = randomBytes(INVITE_LENGTH);
  let s = "";
  for (const x of b) s += INVITE_ALPHABET[x & 31];
  return s;
}

/** 人が打ち間違えた符号（小文字・ハイフン・空白・見間違いやすい字）を直す。字が違えば null */
export function normalizeInvite(text: string): string | null {
  const s = text
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  if (s.length !== INVITE_LENGTH) return null;
  for (const c of s) if (!INVITE_ALPHABET.includes(c)) return null;
  return s;
}

export function newSeatKey(): string {
  return randomBytes(SEAT_KEY_BYTES).toString("base64url");
}

/** サーバーが覚えるのは鍵の sha256 だけ */
export function keyHash(key: string): Buffer {
  return createHash("sha256").update(key, "utf8").digest();
}

/** 受けた鍵が、覚えている鍵の sha256 と同じか（同じ時間で比べる。形の違う鍵も同じ道を通す） */
export function keyMatches(key: unknown, hash: Buffer): boolean {
  if (typeof key !== "string") return false;
  return timingSafeEqual(keyHash(key), hash);
}
