// 小さな折れ線のグラフ（SVG）。配信の画面なので、ホバーはなし（OBS に取り込んで見るだけ）。
// 横軸は学習の経過時間（時間）、縦軸は値。どちらにも目盛りを付ける。表示の範囲（直近 N 時間／全期間）は呼ぶ側が決め、
// 縦の範囲はその範囲の中の値だけで決める（序盤の急な変化に引っ張られて、後が平らに見えないように）。
// 色の役割：系列の色（青・橙、dataviz の暗い面用の検査済みの色）、基準線は灰色の破線、文字は文字の色だけ。
// 線の右端の値のラベルは重ならないように並べ直す（テストで確かめる）

export interface Series {
  name: string;
  color: string;
  points: [number, number][];
  /** 点で打つ（評価の結果など、まばらな値） */
  dots?: boolean;
  /** 右端に値のラベルを出す */
  label?: boolean;
}

export interface ChartOptions {
  width: number;
  height: number;
  /** 字の大きさの下限（px。固定レイアウト。なければ今の大きさ） */
  minFont?: number;
  series: Series[];
  /** 横の範囲（経過時間）。この外の点は描かない */
  x0: number;
  x1: number;
  /** 基準線（ルールベースのボットなど）。値の範囲から大きく外れるときは線を引かず、端に矢印のラベルを出す */
  baseline?: { value: number; label: string } | null;
  format: (v: number) => string;
  /** 縦の目盛りの書式（なければ format） */
  tick?: (v: number) => string;
  /** 縦の線の印（段の切り替えなど） */
  vmarks?: { x: number; label: string }[];
  /** 線の上の印（最良のモデルの更新など） */
  pmarks?: { x: number; y: number }[];
}

export const COLORS = { line: "#3987e5", second: "#d95926", baseline: "#8f8e88", grid: "#34342f", axis: "#5a5953", text: "#f0efec", muted: "#c3c2b7", mark: "#e6c229" };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/** 点の数を減らす（区間ごとの平均。線の形を保つ） */
export function downsample(points: [number, number][], max: number): [number, number][] {
  if (points.length <= max) return points;
  const out: [number, number][] = [];
  const step = points.length / max;
  for (let i = 0; i < max; i++) {
    const part = points.slice(Math.floor(i * step), Math.floor((i + 1) * step));
    if (part.length === 0) continue;
    out.push([part[part.length - 1]![0], part.reduce((a, p) => a + p[1], 0) / part.length]);
  }
  return out;
}

/** きりのよい目盛り（count 個前後、少なくとも 2 本） */
export function niceTicks(lo: number, hi: number, count: number): number[] {
  const span = hi - lo;
  if (!(span > 0)) return [lo];
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const steps = [0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10].map((k) => k * mag);
  const at = (step: number) => {
    const out: number[] = [];
    for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) out.push(Number((Math.round(v / step) * step).toPrecision(12)));
    return out;
  };
  // count に近い本数になる一番大きい刻み。2 本に届かなければ刻みを細かくする
  for (let i = steps.findIndex((s) => s >= raw); i >= 0; i--) {
    const t = at(steps[i]!);
    if (t.length >= 2) return t;
  }
  return at(steps[0]!);
}

/** 経過時間の目盛り（時間） */
/**
 * 経過時間の目盛り（時間）。描く幅（px）と文字の大きさから、目盛りの文字が重ならない一番細かい刻みを選ぶ
 * （幅が狭いとき＝1280×720 や OBS で幅を狭めたときは間引く）。目盛りは 5 本まで
 */
export function hourTicks(x0: number, x1: number, plotW = Number.POSITIVE_INFINITY, fs = 10): number[] {
  const span = x1 - x0;
  if (!(span > 0)) return [x0];
  const steps = [0.25, 0.5, 1, 2, 3, 6, 12, 24, 48, 96, 192];
  const labelW = (step: number) => Math.max(...[x0, x1, step].map((v) => hourLabel(Math.ceil(v / step) * step).length)) * fs * 0.9 * 0.62 + fs;
  const step = steps.find((s) => span / s <= 4.0001 && (plotW * s) / span >= labelW(s)) ?? steps[steps.length - 1]!;
  const out: number[] = [];
  for (let v = Math.ceil(x0 / step - 1e-9) * step; v <= x1 + 1e-9; v += step) out.push(Number(v.toPrecision(12)));
  if (out.length >= 2) return out;
  // 1 本しか入らないほど狭いときは両端（始まりと今）だけ（文字は内側に寄せる）。両端の文字も入らなければ今だけ
  const ends = [Number(x0.toFixed(2)), Number(x1.toFixed(2))];
  const endW = Math.max(...ends.map((v) => hourLabel(v).length)) * fs * 0.9 * 0.62 + fs;
  return plotW >= 2 * endW ? ends : [ends[1]!];
}

