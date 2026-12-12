// BGM の組み立て（音を出さない部分。STREAM_UI §3.9）：和音の進行・旋律・リズムを、規則とでたらめで1小節ずつ作る。
// 同じ曲の繰り返しにならないように、進行は重み付きの遷移、旋律は短い動機を少しずつ変えながら使い回し、調と雰囲気を時間で替える。
// 外部の曲・音のファイル・作曲 AI は使わない。乱数は種から作る（テストで同じ結果を出せる）。音にするのは bgm.ts（Tone.js）

/** 乱数（mulberry32）。0 以上 1 未満 */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 雰囲気の型 */
export interface Style {
  name: string;
  label: string;
  /** 長調・短調の音階（主音からの半音の数） */
  scale: number[];
  /** 主音の候補（MIDI の番号、C4 = 60 の下のオクターブ） */
  keys: number[];
  bpm: [number, number];
  /** 和音：度数（音階の何番目、0 始まり）→ 次の度数の重み */
  moves: Record<number, [number, number][]>;
  /** 和音に足す音（7 度・9 度）の確率 */
  color: number;
  /** 旋律の音の出やすさ（8 分音符ごと）・太鼓の強さ */
  density: number;
  drums: number;
}

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];

export const STYLES: Style[] = [
  {
    name: "calm",
    label: "落ち着いた作業用",
    scale: MAJOR,
    keys: [50, 53, 55, 46, 48],
    bpm: [70, 76],
    // I → vi・IV・ii、ii → V・IV、IV → I・V・ii、V → I・vi、vi → IV・ii、iii → vi・IV
    moves: { 0: [[5, 3], [3, 3], [1, 2], [2, 1]], 1: [[4, 3], [3, 1]], 2: [[5, 2], [3, 2]], 3: [[0, 3], [4, 2], [1, 2]], 4: [[0, 4], [5, 2]], 5: [[3, 3], [1, 3], [2, 1]] },
    color: 0.8,
    density: 0.42,
    drums: 0.6,
  },
  {
    name: "night",
    label: "夜",
    scale: MINOR,
    keys: [45, 48, 52, 50],
    bpm: [62, 68],
    // i → VI・iv・VII、iv → i・v・VII、v → i・VI、VI → VII・iv・i、VII → i・III、III → VI・iv
    moves: { 0: [[5, 3], [3, 3], [6, 2]], 3: [[0, 3], [4, 2], [6, 1]], 4: [[0, 3], [5, 1]], 5: [[6, 3], [3, 2], [0, 1]], 6: [[0, 3], [2, 2]], 2: [[5, 2], [3, 2]] },
    color: 0.9,
    density: 0.32,
    drums: 0.45,
  },
  {
    name: "dawn",
    label: "夜明け",
    scale: MAJOR,
    keys: [55, 57, 52, 50],
    bpm: [80, 88],
    moves: { 0: [[3, 3], [4, 2], [5, 2]], 1: [[4, 3]], 2: [[5, 2], [3, 1]], 3: [[0, 2], [4, 3], [1, 1]], 4: [[0, 3], [5, 2], [3, 1]], 5: [[3, 2], [1, 2], [4, 1]] },
    color: 0.6,
    density: 0.55,
    drums: 0.75,
  },
];

/**
 * 明るさの案（2026-12-12 オーナー：落ち着いたまま少し明るく。?bgmtone=）。テンポ・旋律の密度・太鼓は変えない。
 * 聞き比べて案 b を配信の既定に決めた（2026-12-12 オーナー。bgmTone）。Composer・Bgm の引数の既定は now のまま（呼ぶ側が決める）。
 * - now：前の音（変えない。?bgmtone=now）
 * - a：「夜」（短調）を長調の柔らかい「夕方」に替え、どの雰囲気も長和音（I・IV・V）へ移る重みを上げ、短和音（ii・iii・vi）を下げる
 * - b：a に加えて、和音に足す音を 6 度・9 度（add6・add9）に寄せ、短和音に 7 度を足さない（V だけ 7 度を少し残す）。和音の音域を上げる（低い構成音を 1 オクターブ上へ。ベースは今のまま）
 * - c：b に加えて、グロッケンシュピールを少し増やす（bgm.ts：2 拍以上の旋律の音と 1 拍目にも、音量 +3 dB）
 */
