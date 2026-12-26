// 予測の確認（REPLAY_UI §12、D-134）：注釈の predict（LOG_FORMAT §6.1）の予測と、エンジン（mj-wasm の predict_truth）が出した
// 本当の値を並べ、大きく違う所に印を付ける。ここでは値を並べて比べるだけで、シャンテン数・待ち・当たり牌・役・点数は計算しない（原則1）。
// 判断ポイントの対応付けは (kyoku_idx, event_idx, seat) のキーで行い、エンジンの値のキーと一致を確かめる（CLAUDE.md）。
import type { Annotation } from "@mj/log-types";

/** 牌の種類の並び（赤の区別なし。LOG_FORMAT §3） */
export const KINDS = [
  "1m", "2m", "3m", "4m", "5m", "6m", "7m", "8m", "9m",
  "1p", "2p", "3p", "4p", "5p", "6p", "7p", "8p", "9p",
  "1s", "2s", "3s", "4s", "5s", "6s", "7s", "8s", "9s",
  "E", "S", "W", "N", "P", "F", "C",
] as const;

export interface PredictCandidate {
  action: string;
  deal_in?: number;
  /**
   * 相手ごとの放銃の確率（LOG_FORMAT §6.1、D-151。予測の作りを直したモデル predict_v2 だけ）：判断した席から見た並び
   * （添え字 0 = 下家〔相対の席 1〕、1 = 相対の席 2 …）。deal_in はこれを 1 − Π(1 − p) で合わせたもの
   */
  deal_in_by?: number[];
  /**
   * 半荘の最後の着順の予測（LOG_FORMAT §6.1 の candidates[].rank.probs、③ の半荘の配信用の牌譜だけ）：判断した席から見た並びの席ごとに
   * [1 位, 2 位, …] の確率。値がない注釈では undefined
   */
  rank?: number[][];
  /** 期待の着順（candidates[].rank.expected：判断した席から見た並びの席ごと、1 始まり）。画面では計算しない */
  rank_expected?: number[];
  /**
   * 各相手との点差の変化の期待値（LOG_FORMAT §6.1 の gap：判断した席から見た相対の席 1〜人数−1 の順に、
   * 自分の点数の移動 − その相手の点数の移動。点、整数。正なら差が開く＝自分が得）
   */
  gap?: number[];
  /**
   * 局の後の V（③ の報酬の値）の見込み（value_outlook.expected）と、局の始まりの V からの変化（value_outlook.change）。
   * preset・expected_pt・change_pt（2026-12-11、LOG_FORMAT §6.1）：その席の報酬のプリセットと、その pt での想定ポイントの見込みと変化（割ってそろえる前の値）。
   * vs_chosen_pt（2026-12-12、学習のセッションが足す欄）：その候補の想定ポイント − 選んだ手の想定ポイント（選んだ手は 0）。
   * プリセットが見つからない行にはない
   */
  value_outlook?: ValueOutlook;
  winner?: number[];
  delta?: number[];
  delta_given_winner?: number[][];
}

export interface PredictRead {
  seat_rel: number;
  shanten?: number[];
  tenpai?: number;
  waits?: [string, number][];
  yaku?: [string, number][];
  hand?: [string, number][];
}

export interface Predict {
  winner?: number[];
  deal_in?: number;
  candidates?: PredictCandidate[];
  reads?: PredictRead[];
}

/** 予測の付いた注釈の1行（predict.candidates か predict.reads があるものだけ） */
export interface PredictEntry {
  game_id: string;
  kyoku_idx: number;
  event_idx: number;
  seat: number;
  decision: string;
  model: string | null;
  policy: Map<string, number>;
  /** 「フィーバー立直」になる立直の候補（注釈のまま） */
  fever_reaches?: Annotation["fever_reaches"];
  predict: Predict;
}

/** エンジンが出した本当の値（mj-wasm の truth.rs） */
export interface OpponentTruth {
  seat_rel: number;
  seat: number;
  shanten: number;
  tenpai: boolean;
  waits: string[];
  tenpai_yaku: string[] | null;
  hand: [string, number][];
  tiles: number;
}

export interface PointTruth {
  kyoku_idx: number;
  event_idx: number;
  seat: number;
  chosen: string;
  hidden: boolean;
  opponents: OpponentTruth[];
  unseen: [string, number][];
  unseen_total: number;
  wall: [string, number][];
  wall_total: number;
  deal_in: string[] | null;
}

