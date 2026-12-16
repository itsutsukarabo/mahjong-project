// フィーバーの欄の読み取り（GAME_UI §10.1.6・§10.1.8、段 A1）：卓の状態（TableView）・牌譜の hora・ルールから、画面の部品が使う形に直す。
// 欄の名前は案（§10.1.6）で、フィーバーのセッションが F1-4・F1-5 で変えることがある。**名前はこのファイルの FEVER_FIELDS にだけ書く**：
// 変わったら、この表の右側を直すだけで画面の部品（text.ts・paint.ts）は直さない。形（入れ子・型）が変わったら、下の読む関数を直す。
// 画面は欄を読んで見せるだけで、フィーバーの決まり（誰がツモ切りだけか・アリスのヒット）を判断しない（原則 1）。
// 欄がない卓（天鳳三麻・欄が入る前の牌譜）では readFever が null を返し、画面は今までのまま
import type { Hora, TableView, YakuEntry } from "@mj/log-types";

/** 欄の名前の対応表（左：画面の側の呼び名、右：牌譜・卓の状態の欄の名前） */
export const FEVER_FIELDS = {
  /** SeatView：その席のフィーバー（なければ欄なしか null） */
  seatFever: "fever",
  /** Reach：「フィーバーリーチ」の宣言の印（{ double }）。発動の印は seatFever（宣言牌にロンされると、宣言だけが残る） */
  reachFever: "fever",
  /** SeatFever：ダブルか */
  double: "double",
  /** SeatFever：このフィーバーでの和了の数 */
  wins: "wins",
  /** SeatFever：このフィーバーでの和了の点の合計 */
  points: "points",
  /** SeatView：今その席はツモ切りしかできない */
  tsumogiriOnly: "tsumogiri_only",
  /** TableView：この局の中でここまでの和了 */
  horasInKyoku: "horas_in_kyoku",
  /** TableView：局の終わりのレーキ（席ごとの引いた点） */
  rake: "rake",
  /** Hora：アリスでめくった牌（めくった順。今ある欄） */
  aliceFlipped: "alice_flipped",
  /** Hora：アリスのヒットの合計 */
  aliceHits: "alice_hits",
  /** Hora：判定の種類（alice_alice・tulip_alice・tulip_tulip） */
  aliceMode: "alice_mode",
  /** Hora：めくった 1 枚ごとの結果（§10.1.8 で足すのを頼む欄。{ hits, fall } の列、alice_flipped と同じ順・同じ数） */
  aliceSteps: "alice_steps",
  /** AliceStep：その 1 枚で足したヒット */
  stepHits: "hits",
  /** AliceStep：その 1 枚で転落カウントが減ったか */
  stepFall: "fall",
} as const;

/** 対応表の形（テストで別の名前の表を渡して、表だけで名前の変更に追いつけることを確かめる） */
export type FeverFields = { readonly [K in keyof typeof FEVER_FIELDS]: string };

/** ルールのキー（rules/*.toml と同じ名前。今あるキー：crates/mj-core/src/rules.rs） */
export const FEVER_RULE_KEYS = {
  scoring: ["points", "scoring"],
  ronPerHan: ["points", "ron_per_han"],
  tsumoEachPerHan: ["points", "tsumo_each_per_han"],
  ronPerHit: ["points", "ron_per_hit"],
  tsumoEachPerHit: ["points", "tsumo_each_per_hit"],
  alice: ["alice", "enabled"],
} as const;

export interface SeatFever {
  double: boolean;
  wins: number;
  points: number;
}

export interface FeverSeat {
  fever: SeatFever | null;
  tsumogiriOnly: boolean;
}

export interface AliceStep {
  tile: string;
  /** その 1 枚のヒット・転落（欄がなければ null：画面は牌だけ並べる） */
  hits: number | null;
  fall: boolean | null;
}

export interface FeverHora {
  actor: number;
  target: number;
  pai: string;
  han: number;
  yaku: YakuEntry[];
  points: number;
  deltas: number[];
  /** アリスのない和了は null */
  alice: { steps: AliceStep[]; hits: number | null; mode: string | null } | null;
}

export interface FeverTable {
  seats: FeverSeat[];
  /** この局の中でここまでの和了（欄がなければ result の和了） */
  horas: FeverHora[];
  rake: number[] | null;
}

