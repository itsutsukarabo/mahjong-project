// フィーバー三麻をオンラインで（GAME_UI §10.2.10 の O4）：本物のエンジンで、受け口から最後まで。和了の後も局が続く・自動の和了・
// ほかの席はツモ切りだけ、の流れの中で、人 2〜3 の卓の各席に届いたものが、見てよいものだけかを全情報版と 1 行ずつ比べる（A3 と同じ見方）
import type { GameUpdate } from "@mj/engine/game-protocol";
import { ManualClock } from "@mj/engine/manual-clock";
import { NO_PACING, type Pacing } from "@mj/engine/pacing";
import { check_full_log } from "@mj/engine/wasm";
import { describe, expect, it } from "vitest";
import { tableSession } from "../src/engine.ts";
import { checkUpdate, LeakError } from "../src/guard.ts";
import type { SeatSpec } from "../src/rooms.ts";
import { AI, FEVER_TIME, H, Player, standinsOfLog, stopAt, table, tick, told, type Update, until } from "./player.ts";

type TableView = GameUpdate["states"][number];
type Line = Record<string, unknown> & { type: string; actor?: number };
const FEVER = { rules: "fever-sanma" } as const;
const QUICK = { enabled: true, per_action: 0.3, reserve: 0 };

interface Found {
  seed: string;
  all: Line[];
  /** 発動した席（なければ -1） */
  fever: number;
  /** 席ごとの、人の行動（判断の番号の順） */
  script: string[][];
}
/**
 * 人の席の行動（和了 → 抜き → 立直 → RuleBot の手）を、対局をエンジンだけで速く進めて先に決める。want に合う局の種と台本を返す。
 * 相手の席は RuleBot なので、受け口からこの台本どおりに打てば同じ局になる
 */
/**
 * 打った局（人の席の並びごと、種の順）。同じ種を何度も打たない：エンジンだけで速く進めても、探すのは同期の処理で、その間 vitest の受け口に答えられない
 * （検査で cargo・pytest と並べると、何百局を何度も探すと vitest の "Timeout calling onTaskUpdate" になった。push の検査 2026-12-19 13:05）
 */
