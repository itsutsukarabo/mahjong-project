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
| RiichiEnv（参考・隔離環境のみ） | 0.4.11（PyPI）／ 0ee1236（GitHub） | 本体には入れない（D-010）。三麻の差分テストを作るときにこの版で隔離環境を作る |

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
- `tools/check.sh`：`mj_py` を手元のコードから作る（下）→ fmt → clippy（`-D warnings`）→ `cargo test --workspace` → ルールカタログが最新か → テスト対応表（`--strict`）→ 質問票の生成部分が最新か（`questions-check`）→ 牌譜サンプルが最新か → Python のテスト（`python/mjrl/tests`）。1つでも失敗したら止まり、push もされない
- **`mj_py` は検査のたびに手元のコードから作る**（2026-12-13）：`target/check-mj-py/` に置き、Python のテストにだけ `PYTHONPATH` で使わせる。uv は `mj-core` などの変更では `.venv` の `mj_py` を作り直さないので、古いエンジンのまま D-147 の A テストが通ることがあった。`.venv` は入れ替えない（動いている学習が読み込んでいることがある）ので、手で `uv run` するときは今までどおり `uv sync --reinstall-package mj-py` が要る。変更がなければ 0.2 秒、`mj-core` を変えた後で 9 秒［実測：2026-12-13、CPU はほかの作業で混んだ状態］
- CI にだけあるもの：Windows と Ubuntu の両方で回すこと、majiang-core・RiichiEnv との差分テスト（Node・Python の環境が要るため。手元で回す手順は §4）
- 時間の目安：変更がなければ数十秒、全体の再ビルドが要るときは数分［実測：2026-11-28、Windows ネイティブ］
- フックを飛ばす `git push --no-verify` は使わない（CLAUDE.md「運用のルール」）

### 6.1 push の順番待ち（`tools/push.sh`、オーナー 2026-12-13）
同じ main に複数のセッションが push する。検査の間にほかが push すると断られてやり直しになるので、**main への push は `tools/push.sh` で行う**（`git push` を直接使わない）。

```bash
bash tools/push.sh --name フィーバー crates/mj-core docs   # 名前は省くと作業フォルダの名前。後ろは触ったファイル・フォルダ（省ける）
bash tools/push.sh --dry-run                                # 取り込みと差分の確かめだけ（検査と push はしない）
```
1. **番号札を取って、着いた順に並ぶ**（オーナー 2026-12-14）：`C:\Users\<ユーザー>\.mj-push-lock.queue\` に札（名前は「着いた時刻〔ナノ秒、19 桁〕-PID」、中身は名前・作業フォルダ）を置く。生きている札のうち一番前の人だけが鍵を取りに行き、ほかは 15 秒ごとに見て待つ。待つ間は「順番を待っています（N 分）。前に n 人、先頭：〇〇（PID …）」と出る
2. 鍵 `C:\Users\<ユーザー>\.mj-push-lock`（リポジトリの外。`owner` に名前・作業フォルダ・PID・時刻）を取る。前の人がまだ持っていれば 15 秒ごとに見て待ち、持ち主を表示する。鍵を取ったら自分の札は消す（次の人が鍵の前で待つ）
3. 最新の main を取り込む（rebase）。ぶつかったら元に戻して止まる。main でも変わったファイルがあれば知らせる
4. push するコミットとファイルを表示し、**自分のコミットにないファイル**、触ったファイルを書いたときは**それ以外のファイル**が差分にあれば止まる。コミットしていない変更があるときも、始めに止まる
5. `git push`。検査（`tools/check.sh`）は pre-push フックが回す。鍵を使わない push に先を越されたら、3 回まで取り込み直す
6. 成功でも失敗でも、Ctrl+C・TERM で止めても鍵を返し、札も消す。止めたときは、鍵を返す前に検査と push も止める
- **後ろの引数は「差分に入ってよいファイル・フォルダの一覧」**：push するコミットの差分にこの一覧の外のファイルがあれば止まる。複数のコミットを push するときは、全部のコミットで触ったファイルを並べる（例：`git diff --name-only $(git merge-base HEAD origin/main)..HEAD`）。1 つだけ書くと、ほかのファイルで止まる
- **止めるときの注意（番号札）**：止めるのは自分が起動した push.sh だけ（記録した PID で）。Ctrl+C・TERM なら札も鍵も自分で片付ける。強制終了（`kill -9`・タスクの強制終了）や電源断で札が残っても、持ち主の PID が生きていなければ、後ろの人が見つけて消す（「持ち主のいない番号札を消しました」と出る）。手で札を消すのは、札の名前の PID が生きていないことを確かめてから
- **古い取り出し（作業フォルダ）の push.sh**：push.sh は各セッションの作業フォルダの写しが動く。番号札を知らない古い push.sh は札を置かずに鍵を直接取りに行く（先着順）。main を取り込めば札に並ぶ
- **古い鍵**：強制終了や電源断では鍵が残る。40 分を過ぎ、持ち主のプロセスがもうなければ、待っている側が自動で外す。生きていれば外さずに知らせる。手で消すのは、持ち主の PID が生きていないことを確かめてから
- **小さなコミットを何度も push しない**：コミットは小さく分け、作業のひとまとまりで 1 回 push する（1 回の push が鍵を 11〜28 分持つ〔実測：2026-12-13、CPU の混み方による〕）
- 長くかかるので、セッションからは裏で動かす。**push を始めたら、push.sh と CI の見張りを裏で回したまま報告して止まる**。push.sh が動いている間は作業フォルダを書き替えない（push.sh はこの作業フォルダの中身で検査し、取り込みをする）。CI が赤のときは、自分の持ち物なら次の作業より先に直し、持ち物の外・どちらのせいか分からないときは落ちたテストの名前と run の番号を報告する（CLAUDE.md「運用のルール」、オーナー 2026-12-15）
- テスト：`python/mjrl/tests/test_push_queue.py`（仮のリポジトリで、2 つ同時、検査の失敗、途中で止める、古い鍵、ぶつかり、先を越される、3 つが時間をずらして着いた順に push する、待っている間に止めた人の札が残らない、死んだ人の札を消す。Windows と Linux〔CI〕の両方で回る）

---

## 7. 長い処理の起動（学習・調べ・配信。Windows）
オーナーの決定（2026-12-12）：長い処理は、端末のタブに残らない形で起動する。`tools/launch_hidden.py` を使う。

```bash
# mahjong-project で。例：配信のサーバー（環境の作り直しは STREAM_GEN §2.1）
python tools/launch_hidden.py --name stream8790 --log runs/stream_logs/8790 --pids runs/launch_pids.jsonl --cwd C:/Users/tetsu/mahjong-project --cpu -- \
  C:/Users/tetsu/mahjong-project/.venv-stream/Scripts/python.exe -m mjrl.stream_gen serve --run runs/s3 --out stream --port 8790 --threads 2 --prefill 3
