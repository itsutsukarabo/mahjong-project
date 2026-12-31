// 送る前の確かめ（GAME_UI §10.2.5・§10.2.11、オーナーの決定 2026-12-15）。mj-log の redact とは別に、送る中身がその席の席視点版かを
// ここでもう一度見て、違えば送らずに対局を止める（match.ts）。redact・席の取り違え・つなぎ方の間違いの、どれがあっても漏らさないため。
// ルールは書かない：見るのは「ほかの席の牌が伏せてあるか」「その席の選択肢か」「あってはいけない欄がないか」だけ
import type { GameUpdate } from "@mj/engine/game-protocol";

export class LeakError extends Error {}

/** どこにあっても、対局の途中で送ってはいけない欄（`wall` は牌山。ルールの `rules.wall` は枚数の設定なので game_start では見ない） */
const FORBIDDEN = new Set(["pile", "wall_salt", "game_seed", "salt", "seat_key", "member_key", "standin", "standins"]);
const HIDDEN = "?";

function scan(v: unknown, path: string): void {
  if (Array.isArray(v)) return v.forEach((x, i) => scan(x, `${path}[${i}]`));
  if (typeof v !== "object" || v === null) return;
  for (const [k, x] of Object.entries(v)) {
    if (FORBIDDEN.has(k)) throw new LeakError(`${path}.${k} must not be sent`);
    scan(x, `${path}.${k}`);
  }
}

const hidden = (tiles: unknown) => Array.isArray(tiles) && tiles.every((t) => t === HIDDEN);
/** 伏せていない牌が、どれも見せた手の中にある（同じ牌の数も） */
function within(tiles: string[], shown: string[]): boolean {
  const left = [...shown];
  return tiles.every((t) => t === HIDDEN || (left.includes(t) && left.splice(left.indexOf(t), 1).length === 1));
}
const open = (tiles: unknown) => Array.isArray(tiles) && tiles.every((t) => typeof t === "string" && t !== HIDDEN);

/**
 * 席 seat に送ってよい update か。違えば LeakError（理由に牌は書かない）。
 * choices：エンジンが言う、今のその席の選択肢（その席の判断がなければ null）。at：その席に次に送る行の番号
 */
export function checkUpdate(seat: number, u: GameUpdate, choices: string[] | null, at: number): void {
  if (u.from !== at) throw new LeakError(`update from ${u.from}, expected ${at}`);
  scan(u, "update");
  u.events.forEach((e, i) => {
    const where = `line ${at + i} (${String(e.type)})`;
    if (at + i === 0 && e.type !== "game_start") throw new LeakError(`${where}: the first line is not game_start`);
    if (e.type === "game_start") {
      if (e.visibility !== `seat:${seat}`) throw new LeakError(`${where}: visibility ${String(e.visibility)}, not seat:${seat}`);
    } else if ("wall" in e) throw new LeakError(`${where}: wall`);
    if (e.type === "kyoku_start") {
      if (!Array.isArray(e.tehais)) throw new LeakError(`${where}: no tehais`);
      (e.tehais as unknown[]).forEach((h, x) => {
        if (x === seat ? !open(h) : !hidden(h)) throw new LeakError(`${where}: the hand of seat ${x} is not as seat ${seat} sees it`);
      });
    }
    if (e.type === "tsumo" && (e.actor === seat) !== (e.pai !== HIDDEN)) throw new LeakError(`${where}: the draw of seat ${String(e.actor)} is not as seat ${seat} sees it`);
  });
  for (const st of u.states) {
    // 局の結果の後は、ルールで公開した手牌が見える（redact の ryukyoku_reveal・和了）
    if (st.result) continue;
    for (const x of st.seats) {
      if (x.seat === seat) continue;
      // フィーバーは和了の後も局が続く：和了した人の手は、見せた手（hora.hand）の分だけ見えてよい。その後のツモは伏せたまま
      const won = st.horas_in_kyoku?.filter((h) => h.actor === x.seat).at(-1);
      if (!(won ? within(x.hand, won.hand.tehai) : hidden(x.hand)) || (x.drawn != null && x.drawn !== HIDDEN)) throw new LeakError(`state: the hand of seat ${x.seat} is open`);
    }
  }
  if (u.choices !== null && JSON.stringify(u.choices) !== JSON.stringify(choices)) throw new LeakError(`the choices are not those of seat ${seat}`);
  // 「フィーバーリーチ」の候補の印は自分の手の情報：選択肢のある席にだけ、その選択肢の分だけ
  if (u.fever_reaches !== undefined && (u.choices === null || Object.keys(u.fever_reaches).some((a) => !u.choices!.includes(a)))) throw new LeakError(`the fever marks are not those of the choices of seat ${seat}`);
  if (u.choices === null && (u.decision !== null || u.nuki_all !== 0)) throw new LeakError("a decision number without choices");
  // 切り替えで答えた手は、その席の選択肢の 1 つだけ（GAME_PROTOCOL §5.6）
  if (u.auto !== undefined && (u.choices === null || !u.choices.includes(u.auto))) throw new LeakError(`the auto answer is not a choice of seat ${seat}`);
}
