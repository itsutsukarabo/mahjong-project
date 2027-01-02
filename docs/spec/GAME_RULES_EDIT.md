# GAME RULES EDIT — 対戦のルールの詳細設定：段 1 の作り方の案

状態：**案に答えが入った版**（2026-12-28、対戦。オーナーの答え〔12/28 10:10 JST ごろ〕を §10 と各節に入れた。段 1 のコードは S1-a から）。要件は [CUSTOM_RULES_PLAN.md](CUSTOM_RULES_PLAN.md)（確定の版、以下「PLAN」）。この文書は、その §8 の段 1（今ある項目の詳細設定）を、どう作るかの案。

- 根拠は、読んだファイルと行で書く。推測は［推測］、測っていない数は「未実測」と書く
- 決めの中で PLAN に書いていないことは、各節の「問い」と §10 にまとめる（勝手に決めない）
- 段 2（牌の色・枚数・効果。フィーバーが案を作る）に頼みたいことは §11

## 0. 読んで分かった今の作り（案の前提）

| 所 | 今 | 根拠 |
|---|---|---|
| 項目 | `CATALOG` は 176 項目。型は真偽値 71・列挙 39・列挙の集合 7・整数 56・整数の配列 1・秒 2。打ち方に効くかは `Item::play` | `crates/mj-core/src/catalog.rs` 58〜70 行、`docs/spec/RULES_CATALOG.md` |
| 対局のルールの作り方 | プリセットの名前（`tenhou-sanma`・`fever-sanma`・`tenhou-yonma`）× 長さ（`single`・`hanchan` だけ）から作る。持ち時間は `start.config.time` で上書き | `crates/mj-wasm/src/game.rs` 36〜100 行（`Length`・`Preset`）、315〜323 行 |
| 天鳳三麻の値 | 凍結の `tenhou-sanma-v1`（s3@u560 が学んだ値）。名前は `tenhou-sanma` のまま | `game.rs` 53〜61 行 |
| 出す形 | `GAME_FORMS`（天鳳三麻の 1 局戦・半荘、フィーバー三麻の 1 局戦、天鳳四麻の半荘）。型 `GameLength` は `single`・`hanchan` だけ | `web/packages/engine/src/game-protocol.ts` 81〜104 行 |
| モデルの確かめ | `check_manifest_rules(text, &Rules)` は**ルールの全体**を受け、打ち方に効く項目の違いを `problems`、効かない項目の違いを `notes` に分ける。wasm の口 `model_check(manifest, length, rules)` はプリセットの名前と長さしか受けない | `crates/mj-wasm/src/model.rs` 157〜196 行、`lib.rs` 369〜399 行 |
| 友人戦のルール | `set_rules {rules, length, time}`。部屋は `RoomForm {rules, length, time}` を持つ。ルールを変えて使えなくなったモデルの席は **RuleBot に戻し**、ホストに `notice model_reset`（GAME_UI §10.2.21 の Q5 の答え） | `web/apps/game-server/src/hub.ts` 387〜401 行、`web/packages/engine/src/online.ts` 33〜38 行、GAME_PROTOCOL 287 行 |
| 成績のタブ | `${rules}:${length}` で分ける（持ち時間は鍵に入っていない） | `hub.ts` 536〜541 行 |
| 持ち時間 | PC ごとの設定（設定の窓の「対局」：ルールのまま／なし／自分で決める）。フィーバー三麻にも効く | `web/apps/replay/src/game/main.ts` 1740〜1748 行、GAME_UI §9.16 |
| 祝儀 | 牌譜は `kyoku_end.chips.deltas`・`chips.items`、`game_end.chips_total`（枚数だけ）。点数への換算は表示の側。今の対戦の画面は祝儀を出していない | LOG_FORMAT §4.5（176〜185 行） |
| validate | 関係の確かめは `Rules::validate` の 1 か所（下の §2 で全部を拾った） | `crates/mj-core/src/rules.rs` 1160〜1458 行 |

## 1. 出し方の表（PLAN §3.1）

### 1.1 置き場所と形

- 置き場所：`rules/edit/table.toml`。**持ち物は対戦**（Q1 の答え）。理由：ルールのキーで書く表で、画面（TS）・サーバー（TS）・Rust のテストの 3 つが読むため、プリセットと同じ `rules/` の下
- 形（TOML。S1-a で作った形。全部は `rules/edit/table.toml`）：

```toml
version = 1
# どの基本でも出さない項目（46）
hidden = ["points.scoring", "…", "pocchi.win_tile"]

[[group]]                      # 出す項目のまとまり。並びは画面の並び
title = "立直"
items = ["riichi.min_points", "riichi.requires_draw", "combo.no_furiten_riichi", "…"]

# 1 つの項目で 2 つ以上のキーを動かす（§1.5、Q4 の答え、PLAN §2.6）
[combo.no_furiten_riichi]
title = "フリテンリーチ禁止"
on  = { "riichi.furiten_riichi" = false, "riichi.auto_win_after_riichi" = true }
off = { "riichi.furiten_riichi" = true,  "riichi.auto_win_after_riichi" = false }   # 天鳳の値

[base.tenhou-sanma]            # 基本の名前 = start.config.rules の名前
title = "天鳳三麻"
preset = "tenhou-sanma-v1"     # 値の元（凍結の版）
edit = true                    # fever-sanma は false（入口を出さない。PLAN §2.1）
fixed = ["table.num_players", "tiles.manzu", "table.tobi_single_kyoku"]   # 見せるが押せない
values = { "points.tsumo_payment" = ["loss", "split"], "kita.tiles" = ["N"], "yaku.extra_yakuman" = ["manzu_honitsu"] }

[base.tenhou-yonma]
# …
hidden = ["yaku.extra_yakuman"]   # この基本では出さない（書かなければ空）
```

- **「変えられる」を書く**（Q2 の答え）：`[[group]]` の `items` が出す項目の一覧で、基本の `fixed` になければ「変えられる」。出さない項目は `hidden` に書く。カタログのキーはどれも `items`・`hidden`・組の項目のどれか 1 か所にだけ出る（書き漏れは「出さない」にも「変えられる」にもならず、テストで落ちる）
- 部品の型（トグル・選ぶ・数・秒・ウマ）は、カタログの `Kind` から決め、表には書かない（ずれないように）
- 天鳳四麻は、4 人の関係（validate の R3）で `points.tsumo_payment` も固定。萬子の混一色の役満（`yaku.extra_yakuman` の `manzu_honitsu`）は三麻の決まり（四麻ではふつうの混一色）なので、四麻では基本の `hidden` で出さない（オーナー 2026-12-28）
  - 萬子（`tiles.manzu`）と北抜き（`kita.mode` と `kita.*`）は四麻でも出す（フィーバーが R4・R15 を外した f4b47435 の後。オーナー 2026-12-28・2026-12-30）。萬子の値は `all` と `terminals_only` だけ（`ones_sevens_fi_ba` はフィーバーの決まり：PLAN §2.5）。北抜きを入れた時の嶺上ツモの上限は §2 の K1
  - 基本ごとの出す・固定・出さないの数は手で書かない。表から作る一覧 `rules/edit/shown.toml`（生成物）と比べる（DEV_SETUP §6.2.3、オーナー 2026-12-30）。2026-12-30 の形：天鳳三麻 出す 128・固定 3・出さない 46、天鳳四麻 127・3・47、フィーバー三麻 0・0・177
- 読む所：`crates/mj-wasm/src/rules_edit.rs`（`Table::parse`・`Table::repo`・`shown`・`combo_state`・`problems`）。画面とサーバーは S1-b からこの口を WASM で使う

### 1.2 落ちるテスト（CATALOG とずれた時）

`crates/mj-wasm/tests/rules_edit_table.rs`（9 本）。確かめの中身は `Table::problems`：

