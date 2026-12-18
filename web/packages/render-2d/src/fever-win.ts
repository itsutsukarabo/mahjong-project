// フィーバーの和了の、点の字・アリスの字・めくり（和了の結果の窓で使う。GAME_UI §10.1.11、オーナー 2026-12-17）。
// 対戦の画面（web/apps/replay/src/game/fever の fields.ts・text.ts・paint.ts）から、中身を変えずに移した。
// 点は牌譜の hora.points をそのまま出し、画面で掛け算・足し算をして点を出さない（原則 1）。翻・ヒット・1 翻の点・1 ヒットの点は並べて見せるだけ
import type { Hora, TableView, YakuEntry } from "@mj/log-types";

/** 欄の名前の対応表（左：画面の側の呼び名、右：牌譜・卓の状態の欄の名前） */
export const FEVER_FIELDS = {
  /** SeatView：その席のフィーバー（なければ欄なしか null） */
  seatFever: "fever",
  /** Reach：「フィーバーリーチ」の宣言の印（{ double }）。発動の印は seatFever（宣言牌にロンされると、宣言だけが残る） */
  reachFever: "fever",
  /** Kita：立直の後の抜きでフィーバーに入る・ダブルに上がる印（{ double }、v0.9）。卓の状態ではその行で SeatView の fever_reach に同じ値が入り、掛け声はそれで出す（table-model の cues.ts） */
  kitaFever: "fever",
  /** SeatView：局が続く和了の後、その席の手を表で見せる（v0.9） */
  handOpen: "hand_open",
  /** RiverTile：局が続くツモ和了の後にツモ切りした和了牌（v0.9。赤い枠はロンの牌と同じ） */
  tsumoHora: "tsumo_hora",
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
  hitsOnYakuman: ["alice", "hits_on_yakuman"],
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
  /** 役満の倍数（役満のときだけ） */
  yakuman?: number;
  /** 包の人（包のときだけ） */
  pao?: number;
}

export interface FeverScoring {
  hanLinear: boolean;
  ronPerHan: number;
  tsumoEachPerHan: number;
  ronPerHit: number;
  tsumoEachPerHit: number;
  alice: boolean;
  /** 役満の和了にもヒットの点を足すか（省けば足さない：mj-core の既定） */
  hitsOnYakuman?: boolean;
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
  return { actor: h.actor, target: h.target, pai: h.pai, han: h.han, yaku: h.yaku, points: h.points, deltas: h.deltas, alice, ...(h.yakuman > 0 && { yakuman: h.yakuman }), ...(h.pao !== undefined && { pao: h.pao }) };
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
    ...(ruleAt(rules, K.hitsOnYakuman) === true && { hitsOnYakuman: true }),
  };
}

const isTsumo = (h: FeverHora) => h.actor === h.target;
/** 払った人の数（牌譜の deltas で負の席。数えるだけ） */
const payers = (h: FeverHora) => h.deltas.filter((d) => d < 0).length;

/**
 * 点の元になった翻を、牌譜の点から割り戻す。牌譜の han は 1 翻の昇格・役満の翻の前の値（LOG_FORMAT §4.1）なので、そのまま並べると
 * 点と合わない。ルールの決まり（何翻に昇格するか・役満が何翻か）は画面では見ない。割り切れなければ null
 */
