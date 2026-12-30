// 学習の runs/<実験名>/ を読み取り専用で見張る（docs/spec/STREAM_UI.md §2）。ファイルには書き込まない。
// fs.watch は Windows で追記を取りこぼすことがあるので、一定の間隔でファイルの大きさを見て、増えた分だけ読む。
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { BehaviorRow, FeverBehavior, FeverRow, DiffCi, Pillar1Row, Pillar2Row, PillarMeta, Stage3Row, CurriculumState, EvalGate, EvalRow, LineageSnapshot, EvalVs, Mode, ModelOrigin, PlayRates, RatingSnapshot, SampleEntry, ServerMessage, StatsRow, TrainingEvent } from "../shared/protocol.ts";
import { resolveOrigin } from "./origin.ts";

type Json = Record<string, unknown>;

/**
 * JSONL の末尾を追う。読んだ位置を覚えて、増えた分だけ読む。最後の改行より後ろ（学習が書きかけの行）は次まで待つ。
 * 途中で切れた行・壊れた行は読み飛ばして数える。ファイルが前より小さくなったら（再開で切り詰めた）最初から読み直す
 */
export class JsonlTail {
  private offset = 0;
  private rest: Buffer = Buffer.alloc(0);
  /** 読んだ位置の直前の数バイト（書き直しを見分ける） */
  private sig: Buffer = Buffer.alloc(0);
  /** 読み飛ばした行の数（壊れた行） */
  skipped = 0;
  /** 読めなかった回数（ファイルがない・ふさがっている） */
  failures = 0;
  readonly path: string;
  constructor(path: string) {
    this.path = path;
  }

  /** 増えた行を返す。reset は最初から読み直したとき */
  poll(): { reset: boolean; rows: Json[] } {
    let size: number;
    try {
      size = statSync(this.path).size;
    } catch {
      // 読めない（学習が書き換えの途中・一時的にふさがっている・まだない）ときは、今までに読んだ分をそのまま使う。
      // 空にはしない（配信のグラフが消えないように。STREAM_UI §2）。読めるようになったら続きから読む
      this.failures++;
      return { reset: false, rows: [] };
    }
    let reset = false;
    // 前に読んだ最後の数バイトが変わっていたら、ファイルが書き直された（追記ではない）とみなして最初から読む
    if (size >= this.offset && this.sig.length > 0) {
      const now = Buffer.alloc(this.sig.length);
      try {
        const fd = openSync(this.path, "r");
        try {
          readSync(fd, now, 0, now.length, this.offset - this.sig.length);
        } finally {
          closeSync(fd);
        }
      } catch {
        this.failures++;
        return { reset: false, rows: [] };
      }
      if (!now.equals(this.sig)) this.offset = size + 1;
    }
    if (size < this.offset) {
      reset = true;
      this.offset = 0;
      this.rest = Buffer.alloc(0);
      this.sig = Buffer.alloc(0);
    }
    if (size === this.offset) return { reset, rows: [] };
    const buf = Buffer.alloc(size - this.offset);
    let got = 0;
    try {
      const fd = openSync(this.path, "r");
      try {
        got = readSync(fd, buf, 0, buf.length, this.offset);
      } finally {
        closeSync(fd);
      }
    } catch {
      // 読めなかった：今までに読んだ分はそのまま、次の見回りでもう一度
      this.failures++;
      return { reset, rows: [] };
    }
    this.offset += got;
    // 直前の 32 バイトを覚える（短い読みでも前の分とつないで）
    const joined = Buffer.concat([this.sig, buf.subarray(0, got)]);
    this.sig = Buffer.from(joined.subarray(Math.max(0, joined.length - 32)));
    const data = Buffer.concat([this.rest, buf.subarray(0, got)]);
    const last = data.lastIndexOf(0x0a);
    if (last < 0) {
      this.rest = data;
      return { reset, rows: [] };
    }
    this.rest = Buffer.from(data.subarray(last + 1));
    const rows: Json[] = [];
    for (const line of data.subarray(0, last).toString("utf8").split("\n")) {
      const t = line.trim();
      if (!t) continue;
      try {
        const v = JSON.parse(t) as unknown;
        if (v && typeof v === "object" && !Array.isArray(v)) rows.push(v as Json);
        else this.skipped++;
      } catch {
        this.skipped++;
      }
    }
    return { reset, rows };
  }

