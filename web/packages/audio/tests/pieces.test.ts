// BGM のピアノ曲（オーナー 2027-01-01、STREAM_UI §3.9）：曲のデータの形、繰り返しの時刻、鍵の読み方、設定の保存
import { describe, expect, it } from "vitest";
import { CHOPIN_LH_EIGHTH_BARS, midiOf } from "../src/pieces/chopin-28-4";
import { SAME_AS } from "../src/pieces/schumann-traumerei";
import { BGM_TRACKS, BGM_TRACK_NAMES, PIECES, PIECE_GAP_SEC, PIECE_VEL, type Piece, type PieceNote, PiecePlayer, availableTracks, bgmTrackOf, tempoAt } from "../src/pieces";
import { AudioSettings, DEFAULT_PREFS, type PrefsStorage, parsePatch } from "../src/settings";

const memory = (init: Record<string, string> = {}): PrefsStorage & { data: Record<string, string> } => {
  const data = { ...init };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v) };
};

/** 元の版の小節（pass 回目）が、データの何番目の小節か（form がなければ firstBar から順に） */
function slotOf(p: Piece, bar: number, pass: number): number {
  if (!p.form) return bar - (p.firstBar ?? 1);
  let k = 0;
  for (let i = 0; i < p.form.length; i++) if (p.form[i] === bar && ++k === pass) return i;
  return -1;
}

/** 曲のデータの決まり：ピアノの鍵盤の中（A0〜C8）、始まりの順、長さが正で曲の中、強さが p〜mp、4/4、テンポが小節の順 */
function problems(p: Piece): string[] {
  const out: string[] = [];
  if (p.beatsPerBar !== 4) out.push(`beatsPerBar ${p.beatsPerBar}`);
  if (p.tempo[0]?.[0] !== 0) out.push("tempo does not start at bar 0");
  p.tempo.forEach(([b, v], i) => {
    if (i > 0 && b <= p.tempo[i - 1]![0]) out.push(`tempo bar ${b} out of order`);
    if (!(v >= 20 && v <= 160)) out.push(`tempo ${v}`);
  });
  p.notes.forEach((n, i) => {
    const w = `note ${i} (beat ${n.start})`;
    if (!Number.isInteger(n.pitch) || n.pitch < 21 || n.pitch > 108) out.push(`${w}: pitch ${n.pitch}`);
    if (i > 0 && n.start < p.notes[i - 1]!.start) out.push(`${w}: before the previous note`);
    if (!(n.start >= 0 && n.len > 0 && n.start + n.len <= p.beats + 1e-9)) out.push(`${w}: start/len ${n.start}/${n.len} outside 0..${p.beats}`);
    if (!(n.vel >= PIECE_VEL.min && n.vel <= PIECE_VEL.max)) out.push(`${w}: vel ${n.vel}`);
    // 元の版の小節の番号：音はその小節の中で鳴り始める（打ち込みと写しを 1 小節ずつ突き合わせた印）
    // 繰り返しのある曲は form の中の、その回（pass）の小節
    const slot = slotOf(p, n.bar, n.pass ?? 1);
    if (!(Number.isInteger(n.bar) && slot >= 0 && n.start >= slot * p.beatsPerBar - 1e-9 && n.start < (slot + 1) * p.beatsPerBar - 1e-9)) out.push(`${w}: not in bar ${n.bar}${n.pass ? ` (pass ${n.pass})` : ""}`);
  });
  // 同じ高さの音が重ならない（同じ鍵を鳴らしている間に打ち直さない）
  const ends = new Map<number, number>();
  p.notes.forEach((n, i) => {
    if ((ends.get(n.pitch) ?? -1) > n.start + 1e-9) out.push(`note ${i} (beat ${n.start}): pitch ${n.pitch} overlaps the previous one`);
    ends.set(n.pitch, Math.max(ends.get(n.pitch) ?? -1, n.start + n.len));
  });
  if (p.notes.length === 0) out.push("no notes");
  return out;
}