export type Brightness = "now" | "a" | "b" | "c";

/** URL の ?bgmtone= を明るさに：now・a・c はそのまま、ほか（なし・不明な値）は既定の b（2026-12-12 オーナーの決定） */
export const bgmTone = (v: string | null): Brightness => (v === "now" || v === "a" || v === "c" ? v : "b");

/** 案 a〜c の雰囲気（「夜」→「夕方」。進行は長和音寄り。名前は同じなので雰囲気の切り替え・録音の指定はそのまま） */
const BRIGHT_STYLES: Style[] = [
  {
    ...STYLES[0]!,
    // I → IV・V・vi・ii、ii → V・IV、iii → IV・vi、IV → I・V、V → I・IV・vi、vi → IV・ii
    moves: { 0: [[3, 4], [4, 3], [5, 1], [1, 1]], 1: [[4, 3], [3, 1]], 2: [[3, 2], [5, 1]], 3: [[0, 3], [4, 3], [1, 1]], 4: [[0, 4], [3, 1], [5, 1]], 5: [[3, 3], [1, 1]] },
  },
  {
    name: "night",
    label: "夕方",
    scale: MAJOR,
    // 夜と同じくらいの低さの長調（C・D・F・B♭）
    keys: [48, 50, 53, 46],
    bpm: [62, 68],
    moves: { 0: [[3, 3], [4, 2], [5, 1], [1, 1]], 1: [[4, 3]], 2: [[3, 2], [5, 1]], 3: [[0, 3], [4, 2], [1, 1]], 4: [[0, 4], [3, 1], [5, 1]], 5: [[3, 3], [1, 1]] },
    color: 0.6,
    density: 0.32,
    drums: 0.45,
  },
  {
    ...STYLES[2]!,
    moves: { 0: [[3, 3], [4, 3], [5, 1]], 1: [[4, 3]], 2: [[3, 2], [5, 1]], 3: [[0, 2], [4, 3], [1, 1]], 4: [[0, 4], [3, 1], [5, 1]], 5: [[3, 3], [1, 1]] },
  },
];

export interface NoteEv {
  /** 小節の頭からの時間（8 分音符の数：0〜7） */
  step: number;
  midi: number;
  /** 長さ（8 分音符の数） */
  len: number;
  vel: number;
}

export interface Bar {
  index: number;
  style: string;
  bpm: number;
  /** 和音の構成音（MIDI） */
  chord: number[];
  bass: NoteEv[];
  melody: NoteEv[];
  /** 太鼓：kick・snare・hat（8 分音符ごとの強さ。0 は鳴らさない） */
  kick: number[];
  snare: number[];
  hat: number[];
  /** 緊張（立直）・区切り（和了）の印 */
  tension: boolean;
  cadence: boolean;
  /** 緊張のときの持続音（MIDI。なければ null） */
  pedal: number | null;
}

export type Cue = "riichi" | "hora" | "ryukyoku";

function pickWeighted<T>(r: () => number, items: [T, number][]): T {
  const total = items.reduce((a, [, w]) => a + w, 0);
  let x = r() * total;
  for (const [v, w] of items) {
    x -= w;
    if (x < 0) return v;
  }
  return items[items.length - 1]![0];
}

/**
 * 1小節ずつ作る。雰囲気（style）と調は、moodBars 小節ごと（既定は約 10 分）と、ときどきの転調で替わる。
 * 旋律は 2 小節の動機を作って使い回し、使うたびに少し変える（音の高さをずらす・音を抜く・足す）。8 小節で動機を作り直す
 */
