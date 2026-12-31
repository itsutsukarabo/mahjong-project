// BGM（STREAM_UI §3.9）：composer.ts が1小節ずつ作る和音・旋律・リズムを、Tone.js（MIT）でその場で鳴らす。
// 音色（2026-12-11 オーナー）：既定は楽器の録音（VCSL、CC0。sounds/bgm/vcsl/、出典は SOURCES.md）を Tone.Sampler で鳴らす。
// ?bgm=synth で前の合成音。Tone.js と録音は BGM を使うときだけ読み込む（?bgm=0 なら読まない）。
// 普通のブラウザは、クリックなどの操作の後でないと音を出せない。止められているときは最初の操作で鳴らし始める
// （OBS のブラウザソースは操作なしで鳴る。設定は STREAM_UI §3.9）。
import { type Bar, type Brightness, Composer, type Cue } from "./composer";
import { type ToneNs, loadTone, toDb } from "./tone";
import { BGM_FILES } from "./files";
import { BGM_TRACK_NAMES, type BgmTrack, PIECES, type PieceBar, PiecePlayer } from "./pieces";


export interface BgmState {
  /** off：消している（setOn）、loading：読み込み中、blocked：操作待ち、playing：鳴っている */
  state: "off" | "loading" | "blocked" | "playing";
  volume: number;
  style: string;
  bar: number;
  /** 鳴らせずに飛ばした音の数（STREAM_UI §3.10） */
  dropped: number;
  /** 音色：sampled（楽器の録音）・synth（合成音）。録音が読めなければ synth に戻る */
  voice: "sampled" | "synth";
  /** 鳴らしている曲（auto は composer。曲のデータがない鍵を選んでも auto） */
  track: BgmTrack;
}

/** 曲を替えるときに音を下げる秒（オーナー 2027-01-01：約 1 秒で下げてから、新しい曲を頭から） */
export const TRACK_FADE_SEC = 1;

/** 音色の選び方（?bgm=synth・?bgmpad=organ） */
export interface BgmVoice {
  voice: "sampled" | "synth";
  /** 和音（パッド）：synth は合成音のまま、organ はパイプオルガンの静かな音の録音（聞き比べ用。録音は bgm/organ/ にあるときだけ） */
  pad: "synth" | "organ";
}

/** パイプオルガンの録音（同梱しない。聞き比べるときに、画面の public/bgm/organ/ に置く）の音の名前 → ファイル（画面からの相対） */
const ORGAN = ["C3", "D#3", "F#3", "A3", "C4", "D#4", "F#4", "A4", "C5"];
const organFile = (note: string) => `bgm/organ/organ_${note.replace("#", "s")}.ogg`;

/** 楽器と効果の 1 組（組み直しのたびに新しく作る） */
interface Graph {
  play: (b: Bar, time: number) => void;
  /** 曲の 1 小節（ピアノだけ。軽い音色でも同じ：残響を弱くするだけ） */
  playPiece: (b: PieceBar, time: number) => void;
  dispose: () => void;
  /** 残響の濃さを変える（軽い音色の切り替え） */
  setWet: (v: number) => void;
  /** 作ったときの軽い音色（残響の濃さはこのときの値で作る） */
  light: boolean;
}

type Buffers = { piano: Map<string, AudioBuffer>; glock: Map<string, AudioBuffer>; kick: AudioBuffer; snare: AudioBuffer; hat: AudioBuffer; organ: Map<string, AudioBuffer> | null };


/** 入れ替える何小節前から次の組を作り始めるか（1 小節は約 2〜5 秒。部品 15 個は空いた時に 1 つずつで、ふつうは 1 秒もかからない［推測］） */
const PREPARE_BARS = 2;

