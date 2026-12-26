# ENGINE SURVEY — 既存 Rust 麻雀エンジンと majiang-core の調査（Q-002）

調査日：2026-11-22　調査者：Claude Code
対象は「読むだけ」。どのコードも本リポジトリの依存には入れていない。

凡例：**[実測]** = コマンドを実行して得た値／**[読解]** = ソースを読んで確認した事実／**[推測]** = 未検証の見立て／**[未実測]**

---

## 1. 調査対象と取得方法

| 対象 | 取得元 | 版（コミット） |
|---|---|---|
| RiichiEnv（riichienv-core / -python / -wasm） | `git clone --depth 1 https://github.com/smly/RiichiEnv` | 0ee1236（2026-10-27）、crate 0.4.11 |
| RiichiEnv Python wheel（ベンチ用） | `pip install riichienv==0.4.11`（隔離 venv） | 0.4.11 |
| Mortal / libriichi | `git clone --depth 1 https://github.com/Equim-chan/Mortal` | 0cff2b5（2025-09-28） |
| riichi-rs（crate `riichi`） | `git clone --depth 1 https://github.com/summivox/riichi-rs` | 6567442（2025-03-01） |
| agari（crate） | docs.rs の README / Cargo.toml のみ | 0.27.0 |
| @kobalab/majiang-core | `git clone --depth 1 https://github.com/kobalab/majiang-core` | 7e96429（2026-04-12）、1.4.1 |

---

## 2. 比較表（Rust エンジン）

| 観点 | RiichiEnv (riichienv-core) | libriichi (Mortal) | riichi-rs (`riichi`) | agari |
|---|---|---|---|---|
| ライセンス | **Apache-2.0** [読解]（タイル画像のみ CC BY-SA 4.0） | **AGPL-3.0-or-later** [読解] | **LGPL-2.1** [読解] | MIT [読解: Cargo.toml] |
| 種別 | 局進行エンジン＋Gym 風環境 | Mortal 用の局進行・特徴量・学習データ処理 | 局進行エンジン（state-action-reaction） | 点数計算・シャンテンのみ（局進行なし） |
| 三麻 | **あり**（`state_3p/` 専用モジュール）[読解] | なし（4麻のみ）[読解: 3p/kita の実装なし] | なし（4麻のみ）[読解] | 点数計算のみ `Rules::sanma()`（チーなし・ツモ損）[読解: README] |
| 北抜き | あり。北抜きへのロン（搶槓風）可、嶺上補充、ドラ表示はめくらない [読解: `state_3p/sanma.rs`] | — | — | 未確認 |
| ツモ損 | **ツモ損あり固定**（北家分を払わない）[読解: `score.rs` `pay_oya + pay_ko*(np-2)`] | — | — | ツモ損 [読解: README] |
| 赤牌 | **固定**：牌ID 16/52/88 のみ赤。三麻では 5m が抜けるので 5p・5s 各1枚 [読解: `hand_evaluator_3p.rs`] | — | — | 未確認 |
| チーなし | あり（三麻ではチー候補を出さない）[読解: `state_3p/legal_actions.rs`] | — | — | あり |
| 配給原点・聴牌料 | **固定**：35000 点、ノーテン罰符 2000 [読解: `state_3p/game_mode.rs`] | — | — | — |
| ルール設定の柔軟性 | **低い**。`GameRule` は 9 項目（役満ダブル系・パオ・三家和・喰い替え等）のみ。三麻固有値（原点・赤枚数・ツモ損方式・本場額・北の扱い）は設定化されていない [読解: `rule.rs`]。README にある `length_of_game_in_rounds` は構造体に存在しない（ドキュメントのずれ）[読解] | 低い | **高い**（ロン人数上限・頭ハネ・ドラ種別・喰い替え・役の追加/禁止など `rules.rs` で設定）[読解] | 中（点数ルールのみ） |
| 「状態・合法手・遷移」だけのコアか | **いいえ**。コア crate に MJAI JSON ログ生成（`state_3p/mod.rs` だけで `mjai`/`serde_json` 参照 104 箇所）、学習用特徴量（`observation*/encode.rs`）、雀魂/MJAI リプレイ解析（`replay/`）、PyO3 属性（`cfg_attr(feature="python")`）が同居 [読解] | いいえ（学習・Python と密結合） | **はい**に近い（engine / elements / decomp を crate 分割）[読解] | 対象外 |
| 4麻・3麻の作り | **別実装の複製**。空白除去 diff で 3麻側の約9割の行が4麻側と同一（例：`state_3p/mod.rs` 2081 行中 ≈1888 行、`yaku_3p.rs` 1103 行中 ≈1055 行）[実測: diff 行数] | — | — | ルール値で切替 |
| PyO3 | あり（`riichienv-python`、wheel 配布済み） | あり | なし | なし |
| WASM | crate はあるが公開 API は **手牌計算のみ**（`calc_waits`, `calc_score`, 牌表記変換）。局進行は WASM に出ていない [読解: `riichienv-wasm/src/lib.rs`] | なし | 未確認 | あり（計算機） |
| 決定論 | 同じシード・同じ行動列なら同じログ [実測: 下記]。ただし①観測 dict の反復順が実行ごとに変わる、②牌山 RNG が `rand::StdRng`（rand は StdRng のアルゴリズムを版間で保証しない）[読解] | ChaCha [読解] | 未確認 | — |
| 開発状況 | 活発（2026-10 にコミット）。PyPI 版に「API は安定版まで変わりうる」と明記 | 2025-09 が最新 | 2025-03 が最新 | — |
| 天鳳との関係 | 天鳳・雀魂の挙動に合わせたプリセット。`tests/data/126_204_0_mjai.jsonl`（出自未確認）を同梱 | 天鳳牌譜での学習が前提の設計 | 天鳳牌譜の DL ツール `tenhou-db`、天鳳の牌山生成の再実装 `tenhou-shuffle` を同梱 | — |
| 性能 | 下記 §3 [実測] | [未実測] | [未実測] | [未実測] |

