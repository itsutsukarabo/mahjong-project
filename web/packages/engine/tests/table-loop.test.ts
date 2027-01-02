// 人の席が複数ある対局の輪（GAME_PROTOCOL §5.6、src/table-loop.ts）：本物のエンジン（WASM の TableSession）を仮の時計で進め、
// 席ごとに届いた中身と時刻を見る。1 人の対局の輪（runGame）のテストは game-loop.test.ts
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import init, { TableSession } from "../pkg/mj_wasm.js";
import { type GameMessage, type GameUpdate, inferParts } from "../src/game-protocol";
import type { InferStats } from "../src/policy";
import { DEFAULT_PACING, NO_PACING, Pacer, type Pacing } from "../src/pacing";
import { VirtualClock } from "./virtual-clock";
import { type AiDone, runTable, type TableEngine, type TableReply } from "../src/table-loop";
import { type GameAuto, NO_AUTO, SeatAutos } from "../src/auto";

beforeAll(async () => {
  await init({ module_or_path: readFileSync(new URL("../pkg/mj_wasm_bg.wasm", import.meta.url)) });
});

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

interface Got {
  t: number;
  m: GameMessage;
}
interface Opts {
  seed: number;
  seats?: number[];
  length?: "single" | "hanchan";
  pacing?: Pacing;
  time?: { enabled: boolean; per_action: number; reserve: number };
  /** 席が答えるまでの時間（ms）と答え。なければ 0 ms で RuleBot の手 */
  think?: (seat: number, u: GameUpdate) => number;
  /** 時間切れになった席を、その判断から代わりの打ち手にするか */
  instead?: (seat: number) => boolean;
  /** AI が考える時間（ms）：待ちは仮の時計で進む */
  aiThinks?: (call: boolean) => number;
  /** AI の判断の所で、人も選んでいる最中なら失敗する */
  aiFails?: boolean;
  /** AI の打ち手が推論の内わけ（lastStats）を返す（サーバーの推論の糸の打ち手と同じ口） */
  aiStats?: InferStats;
  reply?: (seat: number, u: GameUpdate, s: TableSession, tries: number) => TableReply;
  /** 席ごとの 4 つの切り替え（GAME_PROTOCOL §5.6）。clock は、途中で切り替えを変えるテストが使う */
  autos?: (clock: VirtualClock) => SeatAutos;
}
interface Play {
  got: Map<number, Got[]>;
  updates: (seat: number) => (GameUpdate & { t: number })[];
  log: string;
  /** 判断ポイントごと：時刻と、聞かれた人の席・AI の席（エンジンから。画面には渡らない値） */
  asked: { t: number; lines: number; humans: number[]; bots: number }[];
  records: Record<string, unknown>[];
  pacer: Pacer;
  /** AI の判断が済んだ知らせと、その時刻 */
  ai: (AiDone & { t: number })[];
  /** 開いた結果の窓（和了・流局のたび）の番号と、OK を付けたか */
  windows: { at: [number, number]; ok: boolean }[];
}

const bot = (s: TableSession, seat: number, u: GameUpdate): string => {
  const a = s.rulebot(seat);
  return a === "kita" && u.choices!.includes("kita:tsumogiri") ? "kita:tsumogiri" : a;
};

