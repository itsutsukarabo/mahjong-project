// BGM（STREAM_UI §3.9）：composer.ts が1小節ずつ作る和音・旋律・リズムを、Tone.js（MIT）の合成音でその場で鳴らす。
// 音のファイルは使わない（全部シンセ）。Tone.js は BGM を使うときだけ読み込む（?bgm=0 なら読まない）。
// 普通のブラウザは、クリックなどの操作の後でないと音を出せない。止められているときは最初の操作で鳴らし始める
// （OBS のブラウザソースは操作なしで鳴る。設定は STREAM_UI §3.9）。
import { type Bar, Composer, type Cue } from "./composer";

type ToneNs = typeof import("tone");

export interface BgmState {
  /** off：?bgm=0、loading：読み込み中、blocked：操作待ち、playing：鳴っている */
  state: "off" | "loading" | "blocked" | "playing";
  volume: number;
  style: string;
  bar: number;
}

const toDb = (v: number) => (v <= 0.001 ? -Infinity : 20 * Math.log10(v));

export class Bgm {
  private tone: ToneNs | null = null;
  private composer: Composer;
  private master: import("tone").Volume | null = null;
  private play: ((b: Bar, time: number) => void) | null = null;
  readonly info: BgmState;
  onChange: (s: BgmState) => void = () => {};

  constructor(volume: number, seed?: number, moodBars?: number) {
    this.composer = new Composer(seed, moodBars);
    this.info = { state: "loading", volume, style: this.composer.style.name, bar: 0 };
  }

  get styleLabel(): string {
    return this.composer.style.label;
  }

  /** 対局の出来事（立直・和了・流局）を伝える。次の小節から音楽が変わる */
  cue(c: Cue): void {
    this.composer.cue(c);
  }

  setVolume(v: number): void {
    this.info.volume = Math.max(0, Math.min(1, v));
    if (this.master) this.master.volume.rampTo(toDb(this.info.volume), 0.2);
    this.onChange(this.info);
  }

  /** 雰囲気を替える（名前がなければ次へ） */
  nextStyle(name?: string): void {
    this.composer.setStyle(name);
  }

