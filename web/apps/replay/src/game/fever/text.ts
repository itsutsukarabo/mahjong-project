// フィーバーの部品の字（GAME_UI §10.1.2・§10.1.8、段 A1）。卓の状態から読んだ形（fields.ts）を受けて字を作るだけ：
// 点は牌譜の hora.points をそのまま出し、画面で掛け算・足し算をして点を出さない（原則 1）。翻・ヒット・1 翻の点・1 ヒットの点は並べて見せるだけ
import { REASON_JA, YAKU_JA } from "@mj/render-2d";
import type { FeverHora, FeverReach, FeverScoring, FeverSeat, FeverTable } from "./fields";

/**
 * 卓の中央の帯（フィーバー中の席がなければ null）：「フィーバー」「ダブルフィーバー」、2 人なら「フィーバー（2 人）」。誰かは札の印で見せ、帯の title に名前を入れる。
 * 色だけにしないので字に「ダブル」を入れる
 */
export function bandText(t: FeverTable, names: readonly string[]): { text: string; title: string } | null {
  const on = t.seats.flatMap((s, i) => (s.fever ? [{ name: names[i] ?? `席${i}`, double: s.fever.double }] : []));
  if (on.length === 0) return null;
  const title = on.map((o) => `${o.name}${o.double ? "（ダブル）" : ""}`).join("・");
  if (on.length > 1) return { text: `フィーバー（${on.length} 人）`, title };
  return { text: on[0]!.double ? "ダブルフィーバー" : "フィーバー", title };
}

/** 札の印（字と枠）。フィーバー中の人は「フィーバー」か「ダブル」、ほかの人のフィーバー中でツモ切りだけの人は「ツモ切りだけ」 */
export interface PlateMark {
  kind: "fever" | "double" | "tsumogiri";
  text: string;
  /** 指を合わせたときの説明 */
  title: string;
}

export function plateMark(s: FeverSeat): PlateMark | null {
  if (s.fever) {
    const tail = s.fever.wins > 0 ? `。このフィーバーで ${s.fever.wins} 回和了・${s.fever.points} 点` : "";
    return s.fever.double
      ? { kind: "double", text: "ダブル", title: `ダブルのフィーバー中${tail}` }
      : { kind: "fever", text: "フィーバー", title: `フィーバー中${tail}` };
  }
  if (s.tsumogiriOnly) return { kind: "tsumogiri", text: "ツモ切りだけ", title: "ほかの人のフィーバー中なので、ツモ切りしかできません" };
  return null;
}

const isTsumo = (h: FeverHora) => h.actor === h.target;
/** 払った人の数（牌譜の deltas で負の席。数えるだけ） */
const payers = (h: FeverHora) => h.deltas.filter((d) => d < 0).length;

/** 小さな知らせの 2 行（細い枠に入れるので、名前と「ロン 24 点」に分ける。放銃者は title に） */
export function noticeLines(h: FeverHora, names: readonly string[]): { who: string; what: string; title: string } {
  return { who: names[h.actor] ?? `席${h.actor}`, what: `${isTsumo(h) ? "ツモ" : "ロン"} ${h.points} 点`, title: noticeText(h, names) };
}

/** 宣言の名前：「フィーバーリーチ」「ダブルフィーバーリーチ」を、折り返してよい所で分けたもの */
export const reachParts = (r: FeverReach): [string, string] => [r.double ? "ダブルフィーバー" : "フィーバー", "リーチ"];
/** 宣言の 1 行の字：「あなた フィーバーリーチ」 */
export const reachText = (r: FeverReach, names: readonly string[]): string => `${names[r.seat] ?? `席${r.seat}`} ${reachParts(r).join("")}`;

/** 宣言と和了を、起きた順に並べる */
export function inOrder<R, H>(reaches: readonly FeverReach[], horas: readonly FeverHora[], reach: (r: FeverReach) => R, hora: (h: FeverHora, i: number) => H): (R | H)[] {
  const at = (k: number) => reaches.filter((r) => r.after === k).map(reach);
  return [...horas.flatMap((h, i) => [...at(i), hora(h, i)]), ...at(horas.length)];
}

/** 和了の 1 行の字：「あなた ツモ 18 点」「AI ロン 24 点（← あなた）」 */
export function noticeText(h: FeverHora, names: readonly string[]): string {
  const who = names[h.actor] ?? `席${h.actor}`;
  return isTsumo(h) ? `${who} ツモ ${h.points} 点` : `${who} ロン ${h.points} 点（← ${names[h.target] ?? `席${h.target}`}）`;
}

/**
 * han_linear の点の字：「3 翻 × 2 点 ＋ ヒット 2 × 2 点 ＝ 10 点」。ツモは「… × 1 点 ＋ ヒット 2 × 2 点、2 人から ＝ 14 点」。
 * アリスのない和了・ヒットの数が牌譜にない和了はヒットの項を出さない（ヒットの数が分からないときは「ヒット —」）。fu_han のルールでは null（今の結果の窓のまま）
 */
export function hanLinearText(h: FeverHora, sc: FeverScoring): string | null {
  if (!sc.hanLinear) return null;
  const tsumo = isTsumo(h);
  const perHan = tsumo ? sc.tsumoEachPerHan : sc.ronPerHan;
  const perHit = tsumo ? sc.tsumoEachPerHit : sc.ronPerHit;
  let s = `${h.han} 翻 × ${perHan} 点`;
  if (h.alice) s += h.alice.hits === null ? " ＋ ヒット —" : ` ＋ ヒット ${h.alice.hits} × ${perHit} 点`;
  if (tsumo) s += `、${payers(h)} 人から`;
  return `${s} ＝ ${h.points} 点`;
}

