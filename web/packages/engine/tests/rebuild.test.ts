// 落ちたときの記録からの作り直し（GAME_UI §9.23 の案 A、src/rebuild.ts）：本物のエンジン（WASM）と RuleBot で。
// 人の席は種から決まるでたらめな選び方で最後まで打ち、その答えの列から作り直した牌譜が同じになるか。拒まれる答え・時間切れ・途中で切れた記録も
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import init, { GameSession, check_full_log } from "../pkg/mj_wasm.js";
import { chooseAll } from "../src/game-loop";
import type { CrashRecord, CrashReply, GameConfig, GameUpdate } from "../src/game-protocol";
import { type Opponent, RuleBotOpponent } from "../src/opponent";
import { rebuild } from "../src/rebuild";
import { standinsOf } from "../src/standins";

beforeAll(async () => {
  await init({ module_or_path: readFileSync(new URL("../pkg/mj_wasm_bg.wasm", import.meta.url)) });
});

const config = (seed: number, human: number, length: GameConfig["length"] = "single"): GameConfig => ({
  seed: `0x${seed.toString(16)}`,
  human_seat: human,
  salt: seed.toString(16).padStart(32, "0"),
  game_id: `rebuild-${seed}`,
  players: ["a", "b", "c"],
  engine_git: "test",
  length,
});

/** 種から決まる乱数（mulberry32） */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 局ごとに event loop に手を戻す（半荘は 1 対局が 1 つの塊になり、CI で 1.6 秒止まった〔run 51929596802〕。GAME_UI §8.5 S1-0e）。
 * 返す関数に今の局の番号を渡すと、前と違う局の時だけ手を戻す。RuleBot の答えはすぐ解決するので、await だけでは手が戻らない
 */
function kyokuTurn(): (kyoku: unknown) => Promise<void> {
  let last: unknown;
  return async (kyoku) => {
    if (kyoku === undefined || kyoku === last) return;
    last = kyoku;
    await new Promise<void>((r) => setImmediate(r));
  };
}

interface Played {
  log: string;
  record: CrashRecord;
  /** 人の答えの k 番目を送る前に、画面が受け取っていた行の数 */
  linesBefore: number[];
}

/**
 * 1 対局を最後まで打つ（相手は RuleBot、人の席はでたらめ）。timeoutAt(k)：k 番目の判断は時間切れ（エンジンの時間切れの行動）。
 * junk：答えの前に、選択肢にない答えを入れる（局を進める側が拒んだ答え）
 */
async function play(cfg: GameConfig, opts: { timeoutAt?: (k: number) => boolean; junk?: boolean } = {}): Promise<Played> {
  const s = new GameSession(JSON.stringify(cfg));
  const r = rng(Number(cfg.seed));
  const rulebot = (seat: number) => s.rulebot(seat);
  const bot = new RuleBotOpponent(rulebot);
  const replies: CrashReply[] = [];
  const lines: Record<string, unknown>[] = [];
  const linesBefore: number[] = [];
  const turn = kyokuTurn();
  try {
    for (let steps = 0; steps < 20_000; steps++) {
      const u = JSON.parse(s.update(lines.length)) as GameUpdate;
      lines.push(...u.events);
      if (u.over) break;
      await turn(u.events.at(-1)?.kyoku_idx);
      const bots = await chooseAll(s, () => bot);
      if (u.choices === null) {
        const next = s.nuki_next();
        s.act(JSON.stringify(next === undefined ? bots : [...bots, [cfg.human_seat, next]]));
        continue;
      }
      const k = linesBefore.length;
      linesBefore.push(lines.length);
      if (opts.junk) replies.push({ d: u.decision!, a: "dahai:not-a-tile" });
      if (opts.timeoutAt?.(k)) {
        replies.push({ d: u.decision!, timeout: true });
        s.act(JSON.stringify([...bots, [cfg.human_seat, s.timeout_action()!]]));
        // 時間切れの後に届いた答え（拒まれる）
        replies.push({ d: u.decision!, a: u.choices[0]! });
        continue;
      }
      const a = u.choices[Math.floor(r() * u.choices.length)]!;
      replies.push({ d: u.decision!, a });
      s.act(JSON.stringify([...bots, [cfg.human_seat, a]]));
    }
    const record: CrashRecord = {
      format: "mj-crash/1",
      written_at: "2026-12-14T00:00:00+09:00",
      screen: null,
      engine: { sources_commit: null, dirty: false },
      cause: "game",
      message: "test",
      config: cfg,
      opponents: { [(cfg.human_seat + 1) % 3]: { kind: "rulebot" }, [(cfg.human_seat + 2) % 3]: { kind: "rulebot" } },
      replies,
      lines,
    };
    return { log: s.finished_log(), record, linesBefore };
  } finally {
    s.free();
    // 1 対局ごとに event loop に手を戻す（RuleBot の答えはすぐ解決する約束なので、await だけでは手が戻らず、ファイルの全部の対局が 1 つの塊になる。GAME_UI §8.5 S1-0e）
    await new Promise<void>((r) => setImmediate(r));
  }
}