### 所見（RiichiEnv の読解で気づいた点）
- [読解・未検証] `observation/python.rs` の `encode_kawa_overview` は赤牌を牌ID 20/24/28（= 6m/7m/8m の1枚目）で判定し、`5 + i*9`（= 6m の列）に立てている。他の箇所は 16/52/88（= 5m/5p/5s）を使っており、不整合の疑い。実行による確認はしていない。
- [読解] 4麻・3麻のどちらかで直したバグをもう片方へ手で移植する構造で、「人数はパラメータで持つ」（`02_RL_DESIGN.md`）方針と合わない。
- [読解] 和了判定でフリテン確認のたびに手牌を `clone()` する等、1局あたりの小さなヒープ確保が多い（`Vec<u8>` の手牌、`HashMap` の鳴き候補）。「1局ごとのメモリ確保を最小限に」の要件とはずれる。

---

## 3. 性能の実測（RiichiEnv）

- コマンド：`python -I bench_riichienv.py <game_mode> <局数> 1`（スクリプトは scratchpad、一時ファイル）
- 条件：PyPI wheel `riichienv==0.4.11`、Windows 11、AMD Family 26 Model 68（24 論理コア）、**1 プロセス・1 スレッド**、Python からの逐次ループ、全員ランダム合法手（Python 側で行動を選ぶ）、`skip_mjai_logging=True`
- 局数は seed 0〜19 の 20 半荘で `start_kyoku` を数えた平均から換算

| game_mode | 試行 | 経過秒 | 半荘/秒 | **局/秒** | step/秒 |
|---|---|---|---|---|---|
| 3p-red-single（1局戦） | 3000 局 | 3.225 | — | **930** | 56,407 |
| 3p-red-single（MJAI ログ有効） | 3000 局 | 3.489 | — | 860 | 52,182 |
| 3p-red-half（半荘、平均 9.05 局） | 300 半荘 | 3.009 | 99.7 | **902** | 54,671 |
| 4p-red-half（半荘、平均 11.75 局） | 300 半荘 | 3.678 | 81.6 | **958** | 86,104 |

（MJAI ログ有効の行のみ、行動順を整列する前のスクリプトで測った値。）

- ランダム打ちの局は和了がほぼなく流局まで進むため、1局の手数は実戦より多い側に偏る [推測]
- この値には Python 側のループ・観測オブジェクト生成・行動選択の時間が含まれる。Rust コア単体の値は §3.2
- 参考：ランダム打ち 20 半荘（3p-red-half）の MJAI イベント数 = 21,137、181 局、**116.8 イベント/局** [実測]

### 3.2 Rust コア単体（2026-11-22 追記）[実測]
Python を通さず、riichienv-core を Rust から直接回した。観測（特徴量）は作らず、合法手の列挙
（`_get_legal_actions_internal`）と `step` だけを回す。

- ソース：`docs/research/bench/riichienv-core-bench/`（`src/main.rs`、実行スクリプト `run_bench_wsl.sh`）
- 対象：smly/RiichiEnv 0ee1236（riichienv-core 0.4.11）、`GameRule::default_tenhou()`、`skip_mjai_logging = true`
- 環境：**WSL2 Ubuntu 24.04**（Windows 11 上）、AMD Ryzen 9 9900X（12コア/24スレッド）、rustc 1.98.1、`--release`
  - Windows ネイティブでは計測できなかった（GNU ツールチェインでは getrandom のリンクに `dlltool`/`as` が要り、ビルドが通らない。`docs/research/DEV_SETUP.md` §2.2）
  - WSL から crates.io に接続できなかったので、Windows 側で `cargo vendor` した依存でオフラインビルドした
- 打ち手：全員ランダム合法手（splitmix64、スレッドごとに独立のシード）。各スレッドが独立に対局を回す（`std::thread`）
- 局数は `(場風, 局, 本場)` の変化で数えた。1局戦は1対局＝1局。半荘の局数（9.05 局/半荘）は Python 版の `start_kyoku` 数（9.05）と一致
- コマンド：`wsl -d Ubuntu-24.04 -- bash run_bench_wsl.sh "3 3000 1" "5 300 1" "2 300 1"` など（引数は `game_mode 1スレッドあたりの対局数 スレッド数`）

