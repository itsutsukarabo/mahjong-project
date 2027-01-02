// 推奨の端末と 2D／3D の切り替え（第三段階の S8。オーナー 2027-01-02 18:25 の答え b：GPU の名前の表で決める。測らない）。
// - 名前の表（RECOMMENDED_GPUS）にある GPU（WebGL の UNMASKED_RENDERER で見分ける）：3D で開く
// - 表にない GPU・型を見分けられない物：2D で開き、VIEW_NOTICE を 1 行出す
// - 利用者が自分で 2D／3D を選んだ時：その選びを覚え、次からもそのまま開く（いつでも戻せる）
// - 表は初めは空（どの端末も 2D で開き、選べば 3D）。オーナーが手元の端末で測った後（1/5 以降）に足す。推測で先に埋めない
// - 測りの頁（bench3d.html）の 1 行の文は benchLine で作る（表を決めるための物）
// WebGL の文脈を読む所（gpuName）のほかは、DOM も WebGL も使わない（vitest で確かめる）

export type View = "2d" | "3d";

/**
 * 3D で開く GPU の名前の表。UNMASKED_RENDERER の文字列に、この中の 1 つが（大文字・小文字を問わず）含まれれば表にあるとする。
 * 初めは空（オーナー 2027-01-02 18:25）。足すのはオーナーが bench3d.html で測った後
 */
export const RECOMMENDED_GPUS: readonly string[] = [];

/** 表にない時に出す 1 行（オーナー 2027-01-02 18:25 の文のまま） */
export const VIEW_NOTICE = "この端末は 3D の推奨の表にありません。2D で開きました（設定で 3D に切り替えられます）";

/** 利用者の選びを覚える所の名前（localStorage） */
export const VIEW_KEY = "mj.view3d.choice";

export interface ViewDecision {
  mode: View;
  /** 出す 1 行（出さない時は null） */
  notice: string | null;
  /** 決めた訳：chosen 利用者が選んだ・listed 表にある・unlisted 表にない・unknown 型を見分けられない */
  why: "chosen" | "listed" | "unlisted" | "unknown";
}

/** GPU の名前が表にあるか（名前が分からなければ false） */
export function gpuListed(gpu: string | null, table: readonly string[] = RECOMMENDED_GPUS): boolean {
  if (!gpu) return false;
  const g = gpu.toLowerCase();
  return table.some((t) => t.trim() !== "" && g.includes(t.trim().toLowerCase()));
}

/** 開く形を決める。利用者の選びがあればそれが先、なければ名前の表 */
export function decideView(o: { chosen: View | null; gpu: string | null; table?: readonly string[] }): ViewDecision {
  if (o.chosen) return { mode: o.chosen, notice: null, why: "chosen" };
  if (gpuListed(o.gpu, o.table)) return { mode: "3d", notice: null, why: "listed" };
  return { mode: "2d", notice: VIEW_NOTICE, why: o.gpu ? "unlisted" : "unknown" };
}

/** 覚えた選び（なければ・読めなければ null） */
export function rememberedView(store: Pick<Storage, "getItem"> | null | undefined): View | null {
  try {
    const v = store?.getItem(VIEW_KEY);
    return v === "2d" || v === "3d" ? v : null;
  } catch {
    return null;
  }
}

/** 利用者の選びを覚える（null で忘れる＝表で決める形に戻す）。書けなければ何もしない */
export function rememberView(store: Pick<Storage, "setItem" | "removeItem"> | null | undefined, v: View | null): void {
  try {
    if (v) store?.setItem(VIEW_KEY, v);
    else store?.removeItem(VIEW_KEY);
  } catch {
    // 書けない所（非公開の窓など）では覚えない
  }
}

/** WebGL の文脈から GPU の名前（UNMASKED_RENDERER）。見分けられなければ null */
/** gpuName が使う WebGL の文脈の所だけ（テストで作れる形） */
export interface GpuProbe {
  getExtension(name: string): unknown;
  getParameter(p: number): unknown;
}

export function gpuName(gl: GpuProbe | null | undefined): string | null {
  if (!gl) return null;
  try {
    const ext = gl.getExtension("WEBGL_debug_renderer_info") as { UNMASKED_RENDERER_WEBGL: number } | null | undefined;
    if (!ext) return null;
    const v = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
    return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
  } catch {
    return null;
  }
}

/** 新しい canvas で WebGL の文脈を作り、GPU の名前を読む（作れなければ null） */
export function detectGpu(doc: Document = document): string | null {
  try {
    const c = doc.createElement("canvas");
    return gpuName(c.getContext("webgl2") ?? c.getContext("webgl"));
  } catch {
    return null;
  }
}

export interface BenchResult {
  frames: number;
  medianMs: number;
  p95Ms: number;
  /** 落ちたコマ：1 コマの時間が中央の 1.5 倍を越えた数 */
  dropped: number;
}

/** 1 コマの時間（ms）の列から中央・95% 点・落ちたコマ */
export function benchSummary(intervals: readonly number[]): BenchResult {
  const s = [...intervals].filter((x) => Number.isFinite(x) && x >= 0).sort((a, b) => a - b);
  if (s.length === 0) return { frames: 0, medianMs: 0, p95Ms: 0, dropped: 0 };
  const at = (q: number) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))]!;
  const median = s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
  return { frames: s.length, medianMs: median, p95Ms: at(0.95), dropped: s.filter((x) => x > median * 1.5).length };
}

/** 測りの頁の 1 行（GPU の名前・画面の大きさ・秒数と、benchSummary の数） */
export function benchLine(r: BenchResult, o: { gpu: string | null; screen: { w: number; h: number; dpr: number }; seconds: number }): string {
  const f = (x: number) => x.toFixed(2);
  return `bench3d v1 | gpu=${o.gpu ?? "unknown"} | screen=${o.screen.w}x${o.screen.h}@${o.screen.dpr} | seconds=${o.seconds} | frames=${r.frames} | median_ms=${f(r.medianMs)} | p95_ms=${f(r.p95Ms)} | dropped=${r.dropped}`;
}