1. カタログのキーがどれも表にあり、表のキーがどれもカタログにある（名前を出して落ちる）
2. 1 つのキーは 1 か所にだけ（`items`・`hidden`・組の項目のどれか）
3. `fixed`・`values` のキーは出す項目。`values` は列挙・列挙の集合だけで、値はその項目の値
4. 基本の `preset` がプリセットにある
5. 基本ごとに、プリセットの値が `values` に入っている（出さない値が既定になっていない）
6. 出さない項目は、どの値にも変えられないので、プリセットの値のまま牌譜に残る（§2 の直しでも動かさない。S1-b で確かめる）
7. 組の項目：`on` と `off` のキーが同じで 2 つ以上、`on` と `off` が違い、どのまとまりかに 1 回だけ出る。**基本ごとに、プリセットの値が `on` か `off` のどちらかにそろっている**（天鳳の 2 つは `off`、フィーバーは `on`）。`on`・`off` のどちらにしても validate を通る
8. 表に知らない欄があれば読まない（`deny_unknown_fields`）

壊した表（キーを 1 つ消す・知らないキー・2 か所・組の切の値をずらす・列挙にない値・出さない項目を固定に・ない基本）で、それぞれの言葉で落ちることも確かめる。

カタログに項目が足されると 1 で落ちる → 足したセッション（多くはフィーバー）が、同じコミットで表に 1 行足してよい（Q3 の答え）。DEV_SETUP・CLAUDE.md への書き足しは重なる所なので、文の案を報告してから直す。

### 1.3 天鳳の基本の分け方の下書き

PLAN §2.5（3 版）のとおり、フィーバー由来の項目は、アリス系（段 2 の後。§1.4）・リーチのみの役満・萬子の混一色・フリテンリーチ禁止のほかは出さない。

**出さない（46 項目、両方の基本。PLAN 4 版で山の形の 3 つを出す方へ移した）**：`points.scoring`、`points.ron_per_han`、`points.tsumo_each_per_han`、`points.ron_per_hit`、`points.tsumo_each_per_hit`、`points.one_han_promote_to`、`tiles.red_sevens.*`（3）、`tiles.rainbow_sevens.*`（3）、`tiles.pocchi`、`tiles.dead`、`tiles.kokushi_only`、`tiles.seven_as_nine`、`dora.red_seven_han`、`dora.rainbow_seven_han`、`kita.replacement_draw`、`kita.ron_on_kita_hands`、`yakuman.han_value`、`yakuman.suuankou_han`、`yakuman.suuankou_han_tanki`、`rake.*`（6）、`alice.*`（6）、`fever.*`（9）、`pocchi.*`（2）

- `yakuman.han_value`・`suuankou_han*` は han_linear のための翻なので、`points.scoring` を出さないなら効かない［推測：`catalog.rs` の desc で han_linear と書いてある］
- 牌の項目（赤 7・虹 7・白ポッチ・`tiles.dead` など）は、段 2 で牌の設定の形にまとまるので、段 1 では出さない

**固定（見せるが押せない）**：`table.num_players`（基本で決まる）、`tiles.manzu`（段 2 の枚数の設定で表す。§2 の問い Q6）、`table.tobi_single_kyoku`（D-012：1 局戦は飛びなし）

**変えられる（127 項目。山の形 `wall.layout`・`wall.rinshan_tiles`・`wall.haitei_on_last_rinshan` を含む〔PLAN 4 版 §2.5、オーナー 2026-12-28。`fixed_rinshan` でだけ使う 3 つ〔`kan_dora_column_drawn` を含む〕は、ほかの形では薄く出す：Q5〕。そのうち 2 つのキーは「フリテンリーチ禁止」の 1 つの項目で動かす：§1.5）**：上の残りの全部。`table.*`（長さを含む）・`points.*` の fu_han の項目・`tiles.red_fives.*`・`wall.dora_indicator_slots`・`dead_wall`・`rinshan_max`・`kan_dora_column_drawn`・`calls.*`・`riichi.*`・`dora.*`（赤 7・虹 7 の翻を除く）・`kita.*`（2 つを除く）・`draws.*`・`yaku.*`・`yakuman.*`（han_linear の 3 つを除く。国士の暗槓ロンは一般の決まりなので出す：Q4 の答え）・`chips.*`・`log_visibility.*`・`time.*`

値の一部だけを出す項目（`values`）：

| 項目 | 出す値［案］ | 出さない値（フィーバー由来） |
|---|---|---|
| `kita.tiles` | `N` | `1m`・`Fm`・`Bm` |
| `tiles.manzu`（固定） | — | `ones_sevens_fi_ba` |
| `yaku.extra_yakuman` | `manzu_honitsu`（萬子の混一色。Q4 の答え） | `chiitoi_three_quads`・`sevens_doukou`・`daisharin` |

**天鳳四麻だけの違い**：プリセットは北抜きなし（`kita.mode = none`）なので、`kita.*` は §2 の関係（`kita.mode` が `none` なら `kita.*` は効かない）として、画面が**薄く出す**（押せない。「北抜きなしでは使いません」と理由を添える。Q5 の答え）。北抜きを入れると出す（2026-12-30 から。前は validate の R15 で `kita.mode` を固定していた）。

### 1.4 アリス系とリーチのみの役満（PLAN §2.5）

- **今のアリス（`alice.*`）は天鳳の基本の上では通らない**：validate が `wall.layout = fixed_rinshan` と `points.scoring = han_linear` を求める（`rules.rs` 1323〜1328 行）。han_linear は天鳳では出さない項目（`wall.layout` は PLAN 4 版で出す方へ）。PLAN §4.4 のとおり新しいアリスは新しいキー（段 2）なので、**段 1 ではアリス系を出さない**［案］
- **リーチのみの役満（`yaku.riichi_only_ron_yakuman`）は今のままで出せる**：fu_han でも役満の点で数える（`yaku.rs` 376〜395 行、`yakuman_base`）。validate に関係はない。段 1 で「変えられる」にする［案］
  - 「ヒットがあっても役満のまま」（PLAN §2.5）は、今の `alice.hits_on_yakuman` の決まりの外（今のアリスが出ないので段 1 では起きない）。段 2 の新しいアリスで確かめる
- **新しいアリス（段 2 の T5）を出す**（Q-対戦-16 の答えの 3 の b、オーナー 2027-01-02 11:00）：`alice.on_riichi`・`alice.on_closed`・`alice.on_open` を「アリス」のまとまりに、`alice.hit_chips` を「祝儀」のまとまりの `chips.enabled` の次に（カタログの related で並ぶ）。
  出すのは詳細設定のある天鳳三麻・天鳳四麻（`rules/edit/table.toml`）。新しいアリスは今のアリス（`alice.enabled`、出さないまま）と別のキーで、`fixed_rinshan`・han_linear を求めない。
  カタログの `play`（on_* は true、hit_chips は false）は変えない：on_* を変えると、座っていた学んだ AI は §3 の形で外れる（「rules differ from the game: alice.on_riichi」）。
  パネルの短い言葉は、値の名前そのもの（「チューリップ」「アリス」）。テスト：`game-rules-edit.spec.ts`（1 人の対局）・`game-online.spec.ts`（友人戦の部屋）の「the new alice」、和了の窓の祝儀に「アリス」の行

### 1.5 1 つの項目で 2 つのキーを動かす（Q4 の答え、PLAN §2.6）

- 表の `combo.<名前>` に、入れた形（`on`）と切った形（`off`）のキーと値を書く。画面は 1 つのトグル（名前は `label`）
- 今の値の読み方：ルールの値が `on` とそろえば入、`off` とそろえば切。どちらでもない形（文字列で取り込んだ、など）は、`rules_full` が断る（S1-b。「混ざっています」と出す形は作らなかった：画面からも文字列からも、そろった形だけ）。文字列（§5）の `edits` はカタログのキーで書く（`combo.*` は表の中だけの名前で、牌譜にも文字列にも出ない）
- 天鳳の 2 つの基本では `off`（`furiten_riichi = true`・`auto_win_after_riichi = false`：`rules/tenhou-sanma-v1.toml` 88・92 行、`tenhou-yonma.toml` 85・89 行）。フィーバーは `on`（`fever-sanma.toml` 82・86 行）だが詳細設定を出さない
- validate にこの 2 つのキーの関係はない（`rules.rs` 1160〜1458 行に `furiten_riichi`・`auto_win_after_riichi` は出てこない）。2 つを別々に変えた形も validate は通るが、画面からは作らない
- **フリテンアガリ禁止**（PLAN §2.6）：フィーバーが mj-core に新しいキーを足し、main に入るまでは表に入れない。入ったら、カタログに足したコミットが表の 1 行も足す（Q3）か、対戦が足す

