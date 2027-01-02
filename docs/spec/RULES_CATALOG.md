# RULES CATALOG — ルールの全項目

<!-- このファイルは生成物。手で編集しない。`cargo run -p rules-catalog -- gen` で作り直す（CI の `rules-catalog -- check` で最新か確かめる） -->

状態：D-025 に基づくルールの体系。**正は Rust の定義**（`crates/mj-core/src/rules.rs` の `Rules` と列挙型、`crates/mj-core/src/catalog.rs`）。

- キーは `rules/*.toml` と牌譜の `game_start.rules` で同じ
- **既定値**はメインのプリセット（天鳳三麻相当、D-011）の値。プリセットはすべての項目に値を書く（`docs/spec/RULES_PRESETS.md`）
- テスト対応表：`fixtures/rules/coverage.toml`。下の「値」の行ごとに、その分岐を確かめるテストを対応付ける（数値の項目は1つ以上）
- 「打ち方」：打ち方に効く項目（RL の観測のルール設定に入れる。D-042）。全項目に必須の印（`Item::play`）で、付け忘れはコンパイルエラーになる

項目数：**184**、テスト対応表の行数（項目 × 値）：**333**

## A. 対局の形（`table`）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `table.num_players` | 人数<br>三麻は3、四麻は4。席0が起家 | 整数 | 3〜4（人） | `3` | 効く | `tiles.manzu`<br>`kita.mode`<br>`points.tsumo_payment`<br>`points.uma` |
| `table.length` | 対局の長さ<br>規定の局数。1局戦の飛びは `table.tobi_single_kyoku` で決める（D-012） | 列挙 | `single`：1局戦（1局だけで終わる。本場・連荘なし）<br>`tonpuu`：東風戦（東場だけ）<br>`hanchan`：東南戦（半荘。東場と南場） | `"hanchan"` | 効く | `table.extension`<br>`table.tobi_single_kyoku` |
| `table.extension` | 延長戦（南入・西入）<br>規定の局数が終わったときに終了点数（`table.extension_threshold`）以上の人がいない場合の扱い。1局戦では使わない | 列挙 | `none`：延長戦なし。規定の局数で必ず終わる<br>`sudden_death`：延長戦あり。規定の局数が終わった時点で終了点数に届いた人がいなければ次の場に入り、届いた人が出た局の終わりで終了（サドンデス） | `"sudden_death"` | 効く | `table.extension_threshold`<br>`table.extension_threshold_counts_kyotaku`<br>`table.extension_last_wind` |
| `table.extension_threshold` | 終了点数（延長戦に入る・抜ける点数）<br>規定の局数が終わったとき、この点数以上の人がいなければ延長戦に入る。延長戦ではこの点数以上の人が出た局の終わりで終了。和了止め・聴牌止めの「終了の条件」にも使う | 整数 | 0〜1000000（点） | `40000` | 効く | `table.extension`<br>`table.extension_threshold_counts_kyotaku`<br>`table.oorasu_stop` |
| `table.extension_threshold_counts_kyotaku` | 終了点数の判定に供託を含める<br>終了点数（`table.extension_threshold`）に届いたかの判定のしかた | 真偽値 | `true`：場に残っている供託をトップが受け取るものとして持ち点に足してから判定する<br>`false`：持ち点だけで判定する（供託は含めない） | `false` | 効く | `table.extension_threshold`<br>`table.leftover_kyotaku` |
| `table.extension_last_wind` | 延長戦の最後の場<br>延長戦でも、この場の最後の局（三麻は3局、四麻は4局）が終わったら必ず終了する | 列挙 | `east`：東<br>`south`：南<br>`west`：西<br>`north`：北 | `"west"` | 効く | `table.extension` |
| `table.extension_renchan` | 延長戦の局での親の連荘<br>延長戦（`table.extension = "sudden_death"`）の局で、親が連荘する（和了・聴牌・途中流局）とき。規定の最後の局（南3局など）では、どちらの値でも親の連荘で続ける | 列挙 | `continue`：延長戦の局で誰かが終了点数に届いていても、親が連荘するときは続ける（和了止め・聴牌止めと飛びを除く。連荘優先）<br>`end_if_reached`：延長戦の局の終わりに終了点数以上の人がいれば、親が連荘しても終わる | `"continue"` | 効く | `table.extension`<br>`table.extension_threshold`<br>`table.oorasu_stop` |
| `table.oorasu_stop` | 和了止め・聴牌止め<br>最終局（延長戦の局を含む）で親が和了・聴牌したときに終わるかどうか。「終了の条件」は、延長戦ありなら親が終了点数以上であること。途中流局の連荘では止めない | 列挙 | `none`：和了止め・聴牌止めなし（最終局で親が和了・聴牌すれば続行）<br>`auto`：最終局で親が和了または聴牌で終えたとき、親が単独トップで終了の条件を満たしていれば自動で終了する | `"auto"` | 効く | `table.extension_threshold`<br>`draws.renchan` |
| `table.tobi` | 飛び<br>局の終わりに持ち点がこの条件になった人がいたら対局を終える（東風戦・東南戦） | 列挙 | `none`：飛びなし（持ち点がマイナスでも続ける）<br>`below_zero`：誰かの持ち点が0点未満になったら終了（ちょうど0点は続行）<br>`zero_or_below`：誰かの持ち点が0点以下になったら終了 | `"below_zero"` | 効く | `table.tobi_single_kyoku` |
| `table.tobi_single_kyoku` | 1局戦での飛び<br>1局戦（`table.length = "single"`）での飛び。本PJでは飛びなし（D-012）。1局戦は1局で終わるので、飛びは終了の判定ではなく「飛んだ」記録だけに使う | 列挙 | `none`：飛びなし（持ち点がマイナスでも続ける）<br>`below_zero`：誰かの持ち点が0点未満になったら終了（ちょうど0点は続行）<br>`zero_or_below`：誰かの持ち点が0点以下になったら終了 | `"none"` | — | `table.length`<br>`table.tobi` |
| `table.tie_break` | 同点のときの順位<br>終了時の持ち点が同じ人の順位とウマ・オカの分け方 | 列挙 | `seat_order`：同点なら起家に近い席（東1局の風順）が上位<br>`split`：同点の人どうしでウマ・オカを等分する（順位は起家に近い方を上として表示） | `"seat_order"` | 効く | `points.uma`<br>`points.returning` |
| `table.leftover_kyotaku` | 終了時に残った供託<br>対局の終了時に場に残っている立直棒の行き先 | 列挙 | `top`：終了時に場に残った供託（立直棒）はトップが受け取る<br>`discard`：終了時に場に残った供託は誰も受け取らない | `"top"` | 効く | `points.riichi_deposit` |

## B. 点数（`points`）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `points.starting` | 配給原点<br>開始時の持ち点。1局戦も同じ（D-012） | 整数 | 0〜1000000（点） | `35000` | 効く | `points.returning` |
| `points.returning` | 返し点<br>精算の基準点。（返し点 − 配給原点）× 人数をトップがオカとして受け取る | 整数 | 0〜1000000（点） | `40000` | 効く | `points.starting`<br>`points.uma` |
| `points.uma` | 順位ウマ<br>精算で順位ごとに足す点数（1位から順、合計0）。RL の報酬の順位点とは別物（D-019） | 整数の配列（人数分） | 各要素 -1000000〜1000000（点）。1位から順に人数分 | `[20000, 0, -20000]` | 効く | `table.tie_break`<br>`points.returning` |
| `points.tsumo_payment` | ツモ和了の支払い<br>三麻でのツモ和了の払い方。四麻は `standard` だけ | 列挙 | `standard`：四麻の支払い（子のツモは親が2人分・子が1人分、親のツモは子が2人分ずつ）。四麻専用<br>`loss`：ツモ損。四麻と同じ1人あたりの額を払い、いない北家の分は誰も払わない<br>`split`：いない北家の分を、残りの支払う人で等分して上乗せする（100点単位に切り上げ） | `"loss"` | 効く | `table.num_players`<br>`points.honba_tsumo_each` |
| `points.honba_ron` | 本場（ロン）<br>1本場あたり、ロン和了で放銃者が和了者に払う点数 | 整数 | 0〜100000（点） | `200` | 効く | `points.honba_tsumo_each`<br>`calls.multi_ron_deposit` |
| `points.honba_tsumo_each` | 本場（ツモ）<br>1本場あたり、ツモ和了で支払う人1人が払う点数 | 整数 | 0〜100000（点） | `100` | 効く | `points.honba_ron` |
| `points.noten_penalty_total` | 聴牌料（ノーテン罰符）<br>荒牌流局のとき場に出る合計。ノーテン者が等分して払い、聴牌者が等分して受け取る（全員聴牌・全員ノーテンなら移動なし） | 整数 | 0〜100000（点） | `2000` | 効く | `draws.keishiki_tenpai`<br>`draws.noten_declaration` |
| `points.riichi_deposit` | 立直の供託<br>立直が成立したときに場に出す点数（立直棒）。次の和了者が受け取る | 整数 | 0〜100000（点） | `1000` | 効く | `riichi.min_points`<br>`riichi.no_deposit_on_deal_in`<br>`table.leftover_kyotaku` |
| `points.kiriage_mangan` | 切り上げ満貫 | 真偽値 | `true`：4翻30符・3翻60符（子 7700・親 11600）を満貫にする<br>`false`：切り上げない（子 7700・親 11600 のまま） | `false` | 効く |  |
| `points.kazoe_yakuman` | 数え役満<br>ドラを含めた翻数で判定する | 真偽値 | `true`：13翻以上を役満にする<br>`false`：13翻以上も三倍満 | `true` | 効く | `chips.values.kazoe_yakuman_counts` |
| `points.min_han` | 飜縛り<br>和了に必要な翻数（ドラ・抜きドラは数えない） | 整数 | 1〜13（翻） | `1` | 効く |  |
| `points.double_wind_pair_fu` | 連風牌の雀頭の符<br>場風と自風が同じ牌の雀頭の符 | 整数 | 2〜4（符） | `4` | 効く |  |
| `points.rinshan_tsumo_fu` | 嶺上開花のツモ符 | 真偽値 | `true`：嶺上開花でもツモ符2符を付ける<br>`false`：嶺上開花にはツモ符を付けない | `true` | 効く |  |
| `points.scoring` | 点数の方式<br>フィーバーは `han_linear`（FS §3：ロン 翻 × 2、ツモ 翻 × 1 を 2 人から。親の差なし、FA）。`han_linear` の牌譜の `hora.fu` は 0、`hora.limit` は `none` か `yakuman`。2026-12-14 に足した（段 F1-2）。足す前の動作は `fu_han` | 列挙 | `fu_han`：翻と符から基本点（満貫・跳満などの区切り）を出し、ロンは子 ×4・親 ×6、ツモは親 ×2・子 ×1 を 100 点単位に切り上げる<br>`han_linear`：点 ＝ 翻 × `points.ron_per_han`（ロン）／翻 × `points.tsumo_each_per_han`（ツモ、支払う人それぞれ）。符・親の差・切り上げ・区切りなし。役満は `yakuman.han_value` 翻（四暗刻は `yakuman.suuankou_han`） | `"fu_han"` | 効く | `points.ron_per_han`<br>`points.tsumo_each_per_han`<br>`points.one_han_promote_to`<br>`yakuman.han_value` |
| `points.ron_per_han` | ロンの 1 翻あたりの点（han_linear）<br>`points.scoring = han_linear` のときだけ使う。フィーバーは 2。2026-12-14 に足した（段 F1-2） | 整数 | 0〜1000（点） | `2` | 効く | `points.scoring` |
| `points.tsumo_each_per_han` | ツモの 1 翻あたりの点（han_linear、1 人分）<br>`points.scoring = han_linear` のときだけ使う。支払う人それぞれが払う（三麻は 2 人、`points.tsumo_payment` は使わない）。フィーバーは 1。2026-12-14 に足した（段 F1-2） | 整数 | 0〜1000（点） | `1` | 効く | `points.scoring` |
| `points.ron_per_hit` | ロンのアリスの 1 ヒットあたりの点<br>`alice.enabled = true` のときだけ使う。ロンの点 ＝ 翻 × `points.ron_per_han` ＋ ヒット × この点（放銃者が払う。FS §3）。フィーバーは 2。2026-12-14 に足した（段 F1-3） | 整数 | 0〜1000（点） | `2` | 効く | `alice.enabled`<br>`points.ron_per_han` |
| `points.tsumo_each_per_hit` | ツモのアリスの 1 ヒットあたりの点（1 人分）<br>`alice.enabled = true` のときだけ使う。ツモの点（支払う人それぞれ）＝ 翻 × `points.tsumo_each_per_han` ＋ ヒット × この点（FS §3）。フィーバーは 2。2026-12-14 に足した（段 F1-3） | 整数 | 0〜1000（点） | `2` | 効く | `alice.enabled`<br>`points.tsumo_each_per_han` |
| `points.one_han_promote_to` | 1 翻の昇格（han_linear）<br>`han_linear` で翻の合計（ドラを含む）が 1 の和了を、この翻として数える（0 なら昇格しない）。リーチのみ（役が立直だけ）は昇格しない（FS §3）。フィーバーは 10。2026-12-14 に足した（段 F1-2）。足す前の動作は 0 | 整数 | 0〜40（翻） | `0` | 効く | `points.scoring`<br>`yaku.riichi_only_ron_yakuman` |