  /** 書きかけの行が残っているか */
  get pending(): boolean {
    return this.rest.length > 0;
  }
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

function rates(p: Json): PlayRates {
  return {
    hora_rate: num(p.hora_rate),
    deal_in_rate: num(p.deal_in_rate),
    riichi_rate: num(p.riichi_rate),
    call_rate: num(p.call_rate),
    avg_hora_points: num(p.avg_hora_points),
  };
}

/** stage_name（CURRICULUM_V2 §9.4）は、書いてある行だけに付ける（旧の実験の行は今までと同じ形） */
function stageName(r: Json): { stage_name?: string } {
  const n = str(r.stage_name);
  return n ? { stage_name: n } : {};
}

/** eval.jsonl の gate（CURRICULUM_V2 §9.4）。形が違えば付けない（今までの行として見せる） */
function slimGate(v: unknown): { gate?: EvalGate } {
  const g = obj(v);
  if (g.kind !== "vs_past_best" || typeof g.won !== "boolean") return {};
  const ci = g.ci95;
  return {
    gate: {
      metric: str(g.metric) ?? "",
      best: str(g.best),
      diff: num(g.diff),
      ci95: Array.isArray(ci) && ci.length === 2 && ci.every((x) => typeof x === "number") ? [ci[0] as number, ci[1] as number] : null,
      won: g.won,
    },
  };
}

/**
 * 報酬の段（config.json の reward.stage）→ 「和了局の収支」を出すか（2026-12-30 オーナー。決めるのはこの表だけ）。
 * 出すのは、局の報酬が「レーキの後の点の差 ÷ score_scale」の段だけ（python/mjrl/src/mjrl/rollout.py 841〜845 行）。
 * ほかの段は終わりの報酬が点の意味を持たない（f1 は和了の回数、1b は log をかけた値、2・3 は順位点など）。表にない段は出さない
 */
export const HORA_NET_BY_STAGE: Readonly<Record<string, boolean>> = { f2: true, f1: false, "1a": false, "1b": false, "2": false, "3": false };

/**
 * 和了局の収支（protocol の PlayRates.hora_net）：出す段なら、reward.terminal_by_outcome.hora.mean × config.json の reward.score_scale
 * （python/mjrl の train.py 476 行・rollout.py 516〜519 行）。和了のなかった行（hora.n が 0）は null。出さない段・score_scale が読めない時は欄ごとない
 */
export function horaNet(r: Json, config: Json | null): { hora_net?: number | null } {
  const reward = obj(config?.reward);
  const stage = str(reward.stage);
  const scale = num(reward.score_scale);
  if (stage === null || HORA_NET_BY_STAGE[stage] !== true || scale === null || scale <= 0) return {};
  const hora = obj(obj(obj(r.reward).terminal_by_outcome).hora);
  const n = num(hora.n);
  const mean = num(hora.mean);
  return { hora_net: n !== null && n > 0 && mean !== null ? mean * scale : null };
}

export function slimStats(r: Json, config: Json | null = null): StatsRow | null {
  const update = num(r.update);
  if (update === null) return null;
  return {
    update,
    time: num(r.time),
    elapsed: num(r.elapsed),
    stage: str(r.stage),
    ...stageName(r),
    kyokus: num(obj(r.totals).kyokus),
    kyokus_per_s: num(obj(r.throughput).kyokus_per_s),
    play: { ...rates(obj(obj(r.play).latest)), ...horaNet(r, config) },
  };
}

/** 評価の1つの相手の結果（metrics の a・b と counts から平均打点） */
function slimVs(res: Json): EvalVs {
  const m = obj(res.metrics);
  const counts = obj(res.counts);
  const side = (k: "a" | "b") => {
    const g = (name: string) => num(obj(m[name])[k]);
    const c = obj(counts[k]);
    const hora = num(c.hora);
    const pts = num(c.hora_points);
    return {
      hora_rate: g("hora_rate"),
      deal_in_rate: g("deal_in_rate"),
      riichi_rate: g("riichi_rate"),
      call_rate: g("call_rate"),
      avg_hora_points: hora && pts !== null ? pts / hora : null,
      avg_rank: g("avg_rank"),
    };
  };
  const diff: EvalVs["diff"] = {};
  for (const [k, v] of Object.entries(m)) {
    const d = num(obj(v).diff);
    const ci = obj(v).ci95;
    if (d === null) continue;
    diff[k] = { diff: d, ci95: Array.isArray(ci) && ci.length === 2 && ci.every((x) => typeof x === "number") ? [ci[0] as number, ci[1] as number] : null };
  }
  return { a: side("a"), b: side("b"), diff };
}

function slimResults(results: Json, best: string | null): { rulebot?: EvalVs; best?: EvalVs; others?: Record<string, EvalVs> } {
  const out: { rulebot?: EvalVs; best?: EvalVs; others?: Record<string, EvalVs> } = {};
  if (results.rulebot) out.rulebot = slimVs(obj(results.rulebot));
  if (best && results[best]) out.best = slimVs(obj(results[best]));
  // ほかの相手（③ の出発点 "s3_init/…" など）は名前のまま
  for (const [k, v] of Object.entries(results)) {
    if (k === "rulebot" || k === best) continue;
    (out.others ??= {})[k] = slimVs(obj(v));
  }
  return out;
}

export function slimEval(r: Json): EvalRow | null {
  const update = num(r.update);
  const candidate = str(r.candidate);
  if (update === null || !candidate) return null;
  const mode = str(r.mode) ?? "sample";
  const best = str(r.best_before);
  const by_mode: EvalRow["by_mode"] = { [mode]: slimResults(obj(r.results), best) };
  for (const [k, v] of Object.entries(obj(r.results_by_mode))) by_mode[k] = slimResults(obj(v), best);
  return { update, time: num(r.time), candidate, mode, best_before: best, became_best: typeof r.became_best === "boolean" ? r.became_best : null, ...slimGate(r.gate), ...stageName(r), by_mode };
}

export function slimRating(r: Json): RatingSnapshot | null {
  const update = num(r.update);
  if (update === null) return null;
  const mode = str(r.mode) ?? "sample";
  const pick = (v: unknown) => Object.fromEntries(Object.entries(obj(v)).filter((e): e is [string, number] => num(e[1]) !== null));
  const by_mode: Record<string, Record<string, number>> = {};
  for (const [k, v] of Object.entries(obj(r.by_mode))) by_mode[k] = pick(v);
  if (!by_mode[mode]) by_mode[mode] = pick(r.ratings);
  return { update, time: num(r.time), mode, by_mode };
}

/** 打ち方の指標の key と、behavior.jsonl の行のその欄（入れ子の名前）。欄があるか（値が null でも欄はある）を見る */
export const BEHAVIOR_FIELDS: Record<string, string[]> = {
  riichi: ["riichi", "p_riichi"],
  riichi_wait: ["riichi", "by_wait"],
  riichi_yaku: ["riichi", "by_dama_yaku"],
  max_wait: ["tenpai_max_wait"],
  pon_fixed: ["pon", "p_pon_yaku_fixed"],
  pon_unfixed: ["pon", "p_pon_no_yaku_fixed"],
  after_pon: ["pon", "after_pon_best_discard"],
  yakuless: ["pon", "yakuless_end_other"],
  not_genbutsu: ["defense", "p_not_genbutsu"],
  deal_in_riichi: ["defense", "deal_in_to_riichi"],
  // フィーバーのルールの卓だけの欄（behavior.jsonl の fever、学習の 91d6d9ed・2bac32d5。オーナー 2026-12-26）。riichi_fever_x_dama_han は出さない
  riichi_by_dama_han: ["fever", "riichi_by_dama_han"],
  riichi_opp_riichi: ["fever", "riichi_opp_riichi"],
  riichi_fever_ready: ["fever", "riichi_fever_ready"],
  nuki: ["fever", "nuki"],
  fever_rate: ["fever", "fever_rate"],
  wins_per_fever_kyoku: ["fever", "wins_per_fever_kyoku"],
  hora_rate: ["fever", "hora_rate"],
  deal_in_rate: ["fever", "deal_in_rate"],
  points_per_hora: ["fever", "points_per_hora"],
  loss_per_deal_in: ["fever", "loss_per_deal_in"],
};
const hasField = (r: Json, path: string[]): boolean => {
  let x: unknown = r;
  for (const k of path) {
    if (typeof x !== "object" || x === null || Array.isArray(x) || !(k in x)) return false;
    x = (x as Json)[k];
  }
  return true;
};

/** 設定の behavior_metrics（ルール → 出す指標の key の一覧）。形が違えば error。知らない key は unknown に（出さないだけ） */
export function parseBehaviorMetrics(v: unknown): { map: Record<string, string[]> | null; unknown: string[] } | { error: string } {
  if (v === undefined) return { map: null, unknown: [] };
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { error: "behavior_metrics must be an object: {\"<rules>\": [\"riichi\", ...]}" };
  const map: Record<string, string[]> = {};
  const unknown = new Set<string>();
  for (const [rules, list] of Object.entries(v)) {
    if (!Array.isArray(list) || !list.every((k) => typeof k === "string")) return { error: `behavior_metrics.${rules} must be a list of metric names` };
    map[rules] = list as string[];
    for (const k of list as string[]) if (!(k in BEHAVIOR_FIELDS)) unknown.add(k);
  }
  return { map, unknown: [...unknown] };
}

/** fever の欄（{n, p} か {n, mean} が並ぶ）から。欄がなければ undefined、欄があれば値（数でなければ null） */
function slimFever(f: unknown): FeverBehavior | undefined {
  if (!f || typeof f !== "object" || Array.isArray(f)) return undefined;
  const o = f as Json;
  const has = (k: string) => Object.hasOwn(o, k);
  const p = (v: unknown) => num(obj(v).p);
  const mean = (v: unknown) => num(obj(v).mean);
  const out: FeverBehavior = {};
  if (has("riichi_by_dama_han")) {
    const x = obj(o.riichi_by_dama_han);
    out.byDamaHan = { noYaku: p(x.no_yaku), oneHan: p(x.one_han), twoPlus: p(x.two_plus) };
  }
  if (has("riichi_opp_riichi")) {
    const x = obj(o.riichi_opp_riichi);
    out.oppRiichi = { opp: p(x.opp_riichi), none: p(x.no_opp_riichi) };
  }
  if (has("riichi_fever_ready")) {
    const x = obj(o.riichi_fever_ready);
    out.feverReady = { ready: p(x.fever_ready), none: p(x.no_fever) };
  }
  if (has("nuki")) {
    const x = obj(o.nuki);
    out.nuki = { "1m": p(x["1m"]), Fm: p(x.Fm), Bm: p(x.Bm), N: p(x.N), all: p(x.all) };
  }
  if (has("fever_rate")) out.feverRate = p(o.fever_rate);
  if (has("wins_per_fever_kyoku")) out.winsPerFeverKyoku = mean(o.wins_per_fever_kyoku);
  if (has("hora_rate")) out.horaRate = p(o.hora_rate);
  if (has("deal_in_rate")) out.dealInRate = p(o.deal_in_rate);
  if (has("points_per_hora")) out.pointsPerHora = mean(o.points_per_hora);
  if (has("loss_per_deal_in")) out.lossPerDealIn = mean(o.loss_per_deal_in);
  return out;
}

/** behavior.jsonl の1行から（RL_TRAINING §14.1 の欄）。list：この実験のルールの出す指標の一覧（なければ null：全部出す） */
export function slimBehavior(r: Json, list: readonly string[] | null = null): BehaviorRow | null {
  const update = num(r.update);
  if (update === null) return null;
  const ri = obj(r.riichi);
  const bw = obj(ri.by_wait);
  const dy = obj(ri.by_dama_yaku);
  const pon = obj(r.pon);
  const df = obj(r.defense);
  const show = list ? { show: list.filter((k) => k in BEHAVIOR_FIELDS && hasField(r, BEHAVIOR_FIELDS[k]!)) } : {};
  return {
    update,
    time: num(r.time),
    candidate: str(r.candidate),
    riichi: { p: num(ri.p_riichi), byWait: Object.fromEntries(["0-2", "3-4", "5-8", "9+"].map((k) => [k, num(bw[k])])), byDamaYaku: { yes: num(dy.yes), no: num(dy.no) } },
    tenpaiMaxWait: num(r.tenpai_max_wait),
    pon: { yakuFixed: num(pon.p_pon_yaku_fixed), noYakuFixed: num(pon.p_pon_no_yaku_fixed), afterPonBest: num(pon.after_pon_best_discard), yakulessEnd: num(pon.yakuless_end_other) },
    defense: { notGenbutsu: num(df.p_not_genbutsu), dealInToRiichi: num(df.deal_in_to_riichi) },
    // フィーバーの卓の行だけ（天鳳・雀魂の行は前と同じ形）
    ...(slimFever(r.fever) ? { fever: slimFever(r.fever)! } : {}),
    ...show,
  };
}

/** behavior_fever.jsonl の1行から（behavior.jsonl と同じ形の update・candidate・time・fever。fever の欄がなければ null） */
export function slimFeverRow(r: Json, list: readonly string[] | null = null): FeverRow | null {
  const update = num(r.update);
  const fever = slimFever(r.fever);
  if (update === null || !fever) return null;
  const show = list ? { show: list.filter((k) => k in BEHAVIOR_FIELDS && hasField(r, BEHAVIOR_FIELDS[k]!)) } : {};
  return { update, time: num(r.time), candidate: str(r.candidate), fever, ...show };
}

/** stage3_watch.jsonl の1行から（STAGE3_PLAN §6.4 の欄。値はそのまま） */
export function slimStage3(r: Json): Stage3Row | null {
  const update = num(r.update);
  if (update === null) return null;
  const lr = obj(obj(r.rank).last_retrain);
  const kf = obj(r.kita_first);
  const items = obj(r.yardsticks).items;
  const triplet = obj(Array.isArray(items) ? items.find((x) => obj(x).key === "honor_triplet_pon") : null);
  const split = triplet.split ? obj(triplet.split) : null;
  return {
    update,
    time: num(r.time),
    candidate: str(r.candidate),
    rank: { brier: num(lr.val_brier), ruleBrier: num(lr.rule_brier), accuracy: num(lr.val_accuracy), ruleAccuracy: num(lr.rule_accuracy), version: num(lr.version) },
    kita: { p: num(kf.p_kita_mean), argmax: num(kf.share_argmax_kita) },
    honorTriplet: split && { n: num(triplet.n), pon: num(obj(split.pon).share), daiminkan: num(obj(split.daiminkan).share), pass: num(obj(split.pass).share) },
  };
}

const pair = (v: unknown): [number, number] | null => {
  if (!Array.isArray(v) || v.length !== 2) return null;
  const a = num(v[0]);
  const b = num(v[1]);
  return a === null || b === null ? null : [a, b];
};
const diffCi = (v: unknown): DiffCi => {
  const o = obj(v);
  return { diff: num(o.diff), ci95: pair(o.ci95) };
};
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);

