// 対局を進める輪（GAME_PROTOCOL §5.1）。Worker（game-worker.ts）が動かす。時計・乱数・画面とのやり取りを外から渡すので、
// 偽の時計で試せる（tests/game-loop.test.ts）。ルールは書かない（原則1）：どこで切って送るかもエンジンの send_plan が決める。
// 持ち時間（GAME_UI §9.16）：時計を読むのはここ（Worker）、残りと時間切れの行動を決めるのはエンジン（GameSession.clock・spend・timeout_action）。
import { SeatAutos } from "./auto";
import type { GameMessage, GameUpdate, HumanReply, TimingLine } from "./game-protocol";
import type { InferStats, Observation, Opponent } from "./policy";
import { type Clock, type Pacer, type WaitKind, realClock } from "./pacing";
import { type WinAt, resultLine, soloWindowOf, waitPhase, waitSoloWindow, winAt } from "./win-wait";

/** 使うエンジンの口（mj-wasm の GameSession） */
export interface Engine {
  send_plan(from: number): string;
  update(from: number, to?: number): string;
  opponents(): string;
  observation(seat: number): string;
  sample_unit(seat: number): number;
  act(actions: string): void;
  /** 全抜きの途中なら、次に抜く人の行動（GAME_PROTOCOL §3 の nuki） */
  nuki_next(): string | undefined;
  /** 持ち時間（無効なら undefined）・残り・使った時間を引く・時間切れの行動・判断の番号・最後のイベントの位置 */
  time(): string | undefined;
  clock(elapsed_ms: number): string | undefined;
  spend(elapsed_ms: number): string | undefined;
  timeout_action(): string | undefined;
  decision_number(): number;
  position(): string;
}

export interface LoopIo {
  post(m: GameMessage): void;
  /** 人の行動を 1 つ待つ（選択肢を送る前に呼ぶ：返事が相手の推論より早く来ても落とさない） */
  human(): Promise<string | HumanReply>;
  /** 持ち時間：時間切れで、待っていた人の行動を捨てる（この後に届いた行動は拒む） */
  cancelHuman?(): void;
  /** 持ち時間：画面がその判断の選択肢を描いた時刻（clock の時刻）。この時から数える */
  shown?(decision: number): Promise<number>;
  /** 結果の窓（和了・流局のたび）：画面の OK を待つ（窓を送る前に呼ぶ。GAME_PROTOCOL §5.8）。局の間の「次の局へ」は、局を終える窓の OK になった */
  winOk?(at: WinAt): Promise<void>;
  /** この対局がまだ今の対局か（新しい対局が始まったら false） */
  alive(): boolean;
  /** 考えた時間の記録の 1 行（GAME_UI §9.18。画面には対局が終わってから渡す） */
  record?(line: TimingLine): void;
  /** 人の席の 4 つの切り替え（GAME_PROTOCOL §5.6）。切り替えで答えが決まる判断は、画面に聞かずに進める（持ち時間を使わない）。省けば全部切る */
  autos?: SeatAutos;
}

type Pair = [number, string];

/** 相手の判断を全部もらう。onChoice：1 人ずつ、行動と推論の時間（ms） */
/**
 * AI の表記の抜き（`kita`、フィーバーの抜きドラは `kita:<牌>`）を、人の表記に直す（打ち手が人の席を打つとき。D-148）：
 * ツモった牌を抜けるならそれ、なければ手牌の牌（表記は同じ）
 */
export function asHuman(action: string, choices: readonly string[]): string {
  const drawn = `${action}:tsumogiri`;
  return action.startsWith("kita") && choices.includes(drawn) ? drawn : action;
}

export async function chooseAll(s: Pick<Engine, "opponents" | "observation" | "sample_unit">, opponent: (seat: number) => Opponent, clock: Clock = realClock, onChoice?: (seat: number, action: string, ms: number, stats: InferStats | null) => void): Promise<Pair[]> {
  const out: Pair[] = [];
  for (const [seat, choices] of JSON.parse(s.opponents()) as [number, string[]][]) {
    const t = clock.now();
    const op = opponent(seat);
    const a = await op.choose({ seat, choices, observation: () => JSON.parse(s.observation(seat)) as Observation, random: () => s.sample_unit(seat) });
    onChoice?.(seat, a, clock.now() - t, op.lastStats?.() ?? null);
    out.push([seat, a]);
  }
  return out;
}

