# STREAM_UI — 配信画面（web/apps/stream）

状態：初版（2026-11-29）。学習の様子を OBS のブラウザソースで取り込んで配信するための画面。
牌譜の再生は牌譜再生画面の部品（`@mj/engine`・`@mj/table-model`・`@mj/render-2d`、`docs/spec/REPLAY_UI.md`）をそのまま使う。
画面側でルールの処理はしない（原則1）。学習のフォルダには書き込まない。

## 1. 動かし方

```sh
pnpm install
pnpm build:wasm                      # 牌譜を読む WASM（牌譜再生画面と同じ）
pnpm --filter @mj/stream build       # 画面を web/apps/stream/dist/ に作る
pnpm --filter @mj/stream serve -- --run C:/Users/<you>/mahjong-project/runs/s1a-night1
#   → stream: http://127.0.0.1:5180/
```

- `--run`（必須、既定値なし）：学習の `runs/<実験名>/` のフォルダ。読み取り専用で読む
- `--port`（既定 5180）、`--mode greedy|sample`（流す牌譜の選び方の既定。既定は `greedy`＝一番確率の高い行動）、`--poll`（ファイルを見回る間隔 ms、既定 1000）
- 設定ファイルでもよい：`--config stream.config.json`（形は `stream.config.example.json`。中の相対パスは設定ファイルの場所から）。引数が設定ファイルより優先
- `start` は `build` と `serve` を続けて行う（`pnpm --filter @mj/stream start -- --run …`）

### OBS への取り込み
1. ソースの「＋」→「ブラウザ」
2. URL：`http://127.0.0.1:5180/`（抽選の牌譜を流すなら `?mode=sample`、背景を透過にするなら `?bg=transparent`、両方なら `?mode=sample&bg=transparent`）
3. 幅 1920、高さ 1080（1280×720 の配信なら 1280、720 でもよい。文字は画面の高さに合わせて変わる）
4. 「カスタム CSS」は OBS の既定（背景を透明にする1行）のままでよい。`bg=transparent` のときは右の欄も半透明になる
5. 「表示されていないときにソースをシャットダウン」を入れておくと、隠している間は描画しない（GPU を使わない）

### URL の引数
| 引数 | 既定 | 意味 |
|---|---|---|
| `mode` | サーバーの `--mode` | `greedy`（一番確率の高い行動の牌譜 `*.greedy.*`）／`sample`（抽選 `*.sample.*`）。その選び方の牌譜がまだなければ、もう一方を流す |
| `bg` | なし | `transparent` で背景を透過 |
| `speed` | 500 | 1手の間隔（ms） |
| `hold` | 5000 | 結果の窓・対局の終わりの窓を出しておく時間（ms） |
| `anim` | 1 | 0 でアニメーションを切る |
| `seat` | 0 | 下に置く席（AI の判断の帯はこの席のもの） |

## 2. データの受け取り方（サーバー：`server/main.ts`・`server/watch.ts`）

- Node の小さなサーバー（Node 24 の型の取り除きで .ts をそのまま動かす。依存は `ws` だけ）。`127.0.0.1` でだけ待ち受ける
- 一定の間隔（既定 1 秒）でファイルの大きさを見て、増えた分だけ読む（`fs.watch` は Windows で追記を取りこぼすことがあるので使わない）。変わった分を WebSocket（`/ws`）で画面に送る。接続したばかりの画面には今の全部を送る

| ファイル | 使う欄 | 画面 |
|---|---|---|
| `config.json` | `name` だけ | 「実験 s1a」 |
| `stats.jsonl`（1行1更新） | `update`・`time`・`elapsed`・`stage`・`totals.kyokus`・`throughput.kyokus_per_s`・`play.latest` の `hora_rate`・`deal_in_rate`・`riichi_rate`・`call_rate`・`avg_hora_points` | 状況の欄、打ち方のグラフの線 |
| `eval.jsonl`（1行1評価） | `update`・`time`・`candidate`・`mode`・`best_before`・`became_best`・`results`（`rulebot` と最良）・`results_by_mode`（ほかの選び方）の `metrics` の `a`・`b`・`diff`・`ci95` と `counts` の `hora`・`hora_points`（平均打点） | グラフの点（評価での AI）と破線（評価での RuleBot）、最新の評価の表 |
| `rating.jsonl` | 最後の行の `by_mode`（なければ `ratings`）、`mode` | レーティングのグラフ（全チェックポイントの今の値。RuleBot = 1000 が破線） |
| `curriculum.jsonl` | 最後の行の `stage`・`target`・`reached` | 「次の段へ」 |
| `samples/u<更新>/<名前>.<sample\|greedy>.mjlog.jsonl` と `.annot.jsonl` | 中身をそのまま画面へ（WASM が読む） | 牌譜の再生と AI の判断 |

