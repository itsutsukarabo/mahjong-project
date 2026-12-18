# rules_x3 の値の大きさの表（2026-12-19）

CURRICULUM_V2 §16 の 3 の見直しの材料（オーナー 2026-12-19）。`rules_x3`（`crates/mj-features/src/obs/rules_x3.rs`、d61561c）の 224 列を、6 つのプリセットで並べた。

- 作り方：`cargo run --release -p mj-features --example rules_scale_table`（今の `rules`・`rules_ext` の値）の値に割る数の違いを掛け直し（`rules` の点の列 × points_scale ÷ 10000、`rules_ext` の点の列 × points_scale ÷ 10。points_scale はフィーバー三麻 100・ほか 10000）、±4 で切ると 224 列とも `mj_py.rules_x3` の値と同じことを確かめた
- 値は切る前の値。「カタログの範囲÷割る数」は整数の項目のカタログの最小〜最大を割る数で割ったもの（空欄は真偽・列挙）
- 要点：6 つのどれでも 0 の列 45、6 つで同じ値の列 101。0 でない値の絶対値が 0.01 より小さい列は `points.noten_penalty_total`（フィーバー三麻 0.001）だけ。|値| が 2.5 以上は 5 列（`table.extension_threshold`・`points.returning`・`yakuman.han_value` が 4 に当たる、`points.starting` 3.5、`yakuman.suuankou_han` 3）。カタログの範囲いっぱいで ±4 を超える列は 24。`rules_ext` の点の列は 6 つのプリセットで全部同じ値
- プリセットの列は左から tenhou-sanma・mjsoul-sanma・tenhou-sanma-v1・mjsoul-sanma-v1・fever-sanma・test-yonma

