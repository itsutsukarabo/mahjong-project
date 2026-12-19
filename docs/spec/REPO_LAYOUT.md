# REPO LAYOUT — リポジトリ構成案

状態：**承認済み（D-015：モノレポ、crate 接頭辞 `mj-`）**。Q-002 は自作（D-010）、Q-004 は Phase 3 まで保留。

## 0. いま作ってあるもの（2026-11-22）
| パス | 中身 |
|---|---|
| `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml` | cargo workspace（Rust 1.100.0 に固定） |
| `crates/mj-core/` | `rules.rs`・`catalog.rs`（ルールの全項目＝正、D-025）、`tile.rs`、`wall.rs`（`chacha8-v1`）、`shanten.rs`、`agari.rs`（和了・待ちの表引き）、`yaku.rs`（役・符・点数）、`score.rs`（点数・祝儀の移動）、`action.rs`・`event.rs`・`kyoku.rs`（判断ポイント単位の局進行、D-022）、`game.rs`（対局の進行・精算）、`policy.rs`・`scenario.rs`（テスト・計測用）、`examples/selfplay_bench.rs` |
| `crates/mj-log/` | 牌譜 v0.4 の検証・`wall_commit`・`wall_salt`・redact（全情報→席視点/公開）、`write.rs`（エンジンの対局→牌譜）、`replay.rs`（牌譜→エンジンで再生・注釈の検査）、`schema.rs`（牌譜・注釈の型。TS の型の生成元、feature `ts`）、`view.rs`（牌譜の再生：各イベントを当てた卓の状態 `TableView`）、サンプルとゴールデンのテスト |
| `crates/mj-wasm/` | WASM バインディング（wasm-bindgen）：牌譜の再生（`Replay`・`parse_annotations`）。`pnpm build:wasm`（`web/scripts/build-wasm.mjs`）で `web/packages/engine/pkg` に書き出す |
| `crates/mj-features/` | RL のための変換（mj-core の外）：行動の番号表（`ActionId`、325）と合法手マスク、観測（`obs`、D-043）、報酬（`reward`、REWARD_CONFIG） |
| `crates/mj-scenarios/` | 狙った局面（D-047、`docs/spec/SCENARIOS.md`）：`fixtures/scenarios/*.toml` の読み込み、台本の打ち手、期待の確認、一覧の生成。差分テストの道具が使う |
| `crates/mj-py/` | RL 環境：多数の卓をまとめて進め、判断ポイントごとの観測・合法手マスクを返す（`env.rs`）。Python からは PyO3（feature `python`、maturin、`pyproject.toml`）。速さの計測 `python/bench_random.py` |
| `crates/mj-bots/` | ルールベースのボット（`RuleBot`：シャンテン数・受け入れ・簡単な押し引き。公開の情報だけを読む）と、ボット同士の対局の統計・速さ（`examples/bot_bench.rs`） |
| `tools/difftest-majiang/` | Rust の差分テスト本体（シャンテン数・待ち、和了・点数、四麻の局進行。生成・比較・最小化）＋ `node/`（majiang-core 1.4.1 を呼ぶハーネス） |
| `tools/difftest-riichienv/` | 三麻の差分テスト（シャンテン数・待ち、和了・点数、北抜きを含む局進行）＋ `harness/`（RiichiEnv 0.4.12 を隔離した venv で呼ぶ Python。天鳳・雀魂の設定は `--rule`） |
| `tools/rules-catalog/` | `docs/spec/RULES_CATALOG.md` の生成と、テスト対応表（`fixtures/rules/coverage.toml`）の検査、質問票の下書き |
| `rules/` | プリセット（`tenhou-sanma.toml`, `mjsoul-sanma.toml`）。出典は `docs/spec/RULES_PRESETS.md` |
| `fixtures/` | `rules/`（テスト専用の四麻ルール `test-yonma.toml`、差分テスト用の上書き `majiang-yonma-game.toml`・`riichienv-sanma.toml`、テスト対応表 `coverage.toml`）、`difftest-riichienv/`（変換表に当たった手の例・回帰用の局）、`features/action_ids.txt`（行動の番号表の初版。背番号として固定、D-038）、`golden/walls.json`（固定シードの牌山のハッシュ）、`golden/games.json` と `golden/games/*.actions.json`（固定の行動列から作った牌譜のハッシュ） |
| `web/` | pnpm workspace（`pnpm-workspace.yaml`・`package.json` はリポジトリの直下）：`packages/log-types`（mj-log から生成した TS の型）、`packages/engine`（mj-wasm を Worker で動かす）、`packages/table-model`（再生の位置・注釈の突き合わせ）、`packages/render-2d`（DOM の 2D レンダラー。牌は文字と図形、`TileRenderer` で差し替え）、`packages/table-overlay`（固定レイアウトの重ねる表示の置き場所：手がかりの点の型・置き場所の表・表から矩形を出す関数・全体の倍率。DOM も描き方も知らず、ほかのパッケージに依存しない。2D・3D のどちらの描き方からも使う：GAME_UI §9.19、2026-12-13）、`packages/audio`（BGM・効果音・録音・音量の設定。配信と対戦で使う：STREAM_UI §3.9、2026-12-13）、`packages/credits`（画面に出す素材の出どころ。ASSETS.md と同じ内容）、`packages/fonts`（同梱の字体 Noto Sans JP〔OFL〕。`useBundledFont()` を呼んだ画面だけ読む）、`apps/replay`（牌譜再生画面、Vite、Playwright のテスト・スナップショット、`public/fixtures` に試験用の牌譜）、`apps/stream`（配信画面と、学習のフォルダを見張る Node のサーバー）、`apps/game-server`（オンライン対戦のサーバー、Node ＋ mj-wasm。2026-12-15。GAME_UI §10.2）、`apps/desktop`（対戦の画面を Electron で包む小さな試し。2026-12-13。依存は §2.1、結果は GAME_UI §8.5 の S1-7）。画面の仕様は `docs/spec/REPLAY_UI.md`・`docs/spec/STREAM_UI.md`、将来の対戦モードの見せ方は `docs/spec/GAME_UI.md` |
| `pyproject.toml`, `uv.lock` | uv workspace（`python/*`）。PyTorch の入手先（Windows は CUDA 13.0、Linux は CPU）と `mj-py`（maturin）の場所 |
| `python/mjrl/` | RL の学習（D-057）：`model.py`（D-048〜D-050）・`rollout.py`（自己対戦のデータ集め・GAE）・`ppo.py`・`pool.py`（D-052・D-053）・`checkpoint.py`（D-058）・`train.py`・`evaluate.py`（デュプリケート・レーティング・カリキュラムの目安）・`rating.py`（D-054）・`samples.py`（牌譜と注釈）・`plot.py`・`timing.py`・`bench.py`・`gpu_check.py`。`configs/`（1実験1ファイル）、`tests/` |
| `.github/workflows/` | `ci.yml`（main への push、Ubuntu/Windows の check と、ubuntu の web・mjrl）、`nightly.yml`（差分テスト大規模版）、`web-snapshots.yml`（牌譜再生画面のスナップショットを撮り直す、手で起動） |