| game_mode | スレッド | 対局 | 局 | 経過秒 | **局/秒** | step/秒 |
|---|---|---|---|---|---|---|
| 3（三麻 1局戦） | 1 | 3,000 | 3,000 | 2.610 | **1,149** | 69,635 |
| 5（三麻 半荘） | 1 | 300 | 2,715 | 2.414 | **1,124** | 68,167 |
| 2（四麻 半荘） | 1 | 300 | 3,603 | 2.743 | 1,313 | 115,599 |
| 3（三麻 1局戦） | 12 | 12,000 | 12,000 | 1.302 | 9,218 | 558,507 |
| 3（三麻 1局戦） | **24（全論理コア）** | 24,000 | 24,000 | 2.037 | **11,784** | 714,231 |
| 5（三麻 半荘） | 24 | 2,400 | 21,656 | 1.842 | **11,759** | 712,555 |
| 2（四麻 半荘） | 24 | 2,400 | 28,808 | 2.233 | 12,903 | 1,135,307 |

（1スレッドの三麻1局戦は同じ条件で2回測り 1,134 / 1,149 局/秒。表は2回目の値。）

所見
- **Rust 単体（1,149 局/秒）は Python 経由（930 局/秒、§3）の約 1.2 倍にとどまる**。時間の大半はエンジン自体（1 step ≈ 14.4 µs）にかかっている [実測からの計算]
- 24 スレッドで 1 スレッドの約 10.3 倍（12 スレッドで 8.0 倍）。物理 12 コアを超えた分の伸びは小さい
- 計測時間は各 1〜3 秒と短い。熱やクロックの変動は見ていない [未実測]
- 自作エンジンの性能目標の基準：**三麻 1スレッド ≈ 1,150 局/秒、全コア ≈ 11,800 局/秒（ランダム打ち）**

### 3.3 自作エンジン（mj-core）の同じ条件での計測（2026-11-26 追記）[実測]
- ソース：`crates/mj-core/examples/selfplay_bench.rs`（`--policy uniform`：判断ポイントごとに選択肢を一様な乱数で選ぶ。観測は作らない）
- ルール：`rules/tenhou-sanma.toml`（1局戦は `table.length = single` に上書き）、四麻は `fixtures/rules/test-yonma.toml`
- 局数：エンジンの局（`kyoku_start`〜`kyoku_end`）を数えた。1局あたりのイベント数 117.6（RiichiEnv の 116.8 と同程度）、判断ポイント 62.0（RiichiEnv の step は 60.6／局）
- コマンド：`cargo run --release -p mj-core --example selfplay_bench -- --seconds 10 --mode single --threads 1` など
- 各条件 10 秒

| 条件 | スレッド | **WSL2**（RiichiEnv と同じ環境、rustc 1.98.1） | Windows ネイティブ（MSVC、rustc 1.100.0） | RiichiEnv コア単体（§3.2、WSL2） |
|---|---|---|---|---|
| 三麻 1局戦 | 1 | **7,089 局/秒** | 5,781 | 1,149 |
| 三麻 半荘 | 1 | 7,078 | 5,700 | 1,124 |
| 四麻 半荘 | 1 | 6,080 | 4,966 | 1,313 |
| 三麻 1局戦 | 12 | 64,171 | 50,768 | 9,218 |
| 三麻 1局戦 | 24 | **87,173** | 63,642 | 11,784 |
| 三麻 半荘 | 24 | 87,631 | 63,662 | 11,759 |

- WSL2 では crates.io に接続できないので、Windows 側で `cargo vendor` した依存を持ち込み `--offline --ignore-rust-version` でビルドした（スクリプト：`C:\rbench\run_mj_wsl.sh`、リポジトリには入れていない）
- 同じ環境（WSL2）で比べると、三麻 1スレッドで RiichiEnv の約 **6.2 倍**、24 スレッドで約 **7.4 倍** [実測からの計算]。性能目標（三麻 1スレッド 1,150 局/秒超）は満たした
- Windows ネイティブは WSL2 より約 2 割遅い（同じソース・別の rustc 版。原因は未調査）
- 1局あたりの終わり方（三麻 1局戦・一様な乱数、Windows の 1 スレッド 57,809 局）：荒牌流局 99.0%、九種九牌 0.4%、ロン 0.4%、ツモ 0.2%、四槓散了 0.02%。乱数の打ち手は和了がほとんどないので、和了・点数の処理の重さはこの数字にほぼ入っていない。シャンテン数を下げる打ち手（`--policy greedy`、和了 71.5%）では 1,067 局/秒（打ち手のシャンテン数の計算が大半）

### 決定論の確認 [実測]
- 3麻・4麻とも、seed 0〜4 で同じ行動を与えれば MJAI ログが一致
- ただし素朴に `obs.items()` の順で乱数を消費すると、4麻 seed 1 の step 240 で**観測 dict の並び順が実行ごとに変わり**（`[3,1]` と `[1,3]`）、結果が分岐した。プレイヤー番号と合法手を整列すれば一致（1579 イベントすべて一致）
- → 自作する場合も「観測・合法手の返す順序を仕様で固定する（HashMap を外部 API に出さない）」を要件にする

---

## 4. 推奨：**自作する**（RiichiEnv は参考実装＋三麻の第2の差分テスト基準として使う）