## 2. つられて変わる項目を自動で直す（PLAN §3.2）

### 2.1 関係（今の validate から拾ったもの、全部）

`Rules::validate`（`rules.rs` 1160〜1458 行）の確かめを、(A) 1 つの項目の範囲、(B) 項目どうしの関係、に分けた。(A) は `catalog::range_errors`（部品が範囲の外の値を作らないので、直すことはない）。(B) は下の 25 個。

| # | 関係（validate の行） | 直し方の案 | 段 1 で起きるか |
|---|---|---|---|
| R1 | `points.uma` の長さ ＝ 人数（1163） | 人数は固定なので起きない。基本を替える時だけプリセットの値 | いいえ |
| R2 | `points.uma` の和 ＝ 0（1166） | 直さない（入力の時に断る：どの順位を直すか決められない） | はい |
| R3 | 3 人なら `tsumo_payment ≠ standard`、4 人なら `= standard`（1169〜1174） | 値を出す時に除く（直さない） | 値で除く |
| R4 | 4 人なら `tiles.manzu = all`（1175） | フィーバーが validate から外した（f4b47435）。四麻でも萬子を選べる（2026-12-30） | — |
| R5 | `manzu = terminals_only` なら `red_fives.m = 0`（1178） | 値で除く：天鳳三麻（`terminals_only` で固定）では `red_fives.m` が 0 しか取れないので、押せない形（固定に見える）にする。四麻（`all`）では 0〜4。四麻で萬子を `terminals_only` にする時、赤 5m が残っていれば 0 に直して知らせる（直し方は 1 つ：5m が山にない時に赤 5m だけ残ることはない。オーナー 2026-12-30 の決め。前は断っていた）。萬子を `all` に戻した時、赤 5m が 0 なら基本の枚数に戻して知らせる（K1 と同じく、入れて戻せば基本と同じ値＝変えていない扱い：PLAN §2.3）。`terminals_only` のまま赤 5m を入れるのは断る（変えた側は直さない。validate の理由を出す）。言葉は向きごとに「5m のない萬子なので、赤 5m を 0 枚にしました」「萬子を全部に戻したので、赤 5m を基本の枚数（n 枚）に戻しました」（n は基本のプリセットの値。オーナー 2026-12-30） | 値で除く・はい |
| R6 | 赤 5 は 4 枚まで（1182） | 範囲 | いいえ |
| R7 | 赤 7 ＋ 虹 7 ≦ 4、`terminals_only` に 7m の赤・虹なし、白ポッチ ≦ 4、`ones_sevens_fi_ba` は 3 人・5m の赤なし、`tiles.copies`（1193〜1270） | 段 1 では出さない項目だけ | いいえ |
| R8 | `tiles.dead`・`kokushi_only`・`seven_as_nine` の関係（1272〜1312、1386） | 出さない | いいえ |
| R9 | 流し満貫の満貫は fu_han だけ（1313） | `points.scoring` を出さないので起きない | いいえ |
| R10 | アリスは `fixed_rinshan` と han_linear（1323〜1328） | 出さない（§1.4） | いいえ |
| R11 | `fever.*` の関係（1330〜1373） | 出さない | いいえ |
| R12 | `pocchi.auto_tsumo_after_riichi` は白ポッチが要る（1374） | 出さない | いいえ |
| R13 | `yaku.extra_yakuman` の重なりなし（1378） | 部品が重ならない | いいえ |
| R14 | `extra_yakuman` に `chiitoi_three_quads` なら `yaku.chiitoi_quads ≧ 1`（1381） | `chiitoi_three_quads` は出さない（Q4 の答え） | いいえ |
| R15 | 4 人なら `kita.mode = none`（1391） | フィーバーが validate から外した（f4b47435）。四麻でも北抜きを選べる（2026-12-30） | — |
| R16 | 北抜きなら `kita.tiles` は空でない（1396） | 部品が空にさせない（最後の 1 つは外せない。Q7 の答え）。天鳳では出す値が `N` だけなので、`kita.tiles` は実際には動かない | 部品で起きない |
| R17 | `kita.tiles` の重なりなし、フィ萬・バ萬は `ones_sevens_fi_ba`（1399〜1410） | 部品と `values` で起きない | いいえ |
| R18 | `wall.dead_wall ≧ 2 × wall.dora_indicator_slots`（1413） | 変えた側でない方を直す（表示牌の枠を増やしたら王牌を増やす・王牌を減らしたら枠を減らす） | はい |
| R19 | `fixed_rinshan` でなければ `rinshan_tiles = 0`、`fixed_rinshan` なら 1 以上で `rinshan_max` 以下（1417〜1434） | 直す（PLAN 4 版 §2.5 で山の形を出したため）：山の形を `fixed_rinshan` にすると列を今の `rinshan_max` だけ（三麻 8・四麻 4）、戻すと 0。列を上限より少なくすると上限を下げ、上限を列より多くすると列を増やす。`fixed_rinshan` で列を 0 にするのは断る | はい |
| K1 | （validate の関係ではない）北抜きを入れたら、嶺上ツモの上限 `wall.rinshan_max` を 4 ＋ 抜ける牌の枚数に | オーナーの決め（2026-12-28：嶺上ツモの上限 ＝ 4 ＋ 抜ける牌の枚数、四麻で北 4 枚なら 8）。`kita.mode` を入れた時、上限が足りなければ上げて知らせる。外した時、上限が 4 ＋ 抜ける牌の枚数のままなら 4 に戻して知らせる（オーナー 2026-12-30：下げないと、入れて外しただけでルールが基本と違ったまま残り、PLAN §2.3 に合わず成績のタブも分かれる。人が別の値にした上限は変えない）。言葉は向きごとに「北抜きを入れたので、嶺上ツモの上限を 4 ＋ 抜ける牌の枚数にしました」「北抜きを外したので、嶺上ツモの上限を 4 に戻しました」。上限がもう足りている時は上げない。`fixed_rinshan` では R19 で列の枚数も上げ、外して上限を戻す時、列が上げた上限のままなら一緒に戻す。上げなければ、北 4 枚を抜いた後に槓できない（f4b47435 の確かめ） | はい |
| R20 | `calls.max_ron < 人数`（1436） | 範囲を人数 − 1 までにする（三麻 2・四麻 3） | 値で除く |
| R21 | 持ち時間ありなら `per_action` か `reserve` が 0 より大きい（1439） | 両方 0 にしたら `time.enabled` を切る［案］ | はい |
| R22 | 聴牌料は 1〜人数−1 で割り切れる（1446） | 直さない（入力の時に断る。三麻は 2 の倍数、四麻は 6 の倍数） | はい |
| R23 | 長さ（`table.length`）と延長戦・飛びの関係 | validate にはない（エンジンはどの組でも打てる）。関係にしない | — |
| R24 | 祝儀の項目は `chips.enabled` が切れていれば効かない | validate にはない（効かないだけ）。関係にせず、画面で薄く出す（Q5） | — |
| R25 | 範囲（`range_errors`） | 部品が範囲の外を作らない | — |

- **思い込みを関係にしない**（PLAN §3.2）：validate にない関係は作らない。R3・R4・R15 は「人数で決まる」関係で、PLAN の例（「三麻に 5m は入れられない」）と同じ形をしている。本当にエンジンができないことか（4 人の北抜き・4 人の `terminals_only`・3 人の `standard` 払い）は、フィーバーに確かめを頼む（§11 の 1）。オーナーより：フィーバーの段 2 の案の調べで、抜きの処理は人数を見ていない（`rules.rs` 1374・1391 行）と分かっていて、R15 は思い込みの側の見込みがある。**ただし validate が直るまで、段 1 は今の validate のとおりにする**（validate を通らない形は作らない）
- 段 1 で人が出会う関係は R2・R5（四麻）・R18・R20・R21・R22 と K1、値で除く R3・R5（三麻）（R16 は部品で起きない）