async function play(o: Opts): Promise<Play> {
  const seats = o.seats ?? [0, 1, 2];
  const s = new TableSession(
    JSON.stringify({ seed: `0x${o.seed.toString(16)}`, salt: "00112233445566778899aabbccddeeff", game_id: `t${o.seed}`, players: ["a", "b", "c"], engine_git: "test", length: o.length ?? "single", time: o.time ?? null }),
    new Uint8Array(seats),
  );
  const clock = new VirtualClock();
  // 結果の窓（友人戦の F2）は、窓を見る所だけで入れる（ほかの所は今までの待ちのまま比べる）
  const pacer = new Pacer(o.pacing ?? { ...DEFAULT_PACING, win: 0 }, clock, rng(o.seed));
  const got = new Map<number, Got[]>(seats.map((x) => [x, []]));
  const asked: Play["asked"] = [];
  const records: Record<string, unknown>[] = [];
  const ai: Play["ai"] = [];
  const cancelled = new Set<string>();
  const tries = new Map<number, number>();
  const windows: Play["windows"] = [];
  const lastUpdate = (seat: number) => got.get(seat)!.filter((g) => g.m.type === "update").at(-1)!.m as GameUpdate & { type: "update" };
  const engine = new Proxy(s, {
    get(target, k) {
      const v = Reflect.get(target, k) as unknown;
      if (k === "act")
        return (a: string) => {
          asked.push({ t: clock.t, lines: 0, humans: (JSON.parse(target.humans()) as [number][]).map((x) => x[0]), bots: (JSON.parse(target.opponents()) as unknown[]).length });
          target.act(a);
        };
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  let alive = true;
  const autos = o.autos?.(clock);
  await clock.run(
    runTable(engine as unknown as TableEngine, seats, () => ({ name: "t", choose: async (i) => {
      const ms = o.aiThinks?.(i.choices.includes("pass")) ?? 0;
      if (ms > 0) await clock.sleep(ms);
      if (o.aiFails && i.choices.includes("pass") && (JSON.parse(s.humans()) as unknown[]).length > 0) throw new Error("the AI failed");
      return s.rulebot(i.seat);
    }, ...(o.aiStats ? { lastStats: () => o.aiStats! } : {}) }), pacer, {
      aiDone: (x) => ai.push({ ...x, t: clock.t }),
      post: (seat, m) => got.get(seat)!.push({ t: clock.t, m }),
      human: async (seat) => {
        const n = (tries.get(seat) ?? 0) + 1;
        tries.set(seat, n);
        await Promise.resolve();
        // 人の判断ごとに event loop に手を戻す。待ちのない時（NO_PACING）は時計を通らず、半荘が 1 つの塊になる（GAME_UI §8.5 S1-0e）。
        // じかに setImmediate で戻すと、時計の「だれも待っていない」の見張りと競るので、時計の 0 ms の待ちで戻す（時刻は進まない）
        await clock.sleep(0);
        const u = lastUpdate(seat);
        const ms = o.think?.(seat, u) ?? 0;
        if (ms > 0) await clock.sleep(ms);
        const first = got.get(seat)!.filter((g) => g.m.type === "rejected").length;
        return o.reply?.(seat, u, s, first) ?? { action: bot(s, seat, u), decision: u.decision! };
      },
      cancelHuman: (seat) => {
        cancelled.add(`${seat}`);
        return o.instead?.(seat) ? { standin: true } : undefined;
      },
      // 全員がすぐ押す（OK のない窓は約束を使わない）
      windowOpen: async (at, ok) => void windows.push({ at: [at.kyoku_idx, at.event_idx], ok }),
      alive: () => alive,
      record: (l) => records.push(l as unknown as Record<string, unknown>),
      ...(autos ? { autos } : {}),
    }, clock),
  ).catch(async (e) => {
    alive = false;
    s.free();
    await clock.drain();
    throw e;
  });
  const log = s.finished_log();
  s.free();
  return { got, updates: (seat) => got.get(seat)!.flatMap((g) => (g.m.type === "update" ? [{ ...(g.m as GameUpdate & { type: "update" }), t: g.t }] : [])), log, asked, records, pacer, ai, windows };
}

const lastEvent = (u: GameUpdate) => u.events.at(-1) as { type: string; actor?: number };
const parse = (log: string) => log.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);

describe("each seat gets its own view", () => {
  /** 下の 4 局に必ず出る行の種類（前の種 1〜12 の 12 局に出たものの全部）。暗槓は種 12、加槓は種 3、流局は種 5 にだけある */
  const KINDS = ["game_start", "kyoku_start", "tsumo", "dahai", "pon", "kita", "ankan", "kakan", "dora", "reach", "reach_accepted", "hora", "ryukyoku", "kyoku_end", "game_end"];
  it("whole games with 2 and 3 people: every line once and in order, only their own hand and draws", async () => {
    const kinds = new Set<unknown>();
    for (const [seed, seats] of [[3, [0, 1, 2]], [5, [0, 1, 2]], [2, [0, 2]], [12, [0, 2]]] as const) {
      const r = await play({ seed, seats: [...seats] });
      const full = parse(r.log);
      for (const e of full) kinds.add(e.type);
      for (const me of seats) {
        const us = r.updates(me);
        let n = 0;
        for (const u of us) {
          expect(u.from).toBe(n);
          n += u.events.length;
        }
        expect(n).toBe(full.length);
        const lines = us.flatMap((u) => u.events);
        expect(lines[0]!.visibility).toBe(`seat:${me}`);
        const text = JSON.stringify(r.got.get(me));
        for (const bad of ['"pile"', "wall_salt", "game_seed"]) expect(text).not.toContain(bad);
        lines.forEach((e, i) => {
          if (e.type === "kyoku_start") (e.tehais as string[][]).forEach((h, x) => expect(h.every((t) => t === "?")).toBe(x !== me));
          if (e.type === "tsumo") expect(e.pai).toBe(e.actor === me ? full[i]!.pai : "?");
        });
        expect(us.at(-1)!.over).toBe(true);
        expect(us.slice(0, -1).every((u) => !u.over)).toBe(true);
      }
    }
    for (const k of KINDS) expect(kinds, k).toContain(k);
  });

  it("a seat out of time with a stand-in: that very decision is the stand-in's, and the time is used up all the same", async () => {
    const opts: Opts = { seed: 5, seats: [0, 1], time: { enabled: true, per_action: 1, reserve: 2 }, think: (seat) => (seat === 1 ? 60_000 : 0), pacing: NO_PACING };
    const [auto, sub] = [await play(opts), await play({ ...opts, instead: () => true })];
    const of = (r: Play, by: string) => r.records.filter((x) => x.seat === 1 && x.by === by);
    expect(of(auto, "standin")).toEqual([]);
    expect(of(sub, "human")).toEqual([]);
    expect(of(sub, "standin").length).toBeGreaterThan(3);
    // 初めの時間切れで予備が 0 になり、その後も 0 のまま
    for (const r of [auto, sub]) {
      const clocks = r.got.get(1)!.flatMap((g) => (g.m.type === "clock" ? [g.m] : []));
      const i = clocks.findIndex((c) => c.timed_out);
      expect(clocks.slice(i).every((c) => c.reserve === 0)).toBe(true);
      // ほかの人には何も余分に届かない
      expect(r.got.get(0)!.every((g) => g.m.type === "update" || g.m.type === "clock")).toBe(true);
    }
  });

  it("a person who leaves in the middle of a decision: the stand-in takes it at that moment, and the time used so far stays used", async () => {
    let first = true;
    const slow = (seat: number) => (seat === 1 && first ? ((first = false), 6_000) : 0);
    const r = await play({ seed: 5, seats: [0, 1], time: { enabled: true, per_action: 1, reserve: 20 }, think: slow, reply: (seat, u, s) => (seat === 1 ? { standin: true } : { action: bot(s, seat, u), decision: u.decision! }), pacing: NO_PACING });
    const clocks = r.got.get(1)!.flatMap((g) => (g.m.type === "clock" ? [g.m] : []));
    expect(clocks.some((c) => c.timed_out)).toBe(false);
    const after = clocks.filter((c) => c.decision === null).map((c) => c.reserve);
    // 1 手の 1 秒を超えた 5 秒ほどが、予備 20 秒から減ったまま
    expect(after.at(-1)).toBeGreaterThanOrEqual(140);
    expect(after.at(-1)).toBeLessThan(160);
  });

  it("the same seed and answers give the same log whoever is a person, and the waits do not change it", async () => {
    const a = await play({ seed: 5, seats: [0, 1, 2] });
    const b = await play({ seed: 5, seats: [1], pacing: NO_PACING });
    expect(b.log).toBe(a.log);
  });

  it("hanchan: one window after every win and draw, with OK, and nothing else waits between kyoku (no next-kyoku button any more)", async () => {
    const r = await play({ seed: 7, length: "hanchan", pacing: { ...NO_PACING, win: 1 } });
    const ends = parse(r.log).filter((e) => e.type === "hora" || e.type === "ryukyoku");
    expect(parse(r.log).filter((e) => e.type === "kyoku_end").length).toBeGreaterThan(3);
    expect(r.windows.map((w) => w.at)).toEqual(ends.map((e) => [e.kyoku_idx, e.event_idx]));
    // 天鳳三麻：同時のロンでなければ、どの窓にも OK
    const following = ends.map((e, i) => e.type === "hora" && ends[i + 1]?.type === "hora" && ends[i + 1]!.event_idx === Number(e.event_idx) + 1);
    expect(r.windows.map((w) => w.ok)).toEqual(following.map((f) => !f));
    // 窓の行で update が切れ、窓の残りはどの席にも同じものが届く
    for (const x of [0, 1, 2]) for (const u of r.updates(x)) expect(u.events.slice(0, -1).some((e) => e.type === "hora" || e.type === "ryukyoku")).toBe(false);
    const waits = [0, 1, 2].map((x) => r.got.get(x)!.filter((g) => g.m.type === "win_wait"));
    expect(waits[1]).toEqual(waits[0]);
    expect(waits[2]).toEqual(waits[0]);
  }, 60_000);
});

describe("what the others can tell (GAME_PROTOCOL 5.6)", () => {
  /** 席 me に届いた、打牌（自分のでない）から次の update まで */
  const gaps = (r: Play, me: number) => {
    const us = r.updates(me);
    return us.flatMap((u, i) => (lastEvent(u).type === "dahai" && lastEvent(u).actor !== me && u.choices === null && us[i + 1] ? [{ ms: us[i + 1]!.t - u.t, t: u.t, next: us[i + 1]!.t }] : []));
  };

  it("another person's choice answered within the wait changes nothing: the same shape and the same random wait", async () => {
    let hidden = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const r = await play({ seed, think: () => 150 });
      for (const me of [0, 1, 2])
        for (const g of gaps(r, me)) {
          expect(g.ms).toBeGreaterThanOrEqual(400 - 1e-6);
          expect(g.ms).toBeLessThanOrEqual(1000 + 1e-6);
          if (r.asked.some((a) => a.t >= g.t && a.t <= g.next && a.humans.length > 0 && !a.humans.includes(me))) hidden++;
        }
    }
    expect(hidden).toBeGreaterThan(20);
  }, 120_000);

  it("the exception: a person who thinks longer than the wait delays everybody — and nothing but the time tells", async () => {
    let slow = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const call = (u: GameUpdate) => u.choices!.includes("pass");
      const r = await play({ seed, think: (_, u) => (call(u) ? 3000 : 100) });
      const fast = await play({ seed, think: () => 100 });
      for (const me of [0, 1, 2]) {
        // 中身は、待たせた対局と待たせない対局で 1 つも変わらない（届いた順も数も）
        expect(r.updates(me).map(({ t: _, ...u }) => u)).toEqual(fast.updates(me).map(({ t: _, ...u }) => u));
        expect(r.got.get(me)!.every((g) => g.m.type === "update")).toBe(true);
        slow += gaps(r, me).filter((g) => Math.abs(g.ms - 3000) < 1).length;
      }
    }
    expect(slow).toBeGreaterThan(3);
  }, 120_000);

  it("all seats get the same cuts at the same time, except one's own turn action, which comes back at once", async () => {
    let own = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const r = await play({ seed, think: () => 50 });
      const at = (me: number) => new Map(r.updates(me).map((u) => [u.from + u.events.length, u]));
      const views = [0, 1, 2].map(at);
      expect([...views[1]!.keys()]).toEqual([...views[0]!.keys()]);
      expect([...views[2]!.keys()]).toEqual([...views[0]!.keys()]);
      for (const [to, u] of views[0]!) {
        const e = lastEvent(u);
        const ts = [0, 1, 2].map((x) => views[x]!.get(to)!.t);
        const others = ts.filter((_, x) => !(x === e.actor && ["dahai", "kita", "ankan", "kakan"].includes(e.type)));
        expect(new Set(others).size).toBe(1);
        if (others.length === 2) {
          const mine = ts[e.actor!]!;
          expect(mine).toBeLessThanOrEqual(others[0]!);
          if (mine < others[0]!) own++;
        }
      }
    }
    expect(own).toBeGreaterThan(50);
  }, 60_000);
});

