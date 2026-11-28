// 小さな折れ線のグラフ（SVG）。配信の画面なので、ホバーはなし（OBS に取り込んで見るだけ）。
// 色の役割：系列の色（青・橙、dataviz の暗い面用の検査済みの色）、基準線は灰色の破線、文字は文字の色だけ。

export interface Series {
  name: string;
  color: string;
  points: [number, number][];
  /** 点で打つ（評価の結果など、まばらな値） */
  dots?: boolean;
}

export interface ChartOptions {
  width: number;
  height: number;
  series: Series[];
  /** 基準線（RuleBot など） */
  baseline?: { value: number; label: string } | null;
  format: (v: number) => string;
  /** y の範囲に必ず含める値 */
  include?: number[];
}

export const COLORS = { line: "#3987e5", second: "#d95926", baseline: "#8f8e88", grid: "#3a3a37", text: "#f0efec", muted: "#c3c2b7" };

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

export function lineChart(o: ChartOptions): string {
  const { width: w, height: h } = o;
  const fs = Math.max(10, Math.round(h * 0.13));
  const padL = 4;
  const padR = Math.round(fs * 5.2);
  const padT = Math.round(fs * 0.7);
  const padB = Math.round(fs * 0.5);
  const all = o.series.flatMap((s) => s.points);
  if (all.length === 0) return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><text x="${w / 2}" y="${h / 2}" fill="${COLORS.muted}" font-size="${fs}" text-anchor="middle" dominant-baseline="middle">データを待っています</text></svg>`;
  const xs = all.map((p) => p[0]);
  const ys = [...all.map((p) => p[1]), ...(o.baseline ? [o.baseline.value] : []), ...(o.include ?? [])];
  let x0 = Math.min(...xs);
  let x1 = Math.max(...xs);
  if (x1 === x0) x1 = x0 + 1;
  let y0 = Math.min(...ys);
  let y1 = Math.max(...ys);
  const pad = (y1 - y0) * 0.12 || Math.abs(y1) * 0.1 || 1;
  y0 -= pad;
  y1 += pad;
  const X = (x: number) => padL + ((x - x0) / (x1 - x0)) * (w - padL - padR);
  const Y = (y: number) => padT + (1 - (y - y0) / (y1 - y0)) * (h - padT - padB);
  const parts: string[] = [];
  // 目盛りは上下の2本だけ（薄く）
  for (const v of [y1 - pad, y0 + pad]) {
    parts.push(`<line x1="${padL}" x2="${w - padR}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" stroke="${COLORS.grid}" stroke-width="1"/>`);
  }
  if (o.baseline) {
    const y = Y(o.baseline.value).toFixed(1);
    parts.push(`<line x1="${padL}" x2="${w - padR}" y1="${y}" y2="${y}" stroke="${COLORS.baseline}" stroke-width="2" stroke-dasharray="6 5"/>`);
  }
  const labels: { y: number; text: string; color: string }[] = [];
  for (const s of o.series) {
    if (s.points.length === 0) continue;
    if (s.dots) {
      for (const [x, y] of s.points) parts.push(`<circle cx="${X(x).toFixed(1)}" cy="${Y(y).toFixed(1)}" r="4" fill="${s.color}" stroke="#1a1a19" stroke-width="2"/>`);
    } else {
      const d = s.points.map(([x, y], i) => `${i ? "L" : "M"}${X(x).toFixed(1)} ${Y(y).toFixed(1)}`).join("");
      parts.push(`<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`);
    }
    if (s.dots) continue;
    const last = s.points[s.points.length - 1]!;
    labels.push({ y: Y(last[1]), text: o.format(last[1]), color: COLORS.text });
  }
  if (o.baseline) labels.push({ y: Y(o.baseline.value), text: o.baseline.label, color: COLORS.muted });
  // 右端のラベル（重ならないように少しずらす）
  labels.sort((a, b) => a.y - b.y);
  for (let i = 1; i < labels.length; i++) labels[i]!.y = Math.max(labels[i]!.y, labels[i - 1]!.y + fs * 1.05);
  for (const l of labels) {
    const y = Math.min(h - 2, Math.max(fs * 0.8, l.y));
    parts.push(`<text x="${w - padR + 6}" y="${y.toFixed(1)}" fill="${l.color}" font-size="${fs}" dominant-baseline="middle" font-variant-numeric="tabular-nums">${esc(l.text)}</text>`);
  }
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img">${parts.join("")}</svg>`;
}
