// 学習した AI をサーバーで（GAME_UI §10.2.19）：置き場所の調べ方・部屋を作る時の決まり・対局・漏れ・推論の失敗。
// モデルは小さな偽物（fake-model.ts。読み込みと推論の道は本物と同じ）。本物のモデルの確かめは最後の 1 本（写した PC だけ。CI には写しがないので飛ぶ）
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { type Opponent, toInputs } from "@mj/engine/policy";
import { check_full_log } from "@mj/engine/wasm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fullOf } from "../src/engine.ts";
import { AiWaits, findModels, InferError, Models } from "../src/models.ts";
import type { InferJob, InferReply, InferSetup } from "../src/infer.ts";
import type { MatchOptions } from "../src/match.ts";
import type { GameRecord } from "../src/records.ts";
import type { SeatSpec } from "../src/rooms.ts";
import { writeFakeModel } from "./fake-model.ts";
import { FEVER_TIME, H, type Player, table, TIME, until, type Update } from "./player.ts";

type Served = NonNullable<MatchOptions["models"]>;
const SINGLE = "fake-single@u1";
const HANCHAN = "fake-hanchan@u1";
const ai = (model: string | null): SeatSpec => ({ kind: "ai", model });
let top: string;
let both: string;
let models: Models;
const fresh = () => mkdtempSync(join(top, "d-"));
type AiLine = { seat: number; by: string; infer_ms: number; run_ms?: number; queue_ms?: number };
/** 考えた時間の記録（mj-timing/2）のうち、AI の判断の行 */
const aiLines = (g: GameRecord): AiLine[] => g.timing.trim().split("\n").map((l) => JSON.parse(l) as AiLine).filter((l) => l.by === "ai");
/**
 * AI の行に、全部の時間と推論の糸の中の内わけがそろい、内わけの和が全部の時間を越えない（どれも 0.1 ms に丸めるので、丸めの分 0.15 ms だけ許す）。
 * 内わけの例（中央値）を返す
 */
function breakdown(g: GameRecord): { n: number; infer_ms: number; run_ms: number; queue_ms: number } {
  const ls = aiLines(g);
  expect(ls.length).toBeGreaterThan(10);
  for (const l of ls) {
    expect(l).toMatchObject({ infer_ms: expect.any(Number), run_ms: expect.any(Number), queue_ms: expect.any(Number) });
    expect(l.run_ms! + l.queue_ms!).toBeLessThanOrEqual(l.infer_ms + 0.15);
    expect(Math.min(l.run_ms!, l.queue_ms!)).toBeGreaterThanOrEqual(0);
  }
  const mid = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
  return { n: ls.length, infer_ms: mid(ls.map((l) => l.infer_ms)), run_ms: mid(ls.map((l) => l.run_ms!)), queue_ms: mid(ls.map((l) => l.queue_ms!)) };
}

beforeAll(async () => {
  fullOf({ base: "tenhou-sanma", edits: {} }); // WASM を読む
  top = mkdtempSync(join(tmpdir(), "mj-models-"));
  both = fresh();
  writeFakeModel(both, "single");
  writeFakeModel(both, "hanchan");
  models = await Models.load(both);
});
afterAll(async () => {
  await models?.close();
  rmSync(top, { recursive: true, force: true });
});

describe("the folder of models", () => {
  it("takes what is there: the names and the games come from the manifests, not from the code or the folder names", () => {
    expect(models.list).toEqual([
      { id: HANCHAN },
      { id: SINGLE },
    ]);
    // 1 つ差し替える：フォルダの中身だけ
    const d = fresh();
    cpSync(both, d, { recursive: true });
    writeFakeModel(d, "hanchan", 2, "hanchan");
    expect(findModels(d).map((m) => m.id)).toEqual(["fake-hanchan@u2", SINGLE]);
  });

  it("does not start with three, none, a wrong file, the same one twice, or one for other games", async () => {
    const d = fresh();
    expect(() => findModels(d)).toThrow(/no model/);
    writeFakeModel(d, "single", 1, "a");
    writeFakeModel(d, "single", 1, "b");
    expect(() => findModels(d)).toThrow(/twice/);
    writeFakeModel(d, "hanchan", 1, "c");
    expect(() => findModels(d)).toThrow(/3 models/);
    const e = fresh();
    writeFakeModel(e, "single", 1, "a");
    const man = JSON.parse(readFileSync(join(e, "a", "manifest.json"), "utf8"));
    const put = (m: object) => writeFileSync(join(e, "a", "manifest.json"), JSON.stringify(m));
    put({ ...man, rules: { ...man.rules, overrides: "[points]\nstarting = 30000" } });
    expect(() => findModels(e)).toThrow(/cannot be used in any game: rules differ/);
    // manifest と違うファイル。manifest に合っていても、読めない中身なら起動しない
    put(man);
    writeFileSync(join(e, "a", "model.onnx"), "broken");
    expect(() => findModels(e)).toThrow(/not the file of its manifest/);
    put({ ...man, onnx: { sha256: createHash("sha256").update("broken").digest("hex") } });
    await expect(Models.load(e)).rejects.toThrow(/the models cannot be run/);
  });
});

