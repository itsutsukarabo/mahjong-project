# LOG FORMAT — 牌譜（イベント列）形式 v1.0

状態：**承認済みの方針（D-014・D-017・D-022・D-028・D-066・D-068・D-146）と、オーナーの決定（2026-12-16・2026-12-18、フィーバー）に基づく v0.9**。天鳳三麻・雀魂三麻の牌譜は `"0.6"` のまま（§3.1）。

## 変更履歴
| 版 | 内容 |
|---|---|
| 0.1 | 初版（Phase 0 の案） |
| 0.2 | レビューでの修正：注釈のキーに `seat` を追加し見送りの判断にも付けられるようにした／`hora.hand.tehai` に和了牌を含まないことを明記／`ryukyoku` の全情報版・公開版のフィールドを1つの表に統一（`hidden_hands` を廃止し `hands` に一本化）／`wall_salt` は暗号論的乱数で作りシードから導出しないことを明記／祝儀のフィールド（`kyoku_end.chips`、`game_end.chips_total`）を追加／暗槓の中身と流局時の手牌公開範囲をルール設定 `log_visibility` で変えられるようにした。**追加の変更（Claude Code の提案）**：牌山を `live`＋`rinshan` の2列から `pile` の1列（先頭からツモ・末尾から嶺上）に変えた（§4.2。理由：天鳳三麻の「嶺上牌は8枚」と、嶺上を引くたびにハイテイがずれる処理を、王牌の枚数をルール値にして表すため）。`seed.rng = "manual"`（手で組んだ牌山）を追加 |
| 0.3 | 注釈を「判断ポイント」で定義した（D-022、§6、`docs/spec/DECISION_POINTS.md`）：キーの `event_idx` は判断ポイントの直前のイベント、`decision` の表記を DECISION_POINTS §5 に統一（`hora` → `ron`／`tsumo`、`pon` → `pon:C,C` など）、任意のフィールド `choices` を追加／牌山の1列化を承認（D-017）し、ハイテイの位置を `rules.wall.dead_wall`（王牌の枚数）から導く形にした（`rules.wall.reserve` は廃止）／同時和了の `hora` の並びを「放銃者の下家から順（頭ハネの優先順）」と書き直した（v0.2 の「上家順」は誤り）／ルールの北ロンのキーを `kita.ron_on_kita`・`kita.ron_on_discard` に分けた。**局進行（mj-core）の実装に合わせた追加**：`hora.pao`（包の人）、役満の役は `{id, yakuman}`（倍数）で書く、`hora.hand.melds` に暗槓も含める、`ryukyoku.actor`（九種九牌の宣言者）、`game_end.settlement`（精算）・`game_end.tobi`（飛んだ席） |
| 0.5 | 任意の欄を2つ足した（既存の欄の意味と並びは変えていない。v0.4 の牌譜・注釈もそのまま読める）：注釈の `selection`（行動の選び方 `sample`／`greedy`、§6、D-066）、`hora.limit`（点数の区分 `none`〜`kazoe_yakuman`、エンジンが点数を決めたときの区分、§4、D-068） |
| 0.6 | 任意の欄を1つ足した（既存の欄の意味と並びは変えていない。v0.5 以前の牌譜もそのまま読める。D-146）：`kita`・`ankan`・`kakan` の `tsumogiri`（直前にツモった牌〔嶺上牌を含む〕を使ったか、§4.1 の注）。全情報版・席視点版・公開情報版の全部に載る（§5） |
| 0.7 | **フィーバーのルールの牌譜だけ**（2026-12-16、オーナー。FEVER_RULES_PLAN §16）。書く範囲と読む版の決まり（§3.1）／牌の表記：フィ萬 `Fm`・バ萬 `Bm`、虹 7 `7mn`・`7pn`・`7sn`（§3）／任意の欄：`reach_accepted.fever`、`hora` の `continues`・`drawn`・`alice_mode`・`alice_hits`・`alice_steps`、`ryukyoku.tenpai_bonus`（§4.7）。0.6 の牌譜の欄の意味と並びは変えていない。天鳳三麻・雀魂三麻の牌譜は 1 バイトも変わらない |
| 0.8 | **フィーバーのルールの牌譜だけ**（2026-12-16、オーナー。FEVER_RULES_PLAN §19）。任意の欄を 1 つ足した：`reach.fever`（「フィーバーリーチ」の宣言の印、§4.7）。ほかは 0.7 と同じで、0.7 の牌譜も読める。注釈の任意の欄 `fever_reaches`（§6）も同じ時に足した。天鳳三麻・雀魂三麻の牌譜は `"0.6"` のままで、1 バイトも変わらない |
| 0.9 | **フィーバーのルールの牌譜だけ**（2026-12-18、オーナー。RULES_SOURCE_FEVER §6）。任意の欄を 1 つ足した：`kita.fever`（立直の後の抜きでフィーバーに入る・ダブルに上がる印、§4.7。ルールのキー `fever.promote_on_kita`）。ほかは 0.8 と同じで、0.7・0.8 の牌譜も読める（その頃のルールには `fever.promote_on_kita` などのキーがなく、ない＝前の動きとして打ち直せる）。卓の状態の欄 `hand_open`・`tsumo_hora`（§4.7）も同じ時に足した。天鳳三麻・雀魂三麻の牌譜は `"0.6"` のままで、1 バイトも変わらない |
| 1.0 | **牌の設定の新しい形（`rules.tiles.set` が空でない）の牌譜だけ**（2027-01-01 から新しいアリス `alice.on_*` の牌譜も。祝儀の種類 `alice_hit`、§4.5）（2026-12-31、オーナー。Q-フィーバー-8 の答え、段 2 の T4、CUSTOM_TILES_PLAN §12）。銀 `v`・金 `g` と、どの種類にも付く赤・虹の表記（§3）、`tiles.set`（§4.3）、祝儀の内訳 `tile`・`tile_mul`・`score_digit` と欄 `pai`・`mul`・`score`・`digit`（§4.5）、役 `TileDora`（§4.1 の `hora.yaku`）。今の 8 つのプリセットの牌譜は `"0.6"`・`"0.9"` のままで、1 バイトも変わらない |
| 1.1 | **スピードアップモードの卓（`rules.speed.enabled = true`）の牌譜だけ**（2027-01-02、オーナー。Q-フィーバー-31 の答え・mahjong-plans の SPEEDUP_MODE_DESIGN_FEVER §7）。新しい行 `yokoku`（予告牌を取り置いた時、鳴きの行の直後）と `tsumo.yokoku`（予告牌のツモ）（§4.1・§4.8）。打牌の窓を並べて進めるので、イベントの並びが今の卓と違うことがある（`dahai` → 次の人の `tsumo` → `pon` → `yokoku`）。牌の設定・フィーバーの卓でも、スピードアップモードならこの版。今の 8 つのプリセットの牌譜は今の版のままで、1 バイトも変わらない |
| 0.4 | v0.3 の「局進行の実装に合わせた追加」（`hora.pao`、役満の `{id, yakuman}`、`melds` に暗槓、`ryukyoku.actor`、`game_end.settlement`・`tobi`）をオーナーが承認した（D-028）。**ルールの変更に合わせた追加**：後めくりのカンドラを打牌が通った後にめくるルール（`rules.dora.kan_dora_timing = "ankan_immediate_after_pass"`）での `dora` の位置（§4.1。打牌がロンされたら `dora` は出ない）／天和で和了牌を選ぶルール（`rules.yakuman.tenhou_win_tile = "best"`）では `hora.pai` が直前の `tsumo` の牌と違うことがある／`rules` に足したキー（`yakuman.pao_scope`・`pao_honba`・`pao_tsumo_honba`・`tenhou_win_tile`、`draws.keishiki_tenpai` は真偽値から文字列に） |

---

## 0. 方針
**独自の JSON Lines 形式。イベント名と牌の表記は MJAI に合わせ、MJAI へは変換器で落とす**（D-014）。

## 1. ファイルの単位
- **1ファイル = 1対局**、UTF-8 の JSON Lines（1行1イベント）、改行は LF
- 拡張子 `.mjlog.jsonl`（圧縮時 `.mjlog.jsonl.gz`）
- 大量保存はシャード（1シャード ≤ 10,000 対局かつ ≤ 256 MB を目安）にし、シャードごとに `manifest.json`（game_id の一覧・対局数・イベント数・sha256）を置く。読み込み側は manifest の件数と実際の件数を照合する
- 容量の目安：約 15 KB/局、約 135 KB/半荘（無圧縮）[推測：v0.1 のサンプルと RiichiEnv のイベント数 116.8/局 からの換算]

