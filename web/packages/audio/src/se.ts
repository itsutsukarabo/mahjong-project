// 効果音（STREAM_UI §3.11。2026-12-11 オーナー）：打牌・和了（ツモ・ロン）と、立直・鳴き（チー・ポン・槓）・北抜き・流局。
// 配信で一日中流すので、打牌（0.5 秒ごと）は控えめで短く、和了は少し目立たせる。音量は BGM と別（?sevol=、?se=0 で消す）。
// 音色は 2 つ：既定は楽器の録音（VCSL、CC0。sounds/se/vcsl/、出典は SOURCES.md）、?se=synth はブラウザの中で作る合成音（自前の音）。
// 他のゲームの効果音は使わない・真似しない（木の音・鐘の音の一般的な音だけ）。
// 音の土台（AudioContext）は BGM と同じ（tone.ts）。BGM が止められていても、操作の後に BGM と一緒に鳴り始める
import { type ToneNs, loadTone, toDb } from "./tone";
import { SE_FILES } from "./files";

export type SeKind = "dahai" | "naki" | "riichi" | "kita" | "hora" | "ryukyoku";
export type SeVoice = "sampled" | "synth";

/**
 * 場面ごとの音量（効果音の主の音量からの dB）。録音は最大を -3 dBFS にそろえてある。
 * BGM（主の音量 35%）の平均（RMS）約 -27 dBFS に対し、打牌は小さく短く、和了は BGM の山（約 -9 dBFS）の少し下まで
 */
export const SE_LEVEL: Record<SeVoice, Record<SeKind, number>> = {
  sampled: { dahai: -11, naki: -3, riichi: -2, kita: -8, hora: -4, ryukyoku: -6 },
  synth: { dahai: -11, naki: -4, riichi: -2, kita: -12, hora: 6, ryukyoku: -5 },
};

export interface SeState {
  /** off：?se=0、loading：読み込み中、ready：鳴らせる（音の土台が止められていれば鳴らない） */
  state: "off" | "loading" | "ready";
  voice: SeVoice;
  volume: number;
  /** 鳴らした数（場面ごと。テスト・確かめる用） */
  played: Record<SeKind, number>;
}

type Voices = Record<SeKind, (t: number) => void> & { dispose: () => void };

export class Se {
  private tone: ToneNs | null = null;
  private master: import("tone").Volume | null = null;
  private voices: Voices | null = null;
  readonly info: SeState;
  /** 消しているあいだは鳴らさない（setOn） */
  private on = true;

  constructor(volume: number, voice: SeVoice) {
    this.info = { state: "loading", voice, volume, played: { dahai: 0, naki: 0, riichi: 0, kita: 0, hora: 0, ryukyoku: 0 } };
  }

  async init(): Promise<void> {
    const Tone = (this.tone = await loadTone());
    this.master = new Tone.Volume(this.db).toDestination();
    // 鐘の余韻が重なっても割れないように、軽く抑える
    const out = new Tone.Compressor(-12, 3).connect(this.master);
    if (this.info.voice === "sampled") {
      const v = await this.sampled(Tone, out);
      if (v) this.voices = v;
      else this.info.voice = "synth";
    }
    this.voices ??= this.synth(Tone, out);
    this.info.state = "ready";
  }

  /** 鳴らす（音の土台が止められているときは鳴らさない。鳴らしたら played を数える） */
  play(kind: SeKind): void {
    const Tone = this.tone;
    if (!this.on || !Tone || !this.voices || Tone.getContext().state !== "running") return;
    try {
      // 画面と合わせるため、先取り（lookAhead）しないで今すぐ
      this.voices[kind](Tone.immediate() + 0.01);
      this.info.played[kind]++;
    } catch (e) {
      console.warn("se", kind, e);
    }
  }

  /** 音の土台を動かす（普通のブラウザは操作の後でないと鳴らせない。BGM を消しているときに、最初の操作で呼ぶ） */
  async resume(): Promise<void> {
    const Tone = this.tone ?? (await loadTone());
    if (Tone.getContext().state !== "running") await Tone.start();
  }

  /** 消す・戻す（消した時点で鳴っている余韻も止める） */
  setOn(on: boolean): void {
    this.on = on;
    this.level();
  }

  setVolume(v: number): void {
    this.info.volume = v;
    this.level();
  }

  private level(): void {
    this.master?.volume.rampTo(this.db, 0.1);
  }

  /** 出口の音量（dB）：消していれば無音 */
  private get db(): number {
    return this.on ? toDb(this.info.volume) : -Infinity;
  }

  /** 鳴っている音の MediaStream（録音して確かめる用）。BGM を渡すと BGM も混ぜる（OBS が取り込む音と同じ） */
  recordingStream(bgm?: { connectRecorder(dest: AudioNode): void }): MediaStream | null {
    const Tone = this.tone;
    if (!Tone || !this.master) return null;
    const dest = Tone.getContext().createMediaStreamDestination();
    this.master.connect(dest);
    bgm?.connectRecorder(dest);
    return dest.stream;
  }

