// 対局を進める輪（GAME_PROTOCOL §5.1）。Worker（game-worker.ts）が動かす。時計・乱数・画面とのやり取りを外から渡すので、
// 偽の時計で試せる（tests/game-loop.test.ts）。ルールは書かない（原則1）：どこで切って送るかもエンジンの send_plan が決める。
import type { GameMessage, GameUpdate } from "./game-protocol";
import type { Observation, Opponent } from "./opponent";
import type { Pacer, WaitKind } from "./pacing";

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
}

export interface LoopIo {
  post(m: GameMessage): void;
  /** 人の行動を 1 つ待つ（選択肢を送る前に呼ぶ：返事が相手の推論より早く来ても落とさない） */
  human(): Promise<string>;
  /** 半荘の局の間：画面の「次の局へ」を待つ（結果を送る前に呼ぶ） */
  nextKyoku(): Promise<void>;
  /** この対局がまだ今の対局か（新しい対局が始まったら false） */
  alive(): boolean;
}

type Pair = [number, string];

/** 相手の判断を全部もらう */
export async function chooseAll(s: Engine, opponent: (seat: number) => Opponent): Promise<Pair[]> {
  const out: Pair[] = [];
  for (const [seat, choices] of JSON.parse(s.opponents()) as [number, string[]][]) {
    out.push([seat, await opponent(seat).choose({ seat, choices, observation: () => JSON.parse(s.observation(seat)) as Observation, random: () => s.sample_unit(seat) })]);
  }
  return out;
}

export async function runGame(s: Engine, opponent: (seat: number) => Opponent, humanSeat: number, pacer: Pacer, io: LoopIo): Promise<void> {
  let sent = 0;
  let byHuman = false;
  for (;;) {
    let human: Promise<string> | null = null;
    for (const step of JSON.parse(s.send_plan(sent)) as { to: number; wait: WaitKind | null }[]) {
      await pacer.wait(byHuman);
      byHuman = false;
      if (!io.alive()) return;
      const u = JSON.parse(s.update(sent, step.to)) as GameUpdate;
      sent = step.to;
      if (u.choices !== null) human = io.human();
      // 局が終わった（半荘の局の間）：画面がその局の結果を見せ終えて「次の局へ」を送るまで、次の局の相手を打たせない
      const next = !u.over && u.events.some((e) => e.type === "kyoku_end") ? io.nextKyoku() : null;
      io.post({ type: "update", ...u });
      if (u.over) return;
      if (next) {
        await next;
        if (!io.alive()) return;
      }
      pacer.sent(step.wait);
    }
    const bots = await chooseAll(s, opponent);
    if (!io.alive()) return;
    if (human === null) {
      // 全抜きの途中：人の選択肢は送らず、エンジンの予定の次の 1 枚を人の行動として渡す
      const next = s.nuki_next();
      s.act(JSON.stringify(next === undefined ? bots : [...bots, [humanSeat, next]]));
      continue;
    }
    for (;;) {
      const a: string = await human;
      if (!io.alive()) return;
      try {
        s.act(JSON.stringify([...bots, [humanSeat, a]]));
        break;
      } catch (e) {
        // 人の行動を拒んだ：何も変わっていないので、同じ選択肢のまま待ち直す
        human = io.human();
        io.post({ type: "rejected", action: a, message: String(e) });
      }
    }
    byHuman = true;
  }
}
