# DEV SETUP — 開発環境の準備（Windows）

対象：オーナーの開発機（Windows 11 Pro、AMD Ryzen 9 9900X 12コア/24スレッド、WSL2 Ubuntu 24.04）。
**このページのコマンドはオーナーが実行する**（Claude Code は実行していない。管理者権限が要るものを含む）。

---

## 1. Windows の長いパス（MAX_PATH 260 文字の制限）を外す

Phase 0 で、Python の venv をセッションの一時フォルダに作ろうとして
`OSError: [Errno 2] No such file or directory ... (Windows Long Path support)` で失敗した
（jedi のスタブなど深いパスを持つパッケージ）。回避のため `C:\rbench` という短いパスに作り直した。

### 1.1 OS の設定（管理者の PowerShell で1回だけ）
```powershell
# 長いパスを有効化（レジストリ）
New-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem" `
  -Name "LongPathsEnabled" -Value 1 -PropertyType DWORD -Force

# 確認（1 なら有効）
Get-ItemPropertyValue -Path "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem" -Name "LongPathsEnabled"
```
- 反映には**サインアウト／再起動**が必要
- グループポリシーで設定する場合：`gpedit.msc` →「コンピューターの構成 > 管理用テンプレート > システム > ファイル システム > Win32 の長いパスを有効にする」を「有効」

### 1.2 git の設定
```powershell
git config --global core.longpaths true

# 確認
git config --global --get core.longpaths
```
- Git for Windows は OS の設定とは別にこの設定が要る
- このリポジトリでは改行を `.gitattributes`（`* text=auto eol=lf`）で LF に固定している。牌譜サンプルのバイト比較やハッシュを OS に依存させないため

---

## 2. Rust

### 2.1 いまの状態（2026-11-26 に MSVC へ移行済み）
- `rustup`（`%USERPROFILE%\.cargo\bin`）は 2026-11-22 に Claude Code が **GNU ツールチェイン**で導入した
  （MSVC のビルドツールがなかったため）。2026-11-26 にオーナーが §2.3 の手順で **MSVC に移行**し、GNU 版は削除した
  - 既定のホスト `x86_64-pc-windows-msvc`、既定のツールチェイン `1.100.0-x86_64-pc-windows-msvc`
  - Visual Studio Build Tools 2022（17.14.45）、リンカー `VC\Tools\MSVC\14.44.35207\bin\Hostx64\x64\link.exe`
  - 確認：リポジトリで `RUSTFLAGS` なしの `cargo test --workspace --locked` が全件成功（mj-core 17、mj-log 1+1+7）
- リポジトリの `rust-toolchain.toml` で版を **1.100.0** に固定している（rustup が自動で入れる）
- CI の Windows ランナーも MSVC を使う（GitHub の標準イメージに入っている）

### 2.2 （参考）GNU ツールチェインで当たる問題と回避策
`getrandom` 0.3 以降は Windows で `raw-dylib` を使い、GNU ツールチェインではリンク時に
`dlltool` と、そこから呼ぶアセンブラ `as.exe` が要る。rustup の self-contained には `as.exe` がないので
`error calling dlltool 'dlltool.exe': program not found` になる。

ローカルでは getrandom の旧バックエンド（advapi32 の `RtlGenRandom`、通常のリンク）を使う：
```bash
# Git Bash
export RUSTFLAGS='--cfg getrandom_backend="windows_legacy"'
cargo test --workspace
```
```powershell
# PowerShell
$env:RUSTFLAGS = '--cfg getrandom_backend="windows_legacy"'
cargo test --workspace
```
- `RUSTFLAGS` を変えると全体が再ビルドされる
- この設定は**リポジトリに入れていない**（CI の MSVC / Linux では不要で、既定のバックエンドを使う）

### 2.3 MSVC ツールチェインに切り替える（実施済み）
回避策なしでビルドできるようになり、CI の Windows と同じ構成になる。
```powershell
# Visual Studio Build Tools（C++ ビルドツール）を導入（管理者、数 GB）
winget install --id Microsoft.VisualStudio.2022.BuildTools --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"

# 既定のホストを MSVC に切り替え、固定版を入れる
rustup set default-host x86_64-pc-windows-msvc
rustup toolchain install 1.100.0

# 既定のツールチェインも MSVC 版にする
# （set default-host は「これから入れる版」の種類を変えるだけで、既定のツールチェインは GNU のまま残る。
#   リポジトリ内は rust-toolchain.toml で MSVC 版が選ばれるが、リポジトリ外の rustc は GNU のままになる）
rustup default 1.100.0-x86_64-pc-windows-msvc

# 不要になった GNU 版を削除
rustup toolchain uninstall stable-x86_64-pc-windows-gnu 1.100.0-x86_64-pc-windows-gnu