## 2. 共通フィールド（全イベント必須）
| フィールド | 型 | 内容 |
|---|---|---|
| `game_id` | string | 対局 ID。全体で一意 |
| `kyoku_idx` | int | 対局内の局番号（0 始まり。本場・連荘も別の局として数える）。対局全体のイベント（`game_start`/`game_end`）は **-1** |
| `event_idx` | int | `kyoku_idx` 内の連番（0 始まり、欠番なし）。局は `kyoku_start` が 0。`kyoku_idx=-1` では `game_start`=0、`game_end`=1 |
| `type` | string | イベント種別（§4） |

- `(game_id, kyoku_idx, event_idx)` で全イベントが一意に決まる
- **全情報版・席視点版・公開情報版で、この3つ組の集合と並びは完全に同じ**（§5）

## 3. 表記
- 牌：MJAI と同じ文字列。`1m`〜`9m`、`1p`〜`9p`、`1s`〜`9s`、`E S W N`（東南西北）、`P F C`（白發中）、赤は末尾 `r`（`5mr`, `5pr`, `5sr`）。非公開は `"?"`
  - フィーバーの牌：赤 7 `7mr`・`7pr`・`7sr`、虹 7 `7mn`・`7pn`・`7sn`、白ポッチ `Pp`、フィ萬 `Fm`・バ萬 `Bm`（v0.7）。どの牌も、大文字・小文字を無視しても重ならない。フィ萬・バ萬は `3m`・`5m` とは書かない
  - 行動の表記（注釈の `decision`・`choices`）の牌も同じ：`kita:Fm`・`dahai:7pn` など
  - 牌の設定の新しい形の牌（v1.0、§3.1）：銀は末尾 `v`（`5pv`・`Ev`）、金は末尾 `g`（`5pg`・`Ng`）。赤・虹はどの種類にも付く（`6pr`・`Er`・`5pn`。中の赤 `Cr` は断る：中は元から赤い）。字牌の色は字牌の名前 ＋ 色の文字。白ポッチ `Pp` は今のまま。大文字・小文字を無視しても全部の表記が重ならない（`crates/mj-core/src/tile.rs` のテスト）。この表記が出るのは版 1.0 の牌譜だけ
- 手牌の並び：種類の昇順、同じ種類では赤が先（`mj-core` の `Tile` の順序）
- 席：`actor`/`target`/`seat` は**絶対席番号** `0..num_players-1`（席 0 = 起家）。点数・祝儀の配列は絶対席番号順

### 3.1 版（`game_start.format_version`）
- **書く版**：スピードアップモードの卓（`rules.speed.enabled = true`）の牌譜は `"1.1"`（2027-01-02、Q-フィーバー-31。牌の設定・フィーバーの卓でも 1.1）。ほかは、牌の設定の新しい形（`rules.tiles.set` が空でない）と、新しいアリス（`rules.alice.on_riichi`・`on_closed`・`on_open` のどれかが `none` でない。2027-01-01、段 2 の T5）の牌譜は `"1.0"`（2026-12-31、Q-フィーバー-8。フィーバーのキーを一緒に書いても 1.0）。ほかは、フィーバーのルールの牌譜は `"0.9"`、ほかは `"0.6"`（今の 8 つのプリセットは tiles.set が空なので、今の版のまま）。フィーバーのルールとは、`fever.trigger_sevens > 0` か `fever.trigger_nuki` が空でない（発動の条件がある）、`tiles.manzu = "ones_sevens_fi_ba"`、`tiles.rainbow_sevens` が 1 枚以上、`alice.enabled = true` のどれかに当たるもの（フィ萬・バ萬・虹・アリスだけを使う試しのルールも含む）。決めるのは `mj_log` の 1 か所（`format_version_for`）
- **読む版**：`"0.1"`〜`"0.9"` と `"1.0"`。`"1.0"` なのに新しい形でない牌譜と、新しい形なのに `"1.0"` でない牌譜は、どちらも断る。再生・対戦の画面は、牌譜を mj-wasm（`mj-log`）で読むので、版の読み分けは `mj_log::check_version` の 1 か所（テスト `crates/mj-log/tests/t4_set_log.rs`）。フィーバーのルールの牌譜は `"0.7"`・`"0.8"`・`"0.9"`（0.7 には宣言の印 `reach.fever` がないので、フィーバーになる立直かは `reach_accepted` まで分からない。0.7・0.8 には `kita.fever` がなく、あれば断る）。知らない版の牌譜は、版の番号を書いた文で断る（黙って欄を捨てない）。`mj-log` の検査・再生・変換（redact）・卓の再生が見る。欄のない入力は 0.6 とみなす
- **読む版（スピードアップモード）**：`"1.1"` も読む。`"1.1"` なのにスピードアップモードでない牌譜と、スピードアップモードなのに `"1.1"` でない牌譜は、どちらも断る（`mj_log::check_version`）。行 `yokoku`・`tsumo.yokoku` はスピードアップモードの卓の牌譜にだけあってよい（`validate_full`）
- **ルールと版が合わない牌譜は断る**：フィーバーのルールなのに 0.6 以前と書いてあるもの（0.7 より前に試しで作った牌譜。フィ萬が `3m`、虹 7 が `7mR` だった）は読み替えない。フィーバーのルールでないのに `"0.7"`・`"0.8"`・`"0.9"` と書いてあるものも断る

## 4. イベント

### 4.1 一覧
| type | 主なフィールド |
|---|---|
| `game_start` | `format_version`（`"0.6"`、フィーバーのルールなら `"0.9"`。§3.1）, `visibility`, `engine{name,version,git}`, `rules`（§4.3）, `seed{game_seed, rng}`, `players[{seat,name}]`, `standins`（任意。人の席を代わりの打ち手が打った所があるときだけ、下の注。古い牌譜では `standin`） |
| `kyoku_start` | `bakaze`, `kyoku`(1〜), `honba`, `kyotaku`, `oya`, `scores`, `dora_indicator`, `tehais`（席ごと13枚・整列済み）, `wall`（§4.2）, `wall_salt`, `wall_commit` |
| `tsumo` | `actor`, `pai`, `rinshan`（省略時 false。槓・北抜きの補充）, `yokoku`（v1.1。予告牌を引いた時だけ true、§4.8） |
| `dahai` | `actor`, `pai`, `tsumogiri` |
| `yokoku` | `actor`（予告牌を持つ席）, `pai`（予告牌）, `seen`（その人がもうツモって見ていた牌か）。v1.1、スピードアップモードの卓だけ（§4.8） |
| `reach` / `reach_accepted` | `actor`（accepted は `scores`, `kyotaku` も。フィーバーになる立直の宣言なら reach に `fever`〔v0.8〕、フィーバーに入ったら accepted に `fever`〔v0.7〕、§4.7） |
| `chi` / `pon` / `daiminkan` | `actor`, `target`, `pai`, `consumed` |
| `ankan` | `actor`, `consumed`, `tsumogiri`（v0.6） |
| `kakan` | `actor`, `pai`（加えた牌）, `consumed`（元のポンの3枚）, `tsumogiri`（v0.6） |
| `kita` | `actor`, `pai`, `tsumogiri`（v0.6）, `fever`（任意。立直の後のこの抜きでフィーバーに入る・ダブルに上がるとき〔v0.9〕、§4.7）。`pai` は色の付いた表記（例 `Ng`）もとる。`tiles.set` の卓の版 1.0 だけ（段 2 の T4e） |
| `dora` | `dora_indicator` |
| `hora` | `actor`, `target`（ツモは actor と同じ）, `pai`（和了牌）, `hand{tehai, melds}`, `yaku`（役は `{id, han}`、役満は `{id, yakuman}`＝倍数）, `han`（合計。役満なら 0）, `fu`, `yakuman`（役満の倍数の合計。数え役満は 1）, `limit`（任意。点数の区分、下の注）, `points`（和了者が受け取る手の値。本場・供託を除く）, `ura_indicators`（立直していなければ空）, `alice_flipped`（任意。アリスでめくった牌、下のフィーバーの注）, `alice_mode`・`alice_hits`・`alice_steps`・`drawn`・`continues`（v0.7、§4.7）, `pao`（包の人。あるときだけ）, `deltas`, `scores` |
| `ryukyoku` | §4.4（九種九牌なら宣言者 `actor`。フィーバーに入った局なら `tenpai_bonus`〔v0.7、§4.7〕） |
| `kyoku_end` | `reason`, `rake`（任意。レーキのあるルールの牌譜にだけ、下の注）, `scores`, `kyotaku`, `honba_next`, `renchan`, `chips`（§4.5） |
| `game_end` | `scores`（残った供託の精算後）, `ranks`（1始まり）, `settlement`（持ち点 − 返し点 ＋ ウマ ＋ オカ、点）, `tobi`（飛んだ席、bool[人数]。1局戦は `rules.table.tobi_single_kyoku` で記録だけ）, `chips_total`（§4.5） |

