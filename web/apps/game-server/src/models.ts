// サーバーで動かす学習したモデル（GAME_UI §10.2.19）。MJ_GS_MODELS のフォルダの下の、manifest.json と model.onnx のあるフォルダ 1 つがモデル 1 つ。
// 替えるときは、フォルダの中身を替えて起動し直すだけ（コードにモデルの名前を書かない）。使える対局の形は、manifest からエンジンが決める。
// 1 つでもおかしければ起動しない（黙って RuleBot だけで動かさない）
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { GAME_RULES } from "@mj/engine/game-protocol";
import type { ModelFit, ServerModel, RoomRules } from "@mj/engine/online";
import { type InferStats, type ModelManifest, OnnxOpponent, type Opponent, type Row, Timing, toInputs } from "@mj/engine/policy";
import type { AiDone } from "@mj/engine/table-loop";
import { action_name } from "@mj/engine/wasm";
import { detailOf, modelProblems } from "./engine.ts";
import type { InferJob, InferReply, InferSetup } from "./infer.ts";

/** 同時に載せる数の上限（メモリ：GAME_UI §10.2.19） */
export const MODELS_MAX = 2;
/** 1 回の推論を待つ上限。超えたら壊れたとみなす */
const INFER_MAX_MS = 10_000;

/** 推論できなかった（対局は止める） */
export class InferError extends Error {}
/** 推論の糸の 1 つの答え（logits と、糸の中で測った内わけ） */
type Inferred = { logits: Float32Array } & InferStats;

interface Loaded {
  id: string;
  /** manifest.json の本文（エンジンの model_check_rules に渡す） */
  text: string;
  manifest: ModelManifest;
  file: string;
}

const here = dirname(fileURLToPath(import.meta.url));
/** まとめた形では隣の .js、手元の TS のままなら .ts */
const entry = existsSync(join(here, "infer.js")) ? join(here, "infer.js") : join(here, "infer.ts");
const ORT_WASM = "ort-wasm-simd-threaded.wasm";
const ortWasm = () => (existsSync(join(here, ORT_WASM)) ? join(here, ORT_WASM) : createRequire(import.meta.url).resolve(`onnxruntime-web/${ORT_WASM}`));

/** 起動の時に確かめる形：基本ごとの、長さだけを変えたルール（持ち時間なしのまま。打ち方に効かない：GAME_RULES_EDIT §3） */
const FORMS: RoomRules[] = GAME_RULES.flatMap((base) => ["single", "tonpuu", "hanchan"].map((l) => detailOf(base, l))).filter((x): x is RoomRules => typeof x !== "string");

/** フォルダのモデルを調べる（まだ読み込まない）。使えないものがあれば例外 */
export function findModels(dir: string): Loaded[] {
  const at = readdirSync(dir).filter((d) => existsSync(join(dir, d, "manifest.json"))).sort();
  if (at.length === 0) throw new Error("MJ_GS_MODELS has no model (a folder with manifest.json and model.onnx)");
  if (at.length > MODELS_MAX) throw new Error(`MJ_GS_MODELS has ${at.length} models (${at.join(", ")}): at most ${MODELS_MAX}`);
  const out = at.map((d): Loaded => {
    const text = readFileSync(join(dir, d, "manifest.json"), "utf8");
    // どの基本・長さ（詳細設定なし）でも打てないモデルは、置き間違い
    const tried = FORMS.map((f) => modelProblems(text, f));
    if (tried.every((p) => p.length > 0)) throw new Error(`model ${d} cannot be used in any game: ${tried[0]!.join("; ")}`);
    const manifest = JSON.parse(text) as ModelManifest & { onnx?: { sha256?: string } };
    const file = join(dir, d, "model.onnx");
    const sha = createHash("sha256").update(readFileSync(file)).digest("hex");
    // 写し間違い（前の model.onnx が残っているなど）
    if (manifest.onnx?.sha256 !== sha) throw new Error(`model ${d}: model.onnx is not the file of its manifest.json`);
    return { id: `${manifest.experiment}@u${manifest.update}`, text, manifest, file };
  });
  if (new Set(out.map((m) => m.id)).size !== out.length) throw new Error(`MJ_GS_MODELS has ${out[0]!.id} twice`);
  return out;
}

/** 場面ごとの、AI の判断の時間と、待ちを超えた回数（サーバーの中だけ。起動してからの合計） */
export class AiWaits {
  readonly scenes = { turn: { n: 0, over: 0, over_max_ms: 0, ms: new Timing() }, call: { n: 0, over: 0, over_max_ms: 0, ms: new Timing() } };
  add({ scene, ms, over_ms }: AiDone): void {
    const x = this.scenes[scene];
    x.n++;
    // 長く動かしても増え続けないよう、時間は新しい 1 万回だけ覚える
    if (x.ms.ms.length >= 10_000) x.ms.ms.shift();
    x.ms.add(ms);
    if (over_ms <= 0) return;
    x.over++;
    x.over_max_ms = Math.max(x.over_max_ms, over_ms);
  }
  summary(): Record<"turn" | "call", { n: number; over: number; over_max_ms: number; mean_ms: number; p95_ms: number; max_ms: number }> {
    const r = (v: number) => Math.round(v * 10) / 10;
    const one = (x: (typeof this.scenes)["turn"]) => {
      const t = x.ms.summary();
      return { n: x.n, over: x.over, over_max_ms: r(x.over_max_ms), mean_ms: r(t.mean), p95_ms: r(t.p95), max_ms: r(t.max) };
    };
    return { turn: one(this.scenes.turn), call: one(this.scenes.call) };
  }
}