  /** 楽器の録音（VCSL）：打牌は木の音（ウッドブロック）、鳴きは木の太鼓（スリットドラム）2 つ、立直・北抜き・和了・流局は鐘（ハンドチャイム） */
  private async sampled(Tone: ToneNs, out: import("tone").ToneAudioNode): Promise<Voices | null> {
    const one = async (name: string) => (await new Tone.ToneAudioBuffer().load(name)).get()!;
    try {
      const [wood, log, chimes] = await Promise.all([
        one(SE_FILES.wood),
        one(SE_FILES.log),
        Promise.all(Object.entries(SE_FILES.chimes).map(async ([n, url]) => [n, await one(url)] as const)),
      ]);
      const L = SE_LEVEL.sampled;
      const gain = (db: number) => new Tone.Volume(db).connect(out);
      const woodS = new Tone.Sampler({ urls: { C4: wood }, release: 0.05 }).connect(gain(L.dahai));
      const logS = new Tone.Sampler({ urls: { C4: log }, release: 0.1 }).connect(gain(L.naki));
      const chime = (db: number) => new Tone.Sampler({ urls: Object.fromEntries(chimes), release: 0.6 }).connect(gain(db));
      const riichiS = chime(L.riichi);
      const kitaS = chime(L.kita);
      const horaS = chime(L.hora);
      const ryuS = chime(L.ryukyoku);
      // 打牌は毎回同じ音だと機械的なので、高さを 3 通りで少しだけ変える（順番に。乱数は使わない）
      let k = 0;
      const WOOD = ["C4", "C#4", "B3"];
      return {
        dahai: (t) => woodS.triggerAttackRelease(WOOD[k++ % 3]!, 0.2, t, 0.8),
        naki: (t) => {
          logS.triggerAttackRelease("C4", 0.3, t, 0.9);
          logS.triggerAttackRelease("F4", 0.3, t + 0.11, 0.8);
        },
        riichi: (t) => {
          riichiS.triggerAttackRelease("E5", 1.2, t, 0.8);
          riichiS.triggerAttackRelease("B5", 1.6, t + 0.14, 0.8);
        },
        kita: (t) => kitaS.triggerAttackRelease("E6", 0.8, t, 0.6),
        hora: (t) => {
          ["C5", "E5", "G5", "C6"].forEach((n, i) => horaS.triggerAttackRelease(n, 2.2, t + i * 0.09, 0.85));
          horaS.triggerAttackRelease("C4", 2.6, t, 0.6);
        },
        ryukyoku: (t) => {
          ryuS.triggerAttackRelease("E4", 1.6, t, 0.7);
          ryuS.triggerAttackRelease("C4", 2.2, t + 0.32, 0.7);
        },
        dispose: () => [woodS, logS, riichiS, kitaS, horaS, ryuS].forEach((x) => x.dispose()),
      };
    } catch (e) {
      console.warn("se: samples could not be loaded, using the synth voice", e);
      return null;
    }
  }

  /** 合成音（自前の音）：打牌は短い木の音（膜の音と、帯を絞った雑音）、鳴きは低い木の音 2 つ、立直・北抜き・和了・流局は鐘（FM） */
  private synth(Tone: ToneNs, out: import("tone").ToneAudioNode): Voices {
    const L = SE_LEVEL.synth;
    const gain = (db: number) => new Tone.Volume(db).connect(out);
    const tok = new Tone.MembraneSynth({ pitchDecay: 0.006, octaves: 2.5, envelope: { attack: 0.001, decay: 0.07, sustain: 0, release: 0.02 } }).connect(gain(L.dahai));
    const clickF = new Tone.Filter(3200, "bandpass").connect(gain(L.dahai - 10));
    const click = new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.018, sustain: 0, release: 0.01 } }).connect(clickF);
    const knock = new Tone.MembraneSynth({ pitchDecay: 0.01, octaves: 2, envelope: { attack: 0.001, decay: 0.12, sustain: 0, release: 0.05 } }).connect(gain(L.naki));
    const bell = (db: number) =>
      new Tone.PolySynth(Tone.FMSynth, {
        harmonicity: 3.01,
        modulationIndex: 6,
        oscillator: { type: "sine" },
        envelope: { attack: 0.002, decay: 1.2, sustain: 0, release: 0.8 },
        modulation: { type: "sine" },
        modulationEnvelope: { attack: 0.002, decay: 0.4, sustain: 0, release: 0.4 },
      }).connect(gain(db));
    const riichiS = bell(L.riichi);
    const kitaS = bell(L.kita);
    const horaS = bell(L.hora);
    const ryuS = new Tone.PolySynth(Tone.Synth, { oscillator: { type: "triangle" }, envelope: { attack: 0.01, decay: 1.4, sustain: 0, release: 0.6 } }).connect(gain(L.ryukyoku));
    let k = 0;
    const TOK = ["A3", "A#3", "G#3"];
    return {
      dahai: (t) => {
        tok.triggerAttackRelease(TOK[k++ % 3]!, 0.05, t, 0.8);
        click.triggerAttackRelease(0.02, t, 0.6);
      },
      naki: (t) => {
        knock.triggerAttackRelease("E3", 0.08, t, 0.9);
        knock.triggerAttackRelease("A3", 0.08, t + 0.11, 0.8);
      },
      riichi: (t) => {
        riichiS.triggerAttackRelease("E5", 0.9, t, 0.7);
        riichiS.triggerAttackRelease("B5", 1.2, t + 0.14, 0.7);
      },
      kita: (t) => kitaS.triggerAttackRelease("E6", 0.5, t, 0.5),
      hora: (t) => {
        ["C5", "E5", "G5", "C6"].forEach((n, i) => horaS.triggerAttackRelease(n, 1.6, t + i * 0.09, 0.7));
        horaS.triggerAttackRelease("C4", 2, t, 0.5);
      },
      ryukyoku: (t) => {
        ryuS.triggerAttackRelease("E4", 1.2, t, 0.6);
        ryuS.triggerAttackRelease("C4", 1.8, t + 0.32, 0.6);
      },
      dispose: () => [tok, click, clickF, knock, riichiS, kitaS, horaS, ryuS].forEach((x) => x.dispose()),
    };
  }
}
