# YONMA_PLAN — 天鳳の 4 人麻雀（段位戦 4 人打ち・東南戦）を対戦で打てるようにする計画

状態：計画（フィーバーのセッション、2026-12-26。オーナーの頼み 2026-12-26）。コードは §8 の Y1・Y2 だけ先に始める（質問に関わらない所）。

- 目的：天鳳の段位戦 4 人打ちの東南戦（オーソドックスな形）を、対戦の画面で人が打てるようにする
- 守ること（オーナー 2026-12-26）：
  - 天鳳三麻・雀魂三麻・フィーバー三麻の観測と動きを 1 ビットも変えない。D-147 の A テスト（§7.3）を、どの段でも回す
  - RiichiLab の登録・対局はしない（D-164）。RiichiEnv は手元での打ち比べだけに使う
  - 天鳳の牌譜・天鳳由来のデータは使わない。読むのは天鳳のルールの説明（マニュアル）だけ
  - 他のゲームの絵・音・見た目は真似しない（`docs/spec/ASSETS.md`）
  - 学習が動いているので、テストは Idle の優先度で、触ったファイルの分だけ回す。push は `tools/push.sh` で

## 1. 今あるもの（2026-12-26 の main 7bf29940 を読んだ）

### 1.1 エンジン（mj-core。フィーバーの持ち物）
- 人数はルールの値 `table.num_players`（3 か 4）。4 人のときの決まりは `Rules::validate`（`crates/mj-core/src/rules.rs` 1155〜1168 行）：
  - `points.uma` は人数と同じ数で、合計 0
  - 4 人は `points.tsumo_payment = "standard"` だけ（3 人は `standard` 不可）
  - 4 人は `tiles.manzu = "all"` だけ
- 4 人の局の決まりはキーで持っている：チー（`calls.chi`）、喰い替え（`calls.kuikae`。チーの筋も含む `forbidden`）、四家立直（`draws.all_riichi`。`kyoku.rs` 2062 行）、四風連打（`draws.same_wind_discards`。同 2066 行）、三家和了（`draws.all_ron`。`kyoku/outlook.rs` 1409 行で「ロンが 人数 − 1 人」のとき流局）
- 終局の精算（`game.rs` 247 行の `settle`）：返し点・ウマ・オカ（`(returning − starting) × 人数` をトップに）。点の丸めはしない（1000 点単位にしない）
- プリセットの読み込み（`rules.rs` 1679 行〜の `presets`）：4 人はテスト用の `test-yonma` だけ（`by_name` にもある）

### 1.2 ルールのファイル
- `fixtures/rules/test-yonma.toml`：**テスト専用**（`meta.test_only = true`。プリセットではない）。和了・点数に効く項目は majiang-core 1.4.1 の既定の `rule` に合わせた値で、天鳳の 4 人の値ではない（返しなし 25000、包に四槓子、天和はツモ牌、後めくりのカンドラ、形式聴牌 `any` など）
- `fixtures/rules/majiang-yonma-game.toml`：`test-yonma` を majiang-core の対局に合わせる上書き（ENGINE_SURVEY §6.1）

### 1.3 打ち比べの道具（フィーバーの持ち物）
- **majiang-core（四麻）**：`tools/difftest-majiang`。シャンテン数・和了と点数・局進行（L3、`--game-cases`）。ルールは `test-yonma` ＋ `majiang-yonma-game.toml`。RuleBot（と探索用ボット）の半荘を majiang-core の牌譜に写し、`Majiang.Dev.Game` で再生して、局ごとの進行・カンドラ・結果・終局を比べる（ENGINE_SURVEY §6.1、220〜239 行）。majiang-core とルールが違う項目は同節の表（224〜235 行）
- **RiichiEnv**：`tools/difftest-riichienv` は**三麻だけ**（`3p-red-single`・`3p-red-half`、`calculate_shanten_3p`・`HandEvaluator3P`、三麻の牌山の並び。ENGINE_SURVEY §6.2）。手元の RiichiEnv 0.4.12（`.venv-riichienv`）は 4 人の形も持つ：`4p-red-single`・`4p-red-half` で始められ、持ち点 25000 × 4・配牌後の山 83 枚だった［実測：2026-12-26、`RiichiEnv(game_mode="4p-red-half", seed=1, rule=GameRule.default_tenhou())`］。半荘の終わり方は `game_modes.py` の `HanchanGameMode`（目標 30000、西場まで、ラス親の和了止めは「トップかつ 30000 以上」）［読解］
- ベンチ：ENGINE_SURVEY §3.3（104 行）で、四麻は `test-yonma` の自己対戦を測っている

### 1.4 学習・観測（学習の持ち物）
- 観測・行動の番号は全ルールの和集合（D-007、ACTION_SPACE）で、4 人・チーの番号もある。観測の検査と速さは `test-yonma` でも測っている（OBSERVATION 50・181 行、指紋 `69529415a774bd09`）
- **学習したモデルはすべて三麻**（天鳳三麻・雀魂三麻・フィーバー三麻）。4 人のモデルはない。mj-wasm の `model.rs` は manifest のルールが `tenhou-sanma` でなければ断る（194 行）

### 1.5 対戦・配信
- **対戦**（mj-wasm・game-server・`web/apps/replay/src/game`）：ルールは `tenhou-sanma` と `fever-sanma` の 2 つだけ（`crates/mj-wasm/src/game.rs` 72〜74 行、`web/apps/game-server/src/messages.ts` 132 行・`room-store.ts` 24 行、`src/game/main.ts` 1276・1682・1906 行、`online.ts` 52 行）。相手の席は RuleBot か三麻のモデル
- **2D の卓**（`@mj/render-2d`）：4 人の配置を持つ（`layout.ts` の `n === 4` の分岐。牌譜再生の四麻の寸法は REPLAY_UI 96・99 行、鳴いた牌の向きは REPLAY_UI §3.5）。配信の画面（STREAM_UI）は三麻の形だけで、四麻はカードが 1 枚入らない（GAME_UI §9.20、STREAM_UI 1023 行）
- **3D の卓**（`@mj/render-3d`）：席は `view.seats.length` で数え、`seatPosOf` を使う（`layout.ts` 155 行）。4 人で描けるかは未実測

