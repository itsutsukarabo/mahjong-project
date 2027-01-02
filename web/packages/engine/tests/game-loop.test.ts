// 待ちと送り方（GAME_PROTOCOL §5.1、GAME_UI §9.7・§9.11）：本物のエンジン（WASM）を偽の時計で進め、画面が受け取るものの時刻と形を見る。
// 乱数の種はどれも固定（ふらつかない）。
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import init, { GameSession, action_name } from "../pkg/mj_wasm.js";
import { type Engine, type LoopIo, MOVE_MS, SHOWN_SLACK_MS, asHuman, runGame } from "../src/game-loop";
import { rowPhaseMs } from "@mj/table-model";
import type { GameMessage, GameUpdate, HumanReply, TimingLine } from "../src/game-protocol";
import { OnnxOpponent, type Opponent, type PolicyModel, RuleBotOpponent, Timing } from "../src/opponent";
import { type Clock, DEFAULT_PACING, NO_PACING, Pacer, type Pacing, PausableClock, REPLACEMENT_MS, cryptoRandom, realClock } from "../src/pacing";

beforeAll(async () => {
  await init({ module_or_path: readFileSync(new URL("../pkg/mj_wasm_bg.wasm", import.meta.url)) });
});

class FakeClock implements Clock {
  t = 0;
  now = () => this.t;
  sleep = (ms: number) => {
    this.t += ms;
    return Promise.resolve();
  };
}

/** 種から決まる乱数（mulberry32） */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

interface Post {
  t: number;
  u: GameUpdate;
  /** 送った後に相手の判断があったか（エンジンから。画面には渡らない値） */
  opponentsAsked: boolean;
}
interface Opts {
  seed: number;
  length?: "single" | "hanchan";
  pacing?: Pacing;
  waitSeed?: number;
  /** 相手 1 人の判断にかかる時間（ms） */
  think?: () => number;
  /** 人が返すまでの時間（ms） */
  humanThink?: number;
  opponent?: (s: GameSession) => Opponent;
  /** 人の選び方（なければ、種から決まる乱数で選択肢のどれか） */
  human?: Policy;
  /** ルール（なければ天鳳三麻） */
  rules?: "fever-sanma";
}
/** shown：選択肢が来た update（画面が描いたもの。nuki_all などはここから読む：エンジンに始めから update を作り直させない） */
type Policy = (s: GameSession, seat: number, choices: string[], shown?: GameUpdate) => string;

/** 先に選ぶ行動の種類（あれば）、ほかは RuleBot。crates/mj-wasm の game.rs の a_nuki_… の打ち方（bot・eager）と同じ */
const prefer =
  (...kinds: string[]): Policy =>
  (s, seat, ch) => {
    for (const k of kinds) {
      const c = ch.find((x) => x.startsWith(k));
      if (c) return c;
    }
    const a = s.rulebot(seat);
    return a === "kita" && ch.includes("kita:tsumogiri") ? "kita:tsumogiri" : a;
  };
const OWN_CALLS = ["kita", "ankan", "kakan"];

async function play(o: Opts): Promise<{ posts: Post[]; log: string; human: number; pacer: Pacer; actions: string[] }> {
  // 偽の時計だけで進むと、ほかの仕事（vitest の報告）に回らないので、1 局ごとに譲る
  await new Promise((r) => setImmediate(r));
  const human = o.seed % 3;
  const s = new GameSession(
    JSON.stringify({ seed: `0x${o.seed.toString(16)}`, human_seat: human, salt: "00112233445566778899aabbccddeeff", game_id: `t${o.seed}`, players: ["a", "b", "c"], engine_git: "test", length: o.length ?? "single", ...(o.rules && { rules: o.rules, time: { enabled: false, per_action: 0, reserve: 0 } }) }),
  );
  const clock = new FakeClock();
  const pacer = new Pacer(o.pacing ?? DEFAULT_PACING, clock, rng(o.waitSeed ?? o.seed));
  const inner = o.opponent?.(s) ?? new RuleBotOpponent((seat) => s.rulebot(seat));
  const opponent: Opponent = {
    name: "test",
    choose: async (i) => {
      clock.t += o.think?.() ?? 0;
      return inner.choose(i);
    },
  };
  const posts: Post[] = [];
  const actions: string[] = [];
  let choices: string[] = [];
  let shown: GameUpdate | undefined;
  let total = 0;
  const pick = rng(o.seed + 1);
  await runGame(s as Engine, () => opponent, human, pacer, {
    post: (m: GameMessage) => {
      // 結果の窓の知らせ（どのルールでも和了・流局の後。win-wait.test.ts で見る）は、ここでは数えない
      if (m.type === "win_wait") return;
      if (m.type !== "update") throw new Error(`unexpected ${m.type}`);
      const { type: _, ...u } = m;
      expect(u.from).toBe(total);
      total += u.events.length;
      choices = u.choices ?? [];
      shown = u;
      // 打牌・人の抜きと槓で止まっている（後ろの行がまだない）ときだけ、その行動への判断
      const own = OWN_CALLS.includes(last(u).type) && last(u).actor === human;
      const stopped = (last(u).type === "dahai" || own) && s.send_plan(total) === "[]";
      posts.push({ t: clock.t, u, opponentsAsked: stopped && (JSON.parse(s.opponents()) as unknown[]).length > 0 });
    },
    human: async () => {
      // 選択肢は post の後に見える（Worker と同じ順）
      await Promise.resolve();
      // 人の判断ごとに event loop に手を戻す（相手の答えも時計もすぐ解決するので、await だけでは半荘が 1 つの塊になる。GAME_UI §8.5 S1-0e）
      await new Promise<void>((r) => setImmediate(r));
      clock.t += o.humanThink ?? 0;
      const a = o.human ? o.human(s, human, choices, shown!) : choices[Math.floor(pick() * choices.length)]!;
      actions.push(a);
      return a;
    },
    winOk: async () => {},
    alive: () => true,
    // 偽の時計を渡す（渡さないと runGame は本物の時計で、演出の待ちが本当に眠る。重い PC では起きるのが遅れる）
  }, clock);
  const log = s.finished_log();
  s.free();
  return { posts, log, human, pacer, actions };
}