/** 試しの曲：2 小節半（10 拍 → 3 小節）、60 → 最後の小節 40 */
const sample: Piece = {
  id: "bach-846",
  composer: "試し",
  title: "試し",
  beatsPerBar: 4,
  tempo: [
    [0, 60],
    [2, 40],
  ],
  beats: 10,
  notes: [
    { bar: 1, pitch: 60, start: 0, len: 1, vel: 0.3 },
    { bar: 1, pitch: 64, start: 3.5, len: 2, vel: 0.3 },
    { bar: 2, pitch: 67, start: 4, len: 4, vel: 0.4 },
    { bar: 3, pitch: 72, start: 9, len: 1, vel: 0.35 },
  ],
};

describe("BGM pieces", () => {
  it("the check of piece data finds broken notes (and passes the sample)", () => {
    expect(problems(sample)).toEqual([]);
    const bad: Piece = { ...sample, notes: [{ bar: 1, pitch: 10, start: 2, len: 0, vel: 0.9 }, { bar: 3, pitch: 60, start: 1, len: 20, vel: 0.3 }] };
    expect(problems(bad)).toEqual([
      "note 0 (beat 2): pitch 10",
      "note 0 (beat 2): start/len 2/0 outside 0..10",
      "note 0 (beat 2): vel 0.9",
      "note 1 (beat 1): before the previous note",
      "note 1 (beat 1): start/len 1/20 outside 0..10",
      "note 1 (beat 1): not in bar 3",
    ]);
  });

  it("every entered piece follows the rules (range, order, length, p-mp velocity, 4/4)", () => {
    for (const [k, p] of Object.entries(PIECES)) {
      expect(p!.id, k).toBe(k);
      expect(problems(p!), k).toEqual([]);
    }
  });

  it("bach-846 has the 35 bars of the BGA 1866 edition (no Schwencke bar), each bar's chord as in the copy", () => {
    const p = PIECES["bach-846"]!;
    // 元の版の小節の番号（1〜35）が全部あり、ほかの番号はない。1〜34 小節は 16 分音符 16 個ずつ（33・34 は保続の C2 と中の声を足す）
    const by = new Map<number, number[]>();
    for (const n of p.notes) by.set(n.bar, [...(by.get(n.bar) ?? []), n.pitch]);
    expect([...by.keys()].sort((x, y) => x - y)).toEqual(Array.from({ length: 35 }, (_, i) => i + 1));
    expect(p.beats).toBe(35 * 4);
    for (let b = 1; b <= 32; b++) expect(by.get(b)!.length, `bar ${b}`).toBe(16);
    // 写しと突き合わせた小節の和音（下から。半小節の 5 つの音）：1・5・22・23・32
    const chord = (b: number) => [...new Set(by.get(b)!)].sort((x, y) => x - y);
    expect(chord(1)).toEqual([60, 64, 67, 72, 76]);
    expect(chord(5)).toEqual([60, 64, 69, 76, 81]);
    expect(chord(22)).toEqual([42, 48, 57, 60, 63]);
    expect(chord(23)).toEqual([44, 53, 59, 60, 62]);
    expect(chord(32)).toEqual([36, 48, 55, 58, 64]);
    expect(chord(35)).toEqual([36, 48, 64, 67, 72]);
  });

  it("chopin-28-4 has the pickup and the 25 bars of the Breitkopf 6088 first edition, chords as in the copy", () => {
    const p = PIECES["chopin-28-4"]!;
    expect(p.firstBar).toBe(0);
    expect(p.beats).toBe(26 * 4);
    const by = new Map<number, PieceNote[]>();
    for (const n of p.notes) by.set(n.bar, [...(by.get(n.bar) ?? []), n]);
    expect([...by.keys()].sort((x, y) => x - y)).toEqual(Array.from({ length: 26 }, (_, i) => i));
    // 弱起：B4 の 8 分だけ（0 小節の最後の 8 分）
    expect(by.get(0)!.map((n) => [n.pitch, n.start, n.len])).toEqual([[71, 3.5, 0.5]]);
    // 左手の 8 分の和音は小節ごとに 8 つ（2 分音符の略記を 4 つに直した数）
    for (const [bar, n] of CHOPIN_LH_EIGHTH_BARS) expect(n, `bar ${bar}`).toBe(8);
    const chordAt = (bar: number, beat: number) => p.notes.filter((n) => n.bar === bar && Math.abs(n.start - (bar * 4 + beat)) < 1e-9).map((n) => n.pitch);
    expect(midiOf("C4")).toBe(60);
    // 写しと突き合わせた和音（右手の音も同じ拍にあれば入る）
    expect(chordAt(1, 0.5)).toEqual(["G3", "B3", "E4"].map(midiOf));
    expect(chordAt(2, 2)).toEqual(["F#3", "A3", "Eb4"].map(midiOf));
    expect(chordAt(16, 2.5)).toEqual(["C#3", "E3", "A#3"].map(midiOf));
    expect(chordAt(16, 3.5)).toEqual(["C3", "E3", "A3"].map(midiOf));
    expect(chordAt(17, 2)).toEqual(["G3", "B3", "D#4", "F#4", "D#5"].map(midiOf));
    expect(chordAt(24, 2)).toEqual(["B1", "F#2", "B2", "D#3", "F#3", "B3", "D#4"].map(midiOf));
    expect(chordAt(25, 0)).toEqual(["E1", "E2", "E3", "G3", "B3", "E4"].map(midiOf));
    // 8→9 小節のタイ：G#4 は 8 小節の 4 拍目から 2 拍、9 小節の頭に打ち直しはない
    expect(p.notes.filter((n) => n.pitch === midiOf("G#4") && (n.bar === 8 || n.bar === 9)).map((n) => [n.bar, n.start, n.len])).toEqual([[8, 35, 2]]);
  });

  it("schumann-traumerei has the pickup, the 24 bars of the Breitkopf 6016 first edition with bars 1-8 twice, chords as in the copy", () => {
    const p = PIECES["schumann-traumerei"]!;
    expect(p.firstBar).toBe(0);
    expect(p.form).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 1, 2, 3, 4, 5, 6, 7, 8, ...Array.from({ length: 16 }, (_, i) => 9 + i)]);
    expect(p.beats).toBe(33 * 4);
    expect([...new Set(p.notes.map((n) => n.bar))].sort((x, y) => x - y)).toEqual(Array.from({ length: 25 }, (_, i) => i));
    // 2 回目は 1〜8 小節だけで、1 回目と同じ音を 8 小節あと（32 拍あと）に
    const key = (n: PieceNote) => `${n.bar}:${n.pitch}:${n.start - (n.pass === 2 ? 32 : 0)}:${n.len}`;
    const second = p.notes.filter((n) => n.pass === 2);
    expect([...new Set(second.map((n) => n.bar))].sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(second.map(key).sort()).toEqual(p.notes.filter((n) => !n.pass && n.bar >= 1 && n.bar <= 8).map(key).sort());
    // 弱起は C4 の 4 分音符だけ（0 小節の 4 拍目）
    expect(p.notes.filter((n) => n.bar === 0).map((n) => [n.pitch, n.start, n.len])).toEqual([[60, 3, 1]]);
    // 写しで同じ形と確かめた小節は、元の小節と同じ音を同じ拍で
    const rel = (bar: number) => p.notes.filter((n) => n.bar === bar && !n.pass).map((n) => `${n.pitch}@${n.start - Math.floor(n.start / 4) * 4}/${n.len}`).sort();
    for (const [b, same] of SAME_AS) expect(rel(b), `bar ${b}`).toEqual(rel(same));
    // 写しと突き合わせた和音（その拍で打つ音。前から鳴っている音は入らない）
    const slot = (bar: number) => p.form!.indexOf(bar);
    const struck = (bar: number, beat: number) => p.notes.filter((n) => !n.pass && n.bar === bar && Math.abs(n.start - (slot(bar) * 4 + beat)) < 1e-9).map((n) => n.pitch);
    const m = (names: string) => names.split(" ").map(midiOf);
    expect(struck(1, 1)).toEqual(m("C3 F3 A3 C4"));
    expect(struck(2, 0)).toEqual(m("F2 C3 A3 C5"));
    expect(struck(6, 1)).toEqual(m("E4 G4 A4 A5"));
    expect(struck(10, 1)).toEqual(m("D3 F#3 A4 Eb5"));
    expect(struck(13, 0)).toEqual(m("Bb1 Bb4"));
    expect(struck(14, 2.5)).toEqual(m("C#5"));
    expect(struck(22, 1)).toEqual(m("G2 B2 B3 F4 G4 D5 A5"));
    expect(struck(24, 2)).toEqual(m("F2 A3 C4 F4"));
    // ♮：8 小節の B♮3（左手）・15 小節の B♮4（内声）・22 小節の B♮2 と B♮3。調号の Bb はほかの所
    expect(p.notes.filter((n) => n.bar === 8 && n.pitch === midiOf("B3")).length).toBe(4);
    expect(p.notes.some((n) => n.bar === 15 && n.pitch === midiOf("B4"))).toBe(true);
    expect(p.notes.filter((n) => [1, 2, 3, 4, 13].includes(n.bar) && n.pitch % 12 === 11)).toEqual([]);
  });

  it("plays the piece to the end, rests about PIECE_GAP_SEC, then starts again from the top", () => {
    const pl = new PiecePlayer(sample);
    // 曲は 3 小節。最後の小節のテンポ 40 で 1 小節 6 秒 → 間 4 秒は 1 小節
    expect([pl.bars, pl.gapBars, pl.period]).toEqual([3, 1, 4]);
    const bars = Array.from({ length: 9 }, () => pl.next());
    expect(bars.map((b) => [b.loop, b.bar, b.gap, b.bpm])).toEqual([
      [0, 0, false, 60],
      [0, 1, false, 60],
      [0, 2, false, 40],
      [0, 3, true, 40],
      [1, 0, false, 60],
      [1, 1, false, 60],
      [1, 2, false, 40],
      [1, 3, true, 40],
      [2, 0, false, 60],
    ]);
    // 音は始まりの拍の小節で、小節の頭からの拍で出る（小節をまたぐ長さはそのまま）。全部の音が 1 周に 1 回ずつ
    expect(bars[0]!.notes).toEqual([
      { pitch: 60, at: 0, len: 1, vel: 0.3 },
      { pitch: 64, at: 3.5, len: 2, vel: 0.3 },
    ]);
    expect(bars[1]!.notes).toEqual([{ pitch: 67, at: 0, len: 4, vel: 0.4 }]);
    expect(bars[2]!.notes).toEqual([{ pitch: 72, at: 1, len: 1, vel: 0.35 }]);
    expect(bars[3]!.notes).toEqual([]);
    expect(bars[4]!.notes).toEqual(bars[0]!.notes);
    // 間の秒：曲の終わり（10 拍目）から次の頭まで ＝ 最後の小節の残り 2 拍 ＋ 間の 1 小節 ＝ (2 + 4) × 60/40 ＝ 9 秒 ≥ PIECE_GAP_SEC
    const gapSec = ((pl.bars * 4 - sample.beats + pl.gapBars * 4) * 60) / tempoAt(sample, 2);
    expect(gapSec).toBeGreaterThanOrEqual(PIECE_GAP_SEC);
    // 速いテンポでは間が 2 小節以上になる（1 小節 2 秒 → 2 小節）
    expect(new PiecePlayer({ ...sample, tempo: [[0, 120]] }).gapBars).toBe(2);
  });

  it("reads the track key from the URL or saved text; unknown or broken values are not a track", () => {
    expect(BGM_TRACKS).toEqual(["auto", "chopin-28-4", "bach-846", "schumann-traumerei"]);
    for (const t of BGM_TRACKS) {
      expect(bgmTrackOf(t)).toBe(t);
      expect(BGM_TRACK_NAMES[t].length).toBeGreaterThan(0);
    }
    for (const x of [null, undefined, "", "Auto", "bach", "chopin-28-4 ", 3, {}]) expect(bgmTrackOf(x), String(x)).toBeNull();
  });

  it("only entered pieces are offered in the settings (auto always first)", () => {
    expect(availableTracks({})).toEqual(["auto"]);
    expect(availableTracks({ "bach-846": sample })).toEqual(["auto", "bach-846"]);
    expect(availableTracks()).toEqual(["auto", ...BGM_TRACKS.filter((t) => t !== "auto" && PIECES[t])]);
  });
});

