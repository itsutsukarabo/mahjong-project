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
/**
 * 1 回の推論を待つ上限（頼んでから答えまで。並ぶ時間 queue_ms も入る）。越えたら、その推論を頼んだ対局だけを止め、推論の糸を作り直す
 * （Q-対戦-1 の答え b'、オーナー 2026-12-31。GAME_SERVER_GUIDE §2.10）
 */
export const INFER_MAX_MS = 10_000;
/** 糸を作り直すのを続けて試す回数（全部だめなら、モデルは使えなくなる：一覧が空・モデルの部屋は断る） */
const RESPAWN_TRIES = 3;
/** /status に出す、止めた対局の数（新しい方から） */
const STOPPED_KEEP = 50;

/** 推論できなかった（対局は止める） */
export class InferError extends Error {}
/** 上限の時間に答えが来なかった（その対局だけを止める。画面には「AI の考えが間に合わなかった」と出す） */
export class InferLate extends InferError {}

/** 推論の上限を越えて止めた対局 1 つ（/status の infer.stopped。ms は 0.1 に丸める） */
export interface InferStop {
  game_id: string;
  model: string;
  at: string;
  /** late：上限を越えた／thread：糸が落ちた時に推論していた */
  why: "late" | "thread";
  queue_ms: number;
  run_ms: number;
}
/** Models.load の任意の設定（テストで上限を短くし、遅い糸を入れる） */
export interface ModelsOptions {
  inferMaxMs?: number;
  /** 推論の糸を作る（既定は infer.ts）。gen は何番目の糸か（0 から） */
  spawn?: (setup: InferSetup, gen: number) => Worker;
  log?: (line: string) => void;
}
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

/** 頼んだ推論 1 つ（答えを待つ間） */
interface Job {
  n: number;
  model: number;
  inputs: InferJob["inputs"];
  game: string;
  /** 今の糸に頼んだ時刻（作り直しの間は null） */
  posted: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  resolve: (x: Inferred) => void;
  reject: (e: Error) => void;
}

/** 推論の糸を作り、全部のモデルを読み、1 回ずつ動かすまで待つ */
function ready(worker: Worker): Promise<Worker> {
  return new Promise((resolve, reject) => {
    const why = (what: string) => reject(new Error(`the models cannot be run: ${what}`));
    worker.once("message", () => resolve(worker));
    worker.once("error", (e) => why(e instanceof Error ? e.message : String(e)));
    worker.once("exit", (c) => why(`exit ${c}`));
  });
}

export class Models {
  readonly waits = new AiWaits();
  private readonly loaded: Loaded[];
  private readonly setup: InferSetup;
  private readonly opts: ModelsOptions;
  private readonly maxMs: number;
  private worker: Worker;
  private gen = 0;
  /** 頼んだ順（糸は 1 つずつ順に動かすので、先頭が今動いている推論） */
  private readonly pending = new Map<number, Job>();
  private n = 0;
  /** 今の糸から最後に答えが来た時刻（先頭の推論が動き始めた時刻の見積もり） */
  private lastReply = performance.now();
  private respawning: Promise<void> | null = null;
  private closed = false;
  private readonly checked = new Map<string, string[]>();
  private broken: InferError | null = null;
  private readonly counts = { late: 0, thread: 0, respawns: 0 };
  private readonly stopped: InferStop[] = [];

  private constructor(loaded: Loaded[], setup: InferSetup, worker: Worker, opts: ModelsOptions) {
    this.loaded = loaded;
    this.setup = setup;
    this.opts = opts;
    this.maxMs = opts.inferMaxMs ?? INFER_MAX_MS;
    this.worker = worker;
    this.listen(worker);
  }

  /** 調べて、別のスレッドに全部読み込み、1 回ずつ動かすまで待つ */
  static async load(dir: string, opts: ModelsOptions = {}): Promise<Models> {
    const loaded = findModels(dir);
    const setup: InferSetup = {
      wasm: ortWasm(),
      models: loaded.map(({ file, manifest }) => ({ file, output: manifest.outputs[0]?.name ?? "logits", warmup: warmup(manifest) as InferJob["inputs"] })),
    };
    // 読み終わる前の失敗は、ここで起動を止める（終わった後の失敗は listen の受け口が見る）
    const worker = await ready(Models.spawn(setup, 0, opts));
    return new Models(loaded, setup, worker, opts);
  }

  private static spawn(setup: InferSetup, gen: number, opts: ModelsOptions): Worker {
    return opts.spawn ? opts.spawn(setup, gen) : new Worker(entry, { workerData: setup });
  }

  private listen(worker: Worker): void {
    worker.on("message", (m: InferReply) => {
      if ("ready" in m || worker !== this.worker) return;
      this.lastReply = performance.now();
      const p = this.pending.get(m.n);
      if (!p) return;
      this.pending.delete(m.n);
      if (p.timer) clearTimeout(p.timer);
      if ("error" in m) p.reject(new InferError(m.error));
      else p.resolve({ logits: m.logits, run_ms: m.run_ms, queue_ms: m.queue_ms });
    });
    const died = (what: string) => worker === this.worker && !this.closed && !this.respawning && this.lost("thread", what);
    worker.on("error", (e) => died(e instanceof Error ? e.message : String(e)));
    worker.on("exit", (c) => died(`the inference thread ended (${c})`));
  }

  /** 部屋を作る人に見せる一覧（糸を作り直せなくなった後は空） */
  get list(): ServerModel[] {
    return this.broken ? [] : this.loaded.map(({ id }) => ({ id }));
  }