describe("answers", () => {
  it("a wrong action, an old decision number and a nuki that is not possible are refused, only to that seat, and the game goes on", async () => {
    const wrong: ((u: GameUpdate) => TableReply)[] = [() => ({ action: "ron:none", decision: 0 }), (u) => ({ action: u.choices![0]!, decision: u.decision! + 1 }), () => ({ nuki: ["kita", "kita", "kita"], decision: 0 })];
    const r = await play({ seed: 3, reply: (seat, u, s, n) => (seat === 1 && n < wrong.length && u.decision === 0 ? wrong[n]!(u) : { action: bot(s, seat, u), decision: u.decision! }) });
    expect(r.got.get(1)!.filter((g) => g.m.type === "rejected")).toHaveLength(3);
    for (const me of [0, 2]) expect(r.got.get(me)!.some((g) => g.m.type === "rejected")).toBe(false);
    expect(r.log).toBe((await play({ seed: 3 })).log);
  });

  it("the clock runs per seat, is told only to that seat, and a timeout plays the engine's action", async () => {
    const r = await play({ seed: 4, time: { enabled: true, per_action: 1, reserve: 2 }, think: (seat) => (seat === 1 ? 60_000 : 300) });
    const clocks = (me: number) => r.got.get(me)!.flatMap((g) => (g.m.type === "clock" ? [g.m] : []));
    expect(clocks(1).some((c) => c.timed_out)).toBe(true);
    expect(clocks(0).some((c) => c.timed_out)).toBe(false);
    expect(clocks(0).every((c) => c.reserve === 20)).toBe(true);
    expect(clocks(1).at(-1)!.reserve).toBe(0);
    const t = r.records.filter((x) => x.timed_out === true);
    expect(t.length).toBeGreaterThan(0);
    expect(t.every((x) => x.seat === 1)).toBe(true);
  }, 60_000);

  it("a stand-in (a seat whose connection is gone) plays RuleBot's moves to the end", async () => {
    const r = await play({ seed: 6, reply: (seat, u, s) => (seat === 2 ? { standin: true } : { action: bot(s, seat, u), decision: u.decision! }) });
    expect(r.log).toBe((await play({ seed: 6 })).log);
    const by = new Set(r.records.filter((x) => x.seat === 2).map((x) => x.by));
    expect([...by]).toEqual(["standin"]);
  });

  it("taking out all norths at once works for any seat; the choices stay hidden on the way", async () => {
    let used = 0;
    // 全抜きが出る種（席 0 と 1。2026-12-25 に 1〜60 を探した結果）を先に打つ。エンジンが変わって出なくなっても、残りの種を前のとおり探す
    const FOUND = [1, 17, 29, 35];
    const seeds = [...FOUND, ...Array.from({ length: 60 }, (_, i) => i + 1).filter((x) => !FOUND.includes(x))];
    for (const seed of seeds) {
      if (used >= 4) break;
      const before = used;
      const r = await play({
        seed,
        reply: (seat, u, s) => {
          if (u.nuki_all >= 2) {
            used++;
            return { nuki: "all", decision: u.decision! };
          }
          return { action: bot(s, seat, u), decision: u.decision! };
        },
      });
      if (used > before) expect(r.records.some((x) => x.by === "nuki")).toBe(true);
    }
    expect(used).toBeGreaterThanOrEqual(4);
  }, 60_000);
});