- **`game_start.standins`**（任意、2026-12-16 に追加。オーナーの承認。版は上げない：既存の欄の意味と並びは変えていない）：人の席を、途中で代わりの打ち手が打った所の一覧。対戦の画面が落ちたときの記録から作り直した牌譜（GAME_PROTOCOL §5.5）と、オンライン対戦で席が切れた・続けて時間切れになった牌譜（§5.6）に書く。1 つもなければ欄ごと書かない
  ```json
  "standins": [
    {"seat": 0, "from_decision": 12, "after": [0, 31], "until": [0, 58], "by": "RuleBot", "reason": "timeouts"},
    {"seat": 2, "from_decision": 40, "after": [1, 7], "until": null, "by": "RuleBot", "reason": "disconnected"}
  ]
  ```
  | 欄 | 中身 |
  |---|---|
  | `seat` | 代わりに打たれた席 |
  | `from_decision` | 代わりが最初に打った判断の番号（GAME_PROTOCOL の `update.decision`） |
  | `after` | その判断の直前の最後のイベント `[kyoku_idx, event_idx]` |
  | `until` | 人がまた判断した最初の判断の、直前の最後のイベント。`null` は、その後に人の判断が 1 つもなかった（戻らなかったか、戻ったが打つ番が来る前に終わった） |
  | `by` | 代わりの打ち手（`"RuleBot"`） |
  | `reason` | `disconnected`（切れた）・`timeouts`（続けて時間切れ）・`record_end`（落ちたときの記録がそこで尽きた） |
  - `seat` の `after` より後・`until` までの判断は、その人の手ではない。学習・分析で本物の対局として使うときは除く
  - **並びは `after` の順**（同じなら席の順）。同じ席が何回替わっても 1 回ごとに 1 行で、同じ席の行は重ならない（`until` が `null` の行は、その席の最後の行だけ）。代わりが 1 つも打たないうちに人が戻ったときは書かない
  - **いつ書くか**：全情報版の牌譜は、対局が終わってから 1 度だけ作る（`finished_log`。牌山・塩が入るので、途中では作れない）。`game_start` もその時に作るので、ファイルの 1 行目を後から書き替えることはない。途中で止まった対局は、サーバーが自分のファイルにだけ残す（局の終わりがないので `check_full_log` は通らない。再生の部品では読める。GAME_UI §10.2.20）
  - **席視点版**：対局の途中で送る席視点版の行には入れない（`game_start` は対局の始めに送るので、書けることがまだない。サーバーの送る前の確かめも拒む）。終わった後に全情報版から redact で作る席視点版・公開版には、終局の時点の一覧がそのまま残る（席が替わったことは、卓の全員に知らせてあること）。そのため、対局中に受けた席視点版の `game_start` とは、この欄だけが違いうる
  - **古い牌譜の `standin`**（2026-12-15 の形：`{seat, from_decision, after, by}` の物 1 つ）は、`standins` の 1 行として読む：`[{…standin, "until": null, "reason": "record_end"}]`（この形を書いたのは、記録の作り直しと、初めに切れた 1 席だけを書いた開発中のオンライン対戦。理由は区別していなかった）。新しい牌譜には書かない。両方ある牌譜はない
  - 書くのは mj-wasm の `finished_log_with_standins`（形・順・重なりを確かめ、合わなければ断る）、読むのは `web/packages/engine/src/standins.ts` の `standinsOf`。検査（`validate_full`・`replay_strict`）は `game_start` の知らない欄を拒まないので、`crates/mj-log` は変えていない
- **`hora.limit`**（任意、2026-11-29 に追加。既存の欄の意味と並びは変えていない。古い牌譜もそのまま読める）：エンジンが点数を決めたときの区分をそのまま書く（mj-core の `yaku::base_and_limit`。表示用）

  | 値 | 区分 |
  |---|---|
  | `none` | 満貫に届かない（翻と符から計算した点数） |
  | `mangan` | 満貫：5翻、または 4翻以下で基本点が 2000 以上。切り上げ満貫（`rules.points.kiriage_mangan = true`）なら基本点 1920 以上（4翻30符・3翻60符）も |
  | `haneman` | 跳満：6〜7翻 |
  | `baiman` | 倍満：8〜10翻 |
  | `sanbaiman` | 三倍満：11〜12翻（数え役満なし `rules.points.kazoe_yakuman = false` なら 13翻以上も） |
  | `yakuman` | 役満（倍数は `yakuman`） |
  | `kazoe_yakuman` | 数え役満：13翻以上（`rules.points.kazoe_yakuman = true`） |
- **`kita`・`ankan`・`kakan` の `tsumogiri`（v0.6、D-146）**：この行動に、直前にツモった牌（嶺上牌を含む）を使ったか（真偽値）。打牌の `tsumogiri` と同じ考え方で、他家からも見える動き
  - `ankan`：ツモった牌の種類が槓の種類なら true（4枚目はツモった牌）。`kakan`：加えた牌がツモった牌なら true（その種類の4枚目は1枚しかない）
  - `kita`：抜いた北がツモった北なら true。ポンの後（ツモった牌がない）は false。ツモった牌も北で手牌にも北があるときは、人は選べる（DECISION_POINTS §5 の人の表記）。AI・ボットの `kita` はツモった北（true。D-148）
  - **欄がない（v0.5 以前）ときは「分からない」**。全情報版なら、暗槓・加槓と、決まる北抜きは手牌とツモの並びから後で決められる（`mj_log::tsumogiri::derive`・`fill_missing`）。ツモった牌も北で手牌にも北がある北抜きは決まらない
  - 独自の拡張（RiichiEnv・RiichiLab の MJAI にはない。D-144）。MJAI に送るときは外す（`mj_log::mjai::strip_extensions`）。牌譜の再生（`mj_log::replay::replay`）はこの欄を比べない（`replay_strict` は比べる）
  - **学習の仕組みには入れない**（観測・行動・注釈・報酬・学習のデータ。D-147）
- **`hora.hand.tehai` は和了牌を含まない**（ロンでもツモでも、和了牌は `pai` だけに書く。ツモ和了なら直前の `tsumo` で引いた牌が `pai`。ただし天和で `rules.yakuman.tenhou_win_tile = "best"` なら、手牌14枚のうち点数が最も高くなる牌が `pai`）。`hand.melds` は副露と暗槓（`{type, pai, consumed, target}`。`type` は `chi`/`pon`/`daiminkan`/`kakan`/`ankan`、暗槓は `pai`・`target` なしで `consumed` に4枚）。北抜きは含めない（`kita` イベントで分かる）
- 役の `id` は `crates/mj-core/src/yaku.rs` の `Yaku::id`（例：`riichi`, `menzen_tsumo`, `yakuhai_chun`, `yakuhai_bakaze`, `chiitoitsu`, `daisangen`, `dora`, `aka`, `ura`, `kita`＝抜きドラ）
- **フィーバーのルールの牌譜にだけ出る欄・値**（段 F1-2、2026-12-14。v0.7 で足した欄は §4.7。今の動作と違うときだけ書くので、天鳳三麻・雀魂三麻の牌譜は 1 バイトも変わらない。テスト `golden_games.rs`・`f12_score_log.rs`）
  - `kyoku_end.rake`（int[人数]）：その局に払ったレーキ（`rules.rake.mode` が `none` でないときだけ書く）。`kyoku_end.scores` はレーキを引いた後。
    点数の合計の式は「`scores` の合計 ＋ 供託 × `points.riichi_deposit` ＋ それまでの局の `rake` の合計 ＝ `points.starting` × 人数」（レーキのない牌譜では今の式と同じ）。`hora.deltas`・`ryukyoku.deltas` の合計は今までどおり 0
  - `rules.points.scoring = "han_linear"` の和了：`hora.fu` は 0、`hora.limit` は `none`（役満でない）か `yakuman`。`hora.han` は役とドラの翻の合計（1 翻の昇格〔`points.one_han_promote_to`〕の前の値）、`hora.points` は昇格・役満の翻（`yakuman.han_value`・`suuankou_han`）を使った後の点
  - 新しい役の `id`：`chiitoi_quads`（4 枚使いの七対子の足す翻）、`red_seven`・`rainbow_seven`（ドラ）、`chiitoi_three_quads`・`sevens_doukou`・`daisharin`・`manzu_honitsu`・`riichi_only`（役満）
  - 版 1.0（牌の設定の新しい形の卓、2026-12-31）の役の `id`：`tile_dora`（牌の効果 1 の翻。ドラと同じく役の翻にはならない。CUSTOM_TILES_PLAN の Q12）。効果 4・5 の抜きの翻は今の `kita` のまま（Q30）。`kita` の行の `pai` は、色の付いた表記（§3、例 `Ng`）もとる。行の形・欄は変えない
  - `ryukyoku.reason` の値 `nagashi_yakuman`（`rules.draws.nagashi_value = "yakuman"` の流し。`deltas` は役満のツモと同じ払い。`nagashi_mangan` と同じく聴牌料のやりとりはない）
  - `hora.alice_flipped`（牌の列、段 F1-3）：アリス（`rules.alice.enabled = true`）の立直の和了でめくった牌を、めくった順に。牌の表記は §3（赤 7 `7pr`・虹 7 `7pn`・フィ萬 `Fm`・バ萬 `Bm` など）。めくれる牌がなければ空の列。立直していない和了・アリスのないルールでは書かない。ダブロンはそれぞれの `hora` に（2 人とも同じ位置からめくる）。並びは山（`kyoku_start.wall.pile`）と位置から決まり、再生（`replay_strict`）で確かめる（テスト `f13_alice_log.rs`）。`hora.points`・`deltas` はヒットの点（ロン：ヒット × `points.ron_per_hit`、ツモ：支払う人それぞれヒット × `points.tsumo_each_per_hit`）を含む。ヒット数・判定の種類は §4.7