# 確認（host: x86_64-pc-windows-msvc になっていること）
rustc -vV
```

---

## 3. WSL2（Ubuntu 24.04）

- 性能計測（`ENGINE_SURVEY.md` §3.2）は WSL2 で行った。gcc と rustup（rustc 1.98.1）が入っていた
- **WSL からは crates.io に接続できなかった**（`transfer too slow ... download of config.json failed`）。
  Windows 側で `cargo vendor` した依存を WSL にコピーし、`--offline` でビルドした
- 原因は未調査（WSL のネットワーク設定・プロキシ・DNS のどれか）。WSL を常用するなら確認が必要

---

## 4. Node・Python（版の固定）

| 道具 | 版 | 固定している場所 |
|---|---|---|
| Node.js | 24.18.0 | `.github/workflows/*.yml` の `NODE_VERSION`、`tools/difftest-majiang/node/package.json` の `engines` |
| @kobalab/majiang-core | 1.4.1 | `tools/difftest-majiang/node/package.json`（完全一致）＋ `package-lock.json` |
| Python | 3.12.10 | `.github/workflows/ci.yml` の `PYTHON_VERSION` |
| RiichiEnv（参考・隔離環境のみ） | 0.4.12（PyPI）／ d14ff66（GitHub） | 本体には入れない（D-010）。三麻の差分テストを作るときにこの版で隔離環境を作る（2026-12-18 に 0.4.11／0ee1236 から上げた。D-173） |

### 差分テストをローカルで回す
```bash
cd tools/difftest-majiang/node && npm ci && cd ../../..
cargo run --release -p difftest-majiang -- --cases 20000 --seed 20261122 --out difftest-out
```
- 層は2つ：シャンテン数・待ち（`--cases` 件）と、和了・点数（`--hora-cases` 件、既定は `--cases` と同じ）
- 結果は `difftest-out/summary.json`。不一致は最小化して `failures.jsonl`・`hora_failures.jsonl` に書く

- 四麻の局単位（`--game-cases N`、既定は `--cases / 500`）：ボット同士の半荘を majiang-core の `Dev.Game` で再生して比べる。結果は `game_failures.jsonl`

### RiichiEnv との三麻の差分テスト（隔離した venv）
```bash
python -m venv .venv-riichienv          # リポジトリの直下（.gitignore 済み）。本体の依存には入れない（D-010）
.venv-riichienv/Scripts/python -m pip install -r tools/difftest-riichienv/harness/requirements.txt   # Linux は bin/python
cargo run --release -p difftest-riichienv -- --cases 20000 --game-cases 200 --seed 20261122   --python .venv-riichienv/Scripts/python --out difftest-riichienv-out
```
- 結果は `difftest-riichienv-out/summary.json`（層ごとの比較・除外・不一致、変換表の件数）。不一致は `*_failures.jsonl`
- 変換表に当たった手の例（`conversions.jsonl`）は `fixtures/difftest-riichienv/` に写して回帰テストにする
- **RiichiEnv との既知の違い**（どちらかの誤り・定義の違いで、差分テストが落ちないように当てはめるもの。`summary.json` の `shanten_converted`・`hora_converted` に件数が出る）。足すときは、形を狭く決め、理由と出典（見つけた run・確かめ方）とテストを付けてここに足す：

| 名前 | 層 | 形 | 理由・出典 | 確かめ |
|---|---|---|---|---|
| `count_aware_*` | 手牌 | RiichiEnv のシャンテン数が、手の中の 4 枚目を待ち・面子に数えない値 | 定義の違い（D-018） | `tests/conversions.rs`（`fixtures/difftest-riichienv/conversions.jsonl`） |
| `same_points_other_reading` | 和了 | 片方が役満、もう片方が数え役満（13 翻以上）で、支払いが同じ | 同じ手の別の取り方で、点は同じ | `main.rs` |
| `tenhou_win_tile` | 和了 | 親の天和で、RiichiEnv の答えがツモ牌を和了牌にした値と同じ | RiichiEnv は国士無双だけ十三面、ほかはツモ牌で数える。本PJ は best（I-4） | `main.rs` |
| `kazoe_over_suuankou_tanki` | 和了 | こちらの役が**四暗刻単騎だけ**（役満）、RiichiEnv が役満でない数え役満（13 翻以上）で、こちらの支払いの方が多い。**しかも、ドラ表示牌を 1 枚にし裏ドラ・抜きドラ・赤を外した同じ手で、RiichiEnv の答えがこちらと同じ四暗刻単騎になるときだけ**。暗槓は条件にしない（オーナー 2026-12-15 の (c)） | RiichiEnv 0.4.11 は点ではなく翻の数で読み方を選ぶ（役満 1 つを 13 翻、ダブルを 26 翻）ので、通常の読み方の翻が役満の翻と並ぶか超えると、四暗刻単騎ではなく数え役満を選ぶ（点は低い）。こちらは点の高い方を取る。見つけたのは nightly run 49234668262（2026-12-14）：4s 555s 666s 777s ＋ 8s の暗槓、4s のロン、立直・ドラ表示 5s 7s 5s・裏 6s 9s 7s。比べ方のルール（`double_special = true`、`main.rs` の hora_rules）でこちら四暗刻単騎 64000、RiichiEnv は清一色・一盃口・断么九・立直・ドラ・裏の 26 翻 32000（天鳳三麻の値ではこちらもシングル役満 32000）。測った表は下。純正九蓮・国士十三面などで同じことが起きたら、当てはめずに食い違いとして見え、そのとき足す | `hora.rs` の `kazoe_over_suuankou_tanki_is_narrow`（似た別の形を拾わない）、mj-core の `suuankou_tanki_dora.rs`（こちらの値）。nightly と同じ種（1797233471504541471）で和了の層 200 万件 |

`kazoe_over_suuankou_tanki` の測り（RiichiEnv 0.4.11 の `HandEvaluator3P.calc`、2026-12-15。手は上の例、子のロン、立直）：

| 形 | 通常の読み方の翻 | RiichiEnv の答え |
|---|---|---|
| 暗槓あり・ドラ表示 5s 7s 5s・裏 6s 9s 7s（nightly） | 26（ダブル役満の 26 と並ぶ） | 数え役満 32000 |
| 暗槓なし（8s は暗刻）・同じドラ | 26（並ぶ） | 四暗刻単騎 64000 |
| 暗槓あり・ドラを減らす（裏なし、表示 1〜2 枚など） | 26 未満 | 四暗刻単騎 64000 |
| 暗槓あり・ドラを増やす（表示 4 枚・裏 4 枚） | 31 | 数え役満 32000 |
| 暗槓なし・ドラを増やす | 29 | 数え役満 32000 |
| 暗槓あり・同じドラ・ツモ | 27 | 数え役満（親 16000・子 8000） |

翻が並んだときにどちらを取るかだけが暗槓で変わる（並ぶと、暗槓ありは数え役満、暗槓なしは四暗刻単騎）［推測：RiichiEnv の中の読み方の並びの順］
- 半荘の層（`--hanchan-cases N`、既定 0。D-142）：RiichiEnv の `3p-red-half` と局をまたいで並べて進め、局の始まりの状態（場・局・本場・供託・親・持ち点）、局の中（1局戦と同じ）、終局かどうか（西入・40,000 点・飛び・和了止め・聴牌止め）、終局の持ち点と順位を比べる。結果は `hanchan_failures.jsonl`。CI は 10 半荘、夜間は 300 半荘
- `--hanchan-override "<toml>"`：半荘の層のこちらのルールだけを上書きする（検出の確かめ用。例 `"[table]
extension_threshold = 30000"` なら西入の半荘で終局の判定が食い違う）

### RL 環境（mj-py、PyO3・maturin）
```bash
python -m venv .venv-mjpy                       # リポジトリの直下（.gitignore 済み）
.venv-mjpy/Scripts/python -m pip install maturin numpy   # Linux は bin/python
cd crates/mj-py && VIRTUAL_ENV=../../.venv-mjpy ../../.venv-mjpy/Scripts/maturin develop --release
../../.venv-mjpy/Scripts/python python/bench_random.py --tables 256 --threads 0 --seconds 15
```
- `cargo test --workspace` は Python なしで回る（PyO3 の部分は feature `python`。CI は `cargo check -p mj-py --features python` で通ることだけ確かめる）
- WSL では Windows の作業ツリーを `git archive` で写し、WSL の中の venv でビルドした（2026-11-29 は WSL から PyPI・crates.io に接続できた）

### RL の学習（python/mjrl、uv・PyTorch。D-057）
リポジトリの直下の `pyproject.toml` が uv workspace（`python/mjrl`）。`mj-py` は uv が maturin でビルドする。
```bash
python -m pip install --user uv                 # uv 0.13.10（2026-11-29 に入れた版）
python -m uv sync                               # .venv（リポジトリの直下）。PyTorch 2.14.1+cu130（Windows）／+cpu（Linux）
python -m uv run python -m mjrl.gpu_check       # GPU で正しく動くか（版・計算能力・CPU との一致・BF16 の速さ）
python -m uv run pytest python/mjrl/tests -q    # CPU で約 10 秒（tools/check.sh と CI の mjrl ジョブでも回る）
python -m uv run mjrl-train --config python/mjrl/configs/s1a.toml --max-minutes 60   # 学習（runs/s1a/）
python -m uv run mjrl-eval --run runs/s1a       # 評価（学習と別のプロセス。runs/s1a/eval_queue/ を待つ）
python -m uv run mjrl-plot --run runs/s1a       # グラフ（runs/s1a/plots/index.html）
python -m uv run python -m mjrl.watchdog --config python/mjrl/configs/s1a.toml --run-dir runs/s1a --hours 9   # 長い学習：見張り役が学習と評価を起動し、落ちたら再開（D-064）
python -m uv run python -m mjrl.vram_check      # VRAM があふれたらエラーで止まるか（学習の間は回さない）
```
- Rust（mj-py・mj-core など）を変えたら `python -m uv sync --reinstall-package mj-py`（mj-py の `src/**/*.rs` の変更は uv が自動で拾うが、ほかの crate の変更は拾わない）
- PyTorch は RTX 5080（Blackwell、計算能力 12.0、sm_120）に対応した CUDA 13.0 の版（`download.pytorch.org/whl/cu130`）。ドライバ 610.88（CUDA 13.3）で動作を確認した（RL_TRAINING §8.1）
- **VRAM を超えないこと**：Windows（WDDM）は VRAM が足りないと共有メモリ（RAM）に溢れさせ、エラーにならずに数十倍遅くなる。ゲーム・OBS・動画編集などのアプリも VRAM を使う（2026-11-29 は 4〜5GB）。学習は `gpu.memory_fraction`（既定 0.6）、評価は 0.15 に PyTorch の分を抑える。NVIDIA コントロールパネル（または NVIDIA Profile Inspector）の「CUDA - Sysmem Fallback Policy」を「Prefer No Sysmem Fallback」にすると、溢れる代わりにエラーで止まる（D-064。止まったら見張り役が再開する）
- **設定する実行ファイル**：uv の仮想環境の `.venv\Scripts\python.exe` は中継役で、本物の `C:\Users\tetsu\AppData\Local\Programs\Python\Python312\python.exe` を子のプロセスとして起動する。GPU を使うのは子の方（nvidia-smi で確認、2026-11-29）。設定は本物の python.exe に対して行う（念のため両方に）
- 確認（2026-11-29、`mjrl.vram_check`）：空き 14,985MB に対して 16.5GB を確保しようとすると、空きを 375MB 超えたところで `torch.OutOfMemoryError`（9.7 秒）。空きの範囲内の確保（11GB）は書き込み 264GB/秒。試運転（設定の前）はバッチ 2,048 でエラーにならずに遅くなった
- 止め方：Ctrl+C か `runs/<name>/STOP` を置く（チェックポイントを書いてから終わる）。同じ `--run-dir` で起動し直すと再開する。評価は `runs/<name>/STOP_EVAL`
- Windows で長い処理をバックグラウンドで止めるときは、子の python.exe も止まったかを確かめる（親だけ止まって GPU を握ったまま残ったことがある）。見張り役はプロセスを木ごと落とす（`taskkill /T /F`）
- **学習が動いている間のビルドとテストは Idle の優先度で回す**（cargo は `-j 4`。自分の作業フォルダのパスで絞った自分のプロセスにだけ掛ける。オーナー 2026-12-23）
- **push の検査が動いている間（`~/.mj-push-lock.checks/` に枠がある間）は、手元で全体のテストを回さない。自分の触ったファイルのテストだけにする**（d1、オーナー 2026-12-27）。検査の pytest 3 組（BelowNormal）が CPU を埋めると、Idle の手元のテストに順番が回らず、時間を測るテストが落ちる（12/26 15:08 の配信・12/27 11:19 のフィーバー。load.log）。全体のテストを回す前に `bash tools/wait_checks.sh` で枠が空くまで待つ（`--once` は見るだけで、検査中なら終了コード 1。`--timeout 秒`。`-- コマンド` で、空いたら続けて回す）。空いた直後に別の検査が始まることはある（枠を取っておく仕組みではない）
- 注：Idle で回すと、子のプロセスも Idle を受け継ぐ。`python/mjrl/tests/test_push_queue.py` の `test_the_check_and_its_children_run_at_a_lower_priority` は、push.sh の検査とその子が BelowNormal になることを確かめるテストなので、Idle の中で回すと落ちる（2026-12-23、子が Idle の 64 になった）。直した（commit 710f60aa）。どの優先度で回しても通る
- 見張り役の記録：`runs/<name>/watchdog.jsonl`（起動・終了のコードと理由・再開）、`events.jsonl` の `slow_update`（1更新の時間が直近の平均の2倍を超えた）

### 牌譜再生画面（web/、TypeScript・Vite・pnpm）
```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked   # crates/mj-wasm の wasm-bindgen と同じ版
corepack enable --install-directory ~/bin pnpm              # ~/bin が PATH にあること（pnpm 9.15.9、package.json の packageManager）
pnpm install
pnpm build:wasm                                             # web/packages/engine/pkg
pnpm --filter @mj/replay dev                                # http://localhost:5173 を開く
```
- コマンドはリポジトリの最上位（`package.json` のある所）で打つ
- PowerShell では Git Bash の `~/bin` が PATH にないので、`pnpm` の代わりに `corepack pnpm` と打つ（`rustup`・`cargo` の2行は同じ）
  ```powershell
  cd C:\Users\tetsu\mahjong-project
  corepack pnpm install
  corepack pnpm build:wasm
  corepack pnpm --filter @mj/replay dev
  ```
  `pnpm` だけで打ちたいときは、管理者の PowerShell で1回だけ `corepack enable pnpm`（`C:\Program Files\nodejs` に書き込むため管理者が要る）
- 画面：サンプルの牌譜を選ぶか、牌譜ファイル（`*.mjlog.jsonl`、全情報版・公開情報版）と注釈（`*.annot.jsonl`）を開く。URL で開くときは `?log=fixtures/rulebot.mjlog.jsonl&annot=fixtures/rulebot.annot.jsonl&kyoku=0&event=30&dev=1&seat=0`
- 操作：進む・戻る（← →）、前の局・次の局、局の選択、巡目のスライダー、自動再生（4段階の速さ）、開発者モード（全員の手牌）、下の席
- 検査：`pnpm typecheck`・`pnpm test`（table-model）・`pnpm build`・`cd web/apps/replay && npx playwright install chromium && npx playwright test`
- 牌譜の TS の型は `web/packages/log-types/src/generated`（mj-log から生成。手書きしない）。mj-log の型を変えたら `MJ_UPDATE_TS=1 cargo test -p mj-log --features ts --test ts_types`
- 画面のスナップショット：CI（ubuntu-24.04）で撮ったものだけを正とする（フォントで画素が変わる）。撮り直しは GitHub Actions の `web-snapshots` を手で起動 → 成果物 `replay-snapshots` を `web/apps/replay/tests/__screenshots__/` に置いてコミット（`gh workflow run web-snapshots.yml` → `gh run download <id> -n replay-snapshots -D web/apps/replay/tests/__screenshots__`）
- 見た目を変える直しで、写しも撮り直すとき（main を赤にしないため。オーナー 2026-12-23）：直しのコミットだけを仮のブランチ（例 `stream-legend-snap`）に push し（`git push origin <commit>:refs/heads/<ブランチ>`。pre-push の検査は飛ばさない。ci.yml は main への push でだけ動く）、そのブランチで `gh workflow run web-snapshots.yml --ref <ブランチ>` → `gh run download <id> -n replay-snapshots` で別の場所に落とす。今の写しとバイトで比べ、変わるはずの画像だけが変わり、その中でも変わるはずの所だけが変わっていることを確かめてから、その画像だけを直しのコミットと一緒にして `tools/push.sh` で main へ push する。終わったら仮のブランチを消す（`git push origin --delete <ブランチ>`。自分が作ったものと確かめてから）
  - **注意（2026-12-26 20:22 JST のこと）**：仮のブランチへの push の pre-push の検査で、仮のフォルダに git init・commit をするテスト（配信の `wasm.test.ts`）が、git がフックに渡す環境変数（`GIT_DIR` など）を受け継いで、リポジトリの git を相手に動いた。書き替わったもの：
    - 共有の `.git/config` の `core.bare = true`（学習のフォルダで git が止まった。12/26 中にオーナーの了解で `false` に戻した。戻す前の写しは手元にある）
    - 作業フォルダのブランチに、テストの 4 つの commit（作者 `t <t@example.invalid>`）と index
    - `.git/info/refs` ができた（20:22:11、テストの git の `update-server-info` の見込み。git の動きには響かないので残す）
    - リモートは変わっていない
  - 直し：`tools/check.sh` の始めで、`git rev-parse --local-env-vars` の環境変数を外す（D、92ff1440、test_push_queue.py にテスト）。**D が main に入るまでは、この仮のブランチの手順を使わない**
  - D（92ff1440）が main に入った後は、この仮のブランチの手順を使ってよい（オーナー 2026-12-27）
- 試験用の牌譜（`web/apps/replay/public/fixtures`）の作り直し：`cargo run --release -p mj-py --example replay_fixtures -- web/apps/replay/public/fixtures`（mj-py の自己対戦・RuleBot 同士・その公開情報版・注釈）

### 自己対戦の速さ
```bash
cargo run --release -p mj-core --example selfplay_bench -- --seconds 10 --mode single --threads 1
```

---

## 5. 片付け（Phase 0 の作業で作ったもの）
| 場所 | 内容 | 消してよいか |
|---|---|---|
| `C:\rbench` | RiichiEnv のベンチ用 venv、ビルド成果物、依存の vendor | 消してよい（ベンチのソースは `docs/research/bench/` に保存済み） |
| WSL の `~/rbench` | RiichiEnv のコピーとベンチ | 消してよい |
| `%USERPROFILE%\.cargo`, `%USERPROFILE%\.rustup` | rustup と Rust | 開発に使うので残す |

---

## 6. push 前の検査（pre-push フック）
main に失敗する状態を push しないため、push の前に CI と同じ検査を手元で回す（2026-11-28 から）。

```bash
# 1回だけ（リポジトリごと）。.githooks/pre-push を使うようにする
git config core.hooksPath .githooks