interface ClockJson {
  decision: number;
  move: number;
  reserve: number;
  timed_out: boolean;
}

/** 新しい手の牌の動き 1 つ（画面の MOVE_MS）と、画面が `shown` を送らないときの上限の足し（GAME_UI §9.16-3） */
export const MOVE_MS = 240;
export const SHOWN_SLACK_MS = 500;
const TICK_MS = 100;

const asReply = (r: string | HumanReply): HumanReply => (typeof r === "string" ? { action: r } : r);
const position = (s: Engine): { kyoku_idx: number | null; event_idx: number | null } => {
  const p = JSON.parse(s.position()) as [number, number] | null;
  return { kyoku_idx: p?.[0] ?? null, event_idx: p?.[1] ?? null };
};

export async function runGame(s: Engine, opponent: (seat: number) => Opponent, humanSeat: number, pacer: Pacer, io: LoopIo, clock: Clock = realClock): Promise<void> {
  const timed = s.time() !== undefined;
  let sent = 0;
  let byHuman = false;
  // 人の判断：人の判断の番号（update の decision）・選択肢を送った時刻・数え始めの上限
  let decision = -1;
  let choices: string[] = [];
  let postedAt = 0;
  let pausedAtPost = 0;
  let capAt = 0;
  const pausedMs = () => clock.pausedMs?.() ?? 0;
  /** 一時停止の間だけ待つ Promise（動いていれば null。null で await しないこと：人の行動を待ち始める順が変わる） */
  const gate = () => clock.running?.() ?? null;
  const reserveNow = () => (JSON.parse(s.clock(0) ?? "null") as ClockJson | null)?.reserve;
  const autos = io.autos ?? new SeatAutos();
  /** 切り替えが、選択肢を送った時に決めた答え（聞かずに進める） */
  let autoNow: string | null = null;
  if (timed) {
    // 初めの予備（相手の番の間は予備だけを薄く出す）
    const t = JSON.parse(s.time()!) as { reserve: number };
    io.post({ type: "clock", decision: null, move: null, reserve: Math.round(t.reserve * 10), timed_out: false });
  }
  for (;;) {
    let human: Promise<string | HumanReply> | null = null;
    const plan = JSON.parse(s.send_plan(sent)) as { to: number; wait: WaitKind | null }[];
    for (const [i, step] of plan.entries()) {
      await pacer.wait(byHuman);
      byHuman = false;
      if (!io.alive()) return;
      // 一時停止の間は送らない（推論が止める前に始まっていても、戻すまで次へ進まない）
      const g = gate();
      if (g) {
        await g;
        if (!io.alive()) return;
      }
      const u = JSON.parse(s.update(sent, step.to)) as GameUpdate;
      sent = step.to;
      const turn = autos.seen(humanSeat, u);
      if (u.choices !== null) {
        const asked = io.human();
        const d = u.decision!;
        autoNow = autos.decide(humanSeat, u.choices, turn);
        // 切り替えで決まれば、その答え。決まらなければ画面の答えか、選択肢を送った後に切り替えが変わって決まった答えの早い方
        human = autoNow !== null ? Promise.race([Promise.resolve<HumanReply>({ action: autoNow, by: "auto", decision: d }), asked]) : Promise.race([asked, autos.later(humanSeat, u.choices, turn).then((action): HumanReply => ({ action, by: "auto", decision: d, at: clock.now() }))]);
        decision = d;
        choices = u.choices;
      }
      if (u.choices !== null) {
        postedAt = clock.now();
        pausedAtPost = pausedMs();
        capAt = postedAt + u.states.length * MOVE_MS + SHOWN_SLACK_MS;
      }
      io.post({ type: "update", ...u, ...(u.choices !== null && autoNow !== null ? { auto: autoNow } : {}) });
      if (u.over) return;
      if (step.wait === "win" && pacer.pacing.win) {
        // 結果の窓（和了・流局のたび。オンラインと同じ窓：GAME_FRIEND_FLOW §8 第4版）。局を終える窓は OK まで、局が続く和了と
        // 同時のロンの 1 人目は演出 ＋ pacing.win。同時のロンの 1 人目：次に送る所がすぐ次の 1 行で、それも窓（table-loop.ts と同じ見分け方）
        const line = resultLine(u.events)!;
        const at = winAt(u.events);
        const next = plan[i + 1];
        const w = soloWindowOf(line, line.type === "hora" && next?.to === step.to + 1 && next.wait === "win", { gapMs: pacer.pacing.win, anim: pacer.pacing.anim });
        // 演出フェーズ（発声の演出。長さは @mj/table-model の表）の後で窓を開ける：OK を待つ時間・めくり直しは、この後から
        await waitPhase(w.phaseMs, clock, io.alive);
        if (!io.alive()) return;
        await waitSoloWindow(at, w, io.winOk?.(at) ?? new Promise(() => {}), clock, io.post, io.alive);
        if (!io.alive()) return;
        // 窓の間は数えない：次の選択肢は窓の後から
        if (u.choices !== null) capAt = clock.now() + SHOWN_SLACK_MS;
      }
      pacer.sent(step.wait, u.events);
    }
    const at = s.decision_number();
    const where = position(s);
    // 持ち時間の時計は、相手の推論と並べて動かす（推論の後から数え始めると、時計の出だしの遅れで相手に判断があったことが分かる）
    let start: number | null = null;
    const r0 = reserveNow();
    let clocked = human !== null && timed && autoNow === null ? withClock(human, () => start, (t) => (start = t)) : null;
    const bots = await chooseAll(s, opponent, clock, (seat, action, ms) => io.record?.({ type: "decision", decision: at, ...where, seat, by: "ai", action, infer_ms: round1(ms) }));
    if (!io.alive()) return;
    if (human === null) {
      // 全抜きの途中：人の選択肢は送らず、エンジンの予定の次の 1 枚を人の行動として渡す
      const next = s.nuki_next();
      if (next !== undefined) io.record?.({ type: "decision", decision: at, ...where, seat: humanSeat, by: "nuki", action: next });
      s.act(JSON.stringify(next === undefined ? bots : [...bots, [humanSeat, next]]));
      continue;
    }
    if (autoNow !== null) {
      // 切り替えで答えた：持ち時間を使わず、残りも送らない
      const action = autoNow;
      autoNow = null;
      await human;
      if (!io.alive()) return;
      const kept = timed ? (JSON.parse(s.clock(0)!) as ClockJson) : null;
      s.act(JSON.stringify([...bots, [humanSeat, action]]));
      record({ reply: { action, by: "auto" }, timedOut: false }, action, kept, r0, clock.now(), where, at);
      byHuman = true;
      continue;
    }
    // 人の答え（持ち時間があれば、時計を進めながら待つ。拒んだ後も、時間は戻さずに続ける）
    for (;;) {
      const h = human;
      const got = timed ? await (clocked ?? withClock(h, () => start, (t) => (start = t))) : { reply: asReply(await h), timedOut: false };
      clocked = null;
      autos.settle(humanSeat);
      if (!io.alive()) return;
      const now = clock.now();
      const elapsed = start === null ? 0 : Math.max(0, (got.reply?.at ?? now) - start);
      const action = got.timedOut ? s.timeout_action()! : got.reply!.action;
      // 遅れて届いた行動（前の判断の番号）は拒む：次の判断に当たらない（GAME_UI §9.16-6）
      if (!got.timedOut && got.reply!.decision !== undefined && got.reply!.decision !== decision) {
        human = io.human();
        io.post({ type: "rejected", action, message: `decision ${got.reply!.decision} is over (now ${decision})` });
        continue;
      }
      try {
        // 選択肢にない行動は、時間を引かずに拒む（エンジンも拒むが、引いた後では戻せない）
        if (!choices.includes(action)) throw new Error(`${action} is not a choice now`);
        const spent = timed ? (JSON.parse(s.spend(elapsed)!) as ClockJson) : null;
        s.act(JSON.stringify([...bots, [humanSeat, action]]));
        record(got, action, spent, r0, now, where, at);
        if (spent) {
          const g = gate();
          if (g) await g;
          io.post({ type: "clock", decision: null, move: null, reserve: spent.reserve, timed_out: false });
        }
        break;
      } catch (e) {
        // 人の行動を拒んだ：何も変わっていないので、同じ選択肢のまま待ち直す（時間は戻さない）
        human = io.human();
        io.post({ type: "rejected", action, message: String(e) });
      }
    }
    byHuman = true;
  }

  function round1(x: number): number {
    return Math.round(x * 10) / 10;
  }

  function record(got: { reply: HumanReply | null; timedOut: boolean }, action: string, c: ClockJson | null, r0: number | undefined, now: number, where: { kyoku_idx: number | null; event_idx: number | null }, at: number): void {
    if (!io.record) return;
    const per = timed ? Math.round((JSON.parse(s.time()!) as { per_action: number }).per_action * 10) : 0;
    io.record({
      type: "decision",
      // 記録の判断の番号は全部の席を通した番号（画面に渡す decision は人の分だけ）
      decision: at,
      ...where,
      seat: humanSeat,
      by: got.timedOut ? "human" : (got.reply!.by ?? "human"),
      action,
      scene: choices.includes("pass") ? "call" : "turn",
      screen_ms: got.timedOut ? null : (got.reply!.screen_ms ?? null),
      side_ms: round1((got.reply?.at ?? now) - postedAt),
      used: c ? (per - c.move + (r0! - c.reserve)) / 10 : null,
      reserve_after: c ? c.reserve / 10 : null,
      timed_out: got.timedOut,
      mode_ms: got.timedOut ? null : (got.reply!.mode_ms ?? 0),
      pause_ms: round1(pausedMs() - pausedAtPost),
    });
  }

  /** 持ち時間：画面が描いた時（なければ上限）から数え、0.1 秒ごとに残りを送る。時間切れなら reply は null */
  async function withClock(human: Promise<string | HumanReply>, getStart: () => number | null, setStart: (t: number) => void): Promise<{ reply: HumanReply | null; timedOut: boolean }> {
    const answered = human.then(asReply);
    if (getStart() === null) {
      const shown = io.shown ? io.shown(decision) : new Promise<number>(() => {});
      const first = await Promise.race([answered.then((r) => ({ r })), shown.then((t) => ({ t })), clock.sleep(Math.max(0, capAt - clock.now())).then(() => ({ t: capAt }))]);
      if ("r" in first) {
        // 描く前に答えた（自動の設定など）：使った時間は 0
        setStart(first.r.at ?? clock.now());
        return { reply: first.r, timedOut: false };
      }
      setStart(Math.min(first.t, capAt));
    }
    const start = getStart()!;
    let last = -1;
    for (;;) {
      const used = clock.now() - start;
      const tenths = Math.floor(used / TICK_MS);
      const c = JSON.parse(s.clock(used)!) as ClockJson;
      const g = gate();
      if (g) await g;
      // タイマーが区切りより少し早く起きたときは、同じ残りを 2 回送らない（実時間の setTimeout は ms に丸める）
      if (tenths !== last || c.timed_out) io.post({ type: "clock", decision: c.decision, move: c.move, reserve: c.reserve, timed_out: c.timed_out });
      last = tenths;
      if (c.timed_out) {
        io.cancelHuman?.();
        return { reply: null, timedOut: true };
      }
      // 次の 0.1 秒の区切りまで（数えは 0.1 秒の切り捨てなので、区切りで見れば時間切れを逃さない）
      const into = (clock.now() - start) % TICK_MS;
      const tick = Symbol();
      const r = await Promise.race([answered, clock.sleep(Math.max(1, TICK_MS - into)).then(() => tick)]);
      if (r !== tick) return { reply: r as HumanReply, timedOut: false };
    }
  }
}