export interface FeverScoring {
  hanLinear: boolean;
  ronPerHan: number;
  tsumoEachPerHan: number;
  ronPerHit: number;
  tsumoEachPerHit: number;
  alice: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const field = (o: unknown, name: string): unknown => (isObj(o) ? o[name] : undefined);

function readSeatFever(x: unknown, F: FeverFields): SeatFever | null {
  if (!isObj(x)) return null;
  return { double: x[F.double] === true, wins: num(x[F.wins]) ?? 0, points: num(x[F.points]) ?? 0 };
}

/** 牌譜の hora（と、まだ型にない欄）を画面の形に */
export function readHora(h: Hora, F: FeverFields = FEVER_FIELDS): FeverHora {
  const flipped = field(h, F.aliceFlipped);
  const stepsRaw = field(h, F.aliceSteps);
  let alice: FeverHora["alice"] = null;
  if (Array.isArray(flipped)) {
    const steps = Array.isArray(stepsRaw) && stepsRaw.length === flipped.length ? stepsRaw : null;
    alice = {
      steps: flipped.map((t, i) => {
        const s = steps?.[i];
        const fall = field(s, F.stepFall);
        return { tile: String(t), hits: num(field(s, F.stepHits)), fall: typeof fall === "boolean" ? fall : null };
      }),
      hits: num(field(h, F.aliceHits)),
      mode: typeof field(h, F.aliceMode) === "string" ? (field(h, F.aliceMode) as string) : null,
    };
  }
  return { actor: h.actor, target: h.target, pai: h.pai, han: h.han, yaku: h.yaku, points: h.points, deltas: h.deltas, alice };
}

/** 卓の状態からフィーバーの欄を読む。どの欄もない卓（天鳳三麻）は null */
export function readFever(v: TableView, F: FeverFields = FEVER_FIELDS): FeverTable | null {
  const seatsRaw = v.seats.map((s) => ({ fever: field(s, F.seatFever), only: field(s, F.tsumogiriOnly) }));
  const horasRaw = field(v, F.horasInKyoku);
  const rakeRaw = field(v, F.rake);
  const any = seatsRaw.some((s) => s.fever !== undefined || s.only !== undefined) || horasRaw !== undefined || rakeRaw !== undefined;
  if (!any) return null;
  const horas = (Array.isArray(horasRaw) ? (horasRaw as Hora[]) : (v.result?.horas ?? [])).map((h) => readHora(h, F));
  const rake = Array.isArray(rakeRaw) && rakeRaw.every((x) => num(x) !== null) ? (rakeRaw as number[]) : null;
  return { seats: seatsRaw.map((s) => ({ fever: readSeatFever(s.fever, F), tsumogiriOnly: s.only === true })), horas, rake };
}

/** 「フィーバーリーチ」の宣言 1 つ。after：その局で、宣言の前にあった和了の数（並べる順） */
export interface FeverReach {
  seat: number;
  double: boolean;
  after: number;
}
/** その局の、その時点までの「フィーバーリーチ」の宣言（牌譜の行 reach の印から） */
export function feverReachesOf(lines: readonly Record<string, unknown>[], kyokuIdx: number, eventIdx: number, F: FeverFields = FEVER_FIELDS): FeverReach[] {
  const out: FeverReach[] = [];
  let after = 0;
  for (const l of lines) {
    if (l.kyoku_idx !== kyokuIdx || Number(l.event_idx) > eventIdx) continue;
    if (l.type === "hora") after++;
    const f = l.type === "reach" ? l[F.reachFever] : undefined;
    if (isObj(f)) out.push({ seat: Number(l.actor), double: f[F.double] === true, after });
  }
  return out;
}

const ruleAt = (rules: unknown, path: readonly string[]): unknown => path.reduce<unknown>((o, k) => field(o, k), rules);

/** 対局のルール（game_start.rules）から点の字に要る値。キーがなければ mj-core の既定（rules.rs の default_*） */
export function readScoring(rules: unknown): FeverScoring {
  const K = FEVER_RULE_KEYS;
  return {
    hanLinear: ruleAt(rules, K.scoring) === "han_linear",
    ronPerHan: num(ruleAt(rules, K.ronPerHan)) ?? 2,
    tsumoEachPerHan: num(ruleAt(rules, K.tsumoEachPerHan)) ?? 1,
    ronPerHit: num(ruleAt(rules, K.ronPerHit)) ?? 2,
    tsumoEachPerHit: num(ruleAt(rules, K.tsumoEachPerHit)) ?? 2,
    alice: ruleAt(rules, K.alice) === true,
  };
}
