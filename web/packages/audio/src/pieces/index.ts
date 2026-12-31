// BGM のピアノ曲（オーナー 2027-01-01、STREAM_UI §3.9）：作曲はパブリックドメインの 3 曲を、IMSLP の Public Domain の古い版から自前で打ち込んだもの。
// 鳴らすのは VCSL のピアノの録音（sounds/bgm/vcsl/）だけ。録音・ネットの MIDI・他人の打ち込みは使わない。版と頁は docs/spec/ASSETS.md と sounds/bgm/pieces/SOURCES.md
import { BACH_846 } from "./bach-846";
import { CHOPIN_28_4 } from "./chopin-28-4";
import { SCHUMANN_TRAUMEREI } from "./schumann-traumerei";

// 選ぶ鍵：auto（composer.ts がその場で作る。今までどおり）と 3 曲。曲を選ぶと composer の代わりにその曲を頭から最後まで鳴らし、短い間を置いて繰り返す

/** 曲の 1 音。時刻と長さは 4 分音符を 1 とした拍（曲の頭から）。ペダルは音の長さで表す（ペダルの記号は持たない） */
export interface PieceNote {
  /** 元の版の小節の番号（1 から。打ち込みと写しを 1 小節ずつ突き合わせるため。start はこの小節の中） */
  bar: number;
  /** 繰り返しの記号で同じ小節を 2 回鳴らす曲の、何回目か（既定 1）。start は Piece.form の中のその回の小節 */
  pass?: number;
  /** MIDI の音の高さ（中央のド ＝ 60） */
  pitch: number;
  start: number;
  len: number;
  /** 強さ 0〜1。p〜mp の範囲（PIECE_VEL）に収める */
  vel: number;
}

export interface Piece {
  id: Exclude<BgmTrack, "auto">;
  composer: string;
  title: string;
  /** 1 小節の拍の数（4 分音符を 1。3 曲とも 4） */
  beatsPerBar: number;
  /** データの最初の小節の、元の版の小節の番号（既定 1。弱起の曲は 0 で、弱起を 1 小節分に広げて最後の拍に置く） */
  firstBar?: number;
  /** 鳴らす小節の順（元の版の番号）。繰り返しの記号のある曲だけ（既定は firstBar から順に 1 つずつ） */
  form?: number[];
  /** 小節ごとのテンポ（4 分音符／分）。[小節の番号（0 から）, テンポ] を小節の順に。最初の小節は 0。次の行の小節の前まで同じテンポ */
  tempo: [number, number][];
  /** 曲の長さ（拍。最後の音の終わりではなく、最後の小節の終わり） */
  beats: number;
  notes: PieceNote[];
}

export const BGM_TRACKS = ["auto", "chopin-28-4", "bach-846", "schumann-traumerei"] as const;
export type BgmTrack = (typeof BGM_TRACKS)[number];

/** 設定の項目に出す名前 */
export const BGM_TRACK_NAMES: Record<BgmTrack, string> = {
  auto: "自動（その場で作曲）",
  "chopin-28-4": "ショパン：前奏曲 ホ短調 作品28 第4番",
  "bach-846": "バッハ：平均律クラヴィーア曲集 第1巻 前奏曲 第1番 ハ長調 BWV 846",
  "schumann-traumerei": "シューマン：子供の情景 作品15 第7曲 トロイメライ",
};

/** p〜mp の強さの範囲（VCSL のピアノの Sampler の velocity。テストで全部の音を確かめる） */
export const PIECE_VEL = { min: 0.2, max: 0.5 } as const;
/** 曲の終わりから次の頭までの間（秒）。小節の長さで切り上げる */
export const PIECE_GAP_SEC = 4;

/** 打ち込み終えた曲（打ち込みの元の写しを確かめてから足す。足すまでは、選んでも auto で鳴る） */
export const PIECES: Partial<Record<BgmTrack, Piece>> = { "chopin-28-4": CHOPIN_28_4, "bach-846": BACH_846, "schumann-traumerei": SCHUMANN_TRAUMEREI };

/** 鍵の文（URL の bgmtrack・保存した値）を鍵に。知らない値・壊れた値は null（呼ぶ側で auto にする） */
export function bgmTrackOf(x: unknown): BgmTrack | null {
  return typeof x === "string" && (BGM_TRACKS as readonly string[]).includes(x) ? (x as BgmTrack) : null;
}

/** 設定の項目に出す鍵（auto と、打ち込み終えた曲） */
export function availableTracks(pieces: Partial<Record<BgmTrack, Piece>> = PIECES): BgmTrack[] {
  return BGM_TRACKS.filter((t) => t === "auto" || pieces[t]);
}

/** 1 小節ぶん（PiecePlayer.next）。notes の at は小節の頭からの拍 */
export interface PieceBar {
  /** 曲の何周目か（0 から） */
  loop: number;
  /** 曲の中の小節の番号（0 から）。間の小節は曲の小節の数以上 */
  bar: number;
  /** 曲の後の間の小節（音なし） */
  gap: boolean;
  bpm: number;
  notes: { pitch: number; at: number; len: number; vel: number }[];
}

/** 小節の番号のテンポ */
export function tempoAt(p: Piece, bar: number): number {
  let bpm = p.tempo[0]![1];
  for (const [b, v] of p.tempo) if (b <= bar) bpm = v;
  return bpm;
}

/** 曲を小節ずつ出す（頭から最後まで → 間 → 頭から）。音は始まりの拍の小節で出す（長さは小節をまたいでよい） */
export class PiecePlayer {
  readonly bars: number;
  readonly gapBars: number;
  private i = 0;
  private readonly byBar: PieceBar["notes"][];

  constructor(readonly piece: Piece, gapSec = PIECE_GAP_SEC) {
    const bpb = piece.beatsPerBar;
    this.bars = Math.ceil(piece.beats / bpb - 1e-9);
    const lastBpm = tempoAt(piece, this.bars - 1);
    this.gapBars = Math.max(1, Math.ceil(gapSec / ((bpb * 60) / lastBpm) - 1e-9));
    this.byBar = Array.from({ length: this.bars }, () => []);
    for (const n of piece.notes) {
      const b = Math.floor(n.start / bpb + 1e-9);
      this.byBar[b]!.push({ pitch: n.pitch, at: n.start - b * bpb, len: n.len, vel: n.vel });
    }
  }

  /** 1 周の小節の数（曲 ＋ 間） */
  get period(): number {
    return this.bars + this.gapBars;
  }

  next(): PieceBar {
    const loop = Math.floor(this.i / this.period);
    const bar = this.i % this.period;
    this.i++;
    const gap = bar >= this.bars;
    const bpm = tempoAt(this.piece, gap ? this.bars - 1 : bar);
    return { loop, bar, gap, bpm, notes: gap ? [] : this.byBar[bar]! };
  }
}