- **知らせの言葉は、直した向きごとに 1 つ**（オーナー 2026-12-30：かっこを 2 重にせず、何をどうしたかが分かる文。`rules_edit.rs` の `say`、`Fixed::text`。テスト `every_repair_says_which_way_it_went`）：R18「王牌を減らしたので、ドラ表示牌の枠を王牌の半分にしました」「ドラ表示牌の枠を増やしたので、王牌を枠の 2 倍にしました」、R19「嶺上牌を別の列に持つ山の形でなくなったので、嶺上牌の列を 0 枚にしました」「嶺上牌を別の列に持つ山の形にしたので、嶺上牌の列を嶺上ツモの上限と同じ枚数にしました」「嶺上ツモの上限を上げたので、嶺上牌の列も同じ枚数にしました」「嶺上ツモの上限を戻したので、嶺上牌の列も同じ枚数に戻しました」「嶺上牌の列を減らしたので、嶺上ツモの上限を列の枚数にしました」、R21「1 手の時間も予備の時間も 0 なので、持ち時間をなしにしました」（前と同じ）、R5・K1 は上の表

### 2.2 置き場所と作り方

PLAN §3.2・§8 のとおり、エンジンと同じ所に置いて、画面・1 人の対局・サーバーで同じに働くようにする。

- **案 A（推奨）：関係の直し方を mj-wasm に置く**（対戦の持ち物。`crates/mj-wasm/src/rules_edit.rs`）。口は 1 つ：
  - `rules_edit(base, current_json, key, value) → {rules, fixed: [{key, from, to, because}], refused?: string}`
  - 中で：今のルールに 1 つの値を入れ、上の表の直しを順に当て、最後に `Rules::validate` を通す。通らなければ `refused`（何も変えない。理由は validate の言葉）
  - 画面（Worker の WASM）とサーバー（Node の WASM）が同じ口を呼ぶ
  - mj-core に要るもの：**なし**（`Rules` の値を読み書きし、`validate` を呼ぶだけ）。ただし、validate に関係が足された時に、直し方の表に足し忘れないよう、テストで「validate の失敗の言葉がどれも直し方の表のどれかに当たる」ことを確かめたい（Q8 の答え：mj-core に関係ごとの番号を足す形にする〔フィーバーに頼む〕。番号が入るまでは、validate の言葉で突き合わせるテストにする）
- 案 B：mj-core に `Rules::repair(changed_key)` を置く（フィーバーの持ち物）。validate と同じ所に書けるので、関係を足す人が直し方も足せる。フィーバーとの分け方が要る
- どちらでも、直した項目は全部 `fixed` に入れて返し、画面が知らせの窓に全部出す（PLAN §3.2）
- **S1-b で作った形（案 A）**：`crates/mj-wasm/src/rules_edit.rs`
  - `Table::rules_full(base, edits)`：基本のプリセットに変えた項目を重ねる。変えられない項目（出さない・固定）・出さない値・北抜きの牌を空に（Q7）・組の項目のそろわない形・validate を通らない形は断る
  - `Table::edit(base, edits, key, value)`：1 つの項目（カタログのキーか `combo.*`）を変え、R18・R21 を直して `fixed` に入れる。ほかの関係は validate の言葉で断り、何も変えない。直した項目も表で変えられる項目だけ
    - R18：王牌を減らしたら表示牌の枠を `王牌 ÷ 2` に、枠を増やしたら王牌を `2 × 枠` に。王牌 0・1 は枠を 1 にもできないので断る
    - R21：持ち時間ありで 1 手と予備の両方を 0 にしたら、持ち時間をなしに。**両方 0 のまま持ち時間を入れるのは断る**（値を作らない。先に 1 手の時間か予備の時間を決める）
  - `Table::view(base, edits)`：窓の中身（まとまり・項目の名前・部品の型〔列挙は出す値だけ〕・今の値・固定か・薄く出す理由）。薄く出す（Q5）のは、北抜きなし（`kita.mode = none`）の時の `kita.*`（`kita.mode` を除く）と、祝儀なしの時の `chips.values.*`
  - `RELATIONS`：validate の言葉 45 個を全部、直す・断る・起きない、に分けた表。validate に確かめが足されると、テスト（`every_validate_message_is_in_relations`、validate の中の `errs.push(` の言葉を拾って比べる）が落ちる（Q8 の答え：mj-core に関係の番号が入るまでの形）
  - wasm の口：`rules_full`・`rules_edit_view`・`rules_edit`・`model_check_rules`（`lib.rs`）。TS の包みは S1-d で足す
- `RulesError::Invalid` は今、言葉の並び（`Vec<String>`）。直し方と突き合わせるには、関係ごとの番号（`R16` のような）があると強い。足すなら mj-core（案 B か §11 の 2）

### 2.3 ルールを丸ごと受ける口

今の wasm の口（`model_check`・`rules_shape`・`rules_time`・`Config::from_json`）は、どれもプリセットの名前と長さしか受けない（`lib.rs` 393〜399 行、`game.rs` 166〜172 行）。段 1 では次を足す：

- `rules_full(base, length?, edits_json) → Rules の JSON`：基本のプリセットに、変えた項目だけを重ねる（TOML の上書きと同じ：`presets::with`）。`validate` を通す
- `start.config.rules` に、名前の代わりに `{base, edits}` を受ける形（§4）
- `model_check_rules(manifest, rules_json)`：`check_manifest_rules` をそのまま呼ぶ（§3）

## 3. AI を外す（PLAN §2.3）

- 確かめは今の `check_manifest_rules(text, &Rules)`（`model.rs` 157 行）をそのまま使う。全体のルールを受け、打ち方に効く項目の違いを `problems` に出すので、詳細設定のルールにもそのまま効く。**値で比べる**（元の値に戻せば `problems` は空。PLAN §2.3 の「値で比べる」と同じ）
  - 長さは `table.length`（打ち方に効く）で、モデルの manifest の上書き（`[table] length = 'single'` など）と比べられる。天鳳三麻の 1 局戦（s2d@u1087）・半荘（s3@u560）が残る
  - 持ち時間・祝儀・牌譜の公開範囲は `play = false`（RULES_CATALOG の「打ち方」の欄）なので `notes` に出るだけで、モデルは使える
- 詳細設定を 1 つ変えるたびに、座っている AI のモデル全部に `model_check_rules` をかける（画面：Worker、サーバー：Node の WASM）
- **1 人の対局**：使えなくなった席は RuleBot にし、知らせの窓に「下家（s3@u560）は、このルールでは使えません。RuleBot にしました」＋ `problems` のキー（今の相手を選ぶ窓の「合わない」の出し方、GAME_UI §10.5 と同じ言葉）
- **友人戦**：使えなくなった席は**空き席**（PLAN §2.3）。**これは今の決まり（Q5：RuleBot に戻してホストに知らせる。GAME_UI 2019 行・GAME_PROTOCOL 287 行の `model_reset`）と違う**。PLAN が新しい決めなので、空き席に変え、`notice model_reset` を `seat_cleared`（空けた席の番号と、使えない理由のキー）に変える案。プリセットを替えた時（今の `set_rules`）も空き席にそろえる（Q9 の答え）
- 知らせの窓は、ホストだけでなく全員に出す（Q10 の答え。今の `model_reset` はホストだけ）

## 4. 長さと持ち時間の移動（PLAN §2.2）

### 4.1 長さ

- 今：長さはルールの外の欄（`GAME_FORMS`、`start.config.length`、`RoomForm.length`、mj-wasm の `Length` は `single`・`hanchan` だけ）
- 案：長さは詳細設定の 1 項目 `table.length` にし、`GAME_FORMS` の表をやめる。基本ごとの出す長さは出し方の表の `values` で決める：
  - 天鳳三麻：`single`・`tonpuu`・`hanchan`（**東風戦は今の対戦にない**。mj-wasm の `Length` と TS の `GameLength` に `tonpuu` を足す。エンジン〔mj-core〕は `GameLength::Tonpuu` を持つ：RULES_CATALOG の `table.length`）
  - 天鳳四麻：今は半荘だけ（オーナー 2026-12-26）。詳細設定では 1 局戦・東風戦も出す（相手は RuleBot だけ。Q11 の答え）
  - フィーバー三麻：1 局戦だけ（変えられない）
