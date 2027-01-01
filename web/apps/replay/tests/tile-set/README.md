# 見本の牌譜：牌の設定の卓（tiles.set、版 1.0）

REPLAY_TILES_UI §6.2・§8 の R-5 の見本（オーナー 2027-01-01 11:55 の答え 4：配信が作る。mj-log の固定の写しには置かない）。

## tenhou-yonma-set.mjlog.jsonl

- 対局：`online-20270101045340-4c78ac84`（2027-01-01 13:53〜14:05 JST）。`game_seed` `0x7d7886276e2d0a84`（牌譜の `game_start.seed`）。終わり `finished`
- 作った commit：画面・game-server は main の cf25c641、エンジン（牌譜の `engine.git`）は 6619ff70 の WASM
- 中身：1189 行・`format_version` "1.0"・天鳳四麻の半荘（和了 4・流局 5）。出た効果：役 `tile_dora` 1、祝儀の内訳 `tile` 1・`tile_mul` 1・`score_digit` 1（と `ura` 1）
- ルール：基本 `tenhou-yonma`、`edits` は次のとおり（ルールの文字列〔`mjr1.`〕で詳細設定に取り込んだ）
  - `chips.enabled: true`、`tiles.red_fives.m/p/s: 0`（tiles.set の卓では今の赤 5 のキーは既定の値でないと断られる）、`time.enabled: true`・`time.per_action: 3`・`time.reserve: 20`
  - `tiles.set`：34 種の黒の牌（下の色の牌の分を引いた枚数）と、色の牌 7 行

    | 牌 | 色 | 枚数 | 効果 |
    |---|---|---|---|
    | 5m | red | 1 | 1:1（ドラ） |
    | 5p | gold | 1 | 1:1・2:2（ドラ・祝儀 2） |
    | 5s | red | 1 | 1:1・2:1 |
    | 1p | gold | 2 | 8:0（持ち点の数字を足す） |
    | 7s | rainbow | 2 | 7:0（祝儀を掛ける） |
    | N | silver | 1 | 2:1 |
    | E | gold | 1 | 1:2 |

- 打ち方：game-server（`MJ_GS_HOST=127.0.0.1`・`MJ_GS_PORT=8815`、RuleBot だけ、モデルなし）で、ホストが席に座り、ほかの 3 席を RuleBot にして始めた。サーバーは人の席が 1 つもない対局を断る（`human seats: one or more`）ため。ホストの画面はつないだまま何も押さず、席 1（名前「主」）は初めの 3 手が持ち時間切れの自動の手（ツモ切り 2・見送り 1、timing の `timed_out: true`）、その後は時間切れが続いたので代わりの打ち手の RuleBot（牌譜の `standins`、`reason: "timeouts"`）。ほかの 3 席は RuleBot
- 種と卓は毎回くじで決まるので、同じ手順で作り直しても同じ牌譜にはならない。前の回（効果 7・8 の牌が 1 枚ずつの卓）は `score_digit` が出なかったので、この形にした

## tenhou-yonma-kita-set.mjlog.jsonl（抜いた牌の見本）

- 対局：`online-20270101175845-7e49feb4`（2027-01-02 02:58〜03:10 JST）。`game_seed` `0xf1d91a484d8dbd2b`。天鳳四麻の半荘（11 局：和了 8・流局 3）、1182 行・`format_version` "1.0"
- 作った commit：画面・game-server は main の a4339f9b、エンジン（牌譜の `engine.git`）は d55d12ec の WASM（フィーバーの T4e-ii〔北抜き × tiles.set〕の入った形）
- ルール：上の見本と同じ 7 行に、北抜きを足した（`kita.mode: "nukidora"`）。北の 4 枚に効果 4（和了に使える抜き牌）を付けた：黒の北 3 枚 `4:1`、銀の北 1 枚 `2:1・4:1`（祝儀 1 と抜き牌）
  - 三麻にしなかった理由：天鳳三麻は萬子の欄（`tiles.manzu`）が固定で、牌の設定は萬子の欄が今の値（all）でないと断られる（`crates/mj-core/src/rules.rs` の tiles.set の断り、Q-フィーバー-25 の答えの 4）。WASM の `rules_full` で「tiles.manzu must be its plain value with tiles.set」「tiles.manzu cannot be changed in tenhou-sanma (fixed)」を確かめた
  - 文字列で取り込んだので、詳細設定で北抜きを入れた時に付く嶺上ツモの上限の直し（`wall.rinshan_max` 8、K1）は入っていない（4 のまま）
- 出たもの：北抜き 31 回（黒の北 26・銀の北 `Nv` 5）、祝儀の内訳 `tile` 3・`score_digit` 1、役 `tile_dora` 4
- 打ち方：上の見本と同じ（game-server 127.0.0.1:8815、ホストが席に座り何もしない、ほかの 3 席は RuleBot）。1 回目は台本の間違いで北抜きなしの卓になり、2 回目は西入で待ちの上限（15 分）を超えたので、3 回目（上限 38 分）の物
