// 卓の状態の前後から、鳴らす効果音と BGM への合図を決める（配信・対戦で同じ受け口。STREAM_UI §3.9・§3.11、GAME_UI §8.4-4）
import type { TableView } from "@mj/log-types";
import { cuesBetween } from "@mj/table-model";
import type { Cue } from "./composer";
import type { SeKind } from "./se";

/** 立直・鳴き・北抜き・和了は大きな文字と同じ掛け声（cuesBetween）から。打牌は同じ局で 1 手だけ進んだとき。流局は結果が出たとき */
export function soundsBetween(prev: TableView, next: TableView): { se: SeKind | null; bgm: Cue | null } {
  const shout = cuesBetween(prev, next).shout?.kind;
  const drawn = !!next.result?.ryukyoku && !prev.result;
  const win = shout === "ron" || shout === "tsumo";
  const bgm: Cue | null = shout === "reach" ? "riichi" : win ? "hora" : drawn ? "ryukyoku" : null;
  if (shout) return { bgm, se: shout === "reach" ? "riichi" : win ? "hora" : shout === "kita" ? "kita" : "naki" };
  if (next.kyoku_idx === prev.kyoku_idx && next.event_idx === prev.event_idx + 1 && next.event_type === "dahai") return { bgm, se: "dahai" };
  return { bgm, se: drawn ? "ryukyoku" : null };
}
