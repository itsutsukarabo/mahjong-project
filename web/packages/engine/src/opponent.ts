// 相手の打ち手の受け口（GAME_PROTOCOL §6）：席の観測を受け取り、行動（AI・ボットの表記）を返す。
// G1 は RuleBot、G3 で学習したモデル（ONNX、docs/spec/ONNX_EXPORT.md）を足した。どれも Worker の中で動く（メインのスレッドを止めない）。
import * as ort from "onnxruntime-web/wasm";
import ortWasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";

/**
 * mj-features の観測（GameSession.observation）：選択肢と、モデルの入力の全部（ONNX_EXPORT §2.1）。
 * 観測を作るのは mj-features だけ（D-043）。ここでは型付きの配列に詰めるだけ
 */
export interface Observation {
  seat: number;
  choices: string[];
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

export interface Opponent {
  readonly name: string;
  choose(input: OpponentInput): Promise<string>;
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
  observation: { max_events: number };
}

export type Selection = "greedy" | "sample";

let ortReady = false;
function setupOrt(): void {
  if (ortReady) return;
  // 1 スレッド（SharedArrayBuffer・cross-origin isolation が要らない）。WASM のファイルは Vite が写した URL から
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = { wasm: ortWasmUrl };
  ortReady = true;
}

/** 1 行の入力（名前 → 配列） */
export type Row = Record<string, ArrayLike<number> | ArrayLike<boolean> | BigInt64Array>;

/** manifest の入力の型と形のとおりにテンソルを作る（形の "batch" は 1） */
export function toFeeds(manifest: ModelManifest, row: Row): Record<string, ort.Tensor> {
  const feeds: Record<string, ort.Tensor> = {};
  for (const inp of manifest.inputs) {
    const dims = inp.shape.map((d) => (typeof d === "number" ? d : 1));
    const v = row[inp.name];
    if (v === undefined) throw new Error(`input ${inp.name} is missing`);
    switch (inp.dtype) {
      case "float32":
        feeds[inp.name] = new ort.Tensor("float32", v instanceof Float32Array ? v : Float32Array.from(v as ArrayLike<number>), dims);
        break;
      case "int16":
        feeds[inp.name] = new ort.Tensor("int16", v instanceof Int16Array ? v : Int16Array.from(v as ArrayLike<number>), dims);
        break;
      case "int32":
        feeds[inp.name] = new ort.Tensor("int32", v instanceof Int32Array ? v : Int32Array.from(v as ArrayLike<number>), dims);
        break;
      case "int64":
        feeds[inp.name] = new ort.Tensor("int64", v instanceof BigInt64Array ? v : BigInt64Array.from(Array.from(v as ArrayLike<number>, (x) => BigInt(x))), dims);
        break;
      case "bool":
        feeds[inp.name] = new ort.Tensor("bool", v instanceof Uint8Array ? v : Uint8Array.from(v as ArrayLike<boolean>, (x) => (x ? 1 : 0)), dims);
        break;
      default:
        throw new Error(`input ${inp.name}: dtype ${inp.dtype}`);
    }
  }
  return feeds;
}

/** 打ち手が使うモデルの口（OnnxModel。テストでは差し替える） */
export interface PolicyModel {
  readonly manifest: ModelManifest;
  logits(row: Row): Promise<Float32Array>;
}

/** 読み込んだモデル（同じモデルは 1 つの InferenceSession を席どうしで使い回す） */
export class OnnxModel implements PolicyModel {
  private constructor(
    readonly id: string,
    readonly manifest: ModelManifest,
    private readonly session: ort.InferenceSession,
  ) {}

  /** base：モデルのフォルダの URL（…/models/<id>/）。manifest と model.onnx を読む */
  static async load(id: string, base: string): Promise<OnnxModel> {
    setupOrt();
    const manifest = (await (await fetch(new URL("manifest.json", base))).json()) as ModelManifest;
    const res = await fetch(new URL("model.onnx", base));
    if (!res.ok) throw new Error(`model ${id}: model.onnx ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const session = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
    return new OnnxModel(id, manifest, session);
  }

  /** logits（325 個。使えない行動は −1e9） */
  async logits(row: Row): Promise<Float32Array> {
    const out = await this.session.run(toFeeds(this.manifest, row));
    const name = this.manifest.outputs[0]?.name ?? "logits";
    return out[name]!.data as Float32Array;
  }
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
    private readonly actionName: (id: number) => string,
    private readonly timing: Timing,
  ) {
    this.name = `${model.manifest.experiment}@u${model.manifest.update}`;
  }

  async choose(input: OpponentInput): Promise<string> {
    const t0 = performance.now();
    const o = input.observation();
    const lg = await this.model.logits(observationRow(o));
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
    const a = this.actionName(pick);
    if (!input.choices.includes(a)) throw new Error(`${this.name} chose ${a}, not a choice (${input.choices.join(" ")})`);
    this.timing.add(performance.now() - t0);
    return a;
  }
}
