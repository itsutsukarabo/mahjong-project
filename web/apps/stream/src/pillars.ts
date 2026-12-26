// 柱の形の評価（CURRICULUM_V2 §17.8。新③ から、フィーバーの② も）を右の欄に出す（STREAM_UI §3.4、オーナー 2026-12-23）。
// - 「最新の評価」：柱 1（採用の比べ）の最新の行。最新と前の採用の差と 95% の区間、採用した／採用しなかった（続けて n 回目）／採用しなかった・u○ に戻す
// - 「伸びの見張り」のページ：柱 2 の、過去の自分の平均との差・RuleBot との差（評価ごとの推移）と、直近の点の傾き（まだ伸びている／伸びが止まった）
// - 学習の出来事：採用した・採用しなかった（柱 1 の行）、伸びが止まって段を終えた（柱 2 の slope.stop）。後戻りは events.jsonl の rollback（main.ts）
// 値は記録のまま（画面で数えない）。行に欄がないときは pillars/meta.json の値、それもなければその言葉を出さない。
// 言葉は「報酬」「過去の自分」「RuleBot」だけにして、ルールの名前は出さない（フィーバーの② でも同じ作り）
import type { DiffCi, Pillar1Row, Pillar2Row, PillarMeta } from "../shared/protocol";
import { diffCell, spark } from "./behavior";

/** 差の数字（小数 3 桁、符号つき） */
export const f3s = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(3)}`;
/** 95% の区間（括弧の中で折り返さない） */
const ci = (c: [number, number] | null) => (c ? `<span class="nw">［${f3s(c[0])}, ${f3s(c[1])}］</span>` : "");

/** 比べた量の名前：報酬の量（reward・reward_1b・fever_reward など）は「報酬」、知らないものは記録の名前のまま */
export function metricLabel(m: string | null): string {
  if (!m || /reward/.test(m)) return "報酬";
  return m;
}

/**
 * fever_score（レーキの後の点の差 ÷ score_scale、CURRICULUM_V2 §17.8.19。フィーバーの② は 20、フィーバーの① は 10000）は、
 * 書いてある値に config.json の reward.score_scale を掛けるだけにして「点」で出す（2026-12-26 オーナー：b。実験ごとに score_scale が違っても同じ「点」で並ぶ。画面で数えない）。
 * 掛ける数（読めない・fever_score でないときは null：記録のまま出し、サーバーが知らせる）
 */
export function scoreScaleOf(metric: string | null, meta: PillarMeta | null): number | null {
  return metric === "fever_score" ? (meta?.scoreScale ?? null) : null;
}
/** 点の数字（小数 2 桁、符号つき） */
const f2s = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(2)}`;
/** 差の数字：点で出すとき（k が数）は「+1.03 点」、ほかは小数 3 桁 */
const fmt = (v: number, k: number | null) => (k !== null ? `${f2s(v * k)} 点` : f3s(v));
const ciK = (c: [number, number] | null, k: number | null) => (!c ? "" : k === null ? ci(c) : `<span class="nw">［${f2s(c[0] * k)}, ${f2s(c[1] * k)}］</span>`);

const MODE_SHORT: Record<string, string> = { greedy: "最大確率", sample: "抽選" };

/** 「最新の評価」の欄（柱 1 の最新の行）。name は打ち手の名前の見せ方（u0000075 → u75）、when は時刻の字 */
export function pillar1Html(r: Pillar1Row, meta: PillarMeta | null, name: (s: string) => string, when: string): string {
  const parts = ["採用の比べ", r.mode ? (MODE_SHORT[r.mode] ?? r.mode) : null, r.walls !== null ? `${r.walls.toLocaleString("ja-JP")} 牌山` : null].filter((x) => x);
  const head = `<div class="ehead"><b>最新の評価（${parts.join("・")}）</b><span>${when}</span></div>`;
  const who = r.candidate ? name(r.candidate) : `u${r.update}`;
  const vs = r.adoptedBefore ? `${who} と前の採用 ${name(r.adoptedBefore)} の` : `${who} の`;
  const k = scoreScaleOf(r.metric, meta);
  const val = `${k !== null ? "点" : metricLabel(r.metric)}の差 <b>${r.diff !== null ? fmt(r.diff, k) : "—"}</b>${ciK(r.ci95, k)}`;
  const line = `${vs}${val} → <b>${verdict1(r, meta)}</b>`;
  return `${head}<div class="best" data-part="pillar1">${line}</div>`;
}

