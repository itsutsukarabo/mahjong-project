// 人の席ごとの ping と平均の秒数（オーナー 2026-12-31 の列の 4、⑦）。考えた時間の記録（mj-timing。GAME_PROTOCOL §5.3）だけから数える。
// - ping：配牌を配った時（kyoku_start を送った時）に、局を進める側とその人の画面との往復（友人戦だけ。1 人の対局は測らない）
// - screen_ms：画面で選択肢を描いてから、その人が打牌などを決めるまで（画面で測って答えと一緒に送る。記録の screen_ms）
// - side_ms：局を進める側がツモの情報（その人の手番の選択肢）を送ってから、その人の次の手が届くまで（局を進める側で測る。記録の side_ms の手番の分）
// 見せる範囲（オーナー 2026-12-31）：オーナーは全部の人の値（サーバーの /status と記録）。プレイヤーは自分の値と、全部のプレイヤーの平均だけ（paceView）。
// 人が考えた時間が漏れないように、ほかの人一人ずつの値はプレイヤーに渡さない。DOM を使わない
import type { TimingLine } from "./game-protocol";

/** 席 1 つの値（数えた数が 0 の値は null） */
export interface SeatPace {
  seat: number;
  /** ping の平均（ms）と回数 */
  ping_ms: number | null;
  pings: number;
  /** 画面で測った、選択肢を描いてから決めるまでの平均（ms）と数 */
  screen_ms: number | null;
  screens: number;
  /** 局を進める側で測った、手番の選択肢を送ってから答えが届くまでの平均（ms）と数 */
  side_ms: number | null;
  sides: number;
}

/** 全部のプレイヤーの平均（席ごとの平均を、値のある席で平均する。どの人も同じ重さ） */
export interface PaceAll {
  ping_ms: number | null;
  screen_ms: number | null;
  side_ms: number | null;
}

/** プレイヤーに見せてよい形：自分の値と、全部のプレイヤーの平均だけ */
export interface PaceView {
  mine: SeatPace | null;
  all: PaceAll;
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const mean = (xs: number[]): number | null => (xs.length ? round1(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

/** 人が自分で決めた判断か（自動の設定・全抜きの続き・代わりの打ち手・AI・時間切れは入れない） */
const ownChoice = (l: Extract<TimingLine, { type: "decision" }>) => l.by === "human" && l.timed_out !== true;

/**
 * 記録から、人の席ごとの値。席は記録の始めの human_seats（1 人の対局は human_seat）。ping のない記録（1 人の対局）は ping_ms が null。
 * side_ms は手番の判断（scene が turn。古い記録で scene がなければ、見送りのない判断）だけ
 */
export function paceOf(lines: readonly TimingLine[]): SeatPace[] {
  const start = lines.find((l) => l.type === "timing_start");
  const seats = !start ? [] : "human_seats" in start ? start.human_seats : [start.human_seat];
  return seats.map((seat) => {
    const pings: number[] = [];
    const screens: number[] = [];
    const sides: number[] = [];
    for (const l of lines) {
      if (l.type === "ping" && l.seat === seat) pings.push(l.ms);
      if (l.type !== "decision" || l.seat !== seat || !ownChoice(l)) continue;
      if (typeof l.screen_ms === "number") screens.push(l.screen_ms);
      const turn = l.scene === undefined ? !l.action.startsWith("pass") && l.action !== "ron" && !/^(pon|chi|daiminkan)/.test(l.action) : l.scene === "turn";
      if (turn && typeof l.side_ms === "number") sides.push(l.side_ms);
    }
    return { seat, ping_ms: mean(pings), pings: pings.length, screen_ms: mean(screens), screens: screens.length, side_ms: mean(sides), sides: sides.length };
  });
}

/** 全部のプレイヤーの平均（値のある席だけで、席ごとの平均を平均する） */
export function paceAll(p: readonly SeatPace[]): PaceAll {
  const of = (k: "ping_ms" | "screen_ms" | "side_ms") => mean(p.flatMap((x) => (x[k] === null ? [] : [x[k]!])));
  return { ping_ms: of("ping_ms"), screen_ms: of("screen_ms"), side_ms: of("side_ms") };
}

/** 席 viewer のプレイヤーに見せる形：自分の値（座っていなければ null）と全部の平均だけ。ほかの人一人ずつの値は入れない */
export function paceView(p: readonly SeatPace[], viewer: number): PaceView {
  return { mine: p.find((x) => x.seat === viewer) ?? null, all: paceAll(p) };
}