- **1 局戦（`rules.table.length = "single"`）の本場の欄**（2026-12-14、オーナーの決定 案 H1。フィーバーに限らない）：`kyoku_start.honba` は常に 0。`kyoku_end.honba_next`・`renchan` は次の局がないので使わない（エンジンが「続けるとしたら」の値を書く。形式・値は今までと同じ）
- 「見送り（パス）」はイベントにしない（起きたことだけを記録する）。判断の記録は注釈（§6）に置く
- 大明槓・加槓のカンドラを後めくりにするルールでの `dora` の位置（`rules.dora.kan_dora_timing`）：
  - `ankan_immediate`・`all_delayed`：槓の後の打牌の直後（応答の前）に `dora` を出す（majiang-core と同じ順）
  - `ankan_immediate_after_pass`（天鳳三麻・雀魂三麻）：打牌が通った後に出す。順は `dahai` →（`reach_accepted`）→ `dora` → 次のイベント（`pon`・`chi`・`daiminkan`・`tsumo`・`ryukyoku`）。打牌がロンされたら `dora` は出ず、そのカンドラは数えない
  - どの値でも、槓の後に打牌の前にもう一度槓をしたら、その槓の前に `dora` を出す
- 立直は `reach` → `dahai` → `reach_accepted`。宣言牌でロンされた場合は `reach_accepted` が出ない
- 同時和了は `hora` を複数並べ、放銃者の下家から順（頭ハネの優先順、DECISION_POINTS §6）に並べる
- 形式を変えるときは `format_version` を上げ、この文書を先に更新する（CLAUDE.md 原則2）

### 4.2 牌山（`kyoku_start.wall`、全情報版のみ）
```json
{"pile": [...], "dora_indicators": [...], "ura_indicators": [...]}
```
- `pile`：配牌を除いた山の残り。**通常のツモは先頭から、嶺上ツモ（槓・北抜きの補充）は末尾から**取る
- 王牌は常に `rules.wall.dead_wall` 枚（D-017）。そのうち表示牌の枠が `2 × rules.wall.dora_indicator_slots` 枚で、残りの `reserve = dead_wall − 2 × dora_indicator_slots` 枚が `pile` の末尾にある
- ツモ山の残り（`pile` のまだ引いていない枚数）が `reserve` 枚になったら通常のツモは終わり（ハイテイ）。嶺上を引くと残りが減るので、ハイテイの位置が1枚ずつ手前にずれる（王牌が14枚を保つ）。嶺上ツモの上限は `rules.wall.rinshan_max`
- 天鳳三麻相当：`dead_wall = 14`、枠 5 → `reserve = 4`。`pile` 59 枚のうち通常のツモは最大 55 枚
- `dora_indicators` / `ura_indicators`：表示牌の枠（`rules.wall.dora_indicator_slots` 枚ずつ）。i 番目のカンドラは `dora_indicators[i]`
- 配牌 `tehais` ＋ `pile` ＋表示牌の合計が、ルールの牌の多重集合（`mj-core::wall::tile_multiset`）と一致すること（読み込み時に検証）
- 配り方（何枚ずつ・どこから）に依存しない**正規化した形**。エンジンの配牌手順や RNG を後で変えても古い牌譜を再生できる

#### 4.2.1 嶺上牌を別の列に持つ山（`rules.wall.layout = "fixed_rinshan"`、2026-12-12 に足した任意の欄。段 F1-1b、FEVER_RULES_PLAN §1）
```json
{"pile": [...], "dora_indicators": ["P"], "ura_indicators": ["F"], "rinshan": [...]}
```
- `rinshan`：嶺上牌（`rules.wall.rinshan_tiles` 枚、引く順）。**嶺上ツモ（槓・北抜きの補充）は `rinshan` の先頭から**取り、`pile` は通常のツモだけ（先頭から）。嶺上を引いてもハイテイは動かない
- `pile` は全部が通常のツモ（王牌を残さない）。**k 回目の槓**で、`pile` のまだ外していない末尾の 2 枚（上段 ＝ 先に並ぶ方がカンドラ表示牌、下段 ＝ 末尾の方がカン裏表示牌）をツモ山から外す：
  槓が k 回のとき、カンドラ・カン裏は `pile[len − 2k]`・`pile[len − 2k + 1]`、ハイテイは `pile[len − 1 − 2k]`。外した列の牌は引かない
- その列の上段がもう通常のツモで引かれていたら（通常のツモの残りが 2 枚未満）、`rules.wall.kan_dora_column_drawn` が `no_kan` ならその槓はできず、`kan_without_dora` なら槓はでき、列を外さずカンドラ・カン裏はない
- `dora_indicators`・`ura_indicators` は 1 枚ずつ（局の始まりのドラ表示牌・裏）。`rules.wall.dead_wall`・`dora_indicator_slots` はこの形では山に使わない。`dora` イベントの表示牌は、外した列の上段の順
- 多重集合の検証：配牌 ＋ `pile` ＋ 表示牌 ＋ `rinshan` ＝ ルールの牌の多重集合
- 今の形（`dead_wall_constant`）の牌譜には `rinshan` を書かない（天鳳三麻・雀魂三麻の牌譜は足す前と 1 バイトも同じ。版も 0.6 のまま。§4.3 の足したキーと同じ考え）。`rinshan` のない牌譜は空の列として読む