/** pillar1.jsonl の1行から（CURRICULUM_V2 §17.8 の柱 1。値はそのまま） */
export function slimPillar1(r: Json): Pillar1Row | null {
  const update = num(r.update);
  if (update === null) return null;
  const rb = r.rollback ? obj(r.rollback) : null;
  return {
    update,
    time: num(r.time),
    candidate: str(r.candidate),
    adoptedBefore: str(r.adopted_before),
    metric: str(r.metric),
    mode: str(r.mode),
    walls: num(r.walls),
    ...diffCi(r),
    adopted: bool(r.adopted),
    weakStreak: num(r.weak_streak),
    rollbackTo: rb ? num(rb.to_update) : null,
    p3After: num(r.p3_after),
    ...stageName(r),
  };
}

/** pillar2.jsonl の1行から（柱 2。slope は点がそろってから書かれる） */
export function slimPillar2(r: Json): Pillar2Row | null {
  const update = num(r.update);
  if (update === null) return null;
  const sa = r.self_avg ? obj(r.self_avg) : null;
  const rbt = obj(r.opponents).rulebot;
  const sl = r.slope ? obj(r.slope) : null;
  return {
    update,
    time: num(r.time),
    metric: str(r.metric),
    walls: num(r.walls),
    selfAvg: sa && { ...diffCi(sa), opponents: Array.isArray(sa.opponents) ? sa.opponents.filter((x): x is string => typeof x === "string") : [] },
    rulebot: rbt ? diffCi(rbt) : null,
    slope: sl && {
      points: Array.isArray(sl.points) ? sl.points.map(num).filter((x): x is number => x !== null) : [],
      slope: num(sl.slope),
      ci95: pair(sl.ci95),
      eps: num(sl.eps),
      stop: sl.stop === true,
      span: num(sl.span),
    },
    ...stageName(r),
  };
}