const played = new Map<string, Found[]>();
// 局を探すのは async の generator：探しながら 1 局ごとに event loop に手を戻す。戻さずに数千の種を打つと、
// PC が重い時に vitest の worker が連絡（onTaskUpdate）の答えを 60 秒（birpc の既定）読めず時間切れになる（slots.test.ts と同じ形、2026-12-26）
async function* games(seats: SeatSpec[], want: (g: Found) => boolean = () => true, max = 600): AsyncGenerator<Found> {
  const people = seats.flatMap((x, i) => (x.kind === "human" ? [i] : []));
  const done = played.get(people.join()) ?? [];
  played.set(people.join(), done);
  for (let n = 0; n < max; n++) {
    if (n < done.length) {
      if (want(done[n]!)) yield done[n]!;
      continue;
    }
    const seed = `0x${n.toString(16)}`;
    const s = tableSession({ rules: "fever-sanma", seed, salt: "00112233445566778899aabbccddeeff", game_id: "find", players: ["a", "b", "c"], engine_git: "test", length: "single", time: null }, people);
    const script: string[][] = [[], [], []];
    while (!s.is_over()) {
      const humans = (JSON.parse(s.humans()) as [number, string[]][]).map(([x, c]): [number, string] => {
        const first = (...ps: string[]) => ps.map((q) => c.find((a) => a.startsWith(q))).find((a) => a !== undefined);
        const a = first("tsumo", "ron") ?? c.find((y) => y.startsWith("kita") && y.endsWith(":tsumogiri")) ?? first("kita", "reach") ?? s.rulebot(x);
        script[x]!.push(a);
        return [x, a];
      });
      const bots = (JSON.parse(s.opponents()) as [number, string[]][]).map(([x]) => [x, s.rulebot(x)]);
      s.act(JSON.stringify([...humans, ...bots]));
    }
    const all = s.finished_log().trim().split("\n").map((l) => JSON.parse(l) as Line);
    const fever = (JSON.parse(s.update(people[0]!, 0)) as GameUpdate).states.at(-1)!.seats.findIndex((x) => x.fever);
    s.free();
    await new Promise<void>((r) => setImmediate(r));
    const g = { seed, all, fever, script };
    done.push(g);
    if (want(g)) yield g;
  }
}
/** 探した局の最初の 1 つ（前の分割代入 `const [g] = games(…)` と同じ） */
async function first(found: AsyncGenerator<Found>): Promise<Found> {
  for await (const g of found) return g;
  return undefined as unknown as Found;
}
/** その局を受け口から打つ部屋（席は待つ部屋の順のまま） */
function play(seats: SeatSpec[], g: Found, o: Parameters<typeof table>[1] = {}) {
  const t = table(seats, { rules: "fever-sanma", seed: g.seed, ...o });
  for (const p of t.ps) p.pick = (u) => g.script[p.seat]![u.decision!]!;
  return t;
}
/** 全情報版（対局が片付いてから取り、牌譜の検査に通す） */
async function full(p: Player): Promise<Line[]> {
  await until(() => p.over(), "the game is closed");
  p.lobby({ type: "log" });
  const text = p.of("log").at(-1)!.text;
  expect(() => check_full_log(text)).not.toThrow();
  return text.trim().split("\n").map((l) => JSON.parse(l) as Line);
}
const standins = async (p: Player) => (await full(p), standinsOfLog(p));
/** 偽の時計：何も起きなくなってから、次に起きる時刻へ飛ぶ（その場で答える人は、持ち時間を使わない） */
function jumpClock() {
  let t = 0;
  let stopped = false;
  const timers: { at: number; go: () => void }[] = [];
  const pump = async () => {
    while (!stopped) {
      await tick(6);
      const next = timers.sort((a, b) => a.at - b.at).shift();
      if (next) ((t = Math.max(t, next.at)), next.go());
    }
  };
  void pump();
  return { now: () => t, sleep: (ms: number) => new Promise<void>((go) => void timers.push({ at: t + ms, go })), stop: () => (stopped = true) };
}
/** 台本にない局の打ち手：和了 → 見送り → ツモ切り → 最初の選択肢 */
const eager = (u: Update): string => {
  const c = u.choices!;
  return c.find((a) => a === "tsumo" || a === "ron") ?? c.find((a) => a === "pass") ?? c.find((a) => a.startsWith("dahai:") && a.endsWith(":tsumogiri")) ?? c[0]!;
};
const states = (p: Player): TableView[] => (p.of("update") as Update[]).flatMap((u) => u.states);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** 席 me に届いた行 got が、全情報版の行 all と違ってよい所だけ違うか（違ってよい所の名前を返す） */
function hiddenParts(me: number, got: Line, all: Line): string[] {
  const out: string[] = [];
  // 隠すはずの所は、必ず隠れている（そのまま届けば、下の比べでは「同じ」になってしまう）
  if (all.type === "game_start") expect([got.visibility, "game_seed" in (got.seed as object)]).toEqual([`seat:${me}`, false]);
  if (all.type === "kyoku_start") {
    expect(["wall", "wall_salt"].filter((k) => k in got)).toEqual([]);
    (got.tehais as string[][]).forEach((h, x) => expect(new Set(h).has("?") && new Set(h).size === 1, `the hand of seat ${x} for seat ${me}`).toBe(x !== me));
  }
  if (all.type === "tsumo") expect(got.pai === "?", `the draw of seat ${all.actor} for seat ${me}`).toBe(all.actor !== me);
  expect(Object.keys(got).filter((k) => !(k in all))).toEqual([]);
  for (const [k, v] of Object.entries(all)) {
    const g = got[k];
    if (same(g, v)) continue;
    const at = `seat ${me}: ${all.type}.${k}`;
    out.push(`${all.type}.${k}`);
    const hidden = (h: unknown) => (h as string[]).every((t) => t === "?");
    switch (`${all.type}.${k}`) {
      case "game_start.visibility":
        expect(g, at).toBe(`seat:${me}`);
        break;
      case "game_start.seed":
        expect(g, at).not.toHaveProperty("game_seed");
        break;
      case "kyoku_start.wall":
      case "kyoku_start.wall_salt":
        expect(got, at).not.toHaveProperty(k);
        break;
      case "kyoku_start.tehais":
        (g as string[][]).forEach((h, x) => expect(x === me ? same(h, (v as string[][])[x]) : hidden(h), at).toBe(true));
        break;
      case "tsumo.pai":
        expect([all.actor !== me, g], at).toEqual([true, "?"]);
        break;
      case "ankan.consumed":
        expect([all.actor !== me, hidden(g)], at).toEqual([true, true]);
        break;
      case "ryukyoku.hands":
        (g as unknown[]).forEach((h, x) => expect(same(h, (v as unknown[])[x]) || (x !== me && h === null), at).toBe(true));
        break;
      default:
        throw new Error(`${at} is not the same in the seat view`);
    }
  }
  return out;
}

