// 招待の符号・席の鍵（src/secrets.ts）：長さ・字・重ならない・打ち間違いを直す・鍵は sha256 で比べる
import { describe, expect, it } from "vitest";
import { INVITE_ALPHABET, INVITE_LENGTH, keyHash, keyMatches, newInviteCode, newSeatKey, normalizeInvite } from "../src/secrets.ts";

describe("invite codes", () => {
  it("are 16 characters of the 32-letter alphabet (80 bits), and 2000 of them never repeat", () => {
    expect(INVITE_ALPHABET).toHaveLength(32);
    expect(new Set(INVITE_ALPHABET).size).toBe(32);
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const c = newInviteCode();
      expect(c).toMatch(new RegExp(`^[${INVITE_ALPHABET}]{${INVITE_LENGTH}}$`));
      seen.add(c);
    }
    expect(seen.size).toBe(2000);
  });
  it("use every letter about equally (no bias from the byte → letter step)", () => {
    const count = new Map<string, number>();
    for (let i = 0; i < 4000; i++) for (const c of newInviteCode()) count.set(c, (count.get(c) ?? 0) + 1);
    // 64000 字 ÷ 32 = 2000 ずつ。偏りがなければ ±15% に入る（落ちる見込みは無いに等しい）
    expect(count.size).toBe(32);
    for (const n of count.values()) expect(Math.abs(n - 2000)).toBeLessThan(300);
  });
  it("normalizes what people type: lower case, hyphens, spaces, O → 0, I/L → 1; wrong letters or length are null", () => {
    const c = newInviteCode();
    const typed = `${c.slice(0, 4).toLowerCase()}-${c.slice(4, 8)} ${c.slice(8)}`;
    expect(normalizeInvite(typed)).toBe(c);
    expect(normalizeInvite("O0IL".padEnd(16, "A"))).toBe("0011".padEnd(16, "A"));
    expect(normalizeInvite("U".padEnd(16, "A"))).toBeNull();
    expect(normalizeInvite(c.slice(1))).toBeNull();
    expect(normalizeInvite(`${c}A`)).toBeNull();
  });
});

describe("seat keys", () => {
  it("are 43 base64url characters (256 bits) and differ every time", () => {
    const a = newSeatKey();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newSeatKey()).not.toBe(a);
  });
  it("match only the same key, by its sha256; other types and lengths do not match", () => {
    const k = newSeatKey();
    const h = keyHash(k);
    expect(keyMatches(k, h)).toBe(true);
    expect(keyMatches(newSeatKey(), h)).toBe(false);
    expect(keyMatches(k.slice(1), h)).toBe(false);
    expect(keyMatches(undefined, h)).toBe(false);
    expect(keyMatches(123, h)).toBe(false);
  });
});
