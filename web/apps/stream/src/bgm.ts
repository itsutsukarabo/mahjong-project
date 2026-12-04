// BGM（STREAM_UI §3.9）：composer.ts が1小節ずつ作る和音・旋律・リズムを、Tone.js（MIT）の合成音でその場で鳴らす。
// 音のファイルは使わない（全部シンセ）。Tone.js は BGM を使うときだけ読み込む（?bgm=0 なら読まない）。
// 普通のブラウザは、クリックなどの操作の後でないと音を出せない。止められているときは最初の操作で鳴らし始める
// （OBS のブラウザソースは操作なしで鳴る。設定は STREAM_UI §3.9）。
import { type Bar, Composer, type Cue } from "./composer";
import { timed } from "./perf";

type ToneNs = typeof import("tone");

export interface BgmState {
  /** off：?bgm=0、loading：読み込み中、blocked：操作待ち、playing：鳴っている */
  state: "off" | "loading" | "blocked" | "playing";
  volume: number;
  style: string;
  bar: number;
  /** 鳴らせずに飛ばした音の数（STREAM_UI §3.10） */
  dropped: number;
}

const toDb = (v: number) => (v <= 0.001 ? -Infinity : 20 * Math.log10(v));

export class Bgm {
  private tone: ToneNs | null = null;
  private composer: Composer;
  private master: import("tone").Volume | null = null;
  private graph: { play: (b: Bar, time: number) => void; dispose: () => void } | null = null;
  private barsPlayed = 0;
  /** 組み直した回数（テスト・確かめる用） */
  rebuilds = 0;
  readonly info: BgmState;
  /** 軽い音色（重いときの手当て、STREAM_UI §3.10）：鐘・ハイハット・持続音を鳴らさず、和音は 3 音、残響を弱く */
  private light = false;
  private reverbWet: ((v: number) => void) | null = null;
  onChange: (s: BgmState) => void = () => {};