describe("fever games over the connections", () => {
  it("2 and 3 people: every line and state each seat gets is what it may see, also after the wins; what is public reaches every seat alike", async () => {
    const seen: Record<string, number> = {};
    const count = (k: string, n = 1) => (seen[k] = (seen[k] ?? 0) + n);
    for (const seats of [[H, H, AI], [AI, H, H], [H, AI, H], [H, H, H]]) {
      // フィーバーで 2 回以上和了する局を 5 つと、宣言牌にロンした局を 1 つ
      const wins = games(seats, (g) => g.fever >= 0 && g.all.filter((e) => e.type === "hora").length >= 2);
      const list: Found[] = [];
      for (let i = 0; i < 5; i++) list.push((await wins.next()).value as Found);
      list.push((await games(seats, ({ all }) => all.some((e, i) => e.type === "reach" && all[i + 2]?.type === "hora")).next()).value as Found);
      for (const g of list) {
      const { ps, start, logs } = play(seats, g);
      start();
      await Promise.all(ps.map((p) => p.ended));
      expect(logs).toEqual([]);
      const all = await full(ps[0]!);
      // 台本どおりの局（違うのは、乱数の塩と、対局の名前だけ）
      const plain = (rows: Line[]) => rows.slice(1).map(({ game_id: _, wall_salt: __, wall_commit: ___, ...e }) => e);
      expect(plain(all)).toEqual(plain(g.all));
      const from = all.findIndex((e, i) => e.type === "reach_accepted" && states(ps[0]!)[i - 1]!.seats.some((x) => x.fever));
      for (const p of ps) {
        expect(p.of("error")).toEqual([]);
        expect(p.of("started")[0]).toMatchObject({ rules: { base: "fever-sanma", edits: {} } });
        const got = p.lines() as Line[];
        expect(got).toHaveLength(all.length);
        got.forEach((g, i) => {
          const parts = hiddenParts(p.seat, g, all[i]!);
          if (parts.includes("tsumo.pai")) count(from >= 0 && i > from && all.slice(from, i).some((e) => e.type === "hora") ? "hidden draw after a win" : "hidden draw");
        });
        // 選択肢は自分の判断の分だけ。ほかの席がフィーバーの間は聞かれない
        for (const u of p.of("update") as Update[]) {
          const last = u.states.at(-1);
          if (u.choices && last?.seats[p.seat]!.tsumogiri_only) throw new Error(`seat ${p.seat} was asked during another seat's fever`);
          // 「フィーバーリーチ」の候補の印は、選択肢のある人に、その選択肢の分だけ（ほかの人の update には欄もない）
          expect("fever_reaches" in u, `seat ${p.seat}`).toBe(u.choices !== null);
          const marks = u.fever_reaches ?? {};
          expect(Object.keys(marks).filter((a) => !a.startsWith("reach:") || !u.choices!.includes(a))).toEqual([]);
          if (Object.keys(marks).length > 0) count("decisions with fever marks");
        }
      }
      // 宣言の印（reach.fever）は、どの席にも同じ行で同じに届く。宣言した人が選んだ時の候補の印とも同じ
      all.forEach((e, i) => {
        if (e.type !== "reach") return;
        for (const p of ps) {
          expect((p.lines() as Line[])[i], `seat ${p.seat} line ${i}`).toEqual(e);
          expect(states(p)[i - 1]!.seats[e.actor!]!.fever_reach).toEqual(e.fever ?? null);
        }
        count(e.fever ? "fever declarations" : "plain declarations");
        const me = ps.find((p) => p.seat === e.actor);
        if (!me) return;
        const asked = (me.of("update") as Update[]).filter((u) => u.choices !== null && u.from + u.events.length <= i).at(-1)!;
        const action = g.script[me.seat]![asked.decision!]!;
        expect(action).toMatch(/^reach:/);
        expect(asked.fever_reaches![action]).toEqual(e.fever);
      });
      // 卓の状態の公開の所（手牌とツモのほか全部：フィーバーの印・和了の積み・点・河・抜いた牌）は、どの席にも同じものが同じ行で届く
      const open = (v: TableView) => JSON.stringify({ ...v, result: null, seats: v.seats.map(({ hand: _, drawn: __, ...x }) => x) }, (k, x: unknown) => (k === "concealed" || k === "waits" ? undefined : x));
      const views = ps.map((p) => states(p).map(open));
      for (const v of views) expect(v).toEqual(views[0]);
      for (const p of ps)
        states(p).forEach((v, i) => {
          if (v.result) return;
          for (const x of v.seats) {
            if (x.seat === p.seat || x.drawn == null) continue;
            expect(x.drawn, `state ${i}`).toBe("?");
          }
        });
      if (from >= 0) (count("fever"), count("wins in fever", all.slice(from).filter((e) => e.type === "hora").length));
      }
    }
    expect(seen.fever).toBe(20);
    expect(seen["fever declarations"]).toBeGreaterThanOrEqual(24);
    expect(seen["decisions with fever marks"]).toBeGreaterThan(10);
    expect(seen["wins in fever"]).toBeGreaterThanOrEqual(40);
    expect(seen["hidden draw after a win"]).toBeGreaterThan(100);
  });

  it("a hanchan of fever is refused when the host picks it, in the engine's words; the room's rules are told to everyone in the room", () => {
    const { hub, ps } = table([H, H, AI], FEVER);
    const x = new Player(hub);
    x.say({ type: "create", name: "a", player: x.player });
    x.lobby({ type: "set_rules", rules: "fever-sanma", length: "hanchan", time: FEVER_TIME });
    expect(x.of("rejected").at(-1)!.message).toContain("only the single length");
    x.lobby({ type: "set_rules", rules: "mahjong", length: "single", time: FEVER_TIME });
    expect(x.of("rejected")).toHaveLength(2);
    // フィーバー三麻には詳細設定がない：長さ・持ち時間も変えられない（CUSTOM_RULES_PLAN §2.1）
    x.lobby({ type: "set_rules", rules: { base: "fever-sanma", edits: { "time.per_action": 5 } } });
    expect(x.of("rejected").at(-1)!.message).toBe("fever-sanma has no detailed settings");
    x.lobby({ type: "set_rules", rules: "fever-sanma", length: "single", time: QUICK });
    expect(x.of("rejected").at(-1)!.message).toBe("fever-sanma has no detailed settings");
    expect(x.of("room").at(-1)).toMatchObject({ rules: { base: "tenhou-sanma" } });
    for (const p of ps) expect(p.of("room").at(-1)).toMatchObject({ rules: { base: "fever-sanma", edits: {} }, rules_full: { table: { length: "single" }, time: FEVER_TIME } });
  });
});

