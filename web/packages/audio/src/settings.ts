// 音の設定（GAME_UI §8.6-2、2026-12-13 オーナー）：BGM と効果音を別々に、消す・音量（0〜100）。
// 覚えるのはその PC の localStorage だけ。使えない環境（OBS の設定・プライベートの窓・file://）でも落ちず、その場だけの設定として動く。

export type AudioChannel = "bgm" | "se";
export interface ChannelSettings {
  /** false：消している（音量の値は残す） */
  on: boolean;
  /** 0〜100 */
  volume: number;
}
export type AudioPrefs = Record<AudioChannel, ChannelSettings>;
type Patch = Partial<Record<AudioChannel, Partial<ChannelSettings>>>;

/** 配信の音量（どちらも 35）。対戦の既定は画面の側で渡す */
export const DEFAULT_PREFS: AudioPrefs = { bgm: { on: true, volume: 35 }, se: { on: true, volume: 35 } };
const CHANNELS: AudioChannel[] = ["bgm", "se"];

const clamp = (v: number): number => Math.max(0, Math.min(100, Math.round(v)));

/** 保存した文から、形の正しい欄だけを読む（壊れた値・知らない欄は捨てる） */
export function parsePatch(text: string | null): Patch {
  const out: Patch = {};
  if (!text) return out;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return out;
  }
  for (const c of CHANNELS) {
    const x = (raw as Record<string, unknown> | null)?.[c] as Partial<ChannelSettings> | undefined;
    if (!x || typeof x !== "object") continue;
    out[c] = {
      ...(typeof x.on === "boolean" ? { on: x.on } : {}),
      ...(typeof x.volume === "number" && Number.isFinite(x.volume) ? { volume: clamp(x.volume) } : {}),
    };
  }
  return out;
}

export type PrefsStorage = Pick<Storage, "getItem" | "setItem">;
/** この PC の localStorage（触るだけで例外になる環境では null） */
function localStore(): PrefsStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * 1 つの画面の音の設定。効く順：今の操作 → fixed（URL の引数など、その回だけの値。保存しない）→ 保存した値 → defaults。
 * screen は画面の名前（"stream"・"game"）。画面ごとに別に覚える（同じ PC で配信と対戦の音量は別）
 */
export class AudioSettings {
  readonly key: string;
  private saved: Patch;
  private now: AudioPrefs;
  private listeners = new Set<(p: AudioPrefs) => void>();

  constructor(
    screen: string,
    defaults: AudioPrefs = DEFAULT_PREFS,
    fixed: Patch = {},
    private readonly storage: PrefsStorage | null = localStore(),
  ) {
    this.key = `mj-audio:${screen}`;
    let text: string | null = null;
    try {
      text = storage?.getItem(this.key) ?? null;
    } catch {
      // 読めなければ既定のまま
    }
    this.saved = parsePatch(text);
    const of = (c: AudioChannel): ChannelSettings => {
      const x = { ...defaults[c], ...this.saved[c], ...fixed[c] };
      return { on: x.on, volume: clamp(x.volume) };
    };
    this.now = { bgm: of("bgm"), se: of("se") };
  }

  get(): AudioPrefs {
    return { bgm: { ...this.now.bgm }, se: { ...this.now.se } };
  }

  /** 変えて、変えた欄だけを覚える（URL で指定した値は、人が変えるまで保存しない） */
  set(channel: AudioChannel, patch: Partial<ChannelSettings>): void {
    const p: Partial<ChannelSettings> = {
      ...(patch.on !== undefined ? { on: patch.on } : {}),
      ...(patch.volume !== undefined && Number.isFinite(patch.volume) ? { volume: clamp(patch.volume) } : {}),
    };
    this.now[channel] = { ...this.now[channel], ...p };
    this.saved[channel] = { ...this.saved[channel], ...p };
    try {
      this.storage?.setItem(this.key, JSON.stringify(this.saved));
    } catch {
      // 保存できなければ、この画面を開いている間だけ効く
    }
    for (const f of [...this.listeners]) f(this.get());
  }

  /** 変わったら呼ぶ。返る関数でやめる */
  onChange(f: (p: AudioPrefs) => void): () => void {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }
}
