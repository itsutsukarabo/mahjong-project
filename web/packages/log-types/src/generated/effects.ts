// 生成：cargo test -p mj-log --features ts --test ts_types（MJ_UPDATE_TS=1）。crates/mj-core/src/effect.rs の EFFECTS から。手で書き換えない

/** 牌の効果の名前の表の 1 行（番号・英字の名前・画面の言葉・数の上限・今のエンジンが読むか） */
export interface EffectRow {
  id: number;
  name: string;
  title: string;
  max: number;
  made: boolean;
}

/** 牌の効果の名前の表（番号の順） */
export const EFFECTS: readonly EffectRow[] = [
  { id: 1, name: "dora", title: "ドラ", max: 13, made: true },
  { id: 2, name: "chips", title: "祝儀", max: 100, made: true },
  { id: 3, name: "alice_fall", title: "転落カウント", max: 13, made: false },
  { id: 4, name: "nuki_usable", title: "和了に使える抜き牌", max: 13, made: false },
  { id: 5, name: "nuki_dead", title: "和了に使えない抜き牌", max: 13, made: false },
  { id: 6, name: "auto_tsumo", title: "自動ツモ", max: 0, made: false },
  { id: 7, name: "chips_mul", title: "祝儀を掛ける", max: 0, made: true },
  { id: 8, name: "score_digit", title: "持ち点の数字を足す", max: 0, made: true },
];