- 1 人の対局の「対局の長さ」の欄（今の `#length`、GAME_UI §10.5）は、基本設定の窓に残し、詳細設定の `table.length` と同じ 1 つの値を見せる（どちらで変えても同じ値。Q12 の答え）
- モデルは長さを含めて値で比べる（§3）ので、`tonpuu` を選べば今のモデルは全部外れる（RuleBot だけ）

### 4.2 持ち時間

- 今：PC ごとの設定（設定の窓の「対局」）で、`start.config.time` で上書き（`game.rs` 315〜323 行、D-168）。フィーバー三麻にも効く
- 案：`time.*` は詳細設定の項目。`start.config.time` はなくし、ルールの値（§2.3 の `edits`）に入れる。D-168 の「ルールのキー」とそのまま合う
- **フィーバー三麻は持ち時間も変えられない**（PLAN §2.1）：今は PC の設定でフィーバーの持ち時間も変えられるので、これは**今の動きの変更**。設定の窓の「対局」の行（PC ごとの持ち時間）は**なくす**（Q13 の答え）
- AI は持ち時間を守らなくてよい（PLAN §2.2。今も AI の席には時計がない：GAME_UI §9.16）

### 4.3 GAME_PROTOCOL の版を上げる所（重なる所。直さずに案だけ）

| 所 | 今 | 案 |
|---|---|---|
| §2 対局の形 | `start.config.rules`（名前）・`length`・`time` | `start.config.rules` は `"tenhou-sanma"`（今のまま）か `{base, edits}`。`length`・`time` は `edits` の中へ（古い形の `length`・`time` も読む：移る間） |
| §2 `check_models` | `length`・`rules`（名前） | `rules`（名前か `{base, edits}`）。返事の `time` は要らなくなる |
| §5.9 `set_rules` | `{rules, length, time}` | `{base, edits}`（全部の値）。サーバーは `rules_full` と `validate` で確かめる（PLAN §6）。返事として、直した項目（`fixed`）を全員に |
| §5.9 `created`・`joined`・`resumed`・`started` の `rules`・`length`・`time` | 名前と 2 つの欄 | `{base, edits}` と、まとめた値（画面が見るだけの人に全部の値を出すため） |
| §5.9 `notice model_reset` | ホストだけ、RuleBot に戻した | `seat_cleared`（§3） |
| `ONLINE_PROTOCOL` | 23 | 24（`online.ts` 8 行） |
| 版 | 第28版 | 第29版 |

## 5. 文字列（PLAN §6）

- 中身：`{v: 1, base: "tenhou-sanma-v1", edits: {"table.length": "hanchan", "points.starting": 30000, …}}`。`base` はプリセットの**凍結の版の名前**（`meta.id`。`tenhou-sanma-v1` など）で、プリセットが後で変わっても前の文字列が同じルールになる（PLAN §8.1）。`edits` はプリセットと違う値だけ（値で比べる）
  - 凍結の版がない基本（`tenhou-yonma`）は、版の名前を付けた写し（`tenhou-yonma-v1`）を `rules/` に置く必要がある（フィーバーの持ち物：§11 の 3）
- 形：上の JSON を UTF-8 にして deflate し、base64url にし、頭に `mjr1.` を付ける［案］。deflate は画面に `CompressionStream`（今のブラウザにある）、Node に `zlib`
- 長さの目安（未実測、［推測］）：何も変えない時 30 字ほど、10 項目変えて 150〜250 字、段 2 の牌の設定が入ると数百〜千字
- 壊れた文字列を取り込んだ時：何も変えずに、知らせの窓に理由を 1 つ出す（「文字列の頭が違います」「読めません（途中で切れているかもしれません）」「この版のルール（tenhou-sanma-v9）はありません」「次の項目の値が正しくありません：…」〔validate の言葉〕）。PLAN §5 の CSV と同じく、1 つでも間違いがあれば何も変えない
- 知らないキー（新しい版で足した項目を、古い画面で読んだ）：断る［案］。理由：黙って捨てると別のルールで打つことになる
- **作った形（S1-e、2026-12-28）**：上の案のとおり。中身を作る・確かめるのは mj-wasm（`rules_edit.rs` の `string_json`・`read_string_json`、wasm の `rules_string_json`・`rules_string_read`）、包み（deflate-raw・base64url・`mjr1.`）は `web/packages/engine/src/rules-string.ts`（`CompressionStream`。ブラウザと Node の両方にあるので、友人戦のサーバーも同じものを使える）。版の名前は表の `order` の順に、基本の `preset` と同じものを探す（今は凍結の版 1 つずつ。基本のプリセットを次の版にした時は、前の版の名前も読めるようにする〔その時に決める〕）。読んだ `edits` もプリセットと同じ値は落とす。知らない欄（`v`・`base`・`edits` のほか）も断る。言葉は §5 の 4 つと「知らない項目です」「知らない欄です」「この形の文字列（版 n）は読めません」。テスト：Rust `crates/mj-wasm/tests/rules_edit_string.rs`（往復・同じ値を落とす・壊れた中身 12 通り）、vitest `web/packages/engine/tests/rules-string.test.ts`（包みの往復・頭・切れた文字列・知らない字）、Playwright `tests/game-rules-edit.spec.ts`。長さ（実測、node 24 の CompressionStream で同じ包み）：何も変えない時 65 字、10 項目変えた時 231 字（table.length・points.starting・points.returning・chips.enabled・chips.values.ippatsu・time.* の 3 つ・calls.kuitan・riichi.min_points）

## 6. 成績のタブと祝儀（PLAN §6・§7）

### 6.1 成績のタブ

- 今：`${rules}:${length}`（`hub.ts` 540 行）
- 案：タブの鍵 ＝ 基本の名前 ＋ 「打ち方に効く項目と、祝儀など点数・成績に効く項目」の値の指紋（sha256 の頭）。**持ち時間（`time.*`）と `log_visibility.*` だけは鍵に入れない**（PLAN §6：持ち時間だけの違いは分けない）
  - 祝儀の値は打ち方に効かない（`play = false`）が、成績の祝儀の欄が変わるので、鍵に入れる（Q14 の答え）
- 表記：「4麻①」「4麻②」…（PLAN §6）。番号は部屋の中でそのルールを初めて打った順。基本の短い名前（「3麻」「4麻」）は表で持つ。今のタブの名前（天鳳三麻・1 局戦 など）との移り方：既にあるタブは今の名前のまま、新しいタブから番号［案］
- 成績の行（`stats.jsonl`）に、そのルールの値の全部（`{base, edits}`）を残す。タブを開いた時に、そのルールの違いの一覧を出せるように

### 6.2 祝儀の表示（PLAN §7）

- 祝儀のあるルール（`chips.enabled = true`）だけ、結果の窓・対局の終わりの窓・通算成績に、**祝儀の枚数**を、点数とは別の欄で出す。**点に直した値の欄は出さない**（PLAN 8 版 §7、オーナー 2026-12-28。点数の欄には混ぜない。LOG_FORMAT §4.5 のとおり、牌譜は枚数だけ）。前の版のここの「`chips.values.point_value` × 枚数を出す」は PLAN と違っていたので消した（オーナー 2026-12-30）
- 局の結果の窓：**祝儀の動きがあった局だけ**に祝儀の欄（PLAN §7）。和了者の行に `chips.items` の内訳（一発・赤・裏・役満）、全員の行にその局の移動（`chips.deltas`）。共通の部品（`@mj/render-2d` の結果の窓の `resultChips`）の欄を使う（牌譜の再生と同じ `endChips`）
  - 窓に出す祝儀は、同じ局の `kyoku_end` の卓の `chips`。そのため祝儀のあるルールでは、局の最後の和了・流局の後に `kyoku_end` まで送ってから切る（S1-h A1、オーナー 2026-12-30。GAME_PROTOCOL §5.8 第30版）。局の途中の和了の窓（フィーバーで局が続く和了・同時のロンの 1 人目）には出さず、局の最後の窓に出す。祝儀のないルールは今までどおり
- 対局の終わり：`chips_total`（枚数）。成績の表に「祝儀」の列（祝儀のあるタブだけ。枚数）
- 通算成績：新しい成績の行に席ごとの `chips_total` を残す。前の行は、読む時に、残してある牌譜の `game_end.chips_total` から埋める。牌譜がなければ「—」。前のファイルは書き替えない（S1-h C1、オーナー 2026-12-30）