/** pillars/meta.json（③ の間だけ学習が書く span・p3_after・eps）。傾きの点の数は meta になければ config.json の eval.p2_points */
export function slimPillarMeta(meta: Json | null, config: Json | null): PillarMeta | null {
  const ev = obj(config?.eval);
  const points = num(meta?.points) ?? num(meta?.p2_points) ?? num(ev.p2_points);
  const scale = num(obj(config?.reward).score_scale);
  const scoreScale = scale !== null && scale > 0 ? scale : null;
  if (!meta && points === null && scoreScale === null) return null;
  return { span: num(meta?.span), p3After: num(meta?.p3_after), eps: num(meta?.eps), points, scoreScale };
}

/** rating_lineage.jsonl の1行から（RL_TRAINING §12.1 の欄） */
export function slimLineage(r: Json): LineageSnapshot | null {
  const update = num(r.update);
  if (update === null) return null;
  const mode = str(r.mode) ?? "sample";
  const pick = (v: unknown) => Object.fromEntries(Object.entries(obj(v)).filter((e): e is [string, number] => num(e[1]) !== null));
  const by_mode: Record<string, Record<string, number>> = {};
  for (const [k, v] of Object.entries(obj(r.by_mode))) by_mode[k] = pick(v);
  if (!by_mode[mode]) by_mode[mode] = pick(r.ratings);
  const runs = Array.isArray(r.runs) ? r.runs.filter((x): x is string => typeof x === "string") : [];
  const links = Object.fromEntries(Object.entries(obj(r.links)).filter((e): e is [string, string] => typeof e[1] === "string"));
  return { update, time: num(r.time), mode, runs, links, by_mode };
}