export interface KyokuTruth {
  kyoku_idx: number;
  horas: { actor: number; target: number; yaku: string[] | null }[];
  ryukyoku: string | null;
  delta: number[] | null;
}

export interface PredictTruth {
  points: PointTruth[];
  kyokus: KyokuTruth[];
}

export const predictKey = (k: number, e: number, s: number): string => `${k}:${e}:${s}`;

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const numArr = (x: unknown): number[] | undefined => (Array.isArray(x) && x.every(isNum) ? x : undefined);
const pairs = (x: unknown): [string, number][] | undefined =>
  Array.isArray(x) && x.every((p) => Array.isArray(p) && typeof p[0] === "string" && isNum(p[1])) ? (x as [string, number][]) : undefined;

export interface ValueOutlook {
  /** ③ の行（単位 pt）だけ。単位が点の行（unit "points"）にはない */
  expected?: number;
  change?: number;
  /**
   * 単位の印（2026-12-25、フィーバーの②。学習の 30b4cd48）："points" なら expected_pt・change_pt・vs_chosen_pt は点（局の点の移動の見込み、レーキの後）で、
   * change_pt は「これからの見込み」（見込み − この局で今までに動いた点）。ない行（③）は pt で、change_pt は局の始まりとの差
   */
  unit?: "points";
  preset?: string;
  expected_pt?: number;
  change_pt?: number;
  /** 選んだ手との想定ポイントの差（2026-12-12。学習のセッションが足す。選んだ手は 0.0） */
  vs_chosen_pt?: number;
}

/**
 * value_outlook = {expected, change}（どちらも数。③ の pt の行）か、{unit: "points", expected_pt: 数}（フィーバーの② の点の行）でなければ undefined。
 * preset・expected_pt・change_pt・vs_chosen_pt は型が合うときだけ。点の行の value_points（選んだ行の確かめの欄）は読まない（画面に出さない）
 */
function valueOutlook(v: unknown): ValueOutlook | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const points = o.unit === "points";
  if (points ? !isNum(o.expected_pt) : typeof o.expected !== "number" || typeof o.change !== "number") return undefined;
  const out: ValueOutlook = points ? { unit: "points" } : { expected: o.expected as number, change: o.change as number };
  if (typeof o.preset === "string") out.preset = o.preset;
  if (typeof o.expected_pt === "number") out.expected_pt = o.expected_pt;
  if (typeof o.change_pt === "number") out.change_pt = o.change_pt;
  if (isNum(o.vs_chosen_pt)) out.vs_chosen_pt = o.vs_chosen_pt;
  return out;
}

function readCandidate(x: unknown): PredictCandidate | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  if (typeof o.action !== "string") return null;
  const dgw = Array.isArray(o.delta_given_winner) && o.delta_given_winner.every((r) => numArr(r)) ? (o.delta_given_winner as number[][]) : undefined;
  // rank は {probs: [[1 位…] × 人数], expected: [人数]}（LOG_FORMAT §6.1）
  const ro = o.rank && typeof o.rank === "object" ? (o.rank as Record<string, unknown>) : null;
  const rank = ro && Array.isArray(ro.probs) && ro.probs.every((r) => numArr(r)) ? (ro.probs as number[][]) : undefined;
  const rankExpected = ro ? numArr(ro.expected) : undefined;
  return { action: o.action, deal_in: isNum(o.deal_in) ? o.deal_in : undefined, deal_in_by: numArr(o.deal_in_by), winner: numArr(o.winner), delta: numArr(o.delta), delta_given_winner: dgw, rank, rank_expected: rankExpected, gap: numArr(o.gap), value_outlook: valueOutlook(o.value_outlook) };
}

function readRead(x: unknown): PredictRead | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  if (!isNum(o.seat_rel)) return null;
  return { seat_rel: o.seat_rel, shanten: numArr(o.shanten), tenpai: isNum(o.tenpai) ? o.tenpai : undefined, waits: pairs(o.waits), yaku: pairs(o.yaku), hand: pairs(o.hand) };
}

/**
 * 注釈ファイル（JSONL）から、予測の確認に使える行だけを読む。predict がない行・predict.candidates も predict.reads もない行
 * （D-134 より前の注釈）は飛ばす。形の合わない欄は無視する（画面を崩さない）
 */