### 選択肢
| 案 | 内容 | 長所 | 短所 |
|---|---|---|---|
| A. RiichiEnv をフォーク | そのまま取り込み改造 | 三麻の局進行・役・点数・回帰テストが既にある。PyO3 も動く | ルール値が固定で、多機能なルール設定には状態機械の大半を書き換える必要。4麻/3麻の複製を1つにまとめる作業も必要。コアからログ整形・特徴量・PyO3 を剥がす必要。上流の API 変更が速く、追従かフォーク固定かの二択になる |
| **B. 自作（推奨）** | 自前の状態機械。設計は riichi-rs（ルール設定・crate 分割）、三麻の細部は RiichiEnv を参照。シャンテン表など独立した部品は Apache-2.0/MIT の条件（著作権表示・変更点の明記）を守って移植してよい | 原則1〜5を最初から満たせる。人数・ルールを設定値にできる。行動空間を全ルールの和集合で定義できる | 初期の工数が A より大きい（下記） |
| C. 完全自作（何も移植しない） | B から移植をなくす | ライセンス管理が最小 | シャンテン表などで車輪の再発明 |

### 根拠
1. **ルール設定の柔軟性が差別化の軸**（`04_RELEASE.md`）。RiichiEnv の三麻は原点 35000・聴牌料 2000・赤 5p/5s 各1・ツモ損ありがコード定数で、設定構造体にない [読解]
2. **原則5（コアは状態・合法手・遷移だけ）**に反する要素がコアに同居している（MJAI ログ・特徴量・リプレイ解析・PyO3 属性）[読解]。これを剥がす改修は、規模の点で書き直しに近い [推測]
3. **4麻/3麻の複製**（約9割同一）[実測] は「人数をパラメータで持つ」方針と構造が逆。統合するなら状態機械を作り直すことになる
4. 性能面で RiichiEnv が圧倒的な優位を持つ証拠はない。Python 込み 900〜960 局/秒・1スレッド [実測] は、自作で Rust 側に並列ランナーを置けば上回れる見込み [推測、未実測]
5. ライセンス面では A も可（Apache-2.0）。libriichi（AGPL：サーバー提供時にソース公開義務）と riichi-rs（LGPL：静的リンク・WASM 同梱時の扱いが面倒、かつ 4麻のみ）は**フォーク元として不適**

### 工数の見立て [推測]
- RiichiEnv の三麻局進行＋役＋点数＋シャンテン ≈ 6,500 行（`state_3p/*` ≈3,900 + `yaku_3p` 1,103 + `hand_evaluator_3p` 313 + `shanten` 789 + `agari` 245 + `score` 99）[実測: wc -l]
- 3麻/4麻統合の自作コアも同程度（5,000〜8,000 行）と見込む [推測]

### 自作時に RiichiEnv を使う方法（コードは取り込まない）
- PyPI wheel をテスト専用の隔離環境で動かし、三麻の「天鳳風プリセット」に一致させた自作ルール設定と、合法手・和了・点数を突き合わせる（第2の基準）
- `tests/` の回帰ケース（北ロン、搶槓、流し満貫、途中流局など）を**仕様のチェックリストとして読む**（データファイルは使わない。`126_204_0_mjai.jsonl` は出自未確認のため参照しない）

> **オーナー判断が必要**：B（自作）で進めてよいか。A を選ぶ場合は「フォーク後にコアから外す範囲」を別途決める必要がある。

---

## 5. @kobalab/majiang-core の調査

### API（差分テストに使う部分）[読解]

| クラス | 主なメソッド | 差分テストでの使い道 |
|---|---|---|
| `Majiang.rule(param)` | 約 30 項目のルール（配給原点・順位点・赤牌枚数 `{m,p,s}`・喰いタン・喰い替えレベル・場数・途中流局・流し満貫・ノーテン罰・最大同時和了数・連荘方式・トビ・延長戦・一発/裏/カンドラ/カン裏/後乗せ・リーチ後暗槓レベル・役満複合/ダブル/数え/パオ・切り上げ満貫） | 自作ルール設定との対応表を作る |
| `Shoupai` | `fromString`, `zimo`, `dapai`, `fulou`, `gang`, `get_dapai`, `get_chi_mianzi`, `get_peng_mianzi`, `get_gang_mianzi` | 手牌レベルの合法手比較 |
| `Util`（xiangting + hule） | `xiangting`, `tingpai`, `hule(shoupai, rongpai, hule_param)` → `{hupai, fu, fanshu, damanguan, defen, fenpei}` | シャンテン・待ち・役・符・翻・点数 |
| `Game`（静的） | `get_dapai`, `get_chi_mianzi`, `get_peng_mianzi`, `get_gang_mianzi`, `allow_lizhi`, `allow_hule`, `allow_pingju`, `allow_no_daopai`（いずれも `rule` と局面値を引数に取る純関数） | 局面レベルの合法手比較（状態を持たずに呼べる） |
| `Game`（インスタンス） | `kaiju`→`qipai(shan)`→`zimo`→`dapai`→`fulou`/`gang`/`gangzimo`/`kaigang`→`hule`/`pingju`→`last`→`jieju`。`qipai` は牌山 `shan` を外から受け取れる | 局進行全体の比較 |
| `Majiang.Dev.Game`（`dev/game.js`） | 牌譜（script）から牌山を復元し（`make_shan`）、各対局者の応答を牌譜どおりに再生する | **自作エンジンの牌譜を流し込んで、同じ結果になるか確かめる**のにそのまま使える |
| `Board` | `kaiju`, `qipai`, `zimo`, `dapai`, `fulou`, `gang`, `kaigang`, `hule`, `pingju`, `last`, `jieju` | 公開情報だけで卓状態を追跡する。公開情報版牌譜の検証に使える |
| `Player` | `action(msg, callback)` と各イベントのハンドラ。思考は `get_dapai` などの上書き | 差分テストでは使わない（応答を固定するため） |

