// 自動の設定（GAME_UI §9.8）：受け取った人の選択肢から、聞かずに送る行動を選ぶ。DOM を使わない。
// 選ぶのは選択肢の中からだけ（合法かは決めない。原則1）。共通の部品（@mj/table-model の autoAction）は変えずに、対戦の画面の側に置く。

export interface GameAuto {
  autoWin: boolean;
  noCalls: boolean;
  autoDiscard: boolean;
  autoNuki: boolean;
}

/** その番の様子（画面が覚える） */
export interface TurnState {
  /** この update が、全抜きが途中で止まった所（nuki_stopped） */
  stopped: boolean;
  /** この番に全抜きが止まった（人が打牌するまで、自動北抜きは抜かずに聞く） */
  heldNuki: boolean;
}

const head = (a: string) => a.split(":")[0]!;
const CALLS = new Set(["pass", "pon", "chi", "daiminkan"]);

/**
 * 聞かずに送る行動（聞くなら null）。2 つ以上がオンのときの順：自動和了 → 自動北抜き → 鳴きなし → ツモ切り（§9.8）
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
