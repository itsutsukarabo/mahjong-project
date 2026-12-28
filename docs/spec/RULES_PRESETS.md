# RULES PRESETS — 天鳳三麻相当・雀魂三麻相当の値と出典

状態：D-011・D-025・D-026 に基づくプリセットの値の記録。データファイルは `rules/tenhou-sanma.toml`（メイン）と `rules/mjsoul-sanma.toml`（次点）。フィーバー三麻 `rules/fever-sanma.toml`（2026-12-15、D-162）の出典は TOML の注と `RULES_SOURCE_FEVER.md`・`RULES_QUESTIONS_FEVER.md` に書いた。天鳳四麻相当 `rules/tenhou-yonma.toml`（2026-12-26）は下の「天鳳四麻相当」の節。
項目の意味・取りうる値は `docs/spec/RULES_CATALOG.md`（Rust の定義から生成）。

## 原則
- **プリセットはカタログの全項目（107）に値を書く**（D-025）。足りないと `Rules` を作れない（`RulesError::Missing`、テスト `presets_are_complete_and_valid`）
- 値ごとに出典を残す：**公式のルール説明（URL）／オーナー確認＋日付／本PJの値**のどれか
- 公式説明・オーナーの確認がない値は**仮**とし、TOML の `[meta] provisional` に列挙する（テストで、列挙したキーがカタログにあることを確かめる）。仮の値はサービスのルールとして確認したものではない
- 天鳳の牌譜・データは参照していない（ルール説明のページのみ、2026-11-22 取得）
- 「4人打ちを適用」：天鳳の3人打ちの節は「段位戦4人打と異なる部分のみ記載」と明記しているので、3人打ちの節にない項目は4人打ちの節の記述を適用した
- 「雀荘戦との差から」：天鳳の雀荘戦の節は「段位戦と異なる部分のみ記載」と明記しているので、雀荘戦の節にだけある規則（祝儀・切り上げ満貫など）は段位戦にはないと読んだ

## 出典
| 記号 | 出典 | URL |
|---|---|---|
| T3 | 天鳳マニュアル「ルール / 段位戦3人打ち」 | https://tenhou.net/man/#RULE |
| T4 | 天鳳マニュアル「ルール / 段位戦4人打ち」（3人打ちに適用） | https://tenhou.net/man/#RULE |
| TJ | 天鳳マニュアル「ルール / 雀荘戦」「卓種別」 | https://tenhou.net/man/#RULE |
| TY | 天鳳マニュアル「役一覧」 | https://tenhou.net/man/#YAKU |
| オーナー確認（2026-11-22） | 公式説明にない項目・卓の選択についてのオーナーの回答（D-026） | — |
| M1 | 雀魂公式 X「三人麻雀段位戦ではツモ損が有効です」 | https://x.com/MahjongSoul_JP/status/1152125980267315201 |
| M2 | 雀魂公式 X「三人麻雀段位戦では役がある場合、抜き北に対してロンできますが、槍槓の役はつかない仕様」 | https://x.com/MahjongSoul_JP/status/1280051121281626112 |
| M3 | 雀魂公式 X「段位戦では、オーラス終了後に1位が30000点(三人麻雀の場合は40000点)未満の場合南入(半荘戦の場合は西入)」 | https://x.com/mahjongsoul_jp/status/1243085277452591104 |
| M4 | 雀魂公式のルール説明（「共通基本ルール」「共通詳細ルール」「三人麻雀」の節）。オーナーが 2026-11-26 にゲーム内・公式から写して貼り付けたもの | —（オーナー提供の本文） |
| オーナー確認（2026-11-28） | 天鳳三麻の残りの確認（B〜F）、雀魂三麻の質問票の回答、カタログで表せなかったルール（I-1〜I-4）の回答 | — |
| M0 | 雀魂公式 X「公式HPに『段位戦のルール説明』を掲載しました」（リンク先は JavaScript で描画され本文を取得できなかった） | https://x.com/mahjongsoul_jp/status/1404725374932582407 |
| 本PJ | 本プロジェクトの決定・牌譜の設定で、サービスのルールではない | — |

- 雀魂の M1〜M3 の本文は、検索結果に表示された投稿本文で確認した（X はログインなしでは本文ページを取得できない）
- 雀魂のルール説明の本体はゲーム内（段位戦「～の間」の「！」）にある。未確認の項目は質問票 `docs/spec/RULES_QUESTIONS_MJSOUL.md` で確認する

## オーナーの回答の設定値への落とし方（2026-11-22 の回答 → キー）
| 回答 | キーと値 | 補足 |
|---|---|---|
| ツモの支払い：ツモ損あり | `points.tsumo_payment = "loss"` | |
| 本場：ロン 1000点、ツモ 1人500点（1本場あたり） | `points.honba_ron = 1000`、`points.honba_tsumo_each = 500` | 2026-12-18 に 200・100 へ直した（D-173）。凍結した `tenhou-sanma-v1` は 1000・500 のまま |
| 流局時の聴牌料：場に 2000点 | `points.noten_penalty_total = 2000` | 聴牌1人なら 2000 を受け取り（ノーテン2人が1000ずつ）、聴牌2人なら 1000 ずつ受け取る（ノーテン1人が2000） |
| 立直の供託：1000点 | `points.riichi_deposit = 1000` | 数値の設定として持つ |
| 西入の終了条件：~~30000点~~ → **40000点**以上の人が出たら終了（2026-11-26 にオーナーが訂正：三人打ちのトップ条件は40000点）。供託を含めるかもフラグ、既定は含めない | `table.extension_threshold = 40000`、`table.extension_threshold_counts_kyotaku = false` | 同じ点数を「南3局の終了時に西入するか」の判定にも使う（カタログ `table.extension_threshold` の定義。トップ条件として入る・抜けるの両方に使うことは訂正で確定） |
| 王牌：常に14枚。表示牌の枠10枚＋pile の末尾4枚。嶺上ツモのたびにハイテイが1枚手前にずれる | `wall.dead_wall = 14`（`wall.dora_indicator_slots = 5` と合わせて、pile の末尾に残す枚数 = 14 − 10 = 4） | `wall.reserve` は廃止し、`WallRules::reserve()` で導く（D-017） |
| 北抜き：任意 | `kita.mandatory = false` | 面子に使えばオタ風は既存の `kita.north_as_meld = "otakaze"`（T3） |
| 北へのロン：抜いたとき・切ったとき、北待ちで役がある人はロンできる | `kita.ron_on_kita = true`、`kita.ron_on_discard = true` | 2つの分岐として別のキーにした |
| 北ロンの槍槓：付かない | `kita.ron_counts_as_chankan = false` | |
| 立直後の北抜き：ツモってきた北を抜くか抜かないかを選べる | `kita.after_riichi = "drawn_only"` | 抜かない場合はツモ切り |
| 3人全員の立直：流局しない | `draws.all_riichi = false` | |
| 第1打が3人とも同じ風牌：流局しない | `draws.same_wind_discards = false` | |
| 放銃者以外の2人が同時にロン：両方とも和了 | `draws.all_ron = false`、`calls.max_ron = 2` | |
| ノーテン宣言：なし | `draws.noten_declaration = false` | |
| 卓：喰いタンあり・赤あり（5p・5s 各1）、東南戦 | `calls.kuitan = true`、`tiles.red_fives = {m=0,p=1,s=1}`、`table.length = "hanchan"` | 旧 `owner_choice` の4キー |

