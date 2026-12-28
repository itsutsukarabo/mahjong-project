// 学習した AI をサーバーで（GAME_UI §10.2.19）：置き場所の調べ方・部屋を作る時の決まり・対局・漏れ・推論の失敗。
// モデルは小さな偽物（fake-model.ts。読み込みと推論の道は本物と同じ）。本物のモデルの確かめは最後の 1 本（写した PC だけ。CI には写しがないので飛ぶ）
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Opponent, toInputs } from "@mj/engine/policy";
import { check_full_log } from "@mj/engine/wasm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fullOf } from "../src/engine.ts";
import { AiWaits, findModels, InferError, Models } from "../src/models.ts";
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

  it("the inference thread dies: the game stops, the list gets empty, new rooms with a model are refused, RuleBot rooms still work", async () => {
    const mine = await Models.load(both);
    const t = table([H, H, ai(SINGLE)], { models: mine });
    const usual = t.ps[0]!.pick;
    let n = 0;
    t.ps[0]!.pick = (u) => (++n === 2 && void mine.close(), usual(u));
    t.start();
    await Promise.all(t.ps.map((p) => p.ended));
    expect(t.ps[0]!.of("error")[0]).toMatchObject({ cause: "model" });
    expect(mine.list).toEqual([]);
    const q = table([H, H, ai(null)], { models: mine });
    q.start();
    await Promise.all(q.ps.map((p) => p.ended));
    expect(q.ps[0]!.of("error")).toEqual([]);
    q.ps[0]!.say({ type: "hello", protocol: q.ps[0]!.of("hello")[0]!.protocol, screen: "x" });
    expect(mine.refusal(SINGLE, { base: "tenhou-sanma", edits: { "table.length": "single" } })).toMatch(/stopped working/);
  });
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