const SAMPLE_DIR = /^u(\d+)$/;
const SAMPLE_FILE = /^([A-Za-z0-9._-]+)\.(sample|greedy)\.mjlog\.jsonl$/;

interface SampleState {
  entry: SampleEntry;
  logPath: string;
  annotPath: string;
  logSize: number;
  annotSize: number;
  ready: boolean;
}

/**
 * runs/<実験名>/ を見張る。変わったものだけを ServerMessage にして send に渡す。
 * 牌譜は「最後の行が game_end」「注釈がある」「注釈の大きさが前の見回りから変わっていない」で書き終わったとみなす
 */
export class RunWatcher {
  readonly dir: string;
  private stats: JsonlTail;
  private evals: JsonlTail;
  private rating: JsonlTail;
  private curriculum: JsonlTail;
  private events: JsonlTail;
  /** watchdog.jsonl（学習の見張りの記録）。読むのは watchdog_end の行だけ（学習が終わったか・止めているかの帯。STREAM_UI §3.4） */
  private watchdog: JsonlTail;
  private behavior: JsonlTail;
  private lineage: JsonlTail;
  private behaviorRows = new Map<number, BehaviorRow>();
  private behaviorFever: JsonlTail;
  private feverRows = new Map<number, FeverRow>();
  private stage3: JsonlTail;
  private stage3Rows = new Map<number, Stage3Row>();
  private lineageLatest: LineageSnapshot | null = null;
  private pillar1: JsonlTail;
  private pillar2: JsonlTail;
  private pillar1Rows = new Map<number, Pillar1Row>();
  private pillar2Rows = new Map<number, Pillar2Row>();
  private pillarMeta: PillarMeta | null = null;
  /** score_scale が読めない知らせを出したか（1 回だけ） */
  private warnedScale = false;
  /** pillars/meta.json の最後に読んだ時刻（変わったら読み直す） */
  private metaMtime = -1;
  private config: Json | null = null;
  private eventRows: TrainingEvent[] = [];
  /** events.jsonl の行と watchdog.jsonl の watchdog_end の行（送る時は eventRows の後ろに並べる） */
  private eventFileRows: TrainingEvent[] = [];
  private watchdogRows: TrainingEvent[] = [];
  private statsRows = new Map<number, StatsRow>();
  private evalRows = new Map<number, EvalRow>();
  private ratingLatest: RatingSnapshot | null = null;
  private curriculumLatest: CurriculumState | null = null;
  private samples = new Map<string, SampleState>();
  name: string | null = null;
  /** 始まりのモデルの元（undefined：まだたどっていない。init_from の行が来たら 1 回だけたどって覚える） */
  private origin: ModelOrigin | null | undefined = undefined;