## 7. RuleBot のテスト（PLAN §3.3）

- 回し方：基本ごとに、変えられる項目の 1 つずつについて、値を全部（真偽値 2・列挙の全部・集合は 1 つずつと空と全部・数は最小・既定・最大）入れ、§2 の直しを当てて validate を通ったルールで、RuleBot だけの対局を回す。確かめ：落ちない・`check_full_log`（validate_full と replay_strict）を通る・同じ種で同じ牌譜
- 数（カタログ全体で数えた上限）：真偽値 71 × 2 ＋ 列挙と集合の値 139 ＋ 数 59 × 3 ＝ **434 のルール**。天鳳の 2 つの基本で数え直した数は下の「数」
- 時間（S1-a で測った。2026-12-28 10:30〜10:47 JST、手元。ほかのセッションの push の検査が動いていて CPU の使用率 100%、空きメモリ 14.9 GB、自分は Idle の優先度・`-j 8`・1 本ずつ。重さで長めに出ている見込み）。RuleBot だけで 1 対局（30 種の平均。対局・全情報版の牌譜を作る・`validate_full` と `replay_strict`）：

  | 基本 | 長さ | 局の数 | release | テストの形（`profile.test`、opt-level 1。push の検査と CI はこちら） |
  |---|---|---|---|---|
  | 天鳳三麻 | 1 局戦 | 1.0 | 26.6 ms | 314.6 ms（いちばん遅い 3010 ms） |
  | 天鳳三麻 | 東風戦 | 5.3 | 333.6 ms | 862.8 ms |
  | 天鳳三麻 | 半荘 | 9.4 | 373.3 ms | 921.0 ms |
  | 天鳳四麻 | 1 局戦 | 1.0 | 48.0 ms | 298.6 ms |
  | 天鳳四麻 | 東風戦 | 5.7 | 233.5 ms | 1570.4 ms |
  | 天鳳四麻 | 半荘 | 10.9 | 436.7 ms | 3797.7 ms |

  測りの道具は手元の仮のテスト（commit していない。`Game` を RuleBot で回し、`mj_log::write::game_log` と `validate_full`・`replay_strict`）
- 置き場所：`crates/mj-wasm/tests/rules_edit_rulebot.rs`（S1-c で作った。RuleBot は `crates/mj-bots`〔フィーバーの持ち物〕を使うだけ）。push の検査では種 1 つ・1 局戦、8 本（`shard_0`〜`shard_7`）に分ける（オーナー 2026-12-28、4 の a）。種を増やす・東風戦・半荘戦は nightly（フィーバーの持ち物。依頼：§11）
- 入れる値（作った形）：窓の「変えられる」項目ごとに、真偽値・組の項目は反対、列挙は出す値の全部、集合は 1 つずつと空と全部、数は最小と最大、秒は 0 と最大、順位ごとの数（ウマ）は和を変えない 2 つの形（逆の順、1 位と最下位を 1000 点ずつ広げる）。今の値と同じものは除く。`Table::edit`（§2 の直しと validate）を通す
- 四麻の萬子・北抜きの組（2026-12-30）：北抜きを入れてから `kita.*` の値を 1 つずつ入れる組（四麻の北抜きなしでは薄く出す項目なので）と、萬子を `terminals_only` にする組（赤 5m は R5 で 0 に直る。2026-12-30 の 2 回目から、先に赤 5m を 0 にしない）。天鳳四麻は 196 の値のうち 189 を受け、天鳳三麻と合わせて 359 局を回す（`cargo test -p mj-wasm --test rules_edit_rulebot -- --nocapture`、2026-12-30 16:43 JST ごろ）。R5 を直すにした後は 196 のうち 190 を受け（1 つの項目だけ萬子を `terminals_only` にする値も、赤 5m が 0 に直って通る）、天鳳三麻の 176 のうち 170 と合わせて 360 局（同じコマンド、2026-12-30 19:15 JST）。北抜きの値（`kita.mode = nukidora` だけを変える 1 つ）は K1 で上限が 8 になり、配信の見本 `web/apps/stream/tests/logs/yonma-kita/` と同じルール（ただし 1 局戦）
- 関係のある組：持ち時間（R21）だけ。0 のままの `time.enabled = true` は断る（R21 の決め）ので、`time.per_action = 5` か `time.reserve = 20` を入れてから入れる 2 つの組を足した。R18 は直しが `edit` の中で当たる。R16 は起きない（§2.1）
- 数（S1-c で数えた。`the_variants_cover_every_editable_item`。山の形を出した後）：天鳳三麻 175 の値のうち 169 を回し、6 を断る。天鳳四麻 173 のうち 168 を回し、5 を断る。合わせて **337 局**。断るのは、三麻の 5m の赤 4、ダブロンの人数 3（三麻）、王牌 0（両方）、北抜きの牌を空（両方、Q7）、持ち時間を 0 のまま入れる（両方）、王牌を残す形で嶺上牌の列 16（両方。薄く出す項目）、四麻の聴牌料の合計 100000（3 で割れない）
- nightly で増やす形（オーナー 2026-12-28 の 1 の d）：環境の変数 `MJ_RULES_EDIT_SEEDS`（牌山の種の数、既定 1）と `MJ_RULES_EDIT_LENGTHS`（`single,tonpuu,hanchan` のように、既定 `single`）。変数がない時は push の検査の形。同じ種で同じ牌譜かは、どの長さでも種 1 つ目で確かめる。手元で `SEEDS=2`・`LENGTHS=single,tonpuu` は 9.56 秒（2026-12-28 20:40 JST ごろ）。nightly に組を足すのはフィーバーへの依頼（オーナーが渡す）
- 山の形の組（R19）：`wall.layout = fixed_rinshan` にしてから、嶺上牌の列 1・16、最後の嶺上の後の海底、カンドラの列の値の全部を入れる組を足した。手元で 3.73 秒（2026-12-28 18:40 JST ごろ、o61 の検査と同時）
- 時間（手元、2026-12-28 18:00 JST ごろ、配信の push の検査と同時、Idle の優先度・`--test-threads 8`）：8 本と数えるテストで 1.67 秒（同じ種で 2 回打って同じ牌譜かも全部で確かめる）。S1-a の 1 局 0.3 秒は重い時の測りで、見積りの約 2 分より大きく短い

## 8. 段 1 の区切り（push の単位）

| 区切り | 中身 | テスト |
|---|---|---|
| S1-a | 出し方の表（§1）とずれのテスト、RuleBot の 1 対局の時間を測る | 表のテスト 6 本 |
| S1-b | mj-wasm：`rules_full`・`rules_edit`（直し方と知らせの中身）・`model_check_rules` | 直し方の表の全部（R2・R16・R18・R20・R21・R22）、validate を通らない形を作らない |
| S1-c | RuleBot の全部の値のテスト（§7） | 337 局（8 本に分ける） |
| S1-d | 1 人の対局：詳細設定の窓（スクロールのまとまり）、長さ・持ち時間の移動、`start.config` の新しい形（GAME_PROTOCOL 第29版の 1 人の対局の分）、AI を RuleBot にする知らせ | Playwright（窓・直した項目の知らせ・AI が外れる・元に戻すと AI が戻せる・フィーバーには入口がない） |
| S1-e | 文字列の書き出し・取り込み（§5） | 往復・壊れた文字列・知らないキー・古い版 |
| S1-f | 友人戦：`set_rules` の新しい形、サーバーの validate、見るだけの画面、空き席にする（§3）、部屋のファイルに残す | サーバーの単体・Playwright（ホストだけが変えられる・全員にすぐ出る） |
| S1-g | 対局中のルールの画面（PLAN §2.4。段 1 では項目の一覧。牌の効果は段 3）。作った：GAME_UI §9.27（2026-12-30） | Playwright |
| S1-h | 成績のタブ（§6.1）と祝儀の表示（§6.2） | サーバーの単体・Playwright・写し |

- S1-d と S1-f は GAME_PROTOCOL を変える（重なる所）。直す前に報告し、ほかのセッションが読む文書なので、ためずに push する
- 写しのテスト（`@game-shot`）は、窓を足す区切りごとに写しを足す

