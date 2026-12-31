// 打ち手の受け口（GAME_PROTOCOL §6）のうち、推論の部品（onnxruntime-web）に触らない所：観測・打ち手・手の選び方。
// 画面の Worker（opponent.ts）と、オンライン対戦のサーバー（推論は別のスレッド。GAME_UI §10.2.19）が同じものを使う
/**
 * mj-features の観測（GameSession.observation）：選択肢と、モデルの入力の全部（ONNX_EXPORT §2.1）。
 * 観測を作るのは mj-features だけ（D-043）。ここでは型付きの配列に詰めるだけ
 */
export interface Observation {
  seat: number;
  choices: string[];
  /**
   * 選択肢の全部に行動の番号がない時だけ（広い卓の、鳴いた後のフィ萬・バ萬の手出しなど）：方策に渡さずに打つ手（一番小さい手。学習の drop_idless と同じ）。
   * この時、下のモデルの入力はない
   */
  auto?: string;
  policy: number[];
  /** MAX_EVENTS × 6（足りない行は −1） */
  events: number[];
  events_len: number;
  mask: boolean[];
  cand_x: number[];
  cand_waits: number[];
  opp_facts: number[];
  table_facts: number[];
  /** 相手ごとの足した事実（3 × 40、③ のモデルから。manifest の inputs にあるモデルにだけ渡す：toFeeds は manifest の入力だけを作る） */
  opp_facts_ext: number[];
  /**
   * 観測の版 3 の足した配列とフィーバーの事実（広い卓〔フィーバー三麻〕だけ。mj-wasm の ModelInputs::observe_for。fever2b のモデル、2026-12-31）。
   * tile_x3・act_x3 は小数で届き、manifest の型（float16）に toInputs が直す
   */
  state_x3?: number[];
  events_x?: number[];
  tile_ids3?: number[];
  tile_x3?: number[];
  act_x3?: number[];
  fever_x?: number[];
}

export interface OpponentInput {
  seat: number;
  /** 選択肢（AI・ボットの表記、DECISION_POINTS §5）。返すのはこのどれか */
  choices: string[];
  /** 観測（使う打ち手だけが呼ぶ） */
  observation(): Observation;
  /** 抽選に使う乱数（0 以上 1 未満）。対局の種・席・判断の番号から決まる（GameSession.sample_unit。GAME_PROTOCOL §6） */
  random(): number;
}

/** 推論の内わけ（サーバーの推論の糸の中で測る。run_ms：推論、queue_ms：前の頼みの推論を待った時間。GAME_PROTOCOL §5.4） */
export interface InferStats {
  run_ms: number;
  queue_ms: number;
}

export interface Opponent {
  readonly name: string;
  choose(input: OpponentInput): Promise<string>;
  /** 直前の choose の推論の内わけ（測れる打ち手だけ：サーバーの推論の糸を使う打ち手。1 人の対局の打ち手にはない） */
  lastStats?(): InferStats | null;
}

/** エンジンの中の RuleBot（mj-bots）。観測は使わない */
export class RuleBotOpponent implements Opponent {
  readonly name = "RuleBot";
  constructor(private readonly rulebot: (seat: number) => string) {}

  async choose(input: OpponentInput): Promise<string> {
    return this.rulebot(input.seat);
  }
}

/** manifest.json のうち、ここで使う所（ONNX_EXPORT §2） */
export interface ModelManifest {
  experiment: string;
  update: number;
  inputs: { name: string; dtype: string; shape: (string | number)[] }[];
  outputs: { name: string }[];
  /** 行動の数（325：今の卓、370：広い卓）。観測の mask・logits の長さで、番号 → 表記の表もこの数で選ぶ（actionName の 2 つ目） */
  actions: { count: number };
  observation: { max_events: number };
}

export type Selection = "greedy" | "sample";

/** 1 行の入力（名前 → 配列） */
export type Row = Record<string, ArrayLike<number> | ArrayLike<boolean> | BigInt64Array>;

/** 入力 1 つ（型付きの配列にしたもの。別のスレッドにもこのまま渡せる） */
export interface Input {
  dtype: string;
  /** float16 は半精度のビット（Uint16Array）、int8 は Int8Array */
  data: Float32Array | Int16Array | Int32Array | BigInt64Array | Uint8Array | Uint16Array | Int8Array;
  dims: number[];
}

/** manifest の入力の型と形のとおりに並べる（形の "batch" は 1） */
export function toInputs(manifest: ModelManifest, row: Row): Record<string, Input> {
  const out: Record<string, Input> = {};
  for (const inp of manifest.inputs) {
    const dims = inp.shape.map((d) => (typeof d === "number" ? d : 1));
    const v = row[inp.name];
    if (v === undefined) throw new Error(`input ${inp.name} is missing`);
    let data: Input["data"];
    switch (inp.dtype) {
      case "float32":
        data = v instanceof Float32Array ? v : Float32Array.from(v as ArrayLike<number>);
        break;
      case "int16":
        data = v instanceof Int16Array ? v : Int16Array.from(v as ArrayLike<number>);
        break;
      case "int32":
        data = v instanceof Int32Array ? v : Int32Array.from(v as ArrayLike<number>);
        break;
      case "int64":
        data = v instanceof BigInt64Array ? v : BigInt64Array.from(Array.from(v as ArrayLike<number>, (x) => BigInt(x)));
        break;
      case "int8":
        data = v instanceof Int8Array ? v : Int8Array.from(v as ArrayLike<number>);
        break;
      case "float16":
        // Uint16Array はもう半精度のビット（fixture の列）。数の配列は最も近い偶数へ丸める（mj-wasm の round_f16 と同じ）
        data = v instanceof Uint16Array ? v : Uint16Array.from(v as ArrayLike<number>, f32ToF16);
        break;
      case "bool":
        data = v instanceof Uint8Array ? v : Uint8Array.from(v as ArrayLike<boolean>, (x) => (x ? 1 : 0));
        break;
      default:
        throw new Error(`input ${inp.name}: dtype ${inp.dtype}`);
    }
    out[inp.name] = { dtype: inp.dtype, data, dims };
  }
  return out;
}

