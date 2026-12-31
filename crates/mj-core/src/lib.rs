//! 麻雀ルールエンジンのコア。
//!
//! 原則（CLAUDE.md）：コアに置くのは局の状態・合法手・状態遷移だけ。
//! タイマー・通信・演出・ログの整形・学習用特徴量はコアの外の crate に置く。

pub mod action;
pub mod agari;
pub mod alice;
pub mod catalog;
pub mod effect;
pub mod event;
pub mod game;
pub mod kyoku;
pub mod policy;
pub mod rules;
pub mod rules_diff;
pub mod scenario;
pub mod score;
pub mod shanten;
pub mod tile;
pub mod tile_table;
pub mod wall;
pub mod wall_layout;
pub mod yaku;
