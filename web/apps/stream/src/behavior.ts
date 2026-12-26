// 「打ち方の指標」のページ（STREAM_UI §3.5）：評価のたびに学習の側が書く behavior.jsonl（RL_TRAINING §14.1）の値を、
// 1指標1行で「今の値・前回の評価との差（▲▼）・推移の小さな線」にして並べる。値は書かれたものを並べるだけ（画面で数えない）。
import type { BehaviorRow, FeverBehavior, FeverRow, Stage3Row } from "../shared/protocol";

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
/** 点（和了 1 回あたりの点・放銃 1 回あたりの失点、レーキの後）：小数 1 桁 */
const pts = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)}点`);

/**
 * フィーバーのルールの卓だけの指標（behavior.jsonl の fever の欄。オーナー 2026-12-26）。get が undefined を返すのは行にその欄がないとき（出さない）。
 * 立直の下に小さく出す 3 つ（riichi_by_dama_han・riichi_opp_riichi・riichi_fever_ready）は FEVER_RIICHI_SUBS
 */
interface FeverMetric {
  key: string;
  label: string;
  get: (f: FeverBehavior) => number | null | undefined;
  fmt: (v: number | null) => string;
  unit: "pt" | "raw" | "points";
  good: Metric["good"];
  sub?: (f: FeverBehavior) => string;
}
export const FEVER_METRICS: FeverMetric[] = [
  {
    key: "nuki",
    label: "抜ける時に抜く",
    get: (f) => (f.nuki ? f.nuki.all : undefined),
    fmt: pct,
    unit: "pt",
    good: null,
    sub: (f) => `1萬 ${pct(f.nuki!["1m"])}・フィ萬 ${pct(f.nuki!.Fm)}・バ萬 ${pct(f.nuki!.Bm)}・北 ${pct(f.nuki!.N)}`,
  },
  { key: "fever_rate", label: "フィーバーの発動率", get: (f) => f.feverRate, fmt: pct, unit: "pt", good: null },
  { key: "wins_per_fever_kyoku", label: "発動した局あたりの和了の回数", get: (f) => f.winsPerFeverKyoku, fmt: (v) => (v === null ? "—" : v.toFixed(2)), unit: "raw", good: null },
  { key: "hora_rate", label: "和了率", get: (f) => f.horaRate, fmt: pct, unit: "pt", good: "up" },
  { key: "deal_in_rate", label: "放銃率", get: (f) => f.dealInRate, fmt: pct, unit: "pt", good: "down" },
  { key: "points_per_hora", label: "和了 1 回あたりの点（レーキの後）", get: (f) => f.pointsPerHora, fmt: pts, unit: "points", good: "up" },
  { key: "loss_per_deal_in", label: "放銃 1 回あたりの失点（レーキの後）", get: (f) => f.lossPerDealIn, fmt: pts, unit: "points", good: "down" },
];
/** 立直の行の下に小さく 1 行ずつ（フィーバーの卓。行にその欄がなければ出さない） */
export const FEVER_RIICHI_SUBS: { key: string; text: (f: FeverBehavior) => string | null }[] = [
  { key: "riichi_by_dama_han", text: (f) => (f.byDamaHan ? `ダマで役なし ${pct(f.byDamaHan.noYaku)}・1 翻（昇格して 10 翻）${pct(f.byDamaHan.oneHan)}・2 翻以上 ${pct(f.byDamaHan.twoPlus)}` : null) },
  { key: "riichi_opp_riichi", text: (f) => (f.oppRiichi ? `相手の立直がある時 ${pct(f.oppRiichi.opp)}・ない時 ${pct(f.oppRiichi.none)}` : null) },
  { key: "riichi_fever_ready", text: (f) => (f.feverReady ? `フィーバーの条件がそろう手 ${pct(f.feverReady.ready)}・そろわない手 ${pct(f.feverReady.none)}` : null) },
];

/** 推移の小さな線（SVG）。点が 2 つ未満なら空 */
export function spark(values: (number | null)[], w: number, h: number): string {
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

/**
 * 前回の評価との差。望ましい向きなら良い色、逆なら悪い色。unit "pt"：割合の差（パーセントポイント、0.5pt 未満は「→」）、
 * "raw"：値の差（小数 3 桁、0.0005 未満は「→」）。表示のための引き算で、指標の計算ではない
 */
export function diffCell(now: number | null, prev: number | null, good: Metric["good"], unit: "pt" | "raw" | "points" = "pt"): string {
  if (now === null || prev === null) return `<span class="bd bd-none">—</span>`;
  const d = unit === "pt" ? (now - prev) * 100 : now - prev;
  // "points"：点の差（小数 1 桁、0.05 未満は「→」。フィーバーの和了 1 回あたりの点など、2026-12-26）
  if (Math.abs(d) < (unit === "pt" ? 0.5 : unit === "points" ? 0.05 : 0.0005)) return `<span class="bd bd-flat">→ ±0</span>`;
  const up = d > 0;
  const tone = good === null ? "bd-neutral" : (good === "up") === up ? "bd-good" : "bd-bad";
  const mag = unit === "pt" ? `${Math.abs(d).toFixed(1)}pt` : unit === "points" ? `${Math.abs(d).toFixed(1)}点` : Math.abs(d).toFixed(3);
  return `<span class="bd ${tone}">${up ? "▲" : "▼"} ${up ? "+" : "−"}${mag}</span>`;
}

/** ③ の見張り（stage3_watch.jsonl）の行：値は書かれたまま */
interface Stage3Metric {
  key: string;
  label: string;
  get: (r: Stage3Row) => number | null;
  fmt: (v: number | null) => string;
  unit: "pt" | "raw";
  good: Metric["good"];
  /** 古い記録でこの欄がない（「—」＝ その場面がなかった、と分けて「記録なし」と出す） */
  missing?: (r: Stage3Row) => boolean;
  /** 行の下に小さく出す補足（同じ行の値から） */
  sub: (r: Stage3Row) => string;
}
const f3 = (v: number | null) => (v === null ? "—" : v.toFixed(3));
export const STAGE3_METRICS: Stage3Metric[] = [
  {
    key: "s3_rank_brier",
    label: "着順の予測の外れ（Brier、小さいほど良い）",
    get: (r) => r.rank.brier,
    fmt: f3,
    unit: "raw",
    good: "down",
    sub: (r) => `点数の順位だけで当てると ${f3(r.rank.ruleBrier)}・正解率 ${pct(r.rank.accuracy)}（点数の順位だけ ${pct(r.rank.ruleAccuracy)}）${r.rank.version === null ? "" : `・予測の版 ${r.rank.version}`}`,
  },
  { key: "s3_kita_first", label: "親の第 1 ツモで北を抜く確率", get: (r) => r.kita.p, fmt: (v) => pct(v), unit: "pt", good: null, sub: (r) => `一番確率の高い手が北抜きの割合 ${pct(r.kita.argmax)}` },
  {
    // 大きく出すのはポンの割合（物差し honor_triplet_pon の share と同じ値。低いほど良い、LEARNING_SYSTEM §6.1）
    key: "s3_honor_triplet",
    label: "字牌の暗刻で 4 枚目が出たとき：ポン",
    get: (r) => r.honorTriplet?.pon ?? null,
    missing: (r) => !r.honorTriplet, // 古いサーバーのままなら欄ごと届かない
    fmt: (v) => pct(v),
    unit: "pt",
    good: "down",
    sub: ({ honorTriplet: t }) => (t ? `ポン ${pct(t.pon)}・大明槓 ${pct(t.daiminkan)}・見送り ${pct(t.pass)}（${t.n ?? "—"} 場面）` : "ポン・大明槓・見送りの内訳は、この評価の記録にありません"),
  },
];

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
  /** 待ちの残り枚数別・役あり／なし別は、立直の行の下に小さく1行ずつ */
  function subRiichi(): void {
    const w = last.riichi.byWait;
    if (shown("riichi_wait")) out.push(`<span class="bh-sub" data-metric="riichi_wait">待ちの残り 0〜2 枚 ${pct(w["0-2"] ?? null)}・3〜4 枚 ${pct(w["3-4"] ?? null)}・5〜8 枚 ${pct(w["5-8"] ?? null)}・9 枚以上 ${pct(w["9+"] ?? null)}</span>`);
    if (shown("riichi_yaku")) out.push(`<span class="bh-sub" data-metric="riichi_yaku">ダマでも役がある ${pct(last.riichi.byDamaYaku.yes)}・役がない ${pct(last.riichi.byDamaYaku.no)}</span>`);
    // フィーバーの卓だけ（行に fever の欄があるとき。天鳳・雀魂の行は前と同じ）
    if (last.fever) {
      for (const f of FEVER_RIICHI_SUBS) {
        const t = f.text(last.fever);
        if (t !== null && shown(f.key)) out.push(`<span class="bh-sub" data-metric="${f.key}">${t}</span>`);
      }
    }
  }
  // 出す指標（設定の behavior_metrics。最後の行の実験のルールの一覧のうち、その行に欄があるもの）。一覧がなければ全部（今まで）
  const shown = (k: string) => !last.show || last.show.includes(k);
  for (const m of METRICS) {
    if (!shown(m.key)) {
      // 立直の行を出さなくても、その下の 2 行は一覧にあれば出す
      if (m.key === "riichi") subRiichi();
      continue;
    }
    const v = m.get(last);
    out.push(
      `<span class="bh-l" data-metric="${m.key}">${m.label}</span><span class="bh-v">${pct(v)}</span>${diffCell(v, prev ? m.get(prev) : null, m.good)}<span class="bh-s">${spark(rows.slice(-12).map(m.get), sparkW, sh)}</span>`,
    );
    if (m.key === "riichi") subRiichi();
  }
  out.push("</div>");
  host.innerHTML = out.join("");
}

/** フィーバーの指標のページに出す行があるか（最後の行に、出す指標の欄が 1 つでもある） */
export function hasFeverPage(rows: FeverRow[]): boolean {
  const last = rows[rows.length - 1];
  return !!last && FEVER_METRICS.some((m) => m.get(last.fever) !== undefined && (!last.show || last.show.includes(m.key)));
}

/**
 * 「フィーバーの指標」のページ（2026-12-26 オーナー、案 A：打ち方の指標のページには 2560×1440 で入りきらないので、③ の見張りと同じ形の続きのページ）。
 * rows は fever の欄のある行を時間の順に（behavior.jsonl の fever の欄と、② の behavior_fever.jsonl の行。同じ更新なら behavior.jsonl の方）。
 * 立直の確率の分け方の 3 行は、打ち方の指標のページの立直の行の下（立直の値と一緒に見るため）
 */
export function renderFever(host: HTMLElement, rows: FeverRow[], title: string, sparkW: number): void {
  if (!hasFeverPage(rows)) {
    host.innerHTML = `<div class="bh-head" data-part="fever"><b>フィーバーの指標</b><span>まだありません（評価のたびに出ます）</span></div>`;
    return;
  }
  const last = rows[rows.length - 1]!;
  const prev = rows.length > 1 ? rows[rows.length - 2]! : null;
  const sh = 14;
  const shown = (k: string) => !last.show || last.show.includes(k);
  const out: string[] = [`<div class="bh-head" data-part="fever"><b>フィーバーの指標</b><span>${title}</span></div><div class="bh-grid">`];
  out.push(`<span class="bh-h"></span><span class="bh-h">今</span><span class="bh-h">前回から</span><span class="bh-h">推移</span>`);
  const fv = (r: FeverRow | null, m: FeverMetric): number | null => (r ? (m.get(r.fever) ?? null) : null);
  for (const m of FEVER_METRICS) {
    const v = m.get(last.fever);
    if (v === undefined || !shown(m.key)) continue;
    out.push(
      `<span class="bh-l" data-metric="${m.key}">${m.label}</span><span class="bh-v">${m.fmt(v)}</span>${diffCell(v, fv(prev, m), m.good, m.unit)}<span class="bh-s">${spark(rows.slice(-12).map((r) => fv(r, m)), sparkW, sh)}</span>`,
    );
    if (m.sub) out.push(`<span class="bh-sub" data-metric="${m.key}_sub">${m.sub(last.fever)}</span>`);
  }
  out.push("</div>");
  host.innerHTML = out.join("");
}

/**
 * 「③ の見張り」のページ（2026-12-10 オーナー：着順の予測の当たり・親の第 1 ツモの北抜き・字牌の暗刻で 4 枚目が出たときを評価ごとの推移で）。
 * 打ち方の指標のページには入りきらない（1920×1080・2560×1440 とも切れた）ので、同じ形（今・前回から・推移）の続きのページにする
 */
export function renderStage3(host: HTMLElement, s3: Stage3Row[], sparkW: number): void {
  if (s3.length === 0) {
    host.innerHTML = `<div class="bh-head"><b>③ の見張り</b><span>まだありません（評価のたびに出ます）</span></div>`;
    return;
  }
  const l3 = s3[s3.length - 1]!;
  const p3 = s3.length > 1 ? s3[s3.length - 2]! : null;
  const sh = 14;
  const out: string[] = [`<div class="bh-head" data-part="stage3"><b>③ の見張り</b><span>評価のたびに測る・更新 ${l3.update}</span></div><div class="bh-grid">`];
  out.push(`<span class="bh-h"></span><span class="bh-h">今</span><span class="bh-h">前回から</span><span class="bh-h">推移</span>`);
  for (const m of STAGE3_METRICS) {
    const v = m.get(l3);
    // 「記録なし」は差の列まで使う（値の列が広がって、ほかの行の名前が切れないように）
    const cells = m.missing?.(l3) ? `<span class="bh-v bh-missing">記録なし</span>` : `<span class="bh-v">${m.fmt(v)}</span>${diffCell(v, p3 ? m.get(p3) : null, m.good, m.unit)}`;
    out.push(
      `<span class="bh-l" data-metric="${m.key}">${m.label}</span>${cells}<span class="bh-s">${spark(s3.slice(-12).map(m.get), sparkW, sh)}</span>`,
    );
    out.push(`<span class="bh-sub" data-metric="${m.key}_sub">${m.sub(l3)}</span>`);
  }
  out.push("</div>");
  host.innerHTML = out.join("");
}