それ以外（mj-sim, apps/game など）はまだ作っていない（render-3d は D1 の箱の卓〔Three.js〕だけで、対戦の画面の `game.html?view=3d` から使う：GAME_UI §10.3.7）。mj-sim の役割（推論待ちの受け渡し口）は今は mj-py の `VecEnv` が持つ（RL_TRAINING §4.1）。

## 1. 全体像

1つのリポジトリ（モノレポ）に、Rust の cargo workspace、Python（uv）、TypeScript（pnpm workspace）を同居させる。

```
mahjong-project/
├─ Cargo.toml                 # cargo workspace（crates/* を束ねる）
├─ rust-toolchain.toml        # Rust の版を固定（wasm32 ターゲット込み）
├─ pyproject.toml             # uv workspace（python/*）
├─ pnpm-workspace.yaml        # web/* を束ねる
│
├─ crates/
│  ├─ mj-core/                # ルールエンジンのコア：局の状態・合法手・状態遷移・和了/役/点数・牌山生成（シード）
│  ├─ mj-log/                 # 牌譜（LOG_FORMAT）の型・読み書き・検証・redact（全情報→席視点/公開）・牌譜からの局面復元
│  ├─ mj-features/            # 学習用特徴量（観測テンソル・合法手マスク・補助タスクのラベル）
│  ├─ mj-sim/                 # 自己対戦ランナー：多数の卓をスレッド並列で回す、推論バッチへの受け渡し口
│  ├─ mj-bots/                # ルールベースボット（評価の基準点、Q-007）
│  ├─ mj-py/                  # PyO3 バインディング（maturin でビルド）
│  ├─ mj-wasm/                # WASM バインディング（wasm-bindgen）
│  ├─ mj-server/              # 対戦サーバー（Q-004 で Rust を選んだ場合）
│  └─ mj-napi/                # Node 向けバインディング（Q-004 で Node を選んだ場合のみ作る）
│
├─ python/
│  └─ mjrl/                   # RL 学習（PPO・対戦相手プール・評価・チェックポイント/再開・統計の配信）
│     ├─ src/mjrl/
│     ├─ configs/             # 実験設定（1実験1ファイル、「何を確かめる実験か」を冒頭に書く）
│     └─ tests/
│
├─ web/
│  ├─ packages/
│  │  ├─ engine/              # mj-wasm のビルド成果物を包む薄い TS ラッパー（Worker で動かす）
│  │  ├─ log-types/           # 牌譜の TS 型（mj-log から自動生成。手書きしない）
│  │  ├─ table-model/         # 牌譜 → WASM → 卓の状態（view model）
│  │  ├─ table-overlay/       # 固定レイアウトの重ねる表示の置き場所（データと計算だけ。render-2d・render-3d の両方から使う）
│  │  ├─ audio/               # BGM・効果音・録音（sounds/）・音量の設定（配信と対戦で使う）
│  │  ├─ credits/             # 画面に出す素材の出どころ（ASSETS.md と突き合わせる）
│  │  ├─ fonts/               # 同梱の字体（Noto Sans JP、OFL。files/ に字体・使用許諾・出どころ）
│  │  ├─ render-2d/           # 2D レンダラー（開発者向け：全員の手牌表示）
│  │  └─ render-3d/           # 3D の卓（GAME_UI §10.3）。D1a は枠・カメラ・牌の場所・置き場所の表の計算。D1b の gl.ts だけが Three.js（0.187.0、MIT）と WebGL を使う
│  └─ apps/
│     ├─ replay/              # 牌譜再生画面（Vite）
│     ├─ stream/              # 配信画面（OBS ブラウザソース）
│     ├─ desktop/             # 対戦の画面を Electron で包む（試し。apps/replay の dist を読むだけで、画面のコードは持たない）
│     └─ game/                # ゲームモード（Phase 3）
│
├─ server/                    # 対戦サーバー（Q-004 で Node を選んだ場合。Rust なら crates/mj-server）
│
├─ rules/                     # ルールプリセット（データファイル、D-011）
├─ tools/
│  ├─ difftest-majiang/       # Rust（生成・比較・最小化）＋ node/（majiang-core を呼ぶハーネス）
│  └─ difftest-riichienv/     # Python：RiichiEnv（隔離環境）を呼ぶ三麻の差分テストハーネス
│
├─ fixtures/                  # 回帰テストのケース（差分テストで見つかった最小ケース、ID 付き）
├─ docs/
│  ├─ spec/                   # 仕様（LOG_FORMAT, REPO_LAYOUT, SANMA_RULES ...）
│  └─ research/               # 調査メモ
└─ runs/                      # 学習の出力（.gitignore。チェックポイント・統計・牌譜シャード）
```