## オーナーの回答の設定値への落とし方（2026-11-28 の回答 → キー）
| 回答 | キーと値 | 補足 |
|---|---|---|
| B. 海底牌での槓・北抜き：不可（天鳳・雀魂とも） | キーなし | 王牌を常に `wall.dead_wall` 枚に保つ処理から導かれる、今のエンジンの動作と同じ（DECISION_POINTS #14） |
| C. 明槓・加槓の後の打牌がロンされたら、その槓のカンドラは乗らない（天鳳・雀魂とも）。**2026-12-18 に D-173 で直した**（乗る。`ankan_immediate`。凍結した v1 はこの回答のまま） | `dora.kan_dora_timing = "ankan_immediate_after_pass"`（値を足した） | 後めくりのカンドラを、打牌が通った後（ロンがなかった場合）にめくる。majiang-core（打牌の直後、応答の前）は `ankan_immediate` のまま残し、四麻のテスト用ルールで使う |
| D. 流し満貫：聴牌料の清算を満貫の清算に代える。連荘は親の聴牌で決める（天鳳・雀魂とも） | `draws.nagashi_mangan = true` | 今のエンジンの動作と同じ（前回 Claude Code が決めていた点が確認された） |
| E. ツモ損での包のツモ：包の人が払うのはツモ損後の合計額（子の役満 24000、親の役満 32000。天鳳・雀魂とも） | キーなし（`yakuman.pao` の説明を直した） | それまでの動作（ロンと同じ額 32000）を直した。テスト `pao_tsumo_with_tsumo_payment` |
| F. 三麻の立直：ツモ山の残りが3枚以上必要（天鳳・雀魂とも） | `riichi.requires_draw = true` | 今のエンジンの動作と同じ（残りが人数以上） |
| I-1. 形式聴牌：天鳳 `any`、雀魂 `no_pure_karaten`。**2026-12-18 に D-173 で天鳳を `no_pure_karaten` に直した**（T4 の引用がカッコの中の条件を省いていた。凍結した v1 は `any`） | `draws.keishiki_tenpai` を真偽値から3択に変えた | 四麻のテスト用ルールは `any` |
| I-2. 延長戦中も親が連荘するときは続ける（延長戦でない最終局も同じ） | `table.extension_renchan = "continue"`（キーを足した） | それまでの動作（誰かが届いたら終わる）は `end_if_reached` として残した。majiang-core の既定（延長戦方式 1）がこちらで、四麻の局単位の差分テストで使う。テスト `extension_renchan_continue_and_end_if_reached` |
| I-3. 包の積み棒は包の人が全額。複合役満の範囲は天鳳 `full`、雀魂 `pao_yaku_only` | `yakuman.pao_honba = "pao"`、`yakuman.pao_scope`（キーを足した） | ツモの積み棒の額 `yakuman.pao_tsumo_honba` は雀魂三麻で2通りに読めるので仮（質問票 Q1） |
| I-4. 天和の和了牌：最も高得点になる牌（天鳳・雀魂とも） | `yakuman.tenhou_win_tile = "best"`（キーを足した） | 四麻のテスト用ルールは `drawn`（majiang-core） |

---

## 値の一覧
凡例：*仮* = 公式説明・オーナー確認のない本PJの仮の値（天鳳三麻と同じ値を入れてある。`meta.provisional`）

### A. 対局の形（`table`）

| キー | 天鳳三麻 | 出典・根拠 | 雀魂三麻 | 出典 |
|---|---|---|---|---|
| `table.num_players` | `3` | T3 | `3` | M1〜M3 |
| `table.length` | `hanchan` | **オーナー確認（2026-11-22）**（東南戦）。T4「東風戦の南入、東南戦の西入あり」（卓で選ぶ） | `hanchan` | **オーナー確認（2026-11-28）**質問票 Q1 |
| `table.extension` | `sudden_death` | T4「東南戦の西入あり、以降サドンデスルールで終了」 | `sudden_death` | M4「以降サドンデスルールで終了」 |
| `table.extension_threshold` | `40000` | **オーナー確認（2026-11-26 訂正）**「3人麻雀に限っては40000がトップ条件」（2026-11-22 の回答「30000点以上の人が出たら終了」を訂正） | `40000` | M3「1位が30000点(三人麻雀の場合は40000点)未満の場合南入(半荘戦の場合は西入)」 |
| `table.extension_threshold_counts_kyotaku` | `false` | **オーナー確認（2026-11-22）**「供託を判定に含めるかもフラグにし、既定は含めない」（T4 の4人打ちも「30000点(供託未収)以上」） | `false` | M4「一位必要点数(供託未収)以上になった時点で終了」 |
| `table.extension_last_wind` | `west` | T4 補足「最大局数=…三南:西3局」 | `west` | M4「半荘戦では西場まで（北入なし）」（東風戦なら south） |
| `table.extension_renchan` | `continue` | **オーナー確認（2026-11-28）**I-2「延長戦中も親が連荘するときは続ける」 | `continue` | M4「ダブロンで親の連荘がある場合は連荘を優先」＋**オーナー確認（2026-11-28）**I-2 |
| `table.oorasu_stop` | `auto` | T4「ラス親トップの自動和了り止め、自動聴牌止めあり」 | `auto` | M4「ラス親トップかつ一位必要点数以上所持の場合の自動和了り止め、自動聴牌止めあり」 |
| `table.tobi` | `below_zero` | T4「点数がマイナスで飛び終了、マイナス点数も集計、0点は続行」 | `below_zero` | M4「点数がマイナスで飛び終了…0点は続行」 |
| `table.tobi_single_kyoku` | `none` | 本PJ（D-012） | `none` | 本PJ（D-012） |
| `table.tie_break` | `seat_order` | T4「終了時に同点の場合は東1局の風順で順位を決定」 | `seat_order` | M4「同点の場合は起親に近い方が上位」 |
| `table.leftover_kyotaku` | `top` | T4「終了時の供託はトップ取り」 | `top` | M4「終了時の供託はトップ取り」 |