- **書きかけのファイル**：JSONL は最後の改行より後ろ（書きかけの行）を次の見回りまで待つ。途中で切れた行・壊れた行は読み飛ばして数える（例外にしない）。UTF-8 の文字が読みの境目で切れても壊れない
- **切り詰め・書き直し**：ファイルが前より小さくなったら（学習の再開で stats.jsonl を切り詰めた、RL_TRAINING §9.2）、または前に読んだ最後の 32 バイトが変わっていたら（追記でなく書き直した）、最初から読み直して画面の系列を置き換える。同じ更新の番号の行は新しい方で置き換える
- **牌譜が書き終わったか**：牌譜の最後の行が `game_end` で改行で終わっている、注釈がある、牌譜と注釈の大きさが前の見回りから変わっていない、の3つがそろったら一覧に出す
- **牌譜の受け渡し**：画面は `GET /api/log?id=u0001700/mjpy-777-68.greedy`（と `/api/annot`）で頼む。`id` はサーバーの一覧にあるものだけ受け付ける（それ以外は 404。パスを組み立てない）
- 送る内容の型は `shared/protocol.ts`。学習の数字と牌譜だけで、PC のパス・ユーザー名は送らない（実験の名前は `config.json` の `name`、フォルダの名前は使わない）

### 2.1 受け付ける相手
- `127.0.0.1` で待ち受け、接続元がこの PC（loopback）でないものは断る
- `Host` が `127.0.0.1:<port>`・`localhost:<port>`・`[::1]:<port>` 以外なら 403（DNS の書き換えで外のページから読まれないように）。WebSocket は `Origin` も同じ名前に限る
- 画面のファイルは `dist/` の中だけを配る（`..` で外に出られない）

## 3. 画面
- 1920×1080 の横画面に固定。左に卓（`@mj/render-2d` の横画面の配置、河の牌の幅の上限を 52px に上げる：`computeMetrics(…, "landscape", 52)`）、右に幅 31.25% の欄
- 文字の大きさは画面の高さに合わせる（`html { font-size: 100vh / 46 }`：1080 で約 23px、720 で約 16px）。卓の中の名前の札・結果の窓・AI の一覧は配信用に大きくする（結果の窓と一覧は CSS の `zoom`。`transform` と違い拡大した大きさで描き直すのでにじまない）
- 全情報版の牌譜なので全員の手牌を表に出す（`devMode`）。AI の判断（帯の確率・一覧・価値・選び方）は ON。結果の窓の「閉じる」は出さない（自動で閉じる）
- ドラ表示は卓の左下（盤が横幅いっぱいになると左上は左の席の手牌と重なるため）
- **再生**：選んだ選び方の牌譜のうち、まだ流していない一番新しいもの（更新の番号が大きいもの）を流す。1局が終わったら（結果の窓 → 対局の終わりの窓を `hold` ずつ出してから）次の牌譜へ。全部流したら、一番新しい更新の牌譜を順に流し直す
- **右の欄**：
  - 見出し：カリキュラムの段（`1a` → 「①-a」）、実験の名前
  - 状況：更新の回数、局/秒、経過時間（`stats.elapsed`）、学習した局（`totals.kyokus`）、最新の評価の時刻と何分前か、次の段への目安（`curriculum.reached`）
  - 打ち方のグラフ（和了率・放銃率・立直率・副露率・平均打点）：線 = 学習の対局（自己対戦、1更新ごと、240 点に間引く）、点 = 評価での AI（対 RuleBot、選んだ選び方）、破線 = 最新の評価での RuleBot の値。学習の対局は相手も自分なので、評価の値とは条件が違う（RL_TRAINING §8.3）
  - レーティング（AI の強さの推移）：最新の `rating.jsonl` の行の、各チェックポイントの今の値を更新の順に。選び方ごとに2本（青 = 画面で選んだ選び方、橙 = もう一方）
  - 最新の評価：対 RuleBot の平均順位・和了率・放銃率・平均打点（AI と RuleBot）、最良のモデルとの段の主な指標の差と 95% の区間（①-a は和了率、①-b は局収支、②・③ は報酬。RL_TRAINING §6.3）、最良に更新したか
  - 再生中の牌譜（更新の番号・選び方・game_id）