## 2. 足りないもの（持ち物ごと）

### 2.1 フィーバー（私）
- F-1 `rules/tenhou-yonma.toml`：天鳳の段位戦 4 人打ちの値のプリセット（§3 の一覧から。答えを待つ所は `meta.provisional` に入れる）。`presets` に `TENHOU_YONMA`・`tenhou_yonma()`・`by_name("tenhou-yonma")` を足し、`presets_are_complete_and_valid` の対象にする
- F-2 エンジンの足りない所：今わかっているのは §3 の「キー」の欄が「要るかも」の行だけ（大明槓の責任払い Q-Y4）。ほかは、天鳳の値の組み合わせ（`ankan_immediate` ＋ `chankan_precedes_pending_kan_dora`、`pao_honba = "pao"`、`tenhou_win_tile = "best"`、`returning = 30000` とオカ など）を 4 人で回すのが初めてなので、打ち比べ（§4）で見つける
- F-3 打ち比べの道具の 4 人の準備：RiichiEnv の 4 人（§4.1）、majiang-core の天鳳の値での組み合わせ（§4.2）
- F-4 文書：RULES_PRESETS に天鳳四麻の節（値と出典）。ENGINE_SURVEY §6 に 4 人の打ち比べの結果 → 2026-12-26 に書いた（RULES_PRESETS「天鳳四麻相当」の節、ENGINE_SURVEY §6.3）
- F-5 RuleBot（mj-bots）：4 人・チーで打てる（majiang-core の L3 で使っている）。打ち方は変えない

### 2.2 対戦
- G-1 mj-wasm：プリセットの名前 `tenhou-yonma` を受け付ける（`game.rs` の `Preset`・`game_rules_for`）。相手の席は RuleBot（§2.4）
- G-2 game-server：部屋の形のルールに `tenhou-yonma`（`messages.ts`・`room-store.ts`・`engine.ts` の組み合わせ）。4 人の部屋（人の席の数・代わりの席）
- G-3 画面：ルールの選択肢、4 席の卓（2D は `render-2d` の 4 人の配置を使う）、チーの選択（GAME_UI 1014 行「チーは 4 人のときだけ出す」）、点数・ウマの結果の画面、統計の区分
- G-4 GAME_UI・GAME_PROTOCOL の 4 人の節

### 2.3 配信
- S-1 牌譜再生：4 人の配置はある。天鳳四麻の牌譜（`tenhou-yonma`）で表示が崩れないかの確かめ（`tableKind(rules)`、REPLAY_UI 331 行）
- S-2 配信の画面：四麻の形を作るか（GAME_UI §9.20）。4 人のモデルがない間は、配信で 4 人を流す材料が RuleBot だけになる（Q-Y11）
- S-3 3D の卓の 4 席（対戦が 3D を使うなら。持ち物は対戦の `render-3d`）

### 2.4 学習（AI の相手）
- L-1 4 人のモデルはない。**当面の相手は RuleBot だけ**になる［推測ではなく、§1.4 の読解から］
- L-2 4 人のモデルを学ぶかは、学習の計算の取り合い（今はフィーバー三麻）なのでオーナーの判断（Q-Y10）。学ぶなら、観測の入力は人数で変わる（`model.rs` の `p.input(num_players)`）ので、三麻のモデルの重みはそのままでは使えない［推測］
- L-3 学習の側で今すぐ要る作業はない（プリセットが 1 つ増えても、学習の抽選・D-147 の値は変わらない。§7.3 で確かめる）

## 3. ルールの項目の一覧（天鳳の段位戦 4 人打ち → キー）

出典の記号：
- **T4**：天鳳マニュアル「ルール / 段位戦4人打ち」（https://tenhou.net/man/#RULE）。`rules/tenhou-sanma.toml` の注に引いた文（2026-11-22 取得）と、2026-12-26 に読んだ本文の要約（下の表の「」は前者の引用、それ以外は要約）
- **TY**：同「役一覧」（https://tenhou.net/man/#YAKU）
- **TJ**：同「雀荘戦」（「段位戦と異なる部分のみ」なので、そこにだけある決まりは段位戦にはないと読む。RULES_PRESETS の原則と同じ）
- **三麻の答え**：天鳳三麻でオーナーが答えた値（RULES_PRESETS・SANMA_RULES_FIX_PLAN）。4 人にも同じ値を使う（Q-Y3、オーナー 2026-12-26）
- 「キー」の欄：**ある**＝今のキーで表せる／**要るかも**＝足すキーが要るかもしれない

### 3.1 対局の形（`table`）
| 項目 | 天鳳 4 人 | キーと値（案） | 出典 | キー |
|---|---|---|---|---|
| 人数 | 4 | `num_players = 4` | T4 | ある |
| 長さ | 東南戦 | `length = "hanchan"` | オーナー 2026-12-26 | ある |
| 延長 | 西入、以降サドンデス | `extension = "sudden_death"`、`extension_last_wind = "west"` | T4「東南戦の西入あり、以降サドンデスルールで終了」「最大局数」（4 人の東南は西場まで） | ある |
| 延長の終わり | 30000 点以上の人が出たら終わり。供託は含めない | `extension_threshold = 30000`、`extension_threshold_counts_kyotaku = false` | T4 | ある |
| 延長中の親の連荘 | 連荘が優先 | `extension_renchan = "continue"` | T4（三麻の I-2 と同じ） | ある |
| 和了り止め・聴牌止め | ラス親トップの自動の和了り止め・聴牌止め | `oorasu_stop = "auto"` | T4「ラス親トップの自動和了り止め、自動聴牌止めあり」 | ある（条件の細部は Q-Y7 で決まり：トップかつ 30000 点以上、西入の後も同じ） |
| 飛び | 0 点未満で終わり、0 点は続ける | `tobi = "below_zero"`、`tobi_single_kyoku = "none"` | T4「点数がマイナスで飛び終了…0点は続行」 | ある |
| 同点 | 東 1 局の風の順 | `tie_break = "seat_order"` | T4 | ある |
| 終局の供託 | トップ取り | `leftover_kyotaku = "top"` | T4 | ある |

