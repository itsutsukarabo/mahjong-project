// BGM（bgm.ts）と効果音（se.ts）が同じ音の土台（Tone.js の AudioContext）を使うための入口。
// どちらが先に読んでも、AudioContext は 1 回だけ作る（STREAM_UI §3.9・§3.11）。
export type ToneNs = typeof import("tone");

let made: Promise<ToneNs> | null = null;

/** Tone.js を読み、ブラウザそのものの AudioContext を 1 回だけ渡す */
export function loadTone(): Promise<ToneNs> {
  made ??= import("tone").then((Tone) => {
    // ブラウザそのものの AudioContext を渡す。Tone.js の既定（standardized-audio-context の包み）は、音ごとに作る
    // 音源の付属の物（AudioParam の包み・Set・WeakMap）が解放されず、JS のヒープが 1 分に約 0.35MB ずつ増え続けた（STREAM_UI §3.10）
    Tone.setContext(new Tone.Context(new AudioContext({ latencyHint: "playback" })));
    // 遅れて鳴るより、少し先まで決めて安定させる（配信の PC の負荷が高くても途切れにくい。効果音は Tone.immediate() で先取りしない）
    Tone.getContext().lookAhead = 0.2;
    return Tone;
  });
  return made;
}

/** 音量（0〜1）を dB に */
export const toDb = (v: number): number => (v <= 0.001 ? -Infinity : 20 * Math.log10(v));
