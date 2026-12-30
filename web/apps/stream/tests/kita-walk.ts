// 四麻の北抜きの見本の牌譜を、画面で 1 手ずつ見る時の測りと決まり（オーナー 2026-12-30。配信の tests/yonma-kita.spec.ts と
// 牌譜の再生の web/apps/replay/tests/yonma-kita.spec.ts が使う）。牌譜は tests/logs/yonma-kita/（crates/mj-log/tests/f20_yonma_kita_logs.rs）。
// 決まり（REPLAY_UI §3.1・§7.5、2026-12-10 オーナー）：北抜きのある卓は、北を抜く前から北の置き場を取り、北を抜いても、
// 手牌の抜けた所より前の牌・今ある副露・ほかの席の牌は動かない。牌の大きさは天鳳四麻と同じ、牌は画面からはみ出さない（左・上・右・下。
// 下は 2026-12-31 から：前は見ていなかった）。
import type { Page } from "@playwright/test";

export const KITA_LOG = new URL("./logs/yonma-kita/tenhou-yonma-kita-9.mjlog.jsonl", import.meta.url);
/** 比べに使う天鳳四麻（北抜きなし）の牌譜 */
export const PLAIN_YONMA_LOG = new URL("./logs/tenhou-yonma/rulebot-hanchan-2.mjlog.jsonl", import.meta.url);
/** 写しを撮る時点：局 8 の 80 番目（席 2〔席 0 から見た上の席〕がポン・北抜き・暗槓・加槓、席 3 が北 2 枚を抜いた後） */
export const SHOT = { kyoku: 8, event: 80 };

type Rect = [number, number];
export type Seen = {
  kyoku: number;
  event: number;
  type: string;
  hands: string[][];
  kita: number[];
  /** 卓の北の置き場（抜いた北・取っておいた空き）の数。結果の窓の中は数えない */
  slots: number;
  /** 手牌（h:）・副露（m:）の牌の中心（px、0.5 に丸め。replay の layout-stable.spec.ts と同じ測り方） */
  rects: Record<string, Rect>;
  /** 席ごとの手牌の最初の牌の幅 */
  width: Record<number, number>;
  /** 画面の外にはみ出した牌（左・上・右・下。下にはみ出した牌は「キー（下）」） */
  over: string[];
};

/**
 * 測り方。bottom: false は下のはみ出しを見ない：REPLAY_UI §3.4 で対象外の形（スマホの横画面 844×390 など。縦画面の配置で縮めて描き、
 * 下の席の手牌が卓の下で切れる）だけに使う（オーナー 2026-12-31）。ほかの形では下も見る
 */
export type MeasureOptions = { bottom?: boolean };

/** 今描いている卓を測る（page.evaluate に渡す。卓の状態は牌譜の再生の __replay か配信の __stream から） */
export const measure = (opts: MeasureOptions = {}): Seen => {
  type V = { kyoku_idx: number; event_idx: number; event_type: string; seats: { hand: string[]; kita: string[] }[] };
  const w = window as unknown as { __replay?: { view(): V | null }; __stream?: { view(): V | null } };
  const view = (w.__replay ?? w.__stream)!.view()!;
  const outside = (e: Element) => !!e.closest("[data-part=result], [data-part=game-end]");
  const rects: Record<string, Rect> = {};
  const width: Record<number, number> = {};
  const over: string[] = [];
  for (const e of document.querySelectorAll<HTMLElement>("[data-key]")) {
    if (outside(e)) continue;
    const k = e.dataset.key!;
    const b = e.getBoundingClientRect();
    if (b.width === 0) continue;
    if (b.left < -0.5 || b.top < -0.5 || b.right > innerWidth + 0.5) over.push(k);
    else if (opts.bottom !== false && b.bottom > innerHeight + 0.5) over.push(`${k}（下）`);
    if (!/^[hm]:/.test(k) || k in rects) continue;
    rects[k] = [Math.round((b.left + b.width / 2) * 2) / 2, Math.round((b.top + b.height / 2) * 2) / 2];
    const m = /^h:(\d+):0$/.exec(k);
    if (m) width[Number(m[1])] = Math.round(b.width * 10) / 10;
  }
  return {
    kyoku: view.kyoku_idx,
    event: view.event_idx,
    type: view.event_type,
    hands: view.seats.map((s) => [...s.hand]),
    kita: view.seats.map((s) => s.kita.length),
    slots: [...document.querySelectorAll(".kita")].filter((e) => !outside(e)).length,
    rects,
    width,
    over,
  };
};

