// 対戦モードの局を進める側（docs/spec/GAME_PROTOCOL.md）。Worker の中で mj-wasm の GameSession を動かす。
// 画面へ送るのは GameSession.update の中身（人の席から見てよいものだけ）と、終わった後の全情報版の牌譜だけ。
// ルールは書かない（原則1）：選択肢も行動の確かめも、エンジン（mj-core）が行う。
// 相手の打ち手は RuleBot（mj-bots）か、学習したモデル（ONNX、onnxruntime-web。G3）。推論もこの Worker の中で行う。
import { SeatAutos } from "./auto";
import init, { FixtureCheck, GameSession, action_name, check_full_log, model_check, rules_edit, rules_edit_basic, rules_edit_view, rules_full, rules_shape, rules_string_json, rules_string_read, tiles_csv_read, tiles_csv_write, tiles_edit, tiles_view } from "../pkg/mj_wasm.js";
import { type BasicForm, type GameConfig, type GameMessage, type GameRequest, type GameUpdate, type HumanReply, type ModelCheck, type OpponentSpec, type RulesEdited, type RulesRead, type RulesShape, type RulesView, type SelfplayResult, type TilesCsvRead, type TilesView, type TimeSetting, type TimingLine, type VerifyReport, rulesArg } from "./game-protocol";
import { packRules, unpackRules } from "./rules-string";
import { asHuman, chooseAll, runGame } from "./game-loop";
import { OnnxModel, OnnxOpponent, type Opponent, RuleBotOpponent, type Row, Timing } from "./opponent";
import { ManualClock } from "./manual-clock";
import { NO_PACING, Pacer, PausableClock, type Pacing } from "./pacing";
import { rebuild } from "./rebuild";
import type { WinAt } from "./win-wait";

let ready: Promise<unknown> | null = null;
const post = (m: GameMessage) => (self as unknown as Worker).postMessage(m);

/** 今の対局（start のたびに作り直す。古い対局の続きは gen で止める） */
let session: GameSession | null = null;
let gen = 0;
/** 人の行動を待っている間の受け口 */
let humanWait: ((reply: HumanReply) => void) | null = null;
/** 人の席の 4 つの切り替え（GAME_PROTOCOL §5.6。対局をまたいで持つ：画面は始める時と変えた時に送る） */
let autos = new SeatAutos();
let autoSeat = 0;
/** 画面が選択肢を描いた時刻（判断の番号 → performance.now()）と、それを待っている輪 */
const shownAt = new Map<number, number>();
const shownWait = new Map<number, (t: number) => void>();
/** 考えた時間の記録（GAME_UI §9.18。対局が終わってから timing_log で渡す） */
let timingLines: TimingLine[] = [];
/** 結果の窓で OK を待っている間の、その窓と受け口（GAME_PROTOCOL §5.8） */
let winWait: { at: WinAt; ok: () => void } | null = null;
/** 読み込んだモデル（id → モデル。対局をまたいで使い回す） */
const models = new Map<string, Promise<OnnxModel>>();
/** モデルが打った判断の時間 */
const timing = new Timing();

/** 今の対局の待ち */
let pacer = new Pacer(NO_PACING);
/** 対局の時計（一時停止できる。§9.21）。対局ごとに作り直す */
let clock = new PausableClock();
/** テスト用：対局の時計の下の時計（test_clock が来たときだけ。なければ実時間） */
let testClock: ManualClock | null = null;

function loadModel(id: string, base: string): Promise<OnnxModel> {
  let m = models.get(id);
  if (!m) {
    m = OnnxModel.load(id, new URL(`${id}/`, base).href);
    models.set(id, m);
    m.catch(() => models.delete(id));
  }
  return m;
}