## C. 牌（`tiles`）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `tiles.manzu` | 萬子<br>三麻でも四麻でも `all`・`terminals_only` を選べる（四麻で `terminals_only` にすると 5m がないので、赤 5m `tiles.red_fives.m` は 0）。`ones_sevens_fi_ba` は三麻だけ（フィーバーの三麻）。四麻は `all` だけという決まり（validate の R4）は 2026-12-30 に外した（f4b47435） | 列挙 | `all`：萬子を1m〜9mまですべて使う（四麻）<br>`terminals_only`：2m〜8mを抜き、1m・9mだけを使う（三麻）。ドラは1m→9m→1mと回る<br>`ones_sevens_fi_ba`：1m・7m を各 4 枚、フィ萬・バ萬を各 2 枚（萬子 12 枚、フィーバーの三麻）。フィ萬・バ萬は 3m・5m の枠に置く。ドラは 1m→7m→1m、フィ萬・バ萬はどちらが表示でも両方 | `"terminals_only"` | 効く | `table.num_players`<br>`tiles.red_fives.m` |
| `tiles.red_fives.m` | 赤5mの枚数<br>萬子が `terminals_only` なら0 | 整数 | 0〜4（枚） | `0` | 効く | `tiles.manzu`<br>`chips.values.aka` |
| `tiles.red_fives.p` | 赤5pの枚数 | 整数 | 0〜4（枚） | `1` | 効く | `chips.values.aka` |
| `tiles.red_fives.s` | 赤5sの枚数 | 整数 | 0〜4（枚） | `1` | 効く | `chips.values.aka` |
| `tiles.red_sevens.m` | 赤7mの枚数<br>2026-12-11 に足した（段 F1-1a）。足す前の動作は 0。萬子の 7 のうち赤 7の枚数（赤 7 ＋ 虹 7 は 4 以下。4 なら、ふつうの 7 は出ない）。赤 7の翻は段 F1-2 | 整数 | 0〜4（枚） | `0` | 効く | `tiles.rainbow_sevens.m`<br>`tiles.manzu` |
| `tiles.red_sevens.p` | 赤7pの枚数<br>2026-12-11 に足した（段 F1-1a）。足す前の動作は 0。筒子の 7 のうち赤 7の枚数（赤 7 ＋ 虹 7 は 4 以下。4 なら、ふつうの 7 は出ない）。赤 7の翻は段 F1-2 | 整数 | 0〜4（枚） | `0` | 効く | `tiles.rainbow_sevens.p`<br>`tiles.manzu` |
| `tiles.red_sevens.s` | 赤7sの枚数<br>2026-12-11 に足した（段 F1-1a）。足す前の動作は 0。索子の 7 のうち赤 7の枚数（赤 7 ＋ 虹 7 は 4 以下。4 なら、ふつうの 7 は出ない）。赤 7の翻は段 F1-2 | 整数 | 0〜4（枚） | `0` | 効く | `tiles.rainbow_sevens.s`<br>`tiles.manzu` |
| `tiles.rainbow_sevens.m` | 虹7mの枚数<br>2026-12-11 に足した（段 F1-1a）。足す前の動作は 0。萬子の 7 のうち虹 7の枚数（赤 7 ＋ 虹 7 は 4 以下。4 なら、ふつうの 7 は出ない）。虹 7の翻は段 F1-2 | 整数 | 0〜4（枚） | `0` | 効く | `tiles.red_sevens.m`<br>`tiles.manzu` |
| `tiles.rainbow_sevens.p` | 虹7pの枚数<br>2026-12-11 に足した（段 F1-1a）。足す前の動作は 0。筒子の 7 のうち虹 7の枚数（赤 7 ＋ 虹 7 は 4 以下。4 なら、ふつうの 7 は出ない）。虹 7の翻は段 F1-2 | 整数 | 0〜4（枚） | `0` | 効く | `tiles.red_sevens.p`<br>`tiles.manzu` |
| `tiles.rainbow_sevens.s` | 虹7sの枚数<br>2026-12-11 に足した（段 F1-1a）。足す前の動作は 0。索子の 7 のうち虹 7の枚数（赤 7 ＋ 虹 7 は 4 以下。4 なら、ふつうの 7 は出ない）。虹 7の翻は段 F1-2 | 整数 | 0〜4（枚） | `0` | 効く | `tiles.red_sevens.s`<br>`tiles.manzu` |
| `tiles.pocchi` | 白ポッチの枚数<br>2026-12-11 に足した（段 F1-1a）。足す前の動作は 0。白のうち白ポッチの枚数。白ポッチの働き（立直後の自動のツモ和了など）は段 F1-4 | 整数 | 0〜4（枚） | `0` | 効く | `tiles.manzu` |
| `tiles.dead` | 和了の形に使えない牌<br>この牌を手に持っていると、一般形・七対子・国士無双のどれにもならない（聴牌・待ち・和了の判定から除く）。`Fm`・`Bm` は `tiles.manzu = "ones_sevens_fi_ba"` のときだけ（フィ萬・バ萬。2026-12-16 に `3m`・`5m` から名前を変えた）。2026-12-14 に足した（段 F1-2）。足す前の動作は空 | 列挙の集合 | `1m`：1m<br>`Fm`：フィ萬（`tiles.manzu = "ones_sevens_fi_ba"` の牌）<br>`Bm`：バ萬（`tiles.manzu = "ones_sevens_fi_ba"` の牌） | `[]` | 効く | `tiles.kokushi_only`<br>`tiles.manzu`<br>`kita.tiles` |
| `tiles.kokushi_only` | 国士無双にだけ使える牌<br>この牌を手に持っていると、国士無双のほかの形（一般形・七対子）にならない。`tiles.dead` と同じ牌は書けない。2026-12-14 に足した（段 F1-2）。足す前の動作は空 | 列挙の集合 | `1m`：1m | `[]` | 効く | `tiles.dead`<br>`kita.ron_on_kita_hands` |
| `tiles.seven_as_nine` | 7 を 9 としても読む色<br>和了の判定で、その色の 7 を 1 枚ごとに 7 か 9 として読み、点数の最も高い読み方を使う（国士無双の 9、流し満貫の么九牌にも）。`m` は `tiles.manzu = "ones_sevens_fi_ba"`（8m も 9m もない萬子）のときだけ。2026-12-14 に足した（段 F1-2）。足す前の動作は空 | 列挙の集合 | `m`：萬子（7m を 9m としても読む） | `[]` | 効く | `tiles.manzu`<br>`draws.nagashi_mangan` |
| `tiles.set` | 牌の設定（牌の行の列）<br>牌山の牌を「牌・色・枚数・効果」の行で決める（CUSTOM_TILES_PLAN §2.3、段 2 の T4）。行は `{ tile = "5p", color = "red", count = 1, effects = [[1, 1]] }` の形。空でなければ、牌山の牌と効果はこの表だけから作り、今の牌のキー（赤・白ポッチなど）は何もない値でなければ断る。`tiles.manzu` は読まない（どの値でもよい。Q-フィーバー-27 の答え b）。範囲（1 種類 8 枚まで・合計 200 枚まで・効果の数）はエンジンが確かめる。空でない卓の牌譜は版 1.0（LOG_FORMAT §3.1）。観測には入れず、空でない卓では学んだ AI を外す（mj-features の `NOT_OBSERVED`、Q-対戦-8 の答え）。空の時はルールの木の葉のキーに出さない（[`crate::rules::OMITTED_WHEN_EMPTY`]）。2026-12-31 に足した。足す前の動作は空 | 牌の行の列 | 牌の行（牌・色・枚数・効果）の列。空の列（`[]`）なら今の牌のキーで山を作る | `[]` | 効く | `tiles.manzu`<br>`tiles.red_fives.m`<br>`tiles.pocchi` |

## C'. 王牌（`wall`）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `wall.dora_indicator_slots` | ドラ表示牌の枠<br>表ドラ1枚＋カンドラの最大数。裏ドラの枠も同じ枚数 | 整数 | 1〜5（枚） | `5` | 効く | `wall.dead_wall`<br>`dora.kan_dora` |
| `wall.dead_wall` | 王牌の枚数<br>王牌は常にこの枚数を保つ。牌譜の形では表示牌の枠（`2 × dora_indicator_slots` 枚）＋ `pile` の末尾（残りの枚数。ハイテイの位置）。嶺上ツモ（槓・北抜き）は `pile` の末尾から取るので、そのたびにハイテイが1枚手前にずれる（D-017） | 整数 | 0〜40（枚） | `14` | 効く | `wall.dora_indicator_slots`<br>`wall.rinshan_max` |
| `wall.rinshan_max` | 嶺上ツモの最大回数<br>槓と北抜きの補充の合計の上限。上限に達したら槓・北抜きはできない | 整数 | 0〜16（回） | `8` | 効く | `wall.dead_wall`<br>`draws.suukaikan` |
| `wall.layout` | 山の形（王牌）<br>2026-12-12 に足した（段 F1-1b）。足す前の動作は `dead_wall_constant`（天鳳三麻・雀魂三麻。D-017）。`fixed_rinshan` のときは `wall.dead_wall`・`wall.dora_indicator_slots` を山の形に使わない（ドラ表示牌・裏は 1 枚ずつ、カンドラはツモ山の末尾の列）。牌譜の形は LOG_FORMAT §4.2 | 列挙 | `dead_wall_constant`：王牌は常に `wall.dead_wall` 枚（D-017）。嶺上ツモは `pile` の末尾から取り、そのたびにハイテイが1枚手前にずれる。カンドラは表示牌の枠（`wall.dora_indicator_slots`）<br>`fixed_rinshan`：嶺上牌 `wall.rinshan_tiles` 枚をツモ山と別の列に持つ（牌譜の `wall.rinshan`）。嶺上を引いてもハイテイは動かない。k 回目の槓のカンドラ・カン裏はツモ山の末尾の列（`pile` の末尾から 2 枚ずつ）で、その 2 枚はツモ山から外れる。ドラ表示牌・裏は 1 枚ずつ。使い切ったら槓・北抜きはできない（FEVER_RULES_PLAN §1） | `"dead_wall_constant"` | 効く | `wall.rinshan_tiles`<br>`wall.kan_dora_column_drawn`<br>`wall.dead_wall`<br>`wall.rinshan_max` |
| `wall.rinshan_tiles` | 嶺上牌の別の列の枚数<br>2026-12-12 に足した（段 F1-1b）。足す前の動作は 0。`wall.layout = "fixed_rinshan"` のときだけ使い、1 以上（`wall.rinshan_max` 以上）。ほかの形では 0 | 整数 | 0〜16（枚） | `0` | 効く | `wall.layout`<br>`wall.rinshan_max` |
| `wall.kan_dora_column_drawn` | カンドラの列がもう引かれていたときの槓<br>2026-12-12 に足した（段 F1-1b）。`wall.layout = "fixed_rinshan"` のときだけ使う（今の形ではカンドラの表示牌は王牌にあり、引かれることはない）。足す前の動作の値は `no_kan`（使わない）。フィーバーの三麻は `no_kan`（オーナー確認 2026-12-11、FEVER_RULES_PLAN §9.2 の (a)） | 列挙 | `no_kan`：その槓のカンドラの列（ツモ山の末尾の 2 枚）の牌がもう通常のツモで引かれていたら、その槓はできない（通常のツモの残りが 2 枚以上のときだけ槓できる）<br>`kan_without_dora`：槓はでき、その槓のカンドラ・カン裏はない（ツモ山から列を外さない） | `"no_kan"` | 効く | `wall.layout`<br>`dora.kan_dora` |
| `wall.haitei_on_last_rinshan` | 嶺上牌が最後のツモになったときの海底摸月<br>2026-12-13 に足した（段 F1-1d、D-171 の 8）。足す前の動作は `false`（天鳳三麻・雀魂三麻）。嶺上牌として扱うツモだけに効く：抜きドラの補充は `kita.replacement_draw` で決まり、`inherit` なら元の引きが槓の嶺上牌のときだけ（元の引きが海底なら海底摸月だけ）。切った牌はどちらの値でも河底 | 真偽値 | `true`：槓の嶺上牌を引いた後に通常のツモが残っていなければ、その牌でのツモ和了に嶺上開花と海底摸月の両方が付く<br>`false`：嶺上開花だけ（嶺上牌のツモに海底摸月は付かない） | `false` | 効く | `kita.replacement_draw`<br>`calls.kan_on_haitei` |