/**
 * 北抜きの前と後で動いた牌（抜いた席の、抜けた所から後ろの手牌は数えない）。1px までは動いていないとみなす（layout-stable.spec.ts の same と同じ。
 * 牌の場所の小数の丸めで、天鳳三麻の今の牌譜でも北抜きで 1px 動く牌がある）
 */
export const movedOnKita = (prev: Seen, cur: Seen): string[] => {
  const a = cur.kita.findIndex((n, i) => n > prev.kita[i]!);
  if (a < 0) return [`${cur.kyoku}:${cur.event}: no seat pulled a north`];
  const before = prev.hands[a]!;
  const after = cur.hands[a]!;
  let j = 0;
  while (j < after.length && before[j] === after[j]) j++;
  const out: string[] = [];
  for (const [k, r] of Object.entries(prev.rects)) {
    const m = /^h:(\d+):(\d+)$/.exec(k);
    if (m && Number(m[1]) === a && Number(m[2]) >= j) continue;
    const q = cur.rects[k];
    if (!q) continue;
    if (r.some((x, i) => Math.abs(x - q[i]!) > 1)) out.push(`${cur.kyoku}:${cur.event} seat ${a} pulled: ${k} ${r} → ${q}`);
  }
  return out;
};

/** 1 手ずつ見た結果を、決まりと突き合わせる。plain は天鳳四麻の牌譜の最初の時点（牌の幅を比べる） */
export const checkWalk = (seen: Seen[], plain: Seen) => {
  const noSlot = seen.filter((s) => s.hands.some((h) => h.length > 0) && s.slots !== 4).map((s) => `${s.kyoku}:${s.event} ${s.type} slots ${s.slots}`);
  const moved: string[] = [];
  let pulls = 0;
  for (let i = 1; i < seen.length; i++) {
    const [p, c] = [seen[i - 1]!, seen[i]!];
    if (c.type !== "kita" || p.kyoku !== c.kyoku) continue;
    pulls++;
    moved.push(...movedOnKita(p, c));
  }
  const widths: Record<number, number[]> = {};
  for (const s of seen) for (const [seat, w] of Object.entries(s.width)) (widths[Number(seat)] ??= []).includes(w) || widths[Number(seat)]!.push(w);
  const over = seen.filter((s) => s.over.length > 0).map((s) => `${s.kyoku}:${s.event} ${s.over.slice(0, 4).join(" ")}`);
  return { noSlot, moved, pulls, widths, plainWidths: plain.width, over };
};

/** 時点の列を 1 つずつ描いて測る。go は時点を描く */
export async function walk<T>(page: Page, at: T[], go: (page: Page, t: T) => Promise<void>, opts: MeasureOptions = {}): Promise<Seen[]> {
  const out: Seen[] = [];
  for (const t of at) {
    await go(page, t);
    out.push(await page.evaluate(measure, opts));
  }
  return out;
}

/** 牌譜の全部の時点（局の番号と行の番号。局の始まりから局の終わりまで） */
export const moments = (text: string) =>
  text
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { type: string; kyoku_idx?: number; event_idx: number })
    .filter((e) => e.kyoku_idx !== undefined && e.kyoku_idx >= 0 && e.type !== "game_end")
    .map((e) => ({ kyoku: e.kyoku_idx!, event: e.event_idx }));