### 3.2 点（`points`）
| 項目 | 天鳳 4 人 | キーと値（案） | 出典 | キー |
|---|---|---|---|---|
| 配給原点・返し | 25000 点開始の 30000 点返し | `starting = 25000`、`returning = 30000`（オカ 20000 はトップ） | T4 | ある |
| ウマ | 10-20 | `uma = [20000, 10000, -10000, -20000]` | T4 | ある |
| 終局の丸め | 1000 点単位の丸めをやめた（2022-01-21 の改定） | キーなし（`settle` は丸めない） | T4 の改定の記録 | ある |
| ツモの支払い | ふつう | `tsumo_payment = "standard"` | 4 人（validate） | ある |
| 本場 | ロン 300・ツモ 1 人 100 | `honba_ron = 300`、`honba_tsumo_each = 100` | 段位戦の節に数がない。TJ は東風の雀荘戦だけ 1500 → 段位戦はふつうの 300 と読んだ | ある（Q-Y2 で決まり） |
| 聴牌料 | 場に 3000 | `noten_penalty_total = 3000` | 段位戦の節に数がない | ある（Q-Y2 で決まり） |
| 立直の供託 | 1000 | `riichi_deposit = 1000` | T4 | ある |
| 切り上げ満貫 | なし | `kiriage_mangan = false` | TJ にだけある | ある |
| 数え役満 | 13 翻以上 | `kazoe_yakuman = true` | TY | ある |
| 縛り | 常に 1 翻 | `min_han = 1` | T4「2飜縛りなし/常に1飜縛り」 | ある |
| 連風牌の雀頭 | 4 符 | `double_wind_pair_fu = 4` | T4 | ある |
| 嶺上ツモの符 | 2 符を足す | `rinshan_tsumo_fu = true` | T4 | ある |
| 点の数え方 | 符と翻 | `scoring = "fu_han"` ほか本PJの値（三麻と同じ） | 本PJ | ある |

### 3.3 牌・山（`tiles`・`wall`）
| 項目 | 天鳳 4 人 | キーと値（案） | 出典 | キー |
|---|---|---|---|---|
| 萬子 | 全部 | `manzu = "all"` | 4 人 | ある |
| 赤 | 赤あり：5m・5p・5s 各 1 枚 | `red_fives = { m = 1, p = 1, s = 1 }` | T4「赤ありルールでの枚数：各1枚」 | ある（卓は Q-Y1 で決まり） |
| 王牌 | 14 枚 | `dead_wall = 14`、`layout = "dead_wall_constant"` | 一般の形（三麻のオーナーの答えと同じ形） | ある |
| 嶺上牌 | 4 枚 | `rinshan_max = 4` | 4 人（三麻は 8） | ある |
| 表示牌の枠 | 5 | `dora_indicator_slots = 5` | カンドラあり・四槓散了 | ある |
| 海底の位置 | 嶺上ツモの後の最後の牌は海底にしない | `haitei_on_last_rinshan = false` | TY「海底と嶺上は複合しない」 | ある |

### 3.4 鳴き（`calls`）
| 項目 | 天鳳 4 人 | キーと値（案） | 出典 | キー |
|---|---|---|---|---|
| チー | あり | `chi = true` | 4 人 | ある |
| 喰いタン | 卓で選ぶ（あり・なし） | `kuitan = true`（喰赤の卓） | T4 | ある（Q-Y1 で決まり） |
| 後付け | あり | `atozuke = true` | T4 | ある |
| 喰い替え | なし（2007-11-29 の改定で筋も） | `kuikae = "forbidden"` | T4 | ある |
| 海底牌の鳴き | できない | `haitei_call = false`、`kan_on_haitei = false` | T4 | ある |
| ダブロン・トリロン | ダブロンあり。三家和了は途中流局 | `max_ron = 2`、`draws.all_ron = true` | T4 | ある |
| 積み棒・供託（ダブロン） | 上家取り | `multi_ron_deposit = "upstream"` | T4 | ある |
| 見逃しの振聴 | 同巡内は振聴（槍槓の見逃しも） | キーなし（今の動作）＋`furiten_on_yakuless_pass = true`（三麻の答え） | T4、三麻の答え | ある（Q-Y3 で決まり） |

### 3.5 立直（`riichi`）
| 項目 | 天鳳 4 人 | キーと値（案） | 出典 | キー |
|---|---|---|---|---|
| 宣言の条件 | 1000 点以上で、ツモの番が残る | `min_points = 1000`、`requires_draw = true`（残りが人数以上 ＝ 4 枚以上） | T4「リーチ宣言は得点が1000点以上でツモ巡がある場合に可能」 | ある |
| 振聴立直 | あり | `furiten_riichi = true` | T4 | ある |
| 立直後の暗槓 | 待ちが変わらない時だけ。送り槓は不可 | `ankan_after_riichi = "wait_unchanged"` | T4 | ある |
| 宣言牌での放銃 | 供託は出ない | `no_deposit_on_deal_in = true` | T4 | ある |
| 4 枚使いの単騎の立直 | 三麻は不可（RiichiEnv に合わせた） | `pure_karaten_riichi = false` | 三麻の答え（SANMA_RULES_FIX_PLAN §1 の 5） | ある（Q-Y3 で決まり） |
| 立直後の自動の和了 | なし | `auto_win_after_riichi = false` | 本PJ | ある |