const f32buf = new Float32Array(1);
const u32buf = new Uint32Array(f32buf.buffer);
/** f32 → IEEE 754 の半精度のビット（最も近い偶数への丸め） */
export function f32ToF16(x: number): number {
  f32buf[0] = x;
  const b = u32buf[0]!;
  const sign = (b >>> 16) & 0x8000;
  const e = ((b >>> 23) & 0xff) - 127 + 15;
  const m = b & 0x7fffff;
  if (Number.isNaN(x)) return 0x7e00;
  if (e >= 0x1f) return sign | 0x7c00;
  if (e <= 0) {
    if (e < -10) return sign;
    const mm = m | 0x800000;
    const shift = 14 - e;
    const half = 1 << (shift - 1);
    let v = mm >>> shift;
    const rest = mm & ((1 << shift) - 1);
    if (rest > half || (rest === half && (v & 1) === 1)) v += 1;
    return sign | v;
  }
  let v = (e << 10) | (m >>> 13);
  const rest = m & 0x1fff;
  if (rest > 0x1000 || (rest === 0x1000 && (v & 1) === 1)) v += 1;
  return sign | v;
}

/** 打ち手が使うモデルの口（OnnxModel。テストでは差し替える） */
export interface PolicyModel {
  readonly manifest: ModelManifest;
  logits(row: Row): Promise<Float32Array>;
}

/** 観測 → 1 行の入力 */
export function observationRow(o: Observation): Row {
  return {
    policy: o.policy,
    events: o.events,
    events_len: [o.events_len],
    mask: o.mask,
    cand_x: o.cand_x,
    cand_waits: o.cand_waits,
    opp_facts: o.opp_facts,
    table_facts: o.table_facts,
    opp_facts_ext: o.opp_facts_ext,
    // 広い卓のモデルの入力（ない時は入れない：toInputs は manifest にある入力だけを作り、ないものはエラーにする）
    ...(o.state_x3 ? { state_x3: o.state_x3, events_x: o.events_x!, tile_ids3: o.tile_ids3!, tile_x3: o.tile_x3!, act_x3: o.act_x3!, fever_x: o.fever_x! } : {}),
  };
}

/** 1 回の判断にかかった時間（ms：観測を作る・推論・選ぶ の合計）の記録 */
export class Timing {
  readonly ms: number[] = [];
  add(v: number): void {
    this.ms.push(v);
  }
  summary(): { count: number; mean: number; p95: number; max: number } {
    const s = [...this.ms].sort((a, b) => a - b);
    const n = s.length;
    return {
      count: n,
      mean: n ? s.reduce((a, b) => a + b, 0) / n : 0,
      p95: n ? s[Math.min(n - 1, Math.floor(0.95 * n))]! : 0,
      max: n ? s[n - 1]! : 0,
    };
  }
}

/**
 * 学習したモデルの打ち手。観測（mj-features）をモデルに入れ、使える行動の中から選ぶ：
 * greedy は logits の一番大きい行動（既定）、sample は softmax の確率で抽選。番号 → 表記はエンジン（actionName）
 */
export class OnnxOpponent implements Opponent {
  readonly name: string;
  constructor(
    private readonly model: PolicyModel,
    private readonly selection: Selection,
    private readonly actionName: (id: number, count: number) => string,
    private readonly timing: Timing,
  ) {
    this.name = `${model.manifest.experiment}@u${model.manifest.update}`;
  }

  async choose(input: OpponentInput): Promise<string> {
    const t0 = performance.now();
    const o = input.observation();
    if (o.auto !== undefined) {
      if (!input.choices.includes(o.auto)) throw new Error(`${this.name}: ${o.auto} is not a choice (${input.choices.join(" ")})`);
      this.timing.add(performance.now() - t0);
      return o.auto;
    }
    // 観測の幅（ルールの卓の行動の数）と、モデルの行動の数が同じこと（確かめは model_check。違えば選ばずに止める）
    const count = this.model.manifest.actions.count;
    if (o.mask.length !== count) throw new Error(`${this.name}: the mask has ${o.mask.length} actions, the model ${count}`);
    const lg = await this.model.logits(observationRow(o));
    if (lg.length < count) throw new Error(`${this.name}: ${lg.length} logits for ${count} actions`);
    const legal: number[] = [];
    o.mask.forEach((m, i) => {
      if (m) legal.push(i);
    });
    let pick = legal[0]!;
    if (this.selection === "greedy") {
      for (const i of legal) if (lg[i]! > lg[pick]!) pick = i;
    } else {
      const mx = Math.max(...legal.map((i) => lg[i]!));
      const w = legal.map((i) => Math.exp(lg[i]! - mx));
      let r = input.random() * w.reduce((a, b) => a + b, 0);
      for (let j = 0; j < legal.length; j++) {
        r -= w[j]!;
        if (r <= 0) {
          pick = legal[j]!;
          break;
        }
      }
    }
    const a = this.actionName(pick, count);
    if (!input.choices.includes(a)) throw new Error(`${this.name} chose ${a}, not a choice (${input.choices.join(" ")})`);
    this.timing.add(performance.now() - t0);
    return a;
  }
}