export class Models {
  readonly waits = new AiWaits();
  private readonly loaded: Loaded[];
  private readonly worker: Worker;
  private readonly pending = new Map<number, { resolve: (x: Inferred) => void; reject: (e: Error) => void }>();
  private n = 0;
  private readonly checked = new Map<string, string[]>();
  private broken: InferError | null = null;

  private constructor(loaded: Loaded[], worker: Worker) {
    this.loaded = loaded;
    this.worker = worker;
    worker.on("message", (m: InferReply) => {
      if ("ready" in m) return;
      const p = this.pending.get(m.n);
      this.pending.delete(m.n);
      if ("error" in m) p?.reject(new InferError(m.error));
      else p?.resolve({ logits: m.logits, run_ms: m.run_ms, queue_ms: m.queue_ms });
    });
    worker.on("error", (e) => this.fail(e instanceof Error ? e : new Error(String(e))));
    worker.on("exit", (c) => this.fail(new Error(`the inference thread ended (${c})`)));
  }

  /** 調べて、別のスレッドに全部読み込み、1 回ずつ動かすまで待つ */
  static async load(dir: string): Promise<Models> {
    const loaded = findModels(dir);
    const setup: InferSetup = {
      wasm: ortWasm(),
      models: loaded.map(({ file, manifest }) => ({ file, output: manifest.outputs[0]?.name ?? "logits", warmup: warmup(manifest) as InferJob["inputs"] })),
    };
    const worker = new Worker(entry, { workerData: setup });
    // 読み終わる前の失敗は、ここで起動を止める（終わった後の失敗は constructor の受け口が見る）
    await new Promise<void>((resolve, reject) => {
      const why = (what: string) => reject(new Error(`the models cannot be run: ${what}`));
      worker.once("message", () => resolve());
      worker.once("error", (e) => why(e instanceof Error ? e.message : String(e)));
      worker.once("exit", (c) => why(`exit ${c}`));
    });
    return new Models(loaded, worker);
  }

  /** 部屋を作る人に見せる一覧（壊れた後は空） */
  get list(): ServerModel[] {
    return this.broken ? [] : this.loaded.map(({ id }) => ({ id }));
  }

  /** そのルールで、モデルごとに使えるか（部屋の様子の models。壊れた後は空） */
  fits(rules: RoomRules): ModelFit[] {
    return this.broken ? [] : this.loaded.map(({ id }) => ({ id, problems: this.problems(id, rules) }));
  }

  /** そのルールで使えない理由のキー（使えるなら空。同じルールは覚えておく：部屋の様子を送るたびに確かめ直さない） */
  problems(id: string, rules: RoomRules): string[] {
    const m = this.loaded.find((x) => x.id === id);
    if (!m) return ["no such model on the server"];
    const k = `${id}\n${JSON.stringify(rules)}`;
    let p = this.checked.get(k);
    if (!p) {
      p = modelProblems(m.text, rules);
      if (this.checked.size > 1000) this.checked.clear();
      this.checked.set(k, p);
    }
    return p;
  }

  /** その対局で使えなければ理由 */
  refusal(id: string, rules: RoomRules): string | null {
    if (!this.loaded.some((x) => x.id === id)) return "no such model on the server";
    if (this.broken) return "the models stopped working on the server";
    const p = this.problems(id, rules);
    return p.length ? `this model does not play these rules: ${p.join(", ")}` : null;
  }

  /** その席の打ち手（確率の一番高い手）。推論できなければ choose が失敗し、対局は止まる（RuleBot に替えない） */
  opponent(id: string): Opponent {
    const model = this.loaded.findIndex((x) => x.id === id);
    const { manifest } = this.loaded[model]!;
    // 直前の判断の推論の内わけ（推論の糸の中の推論の時間と順番待ち）。記録の decision の行の run_ms・queue_ms（GAME_PROTOCOL §5.4）
    let last: InferStats | null = null;
    const logits = async (row: Row) => {
      const r = await this.infer(model, toInputs(manifest, row) as InferJob["inputs"]);
      last = { run_ms: r.run_ms, queue_ms: r.queue_ms };
      return r.logits;
    };
    return Object.assign(new OnnxOpponent({ manifest, logits }, "greedy", action_name, new Timing()), { lastStats: () => last });
  }

  private infer(model: number, inputs: InferJob["inputs"]): Promise<Inferred> {
    if (this.broken) return Promise.reject(this.broken);
    const n = ++this.n;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.fail(new Error(`no answer from the inference thread in ${INFER_MAX_MS} ms`));
        void this.worker.terminate();
      }, INFER_MAX_MS);
      this.pending.set(n, { resolve: (x) => (clearTimeout(t), resolve(x)), reject: (e) => (clearTimeout(t), reject(e)) });
      this.worker.postMessage({ n, model, inputs } satisfies InferJob);
    });
  }

  private fail(e: Error): void {
    this.broken ??= new InferError(e.message);
    for (const p of this.pending.values()) p.reject(this.broken);
    this.pending.clear();
  }

  async close(): Promise<void> {
    await this.worker.terminate();
  }
}

/** 起動のときに 1 回動かす入力（中身は 0。使える行動は 1 つ） */
function warmup(manifest: ModelManifest) {
  const row: Row = {};
  for (const { name, shape } of manifest.inputs) {
    const a = new Array<number>(shape.reduce<number>((n, d) => n * (typeof d === "number" ? d : 1), 1)).fill(0);
    if (name === "events_len" || name === "mask") a[0] = 1;
    row[name] = a;
  }
  return toInputs(manifest, row);
}
