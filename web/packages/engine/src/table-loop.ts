// 人の席が複数ある対局を進める輪（オンライン対戦、GAME_PROTOCOL §5.6）。サーバー（web/apps/game-server）が動かす。
// 1 人の対局の輪（game-loop.ts の runGame）とは別の関数で、そちらは変えていない。時計・乱数・送り口は外から渡す（tests/table-loop.test.ts は偽の時計）。
// ルールは書かない（原則1）：切る所はエンジンの send_plan、選択肢・時間切れの行動もエンジン。
// どの席にも守ること：
// - 送るのは TableSession.update(席, …) の中身（その席の席視点版）だけ。ほかの人の席に判断があることは、どの中身にも出ない
// - 切る所と待ち（Pacer）は卓に 1 つで、だれの行動でも同じ。待ちは送った時刻から測り、人が考える時間に重ねる
// - 残る差（オーナーの決定 2026-12-15）：人が待ちより長く考えると次が遅れ、「だれかが考えている」ことは分かる。だれか・何を選べるかは分からない
import { SeatAutos, type TurnState } from "./auto";
import { asHuman, chooseAll, MOVE_MS, SHOWN_SLACK_MS } from "./game-loop";
import type { GameMessage, GameUpdate, HumanReply, TimingLine } from "./game-protocol";
import type { Opponent } from "./policy";
import { type Clock, type Pacer, realClock, type WaitKind } from "./pacing";
import { type WindowWaits, type WinAt, resultLine, waitPhase, waitWindow, windowOf, winAt } from "./win-wait";

/** 使うエンジンの口（mj-wasm の TableSession） */
export interface TableEngine {
  send_plan(from: number): string;
  update(seat: number, from: number, to?: number): string;
  humans(): string;
  opponents(): string;
  observation(seat: number): string;
  sample_unit(seat: number): number;
  rulebot(seat: number): string;
  act(actions: string): void;
  nuki(seat: number, tiles?: string): string;
  nuki_next(seat: number): string | undefined;
  time(): string | undefined;
  clock(seat: number, elapsed_ms: number): string | undefined;
  spend(seat: number, elapsed_ms: number): string | undefined;
  timeout_action(seat: number): string | undefined;
  decision_number(): number;
  position(): string;
  is_over(): boolean;
}

/** 人の席の答え：行動・まとめて抜く（GAME_PROTOCOL §3 の nuki）・代わりの打ち手（切れた席。RuleBot が打つ） */
export type TableReply = HumanReply | (Omit<HumanReply, "action"> & { nuki: "all" | string[] }) | { standin: true };

export interface TableIo {
  /** 席 seat の人にだけ送る */
  post(seat: number, m: GameMessage): void;
  /** 席 seat の、判断 decision（`update.decision`）の答えを 1 つ待つ（選択肢を送る前に呼ぶ。拒んだ後も同じ番号で呼び直す） */
  human(seat: number, decision: number): Promise<TableReply>;
  /**
   * 時間切れ：待っていた答えを捨てる（この後に届いた行動は拒む）。{ standin } を返せば、この判断から代わりの打ち手（切れたまま時間が過ぎた席）。
   * 返さなければ、時間切れの行動（エンジンの timeout_action）
   */
  cancelHuman(seat: number): { standin: true } | void;
  /** 席 seat の画面がその判断の選択肢を描いた時刻（clock の時刻） */
  shown?(seat: number, decision: number): Promise<number>;
  /**
   * 結果の窓（和了・流局のたび。GAME_PROTOCOL §5.9、友人戦の F2）が開く：ok なら、人の席の全員が OK を押した時に解ける約束を返す
   * （窓の残りを送る前に呼ぶ）。OK のない窓は呼ぶだけ（返す約束は使わない）
   */
  windowOpen?(at: WinAt, ok: boolean): Promise<void>;
  /** 結果の窓が閉じた。pressed が false なら、OK のある窓で余りまで待っても全員がそろわなかった（届かなかった人を代わりの打ち手にする） */
  windowClosed?(at: WinAt, pressed: boolean): void;
  /** 窓の長さ（テストで短くする。既定は WINDOW_WAITS：③-3 と ③-4 の決まり） */
  waits?: WindowWaits;
  alive(): boolean;
  /** 考えた時間の記録（サーバーの中だけ。対局の途中でだれにも送らない） */
  record?(line: TimingLine | StandinLine): void;
  /** AI の席の判断が全部済んだ（サーバーの中の記録だけ。だれにも送らない） */
  aiDone?(x: AiDone): void;
  /**
   * 席ごとの 4 つの切り替え（GAME_PROTOCOL §5.6）。切り替えで答えが決まる判断は、人に聞かずにその答えで進める（持ち時間を使わない）。
   * 省けば全部切った形
   */
  autos?: SeatAutos;
}

