// 4 つの切り替え（自動和了・鳴きなし・ツモ切り・自動北抜き。GAME_UI §9.8、GAME_PROTOCOL §5.6）を、局を進める側が持つ
// （オーナー 2026-12-31。前は画面の側 apps/replay/src/game/auto.ts にあった）。値は画面が送り（GameRequest の auto・オンラインの auto）、
// 局を進める側（game-loop.ts の runGame・table-loop.ts の runTable）は、切り替えで答えが決まる判断を画面に聞かずに進める。
// 選ぶのは選択肢の中からだけ（合法かは決めない。原則1）。DOM を使わない。

export interface GameAuto {
  autoWin: boolean;
  noCalls: boolean;
  autoDiscard: boolean;
  autoNuki: boolean;
}

/** 4 つとも切った形（値が届く前の席） */
export const NO_AUTO: GameAuto = { autoWin: false, noCalls: false, autoDiscard: false, autoNuki: false };

/** その番の様子（局を進める側が、その席に送った update から覚える） */
export interface TurnState {
  /** この update が、全抜きが途中で止まった所（nuki_stopped） */
  stopped: boolean;
  /** この番に全抜きが止まった（人が打牌するまで、自動北抜きは抜かずに聞く） */
  heldNuki: boolean;
}

const head = (a: string) => a.split(":")[0]!;
const CALLS = new Set(["pass", "pon", "chi", "daiminkan"]);

/**
 * 聞かずに進める行動（聞くなら null）。2 つ以上がオンのときの順：自動和了 → 自動北抜き → 鳴きなし → ツモ切り（§9.8）
 * - 自動和了：ツモ・ロンがあれば和了る（全抜きが止まった所でも）
 * - 自動北抜き：抜きがあれば 1 枚ずつ。ツモった北が先（手牌の中の北の有無を見せない）。嶺上牌で引いた北も抜く。
 *   和了・九種九牌も選べるときは聞く。全抜きが止まった番は聞く
 * - 鳴きなし：ポン・チー・カン（大明槓）と見送りだけの応答は見送る（ロンがあれば聞く）
 * - ツモ切り：ツモった牌を切る打牌があれば切る（ツモ和了・ロンがあるときと、全抜きが止まった直後の 1 回は聞く）
 */
export function gameAuto(choices: readonly string[], s: GameAuto, t: TurnState = { stopped: false, heldNuki: false }): string | null {
  if (s.autoWin) {
    if (choices.includes("tsumo")) return "tsumo";
    if (choices.includes("ron")) return "ron";
  }
  const heads = new Set(choices.map(head));
  if (s.autoNuki && heads.has("kita") && !heads.has("tsumo") && !heads.has("kyushu") && !t.stopped && !t.heldNuki) {
    return choices.find((c) => head(c) === "kita" && c.endsWith(":tsumogiri")) ?? choices.find((c) => head(c) === "kita")!;
  }
  if (s.noCalls && heads.has("pass") && [...heads].every((h) => CALLS.has(h))) return "pass";
  if (s.autoDiscard && !heads.has("tsumo") && !heads.has("ron") && !t.stopped) {
    const d = choices.find((c) => c.startsWith("dahai:") && c.endsWith(":tsumogiri"));
    if (d) return d;
  }
  return null;
}

/** 届いた値を読む（4 つの真偽値だけ。ほかの形は null） */
export function readAuto(v: unknown): GameAuto | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(NO_AUTO) as (keyof GameAuto)[];
  if (Object.keys(o).length !== keys.length || keys.some((k) => typeof o[k] !== "boolean")) return null;
  return { autoWin: o.autoWin as boolean, noCalls: o.noCalls as boolean, autoDiscard: o.autoDiscard as boolean, autoNuki: o.autoNuki as boolean };
}

interface Later {
  choices: readonly string[];
  turn: TurnState;
  done: (action: string) => void;
}

/**
 * 席ごとの切り替えと、その番の様子。局を進める側が 1 つの対局に 1 つ持つ。
 * 選択肢を送った後に切り替えが変わり、その判断の答えが決まったら、待っている判断を解く（`later`）
 */
export class SeatAutos {
  private readonly on = new Map<number, GameAuto>();
  private readonly held = new Map<number, boolean>();
  private readonly waiting = new Map<number, Later>();

  get(seat: number): GameAuto {
    return this.on.get(seat) ?? NO_AUTO;
  }

  /** 画面から値が届いた。その席が判断を待っていて、新しい値で答えが決まれば、その答えで解く */
  set(seat: number, a: GameAuto): void {
    this.on.set(seat, a);
    const w = this.waiting.get(seat);
    if (!w) return;
    const action = gameAuto(w.choices, a, w.turn);
    if (action === null) return;
    this.waiting.delete(seat);
    w.done(action);
  }

  /** その席に送る update を見て、その番の様子を返す（画面の前の作りと同じ：人が打牌するか局が終われば解き、全抜きが止まれば覚える） */
  seen(seat: number, u: { events: readonly Record<string, unknown>[]; nuki_stopped: boolean }): TurnState {
    if (u.events.some((e) => (e.type === "dahai" && e.actor === seat) || e.type === "kyoku_end")) this.held.set(seat, false);
    if (u.nuki_stopped) this.held.set(seat, true);
    return { stopped: u.nuki_stopped, heldNuki: this.held.get(seat) ?? false };
  }

  /** 今の値で、聞かずに進める行動（聞くなら null） */
  decide(seat: number, choices: readonly string[], turn: TurnState): string | null {
    return gameAuto(choices, this.get(seat), turn);
  }

  /** 選択肢を送った判断：切り替えが変わって答えが決まった時に解ける（決まらなければ解けない）。答えが届いたら `settle` で外す */
  later(seat: number, choices: readonly string[], turn: TurnState): Promise<string> {
    return new Promise((done) => this.waiting.set(seat, { choices, turn, done }));
  }

  /** その席の待っている判断を外す（答えが届いた・時間切れ・対局が終わった） */
  settle(seat: number): void {
    this.waiting.delete(seat);
  }
}