describe("making a room", () => {
  it("the models are told at hello; an unknown one, the other length and fever are refused, never replaced by RuleBot", () => {
    const { ps } = table([H, H, ai(null)], { models });
    const p = ps[1]!;
    expect(p.of("hello")[0]!.models).toEqual(models.list);
    // 置き場所はどこにも出ない
    expect(JSON.stringify(p.got)).not.toContain("mj-models-");
    const other = table([H, H, ai(null)], {}).ps[0]!;
    expect(other.of("hello")[0]!.models).toEqual([]);
    const hub = table([H, H, ai(null)], { models }).hub;
    for (const [model, rules, length, why] of [
      ["s3@u560", "tenhou-sanma", "hanchan", /no such model/],
      [SINGLE, "tenhou-sanma", "hanchan", /does not play these rules/],
      [HANCHAN, "tenhou-sanma", "single", /does not play these rules/],
      [SINGLE, "fever-sanma", "single", /does not play these rules/],
    ] as const) {
      // ② でホストが形を選び、その形で使えないモデルを席に置こうとすると断る（黙って RuleBot にしない）
      const q = new (p.constructor as typeof Player)(hub);
      q.say({ type: "create", name: "主", player: q.player });
      q.lobby({ type: "set_rules", rules, length, time: rules === "fever-sanma" ? FEVER_TIME : TIME });
      q.lobby({ type: "set_seat", seat: 2, spec: ai(model) });
      expect(q.of("rejected").at(-1)!.message).toMatch(why);
      expect(q.of("room").at(-1)!.seats[2]).toMatchObject({ kind: "open" });
      q.conn.gone();
    }
  });

  it("changing the rules opens a seat whose model cannot play them, and tells everyone after the room (GAME_RULES_EDIT §3); RuleBot stays", () => {
    const { ps } = table([H, H, ai(null)], { models });
    const [host, friend] = ps as [Player, Player];
    host.lobby({ type: "set_seat", seat: 2, spec: ai(SINGLE) });
    expect(friend.of("room").at(-1)!.seats[2]).toMatchObject({ kind: "ai", name: SINGLE });
    // 部屋の様子に、モデルごとに使えるか（1 局戦なので SINGLE だけ）
    expect(friend.of("room").at(-1)!.models).toEqual([
      { id: HANCHAN, problems: [expect.stringContaining("table.length")] },
      { id: SINGLE, problems: [] },
    ].sort((a, b) => a.id.localeCompare(b.id)));
    const seen = friend.got.length;
    const hanchan = { base: "tenhou-sanma" as const, edits: { "time.enabled": true, "time.per_action": 3, "time.reserve": 20 } };
    host.lobby({ type: "set_rules", rules: hanchan });
    for (const p of [host, friend]) {
      expect(p.got.at(-1)).toEqual({ type: "seat_cleared", seats: [{ seat: 2, model: SINGLE, problems: [expect.stringContaining("table.length")] }] });
      expect(p.got.at(-2)).toMatchObject({ type: "room", rules: hanchan, seats: [{}, {}, { kind: "open" }] });
    }
    expect(friend.got.slice(seen).map((m) => m.type)).toEqual(["room", "seat_cleared"]);
    // 使えるモデルは、打ち方に効かない項目（祝儀）を変えてもそのまま（知らせもない）
    host.lobby({ type: "set_seat", seat: 2, spec: ai(HANCHAN) });
    host.lobby({ type: "set_rules", rules: { ...hanchan, edits: { ...hanchan.edits, "chips.enabled": true } } });
    expect(host.got.at(-1)).toMatchObject({ type: "room", seats: [{}, {}, { kind: "ai", name: HANCHAN }] });
    // 打ち方に効く項目を変えれば、そのモデルも外れる
    host.lobby({ type: "set_rules", rules: { ...hanchan, edits: { ...hanchan.edits, "calls.kuitan": false } } });
    expect(host.got.at(-1)).toMatchObject({ type: "seat_cleared", seats: [{ seat: 2, model: HANCHAN }] });
    // RuleBot の席はどのルールでもそのまま
    host.lobby({ type: "set_seat", seat: 2, spec: ai(null) });
    host.lobby({ type: "set_rules", rules: hanchan });
    expect(host.got.at(-1)).toMatchObject({ type: "room", seats: [{}, {}, { kind: "ai", name: null }] });
  });
});