### B. 点数（`points`）

| キー | 天鳳三麻 | 出典・根拠 | 雀魂三麻 | 出典 |
|---|---|---|---|---|
| `points.starting` | `35000` | T3「35000開始の40000点返し」 | `35000` | M4「配原：35000」 |
| `points.returning` | `40000` | T3「35000開始の40000点返し」 | `35000` | M4「35000点開始の35000点返し」 |
| `points.uma` | `[20000, 0, -20000]` | T3「順位ウマ +20, 0, -20」 | `[15000, 0, -15000]` | M4「ウマ15-0-15（順位ウマのみ）」 |
| `points.tsumo_payment` | `loss` | **オーナー確認（2026-11-22）**「ツモ損あり」 | `loss` | M1「三人麻雀段位戦ではツモ損が有効です」 |
| `points.honba_ron` | `200` | **オーナー 2026-12-18**（D-173）。TJ の雀荘戦の表「三南=200」。RiichiEnv 0.4.12 `score.rs`。前の 1000（オーナー確認 2026-11-22）は凍結した v1 に残す | `200` | **オーナー 2026-12-18**（D-173。RiichiEnv の雀魂の設定と同じ）。前の 300（質問票 Q2）は v1 に残す |
| `points.honba_tsumo_each` | `100` | **オーナー 2026-12-18**（D-173）。ロン 200 の 2 人分。前の 500（オーナー確認 2026-11-22）は v1 に残す | `100` | **オーナー確認（2026-11-28）**質問票 Q3（2026-12-18 も同じ値） |
| `points.noten_penalty_total` | `2000` | **オーナー確認（2026-11-22）**「場に 2000点」 | `2000` | **オーナー確認（2026-11-28）**質問票 Q4 |
| `points.riichi_deposit` | `1000` | **オーナー確認（2026-11-22）**「1000点」 | `1000` | **オーナー確認（2026-11-28）**質問票 Q5 |
| `points.kiriage_mangan` | `false` | 雀荘戦との差から（TJ「切り上げ満貫」） | `false` | **オーナー確認（2026-11-28）**質問票 Q6 |
| `points.kazoe_yakuman` | `true` | TY「数え役満は13翻以上」 | `true` | **オーナー確認（2026-11-28）**質問票 Q7 |
| `points.min_han` | `1` | T4「2飜縛りなし/常に1飜縛り」 | `1` | M4「常に1飜縛り」 |
| `points.double_wind_pair_fu` | `4` | T4「連風牌は4符」 | `4` | M4「連風牌がアタマになった場合は4符」 |
| `points.rinshan_tsumo_fu` | `true` | T4「嶺上ツモも2符加算」 | `true` | M4「嶺上開花のツモ時は通常のツモと同じ2符」 |
| `points.scoring` | `"fu_han"` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `"fu_han"` | 本PJ（同じ） |
| `points.ron_per_han` | `2` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `2` | 本PJ（同じ） |
| `points.tsumo_each_per_han` | `1` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `1` | 本PJ（同じ） |
| `points.one_han_promote_to` | `0` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `0` | 本PJ（同じ） |
| `points.ron_per_hit` | `2` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-3） | `2` | 本PJ（同じ） |
| `points.tsumo_each_per_hit` | `2` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-3） | `2` | 本PJ（同じ） |

### C. 牌（`tiles`）

| キー | 天鳳三麻 | 出典・根拠 | 雀魂三麻 | 出典 |
|---|---|---|---|---|
| `tiles.manzu` | `terminals_only` | T3「二萬～八萬を使用しない」「ドラ表示『一萬』のドラは『九萬』」 | `terminals_only` | M4「二萬～八萬を使用しない」「一萬」→九萬→一萬 |
| `tiles.red_fives.m` | `0` | T3（5m を使わない） | `0` | M4「赤ドラ：2枚」、萬子は1m・9mだけ |
| `tiles.red_fives.p` | `1` | **オーナー確認（2026-11-22）**「赤あり（5p・5s 各1）」。T4「赤ありルールでの枚数：各1枚」 | `1` | M4「赤ドラ：2枚」（m = 0 は萬子が1m・9mだけ）＋**オーナー確認（2026-11-28）**質問票 Q8・Q9（5p・5s 各1） |
| `tiles.red_fives.s` | `1` | **オーナー確認（2026-11-22）**「赤あり（5p・5s 各1）」 | `1` | M4「赤ドラ：2枚」（m = 0 は萬子が1m・9mだけ）＋**オーナー確認（2026-11-28）**質問票 Q8・Q9（5p・5s 各1） |
| `tiles.red_sevens.m` | `0` | 本PJ（今の動作のまま。2026-12-11 に足したキー、段 F1-1a） | `0` | 本PJ（同じ） |
| `tiles.red_sevens.p` | `0` | 本PJ（今の動作のまま。2026-12-11 に足したキー、段 F1-1a） | `0` | 本PJ（同じ） |
| `tiles.red_sevens.s` | `0` | 本PJ（今の動作のまま。2026-12-11 に足したキー、段 F1-1a） | `0` | 本PJ（同じ） |
| `tiles.rainbow_sevens.m` | `0` | 本PJ（今の動作のまま。2026-12-11 に足したキー、段 F1-1a） | `0` | 本PJ（同じ） |
| `tiles.rainbow_sevens.p` | `0` | 本PJ（今の動作のまま。2026-12-11 に足したキー、段 F1-1a） | `0` | 本PJ（同じ） |
| `tiles.rainbow_sevens.s` | `0` | 本PJ（今の動作のまま。2026-12-11 に足したキー、段 F1-1a） | `0` | 本PJ（同じ） |
| `tiles.pocchi` | `0` | 本PJ（今の動作のまま。2026-12-11 に足したキー、段 F1-1a） | `0` | 本PJ（同じ） |
| `tiles.dead` | `[]` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `[]` | 本PJ（同じ） |
| `tiles.kokushi_only` | `[]` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `[]` | 本PJ（同じ） |
| `tiles.seven_as_nine` | `[]` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `[]` | 本PJ（同じ） |