const last = (u: GameUpdate) => u.events.at(-1) as { type: string; actor?: number };

/** 2 つの標本の分布の差（コルモゴロフ・スミルノフ）と、有意水準 1% の境 */
function ks(a: number[], b: number[]): { d: number; limit: number } {
  const x = [...a].sort((p, q) => p - q);
  const y = [...b].sort((p, q) => p - q);
  let [i, j, d] = [0, 0, 0];
  while (i < x.length && j < y.length) {
    const v = Math.min(x[i]!, y[j]!);
    while (i < x.length && x[i]! <= v) i++;
    while (j < y.length && y[j]! <= v) j++;
    d = Math.max(d, Math.abs(i / x.length - j / y.length));
  }
  return { d, limit: 1.63 * Math.sqrt((x.length + y.length) / (x.length * y.length)) };
}

/** 打牌を送ってから次の `update` までの時間を、その打牌に相手の判断があったかで分ける（人も聞かれた打牌は別） */
async function gaps(games: number, opts: Omit<Opts, "seed">) {
  const out = { asked: [] as number[], not: [] as number[], turn: [] as number[], late: 0, waits: 0 };
  for (let seed = 1; seed <= games; seed++) {
    const r = await play({ ...opts, seed });
    out.late += r.pacer.stats.late;
    out.waits += r.pacer.stats.waits;
    r.posts.forEach((p, i) => {
      const next = r.posts[i + 1];
      if (!next) return;
      const e = last(p.u);
      if (e.type === "dahai") (p.opponentsAsked ? out.asked : out.not).push(next.t - p.t);
      else if ((e.type === "tsumo" || e.type === "pon") && e.actor !== r.human) out.turn.push(next.t - p.t);
    });
  }
  return out;
}

