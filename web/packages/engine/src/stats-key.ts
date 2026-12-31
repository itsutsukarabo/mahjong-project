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

/**
 * タブの鍵：基本の名前 ＋ ":" ＋ tabKeyText の sha256 の頭 12 字（16 進）。
 * sha256 はここで計算する（crypto.subtle は安全な場所〔https・localhost〕でしか使えない。LAN の http〔lan.mjs の http://192.168.x.x:8800〕で開いた画面では
 * crypto.subtle がなく、前は画面の鍵が plainTabKey に落ちてサーバーの鍵と食い違い、真ん中の通算の前の合計が 0 になった：2026-12-31 オーナーが見つけた件）
 */
export async function tabKey(base: string, full: Readonly<Record<string, unknown>>): Promise<string> {
  return `${base}:${sha256Hex(new TextEncoder().encode(tabKeyText(full))).slice(0, 12)}`;
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** sha256（FIPS 180-4）の 16 進。crypto.subtle に頼らない（上の tabKey の注） */
export function sha256Hex(data: Uint8Array): string {
  const len = data.length;
  const blocks = Math.ceil((len + 9) / 64);
  const m = new Uint8Array(blocks * 64);
  m.set(data);
  m[len] = 0x80;
  const bits = len * 8;
  const view = new DataView(m.buffer);
  view.setUint32(m.length - 8, Math.floor(bits / 0x100000000));
  view.setUint32(m.length - 4, bits >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let b = 0; b < blocks; b++) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(b * 64 + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, bb, c, d, e, f, g, hh] = h as unknown as number[];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e!, 6) ^ rotr(e!, 11) ^ rotr(e!, 25);
      const ch = (e! & f!) ^ (~e! & g!);
      const t1 = (hh! + S1 + ch + K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a!, 2) ^ rotr(a!, 13) ^ rotr(a!, 22);
      const mj = (a! & bb!) ^ (a! & c!) ^ (bb! & c!);
      const t2 = (S0 + mj) >>> 0;
      hh = g; g = f; f = e; e = (d! + t1) >>> 0; d = c; c = bb; bb = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a!) >>> 0; h[1] = (h[1]! + bb!) >>> 0; h[2] = (h[2]! + c!) >>> 0; h[3] = (h[3]! + d!) >>> 0;
    h[4] = (h[4]! + e!) >>> 0; h[5] = (h[5]! + f!) >>> 0; h[6] = (h[6]! + g!) >>> 0; h[7] = (h[7]! + hh!) >>> 0;
  }
  return [...h].map((x) => x.toString(16).padStart(8, "0")).join("");
}

/**
 * rules_full が断るルール（詳細設定のない基本〔フィーバー三麻〕に変えた値の付いた形）のタブの鍵：基本 ＋ ":single"（フィーバー三麻はいつも 1 局戦、FS §1）。
 * ふつうは来ない（フィーバー三麻の部屋は edits が空で rules_full を通り、tabKey の鍵になる。room-store は rules_full を通らない行を読まない）。
 * 来た時もサーバーの成績（hub.ts の statsOf）・画面の今の対局のタブ（main.ts の setNowTab）・テストの偽の部屋で同じ鍵にする
 */
export const plainTabKey = (base: string): string => `${base}:single`;