### C'. 王牌（`wall`）

| キー | 天鳳三麻 | 出典・根拠 | 雀魂三麻 | 出典 |
|---|---|---|---|---|
| `wall.dora_indicator_slots` | `5` | T4「カンドラあり」「四槓散了」から 1＋4 枚と導いた（直接の記載なし） | `5` | **オーナー確認（2026-11-28）**質問票 Q10 |
| `wall.dead_wall` | `14` | **オーナー確認（2026-11-22）**「王牌は常に14枚」 | `14` | **オーナー確認（2026-11-28）**質問票 Q11 |
| `wall.rinshan_max` | `8` | T3「嶺上牌は8枚」 | `8` | M4「嶺上牌は8枚」 |
| `wall.layout` | `"dead_wall_constant"` | 本PJ（今の動作のまま。2026-12-12 に足したキー、段 F1-1b） | `"dead_wall_constant"` | 本PJ（同じ） |
| `wall.rinshan_tiles` | `0` | 本PJ（今の動作のまま。2026-12-12 に足したキー、段 F1-1b） | `0` | 本PJ（同じ） |
| `wall.kan_dora_column_drawn` | `"no_kan"` | 本PJ（今の動作のまま。`layout` が `dead_wall_constant` なので使わない。段 F1-1b） | `"no_kan"` | 本PJ（同じ） |
| `wall.haitei_on_last_rinshan` | `false` | 本PJ（今の動作のまま。2026-12-13 に足したキー、D-171 の 8） | `false` | 本PJ（同じ） |

### E. 鳴き・和了（`calls`）

| キー | 天鳳三麻 | 出典・根拠 | 雀魂三麻 | 出典 |
|---|---|---|---|---|
| `calls.chi` | `false` | T3「チーはできない」 | `false` | M4「チーは禁止」 |
| `calls.kuitan` | `true` | **オーナー確認（2026-11-22）**「喰いタンあり」。T4「喰い断なし/あり選択」 | `true` | M4「喰い断：あり」 |
| `calls.atozuke` | `true` | T4「後付けあり」 | `true` | M4「後付け：あり」 |
| `calls.kuikae` | `forbidden` | T4「喰い替えなし」 | `forbidden` | **オーナー確認（2026-11-28）**質問票 Q12 |
| `calls.haitei_call` | `false` | T4「海底牌は鳴けない」 | `false` | **オーナー確認（2026-11-28）**質問票 Q13 |
| `calls.kan_on_haitei` | `false` | 本PJ（今の動作のまま。2026-12-07 に足したキー、DECISION_POINTS #14。オーナー確認（2026-12-07）「天鳳三麻・雀魂三麻は今の動作のまま」） | `false` | 本PJ（同じ） |
| `calls.max_ron` | `2` | T4「ダブロンあり」、**オーナー確認（2026-11-22）**「放銃者以外の2人が同時にロン：両方とも和了」 | `2` | M4 三人麻雀「ダブロンあり」 |
| `calls.multi_ron_deposit` | `upstream` | T4「積み棒/供託は上家取り」 | `upstream` | M4「積み棒/供託は上家取り」 |
| `calls.furiten_on_yakuless_pass` | `true` | **オーナー確認（2026-11-28）**「役なしでも見逃しになる」（D-044） | `true` | **オーナー確認（2026-11-28）**「役なしでも見逃しになる」（D-044） |

### E'. 立直（`riichi`）

| キー | 天鳳三麻 | 出典・根拠 | 雀魂三麻 | 出典 |
|---|---|---|---|---|
| `riichi.min_points` | `1000` | T4「得点が1000点以上でツモ巡がある場合に可能」 | `1000` | M4「持ち点が1000点以上でツモ番がある場合に可能」 |
| `riichi.requires_draw` | `true` | T4（同上）＋**オーナー確認（2026-11-28）**回答F「ツモ山の残りが3枚以上必要（自分のツモ番が少なくとも1回残る）」 | `true` | M4「ツモ番がある場合に可能」＋**オーナー確認（2026-11-28）**回答F（残り3枚以上） |
| `riichi.furiten_riichi` | `true` | T4「振聴リーチあり」 | `true` | M4「フリテンリーチあり」 |
| `riichi.ankan_after_riichi` | `wait_unchanged` | T4「待ちが変わらない場合のみ。送り槓不可、牌姿や役の増減は不問」 | `wait_unchanged` | M4「待ち牌の種類が変わらない場合のみ。送り槓不可、牌姿や役の増減は不問」 |
| `riichi.no_deposit_on_deal_in` | `true` | T4「リーチ宣言牌で放銃した場合は供託料は発生しない」 | `true` | **オーナー確認（2026-11-28）**質問票 Q14 |
| `riichi.pure_karaten_riichi` | `false` | **オーナー 2026-12-18**（D-173、D-033 B1 を直した）。RiichiEnv 0.4.12 `hand_evaluator_3p.rs`。v1 は `true` | `false` | **オーナー 2026-12-18**（D-173）。M4「カラテンの形式は手持ち4枚での単騎待ちのみ不可」とも合う。v1 は `true` |

### E''. ドラ・一発（`dora`）