## 9. DECISIONS の案（重なる所。直さずに案だけ）

載せる案。文：

> （2026-12-28：Q4 の答えを入れた文で DECISIONS の D-175 に載せた。下は最初の案の文）
>
> **D-175：対戦のルールの詳細設定（2026-12-28、オーナー）**。対戦では基本のルール（天鳳三麻〔凍結の `tenhou-sanma-v1`〕・天鳳四麻・フィーバー三麻）を選び、天鳳の 2 つは詳細設定で項目を変えられる（フィーバー三麻は持ち時間も含めて変えない）。項目の出し方は 1 つの表のファイルで持ち、`CATALOG` とずれたらテストで落とす。項目どうしの関係は `Rules::validate` にあるもの（エンジンが本当にできないこと）だけで、1 つを変えるとつられて変わる項目を自動で直して知らせる。学習したモデルは、打ち方に効く項目が値で 1 つでも違えば使わない（友人戦は空き席、1 人の対局は RuleBot）。詳細設定の牌譜は学習に使わない。要件は `docs/spec/CUSTOM_RULES_PLAN.md`、作り方は `docs/spec/GAME_RULES_EDIT.md`

- 番号は今の最後（D-174）の次［推測：DECISIONS の中の番号を数えた］

## 10. 問い（オーナーに決めてもらうこと）

オーナーの答え（2026-12-28 10:10 JST ごろ）は、右の欄。

| 番号 | 問い | 案 | 答え |
|---|---|---|---|
| Q1 | 出し方の表の置き場所：`rules/edit/table.toml`（フィーバーの持ち物の下）か、`web/packages/engine/`（対戦） | `rules/edit/`（プリセットと並ぶ）。持ち物を対戦にする | `rules/edit/table.toml`、持ち物は対戦 |
| Q2 | 表は「固定・出さない」を書くか、「変えられる」を書くか | 「変えられる」を書く（書き漏れは出さない側に倒れる） | 「変えられる」を書く |
| Q3 | カタログに項目を足したセッションが、同じコミットで表に 1 行足してよいか（CLAUDE.md・DEV_SETUP の決まり） | よい（D-159・LOG_FORMAT の一覧と同じ形） | よい。DEV_SETUP・CLAUDE.md への書き足しは、直す前に文の案を報告 |
| Q4 | `yaku.extra_yakuman` の値・`riichi.auto_win_after_riichi`・`yakuman.kokushi_ron_on_ankan`（暗槓への国士のロン。今は「出さない」に入れた）は、フィーバー由来か、一般の決まりか（天鳳の基本で出すか） | フィーバーに聞く。分かるまで出さない | `extra_yakuman` は `manzu_honitsu` だけ出す。`kokushi_ron_on_ankan` は出す。`auto_win_after_riichi` は `furiten_riichi` と 1 つの項目「フリテンリーチ禁止」にまとめる（§1.5）。フリテンアガリ禁止は新しいキー（フィーバー、main に入ってから表に） |
| Q5 | 効かない項目（北抜きなしの時の `kita.*`、祝儀なしの時の `chips.values.*`）を隠すか、薄く出すか | 薄く出す（押せない。「北抜きなしでは使いません」） | 薄く出す（押せない。理由を添える） |
| Q6 | `tiles.manzu` を段 1 で固定にするか（段 2 の枚数の設定で表す） | 固定 | 固定 |
| Q7 | 北抜きで `kita.tiles` を空にした時：プリセットに戻すか、北抜きを切るか | 部品が空にさせない（最後の 1 つは外せない） | 最後の 1 つは外せない |
| Q8 | 直し方の表と validate の関係の足し忘れを、どう落とすか（validate の言葉で突き合わせるか、mj-core に関係の番号を足すか） | mj-core に関係の番号（§11 の 2） | mj-core に関係の番号（フィーバー）。入るまでは言葉で突き合わせる |
| Q9 | 友人戦でプリセットを替えた時も、使えないモデルの席を空き席にするか（今は RuleBot） | 空き席にそろえる | 空き席にそろえる |
| Q10 | AI を外した知らせを全員に出すか、ホストだけか | 全員（見るだけの人も席の変化が分かる） | 全員 |
| Q11 | 天鳳四麻で、1 局戦・東風戦を出すか（今は半荘だけ） | 詳細設定では出す（RuleBot だけ） | 出す（RuleBot だけ） |
| Q12 | 1 人の対局の「対局の長さ」の欄を、基本設定の窓に残すか | 残して、詳細設定の `table.length` と同じ値を見せる | 案のとおり |
| Q13 | 設定の窓の「対局」の持ち時間（PC ごと）を残すか | なくす（持ち時間はルールの値。文字列で持ち運ぶ） | なくす |
| Q14 | 成績のタブの鍵に、祝儀の値を入れるか | 入れる | 入れる（`time.*`・`log_visibility.*` は入れない） |
| Q15 | 祝儀の欄を結果の窓に足すのは、共通の部品（`@mj/table-overlay`、配信）への依頼か、対戦の側だけか | 配信に依頼として書く | 配信に依頼（文はオーナーが渡す） |
| Q16 | 1 人の対局の詳細設定を PC に覚えるか（PLAN §6 は「名前を付けて保存する一覧は作らない」） | 最後に使ったものを 1 つだけ覚える（今の相手・長さと同じ） | 最後に使ったものを 1 つだけ覚える |

## 11. 段 2（フィーバー）に頼みたいこと

1. validate の人数の関係（R3：3 人の `standard` 払い、R4：4 人の `terminals_only`、R15：4 人の北抜き）が、エンジンが本当にできないことか、今までの習いかを確かめてほしい（PLAN §3.2）。オーナーより：抜きの処理は人数を見ていない（`rules.rs` 1374・1391 行）ので R15 は思い込みの見込み。validate が直るまでは段 1 は今の validate のとおり
2. ~~`RulesError::Invalid` に、関係ごとの番号（キーの組）を付けてほしい（直し方の表との突き合わせのため。Q8）~~ → フィーバーが作った（e8a610a1、`Violation::id()`）。対戦は `RELATIONS` の `keys` に番号を持ち、テスト `each_violation_id_has_one_handling` で番号ごとに直し方が 1 つかを確かめる。同じ番号の確かめが 2 つ以上あるのは 5 か所（`points.tsumo_payment+table.num_players`・`table.num_players+tiles.manzu`・`tiles.copies`・`tiles.manzu+tiles.red_fives.m`・`wall.layout+wall.rinshan_tiles`）。そろわなかったのは `tiles.manzu+tiles.red_fives.m` だけ（R5 は断る、R7 の「`ones_sevens_fi_ba` に 5m の赤なし」は起きない）で、どちらも断るにそろえた（四麻では萬子は固定なので起きない）。→ 2026-12-30、四麻で萬子を選べるようにした後、オーナーの決めで R5 を直すにし、R7 の同じ番号の行も直すにそろえた（萬子を変えた時に赤 5m を 0 にする直しが両方に効く）。キーが値で替わる 4 つ（`{key} must be <= 4`・赤 7 ＋ 虹 7・`{name} must be <= tiles.copies`・`{name} has a value twice`）は言葉で突き合わせ、どれも詳細設定からは起きない
3. ~~文字列の `base` に使う凍結の版：`tenhou-yonma-v1` のような版の名前の付いた写しを `rules/` に~~ → フィーバーが作った（e8a610a1）。出し方の表の `base.tenhou-yonma` の `preset` を `tenhou-yonma-v1` にした
4. RuleBot の全部の値のテストを nightly で種を増やして回すなら、nightly（`.github/workflows/`）に組を足してほしい
5. 新しいアリス（PLAN §4.4）は、天鳳の山の形（`dead_wall_constant`）と fu_han で通るようにしてほしい（今の validate 1323〜1328 行が求める `fixed_rinshan`・han_linear を外した新しいキー）
6. 段 2 で牌の項目（`tiles.*`・赤 7・虹 7・白ポッチ）が牌の設定の形にまとまる時、出し方の表のキーも変わる。カタログのキーを消す・名前を変えるなら、表のテスト（§1.2）が落ちるので、同じコミットで表を直すか、対戦に知らせてほしい