/** 役の並び（「立直（1 翻）・赤 7（2 翻）」。役の名前に数字が入るので翻はかっこに）。名前の表は共通の部品（@mj/render-2d の YAKU_JA） */
export function yakuText(h: FeverHora): string {
  return h.yaku.map((y) => `${YAKU_JA[y.id] ?? y.id}${y.han !== undefined ? `（${y.han} 翻）` : ""}`).join("・");
}

/** 和了の頭：「あなた ツモ」「AI ロン（← あなた）」 */
export function horaHead(h: FeverHora, names: readonly string[]): string {
  const who = names[h.actor] ?? `席${h.actor}`;
  return isTsumo(h) ? `${who} ツモ` : `${who} ロン（← ${names[h.target] ?? `席${h.target}`}）`;
}

/** アリスの判定の種類の名前（rules.rs の AliceMode） */
export const ALICE_MODE_JA: Record<string, string> = {
  alice_alice: "アリス",
  tulip_alice: "チューリップ（転落はアリス）",
  tulip_tulip: "チューリップ",
};

/** アリスの並びの見出し：「アリス：ヒット 3」 */
export function aliceTitle(h: FeverHora): string | null {
  if (!h.alice) return null;
  const mode = h.alice.mode ? (ALICE_MODE_JA[h.alice.mode] ?? h.alice.mode) : "アリス";
  if (h.alice.steps.length === 0) return `${mode}：めくれる牌なし`;
  return `${mode}：ヒット ${h.alice.hits ?? "—"}`;
}

/** めくった 1 枚の下の字：「+2」「+0」、転落のときは「転落」を足す。1 枚ごとの欄がなければ空 */
export function aliceStepText(hits: number | null, fall: boolean | null): string {
  if (hits === null && fall === null) return "";
  return [hits === null ? "" : `+${hits}`, fall ? "転落" : ""].filter(Boolean).join(" ");
}

/** まとめの結果の窓の 1 行 */
export interface SummaryRow {
  kind: "reach" | "hora" | "draw" | "rake" | "score";
  seat: number;
  text: string;
}

/** 流局の理由の名前。流し役満（`draws.nagashi_value = "yakuman"`）は共通の表にまだないので、ここで足す */
const REASON: Record<string, string> = { nagashi_yakuman: "流し役満", ...REASON_JA };

/** 流局（牌譜の ryukyoku のうち、まとめに出す欄） */
export interface DrawInfo {
  reason: string;
  tenpai: readonly boolean[];
  deltas: readonly number[];
}

/** 点の字：負の符号は、増減の字と同じ「−」にそろえる */
const num = (x: number): string => (x < 0 ? `−${-x}` : `${x}`);

/** 流局の 1 行：「荒牌流局　テンパイ：あなた　あなた +10・AI −5・RuleBot −5」（点は牌譜の deltas のまま。動かなければ出さない） */
export function drawText(d: DrawInfo, names: readonly string[]): string {
  const name = (s: number) => names[s] ?? `席${s}`;
  const tenpai = d.tenpai.flatMap((t, s) => (t ? [name(s)] : []));
  const moved = d.deltas.some((x) => x !== 0) ? d.deltas.map((x, s) => `${name(s)} ${x > 0 ? "+" : x < 0 ? "−" : "±"}${Math.abs(x)}`).join("・") : "";
  return [REASON[d.reason] ?? d.reason, `テンパイ：${tenpai.join("・") || "なし"}`, moved].filter(Boolean).join("　");
}

/**
 * 局の終わりのまとめ：「フィーバーリーチ」の宣言と和了の一覧（起きた順に）・レーキ（席ごと）・席ごとの点の移り（局の始まり → 終わり。差は見せるための引き算だけ）。
 * startScores・endScores は牌譜の kyoku_start・kyoku_end の点のまま
 */
export function summaryRows(t: FeverTable, names: readonly string[], sc: FeverScoring, startScores: readonly number[], endScores: readonly number[], draw: DrawInfo | null = null, reaches: readonly FeverReach[] = []): SummaryRow[] {
  const win = (h: FeverHora, i: number): SummaryRow => {
    const how = hanLinearText(h, sc) ?? `${h.points} 点`;
    const yaku = yakuText(h);
    return { kind: "hora", seat: h.actor, text: `${i + 1}. ${horaHead(h, names)}　${yaku ? `${yaku}　` : ""}${how}` };
  };
  const rows = inOrder<SummaryRow, SummaryRow>(reaches, t.horas, (r) => ({ kind: "reach", seat: r.seat, text: reachText(r, names) }), win);
  if (draw) rows.push({ kind: "draw", seat: -1, text: drawText(draw, names) });
  (t.rake ?? []).forEach((r, s) => {
    if (r !== 0) rows.push({ kind: "rake", seat: s, text: `レーキ ${names[s] ?? `席${s}`} −${r} 点` });
  });
  endScores.forEach((e, s) => {
    const b = startScores[s];
    if (b === undefined) return;
    const d = e - b;
    rows.push({ kind: "score", seat: s, text: `${names[s] ?? `席${s}`} ${num(b)} → ${num(e)}（${d > 0 ? "+" : d < 0 ? "−" : "±"}${Math.abs(d)}）` });
  });
  return rows;
}