describe("the waits of a fever game (GAME_PROTOCOL 5.6)", () => {
  /** 打牌の後 900・手番 300・嶺上 200 に決めた待ち */
  const FIXED: Pacing = { ...NO_PACING, afterDiscard: [900, 900], turn: [300, 300], replacement: [200, 200] };

  it("automatic wins and forced draws: every seat gets the lines at the same time, and the wait after a discard is the same whether a win follows or not", async () => {
    const after: Record<string, Set<number>> = { hora: new Set(), tsumo: new Set() };
    let wins = 0;
    let declared = 0;
    let n = 0;
    for await (const g of games([H, H, H], (x) => x.fever >= 0 && x.all.filter((e) => e.type === "hora").length >= 2)) {
      if (++n > 6) break;
      const clock = jumpClock();
      const { ps, start } = play([H, H, H], g, { pacing: FIXED, clock });
      // 席ごとの、行 → 届いた時刻。人の判断はその場で答えるので、時間は待ちだけで進む
      const at = ps.map((p) => {
        const times: number[] = [];
        p.on = (m) => m.type === "update" && (m as Update).events.forEach(() => times.push(clock.now()));
        return times;
      });
      start();
      await Promise.all(ps.map((p) => p.ended));
      clock.stop();
      const all = await full(ps[0]!);
      const st = states(ps[0]!);
      const from = all.findIndex((_, i) => i > 0 && !!st[i - 1]?.seats.some((x) => x.fever));
      expect(from).toBeGreaterThan(0);
      // 「フィーバーリーチ」の宣言の行と宣言牌は、宣言した人でないどの席にも同じ時に届く（宣言した人には、自分の行動なので先か同じ）
      all.forEach((e, i) => {
        if (e.type !== "reach" || !e.fever) return;
        const others = [0, 1, 2].filter((x) => x !== e.actor);
        for (const k of [i, i + 1]) {
          expect(new Set(others.map((x) => at[x]![k])).size, `seed ${n} line ${k}`).toBe(1);
          expect(at[e.actor!]![k]!).toBeLessThanOrEqual(at[others[0]!]![k]!);
        }
        declared++;
      });
      for (let i = from; i < all.length; i++) {
        // 自分の手番の行動だけは、本人に先に見せる（フィーバーの人の抜き・暗槓。ツモ切りだけの席は選んでいないので同じ時）
        const others = [0, 1, 2].filter((x) => x !== all[i]!.actor);
        const own = all[i]!.actor;
        expect(new Set(others.map((x) => at[x]![i])).size, `seed ${n} line ${i}`).toBe(1);
        if (own !== undefined && st[i - 1]?.seats[own]!.tsumogiri_only) expect(at[own]![i], `seed ${n} line ${i}`).toBe(at[others[0]!]![i]);
        // 打牌の次の行まで。打った人でない席の時計で測る
        if (all[i]!.type === "dahai" && i + 1 < all.length && ["hora", "tsumo"].includes(all[i + 1]!.type)) {
          const x = [0, 1, 2].find((y) => y !== all[i]!.actor && y !== all[i + 1]!.actor)!;
          after[all[i + 1]!.type]!.add(at[x]![i + 1]! - at[x]![i]!);
          wins += Number(all[i + 1]!.type === "hora");
        }
      }
    }
    expect(wins).toBeGreaterThan(5);
    expect(declared).toBeGreaterThanOrEqual(6);
    expect([[...after.hora!], [...after.tsumo!]]).toEqual([[900], [900]]);
  });

  it("a person thinks about ron on the tile of a declaration: nobody else is sent anything, and afterwards nothing tells who it was", async () => {
    let found = 0;
    // 宣言牌にロンした局（同じ選び方なので、受け口からの対局でも同じ所で聞かれる）。ロンした人が選んだ局だけ：
    // 立直している人のロンは自動で、だれも聞かれない（riichi.auto_win_after_riichi、牌譜 v0.9）
    const ronned = ({ all, script }: Found) =>
      all.some((e, i) => e.type === "reach" && all[i + 2]?.type === "hora" && script[Number(all[i + 2]!.actor)]?.at(-1) === "ron");
    // 人が選ぶロンは、立直していない人だけで少ない（600 の種で 1 局）ので、3,000 の種まで探す
    for await (const g of games([H, H, H], ronned, 3000)) {
      if (found === 3) break;
      // 持ち時間はフィーバーのプリセットのまま（1 手 3.0 秒 ＋ 予備 20.0 秒。考えている間の 0.3 秒より十分に長い）
      const { ps, start } = play([H, H, H], g);
      let thinking: { p: Player; u: Update } | null = null;
      for (const p of ps) {
        const usual = p.pick;
        p.pick = (u) => {
          const tail = u.events.slice(-2).map((e) => e.type);
          if (thinking || !u.choices!.includes("ron") || tail.join() !== "reach,dahai") return thinking ? eager(u) : usual(u);
          thinking = { p, u };
          return null;
        };
      }
      start();
      await until(() => thinking !== null, "a ron on a declaration");
      const now = thinking as unknown as { p: Player; u: Update };
      found++;
      await new Promise((r) => setTimeout(r, 30));
      const others = ps.filter((p) => p !== now.p);
      const before = others.map((p) => p.got.length);
      await new Promise((r) => setTimeout(r, 300));
      expect(others.map((p) => p.got.length)).toEqual(before);
      for (const p of others) expect((p.of("update") as Update[]).at(-1)).toMatchObject({ choices: null, decision: null });
      now.p.say({ type: "act", seat_key: now.p.key, action: "pass", decision: now.u.decision });
      await Promise.all(ps.map((p) => p.ended));
      // 見送った後の行・知らせに、だれかが考えていたことは入らない（行は全情報版と同じ形、知らせの種類は局の行だけ）
      const all = await full(ps[0]!);
      others.forEach((p, i) => {
        (p.lines() as Line[]).forEach((g, k) => hiddenParts(p.seat, g, all[k]!));
        // 終わった後に部屋が待機に戻った知らせ（room）と、③-5「もう 1 ゲーム！」の数え（again_wait・again_off）は数えない
        const tail = p.got.slice(before[i]).filter((m) => m.type !== "log" && m.type !== "again_wait" && m.type !== "again_off" && !(m.type === "room" && m.state === "waiting"));
        expect(new Set(tail.map((m) => m.type)).size, tail.map((m) => m.type).join()).toBeLessThanOrEqual(2);
        expect(tail.every((m) => m.type === "update" || m.type === "clock")).toBe(true);
      });
    }
    expect(found).toBe(3);
  });
});