### 4.3 ルールとシード
- `game_start.rules`：`mj-core::rules::Rules` をそのまま JSON にしたもの（**全項目必須**。プリセット名ではなく値そのものを書く）。キーは `rules/*.toml` と同じ
- **形式 0.6 の後に足したキー**（`mj-core::rules::ADDED_KEYS`、2026-12-07 から：`calls.kan_on_haitei`・`kita.on_haitei`・`kita.discardable`。2026-12-11 から `tiles.red_sevens`・`rainbow_sevens`・`pocchi`、2026-12-12 から `wall.layout`・`wall.rinshan_tiles`・`wall.kan_dora_column_drawn` と `time.enabled`・`time.per_action`・`time.reserve`、2026-12-13 から `kita.tiles`・`kita.replacement_draw`・`kita.ron_on_kita_hands`・`wall.haitei_on_last_rinshan`、2026-12-14 から `tiles.dead`・`tiles.kokushi_only`・`tiles.seven_as_nine`・`yaku.chiitoi_quads`・`yaku.han`・`yaku.extra_yakuman`・`dora.red_seven_han`・`dora.rainbow_seven_han`・`points.scoring`・`points.ron_per_han`・`points.tsumo_each_per_han`・`points.one_han_promote_to`・`yakuman.han_value`・`yakuman.suuankou_han`・`yaku.riichi_only_ron_yakuman`・`rake.mode`・`rake.min`・`rake.unit`・`rake.max`・`draws.nagashi_value`・`alice.enabled`・`alice.mode_pocchi_ippatsu_tsumo`・`alice.mode_ippatsu_tsumo`・`alice.mode_other`・`alice.fall_start`・`alice.hits_on_yakuman`・`points.ron_per_hit`・`points.tsumo_each_per_hit`、2026-12-15 から `fever.trigger_sevens`・`fever.trigger_nuki`・`fever.double_both`・`fever.double_two_sevens`・`fever.double_all_nuki`・`fever.tenpai_bonus_each`・`rake.fever_per_win`・`rake.fever_max`・`fever.double_sangen_as_pocchi`・`pocchi.auto_tsumo_after_riichi`、2026-12-18 から `dora.chankan_precedes_pending_kan_dora`・`dora.kita_ron_precedes_pending_kan_dora`・`draws.kita_after_fourth_kan_aborts`〔D-173。直した天鳳三麻・雀魂三麻はこのうち足す前と違う値のキーを書く。凍結した `tenhou-sanma-v1`・`mjsoul-sanma-v1` は全部足す前の値〕と `riichi.auto_win_after_riichi`・`fever.promote_on_kita`・`fever.auto_kan_kita`、2026-12-19 から `pocchi.win_tile`・`yakuman.suuankou_han_tanki`〔フィーバーのルールだけ足す前と違う値〕、2026-12-20 から `tiles.copies`〔種類ごとの枚数の上書き。牌の表記 → 0〜4 枚、牌の合計は上書きの前と同じ。今のプリセットは使わず、種類ごとの枚数を決め打ちしない守りのテストの試しのルールだけ。空なら書き出さない。カタログと rules_x3 には入れていない。本物のルールで使う時に考え直す（オーナー 2026-12-20）〕、2026-12-26 から `calls.daiminkan_rinshan_pao`〔大明槓の嶺上開花の責任払い。今のプリセットはどれも false〕、2026-12-28 から `calls.furiten_tsumo`〔false はフリテンアガリ禁止。今のプリセットはどれも true〕、2026-12-31 から `tiles.set`〔牌の設定の新しい形の卓の、牌ごとの行の列。行は `{"tile": "5p", "color": "gold", "count": 1, "effects": [[1, 2]]}`（`color` は `plain`・`red`・`silver`・`gold`・`rainbow`・`pocchi`・`fi`・`ba`、`effects` は効果の番号と数の組。番号は `crates/mj-core/src/effect.rs` の表）。足す前の値は空の列で、空なら書かない。空でない牌譜は版 1.0（§3.1）。詳細設定のカタログにはまだない（Q-フィーバー-13）〕。2027-01-01 から新しいアリス `alice.on_riichi`・`alice.on_closed`・`alice.on_open`〔`none`・`tulip`・`alice`。足す前の値は `none`〕と 1 ヒットあたりの祝儀 `alice.hit_chips`〔足す前の値は 1〕。どれかが `none` でない牌譜は版 1.0〔§3.1〕。詳細設定のカタログにはまだない〔Q-フィーバー-21〕）は、足す前の動作の値（`ADDED_KEYS` の表）と同じなら**書かない**。読むときは、ないキーをその値で読む（`Rules` の serde の既定値）。これで、足す前の牌譜も読め、天鳳三麻・雀魂三麻の牌譜は足す前と 1 バイトも同じ（`mj_log::write::rules_json`、テスト `crates/mj-log/tests/f10_added_keys.rs`・`golden_games.rs`）。違う値のキーがある牌譜は、足す前の読み手（`deny_unknown_fields`）では読めない
- **`rules.time`（対戦の持ち時間、D-168）**：区画ごと足したので、3 つのキーが全部既定（`false`・`0.0`・`0.0`）なら `time` の区画も書かない。`per_action`・`reserve` は秒の小数（0.1 刻み。読むときは整数も可、0.1 の倍数でない値・負の値は読まない）。使った時間・残り時間は牌譜に書かない。TS の型は `TimeRules`（`rules.time` を読むときに使う）
- `game_start.seed.rng`：牌山の作り方
  - `"chacha8-v1"`：`game_seed`（u64 を `"0x…"` の16進文字列）と `kyoku_idx` から `mj-core::wall::generate_wall` で生成（定義は `crates/mj-core/src/wall.rs` の冒頭）
  - `"manual"`：手で組んだ牌山（テスト・サンプル・状況再現）。`game_seed` は `null`
- **再生は `wall` だけで完結し、シードを使わない**。シードは対局の作り直しとデュプリケート評価（同じ牌山を席替えして使う）のためのもの
- 同じ `rules` ＋ `wall` ＋行動列 → 同じイベント列（決定論）。合法手の列挙順も仕様で固定する

### 4.4 流局（`ryukyoku`）
全情報版と公開版のフィールドを1つの表で定義する（v0.1 の `hands`／`hidden_hands` の不統一を解消）。

| フィールド | 型 | 全情報版 | 席視点版（seat:N） | 公開情報版 |
|---|---|---|---|---|
| `reason` | string | `exhaustive` / `kyushu_kyuhai` / `suukaikan` / `all_riichi` / `same_wind_discards` / `all_ron` / `nagashi_mangan` / `nagashi_yakuman`（フィーバーのルールだけ、§4.1 の注） | 同じ | 同じ |
| `tenpai` | bool[人数] | 全員分 | 同じ | 同じ |
| `hands` | (string[] \| null)[人数] | **全員の門前手牌** | 公開範囲の席＋自席。他は `null` | 公開範囲の席。他は `null` |
| `deltas` | int[人数] | 聴牌料・流し満貫の点数移動 | 同じ | 同じ |
| `scores` | int[人数] | 流局後の点数 | 同じ | 同じ |

公開範囲は `rules.log_visibility.ryukyoku_reveal`：`tenpai_only`（既定。聴牌者だけ）／`all`／`none`。九種九牌は宣言者の手牌を公開範囲に含める。

### 4.5 祝儀（D-013）
祝儀は点数とは**別の帳簿**。`scores`・`deltas` には混ぜない。RL の報酬にも入れない。

| イベント | フィールド | 内容 |
|---|---|---|
| `kyoku_end` | `chips.deltas` | int[人数]。その局の祝儀の枚数の移動（合計 0）。`rules.chips.enabled = false` のときは全員 0 |
| `kyoku_end` | `chips.items` | `[{seat, kind, count}]`。`kind` は `ippatsu` / `aka` / `ura` / `yakuman`。和了者が受け取った枚数の内訳（`count` は1人あたり）。版 1.0 の牌譜は、牌の効果の内訳も出る（下の表） |
| `game_end` | `chips_total` | int[人数]。対局全体の祝儀の枚数の合計 |

点数への換算（`rules.chips.values.point_value`）は表示側で行い、牌譜には枚数だけを書く。

牌の効果の祝儀の内訳（版 1.0 だけ。2026-12-31、Q-フィーバー-8。計算は足す段 → 掛ける段の順、CUSTOM_TILES_PLAN §5.8）：

| `kind` | 足す欄 | 内容 |
|---|---|---|
| `tile` | `pai` | 効果 2（祝儀の牌）。和了の手の中のその牌 1 枚あたりの数の和。同じ牌は 1 行にまとめる |
| `score_digit` | `score`・`digit` | 効果 8。`score` は数えた和了者の持ち点（和了の点を受け取る前）、`digit` はその数字の一番大きいもの。`count` ＝ `digit` × 効いた牌の数 |
| `tile_mul` | `mul` | 効果 7。足す段の全部の和に `mul`（1 ＋ 効果 7 の数の和）を掛け、**増えた分**を `count` に書く |
| `alice_hit` | なし | 新しいアリス（`alice.on_*`、段 2 の T5。2027-01-01、Q-フィーバー-21 の答え (2)）のヒット。`count` ＝ ヒット × `rules.alice.hit_chips`。足す段に入る（効果 7 は掛かる）。門前祝儀（`aka_when_open = false`）の鳴いた手では付かない。役満でも数える。和了の行の `alice_mode` は今の値（`alice_alice`・`tulip_tulip`）のまま |

- 門前祝儀（`chips.aka_when_open = false`）で鳴いた手の和了は、`yakuman` のほかの内訳（一発・赤・裏・牌の効果）を出さず、掛ける段もない
- 欄 `pai`・`mul`・`score`・`digit` は、その `kind` の時だけ書く。今の内訳（`ippatsu`・`aka`・`ura`・`yakuman`）には付かない（今の牌譜は変わらない）

### 4.6 牌山のコミットと塩（`wall_commit`, `wall_salt`）
- `wall_commit = "sha256:" + hex(sha256(wall_salt ‖ canonical_json({"haipai": tehais, "wall": wall})))`
  - `wall_salt` は16進文字列のまま連結する。`canonical_json` は区切りに空白を入れない（`{"a":1,"b":[2]}`）、キー順は上の順、非 ASCII はエスケープしない
- **`wall_salt` は暗号論的に安全な乱数（OS の CSPRNG）で作った 16 バイトを 32 文字の16進にしたもの。シードから導出しない**
  - 理由：シードはデュプリケート評価や対局の作り直しのために公開・共有することがある。塩をシードから作ると、シードを知る人がコミットから牌山を逆算・照合できてしまい、コミットの意味がなくなる
- 公開情報版にはコミットだけを載せる。対局後に全情報版を公開すれば、牌山が途中で差し替えられていないことを誰でも確かめられる