### 3.6 ドラ（`dora`）
| 項目 | 天鳳 4 人 | キーと値（案） | 出典 | キー |
|---|---|---|---|---|
| 一発・裏・カンドラ・カン裏 | あり | `ippatsu`・`ura`・`kan_dora`・`kan_ura = true` | T4・TY | ある |
| カンドラをめくる時 | 暗槓は即、明槓・加槓は後めくり（打牌か続く嶺上の前） | `kan_dora_timing = "ankan_immediate"`、`chankan_precedes_pending_kan_dora = true` | T4、三麻の答え（SANMA_RULES_FIX_PLAN §1 の 3・8） | ある（Q-Y3 で決まり） |
| 一発と槍槓 | 複合する | `ippatsu_on_chankan = true` | TY、三麻の答え（D-090） | ある |
| 北抜き | なし | `kan_dora_on_kita`・`kita_ron_precedes_pending_kan_dora` は使わない（値は三麻と同じを入れる） | — | ある |

### 3.7 流局（`draws`）
| 項目 | 天鳳 4 人 | キーと値（案） | 出典 | キー |
|---|---|---|---|---|
| 途中流局 | 九種九牌・四家立直・三家和了・四槓散了・四風連打。すべて連荘 | `kyushu_kyuhai`・`all_riichi`・`all_ron`・`suukaikan`・`same_wind_discards`・`abortive_renchan = true` | T4 | ある |
| 九種九牌の条件 | 鳴きのない第 1 ツモで、么九牌が 9 種以上 | キーなし（今の動作） | T4 | ある |
| 四槓散了の時の鳴き | 三麻はロンだけを聞く | `suukaikan_ron_only = true` | 三麻の答え（D-095） | ある（Q-Y3 で決まり） |
| 流し満貫 | あり。聴牌料の清算を満貫の清算に代え、連荘は親の聴牌で決める。鳴いていても成立 | `nagashi_mangan = true`、`nagashi_with_own_calls = true` | T4 | ある |
| 流し満貫の本場・供託・払い方 | 三麻は本場なし・供託は場に残す・ツモと同じ払い | `nagashi_pays_honba = false`、`nagashi_takes_kyotaku = false`、`nagashi_payment = "as_tsumo"` | 三麻の答え（D-033 B2・B3） | ある（Q-Y3 で決まり） |
| 連荘 | ノーテン親流れ、聴牌連荘 | `renchan = "tenpai"` | T4 | ある |
| 形式聴牌 | あり。5 枚目を待つ聴牌も（純手牌で 4 枚使っていなければ） | `keishiki_tenpai = "no_pure_karaten"` | T4（三麻の §1 の 7 と同じ文） | ある |
| ノーテン宣言 | なし | `noten_declaration = false` | 三麻の答え | ある |

### 3.8 役・役満（`yaku`・`yakuman`）
| 項目 | 天鳳 4 人 | キーと値（案） | 出典 | キー |
|---|---|---|---|---|
| ない役 | 八連荘・人和・三連刻・一色三順・十三不塔はない | `extra_yakuman = []` ほか三麻と同じ | T4 | ある |
| 役満の複合 | あり | `composite = true` | TY | ある |
| 2 倍の役満 | なし（四暗刻単騎・国士十三面などもシングル） | `double_special = false` | TY | ある |
| 包 | 大三元・大四喜。四槓子はなし。ツモは全額・ロンは折半 | `pao = ["daisangen", "daisuushii"]`、`pao_ron_split = true` | T4 | ある |
| 包の範囲・積み棒 | 三麻は複合役満の全額・積み棒は包の人 | `pao_scope = "full"`、`pao_honba = "pao"`、`pao_tsumo_honba = "tsumo_total"` | T4（積み棒は包の人）、三麻の答え（I-3） | ある（Q-Y3 で決まり） |
| 大明槓の責任払い（嶺上開花） | マニュアルに記載が見当たらない | `calls.daiminkan_rinshan_pao = false`（2026-12-26 に足したキー。あり・なしの両方） | — | Q-Y4 で決まり（なし、§6.1） |
| 暗槓への国士のロン | できない | `kokushi_ron_on_ankan = false` | TY | ある |
| 天和の和了牌 | 三麻は最も高い点になる牌 | `tenhou_win_tile = "best"` | 三麻の答え（I-4） | ある（Q-Y3 で決まり） |
| 七対子 | 25 符 2 翻。字一色の七対子あり | キーなし（今の動作）、`chiitoi_quads = 0` | TY | ある |
| 緑一色 | 發なしでも成立 | キーなし（今の動作を打ち比べで確かめる） | TY | ある |
| 平和ツモ | 20 符 | キーなし（今の動作） | TY | ある |

### 3.9 対戦で使うもの（`time`・`log_visibility`）
| 項目 | 値（案） | 出典 |
|---|---|---|
| 持ち時間 | `time.enabled = false` ほか三麻と同じ（対戦の部屋で上書き） | D-168 |
| 流局の手の公開 | `ryukyoku_reveal = "tenpai_only"`、`ankan = "open"` | 三麻と同じ |

- 北抜き（`kita`）・祝儀（`chips`）・レーキ（`rake`）・アリス・フィーバー・白ポッチは使わない（`kita.mode = "none"`、`chips.enabled = false`、`rake.mode = "none"` ほか。値は `test-yonma` と同じを入れる）

## 4. 確かめ方（打ち比べ）

- どちらの道具も、**違いが出た所は直さずに「どちらが天鳳か」の質問にする**（§6 に足す）。直すのはオーナーの答えの後
- 件数は毎回「比べた／外した／食い違った」を出す（ENGINE_SURVEY §6 の決まり）
- 回すのは手元だけ。学習が動いているので Idle の優先度・件数を絞って回し、回した件数・時間を報告に書く