## E. 鳴き・和了（`calls`）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `calls.chi` | チー | 真偽値 | `true`：上家の打牌をチーできる<br>`false`：チーできない | `false` | 効く | `calls.kuikae` |
| `calls.kuitan` | 喰いタン | 真偽値 | `true`：副露していても断么九が付く<br>`false`：断么九は門前だけ | `true` | 効く |  |
| `calls.atozuke` | 後付け | 真偽値 | `true`：副露した手は、和了の時点で役があればよい<br>`false`：副露した手は、待ちのどの牌で和了っても役が付く形でなければ和了できない（片和了りの禁止）。判定に使う役は手の形・場風・自風・ドラ以外で決まるもの | `true` | 効く | `points.min_han` |
| `calls.kuikae` | 喰い替え<br>ポン・チーの直後の打牌の制限 | 列挙 | `forbidden`：喰い替えなし。鳴いた牌と同じ種類の牌も、チーの筋の牌も、その打牌では切れない<br>`suji_allowed`：鳴いた牌と同じ種類の牌（現物）は切れないが、チーの筋の牌は切れる<br>`allowed`：喰い替えあり。制限なし | `"forbidden"` | 効く | `calls.chi` |
| `calls.haitei_call` | 河底牌の鳴き | 真偽値 | `true`：最後のツモ牌を切った牌（河底牌）をポン・チー・大明槓できる<br>`false`：河底牌はロン以外できない | `false` | 効く |  |
| `calls.kan_on_haitei` | 海底での槓<br>2026-12-07 に足した（段 F1-0）。足す前の動作は `false`（天鳳三麻・雀魂三麻。DECISION_POINTS #14）。海底の牌への大明槓は `calls.haitei_call` | 真偽値 | `true`：海底（最後の通常のツモ）の後も、嶺上牌が残っていれば暗槓・加槓できる。嶺上牌を引いて打牌し、ロンがなければ荒牌流局<br>`false`：海底では暗槓・加槓できない | `false` | 効く | `kita.on_haitei`<br>`calls.haitei_call`<br>`wall.rinshan_max` |
| `calls.max_ron` | 同時に和了できる人数<br>1つの打牌に対して和了できる最大人数。1 は頭ハネ（放銃者から見て下家から順に優先）。これを超えた人は和了できない | 整数 | 1〜3（人） | `2` | 効く | `draws.all_ron`<br>`calls.multi_ron_deposit` |
| `calls.multi_ron_deposit` | 複数の和了の積み棒・供託 | 列挙 | `upstream`：上家取り。複数の和了のとき、積み棒と供託は頭ハネで最優先の和了者（放銃者の下家から数えて最初の和了者。ほかの和了者から見て上家）が全部受け取る<br>`split`：積み棒は各和了者がそれぞれ受け取り、供託は和了者で等分する（1000点単位、余りは上家側から） | `"upstream"` | 効く | `calls.max_ron`<br>`points.honba_ron` |
| `calls.daiminkan_rinshan_pao` | 大明槓の嶺上開花の責任払い<br>YONMA_PLAN Q-Y4、オーナー 2026-12-26（あり・なしの両方を作った。天鳳四麻は「なし」）。責任払いになるのは大明槓の補充のツモの和了だけで、その後に暗槓・加槓・抜きをしてから引いた嶺上牌の和了はふつうのツモ。額はふつうのツモの支払いの合計（ロンの額ではない）、積み棒はツモの合計を払う人が全部（額は `yakuman.pao_tsumo_honba`）。役満の包（`yakuman.pao`）があればそちらが先。牌譜の `hora.pao` に払った人が入る。観測には入れていない（`play = false`：今の観測を変えないため。4 人のモデルを学ぶ時に考え直す）。2026-12-26 に足した。足す前の動作は `false` | 真偽値 | `true`：大明槓の直後の嶺上牌でツモ和了したら、大明槓させた人（槓材を切った人）がツモの支払いの合計を 1 人で払う<br>`false`：大明槓の後の嶺上開花もふつうのツモの払い | `false` | — | `yakuman.pao`<br>`yakuman.pao_tsumo_honba` |
| `calls.furiten_on_yakuless_pass` | 役のない和了牌の見逃し<br>暗槓（国士無双の槍槓を除き、ルール上ロンできない）では見逃しにしない | 真偽値 | `true`：和了の形になる牌（打牌・加槓・北抜き）を和了しなかったら、役がなくてロンできなかったときも見逃しとして同巡フリテン（立直中なら以後フリテン）<br>`false`：見逃しになるのは、ロンできた（役があった）のに和了しなかったときだけ | `true` | 効く | `riichi.furiten_riichi` |
| `calls.furiten_tsumo` | フリテンの時のツモ和了<br>要件 3 版 §2.6・CUSTOM_TILES_PLAN §14、オーナー 2026-12-28。同巡のフリテン（ロンできる牌を見送った）は、ツモ和了については自分のツモの時点で解ける（その後の自分のツモで和了できる。ロンについては自分の打牌まで続く今のまま。Q42）。捨て牌のフリテンや立直の後の見逃しが同時にあれば和了できない。フィーバーの人はフリテンにならないので和了できる。流局の聴牌は変えない。2026-12-28 に足した。足す前の動作は `true` | 真偽値 | `true`：フリテンでもツモ和了できる<br>`false`：フリテンアガリ禁止：捨て牌のフリテン・立直の後の見逃しのフリテンの間は、ツモ和了もできない（ロンは今までどおりできない） | `true` | 効く | `riichi.furiten_riichi`<br>`riichi.auto_win_after_riichi`<br>`calls.furiten_on_yakuless_pass`<br>`kita.furiten` |

## E'. 立直（`riichi`）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `riichi.min_points` | 立直に要る持ち点<br>この点数以上あれば立直できる | 整数 | 0〜100000（点） | `1000` | 効く | `points.riichi_deposit` |
| `riichi.requires_draw` | ツモ番のない立直 | 真偽値 | `true`：ツモ山の残り（通常のツモで引ける枚数）が人数以上のときだけ立直できる<br>`false`：残りが何枚でも立直できる | `true` | 効く |  |
| `riichi.furiten_riichi` | 振聴立直 | 真偽値 | `true`：振聴でも立直できる<br>`false`：振聴では立直できない | `true` | 効く |  |
| `riichi.ankan_after_riichi` | 立直後の暗槓 | 列挙 | `forbidden`：立直後の暗槓はできない<br>`wait_unchanged`：ツモった牌での暗槓で、待ちが変わらなければできる（牌姿・役の増減は問わない。送り槓は不可）<br>`form_unchanged`：ツモった牌での暗槓で、待ちが変わらず、どの面子の取り方でもその牌が刻子のときだけできる | `"wait_unchanged"` | 効く |  |
| `riichi.no_deposit_on_deal_in` | 宣言牌での放銃の供託 | 真偽値 | `true`：立直の宣言牌でロンされたら立直は不成立で、供託を出さない<br>`false`：宣言牌でロンされても供託を出す | `true` | 効く | `points.riichi_deposit` |
| `riichi.pure_karaten_riichi` | 4枚使いの単騎待ちでの立直 | 真偽値 | `true`：自分で4枚使っている牌しか待ちがない形（4枚使いの単騎待ち）でも立直できる<br>`false`：立直できない（手の中に4枚ない待ちが1つ以上要る） | `false` | 効く | `draws.keishiki_tenpai` |
| `riichi.auto_win_after_riichi` | 立直の後の和了の強制<br>オーナー 2026-12-18（フィーバー）。フリテンの立直の禁止（`riichi.furiten_riichi = false`）と揃え、立直の後に和了を見送る場面をなくす。国士無双の 1m（抜きドラの牌）を引いた時も、抜かずにツモ和了する。白ポッチの自動のツモ（`pocchi.auto_tsumo_after_riichi`）は別のキー。フィーバーは `true`。2026-12-18 に足した。足す前の動作は `false` | 真偽値 | `true`：立直の後は和了を見送れない。ツモ和了できる時はツモ和了だけ、ロンできる時（打牌・抜き・槍槓）はロンだけを選択肢にする（選択肢が 1 つなので自動）<br>`false`：立直の後も和了を見送れる | `false` | 効く | `riichi.furiten_riichi`<br>`pocchi.auto_tsumo_after_riichi` |

