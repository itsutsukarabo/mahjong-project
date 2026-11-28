// 和了の支払いの書き方（「6,000オール」「3,000・6,000」）。点数は計算せず、牌譜の hora の
// points（手の値）と deltas（本場・供託を含む各席の増減）だけから分ける（REPLAY_UI §5.3）。
import type { Hora } from "@mj/log-types";

export interface Payments {
  /** 本場・供託を除いた支払いの書き方。ツモで分けられたときだけ（包・分けられない値は null） */
  text: string | null;
  /** 本場の分の合計（和了者が受け取る額） */
  honba: number;
  /** 供託の分（和了者が受け取る額） */
  kyotaku: number;
  /** 本場・供託を含む、席ごとの支払い（払った席だけ） */
  paid: { seat: number; amount: number }[];
}

const yen = (v: number) => v.toLocaleString("ja-JP");

/**
 * 供託 = 増減の合計（場から和了者へ移る分）、本場 = 和了者の増分 − 手の値 − 供託。
 * ツモでは本場を払った人数で等分し、残りが各席の支払い。子の払いがそろい、合計が手の値に一致するときだけ書き方を作る
 */
export function horaPayments(h: Hora, oya: number): Payments {
  const kyotaku = h.deltas.reduce((a, b) => a + b, 0);
  const honba = (h.deltas[h.actor] ?? 0) - h.points - kyotaku;
  const paid = h.deltas.flatMap((d, seat) => (d < 0 ? [{ seat, amount: -d }] : []));
  const out: Payments = { text: null, honba, kyotaku, paid };
  if (h.actor !== h.target || h.pao !== undefined || paid.length === 0 || honba < 0 || kyotaku < 0) return out;
  if (honba % paid.length !== 0) return out;
  const per = honba / paid.length;
  const base = paid.map((p) => ({ seat: p.seat, amount: p.amount - per }));
  if (base.some((b) => b.amount <= 0) || base.reduce((a, b) => a + b.amount, 0) !== h.points) return out;
  if (h.actor === oya) {
    if (base.every((b) => b.amount === base[0]!.amount)) out.text = `${yen(base[0]!.amount)}オール`;
    return out;
  }
  const ko = base.filter((b) => b.seat !== oya);
  const oy = base.find((b) => b.seat === oya);
  if (!oy || ko.length === 0 || ko.some((b) => b.amount !== ko[0]!.amount)) return out;
  out.text = `${yen(ko[0]!.amount)}・${yen(oy.amount)}`;
  return out;
}