### 4.1 RiichiEnv（0.4.12、`GameRule.default_tenhou()`）
- 道具 `tools/difftest-riichienv` に 4 人の形を足す（Y2）：
  - harness：`4p-red-single`・`4p-red-half`、4 人の手牌の関数（0.4.12 の `_riichienv.pyi` に `calculate_shanten`・`HandEvaluator`・`Action`・`Observation` がある。三麻は `_3p`・`3P` の付いた名前）
  - Rust の側：4 人の牌山の並び（配牌後は 83 枚 ＋ 親の第 1 ツモ ＝ 84 枚。三麻の 69 枚の表は ENGINE_SURVEY §6.2 の「牌山の作り」、`tools/difftest-riichienv/src/game.rs` 32〜45 行の `our_wall`）を読み解いて、同じ牌山で mj-core を始める。今の `our_wall`・`riichienv_wall` は 69 枚を決め打ちしているので、人数で分ける
  - ルール：`tenhou-yonma` を 1 局戦に上書き（局の層）・そのまま（半荘の層）
- 先に分かっている違いの候補（打ち比べの前に読んだもの。［読解］）：
  - `GameRule.default_tenhou()` の `heavenly_hand_picks_best_win_tile = False`（本PJの案は `best`。三麻でも変換で扱っている）
  - 半荘の終わり方：RiichiEnv の `HanchanGameMode` はラス親の連荘で「トップかつ 30000 以上」で終わる（Q-Y7 と突き合わせる）
- **Y2 の 1 回目（2026-12-26、フィーバー）**：`difftest-riichienv --rule tenhou-yonma` を足した
  - 4 人の牌山の並びを実測した：`4p-red-single` の `env.wall` は 83 枚 ＋ 親の第 1 ツモ、嶺上牌の枠は `T[0..4]`、ドラ表示牌の山は
    `T[4..14]`（`start_kyoku` の `dora_marker` が `T[4]`）、通常のツモは末尾から 70 回。`game.rs` の `layout(n)`（三麻 (69, 8)・4 人 (84, 4)）で
    `our_wall`・`riichienv_wall` を人数で分けた。行き来で元に戻るかの単体テスト `the_wall_round_trips_for_three_and_four_players`（三麻と 4 人）
  - 層：手牌（`calculate_shanten`・`HandEvaluator.get_waits`）・局進行（`4p-red-single`、`tenhou-yonma` を 1 局戦に上書き）・半荘（`4p-red-half`）。
    和了・点数の層（`hora.rs` は三麻の形）と狙った局面（三麻の牌山）はまだ（`--hora-cases` は 0 だけ）
  - 結果（`--cases 2000 --game-cases 200 --hanchan-cases 20`、既定の seed 20261128、2 分 16 秒）：**食い違い 0**。手牌 2000（変換表
    count_aware_13 に当たった 3 件）、待ち 1800、局 200（判断 12305、和了 145・荒牌 50・四風連打 3・九種九牌 2）、半荘 20（8〜16 局、
    和了り止め・聴牌止め 3、西入 0）
  - 三麻（`--rule tenhou`、同じ道具の変えた後）：手牌 2000・和了 1584・局 100・半荘 6・狙った局面 15 で食い違い 0（三麻の動きは変えていない）
  - まだ見ていないもの：西入（20 半荘で 0 回）、大明槓の責任払いの場面（RiichiEnv の払い方は未実測）。件数を増やして回すのは次
- **Y2 の 2 回目（2026-12-26 午後、フィーバー）**：
  - 和了・点数の層を 4 人に：`hora.rs` の手は 34 種類・赤 5m も、北抜きなし、席は 4 つ、4 人だけ手の順子の一部をチーにする（上家から）。
    harness は `players` が 4 なら `HandEvaluator`。まとめに副露の種類の数 `hora_melds` を足した
  - 狙った局面を 4 人に：手牌が 4 つの局面（今は majiang-core と比べている 7 つ）を、局面のファイルは変えずに `tenhou-yonma` のルールで回す
  - 件数を増やした回（`--rule tenhou-yonma --cases 20000 --game-cases 2000 --hanchan-cases 300 --seed 20261226`、16 分）：**食い違い 0**。
    手牌 20000（変換 77）、待ち 18030、局 2000（判断 121779。和了 1460・荒牌 502・九種九牌 29・四風連打 7・四家立直 2）、
    半荘 300（判断 196593、終わりの局 S4 が 234・**西入 12**〔W1〜W4〕・飛び 68・和了り止め・聴牌止め 67）
  - 和了・点数（`--hora-cases 20000`、同じ seed）：比べた 12341・食い違い 0（副露 チー 11524・ポン 4693・大明槓 2058・暗槓 1978。
    変換 1：天和の和了牌 tenhou_win_tile）
  - 狙った局面 7（槍槓・地和・流し満貫・大四喜の包 ロン／ツモ・四開槓・天和）：すべて一致
  - 三麻（`--rule tenhou`、1 回目と同じ引数）：まとめは足した `hora_melds` のほかは 1 回目と同じ（三麻の手の作り方は変えていない）
  - 大明槓 → 嶺上開花の払い方：§6.1 の Q-Y4（RiichiEnv はふつうのツモの払いで、`tenhou-yonma` と一致）

### 4.2 majiang-core（1.4.1）
- 今の局進行の層は `test-yonma` ＋ `majiang-yonma-game.toml`。天鳳の値（`tenhou-yonma`）で回す組み合わせを足す（Y2）：
  - majiang-core の `rule` の上書きで天鳳に寄せられる所は寄せる（返し点 30000、順位点 `['20.0','10.0','-10.0','-20.0']`、延長戦方式 2、赤 各 1 など）
  - 寄せられない所（後めくりのカンドラの位置、天和の和了牌、包の範囲・積み棒、形式聴牌の 4 枚使い など。ENGINE_SURVEY §6.1 の表）は、今と同じく上書きか比較から外し、外した件数を出す