## 2. 依存の向き（守るルール）

```
mj-core  ←  mj-log  ←  mj-features  ←  mj-sim  ←  mj-py
   ↑           ↑                         ↑
   │           └──────── mj-wasm         mj-bots
   └──────────────────── mj-server / mj-napi（mj-log 経由で redact を必ず通す）
```

- **mj-core は本プロジェクトの他の crate に依存しない**。PyO3・wasm-bindgen・serde_json・ログ整形・タイマー・通信を入れない（原則5）
  - `serde` の derive は feature で有効にする（`mj-log` が使う）。RiichiEnv のようにコアの構造体に `#[pyclass]` を付けることはしない
- **合法手・和了判定・点数計算は mj-core にしかない**。mj-py / mj-wasm / mj-server は呼び出して形を変えるだけ（原則1）。FE（`web/`）にはルールの処理を書かない
- **牌譜の型の正は mj-log**。Python 側・TS 側の型は mj-log から生成する（TS は `ts-rs` 等、Python は JSON Schema 経由など。手段は実装時に決める）
- **他家の手牌・牌山を外へ出せるのは mj-log の redact を通った後だけ**。mj-server からクライアントへ送る関数の入力型を「redact 済みイベント」に限定し、型で漏れを防ぐ（原則4）
- mj-features は mj-core の状態を読むだけ。学習の都合でコアに変更が必要になったら、まずコアの公開 API で済むかを検討する

