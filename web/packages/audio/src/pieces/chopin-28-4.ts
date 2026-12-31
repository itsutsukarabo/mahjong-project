// ショパン：24 の前奏曲 作品 28 第 4 番 ホ短調（作曲 1838〜1839。パブリックドメイン）
// 打ち込みの元：初版（ドイツ）Leipzig: Breitkopf & Härtel, n.d.（ca.1839）、版番号 6088 の 7 頁（表紙「Vingt-quatre Préludes … Oeuvre 28」）。
// IMSLP #85374（https://imslp.org/wiki/Preludes,_Op.28_(Chopin,_Fr%C3%A9d%C3%A9ric)、Copyright：Public Domain）。
// 写したのは音の高さと長さだけ（強さ・テンポは自前で決めた。p〜mp。f の 17 小節も PIECE_VEL の上限まで）。弱起 ＋ 25 小節。
// 2027-01-01 に 1 小節ずつ写しと突き合わせた（五線と加線の位置から音の高さを読んだ）。読み方の決め：
// - 左手の「2 分音符の符尾に太い斜線 1 本（上に点 4 つ）」は 8 分音符 4 つの繰り返しの略記として、8 分の和音 4 つで打つ
// - 8→9 小節の G♯4 は同じ高さを結ぶ弧なのでタイ（9 小節の頭は打ち直さない）。20 小節の F♯4 も下の弧でタイ
// - 16 小節のターン（∾）は鳴らさない（装飾の弾き方は版に書いていない）。11・19 小節の前打音 B4 は 32 分ほど前に短く
// - 12 小節の D♮5・15 小節の E♮3・24 小節の B♮2 の ♮ は念のための記号（同じ小節・前の小節の別の高さの変化の後）
// - ペダル（17・18 小節の Ped.）は音の長さで表す。弱起は 0 小節（4 拍の小節の最後の 8 分）
import type { Piece, PieceNote } from "./index";