- **Y2（2026-12-26 午後、フィーバー）**：`difftest-majiang --rule tenhou-yonma` を足した
  - ルール：`rules/tenhou-yonma.toml` に `fixtures/rules/majiang-tenhou-yonma-game.toml` を重ねる。上書きは包の範囲と積み棒だけ
    （`pao_scope = "pao_yaku_only"`・`pao_honba = "normal"`。majiang-core は包の役満の分だけを包の人が払い、積み棒はふつう。`lib/hule.js` 629〜648 行）。
    majiang-core の rule には `延長戦方式: 2`・`ダブル役満あり: false` を渡す（和了・点数の層にも `ダブル役満あり: false`）。返し点 30000・
    順位点 20/10/-10/-20・包は大三元と大四喜・形式聴牌・4 枚使いの単騎で立直不可は、天鳳四麻の値のままで majiang-core と同じ
  - 結果（`--cases 200000 --hora-cases 200000 --game-cases 3000 --seed 20261226`、10 分 33 秒）：**食い違い 0**。手牌 200000、
    待ち 100458、和了 185134、半荘 3000（局 32668。和了 23698・荒牌 8544・九種九牌 355・四風連打 163・四家立直 17・四開槓 8・三家和 1、
    **西入の局 175**）、狙った局面 7。珍しい局面：ダブロン 118・槍槓 14・嶺上開花 73・包 1（ロン 1）・天和 1・数え役満 2
  - 天和の和了牌（`best`）・暗槓の即乗り・槍槓と後めくりのカンドラ（`chankan_precedes_pending_kan_dora`）は上書きしていない。違いは出なかった

### 4.3 エンジンの単体のテスト（mj-core。私の持ち物）
- `tenhou-yonma` がそろっていて正しい（`presets_are_complete_and_valid`）
- RuleBot の半荘の自己対戦（数百）が止まらずに終わり、点の合計 ＋ 供託 × `riichi_deposit` ＝ 25000 × 4 が局ごとに保たれる（f14_settle と同じ形）。精算はウマ・オカの合計が 0
- 手で組んだ局（`common/` の台本）：四家立直・三家和了・四風連打・ダブロンの上家取り・包の積み棒・西入とサドンデスの終わり・ラス親の和了り止め

## 5. 対戦・配信・学習への頼みの案（送るのはオーナー）

> 【頼み：対戦（フィーバーから、案）】天鳳の段位戦 4 人打ちの東南戦を対戦で打てるようにする計画です（`docs/research/YONMA_PLAN.md`）。エンジンのプリセット `tenhou-yonma`（`rules/tenhou-yonma.toml`）は、フィーバーが打ち比べを済ませてから「使ってよい」と知らせます。その後に、(1) mj-wasm でプリセットの名前 `tenhou-yonma` を受け付ける（`game.rs` の `Preset`。半荘だけ、1 局戦を置くかは Q-Y9）、(2) game-server の部屋の形に `tenhou-yonma` と 4 人の部屋、(3) 画面のルールの選択・4 席の卓・チーの選択・結果（ウマ・オカ）の表示、(4) 相手の席は RuleBot（4 人のモデルはない）、をお願いします。GAME_UI・GAME_PROTOCOL に 4 人の節を足してください。天鳳三麻・フィーバー三麻の対戦の動きは変えないでください。

> 【頼み：配信（フィーバーから、案）】`tenhou-yonma` の牌譜（RuleBot の半荘）を、牌譜再生の画面で崩れずに見られるかを確かめてください（4 人の配置は `render-2d` にあります。`tableKind(rules)` の扱い）。配信の画面の四麻の形（GAME_UI §9.20）を作るかは、オーナーが決めます（Q-Y11）。牌譜はフィーバーが作って渡します。

> 【頼み：学習（フィーバーから、案。Q-Y10 で「学ぶ」になった時だけ）】4 人のモデルを学ぶ時の計画（観測の入力の人数・ルールの抽選・報酬の区画・相手）をお願いします。今の学習（フィーバー三麻）の後になります。`tenhou-yonma` のプリセットが増えても、天鳳三麻・雀魂三麻・フィーバー三麻の値は変わりません（D-147 の A テストで確かめます）。

## 6. 質問の一覧（オーナーへ）

- **Q-Y1 卓**：段位戦 4 人打ちの「喰赤」（喰いタンあり・赤 5m・5p・5s 各 1）の東南戦でよいですか。案は `kuitan = true`、`red_fives = { m = 1, p = 1, s = 1 }`
- **Q-Y2 本場・聴牌料**：マニュアルの段位戦の節に数が見当たりません。ロン 300・ツモ 1 人 100、聴牌料は場に 3000 でよいですか
- **Q-Y3 三麻で答えた天鳳の値を、4 人にもそのまま使ってよいですか**（どれも天鳳三麻の答えで、4 人の文には書かれていない所）：
  1. 役なしの見逃しも振聴（`furiten_on_yakuless_pass = true`）
  2. 後めくりのカンドラは打牌の直後・応答の前にめくり、その打牌へのロンに乗る（`kan_dora_timing = "ankan_immediate"`）。槍槓はめくる前（`chankan_precedes_pending_kan_dora = true`）
  3. 四槓散了になる打牌は、ロンだけを聞く（`suukaikan_ron_only = true`）
  4. 流し満貫：本場は払わない・供託は場に残す・ツモと同じ払い（親 4000 オール／子 2000・4000）（`nagashi_pays_honba = false`、`nagashi_takes_kyotaku = false`、`nagashi_payment = "as_tsumo"`）
  5. 包：複合役満は全額が責任払い・積み棒は包の人（`pao_scope = "full"`、`pao_honba = "pao"`）
  6. 天和の和了牌は最も高い点になる牌（`tenhou_win_tile = "best"`）
  7. 4 枚使いの単騎待ちだけの形では立直できない（`pure_karaten_riichi = false`）