describe("the shout phase of the lines sent (owner 2027-01-02 15:35, the 2nd: the waits per action)", () => {
  // 乱数の待ちを 0 にして、送った行の発声の演出の長さ（表）だけで待つ形にする。表は @mj/table-model の SHOUT_PHASE_MS の代わり（テストで替える）
  const bare: Pacing = { afterDiscard: [0, 0], turn: [0, 0], replacement: [0, 0], win: 0 };
  const shout = { chi: 700, pon: 700, kan: 700, kita: 700, reach: 700 };
  /** 発声のある行を送った後、次の update までの間（ms）と、その行の種類 */
  const gaps = (p: Play, seat: number) => {
    const us = p.updates(seat);
    return us.slice(0, -1).flatMap((u, i) => {
      const kinds = u.events.map((e) => String(e.type)).filter((t) => ["chi", "pon", "daiminkan", "ankan", "kakan", "kita", "reach"].includes(t));
      return kinds.length ? [{ kinds, gap: us[i + 1]!.t - u.t }] : [];
    });
  };

  it("after a line with a shout (pon, kita, reach…), nothing more is sent to anybody until its phase in the table is over; without the table the same lines go on at once", async () => {
    const seats = [0, 1];
    const p = await play({ seed: 3, seats, pacing: { ...bare, shout } });
    const g = gaps(p, 0);
    // 北抜き・ポン・加槓のある局（種 3。なければ、この確かめが空回りしている）
    expect(g.flatMap((x) => x.kinds)).toEqual(expect.arrayContaining(["kita", "pon", "kakan"]));
    for (const x of g) expect(x.gap, JSON.stringify(x.kinds)).toBeGreaterThanOrEqual(700);
    // 同じ種・同じ答えで、表なし（shout: false）なら、同じ行がすぐ続く（待ちは演出の分だけだった）。牌譜は同じ
    const q = await play({ seed: 3, seats, pacing: { ...bare, shout: false } });
    expect(q.log).toBe(p.log);
    expect(gaps(q, 0).filter((x) => x.gap > 0)).toEqual([]);
  });

  it("the wait is the longer of the random wait and the phase, and the random number is drawn all the same", () => {
    let drawn = 0;
    const clock = new VirtualClock();
    const pacer = new Pacer({ afterDiscard: [400, 400], turn: [300, 300], replacement: [250, 250], shout }, clock, () => (drawn++, 0));
    pacer.sent("turn", [{ type: "pon", actor: 1 }]);
    expect(pacer.left()).toBe(700);
    pacer.sent("discard", [{ type: "dahai", actor: 1 }]);
    expect(pacer.left()).toBe(400);
    pacer.sent("replacement", [{ type: "kita", actor: 0 }]);
    expect(pacer.left()).toBe(700);
    expect(drawn).toBe(3);
    // 表にない行・演出なし（anim: false、テスト）・待ちなし（NO_PACING の shout: false）は、今までの乱数の待ちだけ
    pacer.sent("turn", [{ type: "tsumo", actor: 1 }]);
    expect(pacer.left()).toBe(300);
    const quiet = new Pacer({ afterDiscard: [400, 400], turn: [300, 300], replacement: [250, 250], shout, anim: false }, clock, () => 0);
    quiet.sent("turn", [{ type: "pon", actor: 1 }]);
    expect(quiet.left()).toBe(300);
    const none = new Pacer(NO_PACING, clock, () => 0);
    none.sent("turn", [{ type: "pon", actor: 1 }]);
    expect(none.left()).toBeNull();
  });
});