export class Composer {
  private r: () => number;
  private styleIdx = 0;
  private key = 50;
  private degree = 0;
  private bar = 0;
  private bpm = 72;
  private motif: { step: number; deg: number; len: number }[] = [];
  private tensionLeft = 0;
  private cadenceNext = false;
  private lastMelody = 64;
  private readonly styles: Style[];
  constructor(seed = Date.now() % 2147483647, private moodBars = 180, firstStyle?: string, readonly brightness: Brightness = "now") {
    this.r = rng(seed);
    this.styles = brightness === "now" ? STYLES : BRIGHT_STYLES;
    this.styleIdx = firstStyle ? Math.max(0, this.styles.findIndex((s) => s.name === firstStyle)) : Math.floor(this.r() * this.styles.length);
    this.enterStyle();
  }

  get tempo(): number {
    return this.bpm;
  }

  get style(): Style {
    return this.styles[this.styleIdx]!;
  }

  private enterStyle(): void {
    const st = this.style;
    this.key = st.keys[Math.floor(this.r() * st.keys.length)]!;
    this.bpm = Math.round(st.bpm[0] + this.r() * (st.bpm[1] - st.bpm[0]));
    this.degree = 0;
    this.motif = [];
  }

  /** 対局の出来事に合わせた小さな変化（立直：数小節の緊張、和了・流局：次の小節で区切る） */
  cue(c: Cue): void {
    if (c === "riichi") this.tensionLeft = 4;
    else {
      this.tensionLeft = 0;
      this.cadenceNext = true;
    }
  }

  /** 雰囲気を替える（name がなければ次の型） */
  setStyle(name?: string): void {
    const n = this.styles.length;
    const i = name ? this.styles.findIndex((s) => s.name === name) : (this.styleIdx + 1 + Math.floor(this.r() * (n - 1))) % n;
    if (i >= 0) {
      this.styleIdx = i;
      this.enterStyle();
    }
  }

  /** 音階の度数 → MIDI（oct はオクターブのずれ） */
  private note(deg: number, base: number): number {
    const sc = this.style.scale;
    const o = Math.floor(deg / 7);
    const d = ((deg % 7) + 7) % 7;
    return base + this.key - 50 + sc[d]! + 12 * o;
  }

  private makeMotif(): void {
    const st = this.style;
    const m: { step: number; deg: number; len: number }[] = [];
    let deg = Math.floor(this.r() * 5);
    for (let step = 0; step < 16; step++) {
      // 強い拍（1・3 拍目）は出やすく、弱い拍は density で
      const strong = step % 4 === 0;
      if (this.r() < (strong ? st.density + 0.25 : st.density * 0.8)) {
        deg += pickWeighted(this.r, [[-2, 1], [-1, 3], [0, 1], [1, 3], [2, 1], [3, 0.5], [-3, 0.5]]);
        deg = Math.max(-2, Math.min(9, deg));
        const len = pickWeighted(this.r, [[1, 4], [2, 3], [3, 1], [4, 1]]);
        m.push({ step, deg, len });
        step += len - 1;
      }
    }
    this.motif = m;
  }