### 2.1 `web/apps/desktop` の依存と使用許諾（2026-12-13、Electron の試し）
`apps/replay` の `dist` を読むだけで、`web/packages` のどれも import しない。ほかのパッケージから `apps/desktop` に依存しない。使用許諾は入れた版の `package.json`・LICENSE で確かめた。

| 入るもの | 版 | 使用許諾 | 包んだ物に入るか |
|---|---|---|---|
| electron（直接の依存） | 45.7.0 | MIT | 入る（本体）。中の Chromium・Node などの許諾は、配布物の `LICENSE`・`LICENSES.chromium.html` に付いてくるので消さない |
| @electron/get・@electron-internal/extract-zip | 5.1.0・1.0.11 | MIT | 入らない（本体の zip を取って展開するだけ） |
| @types/node・undici-types・undici・debug・ms・env-paths・progress | pnpm-lock.yaml | MIT | 入らない |
| graceful-fs・semver・sumchecker | 同 | BlueOak-1.0.0・ISC・Apache-2.0 | 入らない |

- 包むのは自前の小さな台本（`scripts/pack.mjs`：Electron の配布物の写し＋画面の dist＋モデル）。electron-builder などは入れていない
- Electron の本体（約 375 MB）は `pnpm install` では取らず、初めて使うときに取る（この版の electron には install の台本がない）。CI は型の検査と vitest だけで、Electron は起動しない
- `web/apps/desktop/out/`（包んだ物）は git に入れない。モデルも入れない

## 3. 各 crate の要点

| crate | 主な中身 | 性能・品質の要件 |
|---|---|---|
| mj-core | `Rules`（設定構造体）、`Tile`、`State`、`Action`（全ルールの和集合）、`legal_actions(&State, seat) -> 固定順の列`、`step(&mut State, actions) -> Vec<Event>`、牌山生成（`rng` 名と版を固定） | 決定論（HashMap を外部 API に出さない）。1局ごとのヒープ確保を最小（固定長配列・再利用バッファ）。`no_std` までは求めない |
| mj-log | イベント型、JSONL 読み書き、検証（牌の多重集合・ID の連番・点数和）、redact、`replay(log) -> State` | 全情報版↔公開情報版の3つ組一致をテストで保証 |
| mj-features | 観測テンソル、合法手マスク、補助タスクのラベル（他家手牌・待ち・シャンテン） | ゼロコピーで numpy へ渡せる形 |
| mj-sim | N 卓を rayon 等で並列実行、推論要求をまとめて Python へ返す | 局/秒を常に計測して出力 |
| mj-py | `mj-sim`・`mj-features`・`mj-log` の Python API | GIL を手放して Rust 側で回す |
| mj-wasm | 牌譜再生（イベントを1つずつ適用して卓の状態を返す）、合法手の事前チェック、オフライン対戦 | Worker 上で動かす前提の API |

## 4. ビルド・テストの単位（案）

| コマンド | 内容 |
|---|---|
| `cargo test --workspace` | Rust 単体テスト＋仕様テスト |
| `cargo bench -p mj-core` | 局/秒のベンチマーク（結果を `runs/bench/` に記録） |
| `maturin develop -m crates/mj-py/Cargo.toml` | Python から呼べるようにする |
| `pnpm build:wasm`（cargo で wasm32 にビルド → wasm-bindgen 0.2.130 で `web/packages/engine/pkg` へ） | WASM を FE へ |
| `pnpm -r test` / Playwright | FE のテスト・画面スナップショット |
| `just difftest`（または Makefile） | Rust で cases を生成 → `tools/difftest-*` → ID で結合して比較、件数を報告 |

## 5. 未決（オーナー確認事項）
1. モノレポでよいか（別案：エンジンだけ別リポジトリにして crates.io/npm/PyPI 風に配布）
2. crate 名の接頭辞（`mj-` は仮）
3. Q-004（サーバー言語）。この構成は両案に対応しているが、決まったら使わない側（`server/` か `crates/mj-server`、`mj-napi`）は作らない