## E''. ドラ・一発（`dora`）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `dora.ippatsu` | 一発 | 真偽値 | `true`：一発あり<br>`false`：一発なし | `true` | 効く | `kita.breaks_ippatsu`<br>`chips.values.ippatsu` |
| `dora.ura` | 裏ドラ | 真偽値 | `true`：立直して和了したら裏ドラを見る<br>`false`：裏ドラなし | `true` | 効く | `dora.kan_ura`<br>`chips.values.ura` |
| `dora.kan_dora` | カンドラ | 真偽値 | `true`：槓のたびにドラ表示牌を1枚めくる<br>`false`：カンドラなし | `true` | 効く | `dora.kan_dora_timing`<br>`wall.dora_indicator_slots` |
| `dora.kan_ura` | カン裏 | 真偽値 | `true`：カンドラの下の裏ドラも見る<br>`false`：裏ドラは最初の1枚だけ | `true` | 効く | `dora.ura`<br>`dora.kan_dora` |
| `dora.kan_dora_timing` | カンドラをめくる時機 | 列挙 | `ankan_immediate`：暗槓はその場でめくる（即乗り）。大明槓・加槓は嶺上ツモの後の打牌（または次の槓）でめくる（後めくり）<br>`all_immediate`：どの槓もその場でめくる<br>`all_delayed`：どの槓も嶺上ツモの後の打牌（または次の槓）でめくる<br>`ankan_immediate_after_pass`：暗槓はその場でめくる（即乗り）。大明槓・加槓は嶺上ツモの後の打牌が通った後（ロンがなかった場合。ロンされたらめくらない）、または次の槓の前にめくる | `"ankan_immediate"` | 効く | `dora.kan_dora`<br>`dora.kan_dora_on_kita` |
| `dora.kan_dora_on_kita` | 北抜きと後めくりのカンドラ<br>北抜きへのロンの判定の後（ロンされたらめくらない）。嶺上開花（槓の直後の嶺上ツモで和了）では、どちらの値でもその槓のカンドラはめくらない | 真偽値 | `true`：大明槓・加槓の後、打牌の前に北抜きをしたら、北抜きの補充の嶺上牌をツモる直前に、残っている後めくりのカンドラをめくる<br>`false`：北抜きではめくらない（打牌が通った後か、次の槓の前まで待つ） | `true` | 効く | `dora.kan_dora_timing`<br>`kita.mode` |
| `dora.ippatsu_on_chankan` | 加槓への槍槓の一発<br>暗槓（国士無双の槍槓）と北抜き（`kita.ippatsu_on_kita_ron`）は別の項目 | 真偽値 | `true`：立直者が一発の巡目のうちに、他家の加槓を槍槓したら一発が付く（加槓が一発を消すのは、加槓が通った後）<br>`false`：加槓の時点で一発が消えるので、加槓への槍槓に一発は付かない | `true` | 効く | `dora.ippatsu`<br>`kita.ippatsu_on_kita_ron` |
| `dora.chankan_precedes_pending_kan_dora` | 加槓への槍槓と、前の槓の後めくりのカンドラ<br>加槓だけに効く（暗槓・北抜きは別）。前の槓の後めくりのカンドラが残るのは、大明槓・加槓の嶺上ツモの後、打牌の前に続けて加槓したときだけ | 真偽値 | `true`：前の槓（大明槓・加槓）の後めくりのカンドラが残っているときに加槓したら、槍槓の判定を先にする。前のカンドラ（とその加槓の分）は加槓が通った後、嶺上牌をツモる直前にめくるので、槍槓には乗らない<br>`false`：加槓の宣言で、残っている前の槓のカンドラをめくる（槍槓に乗る） | `true` | 効く | `dora.kan_dora_timing`<br>`dora.kita_ron_precedes_pending_kan_dora` |
| `dora.kita_ron_precedes_pending_kan_dora` | 北へのロンと、前の槓の後めくりのカンドラ<br>`dora.kan_dora_on_kita` が true のときだけ効く（false なら北抜きではめくらない） | 真偽値 | `true`：前の槓（大明槓・加槓）の後めくりのカンドラが残っているときに北を抜いたら、北へのロンの判定を先にする。前のカンドラは北抜きが通った後にめくるので、北へのロンには乗らない<br>`false`：北抜きの宣言で、残っている前の槓のカンドラをめくる（北へのロンに乗る） | `true` | 効く | `dora.kan_dora_on_kita`<br>`dora.chankan_precedes_pending_kan_dora`<br>`kita.ron_on_kita` |
| `dora.red_seven_han` | 赤 7 の翻<br>赤 7（`tiles.red_sevens`）1 枚あたりの翻（ドラ）。表示牌のドラと重なれば足す（Q-B13）。7m を 9m と読んでも同じ（Q-A16）。2026-12-14 に足した（段 F1-2）。足す前の動作は 0 | 整数 | 0〜13（翻） | `0` | 効く | `tiles.red_sevens.m`<br>`dora.rainbow_seven_han` |
| `dora.rainbow_seven_han` | 虹 7 の翻<br>虹 7（`tiles.rainbow_sevens`）1 枚あたりの翻（ドラ）。表示牌のドラと重なれば足す（Q-B13）。7m を 9m と読んでも同じ（Q-A16）。2026-12-14 に足した（段 F1-2）。足す前の動作は 0 | 整数 | 0〜13（翻） | `0` | 効く | `tiles.rainbow_sevens.m`<br>`dora.red_seven_han` |

## D. 北（`kita`）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `kita.mode` | 北抜き<br>三麻でも四麻でも選べる。北抜きを入れる時は、嶺上ツモの上限 `wall.rinshan_max` を 4 ＋ 抜ける牌の枚数にする（四麻で北 4 枚なら 8。上げないと、北を 4 枚抜いた後に槓できない）。ルールの詳細設定は、入れた時に上限を上げ、外した時に 4 に戻す（GAME_RULES_EDIT §2 の K1）。四麻は `none` だけという決まり（validate の R15）は 2026-12-30 に外した（f4b47435） | 列挙 | `none`：北抜きなし（北はふつうの字牌）<br>`nukidora`：北抜きあり。北を抜いて脇に置くとドラになり、嶺上牌を1枚ツモる | `"nukidora"` | 効く | `table.num_players` |
| `kita.mandatory` | 北抜きの強制 | 真偽値 | `true`：北を持っていたら抜かなければならない（手牌に残せない）<br>`false`：抜くかどうかは任意。抜かずに手牌で使える | `false` | 効く | `kita.north_as_meld` |
| `kita.after_pon` | ポンの直後の北抜き | 真偽値 | `true`：ポンの直後（打牌の前）に北を抜ける<br>`false`：ポンの直後は抜けない | `false` | 効く |  |
| `kita.after_riichi` | 立直後の北抜き | 列挙 | `forbidden`：立直後は北を抜けない<br>`drawn_only`：立直後は、ツモってきた北だけを抜ける（抜かずにツモ切りも選べる） | `"drawn_only"` | 効く | `kita.mandatory` |
| `kita.ron_on_kita` | 北抜きへのロン | 真偽値 | `true`：誰かが北を抜いたとき、北待ちで役がある人はロンできる<br>`false`：北抜きにはロンできない | `true` | 効く | `kita.ron_on_discard`<br>`kita.ron_counts_as_chankan` |
| `kita.ron_on_discard` | 切った北へのロン | 真偽値 | `true`：捨てられた北に、北待ちで役がある人はロンできる<br>`false`：捨てられた北にはロンできない | `true` | 効く | `kita.ron_on_kita` |
| `kita.ron_counts_as_chankan` | 北抜きへのロンの槍槓 | 真偽値 | `true`：北抜きへのロンに槍槓（1翻）が付く<br>`false`：槍槓は付かない | `false` | 効く | `kita.ron_on_kita` |
| `kita.breaks_ippatsu` | 北抜きで一発が消える | 真偽値 | `true`：誰かが北を抜いたら全員の一発が消える（鳴きと同じ）<br>`false`：北抜きでは一発は消えない | `true` | 効く | `dora.ippatsu` |
| `kita.ippatsu_on_kita_ron` | 北抜きへのロンの一発<br>`kita.breaks_ippatsu = true` のときだけ違いが出る | 真偽値 | `true`：立直者が一発の巡目のうちに、他家が抜いた北でロンしたら一発が付く（北抜きが一発を消すのは、北抜きが通った後）<br>`false`：北抜きの時点で一発が消えるので、北抜きへのロンに一発は付かない | `true` | 効く | `kita.breaks_ippatsu`<br>`kita.ron_on_kita` |
| `kita.breaks_first_turn` | 北抜きで第1巡が終わる<br>`false` でも、補充のツモでの天和・地和・九種九牌が残るのは `kita.replacement_draw = "inherit"` のときだけ（ダブル立直は `false` だけで残る） | 真偽値 | `true`：誰かが北を抜いたら地和・九種九牌・ダブル立直の条件（第1巡で鳴きがない）が消える<br>`false`：北抜きでは消えない | `true` | 効く | `draws.kyushu_kyuhai`<br>`kita.replacement_draw` |
| `kita.north_as_meld` | 北を面子に使ったとき | 列挙 | `otakaze`：北を刻子・雀頭に使ったら、自風・場風でなければ役も符もない字牌（オタ風）<br>`yakuhai`：北の刻子は常に役牌（1翻） | `"otakaze"` | 効く | `kita.mandatory` |
| `kita.dora_per_kita` | 抜いた北1枚のドラ<br>抜いた北1枚あたりのドラの数（北がドラ表示でドラになっていれば、さらにその分を足す） | 整数 | 0〜4（翻） | `1` | 効く | `kita.mode` |
| `kita.furiten` | 抜いた北とフリテン<br>流し満貫の条件にはどちらの値でも関わらない（北は么九牌なので、捨て牌とみなしても条件は変わらない） | 真偽値 | `true`：抜いた北を自分の捨て牌とみなす（北待ちならフリテン）<br>`false`：抜いた北は捨て牌ではない（フリテンに関わらない） | `false` | 効く | `draws.nagashi_mangan` |
| `kita.pon_north` | 捨てられた北のポン<br>北抜きあり（`kita.mode = "nukidora"`）のときだけ使う | 真偽値 | `true`：捨てられた北をポンできる<br>`false`：捨てられた北はポンできない | `true` | 効く | `kita.mode`<br>`kita.daiminkan_north`<br>`kita.ankan_north` |
| `kita.daiminkan_north` | 捨てられた北の大明槓<br>北抜きあり（`kita.mode = "nukidora"`）のときだけ使う | 真偽値 | `true`：捨てられた北を大明槓できる<br>`false`：捨てられた北は大明槓できない | `true` | 効く | `kita.pon_north` |
| `kita.ankan_north` | 北の暗槓<br>北抜きあり（`kita.mode = "nukidora"`）のときだけ使う | 真偽値 | `true`：北を4枚持てば暗槓できる<br>`false`：北は暗槓できない（北抜きだけ） | `true` | 効く | `kita.pon_north`<br>`kita.mandatory` |
| `kita.on_haitei` | 海底での北抜き<br>2026-12-07 に足した（段 F1-0）。足す前の動作は `false`（天鳳三麻・雀魂三麻。DECISION_POINTS #14）。海底での槓は `calls.kan_on_haitei` | 真偽値 | `true`：海底（最後の通常のツモ）の後も、嶺上牌が残っていれば北を抜ける。嶺上牌を引いて打牌し（嶺上開花もある）、ロンがなければ荒牌流局<br>`false`：海底では北を抜けない | `false` | 効く | `calls.kan_on_haitei`<br>`kita.discardable`<br>`wall.rinshan_max` |
| `kita.discardable` | 北（抜きドラの牌）の打牌<br>2026-12-07 に足した（段 F1-0）。足す前の動作は `true`。選べる手が 1 つもない場面を作らないため、ほかに手がないときは切れる（テスト `no_decision_without_choices_for_every_haitei_and_discard_combination`） | 真偽値 | `true`：北を打牌できる<br>`false`：北は打牌できない（抜くか手に残す）。ただし、ほかに切れる牌も北抜きもないとき（立直中にツモった北を抜けないときなど）は切れる | `true` | 効く | `kita.on_haitei`<br>`kita.mandatory`<br>`kita.after_riichi` |
| `kita.tiles` | 抜きドラの牌<br>`kita.*` のキー（名前や説明に「北」とあるものも）は、`kita.north_as_meld` を除いて、どれもこの牌に効く。`Fm`・`Bm` は `tiles.manzu = "ones_sevens_fi_ba"` のときだけ（フィ萬・バ萬。2026-12-16 に `3m`・`5m` から名前を変えた）。`kita.mode = "nukidora"` なら 1 つ以上。2026-12-13 に足した（段 F1-1c、D-171）。足す前の動作は `["N"]`（天鳳三麻・雀魂三麻） | 列挙の集合 | `N`：北<br>`1m`：1m<br>`Fm`：フィ萬（`tiles.manzu = "ones_sevens_fi_ba"` の牌）<br>`Bm`：バ萬（`tiles.manzu = "ones_sevens_fi_ba"` の牌） | `["N"]` | 効く | `kita.mode`<br>`tiles.manzu`<br>`kita.dora_per_kita` |
| `kita.replacement_draw` | 抜いた後の補充のツモの扱い<br>嶺上開花・海底摸月・天和・地和・九種九牌の判定に使う。天和・地和・九種九牌が残るには `kita.breaks_first_turn = false` も要る。続けて抜いても、いちばん始めの引きを引き継ぐ。ポンの直後に抜いたときは通常のツモ。牌譜の `tsumo.rinshan` は嶺上牌の列から引いた印なので、どちらの値でも `true`。2026-12-13 に足した（段 F1-1c、D-171）。足す前の動作は `rinshan` | 列挙 | `rinshan`：いつも嶺上牌のツモ（ツモ和了に嶺上開花が付く。海底摸月・天和・地和・九種九牌はない）<br>`inherit`：元の引きの続き。通常のツモで抜いたなら通常のツモ（海底で抜いたなら海底摸月が付く。第1巡の天和・地和・九種九牌も残る）、槓の嶺上牌で抜いたなら嶺上牌のツモ | `"rinshan"` | 効く | `kita.breaks_first_turn`<br>`kita.on_haitei`<br>`draws.kyushu_kyuhai` |
| `kita.ron_on_kita_hands` | 抜いた牌へのロンができる手<br>`kita.ron_on_kita = true` のときだけ使う。`kokushi_only` では、国士無双でない手の待ちの牌が抜かれても同巡フリテンにならない（ロンできない暗槓と同じ）。2026-12-13 に足した（段 F1-1c、D-171）。足す前の動作は `any` | 列挙 | `any`：その牌で役があって和了できる手なら、どの手でも<br>`kokushi_only`：国士無双だけ | `"any"` | 効く | `kita.ron_on_kita`<br>`yakuman.kokushi_ron_on_ankan` |