| キー | 天鳳三麻 | 出典・根拠 | 雀魂三麻 | 出典 |
|---|---|---|---|---|
| `dora.ippatsu` | `true` | TY【懸賞】一発 | `true` | M4「北を抜いた時点で、一発…の判定が消える」（一発がある前提） |
| `dora.ura` | `true` | TY【懸賞】裏ドラ | `true` | M4「槓ドラ/槓裏あり」（裏ドラがある前提） |
| `dora.kan_dora` | `true` | T4「カンドラ/カン裏あり」 | `true` | M4「槓ドラ/槓裏あり」 |
| `dora.kan_ura` | `true` | T4「カンドラ/カン裏あり」 | `true` | M4「槓ドラ/槓裏あり」 |
| `dora.kan_dora_timing` | `ankan_immediate` | T4「明槓/加槓は後めくり（打牌または続く嶺上の直前）」＋**オーナー 2026-12-18**（D-173、回答C を直した：打牌の直後・応答の前にめくり、その打牌へのロンに乗る）。v1 は `ankan_immediate_after_pass` | `ankan_immediate` | M4「暗槓は即乗り、明槓/加槓は後めくり（打牌後または続く槓の直前）」＋**オーナー 2026-12-18**（D-173）。v1 は `ankan_immediate_after_pass` |
| `dora.chankan_precedes_pending_kan_dora` | `true` | T4「続く嶺上の直前」＋**オーナー 2026-12-18**（D-173）：前の槓の後めくりのドラは、加槓への槍槓が通った後（嶺上牌の直前）にめくる。RiichiEnv 0.4.12 の天鳳の設定。2026-12-18 に足したキー、v1 は `false` | `false` | 加槓の宣言でめくる（今の動作。RiichiEnv の雀魂の設定） |
| `dora.kita_ron_precedes_pending_kan_dora` | `true` | 北抜きへのロンの判定が先（今の動作。RiichiEnv の天鳳の設定）。2026-12-18 に足したキー | `false` | **オーナー 2026-12-18**（D-173）：北抜きの宣言でめくり、北へのロンに乗る。RiichiEnv の雀魂の設定。v1 は `true` |
| `dora.kan_dora_on_kita` | `true` | **オーナー確認（2026-11-28）**「北抜きを宣言し、その補充のための嶺上牌をツモる直前にめくる」 | `true` | **オーナー確認（2026-11-28）**（天鳳三麻と同じ） |
| `dora.ippatsu_on_chankan` | `true` | **オーナー確認（2026-12-03）**D-090「加槓への槍槓では一発を付ける。一発を消すのは加槓が成立した時点」（夜間の majiang-core との差分テストで見つかった） | `true` | **オーナー確認（2026-12-03）**D-090（天鳳三麻と同じ） |
| `dora.red_seven_han` | `0` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `0` | 本PJ（同じ） |
| `dora.rainbow_seven_han` | `0` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `0` | 本PJ（同じ） |

### D. 北（`kita`）

| キー | 天鳳三麻 | 出典・根拠 | 雀魂三麻 | 出典 |
|---|---|---|---|---|
| `kita.mode` | `nukidora` | T3「北は抜きドラ」 | `nukidora` | M2（抜き北を前提とした説明） |
| `kita.mandatory` | `false` | **オーナー確認（2026-11-22）**「任意（抜かずに手牌で使える）」 | `false` | **オーナー確認（2026-11-28）**質問票 Q15 |
| `kita.after_pon` | `false` | T3「ポンの直後は抜けない」 | `false` | **オーナー確認（2026-11-28）**質問票 Q16 |
| `kita.after_riichi` | `drawn_only` | **オーナー確認（2026-11-22）**「ツモってきた北を抜くか抜かないかを選べる」 | `drawn_only` | **オーナー確認（2026-11-28）**質問票 Q17 |
| `kita.ron_on_kita` | `true` | T3「抜いた北は役満以外でも和了可能」、**オーナー確認（2026-11-22）**「北を抜いたとき…北待ちで役がある人はロンできる」 | `true` | M2「役がある場合、抜き北に対してロンできます」 |
| `kita.ron_on_discard` | `true` | **オーナー確認（2026-11-22）**「北を切ったとき、北待ちで役がある人はロンできる」 | `true` | **オーナー確認（2026-11-28）**質問票 Q18 |
| `kita.ron_counts_as_chankan` | `false` | **オーナー確認（2026-11-22）**「付かない」 | `false` | M2「槍槓の役はつかない仕様」 |
| `kita.breaks_ippatsu` | `true` | T3「抜きは鳴きと同じ扱い(一発/地和/九種/両立直は消える)」 | `true` | M4「北を抜いた時点で、一発、ダブルリーチや九種九牌の判定が消える」 |
| `kita.ippatsu_on_kita_ron` | `true` | **オーナー確認（2026-11-28）**D-046「つく」 | `true` | **オーナー確認（2026-11-28）**D-046「つく」 |
| `kita.breaks_first_turn` | `true` | T3（同上） | `true` | M4（前の行と同じ記述） |
| `kita.north_as_meld` | `otakaze` | T3「北を面子で使用した場合はオタ風」 | `otakaze` | M4「北を面子で使用した場合はオタ風」 |
| `kita.dora_per_kita` | `1` | T3「北は抜きドラ」（1枚でドラ1） | `1` | **オーナー確認（2026-11-28）**質問票 Q19 |
| `kita.furiten` | `false` | **オーナー確認（2026-11-28）**D-033 B5（今の動作のまま） | `false` | **オーナー確認（2026-11-28）**D-033 B5（今の動作のまま） |
| `kita.pon_north` | `true` | **オーナー確認（2026-11-28）**D-033 B6（今の動作のまま） | `true` | **オーナー確認（2026-11-28）**D-033 B6（今の動作のまま） |
| `kita.daiminkan_north` | `true` | **オーナー確認（2026-11-28）**D-041 | `true` | **オーナー確認（2026-11-28）**D-041 |
| `kita.ankan_north` | `true` | **オーナー確認（2026-11-28）**D-041 | `true` | **オーナー確認（2026-11-28）**D-041 |
| `kita.on_haitei` | `false` | 本PJ（今の動作のまま。2026-12-07 に足したキー、DECISION_POINTS #14。オーナー確認（2026-12-07）「天鳳三麻・雀魂三麻は抜けない」） | `false` | 本PJ（同じ） |
| `kita.discardable` | `true` | 本PJ（今の動作のまま。2026-12-07 に足したキー） | `true` | 本PJ（同じ） |
| `kita.tiles` | `["N"]` | 本PJ（今の動作のまま。2026-12-13 に足したキー、D-171） | `["N"]` | 本PJ（同じ） |
| `kita.replacement_draw` | `rinshan` | 本PJ（今の動作のまま。2026-12-13 に足したキー、D-171） | `rinshan` | 本PJ（同じ） |
| `kita.ron_on_kita_hands` | `any` | 本PJ（今の動作のまま。2026-12-13 に足したキー、D-171） | `any` | 本PJ（同じ） |

### F. 流局（`draws`）