export function parsePredictEntries(text: string): PredictEntry[] {
  const out: PredictEntry[] = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(t) as Record<string, unknown>;
    } catch {
      continue;
    }
    const p = o.predict as Record<string, unknown> | undefined;
    if (!p || typeof p !== "object") continue;
    const candidates = Array.isArray(p.candidates) ? p.candidates.map(readCandidate).filter((c): c is PredictCandidate => c !== null) : undefined;
    const reads = Array.isArray(p.reads) ? p.reads.map(readRead).filter((r): r is PredictRead => r !== null) : undefined;
    if (!candidates?.length && !reads?.length) continue;
    if (typeof o.game_id !== "string" || !isNum(o.kyoku_idx) || !isNum(o.event_idx) || !isNum(o.seat) || typeof o.decision !== "string") continue;
    const policy = new Map<string, number>();
    for (const [a, q] of pairs(o.policy) ?? []) policy.set(a, q);
    out.push({
      game_id: o.game_id,
      kyoku_idx: o.kyoku_idx,
      event_idx: o.event_idx,
      seat: o.seat,
      decision: o.decision,
      model: typeof o.model === "string" ? o.model : null,
      policy,
      ...(o.fever_reaches && typeof o.fever_reaches === "object" ? { fever_reaches: o.fever_reaches as Annotation["fever_reaches"] } : {}),
      predict: { winner: numArr(p.winner), deal_in: isNum(p.deal_in) ? p.deal_in : undefined, candidates, reads },
    });
  }
  out.sort((a, b) => a.kyoku_idx - b.kyoku_idx || a.event_idx - b.event_idx || a.seat - b.seat);
  return out;
}

/** 行動の表記から、切る牌の種類（赤の区別なし）。打牌・立直でなければ null */
export function discardKind(action: string): string | null {
  const m = /^(?:dahai|reach):([^:,]+)/.exec(action);
  if (!m) return null;
  const t = m[1]!;
  return t.length === 3 && t.endsWith("r") ? t.slice(0, 2) : t;
}

/** 大きく違う所の印。big は「外れた局面を順に見る」の対象 */
export interface Flag {
  level: "big" | "minor";
  /** どの欄か（画面で印を付ける所）：`read:<seat_rel>:<shanten|tenpai|waits|hand>`・`cand:<action>:<deal_in|winner>` */
  where: string;
  text: string;
}

/** 印の基準（REPLAY_UI §12.3） */
export const FLAG_RULES = {
  /** 放銃の確率をこれ未満と読んだ牌が実際の当たり牌なら大 */
  dealInMissed: 0.05,
  /** 放銃の確率をこれ以上と読んだ牌が当たり牌でなければ小 */
  dealInOverrated: 0.5,
  /** 聴牌の他家の聴牌の確率をこれ未満と読んだら大 */
  tenpaiMissed: 0.1,
  /** 聴牌でない他家の聴牌の確率をこれ以上と読んだら小 */
  tenpaiOverrated: 0.8,
  /** 一番確からしいシャンテン数と本当の値の差がこれ以上なら印（どちらかが nearTenpaiCls 以下なら大、それ以外は小） */
  shantenOff: 2,
  /** シャンテン数の区分（0 = 和了形、1 = 聴牌、2 = 1 シャンテン） */
  nearTenpaiCls: 2,
  /** 所持牌・山の残りの種類ごとの枚数の差がこれ以上なら小（欄に印） */
  countOff: 1.5,
  /** 選んだ候補で、実際に和了した人の確率をこれ未満と読んだら小（結果は運も含む） */
  winnerMissed: 0.05,
} as const;

export const SHANTEN_LABEL = (cls: number): string => (cls === 0 ? "和了形" : cls === 1 ? "聴牌" : `${cls - 1} シャンテン`);
const pct = (p: number): string => (p < 0.01 && p > 0 ? "1% 未満" : `${Math.round(p * 100)}%`);

export interface ReadReview {
  seat_rel: number;
  seat: number;
  pred: PredictRead;
  truth: OpponentTruth | null;
  /** 予測の一番確からしいシャンテン数の区分（0 = 和了形、1 = 聴牌 …）と確率 */
  shantenTop: { cls: number; p: number } | null;
  /** 本当のシャンテン数の区分に付けた確率 */
  shantenTrueP: number | null;
  /** 本当の待ちに付けた確率の合計（予測の上位 5 に出たものだけ） */
  waitsHitP: number | null;
  /** 種類ごとの所持牌（予測の期待値、本当の枚数） */
  hand: { kind: string; pred: number; truth: number | null }[];
  /** 和了役の本当の値：この局でこの人が和了した役（和了していなければ null） */
  wonYaku: string[] | null;
}