## F. 流局（`draws`）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `draws.kyushu_kyuhai` | 九種九牌 | 真偽値 | `true`：第1ツモで么九牌が9種以上あれば流局を宣言できる（鳴き・北抜きの前）<br>`false`：九種九牌の流局なし | `true` | 効く | `draws.abortive_renchan`<br>`kita.breaks_first_turn` |
| `draws.suukaikan` | 四槓散了 | 真偽値 | `true`：2人以上で合わせて4回槓したら、4回目の槓の後の打牌が通った時点で流局<br>`false`：四槓散了なし（槓は合わせて4回まで） | `true` | 効く | `wall.rinshan_max`<br>`draws.suukaikan_ron_only` |
| `draws.suukaikan_ron_only` | 四槓散了になる打牌への鳴き<br>`draws.suukaikan` が true のときだけ効く。どちらの値でも局の結果は同じで、出す選択肢だけが違うので、打ち方には効かない（観測のルール設定に入れない） | 真偽値 | `true`：4回目の槓の後の打牌では、ロンだけを聞く（ポン・チー・大明槓は出さない）。ロンがなければその打牌で流局<br>`false`：ロンのほかに鳴きも聞く（鳴いても流局の判定が先なので何も起きない） | `true` | — | `draws.suukaikan` |
| `draws.kita_after_fourth_kan_aborts` | 四槓散了の後の北抜き<br>`draws.suukaikan` が true のときだけ効く。後めくりのカンドラが残っている時（大明槓・加槓の嶺上ツモの直後）の北抜きでは流局しない | 真偽値 | `true`：2人以上で合わせて4回槓した後、後めくりのカンドラが残っていない時に宣言した北抜きが通ったら（北へのロンがなければ）、そこで四槓散了<br>`false`：北抜きでは流局しない（4回目の槓の後の打牌が通った時点で流局） | `true` | 効く | `draws.suukaikan`<br>`kita.mode` |
| `draws.all_riichi` | 全員の立直（四家立直・三家立直） | 真偽値 | `true`：全員が立直したら、最後の立直が成立した時点で流局<br>`false`：流局しない | `false` | 効く | `draws.abortive_renchan` |
| `draws.same_wind_discards` | 第1打が全員同じ風牌（四風連打） | 真偽値 | `true`：鳴き・北抜きのない第1巡で全員の第1打が同じ風牌なら流局<br>`false`：流局しない | `false` | 効く | `draws.abortive_renchan` |
| `draws.all_ron` | 放銃者以外の全員のロン（三家和・三麻のダブロン） | 真偽値 | `true`：放銃者以外の全員がロンしたら和了にせず流局<br>`false`：流局にしない（`calls.max_ron` まで和了） | `false` | 効く | `calls.max_ron` |
| `draws.abortive_renchan` | 途中流局の連荘<br>九種九牌・四槓散了・全員立直・四風連打・全員のロンの流局 | 真偽値 | `true`：途中流局は親の連荘（本場を1つ積む）<br>`false`：途中流局は親流れ（本場は積む） | `true` | 効く |  |
| `draws.nagashi_mangan` | 流し満貫<br>本場・供託は動かない。成立したら聴牌料のやりとりはしない（majiang-core と同じ）。連荘の判定はふつうの荒牌流局と同じ | 真偽値 | `true`：荒牌流局のとき、河が么九牌だけで鳴かれていない人は満貫（ツモ和了と同じ払い方）を受け取る<br>`false`：流し満貫なし | `true` | 効く | `points.tsumo_payment` |
| `draws.nagashi_value` | 流しの役の大きさ<br>`draws.nagashi_mangan = true` のときだけ効く。払い方（`draws.nagashi_payment`）・本場・供託・自分の鳴きの扱いは流し満貫と同じキー。成立したら聴牌料のやりとりはしない。フィーバーは `yakuman`（FS §3「流し役満」、Q-B6：役満のツモと同じく 40 点ずつ 2 人から、ノーテン罰符はしない）。2026-12-14 に足した（段 F1-2）。足す前の動作は `mangan` | 列挙 | `mangan`：流し満貫：満貫の和了と同じ点（`points.scoring = "fu_han"` だけ。`han_linear` には満貫がない）。流局の理由は `nagashi_mangan`<br>`yakuman`：流し役満：役満の和了と同じ点（`fu_han` なら役満 1 倍、`han_linear` なら `yakuman.han_value` 翻）。流局の理由は `nagashi_yakuman` | `"mangan"` | 効く | `draws.nagashi_mangan`<br>`points.scoring`<br>`yakuman.han_value` |
| `draws.nagashi_payment` | 流し満貫の払い方 | 列挙 | `as_tsumo`：満貫のツモ和了と同じ払い方（子なら親が 4000・子が 2000、`points.tsumo_payment` に従う）<br>`split_mangan`：満貫のロンの点数（子 8000・親 12000）を、支払う人の人数で等分する（100点単位に切り上げ） | `"as_tsumo"` | 効く | `draws.nagashi_mangan`<br>`points.tsumo_payment` |
| `draws.nagashi_pays_honba` | 流し満貫の本場 | 真偽値 | `true`：本場をツモ和了と同じく受け取る（流し満貫が2人以上なら親から順で最初の人だけ）<br>`false`：本場は払わない | `false` | 効く | `draws.nagashi_mangan` |
| `draws.nagashi_takes_kyotaku` | 流し満貫の供託 | 真偽値 | `true`：場の供託を受け取る（2人以上なら親から順で最初の人だけ）<br>`false`：供託は場に残す（次の和了者が受け取る） | `false` | 効く | `draws.nagashi_mangan` |
| `draws.nagashi_with_own_calls` | 自分が鳴いた流し満貫 | 真偽値 | `true`：自分がポン・チー・大明槓・加槓をしていても成立する（成立しないのは捨て牌を鳴かれたときと、么九牌以外を切ったとき）<br>`false`：自分が鳴いたら成立しない（暗槓・北抜きは鳴きに数えない） | `true` | 効く | `draws.nagashi_mangan` |
| `draws.renchan` | 連荘の条件 | 列挙 | `agari`：和了連荘。親が和了したときだけ連荘（流局なら聴牌でも親流れ）<br>`tenpai`：聴牌連荘。親が和了または流局時に聴牌なら連荘（ノーテンなら親流れ）<br>`always`：流局なら親が聴牌でもノーテンでも連荘 | `"tenpai"` | 効く | `table.oorasu_stop` |
| `draws.keishiki_tenpai` | 形式聴牌<br>荒牌流局の聴牌の判定（聴牌料・連荘・流局時の手牌の公開に使う）。立直できるかの聴牌の判定には使わない | 列挙 | `any`：役のない聴牌も、自分で4枚使っている牌の単騎待ち（5枚目を待つ形）も聴牌とする<br>`no_pure_karaten`：役のない聴牌は聴牌とする。自分で4枚使っている牌しか待ちがない形（4枚使いの単騎待ち）はノーテン<br>`yaku_required`：役のある聴牌で、自分で4枚使っていない待ちがある場合だけ聴牌とする | `"no_pure_karaten"` | 効く | `points.noten_penalty_total` |
| `draws.noten_declaration` | ノーテン宣言 | 真偽値 | `true`：荒牌流局のとき、聴牌の人は「ノーテン」と宣言して手牌を伏せられる（聴牌料・連荘はノーテン扱い）<br>`false`：聴牌なら必ず聴牌扱い | `false` | 効く | `points.noten_penalty_total` |

## G'. 役（`yaku`、段 F1-2）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `yaku.chiitoi_quads` | 4 枚使いの七対子<br>同じ種類の 4 枚を七対子の 2 組に数え、その種類 1 つごとにこの翻を七対子の 2 翻に足す。0 なら 4 枚使いは七対子にならない。2026-12-14 に足した（段 F1-2）。足す前の動作は 0 | 整数 | 0〜13（翻） | `0` | 効く | `tiles.seven_as_nine` |
| `yaku.han.chanta_closed` | 混全帯么九の翻（門前）<br>混全帯么九の門前の翻（Q-B1「必ずカスタマイズできるように」）。2026-12-14 に足した（段 F1-2）。足す前の動作は 2 | 整数 | 0〜13（翻） | `2` | 効く | `yaku.han.chanta_open` |
| `yaku.han.chanta_open` | 混全帯么九の翻（副露）<br>混全帯么九の副露の翻（Q-B1「必ずカスタマイズできるように」）。2026-12-14 に足した（段 F1-2）。足す前の動作は 1 | 整数 | 0〜13（翻） | `1` | 効く | `yaku.han.chanta_closed` |
| `yaku.han.junchan_closed` | 純全帯么九の翻（門前）<br>純全帯么九の門前の翻（Q-B1「必ずカスタマイズできるように」）。2026-12-14 に足した（段 F1-2）。足す前の動作は 3 | 整数 | 0〜13（翻） | `3` | 効く | `yaku.han.junchan_open` |
| `yaku.han.junchan_open` | 純全帯么九の翻（副露）<br>純全帯么九の副露の翻（Q-B1「必ずカスタマイズできるように」）。2026-12-14 に足した（段 F1-2）。足す前の動作は 2 | 整数 | 0〜13（翻） | `2` | 効く | `yaku.han.junchan_closed` |
| `yaku.han.honroutou_closed` | 混老頭の翻（門前）<br>混老頭の門前の翻（Q-B1「必ずカスタマイズできるように」）。2026-12-14 に足した（段 F1-2）。足す前の動作は 2 | 整数 | 0〜13（翻） | `2` | 効く | `yaku.han.honroutou_open` |
| `yaku.han.honroutou_open` | 混老頭の翻（副露）<br>混老頭の副露の翻（Q-B1「必ずカスタマイズできるように」）。2026-12-14 に足した（段 F1-2）。足す前の動作は 2 | 整数 | 0〜13（翻） | `2` | 効く | `yaku.han.honroutou_closed` |
| `yaku.extra_yakuman` | 足した役満<br>FS §3 の特殊役（どれも役満）。`chiitoi_three_quads` は `yaku.chiitoi_quads` が 1 以上のときだけ。2026-12-14 に足した（段 F1-2）。足す前の動作は空 | 列挙の集合 | `chiitoi_three_quads`：4 枚使いが 3 種類の七対子（`yaku.chiitoi_quads` が 1 以上のときだけ）<br>`sevens_doukou`：7 の三色同刻（7m・7p・7s の刻子・槓子。ポン・明槓でもよい、Q-B8）<br>`daisharin`：大車輪：門前の清一色の七対子（数牌 1 色。4 枚使いも）<br>`manzu_honitsu`：萬子の混一色：萬子と字牌だけで、萬子と字牌を 1 枚以上ずつ（字一色は含まない、Q-B7）。鳴いてもよい（Q-A19） | `[]` | 効く | `yaku.chiitoi_quads`<br>`tiles.seven_as_nine` |
| `yaku.riichi_only_ron_yakuman` | リーチのみの出和了は役満<br>FS §3。アリスで 1 ヒットでもしたら 1 翻に戻す（段 F1-3）。フィーバーは true。2026-12-14 に足した（段 F1-2）。足す前の動作は false | 真偽値 | `true`：ロンで、翻の合計（ドラ・裏ドラ・一発を含む）が 1 で役が立直だけの和了を役満（役 `riichi_only`）にする<br>`false`：リーチのみの出和了も 1 翻 | `false` | 効く | `points.one_han_promote_to` |