/** 柱 1 の判定の言い方 */
export function verdict1(r: Pillar1Row, meta: PillarMeta | null): string {
  if (r.adopted === true) return "採用した";
  if (r.adopted !== false) return "—";
  if (r.rollbackTo !== null) return `採用しなかった・u${r.rollbackTo} に戻す`;
  const p3 = r.p3After ?? meta?.p3After ?? null;
  const streak = r.weakStreak !== null ? `続けて ${r.weakStreak} 回目` : "";
  const rule = p3 !== null ? `${p3} 回続くと後戻り` : "";
  const note = [streak, rule].filter((x) => x).join("。");
  return `採用しなかった${note ? `（${note}）` : ""}`;
}

const diffOf = (d: DiffCi | null) => d?.diff ?? null;

/** 「伸びの見張り」のページ（柱 2）。rows は時間の順 */
export function growthHtml(rows: Pillar2Row[], meta: PillarMeta | null, sparkW: number): string {
  if (rows.length === 0) return `<div class="bh-head" data-part="growth"><b>伸びの見張り</b><span>まだありません（評価のたびに出ます）</span></div>`;
  const last = rows[rows.length - 1]!;
  const prev = rows.length > 1 ? rows[rows.length - 2]! : null;
  const sh = 14;
  const out: string[] = [`<div class="bh-head" data-part="growth"><b>伸びの見張り</b><span>評価のたびに測る・更新 ${last.update}</span></div><div class="bh-grid">`];
  out.push(`<span class="bh-h"></span><span class="bh-h">今</span><span class="bh-h">前回から</span><span class="bh-h">推移</span>`);
  const n = last.selfAvg?.opponents.length ?? 0;
  const lines: { key: string; label: string; get: (r: Pillar2Row) => DiffCi | null }[] = [
    { key: "growth_self", label: `過去の自分${n > 0 ? ` ${n} つ` : ""}の平均との差`, get: (r) => r.selfAvg },
    { key: "growth_rulebot", label: "RuleBot との差", get: (r) => r.rulebot },
  ];
  const k = scoreScaleOf(last.metric, meta);
  const sc = (v: number | null) => (v !== null && k !== null ? v * k : v);
  for (const m of lines) {
    const v = diffOf(m.get(last));
    out.push(
      `<span class="bh-l" data-metric="${m.key}">${m.label}</span><span class="bh-v">${v !== null ? fmt(v, k) : "—"}</span>${diffCell(sc(v), prev ? sc(diffOf(m.get(prev))) : null, "up", k !== null ? "points" : "raw")}<span class="bh-s">${spark(rows.slice(-12).map((r) => diffOf(m.get(r))), sparkW, sh)}</span>`,
    );
    const c = m.get(last)?.ci95 ?? null;
    out.push(`<span class="bh-sub" data-metric="${m.key}_sub">${c ? `95% の区間${ciK(c, k)}` : ""}</span>`);
  }
  out.push(`<span class="bh-sub bh-wrap" data-part="growth-slope">${slopeText(last, rows.length, meta)}</span>`);
  out.push("</div>");
  return out.join("");
}

/** 傾きの行：点がそろった後は傾きと区間と「まだ伸びている／伸びが止まった」、そろう前は「傾きは N 点そろってから（今 n 点）」 */
export function slopeText(last: Pillar2Row, count: number, meta: PillarMeta | null): string {
  const s = last.slope;
  if (!s) return meta?.points ? `傾きは ${meta.points} 点そろってから（今 ${count} 点）` : `傾きは点がそろってから（今 ${count} 点）`;
  const span = s.span ?? meta?.span ?? null;
  const eps = s.eps ?? meta?.eps ?? null;
  const sk = scoreScaleOf(last.metric, meta);
  const k = s.points.length > 0 ? `直近 ${s.points.length} 点の傾き` : "傾き";
  return `${k} <b>${s.slope !== null ? fmt(s.slope, sk) : "—"}</b>${span !== null ? `（${span} 更新あたり）` : ""}${ciK(s.ci95, sk)}${eps !== null ? `・ε ${sk !== null ? `${(eps * sk).toFixed(2)} 点` : eps}` : ""} → <b>${s.stop ? "伸びが止まった" : "まだ伸びている"}</b>`;
}

/** 柱の出来事（採用した・採用しなかった・伸びが止まって段を終えた）。後戻りは events.jsonl から（main.ts の EVENT_JA） */
export function pillarHappenings(p1: Iterable<Pillar1Row>, p2: Iterable<Pillar2Row>, name: (s: string) => string): { time: number; text: string }[] {
  const out: { time: number; text: string }[] = [];
  for (const r of p1) {
    if (r.time === null || r.adopted === null) continue;
    const who = r.candidate ? name(r.candidate) : `u${r.update}`;
    out.push({ time: r.time, text: r.adopted ? `採用した（${who}）` : `採用しなかった（${who}）` });
  }
  for (const r of p2) if (r.slope?.stop && r.time !== null) out.push({ time: r.time, text: `伸びが止まって段を終えた（u${r.update}）` });
  return out;
}