# 手で回すとき
bash tools/check.sh
```
- `tools/check.sh`：fmt → **速い確かめ**（キーの一覧の写しがそろっているか〔`tools/check_key_lists.py`、§6.2.3 の H2〕→ CI の組に漏れがないか〔`tools/ci_groups.py check`、§6.2.4〕→ 牌譜サンプルが最新か → ルールカタログが最新か → テスト対応表（`--strict`）→ 質問票の生成部分が最新か（`questions-check`）→ TS の型 → シナリオの一覧）→ clippy（`-D warnings`）→ `mj_py` を手元のコードから作る（下）→ テストを組み立てる → **cargo のテスト（cargo-nextest、8 本ずつ）と Python のテスト（`python/mjrl/tests`、CI と同じ 3 組）を同時に回す**（2026-12-16、§6.2.5。出力は `target/check-logs/`）。1つでも失敗したら止まり、push もされない。速い確かめを先にしたのは 2026-12-15（§6.2 の G）：そこで落ちるときに 1〜2 分で分かる（前は cargo test の後で約 11 分後）
- **回す段は、変えた所で選ぶ**（案 A、オーナー 2026-12-30）：
  - push.sh は、取り込んだ main の番号を `MJ_CHECK_BASE` で渡す。check.sh は、`tools/check_select.py` の表で、`BASE...HEAD` の変えた所から段（fmt・gen・ci・clippy・mjpy・rust・web・pytest・pydocs）を選ぶ。例：web だけなら gen・web、python だけなら gen・mjpy・pytest。Rust・rules・fixtures・tools と、表にない所は全部
  - 全部を回すのは、BASE がない時（pre-push のフック・手で `bash tools/check.sh` を回す時）と `MJ_CHECK_ALL=1` の時（例：`MJ_CHECK_ALL=1 bash tools/push.sh …`）。全部の検査は、push の後の CI と nightly
  - 消すだけの push（送る側の sha が全部 0）では、フックは検査を回さない
  - 作業フォルダの git push でフックが検査を回す時は、Idle の優先度（`nice -n 19`）・OMP/MKL 1・RAYON 2・cargo のテスト 6 本（決まっていればその値）。push.sh の push 用の作業フォルダ（`~/.mj-push-wt`）の中では今までどおり
  - 選んだ段と理由は、check.log の `== stages:` の行と、mj-push-log の `stages=`・`reason=` に残る
  - **手元で飛ばした段が CI か nightly で落ちたら、すぐ直し、その落ち方を捕まえる行を表に 1 本足す**（テストも付ける）
- **`mj_py` は検査のたびに手元のコードから作る**（2026-12-13）：`target/check-mj-py/` に置き、Python のテストにだけ `PYTHONPATH` で使わせる。uv は `mj-core` などの変更では `.venv` の `mj_py` を作り直さないので、古いエンジンのまま D-147 の A テストが通ることがあった。`.venv` は入れ替えない（動いている学習が読み込んでいることがある）ので、手で `uv run` するときは今までどおり `uv sync --reinstall-package mj-py` が要る。変更がなければ 0.2 秒、`mj-core` を変えた後で 9 秒［実測：2026-12-13、CPU はほかの作業で混んだ状態］
- CI にだけあるもの：majiang-core・RiichiEnv との差分テスト（Node・Python の環境が要るため。手元で回す手順は §4）。push ごとの CI は ubuntu だけで、同じ中身の Windows の check は nightly（§6.2.4）
- 時間の目安：変更がなければ数十秒、全体の再ビルドが要るときは数分［実測：2026-11-28、Windows ネイティブ］
- フックを飛ばす `git push --no-verify` は使わない（CLAUDE.md「運用のルール」）

### 6.1 push の順番待ち（`tools/push.sh`、オーナー 2026-12-13。案 B は 2026-12-15）
同じ main に複数のセッションが push する。検査の間にほかが push すると断られてやり直しになるので、**main への push は `tools/push.sh` で行う**（`git push` を直接使わない）。

```bash
bash tools/push.sh --name フィーバー crates/mj-core docs   # 名前は省くと作業フォルダの名前。後ろは触ったファイル・フォルダ（省ける）
bash tools/push.sh --dry-run                                # 取り込みと差分の確かめだけ（検査と push はしない）
bash tools/realign.sh [--wip]                               # push の後に、作業フォルダのコミットを main に合わせる
```
**push のまとめ方**（オーナー 2026-12-27）：push.sh は 1 回ごとに、待ち（2026-12-27 は 0〜75 分）・検査（17〜20 分）・CI（12〜25 分）がかかり、中身が 1 行の直しでも同じだけかかる。小さな push が続くと、検査の枠とメモリを取り合い、main が進むたびに、待っている人の検査のやり直しも起きる。そのため：
- ほかのセッションに影響を与えない文書の直し（自分の持ち物の記録・説明・本文の書き足しなど）は、それだけで push.sh を呼ばずに、次のコードの push に一緒に入れてよい
- 次のものは、ためずに、すぐ push する：ほかのセッションに影響を与える文書の直し（DEV_SETUP・CLAUDE.md・LOG_FORMAT・GAME_PROTOCOL など、ほかのセッションが読んで従うもの）／ほかのセッションが待っている直し（ほかの push を止めている穴の直しなど）／学習の長い run の前に入れておきたいコード／CI が赤の時の直し

**案 B（2026-12-15）：検査は鍵の外で、セッションごとの push 用の作業フォルダで回す。** push するのは起動したときの HEAD のコミットだけなので、push.sh が動いている間も自分の作業フォルダで作業を続けてよい。
1. **push 用の作業フォルダ**を用意する：`~/.mj-push-wt/<作業フォルダの名前>-<作業フォルダの道の印 8 桁>`（`git worktree`。作業フォルダごとに 1 つで、次からも使い回す。`target/` と `.venv/` が残るので 2 回目からは速い）。置き場の空きが 12 GB（`MJ_PUSH_DISK_MIN_GB`）に足りなければ止まる。その場所にこのリポジトリのものでないフォルダがあれば、消さずに止まる（中を確かめて移す）
2. 最新の main を取り込む：push 用の作業フォルダに起動したときの HEAD を取り出し（前の中身は `reset --hard`・`clean -fd` で捨てる。`target/`・`.venv/` は git に入らないので残る）、`origin/main` の上に載せる（rebase）。ぶつかったら元に戻して止まる（作業フォルダはそのまま）。fetch は同じリポジトリの作業の木どうしでぶつかることがあるので 3 回までやり直す
3. push するコミットとファイルを表示し、**自分のコミットにないファイル**、触ったファイルを書いたときは**それ以外のファイル**が差分にあれば止まる。コミットしていない変更があっても止めない（push には入らない、と知らせる）
4. **検査の枠と空きメモリを待って、鍵の外で検査する**：同時に検査するのは 2 人まで（`~/.mj-push-lock.checks/1`・`2`。`MJ_PUSH_MAX_CHECKS`）。**枠も番号札で着いた順**（オーナー 2026-12-16。`~/.mj-push-lock.checks.queue/`、形は 5. の札と同じ。前は空いたときに先に見に来た人が取り、先に待っていた人が抜かれた）。枠を待つ間に main が進んでいたら、検査の前に取り込み直す（2.・3. をもう一度）。**空きメモリの決まり（P1、オーナー 2026-12-16、§6.2.5）：8 GB（D-167 で残す分）＋ 11 GB（検査 1 つの一番大きいとき。push.sh の `CHECK_PEAK_GB`）× 検査の数（今動いている検査 ＋ 自分）以上あるときに始める**。1 本目は 19 GB、2 本目は 30 GB。足りなければ、枠を持たずに札の先頭で待つ。**検査の間も 2 秒ごとに空きを見張り、9.5 GB（8 ＋ 余裕 1.5）を割ったら検査を木ごと止め、枠（と、持っていれば鍵）を返し、空いたら取り込みからやり直す**（5 回まで。main が進んだ回数には数えない）。2 つ同時のときは後から始めた方が先に止まり、先の検査は 15 秒たっても足りないとき・8 GB を割ったときに止まる。先の検査の見張りは 2 秒ごとに検査の枠のフォルダの `owner` も読み、後の検査が最後に見えた時刻を残す。空きの減りを見た時にその時刻から 15 秒（`MEM_GRACE`）の内なら、後の検査がもう止まって枠を返していても待つ（オーナー 2026-12-23。CI 50976206568〔2026-12-22 13:55 JST〕で、後の検査が先に止まって枠を返した後に先の検査が初めて減りを見て、両方が止まった）。止めるのは自分の検査だけ。検査は push 用の作業フォルダの `tools/check.sh`。検査の前と後で作業フォルダに git に入っていない変更がなければ、検査した中身の印（`tree` の値）を push 用の作業フォルダの git の所（`mj-checked-tree`）に書く
   - **検査は低い優先度（Windows の BelowNormal）で回す**（オーナー 2026-12-17）。検査は 10.7 → 13.2 分に延び、重なった学習の 1 更新は 162 → 107 秒（実測、各 1 回）
   - **検査の記録は `~/.mj-push-wt/<作業フォルダの名前>-<印>.logs/` に回ごとに残る**（20 回ぶん）。落ちたら、そこの `check.log` と `pytest-*.log`・`rust.log` を見る
   - **検査の間の負荷の記録 `load.log`**（案 D、オーナー 2026-12-26。**待ちは増やさず、検査も止めない**）：検査の間、**30 秒ごと**（`MJ_PUSH_LOAD_POLL`）に PC 全体の負荷を 1 行書く。
     検査の始まりにすぐ 1 回目を書く。1 回分を取るのに 2 秒の間をはかるので、行の間は 30 秒より少し長い（PowerShell の起動を含め 1 回 3〜4 秒）
     - 形：`2026-12-26 15:11:27 cpu=100% free=20584MB commit=41236MB top=python(63192,2017%,BelowNormal,mahjong-learn-w2) python(58512,109%,BelowNormal,mahjong-fever-f12-e90c9066) obs64(2840,10%,Normal,?) … mem=python(62688,8.37GB,mahjong-learn) …`（名前は形の例）
       - `cpu`：PC 全体の CPU の使用率（Windows は `Win32_Processor.LoadPercentage` の平均、Linux は `/proc/stat`）。`free`：空きメモリ（MB。push.sh の見張りと同じ値）
       - `commit`：OS のコミット済み（MB。Windows は `Win32_OperatingSystem` の `TotalVirtualMemorySize − FreeVirtualMemory`、Linux は `/proc/meminfo` の `Committed_AS`）。`mem`：作業セット（Linux は RSS）の大きいプロセスの上から 5 つ、`名前(PID,GB,作業フォルダの名前)`。どちらも取れなければ `?`（オーナー 2026-12-27。空きが少ないのに、プロセスの作業セットの合計で説明できない分の手がかり）
       - `top`：その 2 秒の間に CPU を多く使ったプロセスの上から 5 つ。`名前(PID,1 コアを 100 とした %,優先度,作業フォルダの名前)`（論理 24 個の PC なら、全部を使うと 2400%）。
         優先度は Windows の `PriorityClass`（`Normal`・`BelowNormal`・`Idle` など。読めない・空なら `?`。2026-12-26 の追い足しの前は空の欄が出た）。
         **作業フォルダの名前**（2026-12-26 の追い足し、オーナー）：どのセッションのプロセスかを見るため。コマンドの行の引数の道、exe の道の順に見て、道を上にたどり `.git` のある一番近いフォルダの名前だけを書く
         （`mahjong-learn-w2`・`mahjong-fever-f12`・`mj-game`・`mj-front` など。push 用の作業フォルダは `~/.mj-push-wt/` の下の名前〔`mahjong-fever-f12-e90c9066` のように印が付く〕）。
         道がなければ親のプロセスを見る（4 代まで。venv の python.exe は本物の python を子として起動するため）。取れなければ `?`（OS のプロセス・作業フォルダの外のプログラムなど）。コマンドの行そのものは写さない。
         Linux は `/proc/<PID>/cwd` から上にたどる。守られたプロセス（Defender の msmpeng など）は CPU の量が読めないので出ない。
         Linux（CI のテスト）は `ps` の %CPU（起動からの平均）と `nice`
     - 取れなかった回：`cpu=? free=…MB top=? 取れませんでした（理由）`。それでも検査は続ける
     - **検査が落ちたとき**は、終わりの報告（push.sh の出力）に、`load.log` の終わりの前の 3 回と、CPU が一番高かった回を写す。落ちたテストの時刻（`check.log`・各ログ）と並べて読む。
       落ちた所の前後で `cpu` が高く、`top` に検査の外のプロセス（ほかのセッションのテスト・学習など）が多ければ、重なりで遅れた揺れの見込みが高い［推測の目安］
     - 記録のプロセス：Windows は PowerShell の 1 つのプロセスの中で繰り返す（bash で繰り返すと、止める合図が fork の途中に当たったとき、できかけの子が残る。2026-12-26 のテストで残った）。
       起動すると自分の PID と起動した時刻を `load.id` に書き、push.sh は検査の終わり（落ちた時・メモリで止めた時・Ctrl+C／TERM を含む）に、その PID の今の起動した時刻が同じかを
       確かめてから木ごと止める（`taskkill /T`。止めたら `mj-push-log` に `load_stopped=<PID>`）。確かめられなければ止めずに「注意：…」と出す。Linux は bash の繰り返しを `/proc/<PID>/stat` の起動した時刻で確かめて止める
     - CPU の重なりを待つ形（始める前に CPU を見る〔B〕・重い作業の名札〔C〕）は、この記録で数字が集まってからオーナーが決める
     - **待った時間**（オーナー 2026-12-30）：`mj-push-log` には、`slot_wait`（枠を待った秒。順番と空きメモリ）・`mem_wait`（そのうち空きメモリを待った秒）・`lock_wait`（鍵を待った秒。検査の前に鍵を取った時は `lock_wait=N before_check`）も残る
     - **初めての重い時の数字**（フィーバーの push、533d3824、検査 12/26 15:01:26〜15:21:41 JST、`load.log` 37 行。作業フォルダの名前の欄の前の形）：
       37 行のうち 30 行が `cpu=96%` 以上、空きは 18543〜26970 MB。CPU を多く使っていたのはどれも BelowNormal の python（63192 が最大 2046%、47332 が最大 1846%、
       58512・60544・64500 が最大 900〜1100% ほど）と、BelowNormal の node・テストの exe。ふつうの優先度で目立ったのは chrome（46416、最大 34%）・obs64（2840、7〜17%）・claude（7836、最大 20%）だけ。
       アドバイザーの読み［推測］：(1) ふつうの優先度で CPU を埋めていたプロセスは、この回にはない（「ふつうの優先度の誰かが埋めている」という前の見立ては、この回では外れ）。
       (2) 15:01:53 ごろに同時に出た python 3 つ（58512・60544・64500）は、フィーバー自身の検査（check.sh の pytest 3 組）の見込みが高い（作業フォルダの名前の欄で、次から確かめられる）。
       (3) 2000% 前後の python は、1 つのプロセスが論理 24 コアのうち 20 コア分を使っていた形で、torch などが使えるコアを全部使う設定で動いていた見込み。
       (4) 元が「同じ優先度の中で 1 つのプロセスがコアを全部取る形」なら、優先度の決まりだけでは防げない。どう防ぐか（検査・テストの中で使うコアの数を決めるなど）は、
       作業フォルダの名前の欄で数字が集まってからオーナーが決める（今は作らない。オーナー 2026-12-26）
5. **番号札を取って、着いた順に並ぶ**（オーナー 2026-12-14）：`~/.mj-push-lock.queue/` に札（名前は「着いた時刻〔ナノ秒、19 桁〕-PID」、中身は名前・作業フォルダ）を置く。生きている札のうち一番前の人だけが鍵を取りに行き、ほかは 15 秒ごとに見て待つ
6. 鍵 `~/.mj-push-lock`（リポジトリの外。`owner` に名前・作業フォルダ・PID・時刻）を取る。**main が検査の時から進んでいなければ push する**。pre-push フック（`.githooks/pre-push`）は、push する中身が検査の印と同じ `tree` なら検査を飛ばす（`--no-verify` とは違い、検査していない中身は通らない）。**main が進んでいたら、鍵を返して 2. からやり直す**（取り込み直して検査し直す。3 回まで）。鍵を持つのは fetch と push の間だけ。**ただし 3 回目は、先に鍵を取って持ったまま検査する**（オーナー 2026-12-16）：その間は main が進まないので、検査が通れば必ず入る。ほかの push は検査 1 回ぶん待つ。鍵を持って枠を待つことはあるが、枠を持って鍵を待つことはないので、待ち合って止まることはない
7. 成功でも失敗でも、Ctrl+C・TERM で止めても、鍵・札・検査の枠を返す。止めたときは、先に検査と push をプロセスの木ごと止める（Windows は `taskkill /T`）
8. push の後、作業フォルダのコミットを main に合わせるには `bash tools/realign.sh`：fetch して `origin/main` の上に rebase する。push したコミットは同じ中身なので落ち、push.sh の間に足したコミットは残る。書きかけがあると止まる。`--wip` を付けると、書きかけを仮のコミットにしてから合わせ、後で仮のコミットを外す（書きかけは「add していない変更」に戻る）。**`git stash`・`rebase --autostash` は使わない**（stash はリポジトリに 1 つで、全部のセッションの作業フォルダ〔同じリポジトリの作業の木〕で共有される）
- **後ろの引数は「差分に入ってよいファイル・フォルダの一覧」**：push するコミットの差分にこの一覧の外のファイルがあれば止まる。複数のコミットを push するときは、全部のコミットで触ったファイルを並べる（例：`git diff --name-only $(git merge-base HEAD origin/main)..HEAD`）
- **止めるときの注意**：止めるのは自分が起動した push.sh だけ（記録した PID で。プロセスの木ごと）。強制終了や電源断で札・検査の枠・鍵が残っても、持ち主の PID が生きていなければ、後の人が見つけて外す。手で消すのは、持ち主の PID が生きていないことを確かめてから
- **push.sh の終わりの合図**（2026-12-18）：終わったと見てよいのは、**push.sh のプロセスが終わった時だけ**。終了コードは 0（push した、または push するコミットがない）、1（止まった。最後の方に「止まります：…」）、129・130・143（HUP・INT・TERM で止められた。「途中で止められました」）。**「鍵を返しました」の行は終わりの合図ではない**：検査の間に main が進んだ時、先を越された時、3 回目の検査の途中で空きメモリが減った時は、鍵を返してから取り込みと検査をやり直すので、途中で出る（例：19:50:49 に出た後、20:20:33 に push）。鍵を持たずに終わる時（push するコミットがない、鍵を取る前に止まった）は出ない。push.sh の後に続けて何かをするときは、同じシェルで `bash tools/push.sh …; rc=$?` と続けて書くか、裏で動かしたプロセスの終わり（Claude Code の裏の仕事の終わりの知らせ）を待つ。ログの行だけを見て待つ仕掛けは使わない。ログで待つときは、**行の頭が「`[push 時刻] 終わりました（終了コード`」で始まる行**を待つ（行のどこかに「終わりました」があるかで待つと、push するコミットの説明の文に引っかかる。実例：2026-12-18、フィーバーの待ちの仕掛けが、push.sh が表示した自分のコミットの説明の文「…最後に必ず「終わりました（終了コード N）」の 1 行を書く…」で、検査の途中に終わったと見た）
- **古い取り出し（作業フォルダ）の push.sh**：push.sh は各セッションの作業フォルダの写しが動く。**案 B の動き（鍵の外の検査・作業を続けてよい）は、新しい push.sh を取り込んだセッションだけ**。古い push.sh は今までどおり鍵を取ってから作業フォルダで検査するので、取り込むまでは push.sh が動いている間に作業フォルダを書き替えない。古い push.sh も同じ札・鍵に並ぶ（検査の枠は数えない。空きメモリの待ちが代わりに効く）。検査の枠の札（2026-12-16）より前の push.sh は枠の札に並ばないので、全部のセッションが取り込むまでは抜かれることがある。P1 より前の push.sh は空き 15 GB で始め、検査の間の見張りもしない（新しい push.sh は、それを検査 1 つとして数える）
- **古い鍵**：40 分を過ぎ、持ち主のプロセスがもうなければ、待っている側が自動で外す。生きていれば外さずに知らせる
- **小さなコミットを何度も push しない**：コミットは小さく分け、作業のひとまとまりで 1 回 push する
- 長くかかるので、セッションからは裏で動かす。**push を始めたら、push.sh と CI の見張りを裏で回したまま報告して止まる**。CI が赤のときは、自分の持ち物なら次の作業より先に直し、持ち物の外・どちらのせいか分からないときは落ちたテストの名前と run の番号を報告する（CLAUDE.md「運用のルール」、オーナー 2026-12-15）
- push 用の作業フォルダの git の記録は、リポジトリの git の所（`C:/Users/tetsu/mahjong-project/.git/worktrees/`）に足される（ほかのセッションの作業フォルダと同じ）。要らなくなったら `git worktree remove <道>`（自分のものだけ）
- テスト：`python/mjrl/tests/test_push_queue.py`（仮のリポジトリで、2 つ同時〔鍵の外で検査が重なる〕、検査の枠は 2 人まで、空きメモリの待ち〔1 本目 19 GB・2 本目 30 GB〕、検査の間に空きが減ったら止めてやり直す〔2 つのときは後の方から、鍵を持っていれば鍵も返す〕、push 用の作業フォルダの使い回し、ディスクの不足・別のフォルダで止まる、検査の間の作業と realign、検査していない中身はフックが検査する、検査の失敗、途中で止める〔検査も止まる〕、古い鍵、ぶつかり、先を越される〔検査し直す〕、3 回目は鍵を持ったまま検査して必ず入る、枠は着いた順で死んだ人の札は飛ばす・枠を待つ間に main が進んだら検査の前に取り込み直す、枠を待つ間に止めた人の札が残らない、3 つが時間をずらして着いた順に push する、待っている間に止めた人の札が残らない、死んだ人の札を消す、1 つのリポジトリの 2 つの作業の木から同時に push・realign〔stash を使わない〕。Windows と Linux〔CI〕の両方で回る、検査の間の負荷の記録〔行が書かれる・取れなくても検査は止まらない・記録のプロセスが固まっても検査の終わりに木ごと止まり残らない・落ちた時の報告に負荷が出る・本物の記録で形のとおりの行〕）

### 6.2 CI の時間（測りと案、オーナーの依頼 2026-12-15。作るのはオーナーが案を決めてから）
的：push ごとの CI（`.github/workflows/ci.yml`）が、始まってから全部終わるまで 10 分くらい。確かめる中身は減らさない（push ごとに回さなくするものは nightly か手で起動する形に移す）。

#### 6.2.1 測り（gh で CI の記録を読んだだけ。2026-12-15）
- 元：`gh run list --workflow ci.yml --branch main --event push --limit 40` の緑の 29 回（2026-12-14 04:00〜22:13 UTC）の、仕事（job）と手順（step）の始まり・終わりの時刻。手順の中の内訳は run 49401586761 の記録（`gh api .../actions/jobs/<id>/logs`）
- **run 全体（push から最後の仕事の終わりまで）：中央値 20.4 分**（最短 18.1、最長 40.5）。仕事は 4 つが同時に始まる（待ちは中央値 0.1 分）

| 仕事 | 中央値（分） | 最短〜最長 | 一番長い手順 |
|---|---|---|---|
| web (ubuntu-24.04) | **19.8** | 17.5〜22.8 | Playwright 17.5（そのうちブラウザの入れ 0.4、テスト 17.0） |
| check (windows-2025) | 18.6 | 13.1〜23.7 | cargo test 14.8 |
| check (ubuntu-24.04) | 15.5 | 11.5〜19.5 | cargo test 12.8 |
| mjrl (ubuntu-24.04) | 11.8 | 9.3〜17.3 | pytest 11.0 |

- **一番長い仕事が全体を決めている**：29 回のうち 21 回は web、8 回は check (windows) が最後に終わった
- 手順の中央値（0.2 分以上のもの）：check ubuntu ＝ cargo test 12.8・RiichiEnv の差分テスト 0.9・majiang-core の差分テスト 0.3。check windows ＝ cargo test 14.8・RiichiEnv 1.0・majiang-core 0.5・テスト対応表 0.4・clippy 0.2。web ＝ Playwright 17.5・型検査と単体テスト 1.4・WASM の組み立て 0.2。mjrl ＝ pytest 11.0・uv sync 0.3
- **cargo test の中**（run 49401586761）：テストの組み立てはキャッシュが効いて ubuntu 14 秒・windows 43 秒。残りはテストを回す時間で、テストの実行ファイル（52〜55 個）は **1 つずつ順に**回る（1 つの中だけが並ぶ）。合計 ubuntu 602 秒・windows 1110 秒。長いもの（ubuntu／windows、秒）：`mj-features` の `obs_x` 131／254、`mj-wasm` の単体テスト 109／200、`rebuild_seat_log` 99／172、`observation` 50／88、`d147_obs_ignores_tsumogiri` 31／52、`mj-py` の単体テスト 30／52、`mj-core` の単体テスト 28／49、`f11c_kan_draws` 20／40。windows は同じテストが ubuntu の約 1.8 倍
- **Playwright の中**（同じ run）：621 本のうち 458 本が通り 163 本は飛ばす、**2 workers**（ランナーの 4 コアの半分。Playwright の既定）。テストの時間の合計 1433 秒（pc 708・phone 177・stream 279・stream-720 237・stream-perf 32）。長いファイル：`replay.spec.ts`（phone 131・pc 127）、`game-layout-stable` 89、`game-fixed` 85、`stream.spec`（stream 85・stream-720 77）、`drawn` 80、`game-hanchan` 80、`game` 75
- pytest の中は `-q` の記録に時間がない（未実測。手元で `--durations` を取るのは作るときに）
- **キャッシュ**：Rust（`Swatinem/rust-cache`）は効いている（依存は組み立て直さず、組み立てるのはワークスペースの 16 個だけ）。npm（majiang-core）も効いている。Playwright のブラウザは毎回落とす（23 秒）。uv はキャッシュなし（`enable-cache: false`）だが uv sync は 0.3 分。pnpm install は 3 秒。**キャッシュで縮むのは合わせて 1 分に届かない**
- **赤の記録**（ci.yml の全 276 回、2026-11-21〜）：赤 42 回のうち web 30・mjrl 6・mjrl と web 3・check の両方の OS 2・check (ubuntu-latest) 1（2026-11-21 の setup-python。OS の版を固定して直った）。**check が Windows だけで赤になったことは 0 回**。最近の web の赤 10 回は、どれも続けて同じテストが落ちている（直すまでの赤で、たまたまの落ちではない）
- Windows でしか出なかった不具合（git log・DECISIONS から）：D-147 の rollout の値は Linux で回すたびに揺れるので Windows だけで比べる（42ffecc、run 47557164784。pytest で、CI の mjrl は ubuntu だけなので手元の check.sh でだけ回る）。字の幅が OS で違う（c5d24bb・9f23bb8。Playwright で、CI は ubuntu だけ）。どちらも CI の check (windows) では捕まっていない
- push の中身（ci.yml の push の run を続けて 120 回、隣どうしの差分）：119 回のうち docs（生成する md・サンプル以外）だけ 15 回、Rust（crates・rules・fixtures・Cargo）を変えた 43 回、web 53 回、Python 44 回。Rust も Python も変えず web だけ 39 回
- 手元の check.sh：作業フォルダで約 19.5 分（cargo test 10.6・pytest 8.6〔2026-12-15、ほかの組み立てと同時〕）。順番は mj_py → fmt → clippy → cargo test → カタログ・対応表・質問票 → TS の型 → シナリオ → 牌譜サンプル → pytest。**速い確かめ（カタログ・サンプル）が cargo test の後にあるので、そこで落ちると約 11 分後に分かる**（F1-4 の 1 つ目の区切りの push で 2 回あった）

#### 6.2.2 案（減る時間・見落としが増える危険）
時間は 6.2.1 からの見積もり［推測］。GitHub のランナーは 4 コア（Playwright の 2 workers から）。

| 案 | 中身 | 減る時間（見積もり） | 見落としが増える危険 |
|---|---|---|---|
| **A. Playwright を分けて並べる** | web を「組み立て（WASM・型検査・単体テスト・アプリ）」と、Playwright を `--shard=i/4` で 4 つの仕事に。`stream-perf`（一人で回す重さのテスト）は 5 つ目の仕事で `--project stream-perf --no-deps`（nightly の形）。組み立ての成果物（`dist`・WASM）を artifact で渡すか、各 shard で組み立て直す（3 分） | web 19.8 → **7〜8 分**（テスト 1433 秒 ÷ 4 shard ÷ 2 workers ≒ 3 分 ＋ 用意 3 分 ＋ 偏り） | なし（同じテストを全部回す）。shard の分け方はファイル単位なので偏りが出る［推測］。テストの設定（`playwright.config.ts`）は変えない（持ち物の外） |
| **B. cargo test を並べる** | (B1) `cargo-nextest`（版を固定して入れる）で、実行ファイルをまたいでテストを並べる。doctest は nextest が回さないので `cargo test --doc` を別に。(B2) check を 2〜3 の仕事に分け、重い実行ファイル（`obs_x`・`mj-wasm`・`rebuild_seat_log`・`observation`）を別の仕事に | check ubuntu 15.5 → **6〜8 分**（B1。一番長いテスト 1 本の長さで決まる。1 本ごとの時間は未実測） | B1：テストが 1 本ずつ別のプロセスになる（共有の状態に頼るテストがあれば変わる。ないはず［推測］）。B2：分け方の書き漏れでテストが回らなくなる → 「どの仕事にも入らない実行ファイルがない」ことを確かめる手順を足す |
| **C. Windows の check を nightly に** | push ごとは ubuntu の check だけ。Windows の check（cargo test・差分テストの全部）は nightly と手で起動する形へ。根拠：276 回で Windows だけの赤は 0 回、Windows のコードは push の前に必ず手元の check.sh（Windows）で cargo test・pytest が回っている。Windows でしか出なかった不具合（D-147 の rollout・字の幅）は CI の Windows の check では捕まっておらず、手元で捕まっている | 全体の時間を決める仕事の 1 つ（18.6 分）が消える | 手元の check.sh にない Windows の確かめ（差分テスト 2 つ）が push ごとに回らなくなる → nightly で翌朝に分かる。手元と CI の違い（まっさらな取り出し）による Windows の不具合は 1 日遅れる |
| **C'. 差分テストを減らす（C をしないとき）** | push ごとは ubuntu で 20,000 件、Windows は 2,000 件にし、Windows の 20,000 件は nightly へ | 1.5 分くらい（差分テストは 2 つの OS とも 1.5 分に満たない） | 小さい。ただ縮むのは 1.5 分なので、10 分の的には効かない |
| **D. 関係のない仕事を回さない** | 変わったファイルで仕事を選ぶ（`dorny/paths-filter` を版で固定）：docs（生成する md とサンプルを除く）だけなら check・mjrl・web を回さず fmt だけ。web は `crates/**`・`Cargo.*`・`rules/**`・`fixtures/**`（mj-wasm を通してエンジンに頼る）・`web/**`・`docs/spec/samples/**`・`pnpm-*` のどれかが変わったとき。mjrl は `crates/**`・`python/**`・`pyproject.toml`・`uv.lock`・`rules/**`・`fixtures/**`。check は `web/**` だけの変更では回さない。どれも ci.yml の変更では全部回す | 時間は縮まない（変えた所の仕事は今までどおり回る）。docs だけの 15/119 回と web だけの 39/119 回で、ランナーの空きが増え、次の push の CI が待たされにくい | 条件の書き漏れでテストが回らない。とくに web が読むもの（mj-wasm が include する fixtures・rules、`docs/spec/samples` を読むテスト）。→ nightly で全部を毎日回す（漏れがあっても 1 日で分かる）。最初は「回さない」を docs だけに限るのが安全 |
| **E. 古い CI を止める（concurrency）** | `concurrency: {group: ci-${{ github.ref }}, cancel-in-progress: true}` | 時間は縮まない（ランナーの取り合いが減る） | 止めた push の赤が見えなくなる。赤が出たら、どの commit のせいかを探す手順が要る：`git bisect run bash tools/check.sh`（手元）か、その commit を一時の branch に push して `workflow_dispatch` で回す。CI が 10 分になれば push の間（今 20 分前後）より短く、止まることは少ない。**勧めない**（A〜C の後で要るなら） |
| **F. キャッシュ** | Playwright のブラウザ（`~/.cache/ms-playwright` を Playwright の版で）、uv の `enable-cache: true` | 0.5 分くらい | なし |
| **G. 手元の check.sh の順番** | fmt の後すぐに速い確かめ（牌譜サンプル〔Python だけ〕・カタログ・対応表・質問票・シナリオ・TS の型・キーの一覧のそろい〔H〕）、その後で clippy・cargo test・pytest | 全体は同じ（約 19 分）。**速い確かめで落ちるときは 11 分後 → 1〜2 分後** | なし（中身は同じ）。`tools/check.sh` はこのセッションの持ち物 |

- **勧め**：A ＋ B1 ＋ C ＋ G（＋ F）。web 7〜8 分・check ubuntu 6〜8 分・mjrl 11.8 分になり、**今度は mjrl（pytest 11 分）が一番長くなる**。10 分にするには pytest も分ける（**A'**：`pytest-xdist` で `-n 4`、またはファイルで 2 つの仕事に。どちらも 1 本ごとの時間の測りが先〔未実測〕。`pytest-xdist` は依存を足すことになり、`pyproject.toml`・`uv.lock` は学習のセッションの持ち物と重なるので、足すならオーナーの判断）。D は A〜C の後で、ランナーが混むなら
- 勧めの形の見積もり：全体 ≒ max(web 8、check 8、mjrl 11 → A' で 6〜7) ≒ **8〜10 分**［推測。作ったら測る］
- 移したもの（C の Windows の check）は nightly の仕事として足し、`workflow_dispatch` でも起動できるようにする。nightly の赤は朝の報告で見る

#### 6.2.3 キーの一覧の写し（F1-4 の 1 つ目の区切りで push が 2 回落ちた元）
ルールのキーを足すと、mj-core（`rules.rs` の ADDED_KEYS・`catalog.rs`）のほかに、写しが 3 つある：`crates/mj-features/tests/f10_rules_v1.rs`（rules_ext に入るキーの一覧と既定の値）と `docs/spec/samples/make_sample_log.py`（ADDED_KEYS）と `crates/mj-features/src/obs/rules_x3.rs` の `RULES_EXT_COLUMNS`（rules_ext の列の名前と割る数。play のキー・値を足したら末尾に 1 行ずつ足す。足し忘れると `obs_rules_x3` の `the_list_covers_the_catalog_and_nothing_else` が落ちる。オーナー 2026-12-19）。

カタログ（`crates/mj-core/src/catalog.rs`）にルールの項目を足すセッションは、対戦の詳細設定の出し方の表 `rules/edit/table.toml`（対戦の持ち物、D-175・GAME_RULES_EDIT §1）に行を足すのを同じコミットでしてよい（オーナー 2026-12-28、GAME_RULES_EDIT §10 の Q3）。出すなら `[[group]]` の `items` に、出さないなら `hidden` に足す。表に書かないと、mj-wasm の `rules_edit_table` の `the_table_matches_the_catalog` が落ちる（表に書いたキーがカタログにない時も落ちる）。表に行を足すセッションは、同じコミットで、基本ごとの出し方の一覧（`rules/edit/shown.toml`。基本ごとに「出す・固定・出さない」のキーを並べたもの）も作り直す。作り直しは `MJ_RULES_SHOWN_WRITE=1 cargo test -p mj-wasm --test rules_edit_table`。一覧と表が合わない時は、動いたキーと、この作り直しのコマンドを出して落ちる（`the_shown_list_file_matches_the_table`。前の手で書いた項目の数の代わり。オーナー 2026-12-30）。作り直すのは表に行を足した時だけにし、落ちた理由（動いたキー）を読まずに作り直さない。

| 案 | 中身 | よい所 | 悪い所 |
|---|---|---|---|
| H1. 写しをなくす | `rules-catalog` が mj-core の一覧を書き出し（例：`fixtures/rules/added_keys.json`）、`make_sample_log.py` と f10_rules_v1 はそれを読む | 足し忘れがなくなる | f10_rules_v1 の「既定の値」は、エンジンの一覧を読むと何も確かめなくなる（今は手で書いた期待の値と比べている）。mj-features・サンプルの生成は学習・ログの持ち物と重なる |
| H2. 写しのまま、早く落とす | mj-core のテスト（または check.sh の最初）で、3 つの一覧のキーがそろっているかを比べる | 期待の値を手で書く確かめは残る。1〜2 分で落ちる | 足すときに 3 か所を直す手間は残る |
| H3. 当座 | キーを足す区切りでは、2 つの一覧を直し、牌譜サンプルの確かめ（`python -I docs/spec/samples/make_sample_log.py --check`）を手で回してから push（F1-4 の 2 つ目の区切りからそうしている） | すぐできる | 人の注意に頼る |

- 勧め：H2 ＋ G（check.sh の始めで比べる）。H1 は f10_rules_v1 の確かめを弱めるので勧めない

#### 6.2.4 決まったことと作ったもの（オーナー 2026-12-15）
- 作る：A・B1・C・G・F・H2、mjrl は A''（新しい部品を足さず、`python/mjrl/tests` のファイルを 2〜3 組に分けて並べる。組は記録の時間で長さをそろえ、新しいファイルがどの組にも入る形に）。A'' で 10 分に届かなければ A'（pytest-xdist）を学習のセッションと相談する案を出す（`pyproject.toml`・`uv.lock` は学習の持ち物）
- 順番：(1) G・C・F・H2 → (2) push.sh の案 B → (3) A・B1・A''。作ったら run 全体と仕事ごとの時間を前と後で表にする
- **(1) で作ったもの**：
  - G：`tools/check.sh` の順番（§6 の上）。CI の check も同じ順（fmt の後に速い確かめ、その後 clippy・cargo test）
  - H2：`tools/check_key_lists.py`（組み立てなしで、mj-core の `rules::ADDED_KEYS`、`make_sample_log.py` の `ADDED_KEYS`、`f10_rules_v1.rs` の rules_ext に足したキーの一覧、カタログの play のキーを比べる）。キーと値は同じ順で同じ、ADDED_KEYS のキー（とその下の項目）で play のものは f10 の一覧に全部あり、f10 の一覧のキーは ADDED_KEYS にある（キーは前からあって値だけ足した `tiles.manzu` は表 `NEW_VALUES` に）。わざと 1 行消す・値を変えると落ちることを確かめた（4 通り）。**2026-12-19 から（オーナー）**：学習の `RULES_EXT_COLUMNS`（`crates/mj-features/src/obs/rules_x3.rs`、版 3 の rules_ext の列の固定の一覧。比べるだけで直さない）と、f10 の一覧で、キーごとの列の数が同じかも比べる。足りないときは「RULES_EXT_COLUMNS の末尾に、この名前と割る数を足す」と出す（足し忘れると cargo test の `obs_rules_x3` の `the_list_covers_the_catalog_and_nothing_else` が落ちる。その前に 1〜2 分で分かる）。1 列消す・キーごと消す・名前の重なり・f10 にだけ新しいキー・一覧にだけ余分な列の 5 通りで落ちることを確かめた
  - C：組み立て・テスト・差分テストの中身を `.github/workflows/check.yml`（`workflow_call`、入力は OS）の 1 か所に書き、`ci.yml`（push ごと、ubuntu-24.04）と `nightly.yml`（毎日 02:43 JST の予定〔§6.2.7〕と手で起動、windows-2025）から呼ぶ。中身は消していない。**C の根拠**：CI の記録 276 回（2026-11-21〜12-15）で、check が Windows だけで赤になったのは 0 回。各セッションは Windows で作業していて、push ごとに pre-push の `tools/check.sh` が Windows で回る（cargo test・pytest など。CI にしかない差分テストを除く）。Windows でしか出なかった不具合（D-147 の rollout の値・字の幅）も、手元で見つかっている。**穴のふさぎ方**：nightly の赤に気づけるよう、フィーバーのセッション（workflows の持ち主）が報告のたびに直近の nightly の結果を書き、赤ならどのセッションの持ち物かを調べて報告する
  - F：Playwright のブラウザ（`~/.cache/ms-playwright`、鍵は `pnpm-lock.yaml`。当たったときは OS の部品だけ入れる）、uv のキャッシュ（`enable-cache: true`、鍵は `uv.lock`）
- **(3) で作ったもの（A・B1・A''）**：
  - 組の決め方は `tools/ci_groups.py` の 1 か所。workflow の matrix は組の名前だけを持ち、名前が違えば `ci_groups.py check`（check.sh と CI の check の始めで回る）が落ちる
  - A：`ci.yml` の `web`（WASM・型検査・単体テスト・組の漏れの確かめ）と `web-e2e`（Playwright の 6 組：`pc-1`・`pc-2`〔pc を `--shard=i/2`。`--grep-invert @game-shot` で対戦の写しを外す〕・`phone-stream-720`・`stream`〔`--project stream --project stream-light`：stream-light は重いときの手当ての e2e〔`autolight.spec.ts`〕だけで、`dependencies: ["stream"]` により同じ組の中で stream のテストが終わってから一人で回る。CI 50958928735・50976206568〔2026-12-22〕で同時に動いたテストに重くされて落ちたため。オーナー 2026-12-23〕・`perf`〔`--project stream-perf --no-deps`〕・`game-shots`〔`--project pc --grep @game-shot`：対戦の写しのテスト（`web/apps/replay/tests/game-shots.spec.ts`）。`--pass-with-no-tests` は付けない。印のテストが 0 本なら、組は「No tests found」で落ちる。対戦の案、オーナー 2026-12-27〕）。用意は `.github/actions/web-setup` を共有し、組ごとに組み立て直す。**`--shard=i/4` をそのまま使わない理由**：pc のほとんどが 1 つ目に固まる（run 49464451051 のテストの時間を当てはめると、4 つの組は 688・46・265・367 秒。今の形は 418・271・402・277 秒、別に perf 230 秒）。漏れの確かめ：`ci_groups.py playwright-check` が `playwright test --list` の全部と組の合計を比べ、どのテストもちょうど 1 つの組に入ることを見る（2026-12-15 は 643 本）。どの組もテストが 1 本以上でないと落ちる（印・project の名前の書き間違いで、組が黙って何も回さないように。オーナー 2026-12-27。わざと 0 本にした 2 通りで落ちることを確かめた）。project を足して組に入れ忘れると落ちる。前は、ほかの project が落ちると `stream-perf` は回らなかった。今はいつも回る
  - B1：`cargo-nextest` 0.9.152（`taiki-e/install-action`）で `cargo nextest run --workspace --locked --no-fail-fast`。やり直し（retries）は付けない（たまに落ちるテストを隠さない）。doctest は `cargo test --doc` を別に回す（今は回るものが 0 本、飛ばすものが 1 本）。nightly の Windows も同じ `check.yml` なので同じ形
  - A''：`mjrl` を 3 組に。長いファイルから順に、合計の一番短い組へ入れる。時間の記録は `.github/pytest-times.json`。記録にない新しいファイルは平均の長さとみなすので、必ずどれかの組に入る。記録の直し方：CI の成果物 `pytest-times-1`〜`3` の XML を落として `python -I -X utf8 tools/ci_groups.py pytest-times <XML…>`
- workflows の一覧（2026-12-15）：`ci.yml`（push ごと）・`check.yml`（ci と nightly から呼ぶ）・`nightly.yml`（毎日）・`web-snapshots.yml`（手で、画面のスナップショットの撮り直し）・`stream-soak.yml`（手で、配信の長回し。配信のセッションが足した。上限 150 分）
- A を作るときの注意（配信のセッションから）：`stream-perf` の project は配信の画面のテスト（stream-light を含む）と pc・phone を dependencies にしている（`web/apps/stream/playwright.project.ts`）。分けた仕事では `--project stream-perf --no-deps` にする（付けないと依存の project が先に全部回る）

---

#### 6.2.5 手元の check.sh を並べる：測りと、同時に何本まで回すか（2026-12-16。**オーナーが P1 に決めて、作った**）

並べる形（cargo のテスト〔nextest、8 本ずつ〕と pytest の 3 組を同時に回す。枝 `fever-check-sh` の 56d3a87）を、学習（s3d2d）を動かしたまま 1 回測った
（04:48:19〜04:59:16。終わりの 3 分は、対戦の今までの形の検査も動いていた）。メモリは約 1 秒ごとの記録。

| | 今までの形 | 並べる形 |
|---|---|---|
| 検査 1 本の時間（学習あり） | 35 分 26 秒（3 本目の push の最後の検査、03:55:05〜04:30:31。ほかのセッションの検査と重なった時間を含む） | 10 分 57 秒 |
| 検査 1 本の時間（学習なし） | 約 20 分 | 340〜366 秒 |
| 一番大きいときのメモリ（private bytes） | 6.27 GB | 11.00 GB（学習なしの測りは 10.46〜10.71 GB） |
| 空きメモリ | — | 始め 27.1 GB、一番少ないとき 18.0 GB（減りは 9.1 GB。学習の上下を含む） |

- 学習そのものの上下が大きい：空き ＋ 検査の working set は、ほかの検査が始まる前の約 8 分で 21.8〜29.9 GB（幅 8.1 GB）
- 学習中に並べる形を 2 本同時に動かす測りはしていない（未実測）。検査の分だけでも 11 × 2 ＝ 22 GB で、空き 27 GB からでは 8 GB を残せない

案と決定（どれも `tools/push.sh` の変え方。`CHECK_PEAK_GB` を 11 にする）：

| 案 | 中身 | 良い所 | 弱い所 |
|---|---|---|---|
| **P1（決定）** | 空きメモリだけで決める。検査中の人がいなければ空き 19 GB（8 ＋ 11）以上、1 人いれば空き 30 GB（8 ＋ 11 × 2）以上で始める | 学習以外の重い処理（組み立て・評価）にも効く。学習の見分けが要らない。学習中はほぼ 1 本、学習がなければ 2 本になる | 検査中の人がもう使っている分も二重に数えるので、2 本目は控えめになる。始めた後に空きが減ることは防げない（→ 下の見張り） |
| P2 | 学習（コマンドに `-m mjrl.train`）が動いている間は 1 本だけ。空きは 19 GB 以上 | 決まりが分かりやすい | 学習のほかの重い処理を見落とす。起動の形が変わると効かなくなる |
| P3 | 今までの形のまま（並べない） | 変えない | 1 本が長く、その間に main が進んで検査し直しになりやすい |

- 1 本だけにしても、学習中は 1 時間に約 5.5 本（10 分 57 秒から計算）。今までの形は 35 分 26 秒の 2 本同時で約 3.4 本、20 分で済むとしても 6 本［計算。実測ではない］
- 測り方：`tools/check.sh` をその枝のものに替え、検査の枠を 1 つ取って `MJ_CHECK_TEST_THREADS=8` で回した。結果は全部合格（Rust 466、pytest 368 ＋ xfail 1）
- 決め方：**8 GB ＋ 検査の一番大きいとき（11 GB）× 検査の数**。check.sh の回し方を変えたら測り直し、`CHECK_PEAK_GB` だけを直す
- 始めた後の備え（オーナー 2026-12-16）：検査の間に空きが 9.5 GB を割ったら、学習ではなく検査の方を止めてやり直す（§6.1 の 4.）。空きは Git Bash の `/proc/meminfo` の MemFree で見る（PowerShell の FreePhysicalMemory との差は 40 MB 以内［実測 3 回］）
- cargo-nextest が要る：`cargo install cargo-nextest --version 0.9.152 --locked`（CI と同じ版。入っていなければ `cargo test` で回す。遅い）
- **手元の pytest の 3 組は、手元の時間の記録で分ける**（B1、オーナー 2026-12-30）：`~/.mj-push-wt/pytest-times-local.json`（全部のセッションで 1 つ。`MJ_PYTEST_TIMES_LOCAL` で替えられる）。その回に使った写しは、検査の記録のフォルダの `pytest-times-used.json`
  - **いつ作り直すか**：check.sh の pytest の 3 組が全部通るたびに、その回の junit の XML から自動で書き直す（`tools/ci_groups.py local-times`、置き換えは一度に）。落ちた回・止まった回の時間は使わない
  - **新しいファイル**：記録にないファイルは、CI の時間に「手元 ÷ CI」の中央の倍率を掛けた長さとみなす
  - **作り直したい時**：そのファイルを消す。次に通った回から作り直す。記録がない・読めない時は、CI の時間で分ける（前の組と同じ）
  - **CI の組**：今までどおり `.github/pytest-times.json`（CI の時間）で分ける（§6.2.4）
  - **確かめ**：手元の組でも、どのファイルもちょうど 1 つの組に入ることを、`ci_groups.py check-local` が検査のたびに確かめる

#### 6.2.6 push から結果が出るまでの時間：読みの確かめと案（2026-12-16。**作るのはオーナーが決めてから**）

**CI の順番待ちはほとんどない**（gh の記録、直近 34 run の仕事ごとの「作られた時刻 → 始まった時刻」）：待ちは長くて 4 秒。並べた後の CI（2026-12-15 20:20 JST から 16 回）は 1 回 8.9〜16.1 分。
同時に動いた仕事は最大 19 で、上限の 20（GitHub Free）には届いていない。一番長い仕事は `check`（9.4〜16.5 分、真ん中 9.8 分）で、ほとんどがテストの段（440〜793 秒。同じ中身でも機械で変わる）。`web e2e pc-1` の 13 分は 1 回だけで、真ん中は 5.6 分。

**長いのは手元の push.sh**（フィーバーの、案 B になってからの 6 回。起動 → push 済み）：23・33・66・73・100・134 分。検査は 6 回の push に 11 回。1 回 20〜35 分の検査の間に main が進み、5 回検査し直した。

| 案 | 減る時間 | 見落としの危険 |
|---|---|---|
| **1. check.sh を並べる（§6.2.5、作った）** | 検査 1 回 20〜35 分 → 学習中で約 11 分。検査が短いので、その間に main が進むことも減る［推測］ | なし（回すテストは同じ） |
| **2. 文書だけの変更は、手元の検査を速い確かめだけにする**（`docs/` と `*.md` だけ。カタログ・見本・キーの一覧は速い確かめが見る） | その push の検査が約 11 分 → 1 分［推測］。枠も空く。直近 39 回の push のうち 6 回 | 小さい。文書を読むテスト（`mj-log` の見本など）は CI で見つかる |
| 3. CI の `check` を 2 つに分ける（テストの半分ずつ、または差分テストを別の仕事に） | CI の一番長い仕事が数分短くなる［推測。組み立てが 2 回になる分は縮まない］ | なし。仕事が 11 個になり、2 つの push が重なると上限 20 を超えて少し待つ |
| 4. CI でも文書だけなら重い仕事を回さない | その push だけ 10 分 → 2 分くらい［推測］。ほかの push は変わらない（順番待ちがないため） | 小さい（文書を読むテストを残せば） |
| 5. 新しい push が来たら前の CI を止める | 0（順番待ちがないため） | コミットごとの結果がなくなり、どの push で赤になったか分かりにくい |
| 6. 組み分けのやり直し・仕事の数を減らす | ほぼ 0（一番長いのは `check`） | なし |

勧め：1 を入れて数日の push.sh の記録を見てから、2、まだ CI が長ければ 3。4〜6 は勧めない。

#### 6.2.7 nightly の始まりの遅れ（2026-12-16 に調べた）
- 設定は正しい（main にあり、workflow は active）。GitHub の schedule が、予定（18:00 UTC ＝ 03:00 JST）から遅れて始まっている。予定と、`gh run list` の作られた時刻の差（2026-12-03〜12-15 の予定の 12 回ぶん、抜けは 0 回）：
  1.3・6.6・5.8・5.9・12.0・9.2・13.3・14.9・15.2・13.3・13.4・19.7 時間
- 直したこと：毎時 0 分は混むので（GitHub の文書も避けるように勧めている）、`43 17 * * *`（02:43 JST）にずらした。効くかは未確認（数日の記録で見る）
- 効かないとき：急ぐ結果は `gh workflow run nightly.yml` で手で始められる（手で起動した回は、すぐ始まっている）

#### 6.2.8 テストの時間の的・MJ_FULL の nightly・長いテストの知らせ（オーナー 2026-12-19）
調べ（2026-12-19、記録を読んだだけ）：CI の check（ubuntu）は B1 の直後（run 49528196650、12/15 20:55 JST）の 8.8 分から、12/19 には 20 分（50406974931、08:03 JST）・32.6 分（50410436442、08:27 JST）に延びた。延びたのは test の段だけ（組み立て 14→27 秒、キャッシュは当たっている、差分テスト 3 つで 1〜1.8 分）。テスト 1 本ごとの時間の合計が 1,529 秒（429 本）→ 4,004 秒（619 本）で、CI は 4 本ずつ並べるので、時間は「合計 ÷ 4」で決まる。同じ中身で、どの段も約 1.67 倍遅い回が半分くらいある（［推測］ランナーの CPU の違い）。持ち主ごとの合計（50406974931）：学習 1,547 秒・フィーバー 1,371 秒・対戦 752 秒・mj-log 334 秒。手元（push.sh の記録、12/18 17:00〜12/19 09:05）：検査 1 本だけのとき Rust の中央値 491 秒・全体 668 秒、2 本が重なると 869 秒・1,364 秒（遅れの大半は検査どうしの CPU の取り合い［推測］）

**的**（オーナー 2026-12-19）：

| 対象 | 的 |
|---|---|
| CI の check（ubuntu） | 速い回で 10 分以下、遅い回で 15 分以下 |
| テスト 1 本 | 既定の数（MJ_FULL なし）で 60 秒以下（CI の速い回） |
| 1 本ごとの時間の合計 | 1,500 秒以下（CI の速い回） |
| 手元の check.sh | 1 本だけのとき 15 分以下、2 本が重なっても 30 分以下 |

- 確かめる中身は減らさない。数を減らすときは、大きい数を `MJ_FULL=1`（nightly の `mj-full`）に移す。重いテストの扱い（最適化の段 O1・数を減らす O3・仕事を分ける O2）は O1 を測ってから決め、決まったら全部のテストに同じ形で当てる（D-169）

**O4：長いテストの知らせ**：`check.yml` の test の段は出力を `nextest.log` に写し、`python -I -X utf8 tools/ci_groups.py slow-tests nextest.log 60` が 60 秒を超えたテストを長い順に run の要約（Summary）に表で出す。**落とさない**（知らせるだけ）。手元でも `target/check-logs/rust.log` に同じものが使える

**MJ_FULL の nightly**（`nightly.yml` の `mj-full`、ubuntu-24.04、上限 150 分）：`MJ_FULL=1 cargo nextest run --workspace --locked --no-fail-fast --release`。速さのため release で組むが、`CARGO_PROFILE_RELEASE_DEBUG_ASSERTIONS`・`CARGO_PROFILE_RELEASE_OVERFLOW_CHECKS` で debug の確かめは付けたまま。組み立ての置き場は check と分ける（`shared-key: mj-full`）。60 秒を超えたテストは要約に出す。MJ_FULL を読まないテストも全部一緒に回る。それまでは MJ_FULL はどこでも回っていなかった（push ごとの CI・check.sh・nightly のどれにも設定がない）
- 初めての回の時間（nightly 50536086754、2026-12-20 05:29〜06:07 JST、headSha 21f0add）：仕事の全体 37.6 分（上限 150 分の 25%）、そのうちテストの段 37.2 分（nextest の要約 2,158 秒、656 本：655 通過・1 落ち・6 飛ばし、60 秒を超えたもの 11 本）。組み立てを含む前の段は 19 秒。長いテスト：`yaku_dist_oracle` の天鳳三麻 1,567 秒・`yaku_dist_fast_matches_reference` 1,341 秒・`yaku_dist_oracle` の雀魂三麻 870 秒・`f15_obs_values` のフィーバー 630 秒・`obs_x3` 303 秒・`f15_outlook_points` のフィーバー 258 秒（どれも学習・フィーバーの持ち物。4 本ずつ並べるので、全体は最も長い 1 本と合計 ÷ 4 で決まる）。落ちたのは `action_space_wide::every_fever_choice_has_an_id`（MJ_FULL で回ったのはこの回が初めて。原因は 4c5a06e の後で出ない行動が 1 つ増えたこと、2026-12-21 の報告）

MJ_FULL を読むテスト（2026-12-19。足したら行を足す）：

| ファイル（持ち主） | テスト | 既定の数 | MJ_FULL=1 |
|---|---|---|---|
| `crates/mj-core/tests/f12_shanten.rs`（フィーバー） | ファイルの全部（`full(n)`） | 1/30（例：無作為の手 1 万組） | 全部（30 万組など） |
| `crates/mj-core/tests/f15_outlook_points.rs`（フィーバー） | `full(n)` の所と `estimates_match_the_engine_in_random_fever_kyoku` | 1/30、局は種 0..100 ＋ 選んだ 5 つ | 全部、局は種 0..20,000 |
| `crates/mj-core/tests/f15_fever_reach.rs`（フィーバー） | フィーバー立直の局のテスト | 種 0..60 ＋ 選んだ 4 つ | 種 0..20,000 |
| `crates/mj-core/tests/seen_facts.rs`（フィーバー） | `seen_facts_match_the_engine_*` | フィーバー 300 対局・四麻 40 対局（ダブル立直の回数の確かめなし） | 3,000・120 対局（ダブル立直が 20 回以上あること） |
| `crates/mj-core/tests/discard_kinds.rs`（フィーバー） | `discard_kinds_match_the_engine_*`（3 本） | 天鳳三麻・雀魂三麻 40 対局、フィーバー 150 対局 | 20 倍 |
| `crates/mj-core/tests/seen_win_situation.rs`（フィーバー） | `seen_win_situation_matches_the_engine_*`（4 本） | 天鳳三麻・雀魂三麻 150 対局、フィーバー 600 対局、v1 の 2 つ 60 対局ずつ | 20 倍 |
| `crates/mj-core/tests/f18_auto_decisions.rs`（フィーバー） | 3 本とも（自動の動きの判断ポイント、CURRICULUM_V2 §16 の 2 番の ①〜③） | 天鳳三麻・雀魂三麻 100 対局、フィーバー 600 対局 | 20 倍 |
| `crates/mj-log/tests/f18_auto_rows.rs`（フィーバー） | 2 本とも（自動の抜き・暗槓の行の形〔同 ④〕、見せた手の後に判断ポイントがない〔§16 の 5〕） | フィーバー 500 対局・300 対局 | 20 倍 |
| `crates/mj-log/tests/set_table_fuzz.rs`（フィーバー。置き場は mj-log、オーナー 2027-01-02 の Q-フィーバー-30 の答え） | `random_tile_set_tables_play_through_and_replay`（乱数の牌の設定の卓を RuleBot で打ち、検査・厳しい再生・点と祝儀の合計） | 卓 24 個 × 牌山 2 つ（1 局戦が主） | 卓 1,200 個（50 倍） |
| `crates/mj-core/tests/speed_selfplay.rs`（フィーバー） | `random_submission_orders_play_through`（スピードアップモードの卓で受け付けの順を乱数に、止まらない・点の合計） | 3 つの基本 × 6 対局 | 200 対局 |
| `crates/mj-log/tests/speed_log.rs`（フィーバー） | `speed_logs_are_v11_and_replay_strictly`・`the_view_counts_the_wall_like_the_engine`（版 1.1 の牌譜の検査・厳しい再生・型・席視点版） | 8 対局 | 120 対局 |
| `crates/mj-log/tests/speed_table_fuzz.rs`（フィーバー。オーナー 2027-01-02 21:25 の 2） | `random_speed_tables_play_through_and_replay`（乱数のスピードアップモードの卓〔天鳳三麻・四麻・フィーバー三麻・牌の設定の卓〕を RuleBot で、届く順も乱数で打ち、検査・厳しい再生・同じ種で同じ牌譜・点と祝儀・予告牌と海底・河底・荒牌流局の決まり・見逃しの振聴） | 卓 16 個 × 牌山 2 つ | 卓 600 個（珍しい形〔鳴きの後のロン・海底・河底〕が出たことも見る） |
| `crates/mj-features/tests/action_space_wide.rs`（学習） | `every_fever_choice_has_an_id` | 120 局 | 20,000 局（`MJ_FULL` が `1` のときだけ） |
| `crates/mj-features/tests/f15_obs_unchanged.rs`（学習） | 2 本とも（D-147 の指紋） | 2 対局 | 40 対局（記録した指紋 `WANT_40`・`NOW_40` と比べる） |
| `crates/mj-features/tests/f15_obs_values.rs`（学習） | フィーバーの局の値 | 種 0..5 ＋ 選んだ 7 つ、無作為 3 | 2,000、無作為 400 |
| `crates/mj-features/tests/obs_v3_dora.rs`（学習） | `own_dora_and_red_match_the_engine_at_tsumo_wins` | 8 対局（フィーバーは 10 倍） | 200 対局 |
| `crates/mj-features/tests/obs_x3.rs`（学習） | `version_3_arrays_keep_version_2_fields_and_do_not_leak` | 2 対局（ルールごとの倍数をかける） | 40 対局 |
| `crates/mj-features/tests/yaku_dist_fast.rs`（学習） | `yaku_dist_fast_matches_reference` | debug 500・release 20,000 手 | 200,000 手 |
| `crates/mj-features/tests/yaku_dist_oracle.rs`（学習） | 天鳳・雀魂の 2 本 | debug 20・10 手、release 60・30 手（入れ替え 2 回まで） | 600・300 手（入れ替え 3 回まで） |
| `crates/mj-features/tests/yaku_dist_oracle.rs`（学習。フィーバーが直す、オーナーの許し 2026-12-21） | `yaku_distance_matches_brute_force_fever_sanma`（フィーバー三麻の和了の形、FEVER_RULES_PLAN §27） | debug 20 手、release 60 手（入れ替え 2 回まで） | 600 手（入れ替え 3 回まで。nightly 50927262775 で 3,308 秒） |
| `crates/mj-features/tests/yaku_dist_oracle.rs`（学習。フィーバーが直す、オーナーの許し 2026-12-21） | `yaku_distance_matches_brute_force_fever_quads_chiitoi`（4 枚使いの七対子の形の緑一色・清老頭、FEVER_RULES_PLAN §27.4） | debug 10 手、release 40 手（入れ替え 2 回まで） | 200 手（入れ替え 3 回まで） |
| `crates/mj-features/tests/fever_dist_oracle.rs`（フィーバー。置き場は mj-features、オーナー 2026-12-21） | `fever_distance_matches_brute_force_fever_sanma`（フィーバーの道のり、FEVER_RULES_PLAN §28） | debug 12 手、release 60 手（入れ替え 2 回まで） | 300 手（入れ替え 3 回まで。手元 350 秒） |

- 時間（手で動かした nightly 50927262775、2026-12-22 08:39〜09:54 JST、headSha cb9d279）：mj-full の仕事の全体 74.6 分（上限 150 分の約 50%、688 本が全部通過）。一番長い 1 本は `yaku_distance_matches_brute_force_fever_sanma` の 3,308 秒で、4 本ずつ並べて回るので、仕事の長さはこの 1 本で決まっている（次は `yaku_dist_oracle` の天鳳三麻 2,046 秒）

**O1：テストの組み立ての最適化（オーナー 2026-12-19 に決めて、入れた）**：根の `Cargo.toml` に `[profile.test] opt-level = 1`。debug-assertions・overflow-checks は dev から受け継ぐ（付いたまま）。clippy・`cargo build`・mj_py（maturin、release）・WASM は変わらない。O3・O2 は今は作らない。
測り（2026-12-19 10:48〜11:22、手元、nice 10、組み立て 4 ジョブ・テスト 8 本ずつ。`Cargo.toml` は変えず、同じ意味の `CARGO_PROFILE_TEST_OPT_LEVEL` で）：

| | opt-level 0（前） | 1（入れた） | 2 |
|---|---|---|---|
| テストを回す時間 | 722 秒・600 秒（初めと終わり） | 64 秒 | 77 秒 |
| 1 本ごとの時間の合計 | 4,441 秒 | 418 秒 | 536 秒 |
| 一番長いテスト | obs_x3 273 秒 | obs_x3 21 秒 | obs_x3 28 秒 |
| 冷えた所からの組み立て（依存 59 個を含む） | — | 118 秒 | 254 秒 |
| mj-core を触った後の組み立て直し | 100 秒・45 秒 | 26 秒 | 45 秒 |

- 全部合格（638 本）。指紋も同じ：`f15_obs_unchanged`（既定と MJ_FULL）、golden、D-147 の A テスト、obs_bench の 4 つ（test の設定の 1・2 で組んだもの。observe・cand_x・x の指紋が release と同じ）
- test の成果物が dev と分かれるので、組み立ての置き場は 1 つあたり約 4 GB 増える（古い成果物は cargo が消さない）。入れるときは各作業フォルダで 1 回 `cargo clean` する。push 用の作業フォルダは push.sh が O1 の後の最初の検査の前に 1 回だけ target を空にする（`CLEAN_EPOCH`、印は `~/.mj-push-wt/<名前>.clean`）。入れる前に使われていない古い置き場（`mahjong-dev`・`mahjong-f11b`・`mahjong-fever` の target）を消した（空き 69 → 84 GB）
- 手元の check.sh の web の段（`pnpm typecheck`・`pnpm test`）は、cargo のテストが終わってから回す（pytest の 3 組とは並べたまま）。O1 の最初の push の検査（12/19 13:04〜13:32、front の検査と重なった回）で、配信の `wasm.test.ts` の git を多く起動する 2 本が 5 秒の上限で時間切れになり、同じ日に対戦の検査も 2 回、中身は通ったのに vitest の時間切れで止まったため、同時に動くものを減らす（オーナー 2026-12-19。上限を延ばす案は、重すぎることが隠れるので今は入れない）。結果の行に rust・web それぞれの秒を出す
- 同時に回す obs_bench の 4 つ（守りの一式）：1 つずつ約 2,150 秒 → 同時に 522 秒。obs_bench 4 つの working set の合計は最大 149 MB、空きは最小 34.5 GB（D-167 に余裕）

- `mj-full` の時間は未実測（初めの回で測って、ここに書く）。nightly の赤は今までどおり、フィーバーのセッションが報告のたびに見る

## 7. 長い処理の起動（学習・調べ・配信。Windows）
オーナーの決定（2026-12-12）：長い処理は、端末のタブに残らない形で起動する。`tools/launch_hidden.py` を使う。

```bash
# mahjong-project で。例：配信のサーバー（環境の作り直しは STREAM_GEN §2.1）
python tools/launch_hidden.py --name stream8790 --log runs/stream_logs/8790 --pids runs/launch_pids.jsonl --cwd C:/Users/tetsu/mahjong-project --cpu -- \
  C:/Users/tetsu/mahjong-project/.venv-stream/Scripts/python.exe -m mjrl.stream_gen serve --run runs/s3 --out stream --port 8790 --threads 2 --prefill 3 --rules tenhou-sanma-v1
# 古いモデルの間は v1（STREAM_UI §2.3・STAGE3_PLAN §11.3 の 4）
```
- **理由**：2026-12-12 14:25 に Windows Update の自動の再起動で PC が落ち、18:31 のログオンで Windows Terminal がタブを復元し（`firstWindowPreference: persistedLayoutAndContent`）、
  調べの `s3bc_chain2.py` が勝手に起き直した。配信のサーバー 3 本もタブとして保存されていた（venv でない python.exe のコマンドなので動かなかった［推測］）
- **フラグは `CREATE_NO_WINDOW` だけ**。`DETACHED_PROCESS` と一緒に渡すと `CREATE_NO_WINDOW` は無視され、コンソールのない venv の `python.exe` が起こす子が新しいコンソールを開く。
  それが既定の端末（Windows Terminal）のタブになる［原因は推測。`CREATE_NO_WINDOW` だけで起動した 3 本ではタブが増えないことを確かめた、2026-12-12 18:44］。
  `--cpu` は GPU を見せない（`CUDA_VISIBLE_DEVICES` を空にする）
- PID・プロセスの作られた時刻・コマンドは `runs/launch_pids.jsonl` に残る。**PC の再起動の後は、古い PID で止めない**：止める前に `launch_hidden.same_process(記録)` で、
  PID と作られた時刻の両方が同じことを確かめる（配信の `stream_gen stop` も `pids.json` の PID を使うので、再起動の後は使わない）
- **止めるとき**（オーナー 2026-12-17）：`python tools/launch_hidden.py --stop <名前> --pids runs/launch_pids.jsonl`。その名前のいちばん新しい記録と、PID・作られた時刻を照合し、合ったときだけ木ごと止める。
  **照合が合わない時は何も止めずに終わる（終了コード 1）。その時は止めずに報告する**（別の書き方で止め直さない）
- 再起動の後に続きを回すときは、済んだ段の記録を見て手で起動する（自動では起こさない）
- **段を順に回す道具は `tools/chain_steps.py` で記録する**（オーナーの決定 2026-12-12）。段の成否はいちばん新しい記録で決め、済んだ段は飛ばす。失敗した段・記録のない段が
  1 つでもあれば、終わりの記録は `ok: false` と段の名前（`failed`）になる。別のプロセスに任せる段は `output_done`（`mem.json` が done・同じチェックポイント・出力が読める）で確かめる。
  理由：14:25 の再起動で落ちた段があるのに `chain2_done` が `ok: true` になり、起き直したときに済んだ Q1 をもう一度回した。`runs/s3_probe/s3bc_chain2.py` はこれを使う形に直した（runs/ は git に入らない）