## G. 役満（`yakuman`）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `yakuman.composite` | 役満の複合 | 真偽値 | `true`：複数の役満を足す（ダブル役満など）<br>`false`：役満は1つだけ数える | `true` | 効く | `yakuman.double_special` |
| `yakuman.double_special` | ダブル役満の役 | 真偽値 | `true`：四暗刻単騎・国士無双十三面待ち・純正九蓮宝燈・大四喜を2倍役満にする<br>`false`：すべてシングル役満 | `false` | 効く | `yakuman.composite` |
| `yakuman.pao` | 包（責任払い）の対象<br>包の人はツモなら対象の額をツモの支払いの合計（ツモ損なら北家の分を除いた額）で全額、ロンなら `yakuman.pao_ron_split` に従って払う。対象の額は `yakuman.pao_scope` | 列挙の集合 | `daisangen`：大三元（三元牌の3つ目の刻子・槓子を鳴かせた人が責任を負う）<br>`daisuushii`：大四喜（風牌の4つ目の刻子・槓子を鳴かせた人が責任を負う）<br>`suukantsu`：四槓子（4つ目の槓子を大明槓させた人が責任を負う） | `["daisangen", "daisuushii"]` | 効く | `yakuman.pao_ron_split`<br>`yakuman.pao_scope`<br>`yakuman.pao_honba` |
| `yakuman.pao_ron_split` | 包のロンの払い<br>責任払いの対象の額（`yakuman.pao_scope`）について。対象外の額は放銃者が払う | 真偽値 | `true`：放銃者と包の人が半分ずつ払う<br>`false`：放銃者が全額払う | `true` | 効く | `yakuman.pao`<br>`yakuman.pao_scope` |
| `yakuman.pao_scope` | 複合役満の責任払いの範囲<br>包の役満にほかの役満が複合したとき（例：大三元＋字一色） | 列挙 | `full`：包の役満を含む和了の全額が責任払いの対象（複合役満なら全部）<br>`pao_yaku_only`：包の対象の役満の分だけが責任払い。複合したほかの役満の分は通常の和了として払う（ツモなら包の人も分担する） | `"full"` | 効く | `yakuman.pao`<br>`yakuman.pao_ron_split` |
| `yakuman.pao_honba` | 包のときの積み棒 | 列挙 | `pao`：包があれば、ロンでもツモでも積み棒は包の人が全部払う<br>`normal`：積み棒は通常どおり（ロンは放銃者、ツモは支払う人それぞれ）。ただしツモの全額が包の対象なら包の人が払う | `"pao"` | 効く | `yakuman.pao_tsumo_honba`<br>`points.honba_ron` |
| `yakuman.pao_tsumo_honba` | 包の人が払うツモの積み棒の額<br>包の人がツモの積み棒を払うとき（`yakuman.pao_honba = "pao"`、または `normal` でツモの全額が包の対象のとき）の額。本場の額がロン（`points.honba_ron`）とツモの合計で違うルールでだけ差が出る | 列挙 | `tsumo_total`：包の人が払うツモの積み棒は、支払う人全員の分の合計（`points.honba_tsumo_each` × 本場 × 支払う人数）<br>`ron_amount`：包の人が払うツモの積み棒は、ロンと同じ額（`points.honba_ron` × 本場） | `"tsumo_total"` | 効く | `yakuman.pao_honba`<br>`points.honba_ron`<br>`points.honba_tsumo_each` |
| `yakuman.kokushi_ron_on_ankan` | 暗槓への国士無双のロン | 真偽値 | `true`：他家の暗槓に国士無双でロンできる（槍槓）<br>`false`：暗槓にはロンできない | `false` | 効く |  |
| `yakuman.tenhou_win_tile` | 天和の和了牌<br>天和の符・役（四暗刻単騎・国士無双十三面待ち・純正九蓮宝燈など）を数えるときの和了牌。同じ点数なら第1ツモの牌、次に牌の順で先の牌 | 列挙 | `drawn`：天和の和了牌は親の第1ツモの牌<br>`best`：天和は手牌14枚のうち、和了牌とみなしたときに最も高い点数になる牌を和了牌とする | `"best"` | — | `yakuman.double_special` |
| `yakuman.han_value` | 役満の翻（han_linear）<br>`points.scoring = han_linear` での役満の翻（ダブル役満なし。ほかの役満と重なっても、この翻）。ドラは足さない（Q-A17）。フィーバーは 40。2026-12-14 に足した（段 F1-2） | 整数 | 1〜100（翻） | `40` | 効く | `points.scoring`<br>`yakuman.suuankou_han` |
| `yakuman.suuankou_han` | 四暗刻の翻（han_linear）<br>`han_linear` で、役満が四暗刻（単騎でない）だけのときの翻（FS §3。単騎は `yakuman.suuankou_han_tanki` で決まる）。フィーバーは 30。2026-12-14 に足した（段 F1-2） | 整数 | 1〜100（翻） | `30` | 効く | `yakuman.han_value` |
| `yakuman.suuankou_han_tanki` | 四暗刻単騎の翻（han_linear）<br>RULES_SOURCE_FEVER の元の文「4 アンコのみ 30」、オーナー 2026-12-18（D-174。§1 の書き直しの「単騎は 40」は使わない）。`fu_han` では使わない。フィーバーは `true`。2026-12-19 に足した。足す前の動作は `false` | 真偽値 | `true`：四暗刻単騎も `yakuman.suuankou_han` 翻（役満が四暗刻・四暗刻単騎だけのとき。ほかの役満と重なれば `yakuman.han_value`）<br>`false`：四暗刻単騎は `yakuman.han_value` 翻 | `false` | 効く | `yakuman.suuankou_han`<br>`yakuman.han_value` |

## H. 祝儀（`chips`、D-013）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `chips.enabled` | 祝儀 | 真偽値 | `true`：祝儀あり。点数とは別の帳簿で枚数を数える（RL の報酬には入れない）<br>`false`：祝儀なし（`chips.values` は使わない） | `false` | — | `chips.values.point_value` |
| `chips.values.ippatsu` | 一発の祝儀<br>一発で和了したとき、支払う人1人あたり | 整数 | 0〜100（枚） | `1` | — | `chips.enabled` |
| `chips.values.aka` | 赤牌の祝儀<br>和了した手の赤牌1枚あたり、支払う人1人あたり | 整数 | 0〜100（枚） | `1` | — | `chips.values.aka_when_open` |
| `chips.values.ura` | 裏ドラの祝儀<br>裏ドラ1つあたり、支払う人1人あたり | 整数 | 0〜100（枚） | `1` | — | `chips.enabled` |
| `chips.values.aka_when_open` | 鳴いた手の祝儀 | 真偽値 | `true`：副露していても赤牌の祝儀が付く<br>`false`：門前のときだけ付く | `true` | — | `chips.values.aka` |
| `chips.values.yakuman_ron` | 役満のロンの祝儀<br>役満をロンしたとき、放銃者が払う枚数 | 整数 | 0〜100（枚） | `10` | — | `chips.values.kazoe_yakuman_counts` |
| `chips.values.yakuman_tsumo_each` | 役満のツモの祝儀<br>役満をツモしたとき、支払う人1人あたり | 整数 | 0〜100（枚） | `5` | — | `chips.values.kazoe_yakuman_counts` |
| `chips.values.kazoe_yakuman_counts` | 数え役満の役満祝儀 | 真偽値 | `true`：数え役満にも役満の祝儀が付く<br>`false`：数え役満には役満の祝儀が付かない | `false` | — | `points.kazoe_yakuman` |
| `chips.values.point_value` | 祝儀1枚の点数換算<br>表示用。牌譜の `scores` には混ぜない（LOG_FORMAT §4.5） | 整数 | 0〜1000000（点） | `5000` | — | `chips.enabled` |

## H'. レーキ（`rake`、段 F1-2）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `rake.mode` | レーキ<br>局の終わりに、収入のあった人が場に払う点（FS §5）。払った点は持ち点から引き、誰も受け取らない（点数の合計が減る）。牌譜の `kyoku_end.rake`（レーキのあるルールの牌譜にだけ書く）。フィーバーは `income_tens`。2026-12-14 に足した（段 F1-2）。足す前の動作は `none` | 列挙 | `none`：レーキなし<br>`income_tens`：局の収入（局の始めから終わりまでの持ち点の増え）が正の人が、min(max(収入 ÷ `rake.unit`〔切り捨て〕, `rake.min`), `rake.max`) を払う。払った点は誰も受け取らない（点数の合計が減る） | `"none"` | 効く | `rake.min`<br>`rake.unit`<br>`rake.max` |
| `rake.min` | レーキの最低<br>収入があれば最低これだけ払う。フィーバーは 1。2026-12-14 に足した（段 F1-2） | 整数 | 0〜1000（点） | `1` | 効く | `rake.mode` |
| `rake.unit` | レーキの単位<br>収入をこの点で割った商（切り捨て）を払う（例：10 なら 20〜29 点で 2 点）。0 なら `rake.min` だけ。フィーバーは 10。2026-12-14 に足した（段 F1-2） | 整数 | 0〜1000（点） | `10` | 効く | `rake.mode` |
| `rake.max` | レーキの上限<br>払う点の上限。フィーバーは 4。2026-12-14 に足した（段 F1-2） | 整数 | 0〜1000（点） | `4` | 効く | `rake.mode` |
| `rake.fever_per_win` | フィーバーのレーキ（和了 1 回あたり）<br>FS §5、Q-B4。フィーバーの人が 1 回以上和了した局では、その人のレーキは min(和了の回数 × この点, `rake.fever_max`)（`rake.min`・`unit`・`max` の代わり）。1 回も和了せずテンパイ賞を受け取ったときは通常のレーキ。`rake.mode = "none"` では使わない。フィーバーは 2。2026-12-15 に足した（段 F1-4） | 整数 | 0〜1000（点） | `2` | 効く | `rake.mode`<br>`rake.fever_max`<br>`fever.trigger_sevens` |
| `rake.fever_max` | フィーバーのレーキの上限<br>FS §5。`rake.fever_per_win` の上限。フィーバーは 10。2026-12-15 に足した（段 F1-4） | 整数 | 0〜1000（点） | `10` | 効く | `rake.fever_per_win` |