| キー | 天鳳三麻 | 出典・根拠 | 雀魂三麻 | 出典 |
|---|---|---|---|---|
| `draws.kyushu_kyuhai` | `true` | T4 途中流局「九種九牌」 | `true` | M4「途中流局は九種九牌・四槓散了のみ」 |
| `draws.suukaikan` | `true` | T4 途中流局「四槓散了」 | `true` | M4（前の行と同じ記述） |
| `draws.kita_after_fourth_kan_aborts` | `true` | **オーナー 2026-12-18**（D-173）：4 回目の槓（2 人以上の槓）の後の北抜きが通ったら四槓散了。宣言の時に後めくりのドラが残っていれば流さない。RiichiEnv 0.4.12 の天鳳の設定（`state_3p/sanma.rs`）。2026-12-18 に足したキー、v1 は `false`（北抜きでは流さず、次の打牌が通った時に流れる） | `false` | **オーナー 2026-12-18**（D-173。RiichiEnv の雀魂の設定、今の動作） |
| `draws.suukaikan_ron_only` | `true` | **オーナー確認（2026-12-03）**D-095「4回目の槓の後の打牌ではロンだけを聞く」（夜間の RiichiEnv との差分テストで見つかった） | `true` | **オーナー確認（2026-12-03）**D-095（天鳳三麻と同じ） |
| `draws.all_riichi` | `false` | **オーナー確認（2026-11-22）**「3人全員の立直：流局しない」 | `false` | M4（前の行と同じ記述） |
| `draws.same_wind_discards` | `false` | **オーナー確認（2026-11-22）**「第1打が3人とも同じ風牌：流局しない」 | `false` | M4（前の行と同じ記述） |
| `draws.all_ron` | `false` | **オーナー確認（2026-11-22）**「放銃者以外の2人が同時にロン：両方とも和了（ダブロン）」 | `false` | M4「ダブロンあり」（流局にしない） |
| `draws.abortive_renchan` | `true` | T4「すべて連荘」 | `true` | M4「すべて連荘」 |
| `draws.nagashi_mangan` | `true` | 「流し満貫あり」＋**オーナー確認（2026-11-28）**回答D「聴牌料の清算を満貫の清算に代える。連荘は親の聴牌で決める」 | `true` | M4「流し満貫あり。聴牌清算を満貫清算に代替。親の聴牌で連荘」 |
| `draws.nagashi_value` | `"mangan"` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `"mangan"` | 本PJ（同じ） |
| `draws.nagashi_payment` | `as_tsumo` | **オーナー確認（2026-11-28）**D-033 B3（今の動作のまま） | `as_tsumo` | **オーナー確認（2026-11-28）**D-033 B3（今の動作のまま） |
| `draws.nagashi_pays_honba` | `false` | **オーナー確認（2026-11-28）**D-033 B2（今の動作のまま） | `false` | **オーナー確認（2026-11-28）**D-033 B2（今の動作のまま） |
| `draws.nagashi_takes_kyotaku` | `false` | **オーナー確認（2026-11-28）**D-033 B2（今の動作のまま） | `false` | **オーナー確認（2026-11-28）**D-033 B2（今の動作のまま） |
| `draws.nagashi_with_own_calls` | `true` | **オーナー確認（2026-11-28）**D-033 B4（今の動作のまま） | `true` | **オーナー確認（2026-11-28）**D-033 B4（今の動作のまま） |
| `draws.renchan` | `tenpai` | T4「ノーテン親流れ、聴牌連荘」 | `tenpai` | M4「ノーテン親流れ、聴牌連荘」 |
| `draws.keishiki_tenpai` | `no_pure_karaten` | T4「形式聴牌あり。5枚目を待つ聴牌あり(手牌＝純手牌＋副露手牌として純手牌で４枚使用していなければ成立)」（**オーナー 2026-12-18**、SANMA_RULES_FIX_PLAN §1 の 7）。前の値 `any`（オーナー確認 2026-11-28 I-1）は、T4 の引用がカッコの中の条件（手の中で 4 枚使っていれば成立しない）を省いていたため。凍結した `tenhou-sanma-v1` は `any` のまま | `no_pure_karaten` | M4「形式聴牌あり。カラテンの形式は手持ち4枚での単騎待ちのみ不可」＋**オーナー確認（2026-11-28）**I-1 |
| `draws.noten_declaration` | `false` | **オーナー確認（2026-11-22）**「ノーテン宣言なし」 | `false` | **オーナー確認（2026-11-28）**質問票 Q21 |

### G'. 役（`yaku`、段 F1-2）

| キー | 天鳳三麻 | 出典・根拠 | 雀魂三麻 | 出典 |
|---|---|---|---|---|
| `yaku.chiitoi_quads` | `0` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `0` | 本PJ（同じ） |
| `yaku.han.chanta_closed` | `2` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `2` | 本PJ（同じ） |
| `yaku.han.chanta_open` | `1` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `1` | 本PJ（同じ） |
| `yaku.han.junchan_closed` | `3` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `3` | 本PJ（同じ） |
| `yaku.han.junchan_open` | `2` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `2` | 本PJ（同じ） |
| `yaku.han.honroutou_closed` | `2` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `2` | 本PJ（同じ） |
| `yaku.han.honroutou_open` | `2` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `2` | 本PJ（同じ） |
| `yaku.extra_yakuman` | `[]` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `[]` | 本PJ（同じ） |
| `yaku.riichi_only_ron_yakuman` | `false` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `false` | 本PJ（同じ） |

### G. 役満（`yakuman`）

| キー | 天鳳三麻 | 出典・根拠 | 雀魂三麻 | 出典 |
|---|---|---|---|---|
| `yakuman.composite` | `true` | TY「役満は複合あり」 | `true` | M4「役満の複合あり」 |
| `yakuman.double_special` | `false` | TY「四暗刻単騎・国士無双十三面待ち等はすべてシングル役満」 | `true` | **オーナー確認（2026-11-28）**質問票 Q22 |
| `yakuman.pao` | `[daisangen, daisuushii]` | T4「大三元/大四喜のパオあり」「四槓子のパオなし」 | `["daisangen", "daisuushii"]` | M4「パオ（責任払い）あり（大三元/大四喜のみ）」 |
| `yakuman.pao_ron_split` | `true` | T4「ツモ＝全額・ロン＝折半」 | `true` | M4「ツモ＝全額・ロン＝折半」 |
| `yakuman.pao_scope` | `full` | **オーナー確認（2026-11-28）**I-3「複合役満は全額が責任払い」 | `pao_yaku_only` | M4「複合役満の場合にはパオ部分のみ責任払い」＋**オーナー確認（2026-11-28）**I-3 |
| `yakuman.pao_honba` | `pao` | **オーナー確認（2026-11-28）**I-3「積み棒はツモでもロンでも包の人が全額」 | `pao` | M4「積み棒は包」＋**オーナー確認（2026-11-28）**I-3（ツモでもロンでも包の人が全額） |
| `yakuman.pao_tsumo_honba` | `tsumo_total` | 本PJ（天鳳三麻は本場のロン200＝ツモ100×2で、どちらの値でも同じ額。v1 もロン1000＝ツモ500×2で同じ） | `tsumo_total` | **オーナー確認（2026-11-28）**D-032「200点（1人100点×2人分）」 |
| `yakuman.kokushi_ron_on_ankan` | `false` | TY「他家が暗槓した牌では国士無双はあがれない」 | `true` | M4「国士無双の暗槓の槍槓あり」 |
| `yakuman.tenhou_win_tile` | `best` | **オーナー確認（2026-11-28）**I-4「手牌14枚のうち最も高得点になる牌を和了牌とみなす」 | `best` | M4「天和発生時は、最も高得点となる牌をツモ牌とする」＋**オーナー確認（2026-11-28）**I-4 |
| `yakuman.han_value` | `40` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `40` | 本PJ（同じ） |
| `yakuman.suuankou_han` | `30` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `30` | 本PJ（同じ） |