describe("the waits (GAME_UI 9.7)", () => {
  it("after a discard: 0.4-1.0 s, the same distribution whether or not an opponent had a choice", async () => {
    const think = rng(99);
    const g = await gaps(90, { think: () => 20 + 60 * think() });
    console.log(`discards: ${g.asked.length} with and ${g.not.length} without a decision of the opponents, turns ${g.turn.length}`);
    expect(g.asked.length + g.not.length).toBeGreaterThan(2000);
    expect(g.asked.length).toBeGreaterThan(150);
    for (const v of [...g.asked, ...g.not]) {
      expect(v).toBeGreaterThanOrEqual(400 - 1e-6);
      expect(v).toBeLessThanOrEqual(1000 + 1e-6);
    }
    const r = ks(g.asked, g.not);
    console.log(`KS ${JSON.stringify(r)}`);
    expect(r.d).toBeLessThan(r.limit);
    // 一様：平均 0.7 秒・0.5 秒
    const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
    expect(Math.abs(mean([...g.asked, ...g.not]) - 700)).toBeLessThan(15);
    expect(Math.abs(mean(g.turn) - 500)).toBeLessThan(15);
    for (const v of g.turn) {
      expect(v).toBeGreaterThanOrEqual(300 - 1e-6);
      expect(v).toBeLessThanOrEqual(700 + 1e-6);
    }
    expect(g.late).toBe(0);
  }, 120_000);

  it("records when the opponents took longer than the wait (then the wait could tell)", async () => {
    const g = await gaps(12, { think: () => 1200 });
    expect(g.late).toBeGreaterThan(0);
    // この測り方で、漏れがあれば見つかること
    const r = ks(g.asked, g.not);
    expect(r.d).toBeGreaterThan(r.limit);
  }, 60_000);

  it("runs on the fake clock only: nothing waits on the real clock, whose timers wake late on a busy PC (2027-01-01)", async () => {
    // 2027-01-01 02:02・02:44 の手元の確かめ（CPU 100%・Idle）で下のテストが 60 秒を越えた。play が runGame に偽の時計を渡しておらず、
    // 和了・流局の演出の待ち（waitPhase）が本物の setTimeout で眠っていた（静かな時でも 40 局の 19 秒のうち 8 割が眠り）
    const sleeps: number[] = [];
    let nows = 0;
    const { sleep, now } = realClock;
    realClock.sleep = (ms) => (sleeps.push(ms), sleep(ms));
    realClock.now = () => (nows++, now());
    let ends = 0;
    try {
      for (let seed = 1; seed <= 5; seed++) {
        const r = await play({ seed, humanThink: 5000 });
        ends += r.posts.filter((p) => p.u.events.some((e) => e.type === "hora" || e.type === "ryukyoku")).length;
      }
    } finally {
      Object.assign(realClock, { sleep, now });
    }
    // 結果の窓（演出の待ちのある所）を通っている
    expect(ends).toBeGreaterThan(0);
    expect(sleeps).toEqual([]);
    expect(nows).toBe(0);
  }, 60_000);

  it("is measured from the discard: nothing is added when the human was slower", async () => {
    let checked = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const r = await play({ seed, humanThink: 5000 });
      r.posts.forEach((p, i) => {
        if (last(p.u).type !== "dahai" || p.u.choices === null) return;
        expect(r.posts[i + 1]!.t - p.t).toBe(5000);
        checked++;
      });
      expect(r.pacer.stats.late).toBe(0);
    }
    expect(checked).toBeGreaterThan(5);
  }, 60_000);

  // 抜き・槓の後の決まった間：REPLACEMENT_MS と、送った行の演出の長さ（@mj/table-model の表から引く。2da0ba5d の Pacer の決まり）の長い方。
  // 数は書かずに表から引く（対戦 2027-01-02 18:27 の了解、演出の待ちの表をアクションごとにした時の直し）
  const pauseOf = (u: GameUpdate) => Math.max(REPLACEMENT_MS, ...u.events.map((e) => rowPhaseMs(e as unknown as Record<string, unknown>)));
  const LONGEST_PAUSE = Math.max(REPLACEMENT_MS, ...["kita", "ankan", "kakan"].map((type) => rowPhaseMs({ type })));

  it("after the human's own nuki or kan: shown at once, then the same fixed pause whether or not an opponent could win on it", async () => {
    // 相手がロンできる種（まれなので決めておく。外れたら game.rs の MJ_SCAN_NUKI=1 で探し直す）と、ふつうの種
    const CAN_WIN: [number, Policy][] = [...[1124, 10290].map((s): [number, Policy] => [s, prefer("kita")]), ...[1755, 2117, 5764].map((s): [number, Policy] => [s, prefer("kakan", "ankan", "kita", "pon")])];
    const games: [number, Policy][] = [...CAN_WIN, ...Array.from({ length: 40 }, (_, i): [number, Policy] => [i + 1, prefer("kakan", "ankan", "kita", "pon")])];
    const run = async (think: () => number) => {
      const out = { can: [] as number[], cannot: [] as number[], kinds: new Set<string>(), canKinds: new Set<string>(), late: 0 };
      for (const [seed, human] of games) {
        const r = await play({ seed, human, think, humanThink: 700, opponent: (s) => ({ name: "t", choose: async (i) => prefer("kita")(s, i.seat, i.choices) }) });
        out.late += r.pacer.stats.late;
        r.posts.forEach((p, i) => {
          const e = last(p.u);
          const own = p.u.events.filter((x) => OWN_CALLS.includes(x.type as string) && x.actor === r.human);
          // 人の抜き・槓はいつも update の最後の行で、人が選んですぐ届く
          expect(own.length).toBeLessThanOrEqual(1);
          if (own.length === 0) return;
          expect(e).toBe(own[0]);
          expect(p.t - r.posts[i - 1]!.t).toBe(700);
          out.kinds.add(e.type);
          if (p.opponentsAsked) out.canKinds.add(e.type);
          // 決まった間（pauseOf）との差
          (p.opponentsAsked ? out.can : out.cannot).push(r.posts[i + 1]!.t - p.t - pauseOf(p.u));
        });
      }
      return out;
    };
    const rnd = rng(7);
    const a = await run(() => 20 + 100 * rnd());
    console.log(`own nuki and kan: ${a.can.length} that an opponent could win on (${[...a.canKinds]}), ${a.cannot.length} not (${[...a.kinds]})`);
    expect(a.can.length).toBeGreaterThanOrEqual(5);
    expect(a.cannot.length).toBeGreaterThan(30);
    expect([...a.canKinds].sort()).toEqual(["kakan", "kita"]);
    expect([...a.kinds].sort()).toEqual(["ankan", "kakan", "kita"]);
    for (const v of [...a.can, ...a.cannot]) expect(v).toBeCloseTo(0, 6);
    expect(a.late).toBe(0);
    // 推論がこの間より長ければ、延びて分かる：late に残る
    const b = await run(() => LONGEST_PAUSE + 30);
    expect(Math.min(...b.can)).toBeGreaterThan(0);
    for (const v of b.cannot) expect(v).toBeCloseTo(0, 6);
    expect(b.late).toBeGreaterThanOrEqual(b.can.length);
  }, 120_000);

  it("after a riichi on a fever table, the engine pulls a drawn tile without asking (one choice): no decision, shown at once, then the same fixed pause", async () => {
    // 画面のテストと同じ局（tests/game-fever-scenarios.json の riichi_kita。crates/mj-wasm/tests/fever_session.rs が作る）。人の席は種 % 3
    const list = JSON.parse(readFileSync(new URL("../../../apps/replay/tests/game-fever-scenarios.json", import.meta.url), "utf8")) as { name: string; seed: string; seat: number; actions: string[] }[];
    const sc = list.find((x) => x.name === "riichi_kita")!;
    expect(Number(sc.seed) % 3).toBe(sc.seat);
    const script = [...sc.actions];
    const r = await play({ seed: Number(sc.seed), rules: "fever-sanma", human: () => script.shift()!, humanThink: 700, pacing: { ...DEFAULT_PACING, win: 0 } });
    expect([script, r.actions]).toEqual([[], sc.actions]);
    const reached = r.posts.findIndex((p) => p.u.events.some((e) => e.type === "reach_accepted" && e.actor === r.human));
    expect(reached).toBeGreaterThan(0);
    const pulls = r.posts.flatMap((p, i) => (i > reached && last(p.u).type === "kita" && last(p.u).actor === r.human ? [i] : []));
    expect(pulls.length).toBeGreaterThan(0);
    for (const i of pulls) {
      const p = r.posts[i]!;
      // 聞かずに抜く：選択肢も判断の番号もなく、ツモの行と一緒に届く。次（嶺上のツモ）までは人の抜きと同じ決まった間（pauseOf）
      expect([p.u.choices, p.u.decision ?? null]).toEqual([null, null]);
      expect(p.u.events.map((e) => e.type).slice(-2)).toEqual(["tsumo", "kita"]);
      expect(r.posts[i + 1]!.t - p.t).toBeCloseTo(pauseOf(p.u), 6);
    }
    // 立直の後の人の判断は 0（行動は台本の立直まで）
    expect(r.posts.slice(reached + 1).filter((p) => p.u.choices !== null)).toEqual([]);
  });

  it("does not wait after an opponent's nuki: it comes together with the replacement draw", async () => {
    let nuki = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const r = await play({ seed });
      for (const p of r.posts) {
        const ty = p.u.events.map((e) => e.type);
        ty.forEach((t, i) => {
          if (t !== "kita" || p.u.events[i]!.actor === r.human || (i === ty.length - 1 && p.u.choices?.includes("ron"))) return;
          nuki++;
          expect(["tsumo", "dora", "hora"]).toContain(ty[i + 1]);
        });
      }
    }
    expect(nuki).toBeGreaterThan(30);
  }, 60_000);

  it("nuki all (GAME_PROTOCOL 5.2): one north at a time, each shown at once with the same pause before its replacement draw", async () => {
    // 人：北が 2 枚以上抜けるなら全抜き（Worker の nuki と同じく、エンジンが最初の 1 枚を返す）。ほかは RuleBot
    const all: Policy = (s, seat, ch, shown) => (shown!.nuki_all >= 2 ? s.nuki_all() : prefer()(s, seat, ch, shown));
    let [presses, runs, longest] = [0, 0, 0];
    for (let seed = 1; seed <= 150; seed++) {
      const r = await play({ seed, human: all, humanThink: 300 });
      presses += r.actions.filter((a) => a.startsWith("kita")).length;
      r.posts.forEach((p, i) => {
        expect(typeof p.u.nuki_all).toBe("number");
        expect(typeof p.u.nuki_stopped).toBe("boolean");
        const e = last(p.u);
        if (e.type !== "kita" || e.actor !== r.human) return;
        // 抜きはいつも update の最後で、次（嶺上のツモ）までは決まった間
        expect(r.posts[i + 1]!.t - p.t).toBeCloseTo(pauseOf(p.u), 6);
        // 続けて抜く途中は、選択肢を出さずに次の抜きがすぐ来る
        const next = r.posts[i + 1]!;
        const after = r.posts[i + 2];
        if (next.u.choices === null && last(next.u).type === "tsumo" && after && last(after.u).type === "kita") {
          expect(after.t - next.t).toBe(0);
          runs++;
        }
      });
      let run = 0;
      for (const a of r.posts.flatMap((p) => p.u.events)) {
        if (a.type === "kita" && a.actor === r.human) longest = Math.max(longest, ++run);
        else if (a.type === "dahai") run = 0;
      }
    }
    console.log(`nuki all: ${presses} first nukis by the human, ${runs} norths taken without asking, ${longest} in one turn at most`);
    expect(presses).toBeGreaterThan(5);
    expect(runs).toBeGreaterThanOrEqual(3);
    expect(longest).toBeGreaterThanOrEqual(2);
  }, 120_000);

  it("the default randomness of the waits is in [0, 1)", () => {
    const v = Array.from({ length: 2000 }, cryptoRandom);
    expect(v.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(Math.abs(v.reduce((a, b) => a + b, 0) / v.length - 0.5)).toBeLessThan(0.05);
  });
});