## H''. アリス／チューリップ（`alice`、段 F1-3）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `alice.enabled` | アリス／チューリップ<br>FS §4、FA、Q-A3〜A6・A25・B9。判定は `alice.mode_*`、終わり方は `alice.fall_start`。1 枚ごとにヒットを足し、転落の判定で外れたら転落カウントを 1 減らし、−1 になったら（またはめくれる牌が尽きたら）終わり。`wall.layout = "fixed_rinshan"` と `points.scoring = "han_linear"` のときだけ（`Rules::validate`）。フィーバーは `true`。2026-12-14 に足した（段 F1-3）。足す前の動作は `false` | 真偽値 | `true`：立直した人の和了（ロン・ツモ。ダブロンは 2 人とも同じ位置から）で、裏ドラの後に、カンドラの表示牌の左の列（槓がなければドラ表示牌の隣）の上段から順にツモ山をめくり、和了した手牌（手の中の牌・和了牌・暗槓・抜きドラ）と比べてヒットを数える。めくれるのはまだツモっていない列の上段だけ。めくった牌は動かさない<br>`false`：アリスなし | `false` | 効く | `alice.mode_pocchi_ippatsu_tsumo`<br>`alice.mode_ippatsu_tsumo`<br>`alice.mode_other`<br>`alice.fall_start` |
| `alice.mode_pocchi_ippatsu_tsumo` | 白ポッチの一発ツモのアリスの判定<br>パターン A（FS §4）。アリス：めくった牌と同じ牌の枚数（赤・虹・白ポッチは区別しない。フィ萬かバ萬がめくれたら手のフィ萬とバ萬の両方）。チューリップ：同じ種類で ±1（めくった牌も含む。数牌は 1 と 9 がつながる、東南西北・白發中の輪。`tiles.manzu = "ones_sevens_fi_ba"` なら、どの萬子がめくれても手の萬子全部）。フィーバーは `tulip_tulip`。2026-12-14 に足した（段 F1-3） | 列挙 | `alice_alice`：ヒットはアリス（同じ牌）、アリスで外れたら転落カウント −1<br>`tulip_alice`：ヒットはチューリップ（同じ種類で ±1）、アリスで外れたら（チューリップでヒットしても）転落カウント −1<br>`tulip_tulip`：ヒットはチューリップ、チューリップで外れたときだけ転落カウント −1 | `"tulip_tulip"` | 効く | `alice.enabled` |
| `alice.mode_ippatsu_tsumo` | 一発ツモのアリスの判定<br>パターン B（白ポッチ以外の一発ツモ。FS §4）。値の意味は `alice.mode_pocchi_ippatsu_tsumo`。フィーバーは `tulip_alice`。2026-12-14 に足した（段 F1-3） | 列挙 | `alice_alice`：ヒットはアリス（同じ牌）、アリスで外れたら転落カウント −1<br>`tulip_alice`：ヒットはチューリップ（同じ種類で ±1）、アリスで外れたら（チューリップでヒットしても）転落カウント −1<br>`tulip_tulip`：ヒットはチューリップ、チューリップで外れたときだけ転落カウント −1 | `"tulip_alice"` | 効く | `alice.enabled` |
| `alice.mode_other` | そのほかの立直の和了のアリスの判定<br>パターン C（ロン・一発でないツモ。FS §4）。値の意味は `alice.mode_pocchi_ippatsu_tsumo`。フィーバーは `alice_alice`。2026-12-14 に足した（段 F1-3） | 列挙 | `alice_alice`：ヒットはアリス（同じ牌）、アリスで外れたら転落カウント −1<br>`tulip_alice`：ヒットはチューリップ（同じ種類で ±1）、アリスで外れたら（チューリップでヒットしても）転落カウント −1<br>`tulip_tulip`：ヒットはチューリップ、チューリップで外れたときだけ転落カウント −1 | `"alice_alice"` | 効く | `alice.enabled` |
| `alice.fall_start` | 転落カウントの初期値<br>FS §4「アガリ時の手牌（抜きドラ含む）にある虹ドラの枚数からスタート」。暗槓の虹 7 も数える（Q-A25 の A）。フィーバーは `rainbow_count`。2026-12-14 に足した（段 F1-3） | 列挙 | `rainbow_count`：転落カウントの初期値は、和了した手牌（暗槓・抜きドラ・和了牌を含む）の虹 7 の枚数<br>`zero`：転落カウントの初期値は 0（1 度外れたら終わり） | `"rainbow_count"` | 効く | `alice.enabled` |
| `alice.hits_on_yakuman` | 役満の和了のアリスのヒット<br>Q-A18。リーチのみの出和了（`yaku.riichi_only_ron_yakuman`）は、ヒットが 1 以上なら役満でなくなり立直 1 翻（昇格なし）になる（FS §3）ので、このキーに関係しない。フィーバーは `true`。2026-12-14 に足した（段 F1-3）。足す前の動作は `false`（アリスがない） | 真偽値 | `true`：役満の和了にもヒットの点を足す（例：立直した四暗刻単騎のロン 40 翻 × 2 ＋ 2 ヒット × 2 ＝ 84 点）<br>`false`：役満の和了にはヒットの点を足さない（めくりはする） | `false` | 効く | `alice.enabled`<br>`yaku.riichi_only_ron_yakuman` |
| `alice.on_riichi` | 新しいアリス（立直して門前の和了）<br>新しいアリス（段 2 の T5、CUSTOM_TILES_PLAN §6.1）。立直して門前（暗槓だけの手も門前）の和了でアリスをめくるか・どの判定か（ヒットも転落も同じ判定）。転落カウントの初期値は手牌（手の中・和了牌・副露・抜いた牌）の効果 3 の数の合計。ヒットは祝儀だけ（`alice.hit_chips`、祝儀の種類 `alice_hit`）で点には足さない。めくる所は山の形ごと（§6.2、天鳳の山の形は §15.3）。`alice.enabled`（今のアリス）とは一緒に使えない（`Rules::validate`）。観測には入れず、`none` でない卓では学んだ AI を外す（mj-features の `NOT_OBSERVED`）。どれかが `none` でない卓の牌譜は版 1.0（LOG_FORMAT §3.1）。段 2 でカタログに入れた（ルールの木を読む所がカタログにないキーを断るため。Q-フィーバー-23、オーナー 2027-01-01）。2027-01-01 に足した。足す前の動作は `none` | 列挙 | `none`：めくらない<br>`tulip`：チューリップ（ヒットも転落も、同じ種類で ±1）<br>`alice`：アリス（ヒットも転落も、同じ牌） | `"none"` | 効く | `alice.on_riichi`<br>`alice.on_closed`<br>`alice.on_open`<br>`alice.hit_chips` |
| `alice.on_closed` | 新しいアリス（立直していない門前の和了）<br>新しいアリス（段 2 の T5、CUSTOM_TILES_PLAN §6.1）。立直していない門前の和了でアリスをめくるか・どの判定か（ヒットも転落も同じ判定）。転落カウントの初期値は手牌（手の中・和了牌・副露・抜いた牌）の効果 3 の数の合計。ヒットは祝儀だけ（`alice.hit_chips`、祝儀の種類 `alice_hit`）で点には足さない。めくる所は山の形ごと（§6.2、天鳳の山の形は §15.3）。`alice.enabled`（今のアリス）とは一緒に使えない（`Rules::validate`）。観測には入れず、`none` でない卓では学んだ AI を外す（mj-features の `NOT_OBSERVED`）。どれかが `none` でない卓の牌譜は版 1.0（LOG_FORMAT §3.1）。段 2 でカタログに入れた（ルールの木を読む所がカタログにないキーを断るため。Q-フィーバー-23、オーナー 2027-01-01）。2027-01-01 に足した。足す前の動作は `none` | 列挙 | `none`：めくらない<br>`tulip`：チューリップ（ヒットも転落も、同じ種類で ±1）<br>`alice`：アリス（ヒットも転落も、同じ牌） | `"none"` | 効く | `alice.on_riichi`<br>`alice.on_closed`<br>`alice.on_open`<br>`alice.hit_chips` |
| `alice.on_open` | 新しいアリス（副露した手の和了）<br>新しいアリス（段 2 の T5、CUSTOM_TILES_PLAN §6.1）。副露した手の和了でアリスをめくるか・どの判定か（ヒットも転落も同じ判定）。転落カウントの初期値は手牌（手の中・和了牌・副露・抜いた牌）の効果 3 の数の合計。ヒットは祝儀だけ（`alice.hit_chips`、祝儀の種類 `alice_hit`）で点には足さない。めくる所は山の形ごと（§6.2、天鳳の山の形は §15.3）。`alice.enabled`（今のアリス）とは一緒に使えない（`Rules::validate`）。観測には入れず、`none` でない卓では学んだ AI を外す（mj-features の `NOT_OBSERVED`）。どれかが `none` でない卓の牌譜は版 1.0（LOG_FORMAT §3.1）。段 2 でカタログに入れた（ルールの木を読む所がカタログにないキーを断るため。Q-フィーバー-23、オーナー 2027-01-01）。2027-01-01 に足した。足す前の動作は `none` | 列挙 | `none`：めくらない<br>`tulip`：チューリップ（ヒットも転落も、同じ種類で ±1）<br>`alice`：アリス（ヒットも転落も、同じ牌） | `"none"` | 効く | `alice.on_riichi`<br>`alice.on_closed`<br>`alice.on_open`<br>`alice.hit_chips` |
| `alice.hit_chips` | 新しいアリスの 1 ヒットあたりの祝儀<br>新しいアリス（`alice.on_*`）の 1 ヒットあたりの祝儀の枚数（祝儀の種類 `alice_hit`、足す段。効果 7 の掛ける段は掛かる。役満の和了でも数える。門前祝儀 `chips.values.aka_when_open = false` の卓では鳴いた手のヒットは祝儀にならない）。払う人はほかの祝儀と同じ。`chips.enabled = true` のときだけ効く。CUSTOM_TILES_PLAN §6.1、Q17・Q-フィーバー-21 の答え。2027-01-01 に足した。足す前の動作は 1（新しいアリスのない卓では使わない） | 整数 | 0〜100（枚） | `1` | — | `alice.on_riichi`<br>`alice.on_closed`<br>`alice.on_open`<br>`chips.enabled` |