describe("the AI's thinking and the waits (GAME_UI 10.2.19)", () => {
  // 待ちを同じ長さに決めて、AI の考える時間だけを変える
  const FIXED: Pacing = { afterDiscard: [400, 400], turn: [300, 300], replacement: [400, 400] };
  const times = (r: Play) => r.updates(0).map((u) => u.t);
  it("within the waits nothing anybody gets changes, not even the time; beyond them it is counted by scene", async () => {
    for (const seed of [3, 5, 12]) {
      const none = await play({ seed, seats: [0], pacing: FIXED });
      const fits = await play({ seed, seats: [0], pacing: FIXED, aiThinks: (call) => (call ? 190 : 290) });
      expect(fits.got).toEqual(none.got);
      for (const x of fits.ai) expect(x.over_ms, x.scene).toBe(0);
      expect(new Set(fits.ai.map((x) => x.scene))).toEqual(new Set(["turn", "call"]));

      // AI の番だけ 50 ms 超える
      const late = await play({ seed, seats: [0], pacing: FIXED, aiThinks: (call) => (call ? 0 : 450) });
      expect(late.ai.map((x) => [x.seats, x.scene])).toEqual(none.ai.map((x) => [x.seats, x.scene]));
      expect(late.ai.filter((x) => x.scene === "call").every((x) => x.over_ms === 0)).toBe(true);
      const over = late.ai.filter((x) => x.over_ms > 0);
      expect(over.length).toBeGreaterThan(3);
      expect(over.every((x) => x.scene === "turn" && x.ms === 450)).toBe(true);
      // 中身は 1 つも変わらない（変わるのは時刻だけ）
      expect(late.updates(0).map(({ t: _, ...u }) => u)).toEqual(none.updates(0).map(({ t: _, ...u }) => u));
      expect(times(late).at(-1)!).toBeGreaterThan(times(none).at(-1)!);
      expect(JSON.stringify([...late.got.values()])).not.toMatch(/over_ms|"scene"|infer/);
    }
  }, 60_000);

  it("the inference breakdown (run_ms, queue_ms) goes into the AI's decision lines only when the opponent can tell it; old lines without it still read (2026-12-27)", async () => {
    const plain = await play({ seed: 3, seats: [0] });
    const told = await play({ seed: 3, seats: [0], aiStats: { run_ms: 2.04, queue_ms: 0.46 } });
    const ai = (r: Play) => r.records.filter((x) => x.by === "ai");
    expect(ai(told).length).toBeGreaterThan(10);
    // 測れない打ち手（1 人の対局・RuleBot）は今までの形のまま：欄がない
    for (const l of ai(plain)) expect("run_ms" in l || "queue_ms" in l).toBe(false);
    // 測れる打ち手は、全部の時間 infer_ms に加えて内わけ（0.1 ms に丸める）
    for (const l of ai(told)) expect(l).toMatchObject({ infer_ms: expect.any(Number), run_ms: 2, queue_ms: 0.5 });
    // 内わけはだれにも送らない（記録だけ）。牌譜と人に届くものは同じ
    expect(told.log).toBe(plain.log);
    expect(JSON.stringify([...told.got.values()])).not.toMatch(/run_ms|queue_ms/);
    // 読み手：古い行（内わけなし）は内わけが null、新しい行は残り（観測・糸とのやり取り・選ぶ）を出す、AI でない行は null
    expect(inferParts({ infer_ms: 30 })).toEqual({ infer_ms: 30, run_ms: null, queue_ms: null, other_ms: null });
    expect(inferParts({ infer_ms: 30, run_ms: 21.5, queue_ms: 6.2 })).toEqual({ infer_ms: 30, run_ms: 21.5, queue_ms: 6.2, other_ms: 2.3 });
    expect(inferParts({ screen_ms: 500 } as { infer_ms?: number })).toBeNull();
    expect(inferParts(ai(plain)[0] as { infer_ms: number })!.run_ms).toBeNull();
  }, 60_000);

  it("the AI fails while a person is still choosing: the loop ends with that error, and the person's clock does not touch the closed game", async () => {
    const lost: unknown[] = [];
    const seen = (e: unknown) => void lost.push(e);
    process.on("unhandledRejection", seen);
    let failed = 0;
    for (let seed = 0; seed < 400 && failed < 3; seed++) {
      const r = await play({ seed, pacing: NO_PACING, time: { enabled: true, per_action: 3, reserve: 5 }, think: () => 1000, aiFails: true, seats: [0, 1] }).catch((e: Error) => e);
      if (r instanceof Error) (expect(r.message).toBe("the AI failed"), failed++);
    }
    await new Promise((r) => setTimeout(r, 50));
    process.off("unhandledRejection", seen);
    expect(failed).toBe(3);
    expect(lost).toEqual([]);
  }, 60_000);
});