/** 相手のモデルを読めなかった・対局のルールに合わなかった（§5 の error の cause: "model"。合わない時は mismatch） */
class ModelLoadError extends Error {
  constructor(readonly model: string, cause: unknown, readonly mismatch = false) {
    super(`${model}: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

/** 打ち手を作る。RuleBot は今の session のエンジンを呼ぶ */
async function makeOpponent(spec: OpponentSpec, base: string, rulebot: (seat: number) => string, config: Pick<GameConfig, "length" | "rules">): Promise<Opponent> {
  if (spec.kind === "rulebot") return new RuleBotOpponent(rulebot);
  // 読む前に、モデルが対局のルール・長さに合うかを確かめ直す（相手を選ぶ窓の確かめと同じ model_check。画面の確かめを抜けても始めない。
  // 合わないモデルは読み込まない。2026-12-27、GAME_PROTOCOL §5）
  let manifest: string;
  try {
    const res = await fetch(new URL(`${spec.model}/manifest.json`, base));
    if (!res.ok) throw new Error(`manifest.json: ${res.status}`);
    manifest = await res.text();
  } catch (e) {
    throw new ModelLoadError(spec.model, e);
  }
  // {base, edits} の形は長さをルールの table.length から読む（config.length は書いてあれば同じ値：GAME_PROTOCOL §2 第29版）
  const check = JSON.parse(model_check(manifest, typeof config.rules === "object" ? (config.length ?? "") : (config.length ?? "single"), rulesArg(config.rules))) as ModelCheck;
  if (!check.ok) throw new ModelLoadError(spec.model, new Error(`この対局のルールに合いません：${check.problems.join("・")}`), true);
  let m: OnnxModel;
  try {
    m = await loadModel(spec.model, base);
  } catch (e) {
    throw new ModelLoadError(spec.model, e);
  }
  return new OnnxOpponent(m, spec.selection, action_name, timing);
}

/** 壁時計の時刻（ファイルの始めに 1 回だけ。時差つき） */
function localIso(d: Date): string {
  const off = -d.getTimezoneOffset();
  const p = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, "0");
  const local = new Date(d.getTime() + off * 60_000).toISOString().slice(0, 19);
  return `${local}${off >= 0 ? "+" : "-"}${p(off / 60)}:${p(off % 60)}`;
}

async function run(config: GameConfig, opponents: Record<string, OpponentSpec>, pacing: Pacing, modelBase: string, my: number): Promise<void> {
  session?.free();
  session = new GameSession(JSON.stringify(config));
  const s = session;
  clock = new PausableClock(testClock ?? undefined);
  pacer = new Pacer(pacing, clock);
  const rulebot = (seat: number) => s.rulebot(seat);
  // 相手の打ち手を用意する（モデルは初めての時だけ読み込む）
  const needsLoad = Object.values(opponents).some((o) => o.kind === "onnx");
  if (needsLoad) post({ type: "loading", done: false });
  const opp = new Map<number, Opponent>();
  for (const [seat, spec] of Object.entries(opponents)) opp.set(Number(seat), await makeOpponent(spec, modelBase, rulebot, config));
  if (needsLoad) post({ type: "loading", done: true });
  if (my !== gen) return;
  shownAt.clear();
  shownWait.clear();
  const time = s.time();
  timingLines = [{ type: "timing_start", format: "mj-timing/1", game_id: config.game_id, started_at: localIso(new Date()), human_seat: config.human_seat, time: time ? JSON.parse(time) : { enabled: false, per_action: 0, reserve: 0 } }];
  await runGame(s, (seat) => opp.get(seat) ?? new RuleBotOpponent(rulebot), config.human_seat, pacer, {
    post,
    human: () =>
      new Promise((resolve) => {
        humanWait = resolve;
      }),
    cancelHuman: () => {
      humanWait = null;
    },
    shown: (d) =>
      new Promise((resolve) => {
        const t = shownAt.get(d);
        if (t !== undefined) resolve(t);
        else shownWait.set(d, resolve);
      }),
    record: (line) => {
      if (my === gen) timingLines.push(line);
    },
    winOk: (at) => new Promise((ok) => (winWait = { at, ok })),
    alive: () => my === gen,
    autos,
  }, clock);
}

/** テスト用：全部の席を打ち手が打つ（人の席も）。止まらない・例外が出ないことを確かめる。席の数はルールの人数（rules_shape）。seats を省くと全部 RuleBot */
async function selfplay(games: number, seed0: number, given: OpponentSpec[] | undefined, base: string, length: GameConfig["length"] = "single", rules?: GameConfig["rules"]): Promise<SelfplayResult> {
  const out: SelfplayResult = { games: 0, events: 0, errors: [], ends: {}, wins: {} };
  const n = (JSON.parse(rules_shape(length, rulesArg(rules))) as RulesShape).num_players;
  const seats = given ?? Array.from({ length: n }, (): OpponentSpec => ({ kind: "rulebot" }));
  for (let g = 0; g < games; g++) {
    const human = g % n;
    const cfg: GameConfig = {
      seed: `0x${(seed0 + g).toString(16)}`,
      human_seat: human,
      salt: (seed0 + g).toString(16).padStart(32, "0"),
      game_id: `selfplay-${seed0 + g}`,
      players: Array.from({ length: n }, (_, i) => String.fromCharCode(97 + i)),
      engine_git: "selfplay",
      length,
      rules,
    };
    const s = new GameSession(JSON.stringify(cfg));
    const rulebot = (seat: number) => s.rulebot(seat);
    try {
      const opp = await Promise.all(seats.map((sp) => makeOpponent(sp, base, rulebot, cfg)));
      let sent = 0;
      for (let steps = 0; ; steps++) {
        if (steps > 2000) throw new Error("the game did not end in 2000 steps");
        const u = JSON.parse(s.update(sent)) as GameUpdate;
        sent += u.events.length;
        if (u.over) {
          for (const e of u.events) {
            if (e.type === "hora") {
              out.ends.hora = (out.ends.hora ?? 0) + 1;
              const w = opp[Number(e.actor)]!.name;
              out.wins![w] = (out.wins![w] ?? 0) + 1;
            }
            if (e.type === "ryukyoku") out.ends[String(e.reason)] = (out.ends[String(e.reason)] ?? 0) + 1;
          }
          break;
        }
        const acts = await chooseAll(s, (seat) => opp[seat]!);
        if (u.choices !== null) {
          // 人の席：観測は相手の席にしか作らないので、人の席は RuleBot が打つ（打ち手が RuleBot でなくても）
          acts.push([human, asHuman(s.rulebot(human), u.choices)]);
        }
        s.act(JSON.stringify(acts));
      }
      out.events += s.finished_log().trim().split("\n").length;
      out.games++;
    } catch (e) {
      out.errors.push(`game ${g}: ${String(e)}`);
    } finally {
      s.free();
    }
  }
  return out;
}

const TYPED: Record<string, (b: ArrayBuffer) => ArrayLike<number> | BigInt64Array> = {
  float32: (b) => new Float32Array(b),
  int16: (b) => new Int16Array(b),
  int32: (b) => new Int32Array(b),
  int64: (b) => new BigInt64Array(b),
  bool: (b) => new Uint8Array(b),
  // 半精度はビットのまま（toInputs が Uint16Array をそのまま渡す）
  float16: (b) => new Uint16Array(b),
  int8: (b) => new Int8Array(b),
};

/** テスト用：fixture の局面を WASM で作り直して観測を比べ（mj-wasm の match_fixture。rows.json の種・席で）、fixture の入力を onnxruntime-web に入れて PyTorch の logits と比べる */
async function verifyModel(id: string, base: string): Promise<VerifyReport> {
  const dir = new URL(`${id}/`, base);
  const manifest = (await (await fetch(new URL("manifest.json", dir))).json()) as {
    fixture: { rows: number; seed: number; rows_file?: string };
    rules: { length?: string }; verification?: { prob_tolerance?: number };
    reward: { section: { offset: number } };
    inputs: { name: string }[];
    actions: { count: number };
  };
  const index = (await (await fetch(new URL("fixture/index.json", dir))).json()) as Record<string, { file: string; dtype: string; shape: number[] }>;
  const raw: Record<string, ArrayBuffer> = {};
  for (const [k, v] of Object.entries(index)) raw[k] = await (await fetch(new URL(`fixture/${v.file}`, dir))).arrayBuffer();
  // 観測：WASM の中で局面を作り直す
  const fc = new FixtureCheck(JSON.stringify(index), manifest.fixture.rows, manifest.fixture.seed);
  for (const k of Object.keys(index)) fc.add(k, new Uint8Array(raw[k]!));
  // 行ごとの対局の種・席・局・イベント（rows.json）で局面を作る（ない古い書き出しは作り直さない：run が例外）
  if (manifest.fixture.rows_file) fc.set_rows(await (await fetch(new URL(`fixture/${manifest.fixture.rows_file}`, dir))).text());
  // fixture の対局の形は manifest のルールのまま（③ のモデルは半荘）
  // ルール・報酬は manifest のとおり（フィーバー三麻のモデルは広い卓・報酬なし）
  const observation = JSON.parse(fc.run_manifest(JSON.stringify(manifest))) as Record<string, unknown>;
  fc.free();
  // 推論：1 行ずつ（batch 1、対局と同じ）
  const model = await loadModel(id, base);
  const arr: Record<string, ArrayLike<number> | BigInt64Array> = {};
  for (const [k, v] of Object.entries(index)) arr[k] = TYPED[v.dtype]!(raw[k]!);
  const rows = manifest.fixture.rows;
  // 行動の数（325：今の卓、370：広い卓）
  const n = manifest.actions.count;
  const width = (k: string) => index[k]!.shape.slice(1).reduce((a, b) => a * b, 1);
  const torch = arr.logits_torch as Float32Array;
  const mask = arr.mask as Uint8Array;
  const t = new Timing();
  let maxDiff = 0;
  let maxProb = 0;
  let agree = 0;
  // 確率（使える行動の中の softmax）：判定は確率の差と最大確率の行動の一致（ONNX_EXPORT、2026-12-11。logits の差は記録だけ）
  const softmax = (v: ArrayLike<number>, off: number, legal: number[]): number[] => {
    const mx = Math.max(...legal.map((i) => v[off + i]!));
    const e = legal.map((i) => Math.exp(v[off + i]! - mx));
    const z = e.reduce((a, b) => a + b, 0);
    return e.map((x) => x / z);
  };
  for (let r = 0; r < rows; r++) {
    const row: Row = {};
    for (const inp of manifest.inputs) {
      const w = width(inp.name);
      const a = arr[inp.name]!;
      row[inp.name] = (a as Float32Array).subarray(r * w, (r + 1) * w);
    }
    const t0 = performance.now();
    const lg = await model.logits(row);
    t.add(performance.now() - t0);
    let best = -1;
    let bestT = -1;
    for (let i = 0; i < n; i++) {
      if (!mask[r * n + i]) continue;
      maxDiff = Math.max(maxDiff, Math.abs(lg[i]! - torch[r * n + i]!));
      if (best < 0 || lg[i]! > lg[best]!) best = i;
      if (bestT < 0 || torch[r * n + i]! > torch[r * n + bestT]!) bestT = i;
    }
    if (best === bestT) agree++;
    const legal: number[] = [];
    for (let i = 0; i < n; i++) if (mask[r * n + i]) legal.push(i);
    const po = softmax(lg, 0, legal);
    const pt = softmax(torch, r * n, legal);
    for (let j = 0; j < legal.length; j++) maxProb = Math.max(maxProb, Math.abs(po[j]! - pt[j]!));
  }
  const tol = manifest.verification?.prob_tolerance ?? 1e-4;
  return { id, observation, inference: { rows, max_abs_diff_legal: maxDiff, max_prob_diff_legal: maxProb, prob_tolerance: tol, argmax_agree: agree, timing: t.summary() } };
}

self.onmessage = async (ev: MessageEvent<GameRequest>) => {
  const req = ev.data;
  // エンジンの WASM を読めない：どの依頼もできない（次の依頼でもう一度読みにいく）
  try {
    ready ??= init();
    await ready;
  } catch (e) {
    ready = null;
    post({ type: "error", message: String(e), fatal: true, cause: "wasm" });
    return;
  }
  try {
    switch (req.op) {
      case "start": {
        const my = ++gen;
        humanWait = null;
        winWait = null;
        autos = new SeatAutos();
        autoSeat = req.config.human_seat;
        if (req.auto) autos.set(autoSeat, req.auto);
        // 対局の途中で落ちた（モデルを読めない・エンジンの例外）：その対局は続けられない
        run(req.config, req.opponents, req.pacing, req.modelBase, my).catch((e: unknown) => {
          if (my !== gen) return;
          if (e instanceof ModelLoadError) post({ type: "error", message: e.message, fatal: true, cause: "model", model: e.model, ...(e.mismatch ? { mismatch: true as const } : {}) });
          else post({ type: "error", message: String(e), fatal: true, cause: "game" });
        });
        break;
      }
      case "win_ok":
        // 前の窓への遅れた OK は捨てる（次の窓を飛ばさない）
        if (winWait?.at.kyoku_idx !== req.kyoku_idx || winWait.at.event_idx !== req.event_idx) break;
        winWait.ok();
        winWait = null;
        break;
      case "act": {
        const { op: _, ...reply } = req;
        if (humanWait) {
          const f = humanWait;
          humanWait = null;
          f({ ...reply, at: clock.now() });
        } else post({ type: "rejected", action: req.action, message: "no decision is waiting for you" });
        break;
      }
      case "auto":
        autos.set(autoSeat, req.auto);
        break;
      case "pause":
        clock.pause();
        break;
      case "resume":
        clock.resume();
        break;
      case "shown": {
        const t = clock.now();
        if (!shownAt.has(req.decision)) shownAt.set(req.decision, t);
        shownWait.get(req.decision)?.(t);
        shownWait.delete(req.decision);
        break;
      }
      case "timing_log":
        if (!session?.is_over()) throw new Error("the timing log is given only after the game");
        post({ type: "timing_log", text: `${timingLines.map((l) => JSON.stringify(l)).join("\n")}\n` });
        break;
      case "nuki": {
        // 予定を立てて、最初の 1 枚を人の行動として渡す。続きは runGame がエンジンの nuki_next でもらう
        if (!humanWait || !session) {
          post({ type: "rejected", action: "nuki", message: "no decision is waiting for you" });
          break;
        }
        let first: string;
        try {
          first = req.tiles === "all" ? session.nuki_all() : session.nuki_tiles(JSON.stringify(req.tiles));
        } catch (e) {
          post({ type: "rejected", action: "nuki", message: String(e) });
          break;
        }
        const f = humanWait;
        humanWait = null;
        const { op: _, tiles: __, ...meta } = req;
        f({ ...meta, action: first, at: clock.now() });
        break;
      }
      case "log":
        if (!session) throw new Error("no game");
        post({ type: "log", text: session.finished_log() });
        break;
      case "check_models": {
        const results: Record<string, ModelCheck> = {};
        const r = rulesArg(req.rules);
        for (const [id, text] of Object.entries(req.manifests)) results[id] = JSON.parse(model_check(text, req.length, r)) as ModelCheck;
        post({ type: "models", results, shape: JSON.parse(rules_shape(req.length, r)) as RulesShape, id: req.id });
        break;
      }
      case "rules_basic":
        post({ type: "rules_basic", forms: JSON.parse(rules_edit_basic()) as BasicForm[], id: req.id });
        break;
      case "rules_view": {
        const e = JSON.stringify(req.edits);
        const full = JSON.parse(rules_full(req.base, e)) as Record<string, Record<string, unknown>>;
        let view: RulesView | null = null;
        // 詳細設定のない基本（フィーバー三麻）は窓がない（入口を出さない：CUSTOM_RULES_PLAN §2.1）
        if ((JSON.parse(rules_edit_basic()) as BasicForm[]).find((f) => f.base === req.base)?.edit) view = JSON.parse(rules_edit_view(req.base, e)) as RulesView;
        post({ type: "rules_view", view, full, id: req.id });
        break;
      }
      case "rules_string_out":
        post({ type: "rules_string", text: await packRules(rules_string_json(req.base, JSON.stringify(req.edits))), id: req.id });
        break;
      case "rules_string_in": {
        const u = await unpackRules(req.text);
        post({ type: "rules_string_read", result: u.ok ? (JSON.parse(rules_string_read(u.json)) as RulesRead) : { ok: false, reason: u.reason }, id: req.id });
        break;
      }
      case "rules_edit":
        post({ type: "rules_edited", result: JSON.parse(rules_edit(req.base, JSON.stringify(req.edits), req.key, JSON.stringify(req.value))) as RulesEdited, id: req.id });
        break;
      case "tiles_edit":
        post({ type: "rules_edited", result: JSON.parse(tiles_edit(req.base, JSON.stringify(req.edits), JSON.stringify(req.tileOp))) as RulesEdited, id: req.id });
        break;
      case "tiles_view":
        post({ type: "tiles_view", view: JSON.parse(tiles_view(req.base, JSON.stringify(req.edits))) as TilesView, id: req.id });
        break;
      case "tiles_csv_out":
        post({ type: "tiles_csv", text: tiles_csv_write(JSON.stringify(req.rows)), id: req.id });
        break;
      case "tiles_csv_in":
        post({ type: "tiles_csv_read", result: JSON.parse(tiles_csv_read(req.text)) as TilesCsvRead, id: req.id });
        break;
      case "selfplay":
        post({ type: "selfplay", result: await selfplay(req.games, req.seed, req.seats, req.modelBase ?? "", req.length, req.rules) });
        break;
      case "verify_model":
        post({ type: "verify", report: await verifyModel(req.id, req.modelBase) });
        break;
      case "rebuild": {
        // 今の対局（session）とは別の GameSession で進める
        const s = new GameSession(JSON.stringify(req.record.config));
        try {
          const rulebot = (seat: number) => s.rulebot(seat);
          const opp = new Map<number, Opponent>();
          for (const [seat, spec] of Object.entries(req.record.opponents)) opp.set(Number(seat), await makeOpponent(spec, req.modelBase, rulebot, req.record.config));
          post({ type: "rebuilt", result: await rebuild(req.record, s, (seat) => opp.get(seat) ?? new RuleBotOpponent(rulebot), check_full_log) });
        } finally {
          s.free();
        }
        break;
      }
      case "test_clock": {
        const c = (testClock ??= new ManualClock());
        await c.advance(req.by === "next" ? 0 : req.by);
        // もう人が聞かれていれば、進めない（持ち時間は、画面が選択肢を描いてから数える）
        if (req.by === "next" && humanWait === null) await c.next();
        post({ type: "test_clock", now: c.now(), asked: humanWait !== null });
        break;
      }
      case "timing":
        if (session && !session.is_over()) throw new Error("timing is given only after the game ends");
        post({ type: "timing", summary: timing.summary(), pacing: pacer.stats });
        break;
    }
  } catch (e) {
    post({ type: "error", message: String(e) });
  }
};
