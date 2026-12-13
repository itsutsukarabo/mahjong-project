// 待ちと送り方（GAME_PROTOCOL §5.1、GAME_UI §9.7・§9.11）：本物のエンジン（WASM）を偽の時計で進め、画面が受け取るものの時刻と形を見る。
// 乱数の種はどれも固定（ふらつかない）。
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import init, { GameSession, action_name } from "../pkg/mj_wasm.js";
import { type Engine, runGame } from "../src/game-loop";
import type { GameMessage, GameUpdate } from "../src/game-protocol";
import { OnnxOpponent, type Opponent, type PolicyModel, RuleBotOpponent, Timing } from "../src/opponent";
import { type Clock, DEFAULT_PACING, NO_PACING, Pacer, type Pacing, REPLACEMENT_MS, cryptoRandom } from "../src/pacing";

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
}
type Policy = (s: GameSession, seat: number, choices: string[]) => string;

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
    JSON.stringify({ seed: `0x${o.seed.toString(16)}`, human_seat: human, salt: "00112233445566778899aabbccddeeff", game_id: `t${o.seed}`, players: ["a", "b", "c"], engine_git: "test", length: o.length ?? "single" }),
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
  let total = 0;
  const pick = rng(o.seed + 1);
  await runGame(s as Engine, () => opponent, human, pacer, {
    post: (m: GameMessage) => {
      if (m.type !== "update") throw new Error(`unexpected ${m.type}`);
      const { type: _, ...u } = m;
      expect(u.from).toBe(total);
      total += u.events.length;
      choices = u.choices ?? [];
      // 打牌・人の抜きと槓で止まっている（後ろの行がまだない）ときだけ、その行動への判断
      const own = OWN_CALLS.includes(last(u).type) && last(u).actor === human;
      const stopped = (last(u).type === "dahai" || own) && s.send_plan(total) === "[]";
      posts.push({ t: clock.t, u, opponentsAsked: stopped && (JSON.parse(s.opponents()) as unknown[]).length > 0 });
    },
    human: async () => {
      // 選択肢は post の後に見える（Worker と同じ順）
      await Promise.resolve();
      clock.t += o.humanThink ?? 0;
      const a = o.human ? o.human(s, human, choices) : choices[Math.floor(pick() * choices.length)]!;
      actions.push(a);
      return a;
    },
    nextKyoku: async () => {},
    alive: () => true,
  });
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
          (p.opponentsAsked ? out.can : out.cannot).push(r.posts[i + 1]!.t - p.t);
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
    for (const v of [...a.can, ...a.cannot]) expect(v).toBeCloseTo(REPLACEMENT_MS, 6);
    expect(a.late).toBe(0);
    // 推論がこの間より長ければ、延びて分かる：late に残る
    const b = await run(() => 280);
    expect(Math.min(...b.can)).toBeGreaterThan(REPLACEMENT_MS);
    for (const v of b.cannot) expect(v).toBeCloseTo(REPLACEMENT_MS, 6);
    expect(b.late).toBeGreaterThanOrEqual(b.can.length);
  }, 120_000);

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
    const all: Policy = (s, seat, ch) => (JSON.parse(s.update(0)).nuki_all >= 2 ? s.nuki_all() : prefer()(s, seat, ch));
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
        expect(r.posts[i + 1]!.t - p.t).toBeCloseTo(REPLACEMENT_MS, 6);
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
  manifest: { experiment: "flat", update: 0, inputs: [], outputs: [{ name: "logits" }], observation: { max_events: 192 } },
  logits: () => Promise.resolve(new Float32Array(325)),
};
const sampler = () => new OnnxOpponent(flat, "sample", action_name, new Timing());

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