export interface CandReview {
  action: string;
  kind: string | null;
  policy: number | null;
  chosen: boolean;
  pred: PredictCandidate;
  /** その牌が当たり牌か（打牌の判断でなければ null） */
  dealIn: boolean | null;
  /** 待ちには入っているが、役・フリテンでロンできない牌 */
  waitOnly: boolean;
}

export interface PointReview {
  entry: PredictEntry;
  truth: PointTruth | null;
  kyoku: KyokuTruth | null;
  n: number;
  reads: ReadReview[];
  cands: CandReview[];
  /** 山の残り（種類ごと）：予測（見えない枚数 − 予測の所持牌の合計、0 未満は 0）と本当 */
  wall: { kind: string; pred: number; truth: number | null }[];
  /** 実際に和了した人（判断した席から見た並び）。流局なら n。結果がなければ空 */
  winnersRel: number[];
  /** 局の点数の移動（判断した席から見た並び） */
  deltaRel: number[] | null;
  flags: Flag[];
}

const rotate = <T>(a: T[], seat: number): T[] => a.map((_, i) => a[(seat + i) % a.length]!);

/** 予測と本当の値を並べ、印を付ける */
export function reviewPoint(entry: PredictEntry, truth: PointTruth | null, kyoku: KyokuTruth | null, n: number): PointReview {
  if (truth && (truth.kyoku_idx !== entry.kyoku_idx || truth.event_idx !== entry.event_idx || truth.seat !== entry.seat)) {
    throw new Error(`truth key ${predictKey(truth.kyoku_idx, truth.event_idx, truth.seat)} != annotation ${predictKey(entry.kyoku_idx, entry.event_idx, entry.seat)}`);
  }
  const flags: Flag[] = [];
  const unseen = new Map(truth?.unseen ?? []);
  const predHandSum = new Map<string, number>();
  const reads: ReadReview[] = (entry.predict.reads ?? []).map((r) => {
    const t = truth?.opponents.find((o) => o.seat_rel === r.seat_rel) ?? null;
    const seat = (entry.seat + r.seat_rel) % n;
    const sh = r.shanten ?? [];
    let shantenTop: ReadReview["shantenTop"] = null;
    sh.forEach((p, cls) => {
      if (!shantenTop || p > shantenTop.p) shantenTop = { cls, p };
    });
    const trueCls = t ? t.shanten + 1 : null;
    const shantenTrueP = trueCls !== null && sh.length > trueCls ? sh[trueCls]! : null;
    const predHand = new Map(r.hand ?? []);
    for (const [k, v] of predHand) predHandSum.set(k, (predHandSum.get(k) ?? 0) + v);
    const trueHand = new Map(t?.hand ?? []);
    const hand = KINDS.filter((k) => predHand.has(k) || trueHand.has(k)).map((k) => ({ kind: k, pred: predHand.get(k) ?? 0, truth: t ? (trueHand.get(k) ?? 0) : null }));
    const pw = new Map(r.waits ?? []);
    const waitsHitP = t && t.tenpai ? t.waits.reduce((s, w) => s + (pw.get(w) ?? 0), 0) : null;
    const name = REL_NAME(r.seat_rel, n);
    if (t) {
      const top = shantenTop as ReadReview["shantenTop"];
      const tp = r.tenpai ?? (sh.length > 1 ? sh[0]! + sh[1]! : null);
      if (t.tenpai && tp !== null && tp < FLAG_RULES.tenpaiMissed) {
        flags.push({ level: "big", where: `read:${r.seat_rel}:tenpai`, text: `聴牌の${name}を聴牌 ${pct(tp)}${top ? `（一番確からしいのは ${SHANTEN_LABEL(top.cls)}）` : ""}と読んだ` });
      } else if (top && trueCls !== null && Math.abs(top.cls - trueCls) >= FLAG_RULES.shantenOff) {
        // 聴牌に近い所（どちらかが 1 シャンテン以下）の読み違いだけを大に。遠い手の 3 と 5 シャンテンの違いは小
        const level = Math.min(top.cls, trueCls) <= FLAG_RULES.nearTenpaiCls ? "big" : "minor";
        flags.push({ level, where: `read:${r.seat_rel}:shanten`, text: `${SHANTEN_LABEL(trueCls)}の${name}を ${SHANTEN_LABEL(top.cls)}（${pct(top.p)}）と読んだ` });
      } else if (!t.tenpai && tp !== null && tp >= FLAG_RULES.tenpaiOverrated) {
        flags.push({ level: "minor", where: `read:${r.seat_rel}:tenpai`, text: `${SHANTEN_LABEL(trueCls!)}の${name}を聴牌 ${pct(tp)} と読んだ` });
      }
      if (t.tenpai && t.waits.length > 0 && (waitsHitP ?? 0) === 0) {
        const level = tp !== null && tp >= 0.5 ? "big" : "minor";
        const top5 = (r.waits ?? []).map(([w, p]) => `${w} ${pct(p)}`).join("・") || "なし";
        flags.push({ level, where: `read:${r.seat_rel}:waits`, text: `${name}の待ち ${t.waits.join("")} が予測の上位にない（予測：${top5}）` });
      }
      const off = hand.filter((h) => h.truth !== null && Math.abs(h.pred - h.truth) >= FLAG_RULES.countOff);
      if (off.length > 0) {
        flags.push({ level: "minor", where: `read:${r.seat_rel}:hand`, text: `${name}の所持牌の読みが ${off.length} 種類で 1.5 枚以上違う（${off.map((h) => `${h.kind} ${h.pred.toFixed(1)}→${h.truth}`).join("・")}）` });
      }
    }
    const won = kyoku?.horas.find((h) => h.actor === seat);
    return { seat_rel: r.seat_rel, seat, pred: r, truth: t, shantenTop, shantenTrueP, waitsHitP, hand, wonYaku: won ? (won.yaku ?? []) : null };
  });
  const trueWall = new Map(truth?.wall ?? []);
  const wall = truth && reads.length > 0
    ? KINDS.filter((k) => unseen.has(k) || trueWall.has(k)).map((k) => ({ kind: k, pred: Math.max(0, (unseen.get(k) ?? 0) - (predHandSum.get(k) ?? 0)), truth: trueWall.get(k) ?? 0 }))
    : [];
  const dealIn = truth?.deal_in ? new Set(truth.deal_in) : null;
  const waitsAll = new Set(truth?.opponents.flatMap((o) => o.waits) ?? []);
  const winnersRel = kyoku ? (kyoku.horas.length > 0 ? kyoku.horas.map((h) => (h.actor - entry.seat + n) % n) : kyoku.delta ? [n] : []) : [];
  const deltaRel = kyoku?.delta ? rotate(kyoku.delta, entry.seat) : null;
  const cands: CandReview[] = (entry.predict.candidates ?? []).map((c) => {
    const kind = discardKind(c.action);
    const hit = dealIn && kind ? dealIn.has(kind) : null;
    const chosen = c.action === entry.decision;
    if (hit === true && c.deal_in !== undefined && c.deal_in < FLAG_RULES.dealInMissed) {
      const who = truth!.opponents.filter((o) => o.waits.includes(kind!)).map((o) => `${REL_NAME(o.seat_rel, n)}の待ち ${o.waits.join("")}`);
      flags.push({ level: "big", where: `cand:${c.action}:deal_in`, text: `放銃 ${pct(c.deal_in)} と読んだ ${kind} が当たり牌${who.length ? `（${who.join("、")}）` : ""}${chosen ? "。この牌を切った" : ""}` });
    } else if (hit === false && c.deal_in !== undefined && c.deal_in >= FLAG_RULES.dealInOverrated) {
      flags.push({ level: "minor", where: `cand:${c.action}:deal_in`, text: `放銃 ${pct(c.deal_in)} と読んだ ${kind} は当たり牌でない` });
    }
    if (chosen && c.winner && winnersRel.length > 0) {
      const best = Math.max(...winnersRel.map((w) => c.winner![w] ?? 0));
      if (best < FLAG_RULES.winnerMissed) {
        const label = winnersRel.map((w) => (w === n ? "流局" : `${REL_NAME(w, n)}の和了`)).join("・");
        flags.push({ level: "minor", where: `cand:${c.action}:winner`, text: `実際の結果（${label}）を ${pct(best)} と読んだ（結果は運も含む）` });
      }
    }
    return { action: c.action, kind, policy: entry.policy.get(c.action) ?? null, chosen, pred: c, dealIn: hit, waitOnly: hit === false && kind !== null && waitsAll.has(kind) };
  });
  return { entry, truth, kyoku, n, reads, cands, wall, winnersRel, deltaRel, flags };
}