### 4.7 フィーバーの欄（v0.7。`reach.fever` は v0.8、`kita.fever` は v0.9）
| イベント | 欄 | 型 | いつ書く | 意味 |
|---|---|---|---|---|
| `reach` | `fever` | `{"double": bool}` | フィーバーになる立直（「フィーバーリーチ」）の宣言のとき（v0.8） | `actor` が「フィーバーリーチ」を宣言した。`double` は「ダブルフィーバーリーチ」（ダブル立直ではない）。**フィーバーに入ったという意味ではない**（入ったかは `reach_accepted.fever`）。行は宣言牌の `dahai` の前なので、ほかの席は宣言牌にロンするかを選ぶ前に知る |
| `reach_accepted` | `fever` | `{"double": bool}` | この立直でフィーバーに入ったとき | `actor` がフィーバーに入った。`double` はダブルフィーバー。**立直が成り立った時**に書く（宣言牌でロンされたらフィーバーに入らず、書かない）。前の `reach.fever` と同じ値 |
| `kita` | `fever` | `{"double": bool}` | 立直が成り立った後の抜きで、発動の条件（ダブルの条件）を満たしたとき（v0.9、`rules.fever.promote_on_kita = true`） | フィーバーの人でなければ、この抜きでフィーバーに入る（`double` はダブルフィーバー）。フィーバーの人なら、ダブルに上がる（`double` は必ず true）。**入るのは抜きが通った時**で、抜きがロン（国士無双）されたら入らない（次の行が `hora`）。`reach_accepted.fever` のような発動の行は別にない。立直の後の抜きは選択肢が 1 つで自動なので、判断の行（注釈）はない |
| `hora` | `continues` | bool | `rules.fever` に発動の条件があるルールの和了で必ず | true なら、この和了の後も局が続く（フィーバーの人の和了）。次に来るのは、ツモ和了なら和了した人のツモ切りの `dahai`、ロンなら打った人の次の席の `tsumo`（山が尽きていれば `ryukyoku`。後めくりの `dora` が先に入ることがある）。false なら次は、同時和了のほかの `hora` か `kyoku_end` |
| `hora` | `drawn` | 牌 | `pai` と違う牌を引いてツモ和了したとき | 実際に引いた牌（白ポッチ、ダブルフィーバーの三元牌、牌の設定の卓の効果 6 の牌〔立直の後の自動ツモ。`pai` は黒の牌〕）。`pai` は和了牌として選んだ牌。局が続くときにツモ切りするのは `drawn` の牌。天和で和了牌を選ぶルール（`rules.yakuman.tenhou_win_tile = "best"`）には使わない |
| `hora` | `alice_mode` | string | `alice_flipped` があるとき | 使った判定：`alice_alice`・`tulip_alice`・`tulip_tulip`（`rules.alice.mode_*` の値） |
| `hora` | `alice_hits` | int | 同上 | ヒットの合計 |
| `hora` | `alice_steps` | `[{"hits": int, "fall": bool}]` | 同上 | めくった 1 枚ごとの、足したヒットと、転落カウントが減ったか。`alice_flipped` と同じ順・同じ数。`hits` の合計は `alice_hits` |
| `ryukyoku` | `tenpai_bonus` | int[人数] | フィーバーに入った局の流局で必ず（動きがなければ全員 0） | テンパイ賞の点の動き（合計 0）。**`deltas` に含まれている**ので、足し直さない。動くのはフィーバーの人が 1 回も和了していないときだけ |

- **宣言と発動の行の並び**：通ったとき `reach`（`fever`）→ `dahai` →（後めくりの `dora`）→ `reach_accepted`（`fever`）。ロンされたとき `reach`（`fever`）→ `dahai` → `hora` で、発動の印はどこにも出ない。検査（`validate_full`）は、0.8 の牌譜で 2 つの印が同じことを見る。再生は、宣言の印がエンジンの答えと同じことも見る
- **抜きでの昇格の行の並び**（v0.9）：通ったとき `kita`（`fever`）→（後めくりの `dora`）→ `tsumo`（`rinshan`）。補充のツモから、フィーバーの人の和了は局が続く和了になり、ほかの席はツモ切りだけになる。ロンされたとき `kita`（`fever`）→ `hora`。再生（`replay_strict`）は、`kita.fever` がエンジンの答えと同じことを見る
- 1 局に `hora` が何回も出る。`hora.deltas` の合計は、どの回も和了した人が受け取った供託の分だけ（供託を除けば 0）で、点数の合計の式（§4.1 のレーキの注）は変わらない
- どの欄も任意の欄で、フィーバーのルールでない牌譜には書かない
- **`kyotaku` は供託の棒の本数**。点として読む時は 本数 × `points.riichi_deposit` で読む（フィーバー三麻は 0 点なので、本数があっても点は動かない。オーナー 2026-12-25、FEVER_RULES_PLAN §12.1g）
- **卓の状態の `seats[].fever_reach`**（v0.8 と同じ時、2026-12-16）：牌譜の行ではなく、牌譜から作る卓の状態（`mj_log::view` の `SeatView`。牌譜再生・配信・対戦の画面が読む）の欄。`reach.fever` の行から入り、値は同じ `{"double": bool}`、宣言していなければ `null`。局の終わりまで残り、宣言牌がロンされても残る（そのとき `fever` は `null` のまま）。0.7 の牌譜には宣言の印がないので、`reach_accepted` の行で入る。フィーバーのないルールの卓には欄がない
- **卓の状態の、抜きでの昇格**（v0.9）：`kita.fever` の行で `fever_reach` に同じ値が入る（掛け声の印。ロンされても残る）。席の `fever` とほかの席の `tsumogiri_only` は、次の行が `hora` でなければ次の行の卓から入る。フィーバーの人の `kita.fever` は `fever.double` を true にする
- **卓の状態の `seats[].hand_open`**（v0.9 と同じ時、2026-12-18）：局が続く和了（`hora.continues = true`）の行から局の終わりまで、和了者が true。手（`hand`）はその行で `hora.hand.tehai` の本当の牌になり、その後の自動の暗槓・抜き・ツモ切りの行で変わる（見えない人のツモは `?` の `drawn` のまま）。フィーバーのあるルールの卓には必ずあり（ほかは false）、フィーバーのないルールの卓には欄がない
- **卓の状態の `seats[].river[].tsumo_hora`**（同じ時）：局が続くツモ和了の直後の、和了者のツモ切りの牌（和了牌。白ポッチで和了したら白ポッチ）だけに `true`。ほかの牌には欄がない（フィーバーのないルールの卓は変わらない）。ロンされた牌は今までどおり `ron`
- **通信が切れて戻った時の卓の状態**：対戦のサーバーの `resume`（`web/apps/game-server/src/match.ts`）は、その席の視点の牌譜の行から `mj_log::view::Replay` で卓の状態を作り直す（`crates/mj-wasm/src/game.rs` の `update`）ので、上の欄（`fever_reach`・`fever`・`tsumogiri_only`・`hand_open`・`tsumo_hora`）は途中から入っても同じ値になる。欄を足すときは、牌譜の行から作れる形に限る（画面の側に別の状態を持たない）
- 例：`{"type":"reach","actor":1,"fever":{"double":false}}`、`{"type":"reach_accepted","actor":1,"scores":[0,-1,0],"kyotaku":1,"fever":{"double":false}}`（共通の欄は省略。数字は形の例）

### 4.8 スピードアップモードの行（v1.1、2027-01-02）

スピードアップモード（`rules.speed.enabled = true`。決まりは mahjong-plans の SPEEDUP_MODE_DESIGN_FEVER）の卓だけ。今の卓の牌譜には、どちらの行・欄も出ない。

- **`yokoku`**：打牌への鳴きが通り、次の人 Y の次のツモの牌を予告牌にした時（1 人 1 枚まで）。鳴きの行（`pon`・`chi`・`daiminkan`）の直後に入る。`seen = true` は Y がもうツモっていた牌（その前の Y の `tsumo` の牌。Y の手から外れる。山は動かない）、`seen = false` は山の次の牌（ここで山から 1 枚減る。王牌は残す）。大明槓なら、その後に嶺上の `tsumo` が続く
- **`tsumo.yokoku = true`**：Y の次の通常のツモで予告牌を引いた（山から引かない。`pai` は `yokoku.pai` と同じ）。予告牌を持つ席は、通常のツモで山から引かない。嶺上のツモでは使わない。局が終われば、残った予告牌は使わない
- **海底・河底・局の終わり**：山の残りが 0 で、次にツモる人が予告牌を持っていない時（持っていれば、その人のツモ・打牌は海底・河底でない）
- **並び**：並べて進める打牌では、次の人のツモが鳴き・ロンより先に入ることがある（`dahai` → `tsumo` → `pon` → `yokoku`（`seen: true`）、`dahai` → `tsumo` → `hora`）。いったん受け付けて取り消した鳴きは行にしない
- **再生**（`replay_strict`）：イベントの並びから受け付けの列（`Kyoku::submit`）を作り直して、同じ並びになることを見る。注釈の `event_idx` は、打牌への応答ならその打牌の窓（打牌、後めくりの `dora` があればその `dora`）、先にツモった次の人の手番ならその `tsumo`
- 例：`{"type":"pon","actor":2,"target":0,"pai":"C","consumed":["C","C"]}`、`{"type":"yokoku","actor":1,"pai":"1p","seen":true}`、…、`{"type":"tsumo","actor":1,"pai":"1p","yokoku":true}`（共通の欄は省略）