- **Q-Y4 大明槓の責任払い**：大明槓させた人の、嶺上開花の責任払い（いわゆる大明槓の包）は天鳳の 4 人にありますか。なければ今のままでキーは要りません。あれば、キーを足す（エンジン）
- **Q-Y5 四家立直の時の供託**：4 人目の立直の宣言牌が通って流局した時、4 本の供託は次の局に残る（今のエンジンの動作）でよいですか
- **Q-Y6 三家和了の連荘と本場**：三家和了の流局は連荘し、本場を 1 つ積む（途中流局のすべてと同じ）でよいですか
- **Q-Y7 ラス親の和了り止め・聴牌止め**：南 4 局の親が、和了・聴牌の後に「トップで、かつ 30000 点以上」の時に自動で止まる（30000 点未満のトップは続けて西入の判定へ）、でよいですか。西入の後（サドンデス）の親の連荘は、親が 30000 点以上のトップなら終わる、でよいですか（今のエンジンの延長戦の決まりと IMPLICIT_RULES_AUDIT B10・B11 の形）
- **Q-Y8 名前**：プリセットの名前は `tenhou-yonma`、表示は「天鳳四麻相当（段位戦4人打ち）」でよいですか
- **Q-Y9 対戦の長さ**：対戦は東南戦（半荘）だけですか。三麻と同じく 1 局戦も置きますか
- **Q-Y10 AI の相手**：当面は RuleBot だけでよいですか。4 人のモデルを学ぶかどうか・いつか
- **Q-Y11 配信**：4 人を配信の画面に出しますか（出すなら配信の画面の四麻の形が要る）。牌譜再生で見られれば十分ですか

### 6.1 答え（オーナー 2026-12-26）

- **Q-Y1〜Q-Y3・Q-Y5〜Q-Y8**：計画の案のとおり。Q-Y3 の 7 つ（a〜g）は天鳳三麻と同じ値を使う
  - `rules/tenhou-yonma.toml` の `meta.provisional` の 18 個（本場 2・聴牌料・赤 3・喰いタン・Q-Y3 の 11 個のキー）は**印を外した**（2026-12-26）。
    値は変えていない（下書きの案のまま）。各行の注は「オーナー 2026-12-26（Q-Y…）」に書き替えた
- **Q-Y4 大明槓の責任払い**：**天鳳四麻にはない**（オーナー 2026-12-26、2 回目の答え）。大明槓の後の嶺上開花は、ふつうのツモの払い。
  1 回目の答え（同じ日）では「オーナーも分からない」で開いたままにしていた（天鳳の説明では確かめられなかった）
  - キー `calls.daiminkan_rinshan_pao`（真偽）を足した（あり・なしの両方。カタログ・`ADDED_KEYS`・LOG_FORMAT §4.3 の一覧・牌譜の見本の写し）。
    `true`：大明槓の直後の嶺上牌でツモ和了したら、大明槓させた人がツモの支払いの合計を 1 人で払う（積み棒もその人が、額は
    `yakuman.pao_tsumo_honba`）。その後に暗槓・加槓をしてから引いた嶺上牌の和了はふつうのツモ。役満の包が先。牌譜の `hora.pao` に払った人が入る
  - 今のプリセット（三麻の 5 つ・test-yonma）は `false`（今の動作のまま）。`tenhou-yonma` も `false`。1 回目の答えの後はこの 1 つだけ `meta.provisional` に残していたが、2 回目の答えで外した。**これで天鳳四麻の値に仮の印はない**
  - 額の決め方は 1 つだけ作った（ツモの合計）。責任払いを「ロンと同じ額」とするルールもある［推測、どの団体かは確かめていない］。「ロンと同じ額」の形は今は作らない（オーナー 2026-12-26）。キーとテストは、ほかのルールで使えるように残す
  - カタログでは `play = false`（観測のルールの欄に入れない）。`play = true` にすると `rules_ext` の列が増え、天鳳三麻・雀魂三麻・
    フィーバー三麻の観測が変わるため。4 人のモデルを学ぶ時（Q-Y10）に、学習と一緒に考え直す
  - テスト `crates/mj-core/tests/y1_daiminkan_rinshan_pao.rs`：手で組んだ局（親の 2s に大明槓 → 嶺上開花 1 翻 40 符）で、ありは親が 1500
    （2 本場で 2100）を 1 人で、なしは 700・400・400（2 本場で 900・600・600）。暗槓の後の嶺上開花はキーがあってもふつうの払い。今のプリセットは全部 `false`
  - RiichiEnv 0.4.12 の払い方（実測 2026-12-26、天鳳の答えとしては扱わない）：同じ手で組んだ局（`4p-red-single`、`reset(wall=...)` の 136 枚に
    テストと同じ配牌・親の第 1 ツモ 2s・嶺上牌 9s・ドラ表示牌 N）を、`GameRule.default_tenhou()`・`default_mjsoul()` の両方で回した。
    どちらも大明槓 → 嶺上開花の `hora` の `deltas` は `[-700, 1500, -400, -400]`（ふつうのツモの払い、`pao` なし）で、うちの `tenhou-yonma`（`false`）と一致。
    `GameRule` に責任払いの設定はない（あるのは `yakuman_pao_is_liability_only` だけ）。積み棒のある形は回していない（未実測）
  - 打ち比べの道具がどう扱うか（**天鳳の答えとしては扱わない**）：
    - majiang-core 1.4.1：**なし**。ルールにキーがなく、ツモの和了では払う人を付けない（`lib/game.js` 497 行目 `baojia: rongpai ? model.lunban : null`）。
      包は大三元・大四喜だけ（`lib/hule.js` 460〜474 行目、`役満パオあり`）
    - RiichiEnv 0.4.12：`GameRule` にこのキーはない（`_riichienv.pyi` の欄は包が `yakuman_pao_is_liability_only` だけ）。払い方は**未実測**
      （中身は組み立て済みの拡張なので、Y2 の道具で手で組んだ牌山を打たせて確かめる）