/** 判断した席から見た席の呼び名（0 = 自分） */
export function REL_NAME(rel: number, n: number): string {
  if (rel === 0) return "自分";
  if (n === 3) return rel === 1 ? "下家" : "上家";
  return ["自分", "下家", "対面", "上家"][rel] ?? `席+${rel}`;
}

/** 予測の付いた判断の全部を見比べる。truth は predict_truth の結果（全情報版でなければ null） */
export function reviewAll(entries: PredictEntry[], truth: PredictTruth | null, n: number): PointReview[] {
  const pts = new Map((truth?.points ?? []).map((p) => [predictKey(p.kyoku_idx, p.event_idx, p.seat), p]));
  const kys = new Map((truth?.kyokus ?? []).map((k) => [k.kyoku_idx, k]));
  return entries.map((e) => reviewPoint(e, pts.get(predictKey(e.kyoku_idx, e.event_idx, e.seat)) ?? null, kys.get(e.kyoku_idx) ?? null, n));
}

/** 今の位置 (kyoku_idx, event_idx) から dir の向きで次の対象（pick が true のもの）の番号。なければ null */
export function seekReview(list: PointReview[], kyoku: number, event: number, seat: number, dir: 1 | -1, pick: (r: PointReview) => boolean): number | null {
  const cmp = (r: PointReview) => r.entry.kyoku_idx - kyoku || r.entry.event_idx - event || r.entry.seat - seat;
  if (dir > 0) {
    for (let i = 0; i < list.length; i++) if (cmp(list[i]!) > 0 && pick(list[i]!)) return i;
  } else {
    for (let i = list.length - 1; i >= 0; i--) if (cmp(list[i]!) < 0 && pick(list[i]!)) return i;
  }
  return null;
}