  /** index：実験の番号（指定の順）。withSamples：牌譜を見張るか（今の実験＝最後に指定したものだけ） */
  readonly index: number;
  readonly withSamples: boolean;
  /** 設定の behavior_metrics（ルール → 出す指標）。null なら全部出す */
  readonly behaviorMetrics: Record<string, string[]> | null;
  constructor(dir: string, index = 0, withSamples = true, behaviorMetrics: Record<string, string[]> | null = null) {
    this.dir = dir;
    this.index = index;
    this.withSamples = withSamples;
    this.behaviorMetrics = behaviorMetrics;
    this.stats = new JsonlTail(join(dir, "stats.jsonl"));
    this.evals = new JsonlTail(join(dir, "eval.jsonl"));
    this.rating = new JsonlTail(join(dir, "rating.jsonl"));
    this.curriculum = new JsonlTail(join(dir, "curriculum.jsonl"));
    this.events = new JsonlTail(join(dir, "events.jsonl"));
    this.watchdog = new JsonlTail(join(dir, "watchdog.jsonl"));
    this.behavior = new JsonlTail(join(dir, "behavior.jsonl"));
    this.behaviorFever = new JsonlTail(join(dir, "behavior_fever.jsonl"));
    this.stage3 = new JsonlTail(join(dir, "stage3_watch.jsonl"));
    this.lineage = new JsonlTail(join(dir, "rating_lineage.jsonl"));
    this.pillar1 = new JsonlTail(join(dir, "pillar1.jsonl"));
    this.pillar2 = new JsonlTail(join(dir, "pillar2.jsonl"));
  }

  /** 設定の behavior_metrics と config.json の env.rules：一覧があるルールなら一覧、なければ null（全部出す） */
  private behaviorList(): string[] | null {
    if (!this.behaviorMetrics) return null;
    const rules = str(obj(this.config?.env).rules);
    return rules !== null && Object.hasOwn(this.behaviorMetrics, rules) ? this.behaviorMetrics[rules]! : null;
  }

