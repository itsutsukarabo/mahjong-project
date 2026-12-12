// 副露・暗槓の晒し方（牌の並び・横向き・伏せ・重ね）を決める（docs/spec/REPLAY_UI.md §2.4）。描くのは @mj/render-2d。
// ネット麻雀で広く使われている決まりにそろえる：
// - 鳴いた牌を横にして、鳴いた相手を示す：上家 → 左端、対面 → 真ん中、下家 → 右端（三麻は対面がないので2通り）
// - チー（四麻）：鳴いた牌（上家から）を横にして左端、残りの2枚は小さい順
// - 大明槓：上家 → 左端、下家 → 右端、対面 → 左から2枚目（流儀が分かれる。要確認：オーナーに確かめる）
// - 加槓：もとのポンの形（横の牌の位置）のまま、加えた牌を横の牌の上に横向きで重ねる
// - 暗槓：両端の2枚を伏せる（裏・表・表・裏）。赤5があれば表の側に置く。ツモった牌で槓したときは、表の左の 1 枚を
//   ツモった牌にする（D-145 の判断 1。REPLAY_UI §5.4・GAME_UI §4）：ツモった赤 5 ならそれ、ツモった普通の 5 で手に赤 5 があれば
//   表の右を赤 5（赤が見えるように）。伏せた位置は変えない
// 並べる順（最初の副露を一番右）は描く側の決まり（render-2d の .melds は右から左へ並べる）
import type { Meld } from "@mj/log-types";

/** 晒した牌の1枚 */
export interface MeldTile {
  tile: string;
  /** 横向き（鳴いた牌・加えた牌） */
  sideways: boolean;
  /** 伏せる（暗槓の両端） */
  faceDown: boolean;
  /** ツモった牌で暗槓したときの、ツモった牌として見せる表の 1 枚（色を変える牌） */
  drawn?: boolean;
}

/** 晒した牌の1か所（ふつうは1枚。加槓の横の牌だけ2枚を縦に重ねる：[上に重ねた牌（加えた牌）, 下の牌（鳴いた牌）]） */
export type MeldSlot = MeldTile[];

/**
 * 鳴いた相手の、鳴いた人から見た位置（1 = 下家、n−1 = 上家、四麻の 2 = 対面）。n は席の場所の数：ふつうは人数。固定レイアウトは三麻でも 4
 * （4 人の卓の場所に座り、東と西が向かい合う。2026-12-13 オーナー：順番でなく、座っている場所で横向きを決める。REPLAY_UI §3.6）
 */
export function calledFrom(seat: number, target: number, n: number): "kamicha" | "toimen" | "shimocha" {
  const rel = (target - seat + n) % n;
  if (rel === n - 1) return "kamicha";
  if (rel === 1) return "shimocha";
  return "toimen";
}

/** 赤5（5mr・5pr・5sr） */
const isRed = (t: string) => t.endsWith("r");

const up = (tile: string): MeldTile => ({ tile, sideways: false, faceDown: false });
const side = (tile: string): MeldTile => ({ tile, sideways: true, faceDown: false });

/** 横にした牌を入れる位置（own は鳴いた人の手から出した牌の枚数） */
function calledIndex(from: ReturnType<typeof calledFrom>, own: number): number {
  if (from === "kamicha") return 0;
  if (from === "shimocha") return own;
  // 対面：ポン（手から2枚）は真ん中（左から2枚目）、大明槓（手から3枚）も左から2枚目（要確認：3枚目の流儀もある）
  return 1;
}

/**
 * 副露1つの晒し方（左から右へ）。seat は鳴いた人、n は席の場所の数（calledFrom）。
 * 卓の状態（mj_log::view）の Meld：pon・chi・daiminkan は pai（鳴いた牌）・consumed（手から出した牌）・target（鳴いた相手）、
 * kakan は pai（もとのポンで鳴いた牌）・consumed（もとの手の2枚 ＋ 加えた牌）・target、ankan は consumed の4枚。
 * drawn は暗槓をツモった牌でしたときのツモった牌（エンジンの drawn_uses の tile。ツモった牌が見えない公開版では "?"）。
 * 牌譜には 4 枚のどれがツモった牌かの区別がないので、表の左の 1 枚をツモった牌として見せるのは見せ方の決まり
 */
export function meldLayout(m: Meld, seat: number, n: number, drawn?: string): MeldSlot[] {
  if (m.type === "ankan") {
    // [伏せ, 表, 表, 伏せ]。赤5は表の2枚に先に入れる（伏せた牌に赤が隠れないように）
    const ts = [...m.consumed];
    const down = (tile: string): MeldTile => ({ tile, sideways: false, faceDown: true });
    if (drawn !== undefined) {
      // 表の左 ＝ ツモった牌（同じ牌。見えなければ普通の牌）、表の右 ＝ 残りに赤 5 があればそれ
      let i = drawn === "?" ? -1 : ts.indexOf(drawn);
      if (i < 0) i = Math.max(0, ts.findIndex((t) => !isRed(t)));
      const [a = "?"] = ts.splice(i, 1);
      const [b = "?", c = "?", d = "?"] = [...ts.filter(isRed), ...ts.filter((t) => !isRed(t))];
      return [[down(c)], [{ ...up(a), drawn: true }], [up(b)], [down(d)]];
    }
    const order = [...ts.filter(isRed), ...ts.filter((t) => !isRed(t))];
    const [a = "?", b = "?", c = "?", d = "?"] = order;
    return [[down(c)], [up(a)], [up(b)], [down(d)]];
  }
  const from = m.target === undefined ? "kamicha" : calledFrom(seat, m.target, n);
  const called = m.pai ?? "?";
  if (m.type === "chi") {
    // チーは上家からだけ：鳴いた牌を左端に横に、残りは小さい順
    const rest = [...m.consumed].sort();
    return [[side(called)], ...rest.map((t) => [up(t)])];
  }
  if (m.type === "kakan") {
    // もとのポンの形（手の2枚と、鳴いた相手の位置に横の牌）。加えた牌は横の牌の上に重ねる
    const own = m.consumed.slice(0, 2);
    const added = m.consumed[m.consumed.length - 1] ?? "?";
    const slots: MeldSlot[] = own.map((t) => [up(t)]);
    slots.splice(calledIndex(from, 2), 0, [side(added), side(called)]);
    return slots;
  }
  // ポン・大明槓
  const own = [...m.consumed];
  const slots: MeldSlot[] = own.map((t) => [up(t)]);
  slots.splice(calledIndex(from, own.length), 0, [side(called)]);
  return slots;
}