/** 学習のセッションに伝えるための文（局面を写すボタン） */
export function describeReview(r: PointReview, where: { log: string | null; annot: string | null; url: string | null; round: string }): string {
  const e = r.entry;
  const n = r.n;
  const L: string[] = [];
  L.push(`予測の確認：game_id=${e.game_id} kyoku_idx=${e.kyoku_idx} event_idx=${e.event_idx} seat=${e.seat}${e.model ? ` model=${e.model}` : ""}（${where.round}）`);
  if (where.log) L.push(`牌譜：${where.log}${where.annot ? `　注釈：${where.annot}` : ""}`);
  if (where.url) L.push(`再生画面：${where.url}`);
  L.push(`選んだ行動：${e.decision}`);
  if (r.flags.length) {
    L.push("外れ：");
    for (const f of r.flags) L.push(`- [${f.level === "big" ? "大" : "小"}] ${f.text}`);
  } else L.push("外れ：なし");
  L.push("切る前の読み（予測 → 本当）：");
  for (const x of r.reads) {
    const t = x.truth;
    const top = x.shantenTop ? `${SHANTEN_LABEL(x.shantenTop.cls)} ${pct(x.shantenTop.p)}` : "—";
    const tw = (x.pred.waits ?? []).map(([w, p]) => `${w} ${pct(p)}`).join("・") || "なし";
    L.push(
      `- ${REL_NAME(x.seat_rel, n)}（席 ${x.seat}）：シャンテン数 ${top} → ${t ? SHANTEN_LABEL(t.shanten + 1) : "?"}／聴牌 ${x.pred.tenpai !== undefined ? pct(x.pred.tenpai) : "—"} → ${t ? (t.tenpai ? "聴牌" : "ノーテン") : "?"}／待ち ${tw} → ${t ? t.waits.join("") || "なし" : "?"}`,
    );
  }
  if (r.cands.length) {
    L.push("候補（方策・放銃の予測 → 当たり牌か・和了する人の予測）：");
    for (const c of r.cands) {
      const w = c.pred.winner ? c.pred.winner.map((p, i) => `${i === n ? "流局" : REL_NAME(i, n)} ${pct(p)}`).join(" ") : "";
      L.push(`- ${c.chosen ? "★" : ""}${c.action}：方策 ${c.policy !== null ? pct(c.policy) : "—"}・放銃 ${c.pred.deal_in !== undefined ? pct(c.pred.deal_in) : "—"} → ${c.dealIn === null ? "—" : c.dealIn ? "当たり" : "通る"}・${w}`);
    }
  }
  if (r.winnersRel.length) {
    L.push(`局の結果：${r.winnersRel.map((w) => (w === n ? "流局" : `${REL_NAME(w, n)}の和了`)).join("・")}${r.deltaRel ? `、点数の移動（自分から）${r.deltaRel.join(" / ")}` : ""}`);
  }
  return L.join("\n");
}