/**
 * AI の席の判断 1 回が、待ちに収まったか。待ちを超えると次の送りが遅れ、人は「AI に判断があった」と推し量れる（GAME_UI §10.2.19）。
 * scene：turn ＝ AI の番、call ＝ ほかの人の牌への判断（見送りがある）
 */
export interface AiDone {
  seats: number[];
  scene: "turn" | "call";
  /** 判断にかかった時間（席が 2 つならその合計） */
  ms: number;
  /** 待ちを超えた長さ（収まれば 0） */
  over_ms: number;
}

/** 代わりの打ち手が打った判断 */
export interface StandinLine {
  type: "decision";
  decision: number;
  kyoku_idx: number | null;
  event_idx: number | null;
  seat: number;
  by: "standin";
  action: string;
}

interface ClockJson {
  decision: number;
  move: number;
  reserve: number;
  timed_out: boolean;
}

/** 人に聞いている判断 1 つ */
interface Asked {
  seat: number;
  choices: string[];
  decision: number;
  answer: Promise<TableReply>;
  postedAt: number;
  capAt: number;
  /** 切り替えが、選択肢を送った時に決めた答え（聞かずに進める。持ち時間を使わない） */
  auto: string | null;
}

const TICK_MS = 100;
/** 自分の手番の行動で切れる行：ほかの人への待ちを置く前に、打った本人にはすぐ見せる */
const OWN_TURN = new Set(["dahai", "kita", "ankan", "kakan"]);
const round1 = (x: number) => Math.round(x * 10) / 10;
/** 人の判断の場面（記録の scene）：見送りがあればほかの人の牌への判断 */
const sceneOf = (choices: readonly string[]): "turn" | "call" => (choices.includes("pass") ? "call" : "turn");