```
- **理由**：2026-12-12 14:25 に Windows Update の自動の再起動で PC が落ち、18:31 のログオンで Windows Terminal がタブを復元し（`firstWindowPreference: persistedLayoutAndContent`）、
  調べの `s3bc_chain2.py` が勝手に起き直した。配信のサーバー 3 本もタブとして保存されていた（venv でない python.exe のコマンドなので動かなかった［推測］）
- **フラグは `CREATE_NO_WINDOW` だけ**。`DETACHED_PROCESS` と一緒に渡すと `CREATE_NO_WINDOW` は無視され、コンソールのない venv の `python.exe` が起こす子が新しいコンソールを開く。
  それが既定の端末（Windows Terminal）のタブになる［原因は推測。`CREATE_NO_WINDOW` だけで起動した 3 本ではタブが増えないことを確かめた、2026-12-12 18:44］。
  `--cpu` は GPU を見せない（`CUDA_VISIBLE_DEVICES` を空にする）
- PID・プロセスの作られた時刻・コマンドは `runs/launch_pids.jsonl` に残る。**PC の再起動の後は、古い PID で止めない**：止める前に `launch_hidden.same_process(記録)` で、
  PID と作られた時刻の両方が同じことを確かめる（配信の `stream_gen stop` も `pids.json` の PID を使うので、再起動の後は使わない）
- 再起動の後に続きを回すときは、済んだ段の記録を見て手で起動する（自動では起こさない）
- **段を順に回す道具は `tools/chain_steps.py` で記録する**（オーナーの決定 2026-12-12）。段の成否はいちばん新しい記録で決め、済んだ段は飛ばす。失敗した段・記録のない段が
  1 つでもあれば、終わりの記録は `ok: false` と段の名前（`failed`）になる。別のプロセスに任せる段は `output_done`（`mem.json` が done・同じチェックポイント・出力が読める）で確かめる。
  理由：14:25 の再起動で落ちた段があるのに `chain2_done` が `ok: true` になり、起き直したときに済んだ Q1 をもう一度回した。`runs/s3_probe/s3bc_chain2.py` はこれを使う形に直した（runs/ は git に入らない）
