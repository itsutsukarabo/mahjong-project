// フィーバーの和了の、点の字・アリスの字・めくり（和了の結果の窓で使う。GAME_UI §10.1.11、オーナー 2026-12-17）。
// 対戦の画面（web/apps/replay/src/game/fever の fields.ts・text.ts・paint.ts）から、中身を変えずに移した。
// 点は牌譜の hora.points をそのまま出し、画面で掛け算・足し算をして点を出さない（原則 1）。翻・ヒット・1 翻の点・1 ヒットの点は並べて見せるだけ
import type { Hora, YakuEntry } from "@mj/log-types";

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

const isTsumo = (h: FeverHora) => h.actor === h.target;
/** 払った人の数（牌譜の deltas で負の席。数えるだけ） */
const payers = (h: FeverHora) => h.deltas.filter((d) => d < 0).length;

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

/**
 * アリスのめくりを 1 枚ずつ見せる。stepMs が 0（演出なし・anim=0 のテスト）なら全部を 1 度に見せて、すぐ done。
 * show(n) は n 枚目まで見せた形を描く関数（paintFever を呼ぶ）。止める関数を返す
 */
export function playAlice(count: number, stepMs: number, show: (n: number) => void, done: () => void): () => void {
  if (stepMs <= 0 || count === 0) {
    show(count);
    done();
    return () => {};
  }
  let n = 0;
  show(0);
  const id = setInterval(() => {
    n += 1;
    show(n);
    if (n >= count) {
      clearInterval(id);
      done();
    }
  }, stepMs);
  return () => clearInterval(id);
}