  constructor(volume: number, seed?: number, moodBars?: number, private rebuildBars = 180) {
    this.composer = new Composer(seed, moodBars);
    this.info = { state: "loading", volume, style: this.composer.style.name, bar: 0, dropped: 0 };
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

  /** 軽い音色にする・戻す（次の小節から） */
  setLight(on: boolean): void {
    if (this.light === on) return;
    this.light = on;
    this.reverbWet?.(on ? 0.12 : 0.32);
  }

  get isLight(): boolean {
    return this.light;
  }

  /** 雰囲気を替える（名前がなければ次へ） */
  nextStyle(name?: string): void {
    this.composer.setStyle(name);
  }

  /**
   * 楽器と効果をそろえて作る（主の音量 master の手前まで）。組み直し（rebuild）のときは新しくそろえ、古い方は
   * 鳴り終わってから捨てる（Tone.js の音の部品は捨てるまで予約の記録を持ち続けるので、長く流すと少しずつ増える。STREAM_UI §3.10）
   */
  private build(Tone: ToneNs, master: import("tone").Volume): { play: (b: Bar, time: number) => void; dispose: () => void } {
    const comp = new Tone.Compressor(-18, 3).connect(master);
    // 残響（ConvolverNode。作るのは組み直しのときだけで、鳴らしている間の計算は軽い）
    const reverb = new Tone.Reverb({ decay: 3, wet: this.light ? 0.12 : 0.32 }).connect(comp);
    this.reverbWet = (v) => reverb.wet.rampTo(v, 1);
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
    /** 楽器ごとの最後に鳴らした時刻（この組の楽器の中で） */
    const last = new Map<string, number>();
    const play = (b: Bar, time: number) => {
      // テンポは小節の頭でそのまま替える（なめらかに変えると、小節の途中で長さが変わり、次の小節の頭の音が前の小節の
      // 最後の音より前に来て Tone.js が例外を出していた。30 分の試験で 6 回）。8 分音符の長さはこの小節のテンポから
      const t = Tone.Transport;
      if (Math.abs(t.bpm.value - b.bpm) > 0.01) t.bpm.setValueAtTime(b.bpm, time);
      const e = 30 / b.bpm;
      const barLen = e * 8;
      const lt = this.light;
      // 1 つの音が鳴らせなくても、小節の残りは鳴らす（数だけ数える）
      const safe = (fn: () => void) => {
        try {
          fn();
        } catch {
          this.info.dropped++;
        }
      };
      // 一つの声の楽器は、前の音より後でないと鳴らせない。小節の呼び出しが遅れる（画面の処理が混んだ・裏に回った）と、
      // 過ぎた時刻は Tone.js が「今」に寄せるので、2 つの音が同じ時刻になって例外になる（30 分の試験で 6 回）。
      // 前の音より後、かつ今より少し先に置く
      const after = (k: string, at: number) => {
        const v = Math.max(at, (last.get(k) ?? -1) + 0.002, Tone.getContext().rawContext.currentTime + 0.005);
        last.set(k, v);
        return v;
      };
      safe(() => pad.triggerAttackRelease((lt ? b.chord.slice(0, 3) : b.chord).map(f), barLen * 0.98, time, b.cadence ? 0.55 : 0.4));
      for (const n of b.bass) safe(() => bass.triggerAttackRelease(f(n.midi), n.len * e * 0.9, after("bass", time + n.step * e), n.vel));
      // 8 分音符は少し跳ねさせる（スウィング）
      const swing = (s: number) => (s % 2 ? e * 0.12 : 0);
      for (const n of b.melody) {
        const at = time + n.step * e + swing(n.step);
        safe(() => lead.triggerAttackRelease(f(n.midi), n.len * e * 0.85, after("lead", at), n.vel));
        if (n.len >= 3 && !lt) safe(() => bell.triggerAttackRelease(f(n.midi + 12), e, after("bell", at), n.vel * 0.6));
      }
      for (let i = 0; i < 8; i++) {
        const at = time + i * e + swing(i);
        if (b.kick[i]) safe(() => kick.triggerAttackRelease("C1", e, after("kick", at), b.kick[i]));
        if (b.snare[i]) safe(() => snare.triggerAttackRelease(e / 2, after("snare", at), b.snare[i]));
        if (b.hat[i] && !lt) safe(() => hat.triggerAttackRelease(e / 4, after("hat", at), b.hat[i]));
      }
      const pedal = b.pedal;
      if (pedal !== null && !lt) safe(() => drone.triggerAttackRelease(f(pedal), barLen, after("drone", time), 0.5));
      if (b.cadence) safe(() => bell.triggerAttackRelease(f(b.chord[0]! + 24), barLen, after("bell", time + e * 2), 0.5));
    };
    const parts = [comp, reverb, delay, padFilter, pad, lead, bell, bass, drumBus, kick, snare, hat, drone];
    return { play, dispose: () => parts.forEach((x) => x.dispose()) };
  }

  async init(): Promise<void> {
    const Tone = (this.tone = await import("tone"));
    // ブラウザそのものの AudioContext を渡す。Tone.js の既定（standardized-audio-context の包み）は、音ごとに作る
    // 音源の付属の物（AudioParam の包み・Set・WeakMap）が解放されず、JS のヒープが 1 分に約 0.35MB ずつ増え続けた（STREAM_UI §3.10）
    Tone.setContext(new Tone.Context(new AudioContext({ latencyHint: "playback" })));
    // 遅れて鳴るより、少し先まで決めて安定させる（配信の PC の負荷が高くても途切れにくい）
    Tone.getContext().lookAhead = 0.2;
    const master = (this.master = new Tone.Volume(toDb(this.info.volume)).toDestination());
    this.graph = this.build(Tone, master);
    Tone.Transport.bpm.value = this.composer.tempo;
    Tone.Transport.scheduleRepeat((time) => {
      // 1 小節を組み立てて音を予約する（画面の処理を止めていないかを timed で測る、STREAM_UI §3.10）
      const b = timed("bgm-bar", () => {
        // rebuildBars 小節ごとに楽器を組み直す（古い方は 6 秒後、鳴り終わってから捨てる）
        if (this.barsPlayed > 0 && this.barsPlayed % this.rebuildBars === 0 && this.master) {
          const old = this.graph;
          this.graph = this.build(Tone, this.master);
          this.rebuilds++;
          window.setTimeout(() => old?.dispose(), 6000);
        }
        this.barsPlayed++;
        const bar = this.composer.next();
        this.graph?.play(bar, time);
        return bar;
      });
      this.info.bar = b.index;
      this.info.style = b.style;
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