/** 時刻・乱数の塩に関わる欄を除いた、届いた中身（持ち時間の clock と、終わった後の ③-5 の数え〔実時間〕は時刻そのものなので除く） */
const content = (p: Player) =>
  p.got.filter((m) => m.type !== "clock" && m.type !== "log" && m.type !== "again_wait" && m.type !== "again_off").map((m) => JSON.stringify(m).replace(/"(game_id|seat_key|member_key|room|code|wall_commit|wall_salt|ended_at)":"[^"]*"/g, '"$1":""'));
/** 打ち手だけを包む */
const wrapped = (choose: (o: Opponent, i: Parameters<Opponent["choose"]>[0]) => Promise<string>, waits = new AiWaits()): Served => ({
  list: models.list,
  refusal: (...a) => models.refusal(...a),
  problems: (...a) => models.problems(...a),
  fits: (...a) => models.fits(...a),
  waits,
  opponent: (id) => {
    const o = models.opponent(id);
    return { name: o.name, choose: (i) => choose(o, i) };
  },
});

/**
 * 本物の推論の糸（infer.ts）を中に持ち、answers 回答えた後は黙る糸（わざと遅い糸）。dieAt があれば、その回の頼みで中の糸を止める（糸が落ちる）。
 * Models から見ると Worker と同じ（message・error・exit・postMessage・terminate）
 */
function slowThread(setup: InferSetup, answers: number, onAnswer: () => void, dieAt?: number): Worker {
  const real = new Worker(fileURLToPath(new URL("../src/infer.ts", import.meta.url)), { workerData: setup });
  const fake = new EventEmitter() as EventEmitter & Pick<Worker, "postMessage" | "terminate">;
  let asked = 0;
  let done = 0;
  real.on("message", (m: InferReply) => {
    if ("ready" in m) return void fake.emit("message", m);
    if (done >= answers) return;
    done++;
    onAnswer();
    fake.emit("message", m);
  });
  real.on("error", (e) => fake.emit("error", e));
  real.on("exit", (c) => fake.emit("exit", c));
  fake.postMessage = (m: InferJob) => {
    if (++asked === dieAt) return void real.terminate();
    real.postMessage(m);
  };
  fake.terminate = () => real.terminate();
  return fake as unknown as Worker;
}

describe("games with a learned model", () => {
  it.each([["single", SINGLE, [H, H, ai(SINGLE)]], ["hanchan", HANCHAN, [ai(HANCHAN), H, H]], ["single", SINGLE, [ai(SINGLE), H, ai(SINGLE)]]] as const)("%s with %s to the end; the log names the model and passes the check", async (length, id, seats) => {
    const { ps, start, logs } = table([...seats], { models, length });
    start();
    await Promise.all(ps.map((p) => p.ended));
    await until(() => ps[0]!.over(), "closed");
    expect(logs).toEqual([]);
    ps[0]!.lobby({ type: "log" });
    const text = ps[0]!.of("log")[0]!.text;
    expect(() => check_full_log(text)).not.toThrow();
    const start0 = JSON.parse(text.split("\n")[0]!) as { players: { name: string }[]; standins?: unknown };
    expect(start0.players.map((x) => x.name === id)).toEqual(seats.map((s) => s.kind === "ai"));
    expect(start0.standins).toBeUndefined();
    expect(ps[0]!.of("room").at(-1)!.seats.map((s) => s.name === id)).toEqual(seats.map((s) => s.kind === "ai"));
  });

  it("the timing record of an AI seat has the whole time and its breakdown in the inference thread (run_ms, queue_ms) that does not add up to more (2026-12-27)", async () => {
    const got: GameRecord[] = [];
    const { ps, start } = table([H, H, ai(SINGLE)], { models, record: (g) => got.push(g) });
    start();
    await Promise.all(ps.map((p) => p.ended));
    await until(() => got.length === 1, "recorded");
    breakdown(got[0]!);
    // 内わけはだれにも送らない（記録だけ）
    for (const p of ps) expect(JSON.stringify(p.got)).not.toMatch(/run_ms|queue_ms|infer_ms/);
  });

  it("nothing about the AI's thinking is sent: the same game with a slow and a fast AI gives every seat the same content", async () => {
    const run = async (ms: number) => {
      const waits = new AiWaits();
      const t = table([H, H, ai(SINGLE)], { seed: "0x7", models: wrapped(async (o, i) => (ms && (await new Promise((r) => setTimeout(r, ms))), o.choose(i)), waits) });
      t.start();
      await Promise.all(t.ps.map((p) => p.ended));
      expect(waits.summary().turn.n).toBeGreaterThan(10);
      expect(waits.summary().turn.mean_ms).toBeGreaterThanOrEqual(ms * 0.9);
      return t.ps;
    };
    const [fast, slow] = [await run(0), await run(15)];
    const rule = table([H, H, ai(null)], { seed: "0x7" });
    rule.start();
    await Promise.all(rule.ps.map((p) => p.ended));
    const plain = rule.ps;
    fast.forEach((p, i) => {
      expect(content(slow[i]!)).toEqual(content(p));
      // 受けた中身の欄の名前は、相手が RuleBot の時と同じ（牌譜の行の中は guard.ts と fever.test.ts が見る）
      const keys = (q: Player) => new Set(q.of("update").flatMap((u) => Object.keys(u)));
      expect(keys(p)).toEqual(keys(plain[i]!));
      const raw = JSON.stringify([...p.got, ...slow[i]!.got]);
      for (const bad of ["infer", "over_ms", "waits", "logits", "mean_ms", "mj-models-", "model.onnx"]) expect(raw).not.toContain(bad);
      // AI の席の選択肢・判断はない：選択肢が付くのは自分の判断だけ
      for (const u of p.of("update") as Update[]) expect(u.choices === null).toBe(u.decision === null);
    });
  });

  it("a person cut off or leaving while the AI is thinking: the game still ends, and the stand-in is RuleBot, not the model", async () => {
    for (const how of ["gone", "leave"] as const) {
      let thinking: (() => void) | null = null;
      let n = 0;
      const t = table([H, H, ai(SINGLE)], { time: { enabled: true, per_action: 0.1, reserve: 0 }, models: wrapped(async (o, i) => (++n === 4 && (await new Promise<void>((r) => (thinking = r))), o.choose(i))) });
      const [a, b] = t.ps as [Player, Player];
      t.start();
      await until(() => thinking !== null, "the AI is thinking");
      if (how === "gone") b.conn.gone();
      else b.say({ type: "leave", seat_key: b.key });
      thinking!();
      await a.ended;
      await until(() => a.over(), "closed");
      a.lobby({ type: "log" });
      const standins = (JSON.parse(a.of("log")[0]!.text.split("\n")[0]!) as { standins: { seat: number; by: string }[] }).standins;
      expect(standins.map((s) => [s.seat, s.by])).toEqual([[1, "RuleBot"]]);
    }
  });
});

describe("when the model cannot answer", () => {
  it("the table stops and says so to everybody; RuleBot does not take over; other tables go on", async () => {
    let n = 0;
    const bad = wrapped((o, i) => (++n >= 5 ? Promise.reject(new InferError("boom /secret/place")) : o.choose(i)));
    const t = table([H, H, ai(SINGLE)], { seed: "0x3", time: { enabled: true, per_action: 0.5, reserve: 0 }, models: bad });
    const fine = table([H, H, ai(SINGLE)], { models });
    t.start();
    fine.start();
    await Promise.all(t.ps.map((p) => p.ended));
    for (const p of t.ps) {
      expect(p.of("error")).toEqual([{ type: "error", message: "the game cannot go on", fatal: true, cause: "model" }]);
      expect(p.of("update").some((u) => (u as Update).over)).toBe(false);
    }
    expect(t.logs.join()).toContain("boom");
    // 途中で止まった対局の牌譜は渡さない
    t.ps[0]!.lobby({ type: "log" });
    expect(t.ps[0]!.of("log")).toEqual([]);
    await Promise.all(fine.ps.map((p) => p.ended));
    expect(fine.logs).toEqual([]);
  });

  // Q-対戦-1 の答え b'（オーナー 2026-12-31）：上限を越えたら、その推論を頼んだ対局だけを止め（RuleBot に替えない）、糸を作り直し、
  // ほかの卓の並んでいた推論は新しい糸に頼み直す。一覧は空にしない。止めた回数・対局・queue_ms・run_ms は /status（inferStatus）と記録に
  it("an answer later than the limit stops only the game that asked; the thread is made again, the other table goes on with it, and the status counts it", async () => {
    const logs: string[] = [];
    const answered = [0, 0];
    // 1 本目の糸は 6 回答えた後は黙る（わざと遅い糸）。2 本目からは本物のまま
    const mine = await Models.load(both, { inferMaxMs: 1000, spawn: (setup, gen) => slowThread(setup, gen === 0 ? 6 : Infinity, () => answered[Math.min(gen, 1)]!++), log: (l) => logs.push(l) });
    const got: GameRecord[] = [];
    const a = table([H, H, ai(SINGLE)], { models: mine, record: (g) => got.push(g) });
    const b = table([H, H, ai(SINGLE)], { models: mine, record: (g) => got.push(g), seed: "0x9" });
    a.start();
    b.start();
    await Promise.all([...a.ps, ...b.ps].map((p) => p.ended));
    await until(() => got.length === 2, "both recorded");
    // ① 止まったのは 1 卓だけ（理由は「間に合わなかった」）、② もう 1 卓は終わりまで
    const ends = got.map((g) => g.end).sort();
    expect(ends).toEqual(["finished", "model_error"]);
    const stoppedGame = got.find((g) => g.end === "model_error")!.game_id;
    const late = a.ps[0]!.of("error").length ? a : b;
    const fine = late === a ? b : a;
    for (const p of late.ps) expect(p.of("error")).toEqual([{ type: "error", message: "the game cannot go on", fatal: true, cause: "model", late: true }]);
    for (const p of fine.ps) {
      expect(p.of("error")).toEqual([]);
      expect(p.of("update").some((u) => (u as Update).over)).toBe(true);
    }
    // ③ 新しい糸が答えた（もう 1 卓の残りは全部 2 本目の糸）
    expect(answered[0]).toBe(6);
    expect(answered[1]).toBeGreaterThan(10);
    // ④ 数と、止めた対局・その時の内わけ（並んだ時間 ＋ 推論の時間 ＝ 上限の 1 秒）
    const st = mine.inferStatus();
    expect(st).toMatchObject({ max_ms: 1000, late: 1, thread: 0, respawns: 1, broken: false, waiting: 0 });
    expect(st.stopped).toHaveLength(1);
    expect(st.stopped[0]).toMatchObject({ game_id: stoppedGame, model: SINGLE, why: "late" });
    expect(st.stopped[0]!.queue_ms + st.stopped[0]!.run_ms).toBeGreaterThanOrEqual(999);
    expect(logs.join("\n")).toMatch(new RegExp(`inference late: game ${stoppedGame} stopped \\(model ${SINGLE}, queue_ms [0-9.]+, run_ms [0-9.]+\\)`));
    // 一覧は空にしない・モデルの部屋はまた作れる
    expect(mine.list).toEqual(models.list);
    expect(mine.refusal(SINGLE, { base: "tenhou-sanma", edits: { "table.length": "single" } })).toBeNull();
    const again = table([H, H, ai(SINGLE)], { models: mine });
    again.start();
    await Promise.all(again.ps.map((p) => p.ended));
    expect(again.ps[0]!.of("error")).toEqual([]);
    await mine.close();
  }, 120_000);

  it("the inference thread dies: the game that was being thought about stops, the thread is made again, the list stays, new games with a model work", async () => {
    const logs: string[] = [];
    let gens = 0;
    const mine = await Models.load(both, { spawn: (setup, gen) => ((gens = gen + 1), slowThread(setup, Infinity, () => {}, gen === 0 ? 4 : undefined)), log: (l) => logs.push(l) });
    const t = table([H, H, ai(SINGLE)], { models: mine });
    t.start();
    await Promise.all(t.ps.map((p) => p.ended));
    // 落ちた時は「間に合わなかった」ではない
    expect(t.ps[0]!.of("error")).toEqual([{ type: "error", message: "the game cannot go on", fatal: true, cause: "model" }]);
    // 作り直しは裏で（対局を止めるのが先）
    await until(() => mine.inferStatus().respawns === 1, "the thread is made again");
    expect(mine.inferStatus()).toMatchObject({ late: 0, thread: 1, respawns: 1, broken: false });
    expect(gens).toBe(2);
    expect(mine.list).toEqual(models.list);
    const q = table([H, H, ai(SINGLE)], { models: mine });
    q.start();
    await Promise.all(q.ps.map((p) => p.ended));
    expect(q.ps[0]!.of("error")).toEqual([]);
    expect(logs.join("\n")).toMatch(/inference thread: game .+ stopped/);
    await mine.close();
  }, 120_000);
});

// 本物のモデル（git にはない。pnpm models で写した PC だけ）：書き出しの確かめの資料で、PyTorch と同じ手になるか
const REAL = fileURLToPath(new URL("../../replay/public/models/", import.meta.url));
describe.skipIf(!["s3@u560", "s2d@u1087"].every((d) => existsSync(join(REAL, d))))("the two real models", () => {
  it("in the server's inference thread they choose as PyTorch did (the probabilities differ by 1e-4 at most), and play to the end", async () => {
    const d = fresh();
    for (const m of ["s3@u560", "s2d@u1087"]) {
      mkdirSync(join(d, m));
      for (const f of ["manifest.json", "model.onnx"]) cpSync(join(REAL, m, f), join(d, m, f));
    }
    const real = await Models.load(d);
    try {
      expect(real.list).toEqual([
        { id: "s2d@u1087" },
        { id: "s3@u560" },
      ]);
      const infer = (m: number, x: ReturnType<typeof toInputs>) => (real as unknown as { infer(m: number, x: ReturnType<typeof toInputs>): Promise<{ logits: Float32Array }> }).infer(m, x).then((r) => r.logits);
      for (const [i, { manifest, id }] of findModels(d).entries()) {
        const at = join(REAL, id, "fixture");
        const index = JSON.parse(readFileSync(join(at, "index.json"), "utf8")) as Record<string, { file: string; dtype: string; shape: number[] }>;
        const T = { float32: Float32Array, int16: Int16Array, int32: Int32Array, int64: BigInt64Array, bool: Uint8Array } as const;
        const all = Object.fromEntries(Object.entries(index).map(([k, v]) => [k, new T[v.dtype as keyof typeof T](new Uint8Array(readFileSync(join(at, v.file))).buffer)]));
        const row = (k: string, n: number) => (all[k] as Float32Array).slice(n * (all[k]!.length / index[k]!.shape[0]!), (n + 1) * (all[k]!.length / index[k]!.shape[0]!));
        const ref = Object.keys(index).find((k) => k.startsWith("logits"))!;
        for (let n = 0; n < 500; n += 10) {
          const got = await infer(i, toInputs(manifest, Object.fromEntries(manifest.inputs.map((x) => [x.name, row(x.name, n)]))));
          const prob = (lg: ArrayLike<number>) => {
            const legal = Array.from(row("mask", n)).flatMap((m, a) => (m ? [a] : []));
            const top1 = Math.max(...legal.map((a) => lg[a]!));
            const e = legal.map((a) => Math.exp(lg[a]! - top1));
            const sum = e.reduce((x, y) => x + y, 0);
            return e.map((x) => x / sum);
          };
          const [p, q] = [prob(got), prob(row(ref, n))];
          expect(Math.max(...p.map((x, k) => Math.abs(x - q[k]!))), `${id} row ${n}`).toBeLessThan(1e-4);
          expect(p.indexOf(Math.max(...p))).toBe(q.indexOf(Math.max(...q)));
        }
      }
      for (const [id, length] of [["s2d@u1087", "single"], ["s3@u560", "hanchan"]] as const) {
        const got: GameRecord[] = [];
        const { ps, start, logs } = table([H, ai(id), ai(id)], { models: real, length, record: (g) => got.push(g) });
        start();
        await Promise.all(ps.map((p) => p.ended));
        expect(logs).toEqual([]);
        expect(ps[0]!.of("error")).toEqual([]);
        // 本物のモデルでも、AI の席の行に infer_ms・run_ms・queue_ms がそろい、牌譜は検査を通る（2026-12-27）
        await until(() => got.length === 1, "recorded");
        expect(() => check_full_log(got[0]!.log!)).not.toThrow();
        console.log(`real-model timing ${id} ${length}: ${JSON.stringify(breakdown(got[0]!))}`);
      }
    } finally {
      await real.close();
    }
  });
});

// フィーバー ② のモデル（fever2b u800、2026-12-31 の書き出し。git にはない：public/models/fever2b@u800 に写した PC だけ）。
// 版 3 の入力（float16・int8 も）で PyTorch と同じ手になり、フィーバー三麻の卓で AI 2 人が最後まで打つ
const FEVER_MODEL = "fever2b@u800";
describe.skipIf(!existsSync(join(REAL, FEVER_MODEL)))("the fever model", () => {
  it("in the server's inference thread it chooses as PyTorch did on the fixture, and two of it play a fever game to the end", async () => {
    const d = fresh();
    mkdirSync(join(d, FEVER_MODEL));
    for (const f of ["manifest.json", "model.onnx"]) cpSync(join(REAL, FEVER_MODEL, f), join(d, FEVER_MODEL, f));
    const real = await Models.load(d);
    try {
      expect(real.list).toEqual([{ id: FEVER_MODEL }]);
      const infer = (m: number, x: ReturnType<typeof toInputs>) => (real as unknown as { infer(m: number, x: ReturnType<typeof toInputs>): Promise<{ logits: Float32Array }> }).infer(m, x).then((r) => r.logits);
      const { manifest } = findModels(d)[0]!;
      const at = join(REAL, FEVER_MODEL, "fixture");
      const index = JSON.parse(readFileSync(join(at, "index.json"), "utf8")) as Record<string, { file: string; dtype: string; shape: number[] }>;
      // 半精度はビットのまま（Uint16Array）、int8 は Int8Array：toInputs がそのまま渡す
      const T = { float32: Float32Array, int16: Int16Array, int32: Int32Array, int64: BigInt64Array, bool: Uint8Array, float16: Uint16Array, int8: Int8Array } as const;
      const all = Object.fromEntries(Object.entries(index).map(([k, v]) => [k, new T[v.dtype as keyof typeof T](new Uint8Array(readFileSync(join(at, v.file))).buffer)]));
      const row = (k: string, n: number) => (all[k] as Float32Array).slice(n * (all[k]!.length / index[k]!.shape[0]!), (n + 1) * (all[k]!.length / index[k]!.shape[0]!));
      const count = manifest.actions.count;
      expect(count).toBe(370);
      let worst = 0;
      for (let n = 0; n < 500; n += 5) {
        const got = await infer(0, toInputs(manifest, Object.fromEntries(manifest.inputs.map((x) => [x.name, row(x.name, n)]))));
        expect(got.length).toBe(count);
        const legal = Array.from(row("mask", n)).flatMap((m, a) => (m ? [a] : []));
        const prob = (lg: ArrayLike<number>) => {
          const top1 = Math.max(...legal.map((a) => lg[a]!));
          const e = legal.map((a) => Math.exp(lg[a]! - top1));
          const sum = e.reduce((x, y) => x + y, 0);
          return e.map((x) => x / sum);
        };
        const [p, q] = [prob(got), prob(row("logits_torch", n))];
        const diff = Math.max(...p.map((x, k) => Math.abs(x - q[k]!)));
        worst = Math.max(worst, diff);
        expect(diff, `row ${n}`).toBeLessThan(1e-4);
        expect(p.indexOf(Math.max(...p)), `row ${n}`).toBe(q.indexOf(Math.max(...q)));
      }
      console.log(`fever model: 100 fixture rows, the largest probability difference ${worst}`);
      const got: GameRecord[] = [];
      const { ps, start, logs } = table([H, ai(FEVER_MODEL), ai(FEVER_MODEL)], { models: real, rules: "fever-sanma", record: (g) => got.push(g) });
      start();
      await Promise.all(ps.map((p) => p.ended));
      expect(logs).toEqual([]);
      expect(ps[0]!.of("error")).toEqual([]);
      await until(() => got.length === 1, "recorded");
      expect(got[0]!.end).not.toBe("model_error");
      expect(() => check_full_log(got[0]!.log!)).not.toThrow();
      console.log(`real-model timing ${FEVER_MODEL} fever-sanma: ${JSON.stringify(breakdown(got[0]!))}`);
    } finally {
      await real.close();
    }
  });
});