## 5. 全情報版・席視点版・公開情報版
| 版 | `game_start.visibility` | 用途 |
|---|---|---|
| 全情報版 | `"full"` | 学習・デバッグ・開発者向け再生 |
| 席視点版 | `"seat:N"` | 対戦サーバーから席 N のクライアントへ送る |
| 公開情報版 | `"public"` | 観戦・配信・SNS 共有 |

- 生成は全情報版からの一方向の変換だけ（`mj-log::redact`）。サーバーはクライアントへ送るすべてのイベントをこれに通す（原則4）
- 変換の規則（これ以外のフィールドはそのまま）：

| イベント | フィールド | 席視点版（seat:N） | 公開情報版 |
|---|---|---|---|
| `game_start` | `visibility` | `"seat:N"` | `"public"` |
| `game_start` | `seed.game_seed` | 削除 | 削除 |
| `kyoku_start` | `tehais[i]` | i ≠ N は13個の `"?"` | 全員13個の `"?"` |
| `kyoku_start` | `wall`, `wall_salt` | 削除 | 削除 |
| `tsumo` | `pai` | `actor` ≠ N なら `"?"` | `"?"` |
| `yokoku` | `pai` | `actor` ≠ N なら `"?"` | `"?"` |
| `ankan` | `consumed` | `log_visibility.ankan = "closed"` かつ `actor` ≠ N なら4個の `"?"` | `closed` なら4個の `"?"` |
| `ryukyoku` | `hands` | §4.4 | §4.4 |

- **フィーバーの欄（§4.7）と `alice_flipped`・`kyoku_end.rake` は、どの版でもそのまま**（宣言・発動・和了・テンパイ賞は卓で見えること。`drawn` は和了で公開する牌）。和了の後に局が続くときも、その後の `tsumo.pai` は今までどおり隠す
- `kita`・`ankan`・`kakan` の `tsumogiri`（D-146）は**どの版でもそのまま**（卓で見える動き）。`log_visibility.ankan = "closed"` で `consumed` を隠すときも残す（牌の中身は明かさない）
- 観戦の遅延（何巡遅らせるか）はサーバーの設定で、牌譜形式には入れない（D-014）
- 検証：変換後に (a) 3つ組の集合が同じ、(b) 隠すべき値が残っていない、をテストで確かめる（`crates/mj-log/tests/`）

## 6. 注釈（`*.annot.jsonl`、牌譜とは別ファイル）
AI の判断の記録・行動確率・価値の推定などは牌譜に混ぜず、別ファイルに置く。

- **注釈は「判断ポイント」ごとに1つ**（D-022）。判断ポイント＝エンジンがある席に選択肢（見送りを含む）を2つ以上提示した瞬間。種類の一覧と、キーが一意になる理由は `docs/spec/DECISION_POINTS.md`
- **キー：`(game_id, kyoku_idx, event_idx, seat)`**。`event_idx` は**判断ポイントの直前に起きたイベント**
  - 例：ツモ後の打牌 → その `tsumo`／他家の打牌へのポン・ロン・見送り → その `dahai`／ポン後の打牌 → その `pon`／北抜きへのロン → その `kita`／後めくりのカンドラがある打牌への応答 → その `dahai`（天鳳三麻・雀魂三麻）、`kan_dora_timing = "ankan_immediate"` などでは直後の `dora`
  - 同じ (event_idx, seat) に判断ポイントが2つ生じないことはエンジンの設計で保証する（DECISION_POINTS §3：1場1席1判断、立直などの複合行動、場の解決で必ずイベントが出る）
  - **見送りの判断にも注釈を付けられる**（牌譜には見送りのイベントがないので、注釈だけが記録になる）
- フィールド

| フィールド | 必須 | 内容 |
|---|---|---|
| `game_id`, `kyoku_idx`, `event_idx`, `seat` | 必須 | キー |
| `decision` | 必須 | 選んだ行動。表記は DECISION_POINTS §5（`dahai:W`, `dahai:9s:tsumogiri`, `reach:8p`, `pon:C,C`, `ron`, `tsumo`, `pass` など） |
| `choices` | 任意 | 提示された選択肢の全部（DECISION_POINTS §5 の並び順）。書く場合は2つ以上で、`decision` を含む |
| `model` | 任意 | 判断した打ち手（モデルのチェックポイント名・ボット名） |
| `policy` | 任意 | `[[行動, 確率], ...]`。行動は `choices` と同じ表記 |
| `value` | 任意 | 価値の推定 |
| `selection` | 任意 | 行動の選び方：`"sample"`（方策の確率どおりに抽選）／`"greedy"`（一番確率の高い行動）。省略したときは記録なし（この欄より前の注釈ファイル） |
| `predict` | 任意 | 予測の頭（D-100）の値（§6.1）。モデルの席だけ |
| `fever_reaches` | 任意 | `choices` の立直のうち「フィーバーリーチ」になるもの：`{"reach:9s": {"double": false}}`（1 つもなければ `{}`）。フィーバーのルールの牌譜の注釈にだけ書ける。値は `mj_log::replay::fever_reaches`（宣言の印・発動と同じ関数）。省略は記録なし |

- 欄の追加：`selection` は 2026-11-29、`predict` は 2026-12-05（配信用の牌譜、STREAM_GEN）に足した任意の欄。`predict.candidates`・`predict.reads` は 2026-12-05（D-134）に足した（既存の欄の意味と並びは変えていない。古い注釈ファイルもそのまま読める）。`fever_reaches` は 2026-12-16（オーナー、FEVER_RULES_PLAN §19）。書く側（学習の環境の mj-py・`stream_gen.py`）がフィーバーのルールを扱えるのは F1-5b の後なので、それまでこの欄のある注釈ファイルは作られない

### 6.1 `predict`（D-100・D-134、任意）
判断した席から見た予測。席は「自分から見た並び」（0 = 自分、1 = 下家、2 = 対面（三麻は上家）、… 、人数 = 流局）。牌は種類の表記（`1m`〜`9s`・`E S W N P F C`、赤の区別なし）。点数は点（整数）。確率は小数 4 桁まで。

| 欄 | 内容 |
|---|---|
| `winner` | 選んだ行動の後に和了する人の確率（人数 ＋ 1。最後が流局） |
| `deal_in` | 選んだ行動が打牌なら、その打牌で放銃する確率 |
| `candidates` | 合法手の候補ごとの予測の配列。各要素 `{"action": 行動（choices と同じ表記）, "deal_in": 打牌なら放銃の確率, "winner": [人数 ＋ 1], "delta": [人数]（この局の全員の点数の移動の期待値。聴牌料・立直棒を含む）, "delta_given_winner": [[人数] × 人数]（i 番目の人が和了したと仮定した全員の点数の移動の期待値）}` |
| `reads` | 切る前の読み（他家ごと、自分から見た並びの 1〜人数−1）。各要素 `{"seat_rel": 1.., "shanten": [10]（シャンテン数 + 1 の確率：0 = 和了形、1 = 聴牌、2 = 1 シャンテン …）, "tenpai": 聴牌の確率, "waits": [[牌, 確率] …]（待ちの確率の高い順に上位 5、0.01 以上）, "yaku": [[役, 確率] …]（その人が和了したときの役の確率、上位 5、0.01 以上。役の名前は mj-core の Yaku の snake_case）, "hand": [[牌, 枚数の期待値] …]（手牌の枚数の期待値が 0.05 以上の種類）}` |