/** 抽選の相手：どの行動も同じ logits のモデル（softmax が一様になり、乱数だけで選ぶ） */
const flat: PolicyModel = {
  manifest: { experiment: "flat", update: 0, inputs: [], outputs: [{ name: "logits" }], actions: { count: 325 }, observation: { max_events: 192 } },
  logits: () => Promise.resolve(new Float32Array(325)),
};
const sampler = () => new OnnxOpponent(flat, "sample", action_name, new Timing());

describe("the shout phase of the lines sent (owner 2027-01-02 15:35, the 2nd: the waits per action)", () => {
  it("a game alone: after a line with a shout, the next update waits for its phase in the table; without the table it goes on at once, with the same log", async () => {
    const bare: Pacing = { afterDiscard: [0, 0], turn: [0, 0], replacement: [0, 0] };
    const shout = { chi: 700, pon: 700, kan: 700, kita: 700, reach: 700 };
    const called = ["chi", "pon", "daiminkan", "ankan", "kakan", "kita", "reach"];
    // 人に選択肢を送った update の後は、人が答えるまで（人は演出の間に選んでよく、自分の行動はすぐ返る）。見るのは選択肢のない update の後
    const gapsOf = (posts: Post[]) => posts.slice(0, -1).flatMap((p, i) => (p.u.choices === null && p.u.events.some((e) => called.includes(String(e.type))) ? [posts[i + 1]!.t - p.t] : []));
    const a = await play({ seed: 4, pacing: { ...bare, shout } });
    const g = gapsOf(a.posts);
    expect(g.length).toBeGreaterThan(0);
    for (const v of g) expect(v).toBeGreaterThanOrEqual(700);
    const b = await play({ seed: 4, pacing: { ...bare, shout: false } });
    expect(b.log).toBe(a.log);
    expect(gapsOf(b.posts).filter((v) => v > 0)).toEqual([]);
  });
});