describe("a fever game goes on to the end whatever happens on the way", () => {
  /** フィーバーの局（人 2 ＋ RuleBot）で、だれかがフィーバーになるまで進め、人の席 1 で what をする。発動した席と、その時の行の数 */
  async function inFever(want: (fever: number) => boolean, o: object = {}) {
    const g = await first(games([H, H, AI], (x) => x.fever >= 0 && want(x.fever) && x.all.findIndex((e) => e.type === "reach_accepted" && e.actor === x.fever) < x.all.length - 12));
    const t = play([H, H, AI], g!, { pacing: { ...NO_PACING, turn: [3, 3], afterDiscard: [3, 3] }, ...o });
    const [a, b] = t.ps as [Player, Player];
    let fever = -1;
    a.on = (m) => {
      if (m.type === "update" && fever < 0) fever = (m as Update).states.at(-1)?.seats.findIndex((x) => x.fever) ?? -1;
    };
    t.start();
    await until(() => fever >= 0, "a fever");
    expect(want(fever)).toBe(true);
    return { ...t, a, b, at: a.lines().length };
  }

  it("cut off during the fever and back: the same lines again, with the fever marks, and no stand-in if no decision was missed", async () => {
    const { hub, a, b, room, at } = await inFever((f) => f !== 1);
    b.conn.gone();
    await until(() => a.lines().length > at + 2 || a.over(), "the kyoku goes on");
    const b2 = new Player(hub);
    b2.key = b.key;
    b2.pick = b.pick;
    b2.rejoinAs(b);
    expect(b2.of("resumed")[0]).toMatchObject({ rules: { base: "fever-sanma", edits: {} } });
    b2.seat = 1;
    await Promise.all([a.ended, b2.ended]);
    const all = await full(a);
    expect(b2.lines()).toHaveLength(all.length);
    (b2.lines() as Line[]).forEach((g, i) => hiddenParts(1, g, all[i]!));
    expect(states(b2).some((v) => v.seats.some((x) => x.fever))).toBe(true);
    expect(await standins(a)).toBeUndefined();
  });

  it("back on the decision of a fever reach: the marks come again with the choices, but not once the stand-in has taken it", async () => {
    const marked = (u: Update) => Object.keys(u.fever_reaches ?? {}).length > 0;
    /** 席 1 が「フィーバーリーチ」を選べる判断まで進めて、そこで止める */
    const stopped = async () => {
      const g = await first(games([H, H, AI], (x) => x.all.some((e) => e.type === "reach" && e.actor === 1 && e.fever)));
      // 持ち時間はフィーバーのプリセットのまま（3.0 ＋ 20.0。戻るまでの間より十分に長い）
      const t = play([H, H, AI], g!);
      const [a, b] = t.ps as [Player, Player];
      const usual = b.pick;
      let asked: Update | null = null;
      b.pick = (u) => (marked(u) ? ((asked = u), null) : usual(u));
      t.start();
      await until(() => asked !== null, "a fever reach to choose");
      const back = () => {
        const b2 = new Player(t.hub);
        [b2.key, b2.seat] = [b.key, 1];
        b2.pick = () => null;
        b2.rejoinAs(b, t.room);
        return { b2, u: b2.of("update")[0] as Update };
      };
      return { a, b, asked: asked as unknown as Update, back };
    };
    // 持ち時間の中で戻った：その判断に、同じ印で
    const x = await stopped();
    x.b.conn.gone();
    const again = x.back();
    expect([again.u.choices, again.u.decision, again.u.fever_reaches]).toEqual([x.asked.choices, x.asked.decision, x.asked.fever_reaches]);
    for (const p of [x.a, again.b2]) p.conn.gone();
    // やめて代わりが引き受けた判断：選択肢も印も付かない
    const y = await stopped();
    y.b.say({ type: "leave", seat_key: y.b.key });
    const late = y.back();
    expect([late.u.choices, late.u.decision, "fever_reaches" in late.u]).toEqual([null, null, false]);
    expect(late.b2.of("error")).toEqual([]);
    // 印だけが残った・選択肢にない印は、送る前の確かめが止める
    const mine = { ...x.asked, from: 0, events: [], states: [] };
    expect(() => checkUpdate(1, mine, mine.choices, 0)).not.toThrow();
    expect(() => checkUpdate(1, { ...mine, choices: null, decision: null, nuki_all: 0 }, null, 0)).toThrow(LeakError);
    expect(() => checkUpdate(1, { ...mine, fever_reaches: { "reach:XX": { double: false } } }, mine.choices, 0)).toThrow(LeakError);
    for (const p of [y.a, late.b2]) p.conn.gone();
  });

  it("the person in fever leaves, or lets the time run out three times: RuleBot plays on, the others are told, and the log passes the check", async () => {
    // 自分から退出
    const x = await inFever((f) => f === 1);
    x.b.say({ type: "leave", seat_key: x.b.key });
    await x.a.ended;
    expect(told(x.a, 1).at(-1)).toBe(true);
    expect((await full(x.a)).at(-1)!.type).toBe("game_end");
    // 初めから答えない人：3 回の時間切れの後は代わりが打ち、フィーバーの局も最後まで
    // フィーバーの持ち時間はプリセットの 3.0 ＋ 20.0 のまま（変えられない）なので、時計を跳ばして待たない
    const t = table([H, H, AI], { ...FEVER, seed: "0x0", clock: jumpClock() });
    const [a, b] = t.ps as [Player, Player];
    b.pick = (u) => (setImmediate(() => b.say({ type: "shown", seat_key: b.key, decision: u.decision })), null);
    t.start();
    await Promise.all([a.ended, b.ended]);
    expect(await standins(a)).toMatchObject([{ seat: 1, reason: "timeouts" }]);
    // 切れたまま持ち時間が過ぎる
    const y = table([H, H, AI], { ...FEVER, seed: "0x1", clock: jumpClock() });
    const stopped = stopAt(y.ps[1]!, 3);
    y.start();
    await until(stopped, "the third decision");
    y.ps[1]!.conn.gone();
    await y.ps[0]!.ended;
    expect(await standins(y.ps[0]!)).toMatchObject([{ seat: 1, reason: "disconnected" }]);
  });
});