async function rebuilt(record: CrashRecord, check: (t: string) => string = check_full_log) {
  const s = new GameSession(JSON.stringify(record.config));
  try {
    const rulebot = new RuleBotOpponent((seat) => s.rulebot(seat));
    // 局が替わった最初の相手の判断で、event loop に手を戻す（作り直しの中身は変えない。s.position() は読むだけ）
    const turn = kyokuTurn();
    const bot: Opponent = { name: rulebot.name, choose: async (input) => (await turn((JSON.parse(s.position()) as [number, number] | null)?.[0]), rulebot.choose(input)) };
    return await rebuild(record, s, () => bot, check);
  } finally {
    s.free();
    // 1 対局ごとに event loop に手を戻す（RuleBot の答えはすぐ解決する約束なので、await だけでは手が戻らず、ファイルの全部の対局が 1 つの塊になる。GAME_UI §8.5 S1-0e）
    await new Promise<void>((r) => setImmediate(r));
  }
}

describe("rebuilding the full log from a crash record (GAME_UI §9.23, plan A)", () => {
  it("a record of a whole game gives the same full log, which passes validate_full and replay_strict", async () => {
    for (const [seed, human, length] of [[1, 0, "single"], [2, 1, "single"], [3, 2, "single"], [4, 0, "hanchan"], [5, 1, "hanchan"]] as const) {
      const p = await play(config(seed, human, length));
      const r = await rebuilt(p.record);
      expect(r.log, `seed ${seed}`).toBe(p.log);
      expect([r.complete, r.standin_from, r.skipped, r.lines_match, r.used]).toEqual([true, null, 0, true, p.record.replies.length]);
      expect(r.check).toMatchObject({ ok: true, events: p.log.trim().split("\n").length });
      expect(JSON.parse(r.log.split("\n")[0]!)).not.toHaveProperty("standins");
    }
  });

  it("answers the engine refused are skipped the same way", async () => {
    const p = await play(config(7, 1), { junk: true });
    const r = await rebuilt(p.record);
    expect(r.log).toBe(p.log);
    expect(r.skipped).toBe(p.record.replies.length / 2);
  });

  it("a timed-out decision takes the engine's timeout action, and the answer that came after it is skipped", async () => {
    const p = await play(config(8, 2), { timeoutAt: (k) => k % 3 === 1 });
    const timeouts = p.record.replies.filter((x) => "timeout" in x).length;
    expect(timeouts).toBeGreaterThan(2);
    const r = await rebuilt(p.record);
    expect(r.log).toBe(p.log);
    expect([r.used, r.skipped]).toEqual([p.record.replies.length - 2 * timeouts + timeouts, timeouts]);
  });

  it("a record cut in the middle: the same lines up to the cut, then a stand-in plays to the end and the log passes the checks", async () => {
    const p = await play(config(9, 0, "hanchan"));
    const cut = Math.floor(p.linesBefore.length / 2);
    const record = { ...p.record, replies: p.record.replies.slice(0, cut), lines: p.record.lines.slice(0, p.linesBefore[cut]) };
    const r = await rebuilt(record);
    expect([r.complete, r.used, r.lines_match]).toEqual([false, cut, true]);
    expect(r.standin_from).not.toBeNull();
    expect(r.check).toMatchObject({ ok: true });
    // 牌譜の中の印：代わりに打ち始めた人の判断の番号と所、代わりの打ち手。ほかの行の形は印のない牌譜と同じ
    const gs = JSON.parse(r.log.split("\n")[0]!) as { standins?: unknown };
    expect(standinsOf(gs)).toEqual(gs.standins);
    expect(gs.standins).toEqual([{ seat: 0, from_decision: (p.record.replies[cut] as { d: number }).d, after: r.standin_from, until: null, by: "RuleBot", reason: "record_end" }]);
    // 切れた所までの行は、最後まで打った対局と同じ
    const key = (l: string) => JSON.parse(l) as { type: string; kyoku_idx: number; event_idx: number };
    const before = (text: string) =>
      text
        .trim()
        .split("\n")
        .filter((l) => {
          const e = key(l);
          const [k, i] = r.standin_from!;
          return e.type !== "game_end" && (e.kyoku_idx < k || (e.kyoku_idx === k && e.event_idx <= i));
        });
    expect(before(r.log).length).toBeGreaterThan(20);
    expect(before(r.log).slice(1)).toEqual(before(p.log).slice(1));
    const { standins: _, ...rest } = JSON.parse(before(r.log)[0]!) as Record<string, unknown>;
    expect(rest).toEqual(JSON.parse(before(p.log)[0]!));
  });

  it("says when the lines differ, when the check fails, and refuses what is not a crash record", async () => {
    const p = await play(config(10, 1));
    const lines = p.record.lines.map((l, i) => (i === 5 ? { ...l, pai: "?" } : l));
    expect(await rebuilt({ ...p.record, lines })).toMatchObject({ lines_match: false, lines_mismatch_at: 5 });
    expect((await rebuilt(p.record, () => { throw new Error("validate_full: broken"); })).check).toEqual({ ok: false, error: "validate_full: broken" });
    await expect(rebuilt({ ...p.record, format: "mj-timing/1" as "mj-crash/1" })).rejects.toThrow(/crash record/);
    // 検査そのもの：1 行欠けた牌譜は通らない
    const broken = p.log.trim().split("\n").filter((_, i) => i !== 3).join("\n");
    expect(() => check_full_log(broken)).toThrow();
  });
});