- 牌山 `Shan` は `Math.random()` でシャッフルし、シードを受け取らない [読解]。→ 差分テストでは牌山を外から注入する（`Dev.Game` と同じ方法）
- 実装は同期モードあり（`_sync`）。大量実行の速度は**未実測**

### 三麻への対応 [読解]
**対応していない。** 4人前提がコード全体に直書きされている。
- `Game`：`for (l = 0; l < 4; l++)`、`% 4`、`defen: [0,0,0,0]`、`player: ['私','下家','対面','上家']`、ノーテン罰 `3000 / n_tingpai`、`zhuangfeng += jushu / 4` など
- `Shan`：牌の生成が m/p/s 1〜9 固定（2m〜8m を抜けない）、王牌 14 枚固定、北抜きの補充なし
- `hule` の `get_defen`：`fenpei = [0,0,0,0]`、ツモの支払いを3人に分配（ツモ損の概念なし）、本場は `chang * 300`
- 北抜き（抜きドラ）、チーなし、三麻のドラ表示（1m→9m）の規則はない

**三麻でも使える部分**
- 役・符・翻（`hupai`, `fu`, `fanshu`）は人数に依存しない。三麻の牌だけで作った手を渡せば比較できる
  - ドラは「表示牌」で渡すため、三麻の 1m→9m は表示牌を `m8` に置き換えて渡す（ドラ 9m）
  - 北抜きドラは majiang-core に概念がないので、比較対象から外し、自作側の「ドラ内訳」から抜きドラを除いて比較する
- ロンの基本点（`defen` の素点部分）は三麻でも同じ計算式。本場・ツモの支払いは比較しない
- シャンテン数・待ちは比較できるが、三麻では 2m〜8m がないため 4麻のシャンテンと異なりうる（RiichiEnv README の例：4麻 1 / 3麻 2）→ 三麻のシャンテンは majiang-core と比べない

### 動作確認 [実測]
LOG_FORMAT のサンプル和了（親・中ポン・ドラ2・ロン）を `Util.hule` で計算：
`hupai=[翻牌 中 1, ドラ 2], fu=30, fanshu=3, defen=5800, fenpei=[6800,-5800,0,0]`（供託1本込み）。サンプルの点数と一致。

---

## 6. 差分テストの組み方（案）

突き合わせは**ケース ID**（`case_id`、局進行なら `game_id`/`kyoku_idx`/`event_idx`）で行い、行の順序には頼らない（CLAUDE.md）。

```
[Rust 側 generator] --cases.jsonl--> [Node harness: majiang-core] --results.jsonl--+
        |                                                                         v
        +------------------------ expected.jsonl (Rust の答え) ------> [comparator: case_id で結合]
```

| 層 | 何を比べるか | 入力の作り方 | 4麻 | 3麻 |
|---|---|---|---|---|
| L1 手牌（純関数） | シャンテン数・待ち・和了形・役・符・翻・ロン素点 | ランダム手牌＋「面子を組み合わせて作った和了形」（ランダムだけでは和了形が出ない） | majiang-core | 役・符・翻・ロン素点のみ majiang-core。シャンテン・待ちは RiichiEnv / agari と比較 |
| L2 局面の合法手 | 打牌候補・ポン/カン/（チー）候補・立直可否・和了可否・九種九牌 | 自作エンジンの自己対戦からランダムに局面を抜く | `Game.get_*` / `allow_*`（静的関数） | ポン・カン・立直・和了のみ。北抜きは仕様テスト＋RiichiEnv |
| L3 局進行 | 局全体の結果（和了者・点数移動・流局種別・連荘・次局の状態） | 自作エンジンの牌譜を majiang 形式に変換し、`Dev.Game` で再生 | majiang-core | 対象外 → RiichiEnv（天鳳風プリセット）で再生して比較 |
| L4 公開情報 | 公開情報版牌譜から作った卓状態（捨て牌・副露・ドラ・残り枚数・点数） | 公開情報版牌譜を `Board` に流す | majiang-core | 対象外（自作の公開版リプレイの単体テスト） |
| 仕様テスト | 三麻固有（北抜き・北ロン・ツモ損方式・赤牌枚数・聴牌料・本場額など） | `SANMA_RULES_DRAFT.md` で決めた値から手書きのケース | — | 必須 |

運用案
- 失敗したケースは最小化して `fixtures/` に回帰テストとして保存する（入力・期待値とも ID 付き）
- ルール設定を majiang-core の `rule` に写す対応表を1か所に置き、写せない項目のあるケースは比較から外して件数を報告する（「比較した件数／除外した件数」を毎回出す）
- 差分テストのためにも、**自作エンジンは4麻モードを持つ**（人数パラメータ）。三麻だけだと majiang-core と局進行レベルで比較できない

