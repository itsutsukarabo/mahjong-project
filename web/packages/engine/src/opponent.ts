// 相手の打ち手の受け口（GAME_PROTOCOL §6）：席の観測を受け取り、行動（AI・ボットの表記）を返す。
// G1 は RuleBot、G3 で学習したモデル（ONNX、docs/spec/ONNX_EXPORT.md）を足した。どれも Worker の中で動く（メインのスレッドを止めない）。
// ここは推論の部品（onnxruntime-web）を使う所だけ。ほかは policy.ts
import * as ort from "onnxruntime-web/wasm";
import ortWasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import { type ModelManifest, type PolicyModel, type Row, toInputs } from "./policy";

export * from "./policy";

let ortReady = false;
function setupOrt(): void {
  if (ortReady) return;
  // 1 スレッド（SharedArrayBuffer・cross-origin isolation が要らない）。WASM のファイルは Vite が写した URL から
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = { wasm: ortWasmUrl };
  ortReady = true;
}

/** manifest の入力の型と形のとおりにテンソルを作る */
export function toFeeds(manifest: ModelManifest, row: Row): Record<string, ort.Tensor> {
  return Object.fromEntries(Object.entries(toInputs(manifest, row)).map(([k, { dtype, data, dims }]) => [k, new ort.Tensor(dtype as "float32", data as Float32Array, dims)]));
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
