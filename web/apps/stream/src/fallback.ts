// 予備の牌譜（保存した牌譜 samples/）から次に流す局を選ぶ（STREAM_UI §2.3）。`--gen` がないとき・牌譜を作るサーバーに
// つながらないときに使う。
//
// 前は「流した回数の少ない順（同じなら新しい更新）」で選んでいたため、新しい更新の局を 1 回ずつ流し終えると、まだ流していない
// 古い更新の局（回数 0）が先に来て、「更新 400 → 260 → 250 → 240」のように古い更新へ戻っていった（2026-12-06 オーナーの報告）。
// 見ている人には AI が弱くなったように見えるので、新しい更新の局だけから選ぶ：
// - 新しい更新から順に、局の数が FALLBACK_MIN_GAMES に届くまでの更新だけを候補にする（同じ局を続けて流さないための幅）
// - その中で流した回数の少ないもの、同じなら新しい更新、同じなら名前の順。今の局は続けない
// - 新しい更新の局が増えれば、それが候補の先頭に入る（回数 0 で一番新しい）
import type { Mode, SampleEntry } from "../shared/protocol";

/** 候補にする新しい更新の局の数の下限（1 更新に最大確率の新しい牌山の局は 2 局ほど：4 更新ぶんくらい） */
export const FALLBACK_MIN_GAMES = 8;

export interface FallbackOptions {
  mode: Mode;
  /** 読めなかった局 */
  bad: (id: string) => boolean;
  /** 流した回数 */
  playCount: (id: string) => number;
  /** 今流している局 */
  currentId?: string | null;
  minGames?: number;
}

/** 新しい牌山（.fresh.）の局のうち、新しい更新から minGames 局に届くまでの更新の局（新しい更新が先） */
export function recentWindow(list: SampleEntry[], minGames = FALLBACK_MIN_GAMES): SampleEntry[] {
  const updates = [...new Set(list.map((x) => x.update))].sort((a, b) => b - a);
  const out: SampleEntry[] = [];
  for (const u of updates) {
    if (out.length >= minGames) break;
    out.push(...list.filter((x) => x.update === u));
  }
  return out;
}

/** 次に流す予備の牌譜。なければ null */
export function chooseFallback(samples: SampleEntry[], o: FallbackOptions): SampleEntry | null {
  // 固定の牌山の局（同じ牌山の局）は流さない
  const ok = samples.filter((x) => !o.bad(x.id) && x.wall !== "same" && !x.live);
  let list = ok.filter((x) => x.mode === o.mode);
  if (list.length === 0) list = ok;
  if (list.length === 0) return null;
  const sorted = recentWindow(list, o.minGames).sort((a, b) => o.playCount(a.id) - o.playCount(b.id) || b.update - a.update || a.game.localeCompare(b.game));
  return sorted.find((x) => x.id !== o.currentId) ?? sorted[0]!;
}

/** 配信のサーバーのコンソールに 1 局ごとに出す 1 行の中身（`POST /api/playing`。server/playing.ts が整える） */
export interface PlayingInfo {
  /** gen：牌譜を作るサーバーが今打った局、samples：保存した牌譜 */
  source: "gen" | "samples";
  /** 保存した牌譜を流す理由：no-gen（--gen none）、busy（作り置きがない）、down（つながらない）、waiting（まだ返事がない） */
  reason: "no-gen" | "busy" | "down" | "waiting" | null;
  /** 打ったモデルの名前（牌譜の players の名前。例 s2c@u419） */
  model: string | null;
  /** 更新の番号（保存した牌譜は samples/u… の番号、今打った局はモデルの名前の @u… から） */
  update: number | null;
  /** 局の名前（保存した牌譜は u…/…、今打った局は牌譜の game_id） */
  id: string;
}

/** 今流し始めた局の情報 */
export function playingInfo(entry: SampleEntry, players: string[], gen: boolean, liveState: "ok" | "down" | "busy" | "none"): PlayingInfo {
  const names = [...new Set(players)];
  const model = entry.live ? (entry.model ?? names.join("+")) || null : names.join("+") || null;
  const fromModel = /@u0*(\d+)$/.exec(model ?? "");
  return {
    source: entry.live ? "gen" : "samples",
    reason: entry.live ? null : !gen ? "no-gen" : liveState === "busy" ? "busy" : liveState === "down" ? "down" : "waiting",
    model,
    update: entry.live ? (fromModel ? Number(fromModel[1]) : null) : entry.update,
    id: entry.live ? entry.game : entry.id,
  };
}