describe("the log (determinism)", () => {
  it("does not depend on the waits, and sampling opponents follow the game seed", async () => {
    const logs = new Set<string>();
    for (let seed = 1; seed <= 6; seed++) {
      for (const length of ["single", "hanchan"] as const) {
        if (length === "hanchan" && seed > 1) continue;
        const a = await play({ seed, length, opponent: sampler, waitSeed: 1 });
        const b = await play({ seed, length, opponent: sampler, waitSeed: 2, think: () => 100 });
        const c = await play({ seed, length, opponent: sampler, pacing: NO_PACING });
        expect(a.log.length).toBeGreaterThan(1000);
        expect(b.log).toBe(a.log);
        expect(c.log).toBe(a.log);
        // 待ちは変わっている（同じ乱数を比べただけではない）。受け取る中身は同じ
        expect(b.posts.map((p) => p.t)).not.toEqual(a.posts.map((p) => p.t));
        expect(b.posts.map((p) => p.u)).toEqual(a.posts.map((p) => p.u));
        expect(c.posts.at(-1)!.t).toBe(0);
        logs.add(a.log);
      }
    }
    expect(logs.size).toBe(7);
  }, 120_000);
});

/** 予定表つきの偽の時計：みんなが待ちに入ったら、一番早い待ちまで時間を進める（持ち時間の数えを、本物の時間なしで確かめる） */
class SimClock implements Clock {
  t = 0;
  private timers: { at: number; f: () => void }[] = [];
  /** タイマーがこの ms だけ早く起きる（実時間の setTimeout が ms に丸めるのをまねる。CI で起きた） */
  constructor(private readonly early = 0) {}
  now = () => this.t;
  sleep = (ms: number) => new Promise<void>((f) => this.timers.push({ at: this.t + Math.max(0, ms > this.early ? ms - this.early : ms), f }));
  async run(done: () => boolean): Promise<void> {
    for (let idle = 0; !done(); ) {
      await new Promise((r) => setImmediate(r));
      if (done()) return;
      this.timers.sort((a, b) => a.at - b.at);
      const x = this.timers.shift();
      if (!x) {
        if (++idle > 1000) throw new Error("stuck: nothing to wait for");
        continue;
      }
      idle = 0;
      this.t = Math.max(this.t, x.at);
      x.f();
    }
  }
}

interface Timed {
  seed: number;
  time?: { per_action: number; reserve: number } | null;
  /** 人が考える時間（ms。描いた時から）。null なら答えない（時間切れ） */
  think: (choices: string[], n: number) => number | null;
  /** 画面が描くまで（ms、update を送ってから）。null なら shown を送らない */
  draw?: number | null;
  /** 一度だけ、前の判断の番号で答える（遅れて届いた行動） */
  stale?: boolean;
  /** 相手 1 人の判断にかかる時間（ms） */
  oppThink?: number;
  /** タイマーが早く起きる ms（SimClock の early） */
  early?: number;
  /** 一時停止（下の時計の時刻 at から ms の間。§9.21） */
  pauses?: { at: number; ms: number }[];
}