### 6.1 L3 局進行（四麻）の実装と、majiang-core とルールが違う項目（2026-11-28 追記）
- 実装：`tools/difftest-majiang/src/game.rs`（`--game-cases N`、既定は `--cases / 500`）と `node/harness.js` の `op = "game"`
  - mj-core で `mj-bots` の `RuleBot` 同士の四麻の半荘を回す → 牌譜を majiang-core の牌譜形式に変換 → `Majiang.Dev.Game` で再生 → 局ごとに 進行（`qipai` の場・局・本場・供託・持ち点、ツモ・打牌・副露の並び）、カンドラの並び、結果（和了者ごとの `fenpei`・`defen`、流局の種類と `fenpei`）、終局（持ち点・順位・ポイント）を比べる
  - `Dev.Game` は牌譜の打牌・副露を返事として使うので、majiang-core がこちらの行動を受け付けなければ「進行」が食い違う（合法手の判定の比較を兼ねる）
  - 検出の確認：`--inject-fault` でこちらの最初の和了の点数の移動を 100 点ずらすと、2 半荘とも「結果」で食い違いになった［実測］
- ルール：`fixtures/rules/majiang-yonma-game.toml`（`test-yonma.toml` への上書き）。**majiang-core と本PJのルールが違う項目**（majiang-core 1.4.1 の既定の `Majiang.rule()` と、本PJの天鳳三麻・雀魂三麻・`test-yonma` との違い）：

| 項目 | majiang-core | 本PJ | 差分テストでの扱い |
|---|---|---|---|
| 延長戦の局での親の連荘（`table.extension_renchan`） | `延長戦方式 = 1`：30000 点以上の人がいれば連荘でも終わる（`lib/game.js` の `last()`）。`= 2`（連荘優先）も選べる | 天鳳・雀魂・test-yonma は `continue`（`= 2` と同じ） | 半分ずつ：`end_if_reached` ↔ `延長戦方式 = 1`、`continue` ↔ `= 2` |
| 精算の返し点 | 30000（`jieju()`：(持ち点 − 30000) / 1000 ＋ 順位点、トップは残り） | test-yonma は 25000（返しなし） | `points.returning = 30000` |
| 流局時の聴牌（`draws.keishiki_tenpai`） | `Util.tingpai` が空でないこと。tingpai は手牌に4枚ある種類を除く（`lib/xiangting.js`）→ `no_pure_karaten` | test-yonma・天鳳三麻は `any` | `no_pure_karaten` |
| 包の対象（`yakuman.pao`） | 大三元・大四喜だけ（`lib/hule.js`） | test-yonma は四槓子も | `["daisangen", "daisuushii"]` |
| 4枚使いの単騎待ちでの立直 | できない（`Game.allow_lizhi` は tingpai が空でないことを要る） | できる（`IMPLICIT_RULES_AUDIT.md` B1。キーなし） | ボットは待ちが残っていない立直をしないので、差分テストでは起きない。キーを足すかはオーナーの判断待ち |
| 後めくりのカンドラ（`dora.kan_dora_timing`） | 打牌の直後（応答の前）にめくる | 天鳳・雀魂は `ankan_immediate_after_pass`（打牌が通った後） | test-yonma は `ankan_immediate`（majiang-core と同じ） |
| 暗槓のカンドラの位置 | 嶺上ツモの後に `kaigang` | 暗槓の直後（嶺上ツモの前）に `dora` | めくった表示牌の並びだけを比べる（点数に影響しない） |
| 包のときの積み棒・複合役満（`yakuman.pao_honba`・`pao_scope`） | 積み棒はふつう（ロンは放銃者）、包の役満の分だけ | 天鳳は `pao`・`full`、雀魂は `pao`・`pao_yaku_only` | test-yonma は `normal`・`pao_yaku_only` |
| 天和の和了牌（`yakuman.tenhou_win_tile`） | ツモった牌 | 天鳳・雀魂は `best` | test-yonma は `drawn` |
| 和了止め・聴牌止め | 途中流局の連荘では止めない（`_no_game`） | 同じ（2026-11-28 に直した。`IMPLICIT_RULES_AUDIT.md` B17） | — |

- 三麻（北抜き・ツモ損など）は majiang-core では比べられない（§5「三麻への対応」）。三麻の局進行は RiichiEnv との差分テスト（`tools/difftest-riichienv`）

### 6.2 三麻：RiichiEnv との差分テスト（2026-11-28 追記）
- 実装：`tools/difftest-riichienv`（Rust の本体）＋ `harness/harness.py`（RiichiEnv 0.4.12 を呼ぶ。2026-12-18 に 0.4.11 から上げた。隔離した venv、`harness/requirements.txt` で版を固定。D-010）
- 層（件数は「比較／除外／不一致」。除外・変換の理由は summary.json に出す）：
  - 手牌：三麻の手牌（13枚・14枚）のシャンテン数（`calculate_shanten_3p`）と待ち（`HandEvaluator3P.get_waits`）
  - 和了・点数：三麻の和了形に状況役・ドラ・抜きドラ・本場を付け、役・翻・符・役満・支払い（ツモ損）を比べる（`HandEvaluator3P.calc`）
  - 局進行（北抜きを含む）：RiichiEnv（`3p-red-single`）と mj-core を**同じ牌山で並べて**進め、判断ポイントごとに判断する席と選択肢を比べ、ボット（`mj-bots`）の行動を両方に与える。局の終わりに流れ（ツモ・打牌・鳴き・北抜き・立直）・カンドラの並び・和了と流局の点数の移動・持ち点を比べる。立直は RiichiEnv では2手なので、立直の後の打牌の選択肢（立直できる牌）も比べる
  - 検出の確認：`--inject-fault` で、和了は混一色の符を 10、局進行は最初の和了の点数の移動を 100 ずらすと、それぞれ食い違いになった［実測：2000 件で和了 138 件、局 18/19 局。組み直し後は 30 局中 27 局（和了のない 3 局を除く全部）］
  - 組み直し後の実測（`--game-cases 2000 --seed 20261128`＋回帰用の局 1）：比較 2,001 局／除外 0／不一致 0、判断ポイント 71,826。組み直しの回数（1 = 最初の写し方で合った）：1 回 84 局、2 回 191、3 回 527、4 回 714、5 回 417、6 回 59、7 回 9