- **Q-Y9〜Q-Y11**（オーナーの決め、2026-12-26）
  - Q-Y9：対戦で出すのは半荘（東南戦）だけ。1 局戦は対戦の画面に出さない。エンジンで `table.length` を選べる形と、
    テスト `tenhou_yonma_single_kyoku_ends_after_one_kyoku` はそのまま残す
  - Q-Y10：当面は RuleBot だけ。4 人のモデルは今は学ばない
  - Q-Y11：当面は牌譜再生で見られれば十分。配信の画面の 4 人の形は作らない
  - 3D の卓（`@mj/render-3d`）の 4 席は後にする。今は 2D の卓だけ（§2.3 の S-3）
- **実装の決まり**（オーナー 2026-12-26）：天鳳の 4 人の決まりは、どれもルールのキーで切り替える。コードの中で「4 人なら」と決め打ちにしない。
  新しいキーはカタログと、今のプリセット（三麻の 5 つ）での値を一緒に決め、三麻の動きが変わらないことをテストで守る
- §5 の頼みの文は、Y2 の打ち比べが通ってからオーナーが送る → オーナーが送った（2026-12-26。対戦：G-1〜G-4、配信：S-1 の牌譜再生の確かめだけ）
- **配信に渡す 4 人の牌譜**（オーナーの頼み 2026-12-26。Y5 の S-1 の確かめ用）：`fixtures/logs/tenhou-yonma/<名前>.mjlog.jsonl`（全情報版、`format_version` "0.6"、LOG_FORMAT の形）
  - `tenhou-yonma` の半荘を、うちのエンジンで決まった牌山の種（`WallSource::Seed`）から打ったもの。天鳳の牌譜・データは使っていない。`wall_salt` はテスト用の固定値
  - RuleBot は役牌のポンしか鳴かない（`mj-bots` の `respond`）ので、チーと大明槓の局は、打ち比べと同じ `MixedBots`（RuleBot と探索用ボットを席ごとに混ぜる。
    牌譜の `players` の名前が `rulebot-<席>`・`explore-<席>`）で作った。RuleBot の打ち方は変えていない

    | ファイル | 種 | 打ち手 | 局 | 場面 |
    |---|---|---|---|---|
    | `rulebot-west-1` | 1 | RuleBot 4 席 | 11 | 西入・加槓 |
    | `rulebot-tobi-3` | 3 | RuleBot 4 席 | 10 | 飛びで終わる・加槓・暗槓 |
    | `rulebot-double-ron-21` | 21 | RuleBot 4 席 | 7 | 飛びで終わる・ダブロン・暗槓 |
    | `rulebot-hanchan-2` | 2 | RuleBot 4 席 | 14 | 南 4 局まで・暗槓 |
    | `mixed-chi-daiminkan-5` | 5 | MixedBots | 9 | チーと大明槓が同じ局にある・暗槓 |
    | `mixed-west-chi-daiminkan-35` | 35 | MixedBots | 13 | 西入・チーと大明槓が同じ局にある・暗槓 |

  - 確かめ（`cargo test -p mj-log --test y5_tenhou_yonma_logs`）：全情報版が `validate_full` を通る、牌譜だけから再生して判断ポイントの数が同じ、
    公開情報版・席視点版に変換できる、ファイルとバイトまで同じ、表の場面が牌譜にある。作り直しは `MJ_UPDATE_YONMA_LOGS=1`、種を探すのは `MJ_FIND_YONMA_LOGS=<数>`

## 7. 守りのテスト（どの段でも）

### 7.1 触ったファイルの分だけ
- mj-core：`cargo test -p mj-core --lib rules::`（プリセット）と、足した 4 人のテスト
- 打ち比べ：件数を絞った手元の実行

### 7.2 優先度
- ビルドもテストも Idle の優先度（`nice -n 19`）。学習のフォルダとそのビルドには触れない

### 7.3 D-147 の A テスト（天鳳三麻・雀魂三麻・フィーバー三麻を 1 ビットも変えない）
- mj-py をフィーバーの作業フォルダの外のビルド先で作り、check.sh と同じく `MJ_CHECK_MJ_PY` で `python/mjrl/tests/test_d147_learning_unchanged.py` を回す
- フィーバー三麻：`crates/mj-core/tests/f14_settle.rs`・`crates/mj-log/tests/f15_fever_log.rs`、サンプルの指紋
- 観測の指紋（OBSERVATION §4 の `obs_bench`）は、天鳳三麻・雀魂三麻・フィーバー三麻で前と同じ
- プリセットを足すだけの段（Y1）では、三麻のルールの値・観測は変わらない［推測］。それをこのテストで確かめる

## 8. 段

| 段 | 中身 | 持ち物 | 質問を待つか |
|---|---|---|---|
| Y0 | この計画 | フィーバー | — |
| Y1 | `rules/tenhou-yonma.toml` の下書き（Q-Y1〜Q-Y3 の値は案のまま `meta.provisional` に入れる）、`presets` に足す、そろっているかのテスト | フィーバー | 待たない（仮の印で進める） |
| Y2 | 打ち比べの道具の 4 人の準備（RiichiEnv の 4 人の形、majiang-core の天鳳の値の組み合わせ）と、最初の実行。違いは §6 に質問として足す | フィーバー | 待たない |
| Y3 | エンジンの直し（答えの後）・Q-Y4 のキー・RULES_PRESETS の節・`provisional` を外す。2026-12-26：`provisional` を外し、Q-Y4 のキーを足した（Q-Y4 は「なし」で印も外した）。残りは RULES_PRESETS の節と、Y2 で見つかった違いの直し | フィーバー | 答えた所から |
| Y4 | 対戦（mj-wasm・game-server・画面） | 対戦 | Y3 の後、頼み（§5） |
| Y5 | 配信（牌譜再生の確かめ、配信の形は Q-Y11）。渡す牌譜はフィーバーが作った（2026-12-26）：`fixtures/logs/tenhou-yonma/` の 6 つ（全情報版。作り方・確かめ方は `crates/mj-log/tests/y5_tenhou_yonma_logs.rs`） | 配信 | Y3 の後 |
| Y6 | AI の相手（RuleBot のまま／4 人のモデル） | 学習 | Q-Y10 |