### H. 祝儀（`chips`）

| キー | 天鳳三麻 | 出典・根拠 | 雀魂三麻 | 出典 |
|---|---|---|---|---|
| `chips.enabled` | `false` | 雀荘戦との差から（TJ「祝儀は一発/赤/裏/役満」は雀荘戦だけ） | `false` | オーナー確認（2026-11-26）「雀魂段位には祝儀の概念はない」 |
| `chips.values.ippatsu` | `1` | 本PJ（祝儀なしなので使わない。値は参考として TJ の雀荘戦） | `1` | 本PJ（祝儀なしなので使わない） |
| `chips.values.aka` | `1` | 本PJ（祝儀なしなので使わない。値は参考として TJ の雀荘戦） | `1` | 本PJ（祝儀なしなので使わない） |
| `chips.values.ura` | `1` | 本PJ（祝儀なしなので使わない。値は参考として TJ の雀荘戦） | `1` | 本PJ（祝儀なしなので使わない） |
| `chips.values.aka_when_open` | `true` | 本PJ（祝儀なしなので使わない。値は参考として TJ の雀荘戦） | `true` | 本PJ（祝儀なしなので使わない） |
| `chips.values.yakuman_ron` | `10` | 本PJ（祝儀なしなので使わない。値は参考として TJ の雀荘戦） | `10` | 本PJ（祝儀なしなので使わない） |
| `chips.values.yakuman_tsumo_each` | `5` | 本PJ（祝儀なしなので使わない。値は参考として TJ の雀荘戦） | `5` | 本PJ（祝儀なしなので使わない） |
| `chips.values.kazoe_yakuman_counts` | `false` | 本PJ（祝儀なしなので使わない。値は参考として TJ の雀荘戦） | `false` | 本PJ（祝儀なしなので使わない） |
| `chips.values.point_value` | `5000` | 本PJ（祝儀なしなので使わない。値は参考として TJ の雀荘戦） | `5000` | 本PJ（祝儀なしなので使わない） |
| `rake.mode` | `"none"` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `"none"` | 本PJ（同じ） |
| `rake.min` | `1` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `1` | 本PJ（同じ） |
| `rake.unit` | `10` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `10` | 本PJ（同じ） |
| `rake.max` | `4` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-2） | `4` | 本PJ（同じ） |
| `alice.enabled` | `false` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-3） | `false` | 本PJ（同じ） |
| `alice.mode_pocchi_ippatsu_tsumo` | `"tulip_tulip"` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-3） | `"tulip_tulip"` | 本PJ（同じ） |
| `alice.mode_ippatsu_tsumo` | `"tulip_alice"` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-3） | `"tulip_alice"` | 本PJ（同じ） |
| `alice.mode_other` | `"alice_alice"` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-3） | `"alice_alice"` | 本PJ（同じ） |
| `alice.fall_start` | `"rainbow_count"` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-3） | `"rainbow_count"` | 本PJ（同じ） |
| `alice.hits_on_yakuman` | `false` | 本PJ（今の動作のまま。2026-12-14 に足したキー、段 F1-3） | `false` | 本PJ（同じ） |

### I. 牌譜の公開範囲（`log_visibility`）

| キー | 天鳳三麻 | 出典・根拠 | 雀魂三麻 | 出典 |
|---|---|---|---|---|
| `log_visibility.ankan` | `open` | 本PJ（LOG_FORMAT §5） | `open` | 本PJ |
| `log_visibility.ryukyoku_reveal` | `tenpai_only` | 本PJ（LOG_FORMAT §4.4） | `tenpai_only` | 本PJ |

### J. 持ち時間（`time`、D-168。対戦の画面だけが使う）

| キー | 天鳳三麻 | 出典・根拠 | 雀魂三麻 | 出典 |
|---|---|---|---|---|
| `time.enabled` | `false` | オーナーの決定（2026-12-12）D-168「既定の値のまま（持ち時間なし）」 | `false` | 同じ |
| `time.per_action` | `0.0` | 同じ（持ち時間なしなので使わない） | `0.0` | 同じ |
| `time.reserve` | `0.0` | 同じ（持ち時間なしなので使わない） | `0.0` | 同じ |

フィーバーの予定の値（予備 20 秒 ＋ 1 手 3.0 秒）は `docs/research/FEVER_RULES_PLAN.md` §2 の #42。

---

## 集計（`python` で上の「値の一覧」の出典の列を数えた値。全 105 キー。2026-12-07 に足した 3 キーは本PJの値に数えた。その後に足したキー〔牌・山・持ち時間〕は数えていない）
出典が「オーナー確認」で始まるものをオーナー確認、「本PJ」で始まるものを本PJの値、「*仮*」を仮、それ以外（T3・T4・TY・M1〜M4 の記述で始まるもの。公式の記述にオーナー確認を足したものを含む）を公式で確認に数えた。

| | 公式で確認 | オーナー確認 | 本PJの値 | 仮 |
|---|---|---|---|---|
| 天鳳三麻 | 54 | 36 | 15 | **0** |
| 雀魂三麻 | 58 | 33 | 14 | **0** |

- 天鳳三麻のオーナー確認は 2026-11-22 の回答と 2026-11-28 の回答（`table.extension_threshold` は 2026-11-26 に 40000 へ訂正）
- 雀魂三麻は 2026-11-26 に M4 を反映（76 → 22）、2026-11-28 に質問票の回答を反映（22 → 1）、D-032 で残りの1つも確定（1 → 0）
- 天鳳三麻の未確認の項目はない（テスト `tenhou_preset_has_no_provisional_values`）。`yakuman.pao_tsumo_honba` は本PJの値だが、天鳳三麻ではどちらの値でも同じ額になる
- 祝儀の値（`chips.values.*`）は、両プリセットとも `chips.enabled = false` なので使わない。参考として天鳳の雀荘戦（TJ）の値を入れ、本PJの値として数えた