function paidHan(h: FeverHora, perHan: number, perHit: number): number | null {
  const each = h.points / (isTsumo(h) ? payers(h) : 1);
  const n = (each - (h.alice?.hits ?? 0) * perHit) / perHan;
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * han_linear の点の字：「3 翻 × 2 点 ＋ ヒット 2 × 2 点 ＝ 10 点」。ツモは「… × 1 点 ＋ ヒット 2 × 2 点、2 人から ＝ 14 点」。
 * 1 翻の昇格は「1 翻 → 10 翻 × 2 点 …」、役満は「役満 40 翻 × 2 点 ＝ 80 点」（ヒットの点が付かないルールではヒットの項を出さない）。
 * アリスのない和了・ヒットの数が牌譜にない和了はヒットの項を出さない（ヒットの数が分からないときは「ヒット —」）。fu_han のルールでは null（今の結果の窓のまま）
 */
export function hanLinearText(h: FeverHora, sc: FeverScoring): string | null {
  if (!sc.hanLinear) return null;
  const tsumo = isTsumo(h);
  const perHan = tsumo ? sc.tsumoEachPerHan : sc.ronPerHan;
  const perHit = tsumo ? sc.tsumoEachPerHit : sc.ronPerHit;
  // 役満の包（1 人が全部・2 人で折半）は 1 翻の点に分けて書けないので、点だけ
  if (h.pao !== undefined) return `役満 ＝ ${h.points} 点`;
  const hits = h.alice !== null && (!h.yakuman || !!sc.hitsOnYakuman);
  const paid = paidHan(hits ? h : { ...h, alice: null }, perHan, perHit);
  const han = h.yakuman ? (paid === null ? "役満" : `役満 ${paid} 翻`) : h.han === 1 && paid !== null && paid !== 1 && h.alice?.hits !== null ? `1 翻 → ${paid} 翻` : `${h.han} 翻`;
  let s = `${han} × ${perHan} 点`;
  if (hits && h.alice) s += h.alice.hits === null ? " ＋ ヒット —" : ` ＋ ヒット ${h.alice.hits} × ${perHit} 点`;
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

// ---- 窓の中のアリスの並び（2026-12-17 オーナー） ----
// 8 枚以上は「最初の 3 枚 ＋ …ほか N 枚… ＋ 最後の 3 枚」。めくりは「こま」で数える：7 枚までは 1 枚が 1 こま、8 枚以上は 7 こま
// （途中の「…ほか N 枚…」も 1 こま）。1 こまの間は 0.35 秒と「1.2 秒 ÷ こまの数」の短い方なので、何枚でも合わせて 1.2 秒に収まる

/** 並びに全部を出す枚数の上限 */
export const ALICE_ALL_MAX = 7;
const ALICE_ENDS = 3;
const ALICE_STEP_MS = 350;
const ALICE_TOTAL_MS = 1200;
/** 窓を出している時間がこれより短いとき（ms）は、めくらずに最初から全部見せる */
export const ALICE_MIN_HOLD_MS = 2000;

export type AliceCell = { step: AliceStep } | { more: number };

/** 並びの「こま」：牌か、途中を省いた「…ほか N 枚…」 */
export function aliceCells(steps: readonly AliceStep[]): AliceCell[] {
  if (steps.length <= ALICE_ALL_MAX) return steps.map((step) => ({ step }));
  const cell = (step: AliceStep) => ({ step });
  return [...steps.slice(0, ALICE_ENDS).map(cell), { more: steps.length - 2 * ALICE_ENDS }, ...steps.slice(-ALICE_ENDS).map(cell)];
}

/** 1 こまの間（ms） */
export const aliceStepMs = (cells: number): number => (cells > 0 ? Math.min(ALICE_STEP_MS, ALICE_TOTAL_MS / cells) : 0);

/** 転落の数（牌譜の fall の印を数えるだけ）。1 枚でも印がなければ null */
export const aliceFalls = (steps: readonly AliceStep[]): number | null => (steps.some((s) => s.fall === null) ? null : steps.filter((s) => s.fall).length);

/** 窓に出す和了：n 人目（0 から）まで。省けば全部。ない番号は黙って別の和了を出さずに例外 */
export function horasUpTo<H>(horas: readonly H[], n: number | undefined): readonly H[] {
  if (n === undefined) return horas;
  if (!Number.isInteger(n) || n < 0 || n >= horas.length) throw new RangeError(`resultHora ${n}: 和了は ${horas.length} つ`);
  return horas.slice(0, n + 1);
}

/** 窓で全部出す和了（hora 人目。省けば最後の和了）の、めくりのこまの数（アリスのない和了・和了でない窓は 0） */
export function aliceCount(view: Pick<TableView, "result">, hora?: number): number {
  const h = horasUpTo(view.result?.horas ?? [], hora).at(-1);
  return h ? aliceCells(readHora(h).alice?.steps ?? []).length : 0;
}

/** 描いてある窓の、全部出している和了のめくりを n こま目までにする（窓は作り直さない）。全部めくるまで、点・点の移動は出さない */
export function showAlice(root: ParentNode, n: number): void {
  const box = root.querySelector<HTMLElement>("[data-part=result][data-alice]");
  if (!box) return;
  const cells = [...box.querySelectorAll<HTMLElement>(".result-hora:last-of-type .alice-cell")];
  cells.forEach((c, i) => (c.dataset.shown = i < n ? "1" : "0"));
  box.dataset.alice = n >= cells.length ? "done" : "flipping";
}

/**
 * 窓のめくりの進み（牌譜再生・配信）。同じ和了の窓を描き直してもめくりは続き、ほかの和了・窓のない局面へ移ったら止める。
 * 使い方：描く前に before() の値を aliceShown に渡し、描いた後に after() を呼ぶ
 */
export class AliceFlip {
  private key: string | null = null;
  private shown: number | undefined;
  private cells = 0;
  private stop: (() => void) | null = null;

  /** visible：窓を出すか。play：この描き方で新しい和了の窓が出たらめくるか（飛んだとき・動きを切っているときは false） */
  before(view: Pick<TableView, "result" | "kyoku_idx" | "horas_in_kyoku">, visible: boolean, play: boolean): number | undefined {
    const n = view.result?.horas.length ?? 0;
    const key = visible && n > 0 ? `${view.kyoku_idx}:${view.horas_in_kyoku?.length ?? ""}:${n}` : null;
    if (key !== this.key) {
      this.cancel();
      this.key = key;
      this.cells = key === null ? 0 : aliceCount(view);
      this.shown = play && this.cells > 0 ? 0 : undefined;
    }
    return this.shown;
  }

  after(root: ParentNode): void {
    if (this.shown === undefined || this.stop) return;
    this.stop = playAlice(
      this.cells,
      aliceStepMs(this.cells),
      (n) => showAlice(root, (this.shown = n)),
      () => {
        this.shown = undefined;
        this.stop = null;
      },
    );
  }

  private cancel(): void {
    this.stop?.();
    this.stop = null;
    this.shown = undefined;
  }
}