async function playTimed(o: Timed) {
  const human = o.seed % 3;
  const config: Record<string, unknown> = { seed: `0x${o.seed.toString(16)}`, human_seat: human, salt: "00112233445566778899aabbccddeeff", game_id: `t${o.seed}`, players: ["a", "b", "c"], engine_git: "test", length: "single" };
  if (o.time) config.time = { enabled: true, ...o.time };
  const s = new GameSession(JSON.stringify(config));
  const sim = new SimClock(o.early ?? 0);
  // 輪・相手・人の時間は一時停止できる時計で測る（画面の時間も止めている間は数えない）。止める・戻すは下の時計で決める
  const clock = new PausableClock(sim);
  for (const p of o.pauses ?? []) {
    void sim.sleep(p.at).then(() => clock.pause());
    void sim.sleep(p.at + p.ms).then(() => clock.resume());
  }
  const pacer = new Pacer(DEFAULT_PACING, clock, rng(o.seed));
  const posts: { t: number; m: GameMessage }[] = [];
  const records: TimingLine[] = [];
  let latest: GameUpdate | null = null;
  let postedAt = 0;
  let n = 0;
  let staleLeft = o.stale ?? false;
  let lastDecision = -1;
  let done = false;
  const shownAt = (d: number) => (latest?.decision === d ? postedAt + (o.draw ?? 0) : clock.now());
  const io: LoopIo = {
    post: (m) => {
      posts.push({ t: sim.t, m });
      if (m.type === "update" && m.choices !== null) {
        latest = m;
        postedAt = clock.now();
      }
    },
    human: async () => {
      await Promise.resolve();
      const u = latest!;
      const ch = u.choices!;
      if (staleLeft && lastDecision >= 0) {
        staleLeft = false;
        return { action: ch[0]!, decision: lastDecision, at: clock.now() };
      }
      lastDecision = u.decision!;
      const think = o.think(ch, n++);
      if (think === null) return new Promise<HumanReply>(() => {});
      const start = shownAt(u.decision!);
      await clock.sleep(start + think - clock.now());
      const a = ch.find((c) => c.startsWith("dahai:") && c.endsWith(":tsumogiri")) ?? (ch.includes("pass") ? "pass" : ch[0]!);
      return { action: a, decision: u.decision!, screen_ms: think, at: clock.now() };
    },
    shown: o.draw === null ? undefined : async (d) => {
      const at = shownAt(d);
      if (at > clock.now()) await clock.sleep(at - clock.now());
      return at;
    },
    winOk: async () => {},
    alive: () => true,
    record: (l) => records.push(l),
  };
  const bot = new RuleBotOpponent((seat) => s.rulebot(seat));
  const opp: Opponent = {
    name: "t",
    choose: async (i) => {
      if (o.oppThink) await clock.sleep(o.oppThink);
      return bot.choose(i);
    },
  };
  const game = runGame(s as Engine, () => opp, human, pacer, io, clock).finally(() => (done = true));
  await sim.run(() => done);
  await game;
  const log = s.finished_log();
  s.free();
  return { posts, records, log, human };
}

const clocks = (posts: { t: number; m: GameMessage }[]) => posts.filter((p) => p.m.type === "clock") as { t: number; m: Extract<GameMessage, { type: "clock" }> }[];