describe("BGM track setting", () => {
  it("is auto by default, is saved with the volumes and read back per screen", () => {
    const st = memory();
    const a = new AudioSettings("game", DEFAULT_PREFS, {}, st);
    expect(a.track()).toBe("auto");
    a.set("bgm", { volume: 40 });
    a.setTrack("schumann-traumerei");
    expect(JSON.parse(st.data["mj-audio:game"]!)).toEqual({ bgm: { volume: 40 }, track: "schumann-traumerei" });
    const b = new AudioSettings("game", DEFAULT_PREFS, {}, st);
    expect([b.track(), b.get().bgm.volume]).toEqual(["schumann-traumerei", 40]);
    expect(new AudioSettings("stream", DEFAULT_PREFS, {}, st).track()).toBe("auto");
  });

  it("old saved settings (no track) and broken values read as auto, without losing the volumes", () => {
    const old = memory({ "mj-audio:game": JSON.stringify({ bgm: { volume: 60 }, se: { on: false } }) });
    const a = new AudioSettings("game", DEFAULT_PREFS, {}, old);
    expect([a.track(), a.get()]).toEqual(["auto", { bgm: { on: true, volume: 60 }, se: { on: false, volume: 35 } }]);
    for (const t of ["mozart", "", 5, null, { id: "bach-846" }]) {
      const st = memory({ "mj-audio:game": JSON.stringify({ bgm: { volume: 10 }, track: t }) });
      expect(new AudioSettings("game", DEFAULT_PREFS, {}, st).track(), String(t)).toBe("auto");
      expect(parsePatch(st.data["mj-audio:game"]!)).toEqual({ bgm: { volume: 10 } });
    }
    expect(new AudioSettings("game", DEFAULT_PREFS, {}, memory({ "mj-audio:game": "{" })).track()).toBe("auto");
  });

  it("the URL's track wins and is not saved until changed by hand; changing tells the listeners", () => {
    const st = memory({ "mj-audio:stream": JSON.stringify({ track: "bach-846" }) });
    const a = new AudioSettings("stream", DEFAULT_PREFS, { track: "chopin-28-4" }, st);
    expect(a.track()).toBe("chopin-28-4");
    a.set("se", { volume: 5 });
    expect(JSON.parse(st.data["mj-audio:stream"]!).track).toBe("bach-846");
    const heard: string[] = [];
    a.onChange(() => heard.push(a.track()));
    a.setTrack("auto");
    expect(heard).toEqual(["auto"]);
    expect(JSON.parse(st.data["mj-audio:stream"]!).track).toBe("auto");
    // URL の壊れた値は使わない（保存した値か auto）
    expect(new AudioSettings("stream", DEFAULT_PREFS, { track: "x" as never }, memory()).track()).toBe("auto");
  });
});