- ルール：`--rule tenhou`（`GameRule.default_tenhou()` と `tenhou-sanma`）か `--rule mjsoul`（`GameRule.default_mjsoul()` と `mjsoul-sanma`）。どちらにも `fixtures/rules/riichienv-sanma.toml`（1 局戦にするだけの上書き）を重ねる
- 2026-12-18（D-173）：プリセットを RiichiEnv 0.4.12 に合わせて直したので、本場・後めくりのカンドラ・4 枚使いの単騎の立直の上書きを消した。足したキー 3 つ（`dora.chankan_precedes_pending_kan_dora`・`dora.kita_ron_precedes_pending_kan_dora`・`draws.kita_after_fourth_kan_aborts`）は RiichiEnv の `GameRule` の同じ名前の欄と同じ値
- **RiichiEnv と本PJ が違う項目と、差分テストでの扱い**（2026-12-18 の後。前の行のうち消したものは、下の表の後に残す）：

| 項目 | RiichiEnv 0.4.12 | 本PJ | 扱い |
|---|---|---|---|
| 対局の長さ | 差分テストは `3p-red-single`（1局戦） | 東南戦 | 上書き（`table.length = single`） |
| 後めくりのカンドラの位置 | 表示牌を打牌（`dahai`）の前に出す（`state_3p/mod.rs` 1224・1225 行） | 打牌の直後・応答の前（`ankan_immediate`） | 点数と判断の時に見える情報は同じで、牌譜の並びだけが違う。めくる位置は比べず、めくった表示牌の並びだけを比べる |
| 牌山の作り | 配牌後の 69 枚のうち、`T[0..8]` が嶺上牌（先頭から取る）、`T[8..18]` がドラ表示牌の山（D_i の表 `T[8+2i]`・裏 `T[9+2i]`）、通常のツモは末尾から（回数は 55 − 嶺上ツモの回数）（`state_3p/wall.rs`） | 王牌は常に 14 枚。`pile` の先頭からツモ・末尾から嶺上、表示牌は別の 10 枚（LOG_FORMAT §4.2） | **除外なし（2026-11-28 に直した）**。前回「4・5枚目の表示牌が通常のツモと重なるので写せない」と書いたのは**誤り**：実際に使われる牌（通常のツモ `T[68..14+R]`、嶺上 `T[0..R]`、めくる表示牌 `T[8..10+2K]`）は R ≥ K なのでいつも重ならない。写せなかったのは、私の写し方が嶺上ツモの回数 R とカンドラの枚数 K を先に決めていたため。今は R・K を実際の値に合わせて牌山を組み直し、同じ seed でやり直す（`game.rs` の `our_wall`・`run_until_stable`）。正規化した牌山の形は変えていない |
| シャンテン数（D-018） | 手の中の4枚目を数えない（4枚使いの単騎待ちだけの聴牌は 1 シャンテン） | majiang-core と同じ（残り枚数を考えない） | **変換表**（`src/main.rs` の `convert_shanten`）：RiichiEnv の値が「1枚ずつ交換して、生きた待ちのある聴牌に届く最小の回数」と一致すれば定義の違いとする。例は `fixtures/difftest-riichienv/conversions.jsonl`（回帰テスト付き） |
| 2倍役満（和了の層） | `HandEvaluator3P.calc` は `GameRule` を受け取らず、四暗刻単騎・国士無双十三面を常に2倍［実測］ | すべてシングル | 和了の層だけ `yakuman.double_special = true`。局進行は `GameRule.default_tenhou`（シングル）で一致 |
| 天和の和了牌 | 国士無双は十三面待ちとして数え、四暗刻などはツモ牌で数える［実測］ | 最も高い点数の牌（I-4、`best`） | 変換：ツモ牌（`drawn`）で数えた値と一致すれば、この違いとする（20 万件中 2 件［実測］） |
| 役満と数え役満の取り方 | 同じ点数なら数え役満の取り方を返すことがある（例：四暗刻の形を一盃口・混一色などの 13 翻） | 役満を選ぶ | 変換：支払いが同じなら一致とする（20 万件中 6 件［実測］） |
| 北抜きへのロンの一発 | 一発を付ける（`state_3p/sanma.rs` のコメント「MjSoul awards ippatsu for ron on kita」）［読解］ | 一発を付ける（D-046、`kita.ippatsu_on_kita_ron = true`。2026-11-29 に変更） | 同じ。狙った局面 `ron-on-kita-ippatsu`（手で組んだ牌山）で比べた |