describe("the clock (GAME_UI 9.16)", () => {
  it("counts from the drawing of the choices, in tenths, every 0.1 s; waits and the opponents' turns are not counted", async () => {
    const r = await playTimed({ seed: 4, time: { per_action: 3, reserve: 20 }, think: () => 1234, draw: 300 });
    const c = clocks(r.posts);
    // 始めは予備だけ。人が答えるたびに残りの予備だけ（1 手の中なので減らない）
    expect(c[0]!.m).toEqual({ type: "clock", decision: null, move: null, reserve: 200, timed_out: false });
    for (const x of c) expect(x.m.reserve).toBe(200);
    // 判断ごとに、描いた時（送ってから 0.3 秒）に 3.0、0.1 秒ごとに 1 ずつ減る
    const byDecision = new Map<number, typeof c>();
    for (const x of c) if (x.m.decision !== null) byDecision.set(x.m.decision, [...(byDecision.get(x.m.decision) ?? []), x]);
    expect(byDecision.size).toBeGreaterThan(5);
    for (const [d, xs] of byDecision) {
      const u = r.posts.find((p) => p.m.type === "update" && p.m.decision === d)!;
      expect(xs[0]!.t - u.t).toBe(300);
      expect(xs.map((x) => x.m.move)).toEqual(Array.from({ length: 13 }, (_, i) => 30 - i));
      xs.forEach((x, i) => expect(x.t - xs[0]!.t).toBe(i * 100));
    }
    const mine = r.records.filter((l) => l.type === "decision" && l.by === "human") as Extract<TimingLine, { type: "decision" }>[];
    expect(mine.length).toBe(byDecision.size);
    for (const l of mine) expect([l.used, l.reserve_after, l.timed_out, l.screen_ms]).toEqual([1.2, 20, false, 1234]);
    // 局を進める側の時間 ≧ 画面の時間（描くまでの 0.3 秒の分だけ長い）
    for (const l of mine) expect(l.side_ms!).toBeCloseTo(1534, 6);
  });

  it("sends each tenth once even when the timer wakes a little early (setTimeout rounds to ms; seen on CI)", async () => {
    const r = await playTimed({ seed: 4, time: { per_action: 3, reserve: 20 }, think: () => 1234, draw: 300, early: 0.4 });
    const byDecision = new Map<number, number[]>();
    for (const x of clocks(r.posts)) if (x.m.decision !== null) byDecision.set(x.m.decision, [...(byDecision.get(x.m.decision) ?? []), x.m.move!]);
    expect(byDecision.size).toBeGreaterThan(5);
    for (const moves of byDecision.values()) expect(moves).toEqual(Array.from({ length: 13 }, (_, i) => 30 - i));
  });

  it("the clock starts when the choices are drawn, even while an opponent is still thinking on the same discard", async () => {
    let together = 0;
    let decisions = 0;
    // 人と相手が同じ打牌に答える種（まれなので決めておく。外れたら crates/mj-wasm の game.rs の scan_together で探し直す）と、ふつうの種
    for (const seed of [74, 106, 227, 236, 278, 1, 2, 3, 4, 5]) {
      const r = await playTimed({ seed, time: { per_action: 3, reserve: 20 }, think: () => 700, draw: 200, oppThink: 250 });
      const lines = r.records as Extract<TimingLine, { type: "decision" }>[];
      for (const p of r.posts) {
        const u = p.m;
        if (u.type !== "update" || u.decision === null) continue;
        const ticks = clocks(r.posts).filter((c) => c.m.decision === u.decision);
        // 描いた時（送ってから 0.2 秒）から、0.1 秒ごと。相手が考えていても遅れない
        expect(ticks[0]!.t - p.t).toBe(200);
        ticks.forEach((c, i) => expect(c.t - ticks[0]!.t).toBe(i * 100));
        decisions++;
      }
      // 人と相手が同じ判断ポイントで考えた回数（人の行と同じ番号の AI の行）
      const human = new Set(lines.filter((l) => l.by === "human").map((l) => l.decision));
      together += lines.filter((l) => l.by === "ai" && human.has(l.decision)).length;
    }
    console.log(`clock: ${decisions} decisions, ${together} with an opponent thinking at the same time`);
    expect(together).toBeGreaterThanOrEqual(5);
  }, 60_000);

  it("takes what goes over one move from the reserve and carries it; at zero the engine decides (tsumogiri or pass), and a late answer is refused", async () => {
    const r = await playTimed({ seed: 4, time: { per_action: 1, reserve: 3 }, think: (_, n) => (n < 3 ? 1999 : null), draw: 0, stale: true });
    const mine = r.records.filter((l) => l.type === "decision" && l.by === "human") as Extract<TimingLine, { type: "decision" }>[];
    // 1.9 秒ずつ：0.9 秒ずつ予備から。3 回目で 0.3 → 0
    expect(mine.slice(0, 3).map((l) => [l.used, l.reserve_after, l.timed_out])).toEqual([
      [1.9, 2.1, false],
      [1.9, 1.2, false],
      [1.9, 0.3, false],
    ]);
    // その後は答えない：1 手の 1.0 秒と残りの予備で時間切れ。行動はエンジンが選んだもの
    const out = mine.slice(3);
    expect(out.length).toBeGreaterThan(3);
    expect(out[0]).toMatchObject({ used: 1.3, reserve_after: 0, timed_out: true, screen_ms: null });
    for (const l of out.slice(1)) expect(l).toMatchObject({ used: 1, reserve_after: 0, timed_out: true });
    for (const l of out) expect(l.action === "pass" || /^dahai:.+:tsumogiri$|^dahai:/.test(l.action), l.action).toBe(true);
    // 前の判断の番号で届いた行動は拒まれ、次の判断に当たらない
    const rejected = r.posts.filter((p) => p.m.type === "rejected").map((p) => (p.m as { message: string }).message);
    expect(rejected.length).toBe(1);
    expect(rejected[0]).toMatch(/^decision \d+ is over/);
    expect(r.log.length).toBeGreaterThan(1000);
  });

  it("starts at the latest from the moves of the update plus 0.5 s when the screen does not say it drew", async () => {
    const r = await playTimed({ seed: 7, time: { per_action: 3, reserve: 20 }, think: () => 900, draw: null });
    let checked = 0;
    for (const p of r.posts) {
      const u = p.m;
      if (u.type !== "update" || u.decision === null) continue;
      const first = clocks(r.posts).find((c) => c.m.decision === u.decision && c.t >= p.t);
      // 答えが上限より前に来たら（900 ms）時計は出ない。来なければ、上限の時刻から
      const cap = u.states.length * MOVE_MS + SHOWN_SLACK_MS;
      if (cap < 900) {
        expect(first!.t - p.t).toBe(cap);
        checked++;
      } else expect(first).toBeUndefined();
    }
    expect(checked).toBeGreaterThan(3);
  });

  it("without time, no clock is ever sent and the decisions are still recorded (the AI's with its inference time)", async () => {
    const r = await playTimed({ seed: 4, time: null, think: () => 50 });
    expect(clocks(r.posts)).toEqual([]);
    const lines = r.records as Extract<TimingLine, { type: "decision" }>[];
    const ai = lines.filter((l) => l.by === "ai");
    const mine = lines.filter((l) => l.by === "human");
    expect(ai.length).toBeGreaterThan(10);
    expect(mine.length).toBeGreaterThan(5);
    for (const l of ai) expect(typeof l.infer_ms).toBe("number");
    for (const l of mine) expect([l.used, l.reserve_after, l.timed_out]).toEqual([null, null, false]);
    // 判断の番号は増えていく（同じ判断ポイントの席どうしは同じ番号）・席と牌譜の位置がある
    for (let i = 1; i < lines.length; i++) expect(lines[i]!.decision).toBeGreaterThanOrEqual(lines[i - 1]!.decision);
    for (const l of lines) expect(l.kyoku_idx).toBe(0);
  });
});

