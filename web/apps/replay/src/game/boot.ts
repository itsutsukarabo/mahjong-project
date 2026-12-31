// 読み込み中の表示と、落ちたときの文（GAME_UI §9.23、S1-6）。画面の部品を持たない、文と状態だけ（テストしやすいように）
import type { ErrorCause } from "@mj/engine/game-protocol";

export type BootItem = "font" | "tiles" | "wasm" | "models" | "se" | "bgm";
export type BootState = "wait" | "ok" | "ng" | "off";

/** 最初の画面を出す前に読むもの（並びは画面の上から） */
export const BOOT_ITEMS: { item: BootItem; label: string }[] = [
  { item: "font", label: "字体" },
  { item: "tiles", label: "牌の絵" },
  { item: "wasm", label: "対局の仕組み（エンジンの WASM）" },
  { item: "models", label: "学習したモデルの一覧" },
  { item: "se", label: "効果音の録音" },
  { item: "bgm", label: "BGM の録音" },
];

/** 音の行：消している・読み込み中・読めた・読めなかった（合成の音に戻る。@mj/audio の voice が synth になる） */
export function soundRow(s: { state: string; voice: string } | null, on: boolean): { text: string; state: BootState } {
  if (!on || !s || s.state === "off") return { text: "消している", state: "off" };
  if (s.state === "loading") return { text: "読み込み中…", state: "wait" };
  if (s.voice === "sampled") return { text: "済み", state: "ok" };
  return { text: "読めませんでした（合成の音で鳴らします）", state: "ng" };
}

/** 落ちたときの見出しと、何が起きたか（細かい理由は別に、そのまま出す） */
/** late：オンラインで、サーバーの AI の推論が上限の時間に間に合わなかった（GAME_PROTOCOL §5.6 の error の late、Q-対戦-1 の答え b'） */
export function crashText(cause: ErrorCause | "connection", model?: string, mismatch = false, late = false): { head: string; what: string } {
  switch (cause) {
    case "connection":
      return { head: "サーバーから切れました", what: "つなぎ直せませんでした。あなたの席は RuleBot が打ちます。つながるようになったら、このタブのタイトルの「さっきの対局に戻る」で戻れます。" };
    case "wasm":
      return { head: "読み込めませんでした", what: "対局の仕組み（エンジンの WASM）を読み込めませんでした。対局はできません。" };
    case "model":
      // モデルの名前がないのは、オンラインの対局の途中でサーバーの AI が打てなくなったとき（GAME_UI §10.2.19）
      if (model === undefined && late) return { head: "対局を続けられません", what: "サーバーの AI の考えが間に合わなかった（上限の時間を越えた）ので、この対局を止めました（RuleBot には替えていません）。部屋に戻って、もう一度始められます。" };
      if (model === undefined) return { head: "対局を続けられません", what: "サーバーの AI が動かなくなったので、この対局を止めました（RuleBot には替えていません）。" };
      // ルールに合わない（局を進める側が始める時に確かめ直した。相手を選ぶ窓の確かめを抜けた時だけ）
      if (mismatch) return { head: "対局を始められません", what: `相手のモデル（${model}）は、この対局のルールに合いません。ほかの相手を選んでください。` };
      return { head: "対局を続けられません", what: `相手のモデル（${model}）を読み込めませんでした。ほかの相手を選んでください。` };
    case "worker":
      return { head: "対局を続けられません", what: "局を進める側が止まりました。この対局は続けられません。" };
    case "game":
      return { head: "対局を続けられません", what: "対局の途中で思わぬ誤りが起きました。この対局は続けられません。" };
  }
}