  async init(): Promise<void> {
    const Tone = (this.tone = await import("tone"));
    // 遅れて鳴るより、少し先まで決めて安定させる（配信の PC の負荷が高くても途切れにくい）
    Tone.getContext().lookAhead = 0.2;
    const master = (this.master = new Tone.Volume(toDb(this.info.volume)).toDestination());
    const comp = new Tone.Compressor(-18, 3).connect(master);
    // 残響は一度だけ作る（ConvolverNode。鳴らしている間の計算は軽い）
    const reverb = new Tone.Reverb({ decay: 3, wet: 0.32 }).connect(comp);
    const delay = new Tone.FeedbackDelay({ delayTime: "8n.", feedback: 0.28, wet: 0.18 }).connect(reverb);
    const padFilter = new Tone.Filter(1400, "lowpass").connect(reverb);
    const pad = new Tone.PolySynth(Tone.Synth, {
      // 配信の PC の負荷を軽くするため、発振器は1つずつ（fat 系は声ごとに倍になる）
      oscillator: { type: "triangle" },
      envelope: { attack: 1.2, decay: 0.5, sustain: 0.7, release: 2.5 },
      volume: -21,
    }).connect(padFilter);
    pad.maxPolyphony = 8;
    const lead = new Tone.Synth({ oscillator: { type: "triangle" }, envelope: { attack: 0.01, decay: 0.35, sustain: 0.25, release: 1.1 }, volume: -15 }).connect(delay);
    const bell = new Tone.FMSynth({ harmonicity: 3.01, modulationIndex: 6, envelope: { attack: 0.005, decay: 1.4, sustain: 0, release: 1.4 }, volume: -27 }).connect(reverb);
    const bass = new Tone.MonoSynth({ oscillator: { type: "sine" }, filter: { Q: 1, type: "lowpass" }, envelope: { attack: 0.02, decay: 0.4, sustain: 0.5, release: 0.6 }, filterEnvelope: { attack: 0.01, decay: 0.2, sustain: 0.4, baseFrequency: 120, octaves: 2 }, volume: -13 }).connect(comp);
    const drumBus = new Tone.Filter(7000, "lowpass").connect(comp);
    const kick = new Tone.MembraneSynth({ pitchDecay: 0.04, octaves: 5, envelope: { attack: 0.001, decay: 0.35, sustain: 0 }, volume: -15 }).connect(drumBus);
    const snare = new Tone.NoiseSynth({ noise: { type: "pink" }, envelope: { attack: 0.002, decay: 0.16, sustain: 0 }, volume: -28 }).connect(new Tone.Filter(1800, "bandpass").connect(drumBus));
    const hat = new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.04, sustain: 0 }, volume: -34 }).connect(new Tone.Filter(8000, "highpass").connect(drumBus));
    const drone = new Tone.Synth({ oscillator: { type: "sine" }, envelope: { attack: 1.5, decay: 0, sustain: 1, release: 2 }, volume: -26 }).connect(reverb);

    const f = (m: number) => Tone.Frequency(m, "midi").toFrequency();
    this.play = (b, time) => {
      const t = Tone.Transport;
      if (Math.abs(t.bpm.value - b.bpm) > 0.5) t.bpm.rampTo(b.bpm, 4);
      const e = Tone.Time("8n").toSeconds();
      const barLen = e * 8;
      pad.triggerAttackRelease(b.chord.map(f), barLen * 0.98, time, b.cadence ? 0.55 : 0.4);
      for (const n of b.bass) bass.triggerAttackRelease(f(n.midi), n.len * e * 0.9, time + n.step * e, n.vel);
      // 8 分音符は少し跳ねさせる（スウィング）
      const swing = (s: number) => (s % 2 ? e * 0.12 : 0);
      for (const n of b.melody) {
        const at = time + n.step * e + swing(n.step);
        lead.triggerAttackRelease(f(n.midi), n.len * e * 0.85, at, n.vel);
        if (n.len >= 3) bell.triggerAttackRelease(f(n.midi + 12), e, at, n.vel * 0.6);
      }
      for (let i = 0; i < 8; i++) {
        const at = time + i * e + swing(i);
        if (b.kick[i]) kick.triggerAttackRelease("C1", "8n", at, b.kick[i]);
        if (b.snare[i]) snare.triggerAttackRelease("16n", at, b.snare[i]);
        if (b.hat[i]) hat.triggerAttackRelease("32n", at, b.hat[i]);
      }
      if (b.pedal !== null) drone.triggerAttackRelease(f(b.pedal), barLen, time, 0.5);
      if (b.cadence) bell.triggerAttackRelease(f(b.chord[0]! + 24), barLen, time + e * 2, 0.5);
    };
    Tone.Transport.bpm.value = this.composer.tempo;
    Tone.Transport.scheduleRepeat((time) => {
      const b = this.composer.next();
      this.info.bar = b.index;
      this.info.style = b.style;
      this.play?.(b, time);
      Tone.getDraw().schedule(() => this.onChange(this.info), time);
    }, "1m", 0.1);
    await this.resume();
  }

  /** 鳴っている音の MediaStream（録音して確かめる用。MediaRecorder に渡す） */
  recordingStream(): MediaStream | null {
    const Tone = this.tone;
    if (!Tone || !this.master) return null;
    const dest = Tone.getContext().createMediaStreamDestination();
    this.master.connect(dest);
    return dest.stream;
  }

  /** 音を出し始める（ブラウザが止めていれば blocked のまま。操作のときにもう一度呼ぶ） */
  async resume(): Promise<void> {
    const Tone = this.tone;
    if (!Tone) return;
    if (Tone.getContext().state !== "running") {
      // 操作なしの start は、許されていない環境では止まったまま返る（待たない）
      void Tone.start();
      await new Promise((r) => setTimeout(r, 300));
    }
    if (Tone.getContext().state === "running") {
      if (Tone.Transport.state !== "started") Tone.Transport.start("+0.1");
      this.info.state = "playing";
    } else this.info.state = "blocked";
    this.onChange(this.info);
  }
}