- **2026-12-18 に消した上書き**（プリセットの値が RiichiEnv と同じになった。D-173）：本場（RiichiEnv はロン 200・ツモ 1 人 100、`score.rs`。前の天鳳三麻はロン 1000・ツモ 500、雀魂三麻はロン 300）、後めくりのカンドラ（前のプリセットは打牌が通った後 `ankan_immediate_after_pass`）、4 枚使いの単騎待ちでの立直（RiichiEnv はできない、`hand_evaluator_3p.rs`。前のプリセットはできた、D-033 B1）。凍結した `tenhou-sanma-v1`・`mjsoul-sanma-v1` は前の値のまま
- 足したキー 3 つの狙った局面（手で組んだ牌山）：`daiminkan-discard-ron-kan-dora`・`chankan-second-kakan-kan-dora`・`ron-on-kita-kan-dora`・`kita-after-suukan-tenhou`・`kita-after-suukan-mjsoul`（後の 2 つは台本がそのルールの流れに合わせてあるので、もう一方の設定では台本が合わず除外になる）。こちらの側だけを直す前の値にすると、天鳳の設定で 4 つ・雀魂の設定で 2 つが不一致になる（検出の確かめ、2026-12-18）
- 実測（ローカル、Windows、2026-12-18、`--cases 200000 --game-cases 2000 --hanchan-cases 20 --seed 20261218 --game-seeds-file fixtures/difftest-riichienv/regression_games.txt`）：天鳳の設定・雀魂の設定とも、シャンテン数 200,000／0／0、待ち 179,830／20,170／0、和了 156,113／43,887／0、局進行 2,002／0／0（判断ポイント 73,017）、半荘 20／0／0。狙った局面は天鳳 15／1／0・雀魂 16／0／0。時間は 93 秒・90 秒

- 実測（ローカル、Windows、2026-11-28、`--cases 200000 --game-cases 2000 --random-seed`、seed 1795802953679877900）：シャンテン数 200,000／0／0（変換 886）、待ち 179,885／20,115／0、和了 155,919／44,081／0（変換 8、比べた役 41 種）、局進行 1,911／89／0（判断ポイント 69,890）

---

### 6.3 天鳳四麻（`tenhou-yonma`）：RiichiEnv と majiang-core（2026-12-26 追記、YONMA_PLAN の Y2）
- 道具の形：どちらも `--rule tenhou-yonma`（既定の形は前と同じ）。詳しい作りと全部の数は YONMA_PLAN §4.1・§4.2
- **RiichiEnv 0.4.12**（`GameRule.default_tenhou()`、`4p-red-single`・`4p-red-half`）［実測］
  - 4 人の牌山の並び：`env.wall` は配牌の後 83 枚 ＋ 親の第 1 ツモ（84 枚）。嶺上牌の枠 `T[0..4]`、ドラ表示牌の山 `T[4..14]`（表 `T[4+2i]`・裏 `T[5+2i]`）、
    通常のツモは末尾から 70 回。`reset(wall=...)` は 136 枚。§6.2 の三麻の表（69 枚、嶺上牌の枠 8）を `game.rs` の `layout(n)` で人数に分けた
  - 層：手牌（`calculate_shanten`・`HandEvaluator.get_waits`）、和了・点数（`HandEvaluator.calc`。34 種類・赤 5m・北抜きなし・チーも作る）、
    局進行、半荘、狙った局面（手牌が 4 つの局面 7 つを `tenhou-yonma` のルールで）
  - 結果：手牌 20000・局 2000・半荘 300（西入 12）・和了 12341・局面 7 で**食い違い 0**。変換は三麻と同じもの
    （シャンテン数の定義 count_aware 77 件、天和の和了牌 1 件）だけで、4 人で新しく足した変換はない
  - 大明槓 → 嶺上開花：手で組んだ牌山で、ふつうのツモの払い（`[-700, 1500, -400, -400]`、`pao` なし）。`tenhou-yonma`（`calls.daiminkan_rinshan_pao = false`）と同じ
- **majiang-core 1.4.1**（`Majiang.Dev.Game`、§6.1 の局進行と同じ作り）［実測］
  - ルール：`rules/tenhou-yonma.toml` ＋ `fixtures/rules/majiang-tenhou-yonma-game.toml`。§6.1 の表のうち、天鳳四麻の値で majiang-core と違うのは
    包の範囲・積み棒（`full`・`pao` ↔ 包の役満の分だけ・ふつう）だけで、そこだけこちらを合わせた。rule には `延長戦方式: 2`・`ダブル役満あり: false`
  - 天鳳四麻の値のままで majiang-core と同じ所：返し点 30000、順位点、形式聴牌（`no_pure_karaten`）、4 枚使いの単騎で立直不可、包の対象（大三元・大四喜）。
    後めくりのカンドラ・暗槓のカンドラの位置は §6.1 と同じく並びだけを比べ、天和の和了牌（`best`）は上書きしていない（違いは出なかった）
  - 結果：手牌 200000・和了 185134・半荘 3000（局 32668、西入の局 175）・局面 7 で**食い違い 0**

## 7. 片付け
- `docs/research/DEV_SETUP.md` §5 を参照（ベンチのソースは `docs/research/bench/` に保存済み）