| 番号 | 区画 | 名前 | 割る数 | 最小 | 最大 | 0 でない最小の絶対値 | tenhou-sanma | mjsoul-sanma | tenhou-sanma-v1 | mjsoul-sanma-v1 | fever-sanma | test-yonma | カタログの範囲÷割る数 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 | rules | `table.num_players` | 10 | 0.3 | 0.4 | 0.3 | 0.3 | 0.3 | 0.3 | 0.3 | 0.3 | 0.4 | 0.3〜0.4 |
| 1 | rules | `table.length=single` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 2 | rules | `table.length=tonpuu` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 3 | rules | `table.length=hanchan` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 4 | rules | `table.extension=none` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 5 | rules | `table.extension=sudden_death` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 6 | rules | `table.extension_threshold` | 10000 | 3 | 4 | 3 | 4 | 4 | 4 | 4 | 4 | 3 | 0〜100 |
| 7 | rules | `table.extension_threshold_counts_kyotaku` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 8 | rules | `table.extension_last_wind=east` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 9 | rules | `table.extension_last_wind=south` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 10 | rules | `table.extension_last_wind=west` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 11 | rules | `table.extension_last_wind=north` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 12 | rules | `table.extension_renchan=continue` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 13 | rules | `table.extension_renchan=end_if_reached` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 14 | rules | `table.oorasu_stop=none` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 15 | rules | `table.oorasu_stop=auto` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 16 | rules | `table.tobi=none` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 17 | rules | `table.tobi=below_zero` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 18 | rules | `table.tobi=zero_or_below` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 19 | rules | `table.tie_break=seat_order` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 20 | rules | `table.tie_break=split` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 21 | rules | `table.leftover_kyotaku=top` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 22 | rules | `table.leftover_kyotaku=discard` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 23 | rules | `points.starting` | 10000 | 0 | 3.5 | 2.5 | 3.5 | 3.5 | 3.5 | 3.5 | 0 | 2.5 | 0〜100 |
| 24 | rules | `points.returning` | 10000 | 0 | 4 | 2.5 | 4 | 3.5 | 4 | 3.5 | 0 | 2.5 | 0〜100 |
| 25 | rules | `points.uma[0]` | 10000 | 0 | 2 | 1.5 | 2 | 1.5 | 2 | 1.5 | 0 | 2 | -100〜100 |
| 26 | rules | `points.uma[1]` | 10000 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | -100〜100 |
| 27 | rules | `points.uma[2]` | 10000 | -2 | 0 | 1 | -2 | -1.5 | -2 | -1.5 | 0 | -1 | -100〜100 |
| 28 | rules | `points.uma[3]` | 10000 | -2 | 0 | 2 | 0 | 0 | 0 | 0 | 0 | -2 | -100〜100 |
| 29 | rules | `points.tsumo_payment=standard` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 1 |  |
| 30 | rules | `points.tsumo_payment=loss` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 0 |  |
| 31 | rules | `points.tsumo_payment=split` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 32 | rules | `points.honba_ron` | 10000 | 0 | 0.1 | 0.02 | 0.02 | 0.02 | 0.1 | 0.03 | 0 | 0.03 | 0〜10 |
| 33 | rules | `points.honba_tsumo_each` | 10000 | 0 | 0.05 | 0.01 | 0.01 | 0.01 | 0.05 | 0.01 | 0 | 0.01 | 0〜10 |
| 34 | rules | `points.noten_penalty_total` | 10000 | 0.001 | 0.3 | 0.001 | 0.2 | 0.2 | 0.2 | 0.2 | 0.001 | 0.3 | 0〜10 |
| 35 | rules | `points.riichi_deposit` | 10000 | 0 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0 | 0.1 | 0〜10 |
| 36 | rules | `points.kiriage_mangan` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 37 | rules | `points.kazoe_yakuman` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 38 | rules | `points.min_han` | 10 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1〜1.3 |
| 39 | rules | `points.double_wind_pair_fu` | 10 | 0.4 | 0.4 | 0.4 | 0.4 | 0.4 | 0.4 | 0.4 | 0.4 | 0.4 | 0.2〜0.4 |
| 40 | rules | `points.rinshan_tsumo_fu` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 41 | rules | `tiles.manzu=all` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 1 |  |
| 42 | rules | `tiles.manzu=terminals_only` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 0 |  |
| 43 | rules | `tiles.red_fives.m` | 10 | 0 | 0.1 | 0.1 | 0 | 0 | 0 | 0 | 0 | 0.1 | 0〜0.4 |
| 44 | rules | `tiles.red_fives.p` | 10 | 0.1 | 0.4 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.4 | 0.1 | 0〜0.4 |
| 45 | rules | `tiles.red_fives.s` | 10 | 0.1 | 0.4 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.4 | 0.1 | 0〜0.4 |
| 46 | rules | `wall.dora_indicator_slots` | 10 | 0.5 | 0.5 | 0.5 | 0.5 | 0.5 | 0.5 | 0.5 | 0.5 | 0.5 | 0.1〜0.5 |
| 47 | rules | `wall.dead_wall` | 10 | 1.4 | 1.4 | 1.4 | 1.4 | 1.4 | 1.4 | 1.4 | 1.4 | 1.4 | 0〜4 |
| 48 | rules | `wall.rinshan_max` | 10 | 0.4 | 1.2 | 0.4 | 0.8 | 0.8 | 0.8 | 0.8 | 1.2 | 0.4 | 0〜1.6 |
| 49 | rules | `calls.chi` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 1 |  |
| 50 | rules | `calls.kuitan` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 51 | rules | `calls.atozuke` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 52 | rules | `calls.kuikae=forbidden` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 53 | rules | `calls.kuikae=suji_allowed` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 54 | rules | `calls.kuikae=allowed` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 55 | rules | `calls.haitei_call` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 56 | rules | `calls.max_ron` | 10 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.1〜0.3 |
| 57 | rules | `calls.multi_ron_deposit=upstream` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 58 | rules | `calls.multi_ron_deposit=split` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 59 | rules | `calls.furiten_on_yakuless_pass` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 60 | rules | `riichi.min_points` | 10000 | 0 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0 | 0.1 | 0〜10 |
| 61 | rules | `riichi.requires_draw` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 62 | rules | `riichi.furiten_riichi` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 63 | rules | `riichi.ankan_after_riichi=forbidden` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 64 | rules | `riichi.ankan_after_riichi=wait_unchanged` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 65 | rules | `riichi.ankan_after_riichi=form_unchanged` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 66 | rules | `riichi.no_deposit_on_deal_in` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 67 | rules | `riichi.pure_karaten_riichi` | 1 | 0 | 1 | 1 | 0 | 0 | 1 | 1 | 1 | 1 |  |
| 68 | rules | `dora.ippatsu` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 69 | rules | `dora.ura` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 70 | rules | `dora.kan_dora` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 71 | rules | `dora.kan_ura` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 72 | rules | `dora.kan_dora_timing=ankan_immediate` | 1 | 0 | 1 | 1 | 1 | 1 | 0 | 0 | 0 | 1 |  |
| 73 | rules | `dora.kan_dora_timing=all_immediate` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 74 | rules | `dora.kan_dora_timing=all_delayed` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 75 | rules | `dora.kan_dora_timing=ankan_immediate_after_pass` | 1 | 0 | 1 | 1 | 0 | 0 | 1 | 1 | 0 | 0 |  |
| 76 | rules | `dora.kan_dora_on_kita` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 77 | rules | `dora.ippatsu_on_chankan` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 78 | rules | `kita.mode=none` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 1 |  |
| 79 | rules | `kita.mode=nukidora` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 0 |  |
| 80 | rules | `kita.mandatory` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 81 | rules | `kita.after_pon` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 82 | rules | `kita.after_riichi=forbidden` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 83 | rules | `kita.after_riichi=drawn_only` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 84 | rules | `kita.ron_on_kita` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 0 |  |
| 85 | rules | `kita.ron_on_discard` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 86 | rules | `kita.ron_counts_as_chankan` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 87 | rules | `kita.breaks_ippatsu` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 88 | rules | `kita.ippatsu_on_kita_ron` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 89 | rules | `kita.breaks_first_turn` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 90 | rules | `kita.north_as_meld=otakaze` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 91 | rules | `kita.north_as_meld=yakuhai` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 92 | rules | `kita.dora_per_kita` | 10 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0〜0.4 |
| 93 | rules | `kita.furiten` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 94 | rules | `kita.pon_north` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 95 | rules | `kita.daiminkan_north` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 96 | rules | `kita.ankan_north` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 97 | rules | `draws.kyushu_kyuhai` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 98 | rules | `draws.suukaikan` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 99 | rules | `draws.all_riichi` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 1 |  |
| 100 | rules | `draws.same_wind_discards` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 1 |  |
| 101 | rules | `draws.all_ron` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 1 |  |
| 102 | rules | `draws.abortive_renchan` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 103 | rules | `draws.nagashi_mangan` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 104 | rules | `draws.nagashi_payment=as_tsumo` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 105 | rules | `draws.nagashi_payment=split_mangan` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 106 | rules | `draws.nagashi_pays_honba` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 107 | rules | `draws.nagashi_takes_kyotaku` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 108 | rules | `draws.nagashi_with_own_calls` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 109 | rules | `draws.renchan=agari` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 110 | rules | `draws.renchan=tenpai` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 111 | rules | `draws.renchan=always` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 112 | rules | `draws.keishiki_tenpai=any` | 1 | 0 | 1 | 1 | 0 | 0 | 1 | 0 | 1 | 1 |  |
| 113 | rules | `draws.keishiki_tenpai=no_pure_karaten` | 1 | 0 | 1 | 1 | 1 | 1 | 0 | 1 | 0 | 0 |  |
| 114 | rules | `draws.keishiki_tenpai=yaku_required` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 115 | rules | `draws.noten_declaration` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 116 | rules | `yakuman.composite` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 117 | rules | `yakuman.double_special` | 1 | 0 | 1 | 1 | 0 | 1 | 0 | 1 | 0 | 1 |  |
| 118 | rules | `yakuman.pao=daisangen` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 119 | rules | `yakuman.pao=daisuushii` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 120 | rules | `yakuman.pao=suukantsu` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 1 |  |
| 121 | rules | `yakuman.pao_ron_split` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 122 | rules | `yakuman.pao_scope=full` | 1 | 0 | 1 | 1 | 1 | 0 | 1 | 0 | 1 | 0 |  |
| 123 | rules | `yakuman.pao_scope=pao_yaku_only` | 1 | 0 | 1 | 1 | 0 | 1 | 0 | 1 | 0 | 1 |  |
| 124 | rules | `yakuman.pao_honba=pao` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 0 |  |
| 125 | rules | `yakuman.pao_honba=normal` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 1 |  |
| 126 | rules | `yakuman.pao_tsumo_honba=tsumo_total` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 127 | rules | `yakuman.pao_tsumo_honba=ron_amount` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 128 | rules | `yakuman.kokushi_ron_on_ankan` | 1 | 0 | 1 | 1 | 0 | 1 | 0 | 1 | 1 | 0 |  |
| 129 | rules_ext | `points.scoring=fu_han` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 130 | rules_ext | `points.scoring=han_linear` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 131 | rules_ext | `points.ron_per_han` | 10 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0〜100 |
| 132 | rules_ext | `points.tsumo_each_per_han` | 10 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0〜100 |
| 133 | rules_ext | `points.ron_per_hit` | 10 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0〜100 |
| 134 | rules_ext | `points.tsumo_each_per_hit` | 10 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0〜100 |
| 135 | rules_ext | `points.one_han_promote_to` | 10 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0〜4 |
| 136 | rules_ext | `tiles.manzu=ones_sevens_fi_ba` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 137 | rules_ext | `tiles.red_sevens.m` | 10 | 0 | 0.3 | 0.3 | 0 | 0 | 0 | 0 | 0.3 | 0 | 0〜0.4 |
| 138 | rules_ext | `tiles.red_sevens.p` | 10 | 0 | 0.3 | 0.3 | 0 | 0 | 0 | 0 | 0.3 | 0 | 0〜0.4 |
| 139 | rules_ext | `tiles.red_sevens.s` | 10 | 0 | 0.3 | 0.3 | 0 | 0 | 0 | 0 | 0.3 | 0 | 0〜0.4 |
| 140 | rules_ext | `tiles.rainbow_sevens.m` | 10 | 0 | 0.1 | 0.1 | 0 | 0 | 0 | 0 | 0.1 | 0 | 0〜0.4 |
| 141 | rules_ext | `tiles.rainbow_sevens.p` | 10 | 0 | 0.1 | 0.1 | 0 | 0 | 0 | 0 | 0.1 | 0 | 0〜0.4 |
| 142 | rules_ext | `tiles.rainbow_sevens.s` | 10 | 0 | 0.1 | 0.1 | 0 | 0 | 0 | 0 | 0.1 | 0 | 0〜0.4 |
| 143 | rules_ext | `tiles.pocchi` | 10 | 0 | 0.1 | 0.1 | 0 | 0 | 0 | 0 | 0.1 | 0 | 0〜0.4 |
| 144 | rules_ext | `tiles.dead=1m` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 145 | rules_ext | `tiles.dead=Fm` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 146 | rules_ext | `tiles.dead=Bm` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 147 | rules_ext | `tiles.kokushi_only=1m` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 148 | rules_ext | `tiles.seven_as_nine=m` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 149 | rules_ext | `wall.layout=dead_wall_constant` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 150 | rules_ext | `wall.layout=fixed_rinshan` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 151 | rules_ext | `wall.rinshan_tiles` | 10 | 0 | 1.2 | 1.2 | 0 | 0 | 0 | 0 | 1.2 | 0 | 0〜1.6 |
| 152 | rules_ext | `wall.kan_dora_column_drawn=no_kan` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 153 | rules_ext | `wall.kan_dora_column_drawn=kan_without_dora` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 154 | rules_ext | `wall.haitei_on_last_rinshan` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 155 | rules_ext | `calls.kan_on_haitei` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 156 | rules_ext | `riichi.auto_win_after_riichi` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 157 | rules_ext | `dora.chankan_precedes_pending_kan_dora` | 1 | 0 | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 0 |  |
| 158 | rules_ext | `dora.kita_ron_precedes_pending_kan_dora` | 1 | 0 | 1 | 1 | 1 | 0 | 1 | 1 | 1 | 1 |  |
| 159 | rules_ext | `dora.red_seven_han` | 10 | 0 | 0.1 | 0.1 | 0 | 0 | 0 | 0 | 0.1 | 0 | 0〜1.3 |
| 160 | rules_ext | `dora.rainbow_seven_han` | 10 | 0 | 0.1 | 0.1 | 0 | 0 | 0 | 0 | 0.1 | 0 | 0〜1.3 |
| 161 | rules_ext | `kita.on_haitei` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 162 | rules_ext | `kita.discardable` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 163 | rules_ext | `kita.tiles=N` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 164 | rules_ext | `kita.tiles=1m` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 165 | rules_ext | `kita.tiles=Fm` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 166 | rules_ext | `kita.tiles=Bm` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 167 | rules_ext | `kita.replacement_draw=rinshan` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 168 | rules_ext | `kita.replacement_draw=inherit` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 169 | rules_ext | `kita.ron_on_kita_hands=any` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 170 | rules_ext | `kita.ron_on_kita_hands=kokushi_only` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 171 | rules_ext | `draws.kita_after_fourth_kan_aborts` | 1 | 0 | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 0 |  |
| 172 | rules_ext | `draws.nagashi_value=mangan` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 173 | rules_ext | `draws.nagashi_value=yakuman` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 174 | rules_ext | `yaku.chiitoi_quads` | 10 | 0 | 0.4 | 0.4 | 0 | 0 | 0 | 0 | 0.4 | 0 | 0〜1.3 |
| 175 | rules_ext | `yaku.han.chanta_closed` | 10 | 0.2 | 0.4 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.4 | 0.2 | 0〜1.3 |
| 176 | rules_ext | `yaku.han.chanta_open` | 10 | 0.1 | 0.2 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.2 | 0.1 | 0〜1.3 |
| 177 | rules_ext | `yaku.han.junchan_closed` | 10 | 0.3 | 0.6 | 0.3 | 0.3 | 0.3 | 0.3 | 0.3 | 0.6 | 0.3 | 0〜1.3 |
| 178 | rules_ext | `yaku.han.junchan_open` | 10 | 0.2 | 0.4 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.4 | 0.2 | 0〜1.3 |
| 179 | rules_ext | `yaku.han.honroutou_closed` | 10 | 0.2 | 0.4 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.4 | 0.2 | 0〜1.3 |
| 180 | rules_ext | `yaku.han.honroutou_open` | 10 | 0.2 | 0.4 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.4 | 0.2 | 0〜1.3 |
| 181 | rules_ext | `yaku.extra_yakuman=chiitoi_three_quads` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 182 | rules_ext | `yaku.extra_yakuman=sevens_doukou` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 183 | rules_ext | `yaku.extra_yakuman=daisharin` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 184 | rules_ext | `yaku.extra_yakuman=manzu_honitsu` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 185 | rules_ext | `yaku.riichi_only_ron_yakuman` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 186 | rules_ext | `yakuman.han_value` | 10 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 0.1〜10 |
| 187 | rules_ext | `yakuman.suuankou_han` | 10 | 3 | 3 | 3 | 3 | 3 | 3 | 3 | 3 | 3 | 0.1〜10 |
| 188 | rules_ext | `yakuman.suuankou_han_tanki` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 189 | rules_ext | `rake.mode=none` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 190 | rules_ext | `rake.mode=income_tens` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 191 | rules_ext | `rake.min` | 10 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0〜100 |
| 192 | rules_ext | `rake.unit` | 10 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 0〜100 |
| 193 | rules_ext | `rake.max` | 10 | 0.4 | 0.4 | 0.4 | 0.4 | 0.4 | 0.4 | 0.4 | 0.4 | 0.4 | 0〜100 |
| 194 | rules_ext | `rake.fever_per_win` | 10 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 | 0〜100 |
| 195 | rules_ext | `rake.fever_max` | 10 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 0〜100 |
| 196 | rules_ext | `alice.enabled` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 197 | rules_ext | `alice.mode_pocchi_ippatsu_tsumo=alice_alice` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 198 | rules_ext | `alice.mode_pocchi_ippatsu_tsumo=tulip_alice` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 199 | rules_ext | `alice.mode_pocchi_ippatsu_tsumo=tulip_tulip` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 200 | rules_ext | `alice.mode_ippatsu_tsumo=alice_alice` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 201 | rules_ext | `alice.mode_ippatsu_tsumo=tulip_alice` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 202 | rules_ext | `alice.mode_ippatsu_tsumo=tulip_tulip` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 203 | rules_ext | `alice.mode_other=alice_alice` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 204 | rules_ext | `alice.mode_other=tulip_alice` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 205 | rules_ext | `alice.mode_other=tulip_tulip` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 206 | rules_ext | `alice.fall_start=rainbow_count` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  |
| 207 | rules_ext | `alice.fall_start=zero` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 208 | rules_ext | `alice.hits_on_yakuman` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 209 | rules_ext | `fever.trigger_sevens` | 10 | 0 | 0.3 | 0.3 | 0 | 0 | 0 | 0 | 0.3 | 0 | 0〜1.4 |
| 210 | rules_ext | `fever.trigger_nuki=N` | 1 | 0 | 0 |  | 0 | 0 | 0 | 0 | 0 | 0 |  |
| 211 | rules_ext | `fever.trigger_nuki=1m` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 212 | rules_ext | `fever.trigger_nuki=Fm` | 1 | 0 | 0.5 | 0.5 | 0 | 0 | 0 | 0 | 0.5 | 0 |  |
| 213 | rules_ext | `fever.trigger_nuki=Bm` | 1 | 0 | 0.5 | 0.5 | 0 | 0 | 0 | 0 | 0.5 | 0 |  |
| 214 | rules_ext | `fever.double_both` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 215 | rules_ext | `fever.double_two_sevens` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 216 | rules_ext | `fever.double_all_nuki` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 217 | rules_ext | `fever.tenpai_bonus_each` | 10 | 0.5 | 0.5 | 0.5 | 0.5 | 0.5 | 0.5 | 0.5 | 0.5 | 0.5 | 0〜100 |
| 218 | rules_ext | `fever.double_sangen_as_pocchi` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 219 | rules_ext | `fever.promote_on_kita` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 220 | rules_ext | `fever.auto_kan_kita` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 221 | rules_ext | `pocchi.auto_tsumo_after_riichi` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
| 222 | rules_ext | `pocchi.win_tile=max_with_alice` | 1 | 0 | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 1 |  |
| 223 | rules_ext | `pocchi.win_tile=points_then_alice` | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |  |