  /** 1回見回る。変わった分のメッセージを返す */
  poll(): ServerMessage[] {
    const out: ServerMessage[] = [];
    if (this.name === null) {
      try {
        this.config = obj(JSON.parse(readFileSync(join(this.dir, "config.json"), "utf8")));
        this.name = str(this.config.name);
      } catch {
        // まだない・書きかけ：次の見回りで読む
      }
    }
    const series = <T extends { update: number }>(tail: JsonlTail, map: Map<number, T>, slim: (r: Json) => T | null, type: "stats" | "eval") => {
      const { reset, rows } = tail.poll();
      if (reset) map.clear();
      const fresh: T[] = [];
      for (const r of rows) {
        const s = slim(r);
        if (!s) continue;
        // 再開で切り詰めて書き直した行（同じ更新の番号）は新しい方で置き換える
        map.set(s.update, s);
        fresh.push(s);
      }
      if (reset || fresh.length > 0) out.push({ type, run: this.index, reset, rows: reset ? [...map.values()] : fresh } as unknown as ServerMessage);
    };
    series(this.stats, this.statsRows, (r) => slimStats(r, this.config), "stats");
    series(this.evals, this.evalRows, slimEval, "eval");
    {
      const { reset, rows } = this.rating.poll();
      const last = rows.length > 0 ? slimRating(rows[rows.length - 1]!) : null;
      if (reset) this.ratingLatest = null;
      if (last) this.ratingLatest = last;
      if (reset || last) out.push({ type: "rating", run: this.index, latest: this.ratingLatest });
    }
    {
      const { reset, rows } = this.curriculum.poll();
      const r = rows.length > 0 ? rows[rows.length - 1]! : null;
      if (reset) this.curriculumLatest = null;
      for (const row of rows) {
        const update = num(row.update);
        if (update === null) continue;
        const stage = str(row.stage);
        const prev = this.curriculumLatest;
        // 段が変わったら「初めて達した行」を数え直す
        let reachedAt = prev && prev.stage === stage ? prev.reached_at : null;
        if (row.reached === true && !reachedAt) reachedAt = { update, time: num(row.time) };
        const cond = obj(row.conditions);
        const streak = num(cond.no_win_streak);
        this.curriculumLatest = {
          update,
          stage,
          target: str(row.target),
          reached: row.reached === true,
          reached_at: reachedAt,
          ...stageName(row),
          ...(streak !== null ? { gate: { noWinStreak: streak, needed: num(cond.gate_streak_needed), minUpdatesDone: typeof cond.min_updates_done === "boolean" ? cond.min_updates_done : null } } : {}),
        };
      }
      if (reset || r) out.push({ type: "curriculum", run: this.index, latest: this.curriculumLatest });
    }
    {
      const { reset: evReset, rows } = this.events.poll();
      if (evReset) this.eventFileRows = [];
      const freshEv = rows.flatMap((r): TrainingEvent[] => {
        const event = str(r.event);
        const to = num(r.to_update);
        const reason = str(r.reason);
        const by = str(r.by);
        return event
          ? [{ event, update: num(r.update), time: num(r.time), ...(event === "rollback" && to !== null ? { to_update: to } : {}), ...(event === "stop" && reason !== null ? { reason } : {}), ...(event === "stop" && by !== null ? { by } : {}) }]
          : [];
      });
      this.eventFileRows.push(...freshEv);
      // 見張りの終わりの行（status：done・interrupted・low_memory など。python/mjrl/src/mjrl/watchdog.py）
      const wd = this.watchdog.poll();
      if (wd.reset) this.watchdogRows = [];
      const freshWd = wd.rows.flatMap((r): TrainingEvent[] => {
        const status = str(r.status);
        return str(r.event) === "watchdog_end" ? [{ event: "watchdog_end", update: null, time: num(r.time), ...(status !== null ? { status } : {}) }] : [];
      });
      this.watchdogRows.push(...freshWd);
      const reset = evReset || wd.reset;
      this.eventRows = [...this.eventFileRows, ...this.watchdogRows];
      const fresh = [...freshEv, ...freshWd];
      if (reset || fresh.length > 0) out.push({ type: "events", run: this.index, reset, rows: reset ? this.eventRows : fresh });
      if (this.origin === undefined && fresh.some((e) => e.event === "init_from")) {
        this.origin = resolveOrigin(this.dir);
        out.push({ type: "origin", run: this.index, origin: this.origin });
      }
    }
    // 出す指標を選ぶ設定があるときは、ルール（config.json の env.rules）が読めるまで behavior.jsonl を読まない（読めた後に全部の行に一覧を付ける）
    if (!this.behaviorMetrics || this.config) {
      const { reset, rows } = this.behavior.poll();
      if (reset) this.behaviorRows.clear();
      const fresh: BehaviorRow[] = [];
      for (const r of rows) {
        const b = slimBehavior(r, this.behaviorList());
        if (!b) continue;
        this.behaviorRows.set(b.update, b);
        fresh.push(b);
      }
      if (reset || fresh.length > 0) out.push({ type: "behavior", run: this.index, reset, rows: reset ? [...this.behaviorRows.values()] : fresh });
      // ② の behavior_fever.jsonl（オーナー 2026-12-26。ないフィーバーの実験・天鳳の実験では何も出ない）
      const fv = this.behaviorFever.poll();
      if (fv.reset) this.feverRows.clear();
      const ff: FeverRow[] = [];
      for (const r of fv.rows) {
        const f = slimFeverRow(r, this.behaviorList());
        if (!f) continue;
        this.feverRows.set(f.update, f);
        ff.push(f);
      }
      if ((fv.reset && this.feverRows.size + ff.length > 0) || ff.length > 0) out.push({ type: "behaviorFever", run: this.index, reset: fv.reset, rows: fv.reset ? [...this.feverRows.values()] : ff });
    }
    {
      // ③ の見張り（stage3_watch.jsonl。③ の実験だけにある）
      const { reset, rows } = this.stage3.poll();
      if (reset) this.stage3Rows.clear();
      const fresh: Stage3Row[] = [];
      for (const r of rows) {
        const b = slimStage3(r);
        if (!b) continue;
        this.stage3Rows.set(b.update, b);
        fresh.push(b);
      }
      if (reset || fresh.length > 0) out.push({ type: "stage3", run: this.index, reset, rows: reset ? [...this.stage3Rows.values()] : fresh });
    }
    {
      // 柱の形の評価（CURRICULUM_V2 §17.8。pillar1.jsonl がある実験だけ）
      const pillar = <T extends { update: number }>(tail: JsonlTail, map: Map<number, T>, slim: (r: Json) => T | null, type: "pillar1" | "pillar2") => {
        const { reset, rows } = tail.poll();
        if (reset) map.clear();
        const fresh: T[] = [];
        for (const r of rows) {
          const s = slim(r);
          if (!s) continue;
          map.set(s.update, s);
          fresh.push(s);
        }
        if (reset || fresh.length > 0) out.push({ type, run: this.index, reset, rows: reset ? [...map.values()] : fresh } as unknown as ServerMessage);
      };
      pillar(this.pillar1, this.pillar1Rows, slimPillar1, "pillar1");
      pillar(this.pillar2, this.pillar2Rows, slimPillar2, "pillar2");
      if (this.pillar1Rows.size > 0 || this.pillar2Rows.size > 0) {
        const path = join(this.dir, "pillars", "meta.json");
        let mtime = 0;
        try {
          mtime = statSync(path).mtimeMs;
        } catch {
          // まだない：行の欄と config.json だけで
        }
        if (mtime !== this.metaMtime) {
          let meta: Json | null = null;
          try {
            if (mtime) meta = obj(JSON.parse(readFileSync(path, "utf8")));
          } catch {
            // 書きかけ：次の見回りで読み直す
            mtime = -1;
          }
          this.metaMtime = mtime;
          const next = slimPillarMeta(meta, this.config);
          if (JSON.stringify(next) !== JSON.stringify(this.pillarMeta)) {
            this.pillarMeta = next;
            out.push({ type: "pillarMeta", run: this.index, meta: this.pillarMeta });
          }
          // fever_score の行があるのに score_scale が読めない：画面は記録の名前のまま出すので、知らせる（2026-12-26 オーナー）
          if (!this.warnedScale && !this.pillarMeta?.scoreScale && [...this.pillar1Rows.values()].some((r) => r.metric === "fever_score")) {
            this.warnedScale = true;
            console.warn(`注意：${this.dir} の config.json に reward.score_scale がないので、評価の fever_score を記録の名前のまま出します`);
          }
        }
      }
    }
    {
      const { reset, rows } = this.lineage.poll();
      const last = rows.length > 0 ? slimLineage(rows[rows.length - 1]!) : null;
      if (reset) this.lineageLatest = null;
      if (last) this.lineageLatest = last;
      if (reset || last) out.push({ type: "lineage", run: this.index, latest: this.lineageLatest });
    }
    if (this.withSamples && this.pollSamples()) out.push({ type: "samples", list: this.sampleList() });
    return out;
  }

