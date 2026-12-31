// 画面の音（BGM と効果音）の入口。設定（AudioSettings）に合わせて、消す・戻す・音量を変える。
// 消しているものは作らない：Tone.js も録音も、初めて鳴らすことになったときに読む
import type { TableView } from "@mj/log-types";
import { Bgm, type BgmVoice } from "./bgm";
import type { Brightness } from "./composer";
import { soundsBetween } from "./events";
import { Se, type SeVoice } from "./se";
import type { AudioPrefs, AudioSettings } from "./settings";

export interface BgmOptions {
  seed?: number;
  /** 雰囲気が替わる小節の数・楽器を組み直す小節の数（既定 180） */
  moodBars?: number;
  rebuildBars?: number;
  voice?: BgmVoice;
  brightness?: Brightness;
}

export interface SoundOptions {
  /** false：この画面では使わない（設定にかかわらず読まない） */
  bgm?: BgmOptions | false;
  se?: { voice?: SeVoice } | false;
  /** BGM を作ったとき（鳴り始める前）・鳴らせなかったとき */
  onBgm?: (b: Bgm) => void;
  onBgmError?: (e: unknown) => void;
}

export class Sound {
  bgm: Bgm | null = null;
  se: Se | null = null;
  private readonly off: () => void;

  /** 作ると、設定で「鳴らす」になっているものを読み始める。普通のブラウザは最初の操作の後に鳴り始める */
  constructor(readonly settings: AudioSettings, private readonly opts: SoundOptions = {}) {
    this.off = settings.onChange((p) => this.apply(p));
    this.apply(settings.get());
    for (const ev of ["pointerdown", "keydown"]) window.addEventListener(ev, this.wake);
  }

  /** 卓の状態が 1 つ進んだとき：効果音を鳴らし、BGM に立直・和了・流局を伝える */
  event(prev: TableView, next: TableView): void {
    const s = soundsBetween(prev, next);
    if (s.bgm) this.bgm?.cue(s.bgm);
    if (s.se) this.se?.play(s.se);
  }

  /** 画面を閉じるとき：聞くのをやめて消す（設定は変えない） */
  stop(): void {
    this.off();
    for (const ev of ["pointerdown", "keydown"]) window.removeEventListener(ev, this.wake);
    this.bgm?.setOn(false);
    this.se?.setOn(false);
  }

  /** 操作の後でないと音を出せないブラウザで、操作のたびに呼ぶ（動いていれば何もしない） */
  private readonly wake = (): void => {
    if (this.bgm?.info.state === "blocked") void this.bgm.resume();
    else if (this.se && this.settings.get().se.on && (!this.bgm || !this.settings.get().bgm.on)) void this.se.resume();
  };

  private apply(p: AudioPrefs): void {
    const { bgm, se } = this.opts;
    if (bgm !== false) {
      if (!this.bgm && p.bgm.on) {
        const o = bgm ?? {};
        const b = (this.bgm = new Bgm(p.bgm.volume / 100, o.seed, o.moodBars, o.rebuildBars, o.voice, o.brightness, this.settings.track()));
        this.opts.onBgm?.(b);
        b.init().catch((e) => {
          console.warn("bgm", e);
          this.opts.onBgmError?.(e);
        });
      } else if (this.bgm) {
        this.bgm.setOn(p.bgm.on);
        this.bgm.setTrack(this.settings.track());
        if (this.bgm.info.volume !== p.bgm.volume / 100) this.bgm.setVolume(p.bgm.volume / 100);
      }
    }
    if (se !== false) {
      if (!this.se && p.se.on) {
        this.se = new Se(p.se.volume / 100, se?.voice ?? "sampled");
        this.se.init().catch((e) => console.warn("se", e));
      } else if (this.se) {
        this.se.setOn(p.se.on);
        if (this.se.info.volume !== p.se.volume / 100) this.se.setVolume(p.se.volume / 100);
      }
    }
  }
}