## 12. PLAN と今のコードの違い（PLAN は直さずに、オーナーへの報告）

1. **PLAN §2.5・§4.4「アリス系は天鳳の基本の上でも設定できる」**：今のアリス（`alice.*`）は validate が `fixed_rinshan` と han_linear を求めるので、天鳳の基本の上では通らない（`rules.rs` 1323〜1328 行）。PLAN §4.4 は山の形（`fixed_rinshan`）だけを書いていて、点数の方式（han_linear）は書いていない。新しいアリスは段 2 の新しいキーなので、段 1 では出さない案（§1.4）
2. **PLAN §2.3「友人戦は空き席」**：今の決まり（GAME_UI §10.2.21 の Q5、GAME_PROTOCOL 287 行）は RuleBot に戻す。PLAN の方が新しいので空き席にする案（§3、Q9）
3. **PLAN §2.1「フィーバー三麻は持ち時間も変えられない」**：今はフィーバーにも PC の持ち時間の設定が効く（GAME_UI §9.16）。動きが変わる（§4.2、Q13）
4. **PLAN §2.2「長さ（1 局戦・東風戦・半荘）」**：東風戦は今の対戦にない（mj-wasm の `Length`・TS の `GameLength` は `single`・`hanchan` だけ）。エンジン（mj-core）は持つので、mj-wasm と TS に足す（対戦の持ち物）
5. PLAN §2.1 の天鳳三麻のプリセット `rules/tenhou-sanma-v1.toml`、§3.1 の `CATALOG` の 176 項目、§7 の LOG_FORMAT 155 行の `ADDED_KEYS`、§2.3 の `Item::play`・GAME_PROTOCOL §6.2 の `model_check`、§4.1 の `web/packages/render-2d/assets/tiles/colors/` は、今のコードと合っていた

## 13. 段 1 の締めの表（2026-12-30、オーナーの頼み 2026-12-30 21:40 の項目 4）

PLAN 8 版（`docs/spec/CUSTOM_RULES_PLAN.md`）の §2・§3・§6・§7・§8 の段 1 の行と、§8 の区切り S1-a〜S1-h。コミットは main のもの（`git log` で見た）。テストは主なものだけ。

### 13.1 PLAN の行

| PLAN | 中身 | コミット | テスト | 残り |
|---|---|---|---|---|
| §2.1 | 基本の 3 つ（天鳳三麻 v1・天鳳四麻・フィーバー三麻）、雀魂三麻は出さない、フィーバー三麻は詳細設定なし・持ち時間もプリセットのまま、古いフィーバーの部屋は読む時に直す | 19ed3eac（表）・911734e2（四麻）・82c71c0f（古いフィーバーの部屋） | `rules_edit_table.rs`（表とカタログ）、game-server `room-store.test.ts` | なし |
| §2.2 | 長さ・持ち時間を詳細設定へ、友人戦は持ち時間が必ず、基本を替えても持ち時間を持ち越す | 76a9a3c9（第29版）・ad142c1e・7db85df2（S1-d）・d3b4b21d（S1-f） | `game.rs` の単体、Playwright `game-rules-edit.spec.ts`・`game-time.spec.ts`・`game-online.spec.ts` | なし |
| §2.3 | 値で比べる、打ち方に効く項目で AI を外す、友人戦は空き席・1 人は RuleBot | 8db44407（`model_check_rules`）・7db85df2・d3b4b21d（`seat_cleared`） | `rules_edit_rules.rs`（モデルは値で比べる）、Playwright（AI が外れる・戻せる） | なし |
| §2.4 | 1 人・友人戦の両方、友人戦はホストだけ・見るだけの窓、対局中のパネル（短い言葉・長い文） | 7db85df2・d3b4b21d・3465ad58（S1-g）・a6e2a5fe（写し）・短い言葉は S1-h と同じ push（下の §13.2） | Playwright `game-rules-panel.spec.ts`、`rules_edit_table.rs` の `the_short_words_fit_the_panel` | 牌の効果の一覧は段 3（GAME_TILES_UI） |
| §2.5 | 天鳳の基本の上のフィーバー由来の項目（アリス系・リーチのみの役満・萬子の混一色・フリテンリーチ禁止・国士の暗槓ロン・山の形） | 19ed3eac・1bb0345e（山の形）・28ba6f19（四麻で萬子の混一色を出さない） | `rules_edit_rulebot.rs`（全部の値で RuleBot） | アリス系は今の `alice.*` が `fixed_rinshan`・han_linear を求める（§12 の 1）。新しいアリスは段 2（CUSTOM_TILES_PLAN T5） |
| §2.6 | フリテンリーチ禁止（2 つのキーを 1 つの項目）・フリテンアガリ禁止（`calls.furiten_tsumo`） | 19ed3eac（組の項目）・a7241e39（キー、フィーバー） | `rules_edit_table.rs`（組の項目）、`rules_edit_rules.rs` | なし |
| §2.7 | 人数の関係（R3 は残す・R4・R15 を外す）、四麻の北抜き | f4b47435（フィーバー）・911734e2・63d1c3f0・1ece1346（K1 の両方の向き・R5/R7） | `rules_edit_rules.rs`、Playwright `game-yonma.spec.ts`、配信・再生 f2a9f142 | なし |
| §3.1 | 出し方の表とずれのテスト | 19ed3eac・f589eee2（shown.toml） | `rules_edit_table.rs` | なし |
| §3.2 | つられて変わる項目を直して知らせる、validate を必ず通る | 8db44407・1ece1346・a4ed4759（向きごとの言葉） | `rules_edit_rules.rs`（`every_repair_says_which_way_it_went` ほか） | なし |
| §3.3 | 出す値の全部で RuleBot が打てる | 6d7d9a90・1bb0345e | `rules_edit_rulebot.rs`（337 局） | 半荘の自己対戦は nightly に頼む案（フィーバーへの頼み、オーナーが渡す） |
| §6 | 文字列（全部の値）・保存の一覧は作らない・部屋のファイル・サーバーの validate・成績のタブ（持ち時間だけは分けない、「4麻①」） | af5466cc（S1-e）・d3b4b21d・タブは S1-h | Rust `rules_edit_rules.rs`（往復）、game-server `rooms-kept.test.ts`、Playwright `game-stats-tabs.spec.ts` | 牌の設定の文字列は段 3 |
| §7 | 牌譜に全部の値、祝儀は枚数だけ（点に直した欄は出さない）・動いた局だけ | 04e7fee1（結果の窓の祝儀の欄、配信）・S1-h（窓に kyoku_end の祝儀・成績の祝儀の列） | Rust `chips_cut.rs`、Playwright `game-chips-window.spec.ts`・`game-stats-tabs.spec.ts` | 新しい色・効果の牌譜の版・再生・配信は段 2・段 3 |
| §8 段 1 | 上の全部 | — | — | 下の §13.2 |

### 13.2 区切り（§8）

| 区切り | コミット | テスト | 残り |
|---|---|---|---|
| S1-a | 19ed3eac | `rules_edit_table.rs` | なし |
| S1-b | 8db44407・4efb231d | `rules_edit_rules.rs` | なし |
| S1-c | 6d7d9a90・1bb0345e | `rules_edit_rulebot.rs`（8 本、337 局） | 半荘の自己対戦（nightly の頼み） |
| S1-d | ad142c1e・7db85df2・b8827c3f・234db1ef・写し d3b59e9a | Playwright `game-rules-edit.spec.ts` ほか | なし |
| S1-e | af5466cc・写し 0406eae9 | Rust の往復、Playwright | なし |
| S1-f | 76a9a3c9（第29版）・d3b4b21d・82c71c0f・写し 7f113981 | game-server の単体、Playwright `game-online.spec.ts` | なし |
| S1-g | 3465ad58・写し a6e2a5fe・短い言葉（S1-h と同じ push） | Playwright `game-rules-panel.spec.ts` | なし |
| S1-h | （この節を足した push。GAME_PROTOCOL 第30版） | Rust `chips_cut.rs`、game-server `rooms-kept.test.ts`、Playwright `game-chips-window.spec.ts`・`game-stats-tabs.spec.ts`、写し（web-snapshots を 2 回撮ってバイトで同じ） | なし |