  /** 接続したばかりの画面に送る、今の全部 */
  snapshot(): ServerMessage[] {
    const i = this.index;
    return [
      { type: "stats", run: i, reset: true, rows: [...this.statsRows.values()] },
      { type: "eval", run: i, reset: true, rows: [...this.evalRows.values()] },
      { type: "rating", run: i, latest: this.ratingLatest },
      { type: "curriculum", run: i, latest: this.curriculumLatest },
      { type: "events", run: i, reset: true, rows: this.eventRows },
      { type: "behavior", run: i, reset: true, rows: [...this.behaviorRows.values()] },
      ...(this.feverRows.size > 0 ? [{ type: "behaviorFever", run: i, reset: true, rows: [...this.feverRows.values()] } as ServerMessage] : []),
      { type: "stage3", run: i, reset: true, rows: [...this.stage3Rows.values()] },
      { type: "pillar1", run: i, reset: true, rows: [...this.pillar1Rows.values()] },
      { type: "pillar2", run: i, reset: true, rows: [...this.pillar2Rows.values()] },
      { type: "pillarMeta", run: i, meta: this.pillarMeta },
      { type: "lineage", run: i, latest: this.lineageLatest },
      { type: "origin", run: i, origin: this.origin ?? null },
      ...(this.withSamples ? [{ type: "samples", list: this.sampleList() } as ServerMessage] : []),
    ];
  }

  sampleList(): SampleEntry[] {
    const ready = [...this.samples.values()].filter((s) => s.ready).map((s) => s.entry);
    // 同じ選び方・同じ名前（牌山の種）が、いくつの更新にあるか
    const seen = new Map<string, Set<number>>();
    for (const e of ready) {
      const k = `${e.mode}:${e.game}`;
      seen.set(k, (seen.get(k) ?? new Set()).add(e.update));
    }
    for (const e of ready) {
      const token = /(^|[._-])(same|fixed)([._-]|$)/i.test(e.game) ? "same" : /(^|[._-])(fresh|new)([._-]|$)/i.test(e.game) ? "new" : null;
      e.wall = token ?? ((seen.get(`${e.mode}:${e.game}`)?.size ?? 0) > 1 ? "same" : "new");
    }
    return ready.sort((a, b) => b.update - a.update || a.game.localeCompare(b.game));
  }

  /** 牌譜の中身（id は sampleList にあるものだけ。それ以外は null） */
  readSample(id: string, kind: "log" | "annot"): string | null {
    const s = this.samples.get(id);
    if (!s || !s.ready) return null;
    try {
      return readFileSync(kind === "log" ? s.logPath : s.annotPath, "utf8");
    } catch {
      return null;
    }
  }

  private pollSamples(): boolean {
    const root = join(this.dir, "samples");
    if (!existsSync(root)) return false;
    let changed = false;
    let dirs: string[] = [];
    try {
      dirs = readdirSync(root).filter((d) => SAMPLE_DIR.test(d));
    } catch {
      return false;
    }
    for (const d of dirs) {
      const update = Number(SAMPLE_DIR.exec(d)![1]);
      let files: string[] = [];
      try {
        files = readdirSync(join(root, d));
      } catch {
        continue;
      }
      for (const f of files) {
        const m = SAMPLE_FILE.exec(f);
        if (!m) continue;
        const id = `${d}/${m[1]}.${m[2]}`;
        let s = this.samples.get(id);
        if (s?.ready) continue;
        const logPath = join(root, d, f);
        const annotPath = join(root, d, `${m[1]}.${m[2]}.annot.jsonl`);
        if (!s) {
          s = { entry: { id, update, mode: m[2] as Mode, game: m[1]!, time: 0 }, logPath, annotPath, logSize: -1, annotSize: -1, ready: false };
          this.samples.set(id, s);
        }
        let logSize: number;
        let annotSize: number;
        let mtime: number;
        try {
          const st = statSync(logPath);
          logSize = st.size;
          mtime = st.mtimeMs;
          annotSize = statSync(annotPath).size;
        } catch {
          continue;
        }
        const stable = logSize === s.logSize && annotSize === s.annotSize;
        s.logSize = logSize;
        s.annotSize = annotSize;
        if (!stable || logSize === 0 || annotSize === 0) continue;
        if (!endsWithGameEnd(logPath)) continue;
        s.entry.time = mtime / 1000;
        s.ready = true;
        changed = true;
      }
    }
    return changed;
  }
}

/** 牌譜の最後の行が game_end で、改行で終わっている（書き終わった）か */
function endsWithGameEnd(path: string): boolean {
  try {
    const text = readFileSync(path, "utf8");
    if (!text.endsWith("\n")) return false;
    const lines = text.trimEnd().split("\n");
    const last = JSON.parse(lines[lines.length - 1]!) as Json;
    return last.type === "game_end";
  } catch {
    return false;
  }
}