describe("the windows of a fever game (GAME_PROTOCOL 5.9, the friend flow F2)", () => {
  type Window = { type: "win_wait"; kyoku_idx: number; event_idx: number; show_ms: number; ok: boolean; left: number | null };
  const WIN: Pacing = { ...NO_PACING, win: 1 };
  /**
   * 和了が 2 回以上ある局を打つ。press は、OK の数えが始まった窓（OK のない窓も）で、席 seat が送る番号（null なら送らない）。
   * 席ごとに、届いたものと時刻を返す
   */
  async function windows(press: (seat: number, n: number, w: Window) => { kyoku_idx: number; event_idx: number } | null, double = false) {
    const ron2 = (all: { type?: unknown }[]) => all.some((e, i) => e.type === "hora" && all[i + 1]?.type === "hora");
    const g = await first(games([H, H, H], (x) => ron2(x.all) === double && x.all.filter((e) => e.type === "hora").length >= 2));
    const clock = jumpClock();
    const t = play([H, H, H], g!, { pacing: WIN, clock });
    const got = t.ps.map(() => [] as { t: number; m: string }[]);
    /** 席 0 に届いたもの（比べない、元の形） */
    const raw: { t: number; m: { type: string } & Partial<Omit<Window, "type">> }[] = [];
    for (const p of t.ps) {
      p.autoOk = false;
      let n = -1;
      let last = "";
      p.on = (m) => {
        // 違ってよいのは、対局ごとに変わる名前と塩だけ
        if (m.type === "update" || m.type === "win_wait" || m.type === "room" || m.type === "clock") got[p.seat]!.push({ t: clock.now(), m: JSON.stringify(m).replace(/"(game_id|wall_commit|code)":"[^"]*"/g, "") });
        if (p.seat === 0) raw.push({ t: clock.now(), m: m as { type: string } & Partial<Omit<Window, "type">> });
        if (m.type !== "win_wait" || !("show_ms" in m) || m.left === null || last === `${m.kyoku_idx}:${m.event_idx}`) return;
        last = `${m.kyoku_idx}:${m.event_idx}`;
        const at = press(p.seat, ++n, m as Window);
        if (at) setImmediate(() => p.say({ type: "win_ok", seat_key: p.key, kyoku_idx: at.kyoku_idx, event_idx: at.event_idx }));
      };
    }
    t.start();
    await Promise.all(t.ps.map((p) => p.ended));
    clock.stop();
    await full(t.ps[0]!);
    expect(t.logs).toEqual([]);
    for (const p of t.ps) expect([p.of("rejected"), p.of("error")]).toEqual([[], []]);
    const all0 = raw;
    const ticks = all0.filter((x) => x.m.type === "win_wait").map((x) => ({ t: x.t, ...(x.m as Window) }));
    /** 窓ごと：OK を付けたか・残りの並び・演出の長さ・始めから閉じる（次の update）までの長さ */
    const byWindow = all0.flatMap((x, i) => {
      if (x.m.type !== "win_wait" || x.m.left !== null) return [];
      const w = x.m as Window;
      const rest = all0.slice(i + 1);
      const n = rest.findIndex((y) => y.m.type === "update");
      const mine = rest.slice(0, n < 0 ? rest.length : n).filter((y) => y.m.type === "win_wait" && y.m.event_idx === w.event_idx && y.m.kyoku_idx === w.kyoku_idx);
      return [{ ok: w.ok, show: w.show_ms, lefts: [null, ...mine.map((y) => y.m.left!)], long: (n < 0 ? mine.at(-1)?.t ?? x.t : rest[n]!.t) - x.t, at: { kyoku_idx: w.kyoku_idx, event_idx: w.event_idx } }];
    });
    return { got, ticks, byWindow, t };
  }
  const gap = [null, 2, 1, 0];
  const count = [null, 5, 4, 3, 2, 1, 0];

  it("nobody presses: a fever win that goes on has no OK and closes after the show and 2 s; the win that ends the kyoku has OK, 5 s and 7 more, and then everybody plays by RuleBot", async () => {
    const none = await windows(() => null);
    const w = none.byWindow;
    expect(w.length).toBeGreaterThanOrEqual(2);
    for (const k of w.slice(0, -1)) expect(k).toMatchObject({ ok: false, lefts: gap, long: k.show + 2000 });
    const last = w.at(-1)!;
    expect(last).toMatchObject({ ok: true, lefts: count });
    // 和了の演出は窓が出る（300 ms）・点（300 ms）があるので 600 ms 以上（局が続く和了はどれも和了。最後は流局なら 0）
    for (const k of w.slice(0, -1)) expect(k.show).toBeGreaterThanOrEqual(600);
    // 窓が閉じた時に、OK の届かなかった人は全員が代わりの打ち手（どの画面にも同じ時に知らせる）
    for (const p of none.t.ps) expect(told(p, p.seat)).toEqual([false, true]);
  });

  it("everybody presses: a window with OK closes at once; a press in a window with no OK, or for another window, is dropped", async () => {
    const all = await windows((_, __, w) => w);
    for (const k of all.byWindow.slice(0, -1)) expect(k).toMatchObject({ ok: false, lefts: gap, long: k.show + 2000 });
    const last = all.byWindow.at(-1)!;
    expect(last).toMatchObject({ ok: true, lefts: [null, 5] });
    expect(last.long).toBe(last.show);
    for (const p of all.t.ps) expect(told(p, p.seat)).toEqual([false]);
    // 前の窓の番号の OK は捨てる（早く閉じない）
    let first: Window | null = null;
    const stale = await windows((seat, n, w) => {
      if (n === 0) first = w;
      return w.ok && seat === 2 ? first : w;
    });
    expect(stale.byWindow.at(-1)!.lefts).toEqual(count);
    expect(told(stale.t.ps[2]!, 2)).toEqual([false, true]);
    expect([0, 1].map((x) => told(stale.t.ps[x]!, x))).toEqual([[false], [false]]);
  });

  it("who has pressed changes nothing for anybody until the window closes; the one who did not is told as RuleBot to all at the close", async () => {
    const none = await windows(() => null);
    const some = await windows((seat, _, w) => (seat !== 2 ? w : null));
    const until = (r: typeof none, seat: number) => {
      const end = r.byWindow.at(-1)!;
      const at = r.ticks.find((x) => x.event_idx === end.at.event_idx)!.t + end.long;
      return r.got[seat]!.filter((x) => x.t < at || x.m.includes('"win_wait"')).map((x) => x.m);
    };
    for (const x of [0, 1, 2]) expect(until(some, x)).toEqual(until(none, x));
    expect(some.byWindow.at(-1)!.long).toBe(none.byWindow.at(-1)!.long);
    expect(some.byWindow.at(-1)!.long).toBe(some.byWindow.at(-1)!.show + 12_000);
    for (const p of some.t.ps) expect(told(p, 2)).toEqual([false, true]);
    for (const p of some.t.ps) expect([told(p, 0), told(p, 1)]).toEqual([[false], [false]]);
  });

  it("two people win on one tile: the first window has no OK (the show and 2 s), the last one has", async () => {
    const all = await windows((_, __, w) => w, true);
    const w = all.byWindow;
    const i = w.findIndex((k, n) => w[n + 1]?.at.event_idx === k.at.event_idx + 1);
    expect(i).toBeGreaterThanOrEqual(0);
    expect(w[i]).toMatchObject({ ok: false, lefts: gap, long: w[i]!.show + 2000 });
    expect(w.at(-1)).toMatchObject({ ok: true, lefts: [null, 5] });
  });

  it("a seat whose person has gone counts as pressed; coming back, the window is shown again and that person's OK is needed", async () => {
    const g = await first(games([H, H, AI], (x) => x.fever === 0 && x.all.filter((e) => e.type === "hora").length >= 2));
    const waits = { result: { okMs: 600_000, gapMs: 0, spareMs: 0 }, fever: { okMs: 0, gapMs: 0, spareMs: 0 }, anim: false };
    const t = play([H, H, AI], g!, { pacing: WIN, waits });
    const [a, b] = t.ps as [Player, Player];
    for (const p of [a, b]) p.autoOk = false;
    t.start();
    const open = (p: Player) => (p.of("win_wait") as Window[]).filter((x) => x.ok && x.left === 600);
    const press = (p: Player, w: Window) => p.say({ type: "win_ok", seat_key: p.key, kyoku_idx: w.kyoku_idx, event_idx: w.event_idx });
    await until(() => open(a).length === 1, "the window with OK");
    const n = a.got.length;
    press(a, open(a)[0]!);
    await tick(20);
    expect(a.got.length).toBe(n);
    // もう 1 人が切れた：残りはつながっている人だけで、もう押しているので、すぐ閉じる
    b.conn.gone();
    await a.ended;
    expect(told(a, b.seat)).toEqual([false]);
    await full(a);

    // 窓の間に戻る：同じ窓が届き、その人の OK も要る
    const u = play([H, H, AI], g!, { pacing: WIN, waits });
    const [c, d] = u.ps as [Player, Player];
    for (const p of [c, d]) p.autoOk = false;
    u.start();
    await until(() => open(c).length === 1, "the window with OK");
    d.conn.gone();
    const d2 = new Player(u.hub);
    d2.autoOk = false;
    [d2.key, d2.seat, d2.pick] = [d.key, d.seat, d.pick];
    d2.rejoinAs(d, u.room);
    expect(d2.of("win_wait")).toEqual([(c.of("win_wait") as Window[]).at(-1)]);
    press(c, open(c)[0]!);
    await tick(20);
    expect(c.over()).toBe(false);
    press(d2, open(c)[0]!);
    await Promise.all([c.ended, d2.ended]);
  });
});

describe("coming back after the fields of v0.9 (LOG_FORMAT 4.7, GAME_PROTOCOL 5.6)", () => {
  type Seat = TableView["seats"][number] & { hand_open?: boolean; fever_reach?: unknown; river: (TableView["seats"][number]["river"][number] & { tsumo_hora?: boolean })[] };
  const seatsOf = (v: TableView) => v.seats as Seat[];
  const horas = (all: Line[]) => all.flatMap((e, i) => (e.type === "hora" ? [i] : []));
  /** 和了の窓 k（その局の k 番目の和了、0 から）の間に席 1 の人が切れて戻る。戻る前に届いていた卓の状態と、戻って作り直された卓の状態を返す */
  async function backIn(g: Found, k: number) {
    // 時計はテストが進める：窓 k が開いたら止め、その間に戻る（OK のない窓は押しても閉じないので、時間で進める）
    const clock = new ManualClock();
    const t = play([H, H, AI], g, { pacing: { ...NO_PACING, win: 1 }, clock });
    const [a, b] = t.ps as [Player, Player];
    const opened = (p: Player) => p.of("win_wait").filter((x) => "show_ms" in x && x.left === null);
    t.start();
    for (let i = 0; i < 100_000 && opened(b).length <= k; i++) await clock.next();
    expect(opened(b).length).toBe(k + 1);
    const live = states(b);
    b.conn.gone();
    const b2 = new Player(t.hub);
    [b2.key, b2.seat, b2.pick] = [b.key, 1, b.pick];
    b2.rejoinAs(b, t.room);
    const back = states(b2);
    // 戻った人にも、その窓が届く
    expect(b2.of("win_wait")).toEqual([a.of("win_wait").at(-1)]);
    let ended = false;
    void Promise.all([a.ended, b2.ended]).then(() => (ended = true));
    for (let i = 0; i < 100_000 && !ended; i++) await clock.next();
    await Promise.all([a.ended, b2.ended]);
    await full(a);
    return { live, back };
  }
  /** 戻る前に届いた時点のどれも、戻って作り直された同じ時点と、欄の 1 つ 1 つまで同じ。最後の時点も同じ（窓の間は局が進まない） */
  function expectSame(live: TableView[], back: TableView[]): TableView {
    const at = (v: TableView) => `${v.kyoku_idx}:${v.event_idx}`;
    const rebuilt = new Map(back.map((v) => [at(v), v]));
    expect(live.length).toBeGreaterThan(10);
    for (const v of live) expect(rebuilt.get(at(v)), at(v)).toEqual(v);
    expect(at(back.at(-1)!)).toBe(at(live.at(-1)!));
    return live.at(-1)!;
  }

  it("in the window of a win that goes on: the winner's hand is open, the same as it was", async () => {
    const g = await first(games([H, H, AI], (x) => x.all.some((e) => e.type === "hora" && e.continues === true)));
    const k = horas(g!.all).findIndex((i) => g!.all[i]!.continues === true);
    const { live, back } = await backIn(g!, k);
    const last = expectSame(live, back);
    const winner = Number(g!.all[horas(g!.all)[k]!]!.actor);
    expect(seatsOf(last).map((s) => s.hand_open)).toEqual([0, 1, 2].map((x) => x === winner));
    expect(seatsOf(last)[winner]!.hand).not.toContain("?");
  });

  it("after a tsumo win that goes on: the tile it went on with is marked tsumo_hora in the river, the same as it was", async () => {
    const g = await first(games([H, H, AI], (x) => {
      const hs = horas(x.all);
      return hs.some((i, n) => x.all[i]!.continues === true && x.all[i]!.target === x.all[i]!.actor && n + 1 < hs.length);
    }));
    const hs = horas(g!.all);
    const n = hs.findIndex((i) => g!.all[i]!.continues === true && g!.all[i]!.target === g!.all[i]!.actor);
    const { live, back } = await backIn(g!, n + 1);
    const last = expectSame(live, back);
    const winner = Number(g!.all[hs[n]!]!.actor);
    const marked = seatsOf(last).flatMap((s, x) => s.river.flatMap((r, i) => (r.tsumo_hora === true ? [[x, i]] : [])));
    expect(marked.length).toBeGreaterThan(0);
    expect(marked.every(([x]) => x === winner)).toBe(true);
  });

  it("after a pull that starts the fever: fever_reach, the fever and the others' tsumogiri only, the same as they were", async () => {
    const g = await first(games([H, H, AI], (x) => {
      const p = x.all.findIndex((e) => e.type === "kita" && e.fever !== undefined);
      return p >= 0 && x.all[p + 1]?.type !== "hora" && horas(x.all).some((i) => i > p);
    }, 3000));
    expect(g, "a game with a pull that starts the fever, and a win after it").toBeDefined();
    const p = g!.all.findIndex((e) => e.type === "kita" && e.fever !== undefined);
    const k = horas(g!.all).findIndex((i) => i > p);
    const { live, back } = await backIn(g!, k);
    const last = expectSame(live, back);
    const who = Number(g!.all[p]!.actor);
    expect(seatsOf(last)[who]!.fever_reach).toEqual(g!.all[p]!.fever);
    expect(seatsOf(last)[who]!.fever).not.toBeNull();
    expect(seatsOf(last).map((s) => s.tsumogiri_only)).toEqual([0, 1, 2].map((x) => x !== who));
  });
});