const NAME = /^([A-G])(#|b)?(-?\d)$/;
const STEP: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** 音の名前（"F#3"・"Eb4"。中央のド ＝ C4）を MIDI に */
export function midiOf(name: string): number {
  const m = NAME.exec(name);
  if (!m) throw new Error(`bad note name ${name}`);
  return 12 * (Number(m[3]) + 1) + STEP[m[1]!]! + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
}

/** 左手：[小節, [和音（下から）, 8 分の数][]]。8 分の和音を順に並べる（合わせて 8 つ） */
const LH_EIGHTHS: [number, [string, number][]][] = [
  [1, [["G3 B3 E4", 8]]],
  [2, [["F#3 A3 E4", 4], ["F#3 A3 Eb4", 4]]],
  [3, [["F3 A3 Eb4", 4], ["F3 A3 D4", 2], ["F3 G#3 D4", 2]]],
  [4, [["E3 G#3 D4", 4], ["E3 G3 D4", 2], ["E3 G3 C#4", 2]]],
  [5, [["E3 G3 C4", 4], ["E3 F#3 C4", 4]]],
  [6, [["E3 F#3 C4", 4], ["D#3 F#3 C4", 4]]],
  [7, [["D3 F#3 C4", 8]]],
  [8, [["D3 F3 C4", 4], ["D3 F3 B3", 4]]],
  [9, [["C3 E3 B3", 2], ["C3 E3 A3", 6]]],
  [10, [["B2 E3 A3", 2], ["B2 D#3 A3", 2], ["C3 E3 A3", 4]]],
  [11, [["B2 D#3 A3", 8]]],
  [13, [["G3 B3 E4", 8]]],
  [14, [["F#3 A3 E4", 4], ["F3 A3 Eb4", 4]]],
  [15, [["F3 Ab3 Eb4", 2], ["F3 Ab3 D4", 2], ["E3 G#3 D4", 4]]],
  [16, [["E3 G3 D4", 2], ["E3 G3 C#4", 2], ["C#3 E3 A#3", 2], ["C3 E3 A3", 2]]],
  [19, [["B2 E3 B3", 4], ["C3 E3 A3", 4]]],
  [20, [["B2 E3 B3", 4], ["B2 D#3 B3", 2], ["B2 D#3 A3", 2]]],
  [21, [["C3 G3", 4], ["C3 Bb3", 2], ["C3 E3 A3", 2]]],
  [22, [["B2 E3 A3", 2], ["B2 E3 G#3", 2], ["B2 E3 G3", 4]]],
];

/** 左手の 8 分の並びでない所と右手：[小節, 小節の中の拍, 長さ（拍）, 音（下から。空白で区切ると和音）, 右手か] */
const OTHER: [number, number, number, string, boolean][] = [
  // 左手
  [12, 0, 1, "B2 D#3 A3", false],
  [17, 0, 2, "B1 B2", false],
  [17, 0.5, 0.5, "A3 C4 F#4 A4", false],
  [17, 1, 0.5, "A3 C4 F#4 A4", false],
  [17, 1.5, 0.5, "A3 C4 F#4 A4", false],
  [17, 2, 0.5, "G3 B3 D#4 F#4", false],
  [17, 2.5, 0.5, "G3 B3 E4", false],
  [17, 3, 0.5, "G3 B3 E4", false],
  [17, 3.5, 0.5, "G3 B3 E4", false],
  [18, 0, 0.5, "A3 C4 E4", false],
  [18, 0.5, 0.5, "A3 C4 E4", false],
  [18, 1, 1, "A2", false],
  [18, 1.5, 0.5, "F#3 C4", false],
  [18, 2, 0.5, "B2 E3 B3", false],
  [18, 2.5, 0.5, "B2 E3 B3", false],
  [18, 3, 0.5, "C3 E3 A3", false],
  [18, 3.5, 0.5, "C3 E3 A3", false],
  [23, 0, 2, "Bb2 C3 G3", false],
  [24, 0, 2, "B1 B2 E3 F#3 B3", false],
  [24, 2, 2, "B1 F#2 B2 D#3 F#3 B3", false],
  [25, 0, 4, "E1 E2 E3 G3 B3", false],
  // 右手
  [0, 3.5, 0.5, "B4", true],
  [1, 0, 3, "B4", true],
  [1, 3, 1, "C5", true],
  [2, 0, 3, "B4", true],
  [2, 3, 1, "C5", true],
  [3, 0, 3, "B4", true],
  [3, 3, 1, "C5", true],
  [4, 0, 3, "B4", true],
  [4, 3, 1, "Bb4", true],
  [5, 0, 3, "A4", true],
  [5, 3, 1, "B4", true],
  [6, 0, 3, "A4", true],
  [6, 3, 1, "B4", true],
  [7, 0, 3, "A4", true],
  [7, 3, 0.75, "B4", true],
  [7, 3.75, 0.25, "A4", true],
  [8, 0, 3, "A4", true],
  [8, 3, 2, "G#4", true],
  [9, 1, 0.5, "A4", true],
  [9, 1.5, 0.5, "B4", true],
  [9, 2, 0.5, "D5", true],
  [9, 2.5, 0.5, "C5", true],
  [9, 3, 0.5, "E4", true],
  [9, 3.5, 0.5, "A4", true],
  [10, 0, 3, "F#4", true],
  [10, 3, 1, "A4", true],
  [11, 0, 3, "F#4", true],
  [11, 2.875, 0.125, "B4", true],
  [11, 3, 1, "A4", true],
  [12, 0, 0.5, "G4", true],
  [12, 0.5, 0.5, "F#4", true],
  [12, 1, 0.5, "C4", true],
  [12, 1.5, 0.5, "B3", true],
  [12, 2, 0.5, "D#4", true],
  [12, 2.5, 0.5, "F#4", true],
  [12, 3, 1 / 3, "D5", true],
  [12, 3 + 1 / 3, 1 / 3, "C5", true],
  [12, 3 + 2 / 3, 1 / 3, "B4", true],
  [13, 0, 3, "B4", true],
  [13, 3, 1, "C5", true],
  [14, 0, 3, "B4", true],
  [14, 3, 1, "C5", true],
  [15, 0, 3, "B4", true],
  [15, 3, 1, "C5", true],
  [16, 0, 0.75, "B4", true],
  [16, 0.75, 0.25, "A#4", true],
  [16, 1, 1, "A#4", true],
  [16, 2, 1, "G5", true],
  [16, 3, 0.75, "F#5", true],
  [16, 3.75, 0.25, "E5", true],
  [17, 0, 0.5, "E5", true],
  [17, 0.5, 0.5, "D#5", true],
  [17, 1, 0.5, "C6", true],
  [17, 1.5, 0.5, "D#5", true],
  [17, 2, 0.5, "D#5", true],
  [17, 2.5, 0.5, "E5", true],
  [17, 3, 0.5, "G5", true],
  [17, 3.5, 0.5, "B4", true],
  [18, 0, 0.5, "D5", true],
  [18, 0.5, 0.5, "C5", true],
  [18, 1, 1 / 3, "E5", true],
  [18, 1 + 1 / 3, 1 / 3, "E4", true],
  [18, 1 + 2 / 3, 1 / 3, "A4", true],
  [18, 2, 1.5, "F#4", true],
  [18, 3.5, 0.5, "A4", true],
  [19, 0, 3, "F#4", true],
  [19, 2.875, 0.125, "B4", true],
  [19, 3, 1, "A4", true],
  [20, 0, 3.75, "F#4", true],
  [20, 3.75, 0.25, "E4", true],
  [21, 0, 3, "E4", true],
  [21, 3, 1, "F#4", true],
  [22, 0, 3, "E4", true],
  [22, 3, 1, "F#4", true],
  [23, 0, 2, "E4", true],
  [24, 0, 2, "E4", true],
  [24, 2, 2, "D#4", true],
  [25, 0, 4, "E4", true],
];

/** 強さ（自前。p〜mp、16・17 小節の stretto と f だけ少し上げ、終わりの pp で下げる）：[小節, 右手, 左手] */
function velOf(bar: number, rh: boolean): number {
  const [m, a] = bar >= 16 && bar <= 17 ? [0.46, 0.32] : bar >= 23 ? [0.26, 0.2] : bar >= 19 ? [0.32, 0.22] : [0.38, 0.24];
  return rh ? m : a;
}

const FIRST_BAR = 0;
function build(): PieceNote[] {
  const out: PieceNote[] = [];
  const at = (bar: number, beat: number) => (bar - FIRST_BAR) * 4 + beat;
  for (const [bar, groups] of LH_EIGHTHS) {
    let k = 0;
    for (const [chord, n] of groups) {
      for (let i = 0; i < n; i++, k++) for (const p of chord.split(" ")) out.push({ bar, pitch: midiOf(p), start: at(bar, k * 0.5), len: 0.5, vel: velOf(bar, false) });
    }
  }
  for (const [bar, beat, len, chord, rh] of OTHER) for (const p of chord.split(" ")) out.push({ bar, pitch: midiOf(p), start: at(bar, beat), len, vel: velOf(bar, rh) });
  return out.sort((x, y) => x.start - y.start || x.pitch - y.pitch);
}

export const CHOPIN_28_4: Piece = {
  id: "chopin-28-4",
  composer: "F. Chopin",
  title: "24 の前奏曲 作品 28 第 4 番 ホ短調",
  beatsPerBar: 4,
  firstBar: FIRST_BAR,
  // Largo（自前の値。4 分音符で 52。stretto の 16・17 小節で少し進め、フェルマータの 23・25 小節と終わりで遅く）
  tempo: [
    [0, 52],
    [16, 58],
    [18, 52],
    [21, 48],
    [23, 34],
    [24, 42],
    [25, 34],
  ],
  beats: 26 * 4,
  notes: build(),
};

/** テスト用：左手の 8 分の和音を小節ごとに数えた値（8 つずつ） */
export const CHOPIN_LH_EIGHTH_BARS = LH_EIGHTHS.map(([bar, g]) => [bar, g.reduce((s, [, n]) => s + n, 0)] as const);