describe("the four switches are held by the side that runs the game (GAME_PROTOCOL 5.6, owner 2026-12-31)", () => {
  const ON: GameAuto = { autoWin: true, noCalls: true, autoDiscard: true, autoNuki: true };
  const withAuto = (a: GameAuto) => () => {
    const x = new SeatAutos();
    x.set(0, a);
    return x;
  };
  /** 席 0 に届いた update のうち、切り替えで答えた判断（判断の番号 → 手） */
  const autoAnswers = (r: Play) => new Map(r.updates(0).flatMap((u) => (u.auto !== undefined ? [[u.decision!, u.auto] as const] : [])));

  it("a decision the switches answer goes on at once, and the others get the same things at the same times as when the person answers at once", async () => {
    let answered = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const r = await play({ seed, autos: withAuto(ON) });
      const by = autoAnswers(r);
      answered += by.size;
      // 同じ手を、人がすぐ（0 ms で）答えた対局
      const same = await play({ seed, reply: (seat, u, s) => ({ action: seat === 0 && by.has(u.decision!) ? by.get(u.decision!)! : bot(s, seat, u), decision: u.decision! }) });
      expect(r.log).toBe(same.log);
      for (const me of [1, 2]) expect(r.got.get(me)).toEqual(same.got.get(me));
      // 本人にも、届く時刻と中身は同じ（切り替えで答えた手の印 auto だけが足される）
      expect(r.got.get(0)!.map(({ t, m }) => ({ t, m: m.type === "update" ? { ...m, auto: undefined } : m }))).toEqual(same.got.get(0)!.map(({ t, m }) => ({ t, m: m.type === "update" ? { ...m, auto: undefined } : m })));
      for (const u of r.updates(0)) if (u.auto !== undefined) expect(u.choices).toContain(u.auto);
      // 記録は by: "auto"
      const autoRows = r.records.filter((x) => x.type === "decision" && x.seat === 0 && x.by === "auto");
      expect(autoRows.length).toBe(by.size);
    }
    expect(answered).toBeGreaterThan(100);
  }, 120_000);

  it("the others cannot tell whether a person's switches are on: the same times with them on and off", async () => {
    for (let seed = 1; seed <= 8; seed++) {
      const on = await play({ seed, autos: withAuto({ ...NO_AUTO, noCalls: true }) });
      const by = autoAnswers(on);
      const off = await play({ seed, reply: (seat, u, s) => ({ action: seat === 0 && by.has(u.decision!) ? by.get(u.decision!)! : bot(s, seat, u), decision: u.decision! }) });
      for (const me of [1, 2]) expect(on.got.get(me)!.map((g) => g.t)).toEqual(off.got.get(me)!.map((g) => g.t));
    }
  }, 60_000);

  it("a decision the switches answer uses no time: no clock for it, and the reserve stays", async () => {
    const time = { enabled: true, per_action: 5, reserve: 10 };
    let n = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const r = await play({ seed, time, autos: withAuto({ ...NO_AUTO, autoDiscard: true }) });
      const rows = r.records.filter((x) => x.type === "decision" && x.seat === 0 && x.by === "auto");
      for (const x of rows) {
        expect(x.used).toBe(0);
        expect(x.reserve_after).toBe(10);
      }
      n += rows.length;
      // 切り替えで答えた update の後、次の update まで、その席に残りの時計（decision のある clock）は送らない
      const g = r.got.get(0)!;
      g.forEach((x, i) => {
        if (x.m.type !== "update" || x.m.auto === undefined) return;
        const next = g.findIndex((y, j) => j > i && y.m.type === "update");
        expect(g.slice(i + 1, next < 0 ? undefined : next).some((y) => y.m.type === "clock" && y.m.decision !== null)).toBe(false);
      });
    }
    expect(n).toBeGreaterThan(30);
  }, 60_000);

  it("a switch turned on while the person is thinking answers that decision then", async () => {
    let hit = 0;
    for (let seed = 1; seed <= 10; seed++) {
      let armed = false;
      const r = await play({
        seed,
        // 席 0 は鳴ける所で 5 秒考える。その最初の 1 回で、100 ms 後に「鳴きなし」を入れる
        think: (seat, u) => (seat === 0 && u.choices!.includes("pass") ? 5000 : 0),
        autos: (clock) => {
          const x = new SeatAutos();
          const orig = x.later.bind(x);
          x.later = (seat, choices, turn) => {
            if (seat === 0 && !armed && choices.includes("pass") && choices.every((c) => ["pass", "pon", "chi", "daiminkan"].includes(c.split(":")[0]!))) {
              armed = true;
              void clock.sleep(100).then(() => x.set(0, { ...NO_AUTO, noCalls: true }));
            }
            return orig(seat, choices, turn);
          };
          return x;
        },
      });
      const row = r.records.find((x) => x.type === "decision" && x.seat === 0 && x.by === "auto");
      if (!armed) continue;
      hit++;
      expect(row?.action).toBe("pass");
      expect(Number(row?.side_ms)).toBeCloseTo(100, 0);
    }
    expect(hit).toBeGreaterThan(2);
  }, 60_000);
});
