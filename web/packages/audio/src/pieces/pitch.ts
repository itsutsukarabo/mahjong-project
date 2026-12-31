// 曲の表の音の名前（"F#3"・"Eb4"・"B3"。中央のド ＝ C4）を MIDI の番号に。調号は持たないので、変化する音は毎回 # か b を書く
const NAME = /^([A-G])(#|b)?(-?\d)$/;
const STEP: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export function midiOf(name: string): number {
  const m = NAME.exec(name);
  if (!m) throw new Error(`bad note name ${name}`);
  return 12 * (Number(m[3]) + 1) + STEP[m[1]!]! + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
}