## 凍結したプリセット（2026-12-18、D-173、SANMA_RULES_FIX_PLAN §2）
- `rules/tenhou-sanma-v1.toml`・`rules/mjsoul-sanma-v1.toml`（`presets::tenhou_sanma_v1()`・`mjsoul_sanma_v1()`）は、2026-12-18 の直しの前の値の写し。足したキー 3 つは足す前の動作の値（`chankan_precedes_pending_kan_dora = false`・`kita_ron_precedes_pending_kan_dora = true`・`kita_after_fourth_kan_aborts = false`）
- 足す前の値のキーは牌譜に書かないので、凍結の名前で打った牌譜は直しの前と同じ（LOG_FORMAT §4.3）。D-147 の A テスト・前の指紋・金の牌譜・対戦（s3@u560 が直しの前の本場で学んだため。切り替えはオーナーが決める）は凍結の名前で回す
- 上の表の値は直した後の値。直す前の値は各行の「v1 は」の注と、凍結のファイルにある
- `rules/tenhou-yonma-v1.toml`（`presets::tenhou_yonma_v1()`・`by_name("tenhou-yonma-v1")`、2026-12-28、GAME_RULES_EDIT §11 の 3）は、`tenhou-yonma` の値の写し（対戦の詳細設定の `base` に使う版の名前）。
  今は値が全部同じ（テスト `tenhou_yonma_v1_is_a_frozen_copy`：書いた木・カタログの全部のキーの値・`Rules` が同じ）。`tenhou-yonma` を直す時は、こちらは直さずにそのテストを「違うキーの一覧」に書き替える

## 天鳳四麻相当（`tenhou-yonma`、2026-12-26、YONMA_PLAN）
- データファイルは `rules/tenhou-yonma.toml`（`presets::tenhou_yonma()`・`by_name("tenhou-yonma")`）。段位戦 4 人打ちの喰赤・東南戦。
  全項目（176）に値を書いた（`presets_are_complete_and_valid`）。対戦で出すのは半荘だけ（Q-Y9）。`table.length` で 1 局戦にもできる（テスト `tenhou_yonma_single_kyoku_ends_after_one_kyoku`）
- 出典：T4・TY・TJ（上の表、2026-12-26 にも読んだ）と、オーナーの答え（2026-12-26、YONMA_PLAN §6.1 の Q-Y1〜Q-Y4）。項目ごとの出典は TOML の各行の注と YONMA_PLAN §3
- **仮の値はない**（`meta.provisional = []`、テスト `tenhou_yonma_preset_is_four_players_with_no_provisional_values`）。マニュアルに数のない値（本場 300/100・聴牌料 3000・
  喰赤）と、三麻で決めた値をそのまま使う項目（Q-Y3、`kan_dora_timing = "ankan_immediate"`・`chankan_precedes_pending_kan_dora = true`・`pao_honba = "pao"`・`tenhou_win_tile = "best"` など）はオーナーの答え
- 大明槓の嶺上開花の責任払い（`calls.daiminkan_rinshan_pao`、2026-12-26 に足したキー）は「なし」（Q-Y4、オーナー 2026-12-26）。今のプリセットはどれも `false`
- 天鳳三麻（`tenhou-sanma`）と値が違うキー（`rules/*.toml` を比べた値。ほかの 160 キーは同じ）：

| キー | 天鳳三麻 | 天鳳四麻 | 天鳳四麻の出典 |
|---|---|---|---|
| `table.num_players` | `3` | `4` | 4人打ち |
| `table.extension_threshold` | `40000` | `30000` | T4「30000点以上」 |
| `points.starting` | `35000` | `25000` | T4「25000点開始の30000点返し」 |
| `points.returning` | `40000` | `30000` | T4 |
| `points.uma` | `[20000, 0, -20000]` | `[20000, 10000, -10000, -20000]` | T4「順位ウマ 10-20」 |
| `points.tsumo_payment` | `loss` | `standard` | 4人打ち（ツモ損なし） |
| `points.honba_ron` | `200` | `300` | オーナー 2026-12-26（Q-Y2） |
| `points.noten_penalty_total` | `2000` | `3000` | オーナー 2026-12-26（Q-Y2） |
| `tiles.manzu` | `terminals_only` | `all` | 4人打ち |
| `tiles.red_fives.m` | `0` | `1` | オーナー 2026-12-26（Q-Y1）、T4「赤ありルールでの枚数：各1枚」 |
| `wall.rinshan_max` | `8` | `4` | 4人打ち（嶺上牌は 4 枚） |
| `calls.chi` | `false` | `true` | 4人打ち |
| `kita.mode` | `nukidora` | `none` | 4人打ち（北抜きなし） |
| `draws.all_riichi` | `false` | `true` | T4 途中流局「四家立直」 |
| `draws.same_wind_discards` | `false` | `true` | T4 途中流局「四風連打」 |
| `draws.all_ron` | `false` | `true` | T4 途中流局「三家和了」 |

- 打ち比べ（2026-12-26、YONMA_PLAN §4.1・§4.2）：RiichiEnv 0.4.12（`difftest-riichienv --rule tenhou-yonma`：手牌・和了と点数・局・半荘〔西入を含む〕・狙った局面）と
  majiang-core 1.4.1（`difftest-majiang --rule tenhou-yonma`：包の範囲と積み棒だけ majiang-core に合わせる上書き）で、どちらも食い違い 0

## 両プリセットの差分（確認済みの値どうし）
`rules/*.toml` を比べた値（雀魂の仮の値と、使わない祝儀の値を除く）。出典は上の表。

| キー | 天鳳三麻 | 雀魂三麻 |
|---|---|---|
| `points.returning` | `40000` | `35000` |
| `points.uma` | `[20000, 0, -20000]` | `[15000, 0, -15000]` |
| `dora.chankan_precedes_pending_kan_dora` | `true` | `false` |
| `dora.kita_ron_precedes_pending_kan_dora` | `true` | `false` |
| `draws.kita_after_fourth_kan_aborts` | `true` | `false` |
| `yakuman.double_special` | `false` | `true` |
| `yakuman.pao_scope` | `full` | `pao_yaku_only` |
| `yakuman.kokushi_ron_on_ankan` | `false` | `true` |

## 確認してほしい点
- 天鳳三麻：なし
- 雀魂三麻：なし（D-032 で `yakuman.pao_tsumo_honba` も確定）
