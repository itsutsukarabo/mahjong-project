// 型は crates/mj-log（schema.rs・view.rs）から生成したもの（src/generated）。手で書き足さない。
export type * from "./generated/index";
// 牌の効果の名前の表（値。crates/mj-core/src/effect.rs の EFFECTS から同じ生成で書く。オーナー 2027-01-01）
export { EFFECTS } from "./generated/effects";
export type { EffectRow } from "./generated/effects";