describe("pause (GAME_UI 9.16-8, 9.21)", () => {
  const base = { seed: 4, time: { per_action: 3, reserve: 20 }, think: () => 1234, draw: 300 } as const;
  /** 判断ごとの clock（下の時計の時刻つき） */
  const byDecision = (posts: { t: number; m: GameMessage }[]) => {
    const out = new Map<number, { t: number; move: number }[]>();
    for (const x of clocks(posts)) if (x.m.decision !== null) out.set(x.m.decision, [...(out.get(x.m.decision) ?? []), { t: x.t, move: x.m.move! }]);
    return out;
  };

  it("while thinking: nothing is sent, the clock stands still and goes on from where it was; pause_ms is taken out of side_ms", async () => {
    const a = await playTimed(base);
    // 2 つ目の判断の 0.55 秒目に、5 秒止める
    const d1 = byDecision(a.posts).get(1)!;
    const at = d1[0]!.t + 550;
    const b = await playTimed({ ...base, pauses: [{ at, ms: 5000 }] });
    // 止めている間は何も送らない
    expect(b.posts.filter((p) => p.t > at && p.t < at + 5000)).toEqual([]);
    // 残りは止めた所から続く：判断ごとの値の列は止めないときと同じ（30〜18 を 1 回ずつ）
    const db = byDecision(b.posts);
    expect([...db.values()].map((xs) => xs.map((x) => x.move))).toEqual([...byDecision(a.posts).values()].map((xs) => xs.map((x) => x.move)));
    // 止めた所の前後の刻み：0.5 秒目の後、次の 0.6 秒目は 5 秒後
    const x1 = db.get(1)!;
    expect(x1.map((x) => x.t - x1[0]!.t)).toEqual(Array.from({ length: 13 }, (_, i) => (i <= 5 ? i * 100 : i * 100 + 5000)));
    // 記録：その判断だけ pause_ms 5000、局を進める側の時間は止めないときと同じ（止めた分を引く）
    const mine = (r: typeof a) => r.records.filter((l) => l.type === "decision" && l.by === "human") as Extract<TimingLine, { type: "decision" }>[];
    expect(mine(b).map((l) => l.pause_ms)).toEqual(mine(a).map((_, i) => (i === 1 ? 5000 : 0)));
    expect(mine(b).map((l) => [l.side_ms, l.used, l.reserve_after])).toEqual(mine(a).map((l) => [l.side_ms, l.used, l.reserve_after]));
    // 対局は同じ
    expect(b.log).toBe(a.log);
  });

  it("while an opponent's turn or the wait after a discard runs: the game does not go on; the rest of the wait comes after", async () => {
    const a = await playTimed(base);
    const ups = (r: typeof a) => r.posts.filter((p) => p.m.type === "update");
    // 人が打った後、次の update までの間で止める
    const u = ups(a);
    const i = u.findIndex((p, k) => k > 0 && p.t - u[k - 1]!.t > 400);
    const at = u[i - 1]!.t + 200;
    const b = await playTimed({ ...base, pauses: [{ at, ms: 3000 }] });
    expect(b.posts.filter((p) => p.t > at && p.t < at + 3000)).toEqual([]);
    // その後の update は、ちょうど止めた長さだけ遅れる
    expect(ups(b).map((p) => p.t)).toEqual(u.map((p) => (p.t > at ? p.t + 3000 : p.t)));
    expect(b.log).toBe(a.log);
  });

  it("does not time out while paused, even past the whole time", async () => {
    const t = { seed: 4, time: { per_action: 1, reserve: 0 }, think: () => 900, draw: 0 } as const;
    const a = await playTimed(t);
    const d0 = byDecision(a.posts).get(0)!;
    const b = await playTimed({ ...t, pauses: [{ at: d0[0]!.t + 500, ms: 10_000 }] });
    expect(clocks(b.posts).some((x) => x.m.timed_out)).toBe(false);
    expect(b.log).toBe(a.log);
  });
});

describe("asHuman", () => {
  it("turns the bot's nuki into the drawn one when it can be taken, for the north and the fever tiles", () => {
    expect(asHuman("kita", ["kita", "kita:tsumogiri"])).toBe("kita:tsumogiri");
    expect(asHuman("kita:1m", ["kita:1m", "kita:1m:tsumogiri", "kita:Fm"])).toBe("kita:1m:tsumogiri");
    expect(asHuman("kita:Fm", ["kita:1m:tsumogiri", "kita:Fm"])).toBe("kita:Fm");
    expect(asHuman("dahai:1p", ["dahai:1p", "dahai:1p:tsumogiri"])).toBe("dahai:1p");
  });
});