function hourLabel(h: number): string {
  return `${Number(h.toFixed(2))}h`;
}

/** ラベルを縦に重ならないよう並べる（上下の端の中に収める） */
export function spreadLabels(ys: number[], gap: number, top: number, bottom: number): number[] {
  const idx = ys.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y);
  const pos = idx.map((v) => Math.min(bottom, Math.max(top, v.y)));
  for (let k = 1; k < pos.length; k++) pos[k] = Math.max(pos[k]!, pos[k - 1]! + gap);
  const over = pos.length > 0 ? pos[pos.length - 1]! - bottom : 0;
  if (over > 0) for (let k = pos.length - 1; k >= 0; k--) pos[k] = k === pos.length - 1 ? bottom : Math.min(pos[k]!, pos[k + 1]! - gap);
  for (let k = 0; k < pos.length; k++) pos[k] = Math.max(top, pos[k]!);
  const out = new Array<number>(ys.length);
  idx.forEach((v, k) => (out[v.i] = pos[k]!));
  return out;
}

export function lineChart(o: ChartOptions): string {
  const { width: w, height: h } = o;
  const min = o.minFont ?? 0;
  const fs = Math.max(10, Math.round(h * 0.115), min);
  const small = Math.max(fs * 0.9, min); // 目盛り・印の字
  const tickFmt = o.tick ?? o.format;
  const visible = o.series.map((s) => ({ ...s, points: s.points.filter(([x]) => x >= o.x0 - 1e-9 && x <= o.x1 + 1e-9) }));
  const ys = visible.flatMap((s) => s.points.map((p) => p[1]));
  const svgOpen = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" data-x0="${o.x0.toFixed(3)}" data-x1="${o.x1.toFixed(3)}">`;
  if (ys.length === 0) {
    return `${svgOpen}<text x="${w / 2}" y="${h / 2}" fill="${COLORS.muted}" font-size="${fs}" text-anchor="middle" dominant-baseline="middle">この期間のデータはまだありません</text></svg>`;
  }
  let y0 = Math.min(...ys);
  let y1 = Math.max(...ys);
  if (y1 - y0 < 1e-9) {
    const d = Math.abs(y1) * 0.05 || 0.01;
    y0 -= d;
    y1 += d;
  }
  // 基準線：値の範囲の近く（範囲の幅の 1.5 倍以内）なら範囲に含めて線を引く。遠ければ端に矢印のラベルだけ
  let baseIn = false;
  if (o.baseline) {
    const span = y1 - y0;
    const b = o.baseline.value;
    if (b >= y0 - 1.5 * span && b <= y1 + 1.5 * span) {
      baseIn = true;
      y0 = Math.min(y0, b);
      y1 = Math.max(y1, b);
    }
  }
  const pad = (y1 - y0) * 0.1;
  y0 -= pad;
  y1 += pad;
  const yt = niceTicks(y0, y1, 3).filter((v) => v >= y0 && v <= y1);
  const padL = Math.round((small / 0.9) * 0.6 * Math.max(...yt.map((v) => tickFmt(v).length), 3)) + 6;
  // 右端のラベルの幅（全角は 1 字、半角は 0.6 字で見積もる）
  const textW = (t: string) => [...t].reduce((a, ch) => a + (ch.charCodeAt(0) > 0x2e7f ? 1 : 0.62), 0) * fs;
  const endTexts = [
    ...visible.filter((s) => !s.dots && s.label !== false && s.points.length > 0).map((s) => o.format(s.points[s.points.length - 1]![1])),
    ...(o.baseline ? [`↑${o.baseline.label}`] : []),
  ];
  const padR = Math.round(Math.max(fs * 3, ...endTexts.map(textW)) + 10 + fs * 0.7);
  const padT = Math.round(fs * 0.7);
  const padB = Math.round(fs * 1.5);
  const X = (x: number) => padL + ((x - o.x0) / (o.x1 - o.x0 || 1)) * (w - padL - padR);
  const Y = (y: number) => padT + (1 - (y - y0) / (y1 - y0)) * (h - padT - padB);
  const parts: string[] = [];
  // 字の下限で目盛りの字が大きくなった低いグラフでは、重なる目盛りの数を出さない（線は残す）
  const labelled = yt.filter((v, i) => min === 0 || (Math.abs(Y(yt[0]!) - Y(yt[1] ?? yt[0]!)) >= small * 0.85 ? true : i % 2 === 0));
  // 目盛り（縦：値、横：経過時間）
  for (const v of yt) {
    const y = Y(v).toFixed(1);
    parts.push(`<line x1="${padL}" x2="${w - padR}" y1="${y}" y2="${y}" stroke="${COLORS.grid}" stroke-width="1"/>`);
    if (labelled.includes(v)) parts.push(`<text x="${padL - 5}" y="${y}" fill="${COLORS.muted}" font-size="${small}" text-anchor="end" dominant-baseline="middle" font-variant-numeric="tabular-nums" data-tick="y">${esc(tickFmt(v))}</text>`);
  }
  parts.push(`<line x1="${padL}" x2="${w - padR}" y1="${h - padB}" y2="${h - padB}" stroke="${COLORS.axis}" stroke-width="1"/>`);
  const plotR = w - padR;
  for (const v of hourTicks(o.x0, o.x1, plotR - padL, fs)) {
    const xv = X(v);
    const x = xv.toFixed(1);
    // 両端の目盛りの文字は描く範囲の内側に寄せる（右の値のラベルの欄にはみ出さない）
    const anchor = xv > plotR - fs * 1.2 ? "end" : xv < padL + fs * 1.2 ? "start" : "middle";
    parts.push(`<line x1="${x}" x2="${x}" y1="${h - padB}" y2="${h - padB + 4}" stroke="${COLORS.axis}" stroke-width="1"/>`);
    parts.push(`<text x="${x}" y="${h - padB + fs * 0.95}" fill="${COLORS.muted}" font-size="${small}" text-anchor="${anchor}" dominant-baseline="middle" data-tick="x">${hourLabel(v)}</text>`);
  }
  for (const m of o.vmarks ?? []) {
    if (m.x < o.x0 || m.x > o.x1) continue;
    const x = X(m.x).toFixed(1);
    parts.push(`<line x1="${x}" x2="${x}" y1="${padT}" y2="${h - padB}" stroke="${COLORS.mark}" stroke-width="1.5" stroke-dasharray="3 3" data-mark="stage"/>`);
    parts.push(`<text x="${x}" y="${padT + fs * 0.5}" dx="4" fill="${COLORS.mark}" font-size="${small}" dominant-baseline="middle">${esc(m.label)}</text>`);
  }
  if (o.baseline && baseIn) {
    const y = Y(o.baseline.value).toFixed(1);
    parts.push(`<line x1="${padL}" x2="${w - padR}" y1="${y}" y2="${y}" stroke="${COLORS.baseline}" stroke-width="2" stroke-dasharray="6 5"/>`);
  }
  const labels: { y: number; text: string; color: string; base?: boolean }[] = [];
  for (const s of visible) {
    if (s.points.length === 0) continue;
    if (s.dots) {
      for (const [x, y] of s.points) parts.push(`<circle cx="${X(x).toFixed(1)}" cy="${Y(y).toFixed(1)}" r="4" fill="${s.color}" stroke="#1a1a19" stroke-width="2"/>`);
    } else {
      const d = s.points.map(([x, y], i) => `${i ? "L" : "M"}${X(x).toFixed(1)} ${Y(y).toFixed(1)}`).join("");
      parts.push(`<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`);
    }
    if (s.label !== false && !s.dots) {
      const last = s.points[s.points.length - 1]!;
      labels.push({ y: Y(last[1]), text: o.format(last[1]), color: COLORS.text });
    }
  }
  for (const m of o.pmarks ?? []) {
    if (m.x < o.x0 || m.x > o.x1) continue;
    const x = X(m.x);
    const y = Y(m.y);
    parts.push(`<path d="M${x.toFixed(1)} ${(y - 9).toFixed(1)} l6 9 h-12 z" fill="${COLORS.mark}" stroke="#1a1a19" stroke-width="1.5" data-mark="best"/>`);
  }
  if (o.baseline) {
    if (baseIn) labels.push({ y: Y(o.baseline.value), text: o.baseline.label, color: COLORS.muted, base: true });
    else {
      const above = o.baseline.value > y1;
      labels.push({ y: above ? padT : h - padB, text: `${above ? "↑" : "↓"}${o.baseline.label}`, color: COLORS.muted, base: true });
    }
  }
  // 文字の箱の高さは約 1.5 字（中心より少し上に寄る）：中心の間を 1.7 字あけ、上は 1 字・下は 0.8 字の内側に置く
  // 下は横軸の線まで（目盛りの文字の段に入れない）
  const pos = spreadLabels(labels.map((l) => l.y), fs * 1.7, fs, h - padB - fs * 0.2);
  labels.forEach((l, i) => {
    if (l.base) parts.push(`<line x1="${w - padR + 2}" x2="${w - padR + 2 + fs * 0.6}" y1="${pos[i]!.toFixed(1)}" y2="${pos[i]!.toFixed(1)}" stroke="${COLORS.baseline}" stroke-width="2" stroke-dasharray="3 2"/>`);
    parts.push(`<text x="${w - padR + (l.base ? 4 + fs * 0.7 : 6)}" y="${pos[i]!.toFixed(1)}" fill="${l.color}" font-size="${fs}" dominant-baseline="middle" font-variant-numeric="tabular-nums" data-label="end">${esc(l.text)}</text>`);
  });
  return `${svgOpen}${parts.join("")}</svg>`;
}