## H'''. フィーバー（`fever`、段 F1-4）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `fever.trigger_sevens` | フィーバーの発動（同じ種類の 7 の枚数）<br>FS §6 の A、Q-A9。立直が成り立った時（宣言牌が通った時）の手（宣言牌を切った後の 13 枚 ＋ 暗槓の牌）に、同じ種類の 7（7m・7p・7s のどれか 1 種類。赤・虹・ふつうは区別しない）がこの枚数以上あればフィーバー。種類をまたいで合わせた枚数では発動しない（オーナー 2026-12-17。それまでは 3 種類の合計で数えていた）。フィーバーになる立直の宣言牌はポン・大明槓できない（ロンはできる。Q-A27 の B）。フィーバーの後、ほかの席はツモ切りだけ（和了・鳴き・立直・槓・抜きなし。Q-A10）、その局は流しなし（Q-A24）。0 なら 7 では発動しない。フィーバーは 3。2026-12-15 に足した（段 F1-4）。足す前の動作は 0 | 整数 | 0〜14（枚） | `0` | 効く | `fever.trigger_nuki`<br>`fever.double_two_sevens`<br>`fever.double_both` |
| `fever.trigger_nuki` | フィーバーの発動（抜いた牌）<br>FS §6 の B。立直が成り立った時に、その人が抜いた牌がこの牌をすべて含めばフィーバー（同じ牌を 2 つ書けば 2 枚。手の中の牌は数えない）。牌は `kita.tiles` の牌だけ（`Rules::validate`）。発動の後は `fever.trigger_sevens` と同じ。空なら抜いた牌では発動しない。フィーバーは `["1m", "1m", "3m", "5m"]`（1m 2 枚 ＋ フィ萬 ＋ バ萬）。2026-12-15 に足した（段 F1-4）。足す前の動作は `[]` | 列挙の集合 | `N`：北<br>`1m`：1m<br>`Fm`：フィ萬（`tiles.manzu = "ones_sevens_fi_ba"` の牌）<br>`Bm`：バ萬（`tiles.manzu = "ones_sevens_fi_ba"` の牌） | `[]` | 効く | `kita.tiles`<br>`fever.trigger_sevens`<br>`fever.double_all_nuki`<br>`fever.double_both` |
| `fever.double_both` | ダブルフィーバー（7 と抜いた牌の両方）<br>FS §6。発動の条件の両方のキーが要る（`Rules::validate`）。フィーバーは `true`。2026-12-15 に足した（段 F1-4）。足す前の動作は `false` | 真偽値 | `true`：`fever.trigger_sevens` と `fever.trigger_nuki` の条件を両方満たしたらダブルフィーバー<br>`false`：両方満たしてもダブルにしない | `false` | 効く | `fever.trigger_sevens`<br>`fever.trigger_nuki` |
| `fever.double_two_sevens` | ダブルフィーバー（2 種類の 7）<br>FS §6「異なる種類の 7 をそれぞれ 3 枚以上」、Q-B9。`fever.trigger_sevens` が要る（`Rules::validate`）。フィーバーは `true`。2026-12-15 に足した（段 F1-4）。足す前の動作は `false` | 真偽値 | `true`：7m・7p・7s のうち 2 種類以上が、それぞれ `fever.trigger_sevens` 枚以上ならダブルフィーバー（赤・虹は区別しない）<br>`false`：2 種類の 7 でもダブルにしない | `false` | 効く | `fever.trigger_sevens` |
| `fever.double_all_nuki` | ダブルフィーバー（抜きドラを全部抜く）<br>FS §6「全 8 枚の抜きドラをすべて抜く」。`fever.trigger_nuki` が要る（`Rules::validate`）。フィーバーは `true`。2026-12-15 に足した（段 F1-4）。足す前の動作は `false` | 真偽値 | `true`：`kita.tiles` の牌を山にある枚数ぶん全部抜いていたらダブルフィーバー（フィーバーの牌では 1m 4・フィ萬 2・バ萬 2 の 8 枚）<br>`false`：全部抜いてもダブルにしない | `false` | 効く | `fever.trigger_nuki`<br>`kita.tiles` |
| `fever.tenpai_bonus_each` | フィーバーのテンパイ賞<br>FS §6、Q-A12。フィーバーの局が荒牌で終わり、フィーバーの人が 1 回も和了していなければ、ほかの人それぞれからこの点を受け取る。フィーバーの局はノーテン罰符なし（和了していてもいなくても）。フィーバーの人の和了は自動（ツモ・ロンとも選択肢 1 つ）で、和了しても局は続き（ツモ和了は和了牌をツモ切り、ロンは打った人の下家のツモへ）、フィーバーの人はフリテンにならない。フィーバーは 5。2026-12-15 に足した（段 F1-4） | 整数 | 0〜1000（点） | `5` | 効く | `fever.trigger_sevens`<br>`fever.trigger_nuki`<br>`rake.fever_per_win` |
| `fever.double_sangen_as_pocchi` | ダブルフィーバーの三元牌<br>FS §6、Q-A11 の A。一発ツモのアリスの判定は、ツモった牌が白ポッチそのものなら `alice.mode_pocchi_ippatsu_tsumo`、ほかの三元牌なら `alice.mode_ippatsu_tsumo`。和了した後、ツモった牌をツモ切りして局が続く。`fever.double_*` のどれかが要る（`Rules::validate`）。フィーバーは `true`。2026-12-15 に足した（段 F1-4）。足す前の動作は `false` | 真偽値 | `true`：ダブルフィーバーの人が三元牌（白・發・中）をツモったら、白ポッチをツモったのと同じに自動でツモ和了する（和了牌の選び方は `pocchi.auto_tsumo_after_riichi`）<br>`false`：三元牌はふつうの牌 | `false` | 効く | `pocchi.auto_tsumo_after_riichi`<br>`fever.double_both`<br>`fever.double_two_sevens`<br>`fever.double_all_nuki` |
| `fever.promote_on_kita` | 立直の後の抜きでの昇格<br>RULES_SOURCE_FEVER §6「リーチ中に抜きドラを新規に抜いたところでリーチがフィーバーリーチに昇格することもあり得る」、オーナー 2026-12-18。昇格を起こした抜きには牌譜の `kita.fever` の印が付く。抜きがロン（国士無双）されたら昇格しない（宣言牌がロンされた時と同じ）。補充のツモから、フィーバーの和了・ほかの席のツモ切りだけになる。フィーバーは `true`。2026-12-18 に足した。足す前の動作は `false` | 真偽値 | `true`：立直が成り立った後の抜きで発動の条件を満たしたら、抜きが通った時にフィーバーに昇格する（フィーバーの人がダブルの条件を満たしたらダブルに）<br>`false`：フィーバーは立直の宣言の時の手だけで決める | `false` | 効く | `fever.trigger_nuki`<br>`fever.double_both`<br>`fever.double_all_nuki` |
| `fever.auto_kan_kita` | フィーバーの人の暗槓・抜きは自動<br>RULES_SOURCE_FEVER §6「誰も選択の余地がない」、オーナー 2026-12-18。暗槓は立直中の暗槓の決まり（`riichi.ankan_after_riichi`）でできるものだけ。抜きドラの牌は暗槓できない（`kita.ankan_north = false`）ので、2 つが同時に出ることはない。フィーバーは `true`。2026-12-18 に足した。足す前の動作は `false` | 真偽値 | `true`：フィーバーの人は、できる暗槓を必ず行い、抜きドラの牌を必ず抜く（選択肢を 1 つにする）<br>`false`：フィーバーの人は暗槓・抜きを選べる | `false` | 効く | `riichi.ankan_after_riichi`<br>`fever.promote_on_kita` |

## H''''. 白ポッチ（`pocchi`、段 F1-4）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `pocchi.auto_tsumo_after_riichi` | 白ポッチの自動のツモ和了<br>FS §2、Q-A8 の B・C、Q-A29。選んだ和了牌は、その種類に赤があれば（`tiles.red_fives`・`tiles.red_sevens` が 1 以上）赤、なければふつうの牌（虹にはしない）。アリスも選んだ牌で数える。フィーバー中のほかの席はツモ切りだけなので和了しない（Q-A10）。`tiles.pocchi` が 1 以上要る（`Rules::validate`）。フィーバーは `true`。2026-12-15 に足した（段 F1-4）。足す前の動作は `false` | 真偽値 | `true`：立直した人が白ポッチをツモったら、選択肢を出さずにツモ和了する。和了牌は、和了の形になる牌のすべて（手の中に 4 枚ある種類の 5 枚目も）のうち、裏ドラ・アリスまで数えた点が一番高い牌（同じなら牌の番号の小さい方）<br>`false`：白ポッチはふつうの白（立直の後も自動で和了しない） | `false` | 効く | `tiles.pocchi`<br>`fever.double_sangen_as_pocchi`<br>`alice.mode_pocchi_ippatsu_tsumo` |
| `pocchi.win_tile` | 白ポッチの和了牌の決め方<br>白ポッチ（ダブルフィーバーの人の三元牌も）として和了するときの和了牌。候補（和了の形になる牌のすべて、5 枚目も）と赤の印（Q-A29）は変わらない。RULES_SOURCE_FEVER の元の文「裏ドラまでの打点で決め、決まらない時だけアリスで」、オーナー 2026-12-18（D-174）。フィーバーは `"points_then_alice"`。2026-12-19 に足した。足す前の動作は `"max_with_alice"` | 列挙 | `max_with_alice`：裏ドラ・アリスまで数えた点が一番高い牌（同じ点なら牌の番号の小さい方）<br>`points_then_alice`：裏ドラまで数えた点（アリスなし）が一番高い牌。同じ点の牌の中では、アリスまで数えた点が一番高い牌（それも同じなら牌の番号の小さい方） | `"max_with_alice"` | 効く | `pocchi.auto_tsumo_after_riichi`<br>`fever.double_sangen_as_pocchi` |

## I. 牌譜の公開範囲（`log_visibility`）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `log_visibility.ankan` | 暗槓の公開<br>本PJの牌譜の設定で、サービスのルールではない（LOG_FORMAT §5） | 列挙 | `open`：暗槓した牌の種類を公開版の牌譜にも書く<br>`closed`：暗槓した牌を、本人以外の牌譜では "?" にする | `"open"` | — |  |
| `log_visibility.ryukyoku_reveal` | 流局時の手牌の公開<br>本PJの牌譜の設定で、サービスのルールではない（LOG_FORMAT §4.4） | 列挙 | `tenpai_only`：流局時は聴牌者の手牌だけを公開する（九種九牌は宣言者の手牌も）<br>`all`：流局時は全員の手牌を公開する<br>`none`：流局時に手牌を公開しない（九種九牌の宣言者を除く） | `"tenpai_only"` | — |  |

## J. 持ち時間（`time`、D-168）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `time.enabled` | 持ち時間<br>対戦だけで使う。時間を数えるのは対戦の画面の局を進める側で、エンジンと学習は使わない（D-168） | 真偽値 | `true`：持ち時間あり。1手ごとに `time.per_action` を使い、使い切ったら予備 `time.reserve` を減らす。予備は対局の始めに満タンで、局をまたいで持ち越す（局の始めに戻さない）。予備もなくなったら時間切れ：打牌ならツモ切り（ポンの直後でツモ牌がないときは手牌の一番右の切れる牌、切れない抜きドラを引いたときはその牌を抜いて新しい1手を数える）、鳴き・ロン・ツモ和了を聞かれている場面なら見送り（持ち越しと時間切れの動きはキーにしない固定の決まり）<br>`false`：持ち時間なし（`time.per_action`・`time.reserve` は使わない） | `false` | — | `time.per_action`<br>`time.reserve` |
| `time.per_action` | 1手ごとの持ち時間<br>1回の判断ごとに使える時間。聞かれるたびに戻る（抜き・槓の後も）。余っても予備には足さない。`3.0`・`2.5`・`3` のように書く（中では 0.1 秒を 1 とする整数）。`0.0` なら初めから予備を使う | 小数（0.1 刻み） | 0.0〜600.0（秒、0.1 刻み） | `0.0` | — | `time.enabled` |
| `time.reserve` | 予備の時間<br>1人ごとに、対局（半荘など）を通して使える予備の合計。`0.0` なら予備なし | 小数（0.1 刻み） | 0.0〜3600.0（秒、0.1 刻み） | `0.0` | — | `time.enabled` |

## K. スピードアップモード（`speed`、2027-01-02）

| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |
|---|---|---|---|---|---|---|
| `speed.enabled` | スピードアップモード<br>並べて進めるのは、通っても何も起きない打牌だけ（立直の宣言牌・後めくりのカンドラが残る打牌・通ると途中流局になる打牌・河底の打牌、加槓・暗槓・北抜きへの応答は今と同じ順）。エンジンは時刻を持たず、局を進める側が受け付けた順に `Kyoku::submit` で渡す。オンの卓の牌譜は行 `yokoku` と `tsumo.yokoku` を持つ（LOG_FORMAT）。観測には入れず、オンの卓では学んだ AI を外す（mj-features の `NOT_OBSERVED`）。2027-01-02 に足した。足す前の動作は `false` | 真偽値 | `true`：鳴き・ロンの返事を待たずに、打牌から `speed.draw_delay_ms` たつと次の人がツモる。ほかの人の鳴き・ロンは、次の人が打つまで受け付ける（遅れたロンは見逃し）。鳴きが通ると、次の人がもうツモった牌（まだなら山の次の牌）は予告牌になり、その人の次のツモで引く<br>`false`：今のまま（全員の返事がそろってから次の人がツモる） | `false` | 効く | `speed.draw_delay_ms` |
| `speed.draw_delay_ms` | 打牌から次のツモまで（ミリ秒）<br>スピードアップモードで、打牌が画面に見えてから次の人にツモらせるまで。10 きざみ（validate が断る）。数えるのは局を進める側で、エンジンは読まない。`speed.enabled = false` の間は読まない。2027-01-02 に足した。足す前の動作は `200` | 整数 | 0〜5000（ミリ秒） | `200` | — | `speed.enabled` |