- 書き出すかどうかは書き出す側の設定（samples・配信用の牌譜を作るサーバーとも既定は書き出す）。`candidates`・`reads` を書かないときも `winner`・`deal_in` は書く
- **任意の欄 `candidates[].deal_in_by`（2026-12-06、D-151。予測の作りを直したモデル `model.predict_v2` だけ）**：打牌の候補の、他家ごと（自分から見た並びの 1〜人数−1）の「今この牌でその人にロンされる確率」。`deal_in` はこれを 1 − Π(1 − p) で合わせたもの。同じ牌の候補（打牌・立直・手出し・ツモ切り・赤 5）では同じ値。既存の欄の意味は変えていない（古い注釈もそのまま読める）
- **任意の欄 `rank`・`candidates[].rank`（2026-12-10、③。半荘の ③ の実験の配信用の牌譜だけ。1 局戦の牌譜・着順の予測のない実験では書かない）**：
  `rank` は選んだ行動、`candidates[].rank` はその候補を選んだときの、半荘の最後の着順の予測。形は `{"probs": [[1 位, 2 位, …, 人数 位の確率] × 人数], "expected": [人数]}`。
  席は自分から見た並び（0 = 自分、1 = 下家、…）。`probs` は席ごとに合計 1、着順ごとにも合計 1（小数 4 桁）。`expected` は期待の着順（1 始まり、小数 3 桁。`probs` から出した値で、画面で計算しない）。
  作り方（mjrl.rank_forecast）：予測の頭のこの局の終わり方（`winner`）ごとに、局の後の持ち点（`delta_given_winner`、流局は聴牌料の期待値 − 立直棒。流局は親の聴牌・不聴に分ける）から
  エンジン（mj-core の `game::after_kyoku`）で次の局の状態か半荘の終わりを出し、次の局があれば ③ の着順の予測（その対局で使っている版）、終わればエンジンの順位をとり、確率で混ぜる。
  近似：打点の幅・ダブロン・この後の立直は見ない。途中流局は荒牌流局として扱う
- **任意の欄 `value_outlook`・`gap`（と `candidates[]` の同じ欄、2026-12-10、③。`rank` と同じ牌譜だけ）**：
  - `value_outlook`：`{"expected": 局の後の V の見込み, "change": その見込み − 局の始まりの V}`（小数 4 桁）。V は ③ の報酬の値（mjrl.stage3.value：Σ P(着順) × 順位点 ＋ 係数 ×（持ち点の期待値 − 基準点）。
    順位点・係数・基準点はその席の報酬のプリセットを正規化したもの。天鳳の段位のプリセットなら 1 位 ＋1・2 位 0・3 位 −1 くらいの大きさ）。`rank` と同じ場合分けで混ぜる。半荘が終わる場合は本当の報酬と同じ式。
    候補どうしの `change` の差が「その候補を選んだときの着順への寄与の差」
    2026-12-11（オーナーの指示 7）：`value_outlook` に `preset`（その席の報酬のプリセットの id、例 `tenhou-sanma-7dan-tonnan`）・`expected_pt`・`change_pt`
    （そのプリセットの pt、割ってそろえる前の値 ＝ V × 正規化の幅〔REWARD_CONFIG §4。七段なら 135〕、小数 1 桁。例：`change_pt: 12.0` は ＋12pt）を足した。プリセットが見つからない行では書かない
    2026-12-11（オーナーの依頼、配信の帯）：`value_outlook` に全員の分 `seats_expected_pt: [人数]`（自分から見た並び、0 ＝ 自分。その席のその候補の後の想定ポイント、
    その席のプリセットの pt、割ってそろえる前の値、小数 1 桁）と `seats_preset: [人数]`（その席のプリセットの id）を足した。値は `rank.probs[o]`（その席の着順の確率）と
    その席の段位の順位点から（mjrl.stage3.value と同じ式。点数の係数のあるプリセットでは ＋ 係数 ×〔持ち点の期待値 − 基準点〕）。`seats_expected_pt[0]` は `expected_pt` と同じ、
    `seats_preset[0]` は `preset` と同じ。席ごとのプリセットは対局の中で変わらない（行の `reward_preset_ids`、mj-py）。例（南 3 局、西の判断）：
    `"seats_expected_pt": [7.3, 127.7, -135.0], "seats_preset": ["tenhou-sanma-7dan-tonnan", "tenhou-sanma-7dan-tonnan", "tenhou-sanma-7dan-tonnan"]`（西・東・南）。
    2026-12-12（オーナーの決定、D-166 の 4：配信のカードの基準を選んだ候補 1 つにそろえる）：`candidates[].value_outlook` に `vs_chosen_pt`（選んだ手との差、pt、小数 1 桁）を足した。
    ＝ その候補の `expected_pt` − 選んだ行動（`decision`）の `expected_pt`。丸める前の値どうしで引き、最後に丸める（表示の `expected_pt` どうしの差とは 0.1 違うことがある）。
    選んだ行動と同じ候補は `0.0`。正なら、その候補の方が選んだ手より想定ポイントが高い。選んだ行動の `value_outlook`（`expected_pt`）がない行では書かない。
    選んだ行動の欄（`predict.value_outlook`）には書かない。例：`"vs_chosen_pt": -3.4`
    式の確かめ：`python -m mjrl.value_outlook_check --games <配信の牌譜のフォルダ>`
  - `gap`：`[人数 − 1]`、各相手（自分から見た並びの 1〜人数−1）との点差の変化の期待値（点、整数）＝ 自分の点数の移動 − その相手の点数の移動（この局の期待値。`delta` から）。正なら差が開く（自分が得）
- `predict_v2` のモデルでは、`reads.tenpai` はルールの聴牌（D-152：形式聴牌のルール `draws.keishiki_tenpai` に従う）の確率で、`shanten` の 1（聴牌のクラス）と同じ値。立直している他家は 1。`reads.hand` の枚数の合計はその人の門前の枚数
- 本当の値（全情報版の牌譜から分かる他家の手・待ち、その局の結果）と並べて確かめる表示に使う（D-134）
- 読み込み時の検証：キーが一意、対応するイベントが存在する、`seat` が人数の範囲内、`choices` があれば2つ以上で `decision` を含む、`policy` の行動が `choices` に含まれる
- エンジンで牌譜を再生し、注釈の位置が実際の判断ポイントで `choices` がエンジンの選択肢と一致することを確かめる（`mj_log::replay::check_annotations`、mj-py の `validate_annotations`）
  - 応答の判断（鳴き・ロン・見送り）は、判断ポイントの後の `reach_accepted`・`dora` を飛ばした最初のイベントで読む（立直の宣言牌のポン：dahai → reach_accepted → pon）
  - ほかの席のロン・鳴きが先に決まった応答は、その席の選んだ行動が牌譜に残らない（例：ポンを選んだが、ほかの席のロンが優先された）。注釈の `decision` はロン以外の選択肢のどれでもよい（2026-12-05、D-134 の作業で直した。前は約 4〜10% の牌譜の注釈を読み違えていた）

## 7. サンプル（1局分）
- ファイル：`docs/spec/samples/sample_full.jsonl`（全情報版）、`sample_public.jsonl`（公開情報版）、`sample_annot.jsonl`（注釈）、`sample_d173_full.jsonl`・`sample_d173_public.jsonl`（2026-12-18 の三麻のルールの値の直し〔D-173〕の後の値の全情報版・公開情報版。先頭の `rules` だけが違う）
- 生成と検証：`python -I docs/spec/samples/make_sample_log.py`（`--check` で、コミット済みのファイルと一致するかも確かめる。CI で実行）
  - 検証内容：配牌＋牌山＝三麻108枚、ツモが `pile` の先頭・嶺上が末尾と一致、打牌・副露の牌が手牌にある、打牌後の枚数、点数の合計、公開版と3つ組が一致、注釈のキーが存在するイベントを指す
- Rust 側の検証：`cargo test -p mj-log`（`redact(全情報版)` が `sample_public.jsonl` と1行ずつ一致、`wall_commit` の再計算、`rules` が `Rules` として読めること）
- ルール：`rules/tenhou-sanma.toml`（天鳳三麻相当のプリセットそのまま）
- 牌山は手で組んだもの（`seed.rng = "manual"`）
- **フィーバーの見本（v0.9）**：`fever_full.jsonl`（全情報版）・`fever_seat1.jsonl`（席 1 の視点）・`fever_public.jsonl`（公開版）。フィーバー三麻のプリセットの 1 局で、普通の立直とフィーバーリーチの宣言・発動・局が続く和了・引いた牌と違う和了牌（`drawn`）・抜き・アリス・流局（`tenpai_bonus`）が入っている。作り直しと確かめは `crates/mj-log/tests/f15_fever_log.rs` の `fever_samples_are_up_to_date`（`MJ_UPDATE_SAMPLES=1` で作り直す）

流れ：東1局・親=席0。席1が北抜き → 席0が席2の中をポン → 席1が立直 → 席0の白を席2がポンせず見送り（注釈） → 席1のツモ切り 9s を席0がロン（中・ドラ2、3翻30符、親 5800＋供託 1000）。

v0.2 からサンプルの本文はこの文書に貼らず、`docs/spec/samples/` のファイルを正とする（文書とファイルの食い違いを CI で防げないため）。