- グラフの色は暗い面用に検査した2色（青 `#3987e5`・橙 `#d95926`）と灰色の破線。系列が2本のレーティングだけ凡例と線の端の値を付ける

## 4. テスト
- 単体（`pnpm --filter @mj/stream test`、vitest）：書きかけの行を待つ、壊れた行を読み飛ばす、UTF-8 の文字の切れ目、切り詰めと書き直しで読み直す、評価の欄の読み方、牌譜が書き終わるまで一覧に出さない、一覧にない名前の牌譜は読めない
- Playwright（`tests/stream.spec.ts`、1920×1080）：テスト用の一時フォルダに runs/<実験名>/ の形を作ってサーバーを起動し、
  - 書きかけの行がある stats.jsonl → 続きが書かれる → 行が足される → 壊れた行 → 評価・レーティング・カリキュラムが後から現れる → 書きかけの牌譜は出ない → 書き終わると一覧に出て、今の牌譜の後にその牌譜に進む → stats.jsonl が切り詰められると読み直す、を画面で確かめる（ページの例外・コンソールのエラーがないこと）
  - `mode=sample` で抽選の牌譜を流す、画面にパスが出ない、一覧にない名前・`dist/` の外・違う `Host` は断る
  - スナップショット 2 枚（`screenshot start`・`screenshot transparent`）。ubuntu の CI でだけ比べる
- CI：牌譜再生画面の Playwright（`web/apps/replay/playwright.config.ts`）が配信画面の project（`playwright.project.ts`）を含めて回す。スナップショットは CI の成果物 `replay-snapshots` に入るように `web/apps/replay/tests/__screenshots__/stream-<名前>-stream.png` に置く（撮り直しは牌譜再生画面と同じ `web-snapshots`）

## 5. GPU のメモリ（2026-11-29 の実測）
学習（`runs/s1a-night1`、VRAM 10.3 GB / 16.3 GB を使用中）を動かしたまま、配信画面を 1920×1080 で開いて 300 ms/手で再生し、
Windows の性能カウンター `\GPU Process Memory(*)\Dedicated Usage`（ブラウザのプロセスの合計）を 5 秒ごとに 60 秒測った。
ブラウザは Playwright の Chromium（ウィンドウあり、`--ignore-gpu-blocklist`、WebGL の描画先は RTX 5080 の D3D11）。

| 条件 | 専用 GPU メモリ | 共有 GPU メモリ |
|---|---|---|
| GPU あり | 113〜114 MB（牌譜の切り替えのとき最大 152 MB） | 3〜6 MB |
| `--disable-gpu` | 0 MB | — |

- nvidia-smi の全体の使用量は開いている間 10,414〜10,456 MiB で、閉じた後 10,310 MiB（学習のプロセスの使用量も揺れるので、差は目安）
- 画面は DOM と SVG だけで、WebGL・canvas は使わない。GPU のメモリは Chromium の合成（レイヤーのテクスチャ）の分
- OBS のブラウザソース（CEF）での値は測っていない［未実測］。OBS は全体を GPU で合成するので、ブラウザソースの分は上と同じくらい（約 0.1 GB）と見込む［推測］。隠している間は「表示されていないときにソースをシャットダウン」で 0 にできる

## 6. 学習の側の情報について
- 画面に要る情報は今のファイル（stats.jsonl・eval.jsonl・rating.jsonl・curriculum.jsonl・samples/）でそろっている。学習のセッションに頼むことは今はない
- 確かめたこと：`stats.elapsed` は再開をまたいで続く（`runs/wd-kill`：更新 10 の 116 秒 → 再開後の更新 11 の 128 秒）
- 気になること（頼むかはオーナーが決める）：
  1. 牌譜は 50 更新ごとに選び方ごと 2 局（`samples.every = 50`・`games = 2`）。1局の再生は 1〜2 分なので、新しい牌譜が来るまでの約 8 分は同じ 2 局を流し直す。流す牌譜を増やすなら `samples.games` を増やす（学習の設定の変更）
  2. ①-b からは相手が過去のモデル（プール）になる。どの席がどのモデルかは牌譜の `players`（今は seat0〜2）に出ていない。注釈の `model` は学習する席の判断にしか付かない［未確認］。配信で席ごとのモデルを出すなら、牌譜の `players` にモデルの名前を書いてもらう必要がある
  3. 打ち方の統計は `play.latest` を読む。①-b で相手の種類ごとの内訳が増えても、`latest`（最新のモデルの席）が残れば画面はそのまま動く
