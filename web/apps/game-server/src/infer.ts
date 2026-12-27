// 推論だけをするスレッド（GAME_UI §10.2.19）。1 手に数十 ms かかるので、受け口と局を進めるスレッドから分ける。
// 牌も席も知らない：入力の配列を受け取り、logits を返すだけ。どの手にするかは @mj/engine の OnnxOpponent（画面の Worker と同じ）
import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import * as ort from "onnxruntime-web/wasm";

interface Input {
  dtype: string;
  data: Float32Array;
  dims: number[];
}
export interface InferSetup {
  wasm: string;
  models: { file: string; output: string; warmup: Record<string, Input> }[];
}
export interface InferJob {
  n: number;
  model: number;
  inputs: Record<string, Input>;
}
/**
 * ready（全部のモデルを読み、1 回ずつ動かした）か、1 つの頼みの答え。run_ms：session.run の時間、queue_ms：頼みを受けてから推論を始めるまでの待ち
 * （前の頼みの推論を待った時間。どちらもこの糸の中で測る。GAME_PROTOCOL §5.4 の run_ms・queue_ms）
 */
export type InferReply = { ready: true } | { n: number; logits: Float32Array; run_ms: number; queue_ms: number } | { n: number; error: string };

const { wasm, models } = workerData as InferSetup;
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmBinary = readFileSync(wasm).buffer as ArrayBuffer;

const sessions: ort.InferenceSession[] = [];
async function run(model: number, inputs: InferJob["inputs"]): Promise<Float32Array> {
  const feeds = Object.fromEntries(Object.entries(inputs).map(([k, x]) => [k, new ort.Tensor(x.dtype as "float32", x.data, x.dims)]));
  const out = await sessions[model]!.run(feeds);
  return out[models[model]!.output]!.data as Float32Array;
}

// 読めない・動かないモデルは、ここで例外になってスレッドが終わる（サーバーは起動しない）
for (const [i, m] of models.entries()) {
  sessions.push(await ort.InferenceSession.create(new Uint8Array(readFileSync(m.file)), { executionProviders: ["wasm"], graphOptimizationLevel: "all" }));
  await run(i, m.warmup);
}
const port = parentPort!;
const reply = (m: InferReply) => port.postMessage(m);
// 1 つずつ順に（session は同時に動かせない）
let last: Promise<void> = Promise.resolve();
port.on("message", ({ n, model, inputs }: InferJob) => {
  const got = performance.now();
  last = last.then(async () => {
    const start = performance.now();
    const logits = await run(model, inputs);
    return { logits, run_ms: performance.now() - start, queue_ms: start - got };
  }).then(
    (r) => reply({ n, ...r }),
    (e: unknown) => reply({ n, error: e instanceof Error ? e.message : String(e) }),
  );
});
reply({ ready: true });
