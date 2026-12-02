// 「打ち方の指標」のページ（STREAM_UI §3.5）：評価のたびに学習の側が書く behavior.jsonl（RL_TRAINING §14.1）の値を、
// 1指標1行で「今の値・前回の評価との差（▲▼）・推移の小さな線」にして並べる。値は書かれたものを並べるだけ（画面で数えない）。
import type { BehaviorRow } from "../shared/protocol";

/** 1つの指標：表の行の名前、値の取り出し、望ましい向き（up：上がると良い、down：下がると良い、null：向きを決めない） */
interface Metric {
  key: string;
  label: string;
  get: (r: BehaviorRow) => number | null;
  good: "up" | "down" | null;
}

export const METRICS: Metric[] = [
  { key: "riichi", label: "立直の確率", get: (r) => r.riichi.p, good: null },
  { key: "max_wait", label: "一番広い待ちを選ぶ", get: (r) => r.tenpaiMaxWait, good: "up" },
  { key: "pon_fixed", label: "ポン（役が確定する）", get: (r) => r.pon.yakuFixed, good: null },
  { key: "pon_unfixed", label: "ポン（役が確定しない）", get: (r) => r.pon.noYakuFixed, good: null },
  { key: "after_pon", label: "ポンの後に一番良い打牌", get: (r) => r.pon.afterPonBest, good: "up" },
  { key: "yakuless", label: "役のないポンが役なしで終わる", get: (r) => r.pon.yakulessEnd, good: "down" },
  { key: "not_genbutsu", label: "立直に現物があるのに危ない牌", get: (r) => r.defense.notGenbutsu, good: "down" },
  { key: "deal_in_riichi", label: "立直への放銃率", get: (r) => r.defense.dealInToRiichi, good: "down" },
];

const pct = (v: number | null) => (v === null ? "—" : `${(v * 100).toFixed(0)}%`);

/** 推移の小さな線（SVG）。点が 2 つ未満なら空 */
function spark(values: (number | null)[], w: number, h: number): string {
  const pts = values.map((v, i) => [i, v] as const).filter((p): p is readonly [number, number] => p[1] !== null);
  if (pts.length < 2) return `<svg width="${w}" height="${h}"></svg>`;
  const ys = pts.map((p) => p[1]);
  let lo = Math.min(...ys);
  let hi = Math.max(...ys);
  if (hi - lo < 0.02) {
    const m = (hi + lo) / 2;
    lo = m - 0.01;
    hi = m + 0.01;
  }
  const n = values.length - 1 || 1;
  const X = (i: number) => 2 + (i / n) * (w - 6);
  const Y = (v: number) => 2 + (1 - (v - lo) / (hi - lo)) * (h - 4);
  const d = pts.map(([i, v], k) => `${k ? "L" : "M"}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`).join("");
  const [li, lv] = pts[pts.length - 1]!;
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><path d="${d}" fill="none" stroke="#3987e5" stroke-width="1.6" stroke-linejoin="round"/><circle cx="${X(li).toFixed(1)}" cy="${Y(lv).toFixed(1)}" r="2.4" fill="#3987e5"/></svg>`;
}

/** 前回の評価との差（パーセントポイント）。望ましい向きなら良い色、逆なら悪い色。0.5pt 未満は「→」 */
function diffCell(now: number | null, prev: number | null, good: Metric["good"]): string {
  if (now === null || prev === null) return `<span class="bd bd-none">—</span>`;
  const d = (now - prev) * 100;
  if (Math.abs(d) < 0.5) return `<span class="bd bd-flat">→ ±0</span>`;
  const up = d > 0;
  const tone = good === null ? "bd-neutral" : (good === "up") === up ? "bd-good" : "bd-bad";
  return `<span class="bd ${tone}">${up ? "▲" : "▼"} ${up ? "+" : "−"}${Math.abs(d).toFixed(1)}pt</span>`;
}

/** ページを描く。rows は時間の順（実験をまたいでつないだもの）、title は見出しの右（何回目の評価か） */
export function renderBehavior(host: HTMLElement, rows: BehaviorRow[], title: string, sparkW: number): void {
  if (rows.length === 0) {
    host.innerHTML = `<div class="bh-head"><b>打ち方の指標</b><span>まだありません（評価のたびに出ます）</span></div>`;
    return;
  }
  const last = rows[rows.length - 1]!;
  const prev = rows.length > 1 ? rows[rows.length - 2]! : null;
  const sh = 14;
  const out: string[] = [`<div class="bh-head"><b>打ち方の指標</b><span>${title}</span></div><div class="bh-grid">`];
  out.push(`<span class="bh-h"></span><span class="bh-h">今</span><span class="bh-h">前回から</span><span class="bh-h">推移</span>`);
  for (const m of METRICS) {
    const v = m.get(last);
    out.push(
      `<span class="bh-l" data-metric="${m.key}">${m.label}</span><span class="bh-v">${pct(v)}</span>${diffCell(v, prev ? m.get(prev) : null, m.good)}<span class="bh-s">${spark(rows.slice(-12).map(m.get), sparkW, sh)}</span>`,
    );
    if (m.key === "riichi") {
      // 待ちの残り枚数別・役あり／なし別は、立直の行の下に小さく1行ずつ
      const w = last.riichi.byWait;
      out.push(`<span class="bh-sub" data-metric="riichi_wait">待ちの残り 0〜2 枚 ${pct(w["0-2"] ?? null)}・3〜4 枚 ${pct(w["3-4"] ?? null)}・5〜8 枚 ${pct(w["5-8"] ?? null)}・9 枚以上 ${pct(w["9+"] ?? null)}</span>`);
      out.push(`<span class="bh-sub" data-metric="riichi_yaku">ダマでも役がある ${pct(last.riichi.byDamaYaku.yes)}・役がない ${pct(last.riichi.byDamaYaku.no)}</span>`);
    }
  }
  out.push("</div>");
  host.innerHTML = out.join("");
}
