// 楽器の録音（VCSL、CC0。出典は sounds/*/vcsl/SOURCES.md、docs/spec/ASSETS.md）の場所。
// new URL(…, import.meta.url) は Vite がそのまま束ねる（使う画面の dist に写して URL にする）ので、画面の側に public の写しや設定は要らない。
// 読むのは BGM・効果音を使うときだけ。文字列は書き換えずに並べる（名前を変数で組み立てると束ねられない）。
export const BGM_FILES = {
  piano: {
    "C2": new URL("../sounds/bgm/vcsl/piano_C2.ogg", import.meta.url).href,
    "E2": new URL("../sounds/bgm/vcsl/piano_E2.ogg", import.meta.url).href,
    "G#2": new URL("../sounds/bgm/vcsl/piano_Gs2.ogg", import.meta.url).href,
    "C3": new URL("../sounds/bgm/vcsl/piano_C3.ogg", import.meta.url).href,
    "E3": new URL("../sounds/bgm/vcsl/piano_E3.ogg", import.meta.url).href,
    "G#3": new URL("../sounds/bgm/vcsl/piano_Gs3.ogg", import.meta.url).href,
    "C4": new URL("../sounds/bgm/vcsl/piano_C4.ogg", import.meta.url).href,
    "E4": new URL("../sounds/bgm/vcsl/piano_E4.ogg", import.meta.url).href,
    "G#4": new URL("../sounds/bgm/vcsl/piano_Gs4.ogg", import.meta.url).href,
    "C5": new URL("../sounds/bgm/vcsl/piano_C5.ogg", import.meta.url).href,
    "E5": new URL("../sounds/bgm/vcsl/piano_E5.ogg", import.meta.url).href,
    "G#5": new URL("../sounds/bgm/vcsl/piano_Gs5.ogg", import.meta.url).href,
    "C6": new URL("../sounds/bgm/vcsl/piano_C6.ogg", import.meta.url).href,
  },
  glock: {
    "G4": new URL("../sounds/bgm/vcsl/glock_G4.ogg", import.meta.url).href,
    "C5": new URL("../sounds/bgm/vcsl/glock_C5.ogg", import.meta.url).href,
    "G5": new URL("../sounds/bgm/vcsl/glock_G5.ogg", import.meta.url).href,
    "C6": new URL("../sounds/bgm/vcsl/glock_C6.ogg", import.meta.url).href,
    "G6": new URL("../sounds/bgm/vcsl/glock_G6.ogg", import.meta.url).href,
    "C7": new URL("../sounds/bgm/vcsl/glock_C7.ogg", import.meta.url).href,
  },
  kick: new URL("../sounds/bgm/vcsl/kick.ogg", import.meta.url).href,
  snare: new URL("../sounds/bgm/vcsl/snare.ogg", import.meta.url).href,
  hat: new URL("../sounds/bgm/vcsl/hat.ogg", import.meta.url).href,
} as const;

export const SE_FILES = {
  wood: new URL("../sounds/se/vcsl/wood.ogg", import.meta.url).href,
  log: new URL("../sounds/se/vcsl/logdrum_lo.ogg", import.meta.url).href,
  chimes: {
    "C3": new URL("../sounds/se/vcsl/chime_C3.ogg", import.meta.url).href,
    "C4": new URL("../sounds/se/vcsl/chime_C4.ogg", import.meta.url).href,
    "E4": new URL("../sounds/se/vcsl/chime_E4.ogg", import.meta.url).href,
    "C5": new URL("../sounds/se/vcsl/chime_C5.ogg", import.meta.url).href,
    "E5": new URL("../sounds/se/vcsl/chime_E5.ogg", import.meta.url).href,
    "G#5": new URL("../sounds/se/vcsl/chime_Gs5.ogg", import.meta.url).href,
    "C6": new URL("../sounds/se/vcsl/chime_C6.ogg", import.meta.url).href,
  },
} as const;