  /** そのルールで、モデルごとに使えるか（部屋の様子の models。糸を作り直せなくなった後は空） */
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

  /**
   * その席の打ち手（確率の一番高い手）。推論できなければ choose が失敗し、対局は止まる（RuleBot に替えない）。
   * game は対局の game_id（上限を越えて止めた対局として /status と記録に出す）
   */
  opponent(id: string, game = "?"): Opponent {
    const model = this.loaded.findIndex((x) => x.id === id);
    const { manifest } = this.loaded[model]!;
    // 直前の判断の推論の内わけ（推論の糸の中の推論の時間と順番待ち）。記録の decision の行の run_ms・queue_ms（GAME_PROTOCOL §5.4）
    let last: InferStats | null = null;
    const logits = async (row: Row) => {
      const r = await this.infer(model, toInputs(manifest, row) as InferJob["inputs"], game);
      last = { run_ms: r.run_ms, queue_ms: r.queue_ms };
      return r.logits;
    };
    return Object.assign(new OnnxOpponent({ manifest, logits }, "greedy", action_name, new Timing()), { lastStats: () => last });
  }

  /** 推論の上限の扱いの数（/status の infer。サーバーの中だけ） */
  inferStatus(): { max_ms: number; late: number; thread: number; respawns: number; broken: boolean; waiting: number; stopped: InferStop[] } {
    return { max_ms: this.maxMs, ...this.counts, broken: this.broken !== null, waiting: this.pending.size, stopped: [...this.stopped] };
  }

  private infer(model: number, inputs: InferJob["inputs"], game: string): Promise<Inferred> {
    if (this.broken) return Promise.reject(this.broken);
    if (this.closed) return Promise.reject(new InferError("the models are closed"));
    const n = ++this.n;
    return new Promise((resolve, reject) => {
      const job: Job = { n, model, inputs, game, posted: null, timer: null, resolve, reject };
      this.pending.set(n, job);
      // 作り直しの間は、糸ができてから頼む
      if (!this.respawning) this.post(job);
    });
  }

  private post(job: Job): void {
    const now = performance.now();
    // 糸が空いていれば、すぐ動き始める
    if (this.pending.size === 1 || [...this.pending.values()].every((j) => j === job || j.posted === null)) this.lastReply = now;
    job.posted = now;
    job.timer = setTimeout(() => this.lost("late", `no answer from the inference thread in ${this.maxMs} ms`, job), this.maxMs);
    this.worker.postMessage({ n: job.n, model: job.model, inputs: job.inputs } satisfies InferJob);
  }

  /**
   * 推論が上限を越えた（late）か、糸が落ちた（thread）：その推論（late は越えた推論、thread は先頭の推論）を頼んだ対局だけを止め、
   * 糸を作り直して、ほかの推論は新しい糸に頼み直す（落とさない）
   */
  private lost(why: "late" | "thread", what: string, job?: Job): void {
    const head = this.pending.values().next().value as Job | undefined;
    const hit = job ?? head;
    if (hit) {
      const now = performance.now();
      // 糸は 1 つずつ順に動かす：先頭なら、前の答えから今までが推論の時間、それより前が並んだ時間。先頭でなければ、ずっと並んでいた
      const posted = hit.posted ?? now;
      const began = hit === head ? Math.max(posted, this.lastReply) : now;
      const r = (v: number) => Math.round(v * 10) / 10;
      const stop: InferStop = { game_id: hit.game, model: this.loaded[hit.model]!.id, at: new Date().toISOString(), why, queue_ms: r(began - posted), run_ms: r(now - began) };
      this.pending.delete(hit.n);
      if (hit.timer) clearTimeout(hit.timer);
      this.counts[why]++;
      this.stopped.push(stop);
      if (this.stopped.length > STOPPED_KEEP) this.stopped.shift();
      this.opts.log?.(`inference ${why}: game ${stop.game_id} stopped (model ${stop.model}, queue_ms ${stop.queue_ms}, run_ms ${stop.run_ms}): ${what}`);
      hit.reject(why === "late" ? new InferLate(what) : new InferError(what));
    }
    this.respawn();
  }

  /** 糸を作り直す。並んでいた推論は、新しい糸ができたら頼み直す（上限の時間は頼み直した時から数える） */
  private respawn(): void {
    if (this.respawning || this.closed) return;
    for (const j of this.pending.values()) {
      if (j.timer) clearTimeout(j.timer);
      j.timer = null;
      j.posted = null;
    }
    const old = this.worker;
    // 古い糸の答え・終わりは、もう見ない（listen は worker が今の糸かを見る）
    this.respawning = (async () => {
      void old.terminate();
      for (let i = 1; i <= RESPAWN_TRIES && !this.closed; i++) {
        try {
          const w = await ready(Models.spawn(this.setup, ++this.gen, this.opts));
          if (this.closed) return void w.terminate();
          this.worker = w;
          this.listen(w);
          this.counts.respawns++;
          this.opts.log?.(`inference thread ${this.gen} is running (${this.pending.size} waiting requests sent again)`);
          this.respawning = null;
          for (const j of [...this.pending.values()]) this.post(j);
          return;
        } catch (e) {
          this.opts.log?.(`inference thread ${this.gen} could not start (${i}/${RESPAWN_TRIES}): ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      this.broken = new InferError("the inference thread could not be started again");
      for (const j of this.pending.values()) j.reject(this.broken);
      this.pending.clear();
      this.respawning = null;
    })();
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const j of this.pending.values()) {
      if (j.timer) clearTimeout(j.timer);
      j.reject(new InferError("the models are closed"));
    }
    this.pending.clear();
    await this.respawning;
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