/** 作り終えるまで続けて回す（最初の組） */
function drain<T>(g: Generator<void, T, void>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** 空いた時に回す（requestIdleCallback がなければ setTimeout）。待ち続けないように 1 秒で回す */
function idle(f: () => void): void {
  if (typeof requestIdleCallback === "function") requestIdleCallback(() => f(), { timeout: 1000 });
  else setTimeout(f, 0);
}

export class Bgm {
  private tone: ToneNs | null = null;
  private composer: Composer;
  private master: import("tone").Volume | null = null;
  private graph: Graph | null = null;
  /** 次の組み直しで入れ替える組（空いた時に部品を 1 つずつ作る。STREAM_UI §3.10） */
  private next: Graph | null = null;
  /** 作っている途中の組（作り終えたら next へ） */
  private making: Generator<void, Graph, void> | null = null;
  /** 入れ替える小節が来たが、次の組がまだできていない（できた後の最初の小節で入れ替える） */
  private swapDue = false;
  private barsPlayed = 0;
  /** 組み直した回数（テスト・確かめる用） */
  rebuilds = 0;
  readonly info: BgmState;
  /** 軽い音色（重いときの手当て、STREAM_UI §3.10）：鐘・ハイハット・持続音を鳴らさず、和音は 3 音、残響を弱く */
  private light = false;
  onChange: (s: BgmState) => void = () => {};
  /** 1 小節を組み立てる仕事を測る口（配信の画面は perf.ts の timed を渡す。既定は測らない） */
  measure: <T>(name: string, f: () => T) => T = (_, f) => f();
  /** 消しているあいだは小節も作らない（setOn） */
  private on = true;
  /** 曲（null なら composer） */
  private player: PiecePlayer | null = null;
  /** 選ばれた曲（替える途中は info.track と違う） */
  private wanted: BgmTrack;
  /** 音を下げ始めた時刻（AudioContext の秒。替える途中だけ） */
  private fadeFrom: number | null = null;

  /** 読み込んだ録音（組み直しのたびに読み直さない。楽器には AudioBuffer を渡すので、楽器を捨てても録音は残る） */
  private buffers: Buffers | null = null;

  constructor(volume: number, seed?: number, moodBars?: number, private rebuildBars = 180, private readonly voice: BgmVoice = { voice: "sampled", pad: "synth" }, brightness: Brightness = "now", track: BgmTrack = "auto") {
    this.composer = new Composer(seed, moodBars, undefined, brightness);
    this.info = { state: "loading", volume, style: this.composer.style.name, bar: 0, dropped: 0, voice: voice.voice, track: "auto" };
    this.wanted = track;
    this.applyTrack();
  }

  /** 選ばれた曲に替える（曲は頭から。データのない鍵は auto） */
  private applyTrack(): void {
    const piece = PIECES[this.wanted];
    this.player = piece ? new PiecePlayer(piece) : null;
    this.info.track = piece ? this.wanted : "auto";
    this.fadeFrom = null;
  }

  /**
   * 曲を替える（設定の項目・URL の bgmtrack）。鳴っていれば約 1 秒（TRACK_FADE_SEC）で音を下げ、下げ終えた後の小節から新しい曲を頭から鳴らす。
   * まだ鳴らしていなければ、すぐ替える
   */
  setTrack(t: BgmTrack): void {
    if (t === this.wanted) return;
    this.wanted = t;
    const Tone = this.tone;
    if (!Tone || !this.master || Tone.Transport.state !== "started") {
      this.applyTrack();
      return;
    }
    this.fadeFrom = Tone.getContext().rawContext.currentTime;
    this.master.volume.rampTo(-80, TRACK_FADE_SEC);
  }

  /** 選んだ曲（替える途中でも、選ばれた方） */
  get track(): BgmTrack {
    return this.wanted;
  }

  /** 録音を読み込む（失敗したら null：合成音で鳴らす） */
  private async loadBuffers(Tone: ToneNs): Promise<Buffers | null> {
    const one = async (url: string) => (await new Tone.ToneAudioBuffer().load(url)).get()!;
    const many = async (files: Record<string, string>) => new Map(await Promise.all(Object.entries(files).map(async ([n, url]) => [n, await one(url)] as const)));
    try {
      const [piano, glock, kick, snare, hat] = await Promise.all([many(BGM_FILES.piano), many(BGM_FILES.glock), one(BGM_FILES.kick), one(BGM_FILES.snare), one(BGM_FILES.hat)]);
      let organ: Map<string, AudioBuffer> | null = null;
      if (this.voice.pad === "organ") {
        try {
          organ = await many(Object.fromEntries(ORGAN.map((n) => [n, organFile(n)])));
        } catch (e) {
          console.warn("bgm: organ samples not found, the pad stays synth", e);
        }
      }
      return { piano, glock, kick, snare, hat, organ };
    } catch (e) {
      console.warn("bgm: samples could not be loaded, using the synth voice", e);
      return null;
    }
  }

  /** 画面に出す名前（曲を鳴らしていれば曲の名前） */
  get styleLabel(): string {
    if (this.info.track !== "auto") return BGM_TRACK_NAMES[this.info.track];
    return this.composer.style.label;
  }

  /** 対局の出来事（立直・和了・流局）を伝える。次の小節から音楽が変わる */
  cue(c: Cue): void {
    this.composer.cue(c);
  }

  setVolume(v: number): void {
    this.info.volume = Math.max(0, Math.min(1, v));
    this.level();
    this.onChange(this.info);
  }

  private level(): void {
    // 曲を替える途中（音を下げている）は、替え終えた時に今の音量へ戻す
    if (this.fadeFrom !== null) return;
    this.master?.volume.rampTo(this.db, 0.2);
  }

  /** 出口の音量（dB）：消していれば無音 */
  private get db(): number {
    return this.on ? toDb(this.info.volume) : -Infinity;
  }

  /** 消す・戻す。消しているあいだは小節を組み立てない（音の計算もしない）。戻すと続きから鳴る */
  setOn(on: boolean): void {
    if (this.on === on) return;
    this.on = on;
    this.level();
    const Tone = this.tone;
    // まだ読み込み中なら、読み終えたとき（init の最後の resume）に従う
    if (!Tone || !this.graph) return;
    if (on) void this.resume();
    else {
      if (Tone.Transport.state === "started") Tone.Transport.pause();
      this.info.state = "off";
      this.onChange(this.info);
    }
  }

  /** 軽い音色にする・戻す（次の小節から） */
  setLight(on: boolean): void {
    if (this.light === on) return;
    this.light = on;
    this.graph?.setWet(on ? 0.12 : 0.32);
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
  private *build(Tone: ToneNs, master: import("tone").Volume): Generator<void, Graph, void> {
    return this.buffers ? yield* this.buildSampled(Tone, master, this.buffers) : yield* this.buildSynth(Tone, master);
  }

  /**
   * 楽器の録音（VCSL）で鳴らす組。旋律はピアノ、ベースは同じピアノの低い音（高い音を削る）、鐘はグロッケンシュピール、
   * 太鼓はバスドラム・スネア・ハイハットの録音。和音は合成音（既定）かパイプオルガンの録音（?bgmpad=organ）。持続音は合成音のまま
   */
  private *buildSampled(Tone: ToneNs, master: import("tone").Volume, buf: Buffers): Generator<void, Graph, void> {
    // 録音の組は合成音より平均の音の大きさが 2〜3 dB 小さかった（30 秒の録音の RMS、雰囲気 3 つ）ので、出口で 2.5 dB 上げてそろえる
    const trim = new Tone.Volume(2.5).connect(master);
    yield;
    const comp = new Tone.Compressor(-18, 3).connect(trim);
    yield;
    const light = this.light;
    const reverb = new Tone.Reverb({ decay: 3, wet: light ? 0.12 : 0.3 }).connect(comp);
    yield;
    const delay = new Tone.FeedbackDelay({ delayTime: "8n.", feedback: 0.22, wet: 0.12 }).connect(reverb);
    yield;
    const urls = (m: Map<string, AudioBuffer>) => Object.fromEntries(m);
    const padFilter = new Tone.Filter(1800, "lowpass").connect(reverb);
    yield;
    const pad = buf.organ
      ? new Tone.Sampler({ urls: urls(buf.organ), attack: 0.6, release: 2.2, volume: -20 }).connect(padFilter)
      : new Tone.PolySynth(Tone.Synth, { oscillator: { type: "triangle" }, envelope: { attack: 1.2, decay: 0.5, sustain: 0.7, release: 2.5 }, volume: -23 }).connect(padFilter);
    if (pad instanceof Tone.PolySynth) pad.maxPolyphony = 8;
    yield;
    const lead = new Tone.Sampler({ urls: urls(buf.piano), release: 1.2, volume: -8 }).connect(delay);
    yield;
    // 案 c（?bgmtone=c）はグロッケンシュピールを少し増やす：音量 +3 dB、2 拍以上の旋律の音と 1 拍目の音にも重ねる
    const moreBell = this.composer.brightness === "c";
    const bell = new Tone.Sampler({ urls: urls(buf.glock), release: 1.5, volume: moreBell ? -17 : -20 }).connect(reverb);
    yield;
    const bassFilter = new Tone.Filter(700, "lowpass").connect(comp);
    yield;
    const bass = new Tone.Sampler({ urls: urls(buf.piano), release: 0.5, volume: -6 }).connect(bassFilter);
    yield;
    const drumBus = new Tone.Filter(9000, "lowpass").connect(comp);
    yield;
    const kick = new Tone.Sampler({ urls: { C2: buf.kick }, release: 0.2, volume: -8 }).connect(drumBus);
    yield;
    const snare = new Tone.Sampler({ urls: { C2: buf.snare }, release: 0.15, volume: -18 }).connect(drumBus);
    yield;
    const hat = new Tone.Sampler({ urls: { C2: buf.hat }, release: 0.08, volume: -24 }).connect(drumBus);
    yield;
    const drone = new Tone.Synth({ oscillator: { type: "sine" }, envelope: { attack: 1.5, decay: 0, sustain: 1, release: 2 }, volume: -28 }).connect(reverb);
    yield;
    // 曲（pieces/）のピアノ：揺らぎの効果（delay）を通さず、残響だけ。ペダルは音の長さで表すので、離す時間は短め
    const solo = new Tone.Sampler({ urls: urls(buf.piano), release: 0.8, volume: -4 }).connect(reverb);
    yield;
    const f = (m: number) => Tone.Frequency(m, "midi").toFrequency();
    const playPiece = (b: PieceBar, time: number) => {
      const t = Tone.Transport;
      if (Math.abs(t.bpm.value - b.bpm) > 0.01) t.bpm.setValueAtTime(b.bpm, time);
      const q = 60 / b.bpm;
      const at = (x: number) => Math.max(x, Tone.getContext().rawContext.currentTime + 0.005);
      for (const n of b.notes) {
        try {
          solo.triggerAttackRelease(f(n.pitch), n.len * q, at(time + n.at * q), n.vel);
        } catch {
          this.info.dropped++;
        }
      }
    };
    const play = (b: Bar, time: number) => {
      const t = Tone.Transport;
      if (Math.abs(t.bpm.value - b.bpm) > 0.01) t.bpm.setValueAtTime(b.bpm, time);
      const e = 30 / b.bpm;
      const barLen = e * 8;
      const lt = this.light;
      const safe = (fn: () => void) => {
        try {
          fn();
        } catch {
          this.info.dropped++;
        }
      };
      // 録音の楽器は和音が鳴らせる（前の音より後に置く必要はない）。過ぎた時刻は少し先へ寄せる
      const at = (x: number) => Math.max(x, Tone.getContext().rawContext.currentTime + 0.005);
      safe(() => pad.triggerAttackRelease((lt ? b.chord.slice(0, 3) : b.chord).map(f), barLen * 0.98, at(time), b.cadence ? 0.55 : 0.4));
      for (const n of b.bass) safe(() => bass.triggerAttackRelease(f(n.midi), n.len * e * 0.9, at(time + n.step * e), n.vel));
      const swing = (s: number) => (s % 2 ? e * 0.12 : 0);
      for (const n of b.melody) {
        const x = time + n.step * e + swing(n.step);
        safe(() => lead.triggerAttackRelease(f(n.midi), n.len * e * 0.95, at(x), n.vel));
        if ((n.len >= 3 || (moreBell && (n.len >= 2 || n.step === 0))) && !lt) safe(() => bell.triggerAttackRelease(f(n.midi + 12), e * 2, at(x), n.vel * 0.6));
      }
      for (let i = 0; i < 8; i++) {
        const x = time + i * e + swing(i);
        if (b.kick[i]) safe(() => kick.triggerAttackRelease("C2", e, at(x), b.kick[i]));
        if (b.snare[i]) safe(() => snare.triggerAttackRelease("C2", e / 2, at(x), b.snare[i]));
        if (b.hat[i] && !lt) safe(() => hat.triggerAttackRelease("C2", e / 4, at(x), b.hat[i]));
      }
      const pedal = b.pedal;
      if (pedal !== null && !lt) safe(() => drone.triggerAttackRelease(f(pedal), barLen, at(time), 0.5));
      if (b.cadence) safe(() => bell.triggerAttackRelease(f(b.chord[0]! + 24), barLen, at(time + e * 2), 0.5));
    };
    const parts = [trim, comp, reverb, delay, padFilter, pad, lead, bell, bassFilter, bass, drumBus, kick, snare, hat, drone, solo];
    return { play, playPiece, dispose: () => parts.forEach((x) => x.dispose()), setWet: (v) => reverb.wet.rampTo(v, 1), light };
  }

  /** 合成音の組（?bgm=synth、録音が読めないとき） */
  private *buildSynth(Tone: ToneNs, master: import("tone").Volume): Generator<void, Graph, void> {
    const comp = new Tone.Compressor(-18, 3).connect(master);
    yield;
    // 残響（ConvolverNode。作るのは組み直しのときだけで、鳴らしている間の計算は軽い）
    const light = this.light;
    const reverb = new Tone.Reverb({ decay: 3, wet: light ? 0.12 : 0.32 }).connect(comp);
    yield;
    const delay = new Tone.FeedbackDelay({ delayTime: "8n.", feedback: 0.28, wet: 0.18 }).connect(reverb);
    yield;
    const padFilter = new Tone.Filter(1400, "lowpass").connect(reverb);
    yield;
    const pad = new Tone.PolySynth(Tone.Synth, {
      // 配信の PC の負荷を軽くするため、発振器は1つずつ（fat 系は声ごとに倍になる）
      oscillator: { type: "triangle" },
      envelope: { attack: 1.2, decay: 0.5, sustain: 0.7, release: 2.5 },
      volume: -21,
    }).connect(padFilter);
    yield;
    pad.maxPolyphony = 8;
    const lead = new Tone.Synth({ oscillator: { type: "triangle" }, envelope: { attack: 0.01, decay: 0.35, sustain: 0.25, release: 1.1 }, volume: -15 }).connect(delay);
    yield;
    const bell = new Tone.FMSynth({ harmonicity: 3.01, modulationIndex: 6, envelope: { attack: 0.005, decay: 1.4, sustain: 0, release: 1.4 }, volume: -27 }).connect(reverb);
    yield;
    const bass = new Tone.MonoSynth({ oscillator: { type: "sine" }, filter: { Q: 1, type: "lowpass" }, envelope: { attack: 0.02, decay: 0.4, sustain: 0.5, release: 0.6 }, filterEnvelope: { attack: 0.01, decay: 0.2, sustain: 0.4, baseFrequency: 120, octaves: 2 }, volume: -13 }).connect(comp);
    yield;
    const drumBus = new Tone.Filter(7000, "lowpass").connect(comp);
    yield;
    const kick = new Tone.MembraneSynth({ pitchDecay: 0.04, octaves: 5, envelope: { attack: 0.001, decay: 0.35, sustain: 0 }, volume: -15 }).connect(drumBus);
    yield;
    const snare = new Tone.NoiseSynth({ noise: { type: "pink" }, envelope: { attack: 0.002, decay: 0.16, sustain: 0 }, volume: -28 }).connect(new Tone.Filter(1800, "bandpass").connect(drumBus));
    yield;
    const hat = new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.04, sustain: 0 }, volume: -34 }).connect(new Tone.Filter(8000, "highpass").connect(drumBus));
    yield;
    const drone = new Tone.Synth({ oscillator: { type: "sine" }, envelope: { attack: 1.5, decay: 0, sustain: 1, release: 2 }, volume: -26 }).connect(reverb);
    yield;
    // 曲（pieces/）の合成音のピアノの代わり（録音が読めないとき・?bgm=synth）
    const solo = new Tone.PolySynth(Tone.Synth, { oscillator: { type: "triangle" }, envelope: { attack: 0.005, decay: 0.8, sustain: 0.2, release: 0.8 }, volume: -12 }).connect(reverb);
    solo.maxPolyphony = 16;
    yield;

    const f = (m: number) => Tone.Frequency(m, "midi").toFrequency();
    const playPiece = (b: PieceBar, time: number) => {
      const t = Tone.Transport;
      if (Math.abs(t.bpm.value - b.bpm) > 0.01) t.bpm.setValueAtTime(b.bpm, time);
      const q = 60 / b.bpm;
      const at = (x: number) => Math.max(x, Tone.getContext().rawContext.currentTime + 0.005);
      for (const n of b.notes) {
        try {
          solo.triggerAttackRelease(f(n.pitch), n.len * q, at(time + n.at * q), n.vel);
        } catch {
          this.info.dropped++;
        }
      }
    };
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
    const parts = [comp, reverb, delay, padFilter, pad, lead, bell, bass, drumBus, kick, snare, hat, drone, solo];
    return { play, playPiece, dispose: () => parts.forEach((x) => x.dispose()), setWet: (v) => reverb.wet.rampTo(v, 1), light };
  }

  /** 次の組を、空いた時に部品を 1 つずつ作る（1 つずつを measure で測る：bgm-build） */
  private prepare(Tone: ToneNs, master: import("tone").Volume): void {
    const gen = (this.making = this.build(Tone, master));
    const step = () => {
      if (this.making !== gen) return;
      const r = this.measure("bgm-build", () => gen.next());
      if (r.done) {
        this.next = r.value;
        this.making = null;
      } else idle(step);
    };
    idle(step);
  }

  /** 作っておいた組と入れ替える。作った後で軽い音色が切り替わっていたら、残響の濃さを今に合わせる（setLight と同じ値） */
  private swap(): void {
    const old = this.graph;
    const g = this.next!;
    this.graph = g;
    this.next = null;
    this.swapDue = false;
    if (g.light !== this.light) g.setWet(this.light ? 0.12 : 0.32);
    this.rebuilds++;
    window.setTimeout(() => old?.dispose(), 6000);
  }

  async init(): Promise<void> {
    // AudioContext は効果音（se.ts）と同じものを 1 回だけ作る（tone.ts）
    const Tone = (this.tone = await loadTone());
    const master = (this.master = new Tone.Volume(this.db).toDestination());
    if (this.voice.voice === "sampled") {
      this.buffers = await this.loadBuffers(Tone);
      if (!this.buffers) this.info.voice = "synth";
    }
    // 最初の組は鳴らし始める前にまとめて作る（小節の予約の外）
    this.graph = drain(this.build(Tone, master));
    // 曲は最初の小節のテンポで始める（PiecePlayer を進めない）
    Tone.Transport.bpm.value = this.player ? this.player.piece.tempo[0]![1] : this.composer.tempo;
    Tone.Transport.scheduleRepeat((time) => {
      // 1 小節を組み立てて音を予約する（画面の処理を止めていないかを measure で測る、STREAM_UI §3.10）
      const b = this.measure("bgm-bar", () => {
        // rebuildBars 小節ごとに楽器を組み直す（古い方は 6 秒後、鳴り終わってから捨てる）。新しい組は PREPARE_BARS 小節前から、
        // 空いた時に部品を 1 つずつ作っておき、ここでは入れ替えるだけ（ここで 15 の部品を一度に作ると、組み直した小節は
        // 手元で最長 80ms・OBS の中で一度 753ms 画面を止めた。2026-12-23 オーナー）。まだできていなければ、ここでは作らず、できた後の小節で入れ替える
        const k = this.barsPlayed % this.rebuildBars;
        if (this.barsPlayed > 0 && k === this.rebuildBars - PREPARE_BARS && !this.making && !this.next && this.master) this.prepare(Tone, this.master);
        if (this.barsPlayed > 0 && k === 0) this.swapDue = true;
        if (this.swapDue && this.next) this.swap();
        this.barsPlayed++;
        // 曲を替える途中：音を下げ終えた後の最初の小節で替え、音量を戻す（新しい曲は頭から）
        if (this.fadeFrom !== null && time >= this.fadeFrom + TRACK_FADE_SEC) {
          this.applyTrack();
          this.master?.volume.cancelScheduledValues(time);
          this.master?.volume.setValueAtTime(-80, time);
          this.master?.volume.linearRampToValueAtTime(this.db === -Infinity ? -80 : this.db, time + 0.05);
        }
        if (this.player) {
          const pb = this.player.next();
          this.graph?.playPiece(pb, time);
          return { index: pb.bar, style: this.wanted };
        }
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

  /** 鳴っている音を、ほかの録音の出口にもつなぐ（効果音と混ぜて録って確かめる用。se.ts の recordingStream） */
  connectRecorder(dest: AudioNode): void {
    this.master?.connect(dest);
  }

  /** 音を出し始める（ブラウザが止めていれば blocked のまま。操作のときにもう一度呼ぶ） */
  async resume(): Promise<void> {
    const Tone = this.tone;
    if (!Tone) return;
    if (!this.on) {
      this.info.state = "off";
      this.onChange(this.info);
      return;
    }
    if (Tone.getContext().state !== "running") {
      // 操作なしの start は、許されていない環境では止まったまま返る（待たない）
      void Tone.start();
      await new Promise((r) => setTimeout(r, 300));
    }
    // 待っている間に消されたら鳴らさない
    if (!this.on) return;
    if (Tone.getContext().state === "running") {
      if (Tone.Transport.state !== "started") Tone.Transport.start("+0.1");
      this.info.state = "playing";
    } else this.info.state = "blocked";
    this.onChange(this.info);
  }
}