  /** 次の1小節 */
  next(): Bar {
    // 雰囲気を時間で替える。ときどき（8 小節の区切りの 15%）調だけを替える
    if (this.bar > 0 && this.bar % this.moodBars === 0) this.setStyle();
    else if (this.bar > 0 && this.bar % 8 === 0 && this.r() < 0.15) this.key = this.style.keys[Math.floor(this.r() * this.style.keys.length)]!;
    const st = this.style;
    const index = this.bar++;
    const cadence = this.cadenceNext;
    this.cadenceNext = false;
    const tension = this.tensionLeft > 0;
    if (tension) this.tensionLeft--;
    // 和音：区切りは主和音、それ以外は重み付きの遷移
    if (cadence) this.degree = 0;
    else if (index > 0) this.degree = pickWeighted(this.r, st.moves[this.degree] ?? [[0, 1]]);
    const root = this.note(this.degree, 50);
    const chord = [root, this.note(this.degree + 2, 50), this.note(this.degree + 4, 50)];
    if (this.brightness === "now" || this.brightness === "a") {
      if (this.r() < st.color) chord.push(this.note(this.degree + 6, 50));
      if (this.r() < st.color * 0.5) chord.push(this.note(this.degree + 8, 50));
    } else {
      // 案 b・c：長和音（3 度が長 3 度）には 6 度か 9 度、短和音には 7 度を足さず 9 度だけを少し、V は 7 度を少し残す
      // （乱数を引く回数は今の音と同じ 2 回：同じ種で進行・旋律が今の音とそろう）
      const major = chord[1]! - root === 4;
      const x = this.r();
      const y = this.r();
      if (this.degree === 4 && x < st.color * 0.5) chord.push(this.note(this.degree + 6, 50));
      else if (major && x < st.color) chord.push(this.note(this.degree + 5, 50));
      if (y < st.color * (major ? 0.5 : 0.3)) chord.push(this.note(this.degree + 8, 50));
    }
    // 緊張：sus4 の色（3 度を 4 度に）と、持続音
    if (tension) chord[1] = this.note(this.degree + 3, 50);
    const pedal = tension ? this.note(4, 62) : null;
    // ベース：1 拍目に根音、3 拍目に 5 度か根音
    const bassRoot = root - 12;
    // 案 b・c：和音の音域を上げる（低い構成音を 1 オクターブ上へ：主音の MIDI 46〜55 の和音がこもって暗く聞こえるため）。ベースは上の根音のまま
    if (this.brightness === "b" || this.brightness === "c") for (let i = 0; i < chord.length; i++) if (chord[i]! < 55) chord[i] = chord[i]! + 12;
    const bass: NoteEv[] = cadence
      ? [{ step: 0, midi: bassRoot, len: 8, vel: 0.7 }]
      : [{ step: 0, midi: bassRoot, len: 3, vel: 0.75 }, { step: 4, midi: this.r() < 0.6 ? bassRoot + 7 : bassRoot, len: 3, vel: 0.6 }];
    // 旋律：8 小節ごとに動機を作り直し、2 小節の動機を変えながら使う
    if (index % 8 === 0 || this.motif.length === 0) this.makeMotif();
    const half = index % 2;
    const shift = Math.floor(this.r() * 3) - 1;
    const melody: NoteEv[] = [];
    if (!cadence) {
      for (const n of this.motif) {
        if (n.step < half * 8 || n.step >= half * 8 + 8) continue;
        if (this.r() < 0.12) continue; // ときどき抜く
        let midi = this.note(this.degree + n.deg + shift, 62);
        // 強い拍は和音の音に寄せる
        if (n.step % 4 === 0) midi = chord.map((c) => c + 12 * Math.round((midi - c) / 12)).reduce((a, b) => (Math.abs(b - midi) < Math.abs(a - midi) ? b : a), midi);
        // 跳びすぎない
        while (midi - this.lastMelody > 9) midi -= 12;
        while (this.lastMelody - midi > 9) midi += 12;
        midi = Math.max(57, Math.min(84, midi));
        this.lastMelody = midi;
        melody.push({ step: n.step - half * 8, midi, len: n.len, vel: 0.45 + this.r() * 0.25 });
      }
    } else {
      melody.push({ step: 0, midi: this.note(7, 62), len: 8, vel: 0.5 });
    }
    // 太鼓：区切りの小節は休み。緊張のときは hat を細かく
    const kick = new Array<number>(8).fill(0);
    const snare = new Array<number>(8).fill(0);
    const hat = new Array<number>(8).fill(0);
    if (!cadence && index % 16 !== 15) {
      kick[0] = st.drums;
      if (this.r() < 0.5) kick[5] = st.drums * 0.6;
      snare[2] = st.drums * 0.5;
      snare[6] = st.drums * 0.55;
      for (let i = 0; i < 8; i++) if (this.r() < (tension ? 0.95 : 0.75)) hat[i] = st.drums * (i % 2 ? 0.25 : 0.4) * (0.7 + this.r() * 0.5);
    }
    return { index, style: st.name, bpm: this.bpm, chord, bass, melody, kick, snare, hat, tension, cadence, pedal };
  }
}