export async function runTable(s: TableEngine, seats: number[], opponent: (seat: number) => Opponent, pacer: Pacer, io: TableIo, clock: Clock = realClock): Promise<void> {
  const time = s.time();
  const perAction = time === undefined ? 0 : Math.round((JSON.parse(time) as { per_action: number }).per_action * 10);
  /** 席ごとの、次に送る行 */
  const cursor = new Map(seats.map((x) => [x, 0]));
  let sent = 0;
  let byHuman = false;
  const autos = io.autos ?? new SeatAutos();
  /** 席ごとの、最後に送った update の番の様子（切り替えが見る） */
  const turns = new Map<number, TurnState>();

  const send = (seat: number, to: number): GameUpdate => {
    const u = JSON.parse(s.update(seat, cursor.get(seat)!, to)) as GameUpdate;
    cursor.set(seat, to);
    turns.set(seat, autos.seen(seat, u));
    return u;
  };
  /**
   * 人の判断の答え：切り替えで決まれば、その答え（ほかの人への送り方・時刻は、人がすぐ答えた時と同じ：待ちは Pacer が置く）。
   * 決まらなければ人の答えか、選択肢を送った後に切り替えが変わって決まった答えの早い方
   */
  const ask = (seat: number, decision: number, choices: string[], auto: string | null): Promise<TableReply> => {
    const asked = io.human(seat, decision);
    if (auto !== null) return Promise.race([Promise.resolve<TableReply>({ action: auto, by: "auto", decision }), asked]);
    const later = autos.later(seat, choices, turns.get(seat)!).then((action): TableReply => ({ action, by: "auto", decision, at: clock.now() }));
    return Promise.race([asked, later]);
  };

  if (time !== undefined) {
    const reserve = Math.round((JSON.parse(time) as { reserve: number }).reserve * 10);
    for (const x of seats) io.post(x, { type: "clock", decision: null, move: null, reserve, timed_out: false });
  }

  for (;;) {
    const asked = new Map<number, Asked>();
    const plan = JSON.parse(s.send_plan(sent)) as { to: number; wait: WaitKind | null }[];
    for (const [i, step] of plan.entries()) {
      await pacer.wait(byHuman);
      byHuman = false;
      if (!io.alive()) return;
      // 全部の席の中身を先に作ってから、続けて送る（席の順で送る時刻に差を付けない）
      const out = seats.filter((x) => cursor.get(x)! < step.to).map((seat) => ({ seat, u: send(seat, step.to) }));
      sent = step.to;
      const over = out.some((o) => o.u.over);
      const now = clock.now();
      const decided = new Map<number, string>();
      for (const { seat, u } of out) {
        if (u.choices === null) continue;
        const auto = autos.decide(seat, u.choices, turns.get(seat)!);
        if (auto !== null) decided.set(seat, auto);
        asked.set(seat, { seat, choices: u.choices, decision: u.decision!, answer: ask(seat, u.decision!, u.choices, auto), postedAt: now, capAt: now + u.states.length * MOVE_MS + SHOWN_SLACK_MS, auto });
      }
      // 切り替えで答えた判断も、選択肢はその席にだけ同じ形で送る（auto に答えの手。画面はボタンを出さず、答えを送らない）
      for (const { seat, u } of out) io.post(seat, { type: "update", ...u, ...(decided.has(seat) ? { auto: decided.get(seat)! } : {}) });
      if (over && !(step.wait === "win" && pacer.pacing.win)) return;
      if (step.wait === "win" && pacer.pacing.win && out.length) {
        // 結果の窓（和了・流局のたび）：残りは全部の席に同じものを送る（だれが・何人押したかは、輪にも来ない）。
        // 同時のロンの 1 人目：次に送る所がすぐ次の 1 行で、それも窓（和了）
        const line = resultLine(out[0]!.u.events)!;
        const at = winAt(out[0]!.u.events);
        const next = plan[i + 1];
        const w = windowOf(line, line.type === "hora" && next?.to === step.to + 1 && next.wait === "win", io.waits);
        // 演出フェーズ（発声の演出。長さは @mj/table-model の表）の後で窓を開ける：OK を待つ時間・めくり直しは、この後から
        await waitPhase(w.phaseMs, clock, io.alive);
        if (!io.alive()) return;
        const ok = io.windowOpen?.(at, w.ok) ?? new Promise<void>(() => {});
        const pressed = await waitWindow(at, w, w.ok ? ok : new Promise<void>(() => {}), clock, (m) => seats.forEach((x) => io.post(x, m)), io.alive);
        if (!io.alive()) return;
        io.windowClosed?.(at, pressed);
        // 窓の間は数えない
        for (const a of asked.values()) a.capAt = clock.now() + SHOWN_SLACK_MS;
        if (over) return;
      }
      pacer.sent(step.wait, out[0]?.u.events ?? []);
    }

    const at = s.decision_number();
    const p = JSON.parse(s.position()) as [number, number] | null;
    const where = { kyoku_idx: p?.[0] ?? null, event_idx: p?.[1] ?? null };
    const pending = (JSON.parse(s.humans()) as [number, string[]][]).map(([seat]) => seat);
    // 人の時計は AI の推論と並べて動かす（推論の後から数え始めると、出だしの遅れで AI に判断があったことが分かる）
    const answers = pending.map(async (seat): Promise<[number, string]> => {
      const a = asked.get(seat);
      if (a) return [seat, await answer(a, at, where)];
      // 全抜きの途中：選択肢は送っていない。エンジンの予定の次の 1 枚
      const action = s.nuki_next(seat);
      if (action === undefined) throw new Error(`seat ${seat} was not asked`);
      io.record?.({ type: "decision", decision: at, ...where, seat, by: "nuki", action });
      return [seat, action];
    });
    // 途中で止まったとき（AI が打てないなど）、待っている人の答えを見る者がいなくなる。失敗を宙に浮かせない
    for (const a of answers) a.catch(() => {});
    const ai = JSON.parse(s.opponents()) as [number, string[]][];
    const t0 = clock.now();
    // 推論の内わけ（run_ms・queue_ms）は、測れる打ち手（サーバーの推論の糸）だけ。infer_ms は今までどおり全部の時間（GAME_PROTOCOL §5.4）
    const bots = chooseAll(s, opponent, clock, (seat, action, ms, st) => io.record?.({ type: "decision", decision: at, ...where, seat, by: "ai", action, infer_ms: round1(ms), ...(st ? { run_ms: round1(st.run_ms), queue_ms: round1(st.queue_ms) } : {}) }));
    const chosen = await bots;
    if (ai.length) io.aiDone?.({ seats: ai.map(([x]) => x), scene: ai.some(([, c]) => c.includes("pass")) ? "call" : "turn", ms: clock.now() - t0, over_ms: Math.max(0, -(pacer.left() ?? 0)) });
    const acts = [...chosen, ...(await Promise.all(answers))];
    if (!io.alive()) return;
    s.act(JSON.stringify(acts));
    byHuman = pending.length > 0;
    // 全抜きの続きは、自分のツモの後の待ちを置かない（1 人の対局と同じ速さ）
    if (pending.some((x) => !asked.has(x))) pacer.sent(null);

    // 手番の行動は、打った本人にだけすぐ見せる（ほかの人には、前の行からの待ちの後に同時に）。中身は自分の行動だけ
    const first = (JSON.parse(s.send_plan(sent)) as { to: number }[])[0];
    for (const seat of pending) {
      if (!first || cursor.get(seat)! >= first.to) continue;
      const u = JSON.parse(s.update(seat, cursor.get(seat)!, first.to)) as GameUpdate;
      if (!OWN_TURN.has(String(u.events.at(-1)?.type)) || !u.events.every((e) => e.actor === seat)) continue;
      cursor.set(seat, first.to);
      turns.set(seat, autos.seen(seat, u));
      io.post(seat, { type: "update", ...u });
    }
  }

  /** 席 1 つの答え（拒んだら待ち直す。時間は戻さない） */
  async function answer(a: Asked, at: number, where: { kyoku_idx: number | null; event_idx: number | null }): Promise<string> {
    const { seat } = a;
    if (a.auto !== null) {
      // 切り替えで答えた：持ち時間を使わず、残りも送らない（届く物はその席にも、人がすぐ答えた時と同じ）
      const got = await a.answer;
      autos.settle(seat);
      if (!io.alive()) return "";
      if ("standin" in got || "nuki" in got || got.action !== a.auto) throw new Error(`seat ${seat}: the auto answer ${a.auto} was not taken`);
      const now = clock.now();
      const r = time === undefined ? null : (JSON.parse(s.clock(seat, 0)!) as ClockJson).reserve;
      io.record?.({ type: "decision", decision: at, ...where, seat, by: "auto", action: a.auto, scene: sceneOf(a.choices), screen_ms: null, side_ms: round1(now - a.postedAt), used: r === null ? null : 0, reserve_after: r === null ? null : r / 10, timed_out: false, mode_ms: 0 });
      return a.auto;
    }
    let start: number | null = null;
    const r0 = time === undefined ? 0 : (JSON.parse(s.clock(seat, 0)!) as ClockJson).reserve;
    for (;;) {
      const got = time === undefined ? await a.answer : await withClock(a, () => start, (t) => (start = t));
      autos.settle(seat);
      if (!io.alive()) return "";
      if (got !== null && "standin" in got) {
        const action = asHuman(s.rulebot(seat), a.choices);
        io.record?.({ type: "decision", decision: at, ...where, seat, by: "standin", action });
        return action;
      }
      const now = clock.now();
      const shown = got === null ? "" : "nuki" in got ? "nuki" : got.action;
      const reject = (message: string) => {
        a.answer = io.human(seat, a.decision);
        io.post(seat, { type: "rejected", action: shown, message });
      };
      if (got !== null && got.decision !== a.decision) {
        reject(`decision ${got.decision} is over (now ${a.decision})`);
        continue;
      }
      let action: string;
      if (got === null) action = s.timeout_action(seat)!;
      else if ("nuki" in got) {
        try {
          action = s.nuki(seat, got.nuki === "all" ? undefined : JSON.stringify(got.nuki));
        } catch (e) {
          reject(String(e));
          continue;
        }
      } else {
        action = got.action;
        if (!a.choices.includes(action)) {
          reject(`${action} is not a choice now`);
          continue;
        }
      }
      const elapsed = start === null ? 0 : Math.max(0, (got?.at ?? now) - start);
      const spent = time === undefined ? null : (JSON.parse(s.spend(seat, elapsed)!) as ClockJson);
      io.record?.({
        type: "decision",
        decision: at,
        ...where,
        seat,
        by: got?.by ?? "human",
        action,
        scene: sceneOf(a.choices),
        screen_ms: got?.screen_ms ?? null,
        side_ms: round1((got?.at ?? now) - a.postedAt),
        used: spent ? (perAction - spent.move + (r0 - spent.reserve)) / 10 : null,
        reserve_after: spent ? spent.reserve / 10 : null,
        timed_out: got === null,
        mode_ms: got === null ? null : (got.mode_ms ?? 0),
      });
      if (spent) io.post(seat, { type: "clock", decision: null, move: null, reserve: spent.reserve, timed_out: false });
      return action;
    }
  }

  /** 持ち時間（runGame の withClock と同じ決まり）：描いた時（なければ上限）から数え、0.1 秒ごとにその席だけへ残りを送る。時間切れなら null */
  async function withClock(a: Asked, getStart: () => number | null, setStart: (t: number) => void): Promise<TableReply | null> {
    const answered = a.answer;
    if (getStart() === null) {
      const shown = io.shown ? io.shown(a.seat, a.decision) : new Promise<number>(() => {});
      const first = await Promise.race([answered.then((r) => ({ r })), shown.then((t) => ({ t })), clock.sleep(Math.max(0, a.capAt - clock.now())).then(() => ({ t: a.capAt }))]);
      if ("r" in first) {
        setStart(("at" in first.r ? first.r.at : undefined) ?? clock.now());
        return first.r;
      }
      setStart(Math.min(first.t, a.capAt));
    }
    const start = getStart()!;
    /** 代わりの打ち手が引き受けた：そこまでに使った時間は、戻さない */
    const handOver = (r: TableReply): TableReply => {
      const spent = JSON.parse(s.spend(a.seat, clock.now() - start)!) as ClockJson;
      io.post(a.seat, { type: "clock", decision: null, move: null, reserve: spent.reserve, timed_out: false });
      return r;
    };
    let last = -1;
    for (;;) {
      const used = clock.now() - start;
      const tenths = Math.floor(used / TICK_MS);
      const c = JSON.parse(s.clock(a.seat, used)!) as ClockJson;
      if (tenths !== last || c.timed_out) io.post(a.seat, { type: "clock", decision: c.decision, move: c.move, reserve: c.reserve, timed_out: c.timed_out });
      last = tenths;
      if (c.timed_out) {
        const instead = io.cancelHuman(a.seat);
        return instead ? handOver(instead) : null;
      }
      const into = (clock.now() - start) % TICK_MS;
      const tick = Symbol();
      const r = await Promise.race([answered, clock.sleep(Math.max(1, TICK_MS - into)).then(() => tick)]);
      if (r !== tick) return "standin" in (r as TableReply) ? handOver(r as TableReply) : (r as TableReply);
      if (!io.alive()) return null;
    }
  }
}
