# 配信用の牌譜を作るサーバー（STREAM_GEN、D-125・D-126・D-143）

配信画面（フロント）が流す局を、学習中の最新のモデルでその場で打って渡すサーバー。学習とは別のプロセスで、CPU で推論する。
実装は `python/mjrl/src/mjrl/stream_gen.py`。

## 1. 役割
- 実験の**最新のチェックポイント**（`runs/<実験>/ckpt/u*.pt`、最良ではなく最新）を読み、頼まれる前に数局を**作り置き**して、`GET /api/next` で 1 局ずつ渡す
- 渡すのは **今の実験（`--run`）の、今のモデルで打った局だけ**（D-143）。前の実験の局と、今のモデルより古いモデルの作り置きは保存のフォルダに残すが渡さない（§4）
- 新しいチェックポイントができたら、**次の局から**読み替える。読むのは書き終わったもの（学習は `*.tmp` に書いてから名前を変える。名前が `u0000000.pt` の形のものだけ、更新から 2 秒たったものだけ読む）。読めなければ前のモデルで打ち続け、`last_error` に記録する
- 1 局ごとに**必ず違う牌山**（D-126）。同じ牌山を二度使わない
- サーバーが止まっていても学習には影響しない（学習のファイルは読むだけ）。止まっているときの配信は、フロントの側で samples の新しい牌山の局（`*.fresh.*`）を流す（D-125・D-126）

## 2. 起動と停止
```
# 起動（見張り役と子の 2 つのプロセス。子が落ちたら見張り役が立ち上げ直す。PID は <out>/pids.json）
uv run python -m mjrl.stream_gen serve --run runs/s1b5 --out stream --port 8790 --threads 2 --prefill 3
# 停止（pids.json に書いた自分のプロセスだけを止める）
uv run python -m mjrl.stream_gen stop --out stream
```
- 受けるのは **127.0.0.1 だけ**

### 2.1 配信のサーバー専用の Python の環境（2026-12-10、オーナーの判断）
学習と同じ環境（`.venv`）で動かすと、学習が mj-py を読み込んでいる間は Windows がファイルを掴むので mj-py を入れ替えられない。
配信のサーバーは専用の環境 **`.venv-stream`**（mahjong-project の中、同じ main から作る）で動かし、学習を止めずに入れ替える。
`/api/status` の `python_env`（環境の名前）・`mj_py_built_at`（mj-py を作った時刻）・`annotation_extras`（注釈に足す欄）で、どちらの環境のどの mj-py かを確かめる。

入れ替えの手順（push の後、mahjong-project で）：
1. `git pull --ff-only`（学習のプロセスは読み込み済みのコードで動き続ける。Python のファイルだけの変更なら、次に起動したときに読まれる）
2. 配信の環境を作り直す：`UV_PROJECT_ENVIRONMENT=.venv-stream python -m uv sync --reinstall-package mj-py`（初めてなら `--reinstall-package` なしで作る）
   - **止める前の確かめ**（オーナー 2027-01-01 23:10・23:20）：新しい環境で、動かす run の一番新しい重みを読み、1 局作れること：
     `<新しい環境>/Scripts/python -m mjrl.stream_gen check --run runs/<実験> --seats <serve と同じ>`（serve と同じ引数を渡す。局は一時のフォルダに作って消し、`--out` には書かない）。
     終了コード 0 と JSON の 1 行（`ok`・`model`・`model_file`・`mj_py_built_at`）で通り。1 なら止めずに報告する。
     2027-01-01 の 8793 の入れ替えでは、これを確かめず、新しい環境が fever2b の `ckpt/u0000800.pt` を読めなかった（rules_x3 の列の一覧が空の設定から、今の 225 列で作った。直しは `diagnose.model_cfg_of`、テスト `test_rules_x3_load.py`・`test_stream_gen_check.py`）
3. 配信のサーバーを止める：`.venv-stream/Scripts/python -m mjrl.stream_gen stop --out stream`（`stream/pids.json` に書いた自分のプロセスだけを止める）
4. 起動し直す：`.venv-stream/Scripts/python -m mjrl.stream_gen serve --run runs/<実験> --out stream --port 8790 --threads 2 --prefill 3`（端末のタブに残らないよう `tools/launch_hidden.py` で起動する、DEV_SETUP §7。launcher の PID を `stream/launch.txt` に記録する）
5. 確かめる：`/api/status` の `python_env` が `.venv-stream`、`mj_py_built_at` が今作った時刻、`ready` が 0 にならない、`last_error` がない。`/api/next` の牌譜の注釈に、足した欄がある
- 落ちて立ち上げ直した記録：`<out>/restarts.jsonl`（時刻と終了コード。間を 2, 4, 8 … 最大 60 秒空ける）
- 局を作る途中の例外（モデルが読めない、エンジンの例外など）は子の中で記録して、間を空けて続ける（`/api/status` の `last_error`）

### 2.2 空きメモリの守り（`tools/stream_guard.py`、オーナー 2026-12-16・2026-12-17）
学習と同じ PC で動かすときは、サーバーを守りから起動する。学習の watchdog は空き 8 GB で学習を止める（D-167）ので、その前に配信だけを落とす。
```
python tools/launch_hidden.py --name stream8793_guard --log runs/launch_logs/stream8793_guard --pids runs/launch_pids.jsonl --cwd <DIR> --cpu -- \
  <python> -X utf8 tools/stream_guard.py --name stream8793 --log runs/launch_logs/stream8793 --pids runs/launch_pids.jsonl --cwd <DIR> -- <サーバーのコマンド>
```
- **止める**：空きが 10 GB（`--stop-gb`）を 2 回続けて下回ったとき。記録した PID と作られた時刻が同じプロセスの木だけを止める
- **起動し直す**：守りが自分で止めたときだけ。空きが 18 GB（`--resume-gb`）以上のまま 300 秒（`--hold`）続いたら起動し、新しい PID と時刻を `--pids` に足す。18 GB は、サーバーが約 3.5 GB 使っても止める線まで 4.5 GB 残る値
- **起動しない**：ポートを別のプロセスが使っているとき（触らずに待つ）。サーバーが守り以外で終わったとき（手で止めたものは起こさず、守りも終わる）
- 前の守りは止めた後に起動し直さず、2026-12-16 23:24 から約 2 時間、新しい局が作られなかった。テストは `python/mjrl/tests/test_stream_guard.py`

## 3. 設定（コマンドラインの引数）
| 引数 | 既定 | 内容 |
|---|---|---|
| `--run` | `runs/s1b5` | 実験のフォルダ（`config.json` の設定で打つ。段・ルール・1 局戦かどうかも実験の設定のまま） |
| `--out` | `stream` | 作った牌譜・状態・PID を置くフォルダ（`runs/` の実験のフォルダとは別。git には入れない） |
| `--port` | 8790 | |
| `--threads` | 2 | 推論に使う CPU のスレッドの数（学習の邪魔をしないよう少なめ） |
| `--prefill` | 3 | 作り置きの局の数 |
| `--keep` | 2000 | 保存しておく局の数の上限（超えたら、渡したものの古い順に消す） |
| `--seats` | `latest,latest,latest` | 席ごとの打ち手：`latest`（最新のチェックポイント）・`rulebot`・`snap:<更新>`（`runs/<実験>/models/snap_u*.pt`） |
| `--modes` | `greedy` | 選び方を局ごとに順に回す（`greedy`：一番確率の高い行動、`sample`：確率どおりに抽選）。D-127：配信の局は最大確率だけ（抽選の局は、AI がわざと確率の低い手を選ぶ場面があり、見ている人には下手な手に見える）。交互に戻すなら `--modes greedy,sample` |
| `--max-lag` | 0 | D-143：今のモデルより何更新古いモデルの作り置きまで渡すか（0：今のモデルの局だけ。チェックポイントは 10 更新ごとなので、10 なら 1 つ前のチェックポイントの局まで） |
| `--wait` | 20 | `/api/next` で作り置きがないとき待つ秒数（過ぎたら 503） |

## 4. やり取りの形
返す内容に **PC のパス・ユーザー名は入れない**（エラーの文もパスを `<path>` に伏せる）。文字コードは UTF-8 の JSON。

### `GET /api/next`
**渡す候補**（まだ渡していない局のうち、今の `--run` の実験の、今のモデルから `--max-lag` 更新以内のモデルで打った局。D-143）から、一番新しいモデルの一番古い局を 1 つ返し、渡した印を付ける（同じ局を二度渡さない）。候補から外れた局は渡さない（保存のフォルダには残る）。作り置きがなければ、作り終わるまで最大 `--wait` 秒待ち、それでもなければ **503**（`{"status": "not_ready", "retry_after": 5}`、ヘッダ `Retry-After: 5`）。
1 局は CPU で 0.1〜0.5 秒ほどで作れる（§6）ので、ふつうは待たずに返る。

```json
{
  "game_id": "mjpy-9090-123",
  "counter": 123,
  "wall_seed": "0x3a773faf275cfa6d",
  "selection": "greedy",
  "model": "s1b5@u930",
  "players": ["s1b5@u930", "s1b5@u930", "s1b5@u930"],
  "stage": "1b",
  "stage_label": "①-b",
  "created_at": "2026-12-05T00:53:21+00:00",
  "served_at": "2026-12-05T00:55:02+00:00",
  "mjlog": [ { "type": "game_start", ... }, ... ],
  "annot": [ { "game_id": "mjpy-9090-123", "kyoku_idx": 0, "event_idx": 1, "seat": 0, "decision": "kita", ... }, ... ]
}
```
- `mjlog`：牌譜の行（LOG_FORMAT。全情報版 `visibility: "full"`、samples と同じ形）を 1 行ずつ JSON にした配列。`game_start.seed.game_seed` が牌山の種（`wall_seed` と同じ）、`players[].name` が打ち手
- `annot`：注釈（LOG_FORMAT §6、samples と同じ形。モデルの席は `policy`・`value`、RuleBot の席は `decision`・`choices`）。モデルの席の注釈には任意の欄 `predict`（選んだ行動の D-100 の予測：`winner` = 和了する人の確率〔自分・下家・対面（三麻は上家）・…・流局の順〕、打牌なら `deal_in` = 放銃の確率）が入る
- `selection`：`greedy`／`sample`（注釈の `selection` と同じ）

### `GET /api/status`
```json
{"model": "s1b5@u930", "model_update": 930, "stage": "1b", "stage_label": "①-b", "run": "s1b5",
 "ready": 3, "excluded": 40, "excluded_other_run": 37, "excluded_old_model": 3, "max_lag": 0, "generated": 57,
 "last_generated_at": "2026-12-05T00:53:21+00:00", "last_error": null, "seconds_per_game_recent": 0.236,
 "selection_cycle": ["greedy", "sample"], "seats": ["latest", "latest", "latest"]}
```
- `ready`：渡す候補の作り置きの数。`excluded`：まだ渡していないが候補から外した作り置きの数（`excluded_other_run`：前の実験の局、`excluded_old_model`：今のモデルより `--max-lag` 更新を超えて古いモデルの局）。D-143
- `last_error`：`{"time": ..., "message": ...}`（直近の 1 つ。パスは伏せる）

## 5. 牌山の種（D-126）
- 種 ＝ `game_seed(STREAM_SEED, 通し番号)`。`STREAM_SEED = 0x5354_5245_414D_4744`（"STREAMGD"）。`game_seed` は mj-py の種の混ぜ方（学習・samples と同じ関数）
- 学習（`game_seed(env.seed, i)`）・samples（`game_seed(777, i)`・`game_seed(777 ^ FRESH_NS, i)`）・評価・軽い評価・最終確認（`eval_seed(…)`、別の混ぜ方）とは名前空間が違う。テストで、それぞれ 20,000 個の種と重ならないことを確かめる
- 通し番号は `<out>/state.json`（`{"next_counter": N}`）に、**打つ前に**進めて書く。起動のときは `state.json` と、保存してある局の番号の一番大きいものの次の、大きい方から数える（`state.json` が消えても重ならない）
- 牌譜の `game_id` は `mjpy-9090-<通し番号>`、種は牌譜の `game_start.seed.game_seed` に入るので、同じ局をあとで再現できる
- 保存：`<out>/games/<game_id>.<greedy|sample>.mjlog.jsonl`・`.annot.jsonl`・`.meta.json`（返す欄のうち牌譜・注釈以外。`served_at` が渡した印。`run`・`model_update`・`model_file` が打った実験とモデル。D-143 より前の作り置きはこの欄がないので、`model` のラベル `<実験>@u<更新>` から読む）

- 新しい実験に移ったら（例：s1b5 → 次の実験）、`stop` で止めてから `--run` を新しい実験に替えて `serve` で起動し直す。`--out` は同じでよい（通し番号は続きから数えるので、牌山は前の実験の局とも重ならない）。**前の実験の作り置きは消さなくてよい**：保存のフォルダに残るが、新しい実験で起動したサーバーは渡さない（`/api/status` の `excluded_other_run` に数える。D-143）。古い作り置きは `--keep` を超えたときに古い順に消える。新しい実験のモデルで打った局ができるまでは `/api/next` は待って 503 を返す新しい実験のチェックポイント（`runs/<新しい実験>/ckpt/u*.pt`）が 1 つもできる前は、局を作れず `last_error` に記録して待つ
  ```
  uv run python -m mjrl.stream_gen stop --out stream
  uv run python -m mjrl.stream_gen serve --run runs/<新しい実験> --out stream --port 8790 --threads 2 --prefill 3
  ```
- 動かしたままにする（放置配信）ときは、見張り役を画面のないプロセスとして起動し、`pids.json` の PID を控える
- Windows では venv の `python.exe` が本体を子として起動するので、`pids.json` の PID の下にもう 1 つプロセスがある。`stop` は木ごと止める（`taskkill /T`）

## 6. 実測（2026-12-05、s1b5 の学習中、`--threads 2`）
- 1 局を作る時間（s1b5@u930〜u940、1 局戦、1,100 局）：平均 0.265 秒、中央 0.254、95% 点 0.501、最大 1.004（greedy 0.259、sample 0.271）。学習と評価が動いている中で休まずに作ると 1 局 約 0.42 秒（24 分で 3,456 局）
- 1,000 局を続けて作り、`state.json` を消して作り直して 100 局：通し番号 0〜1,099 が続き、種 1,100 個・牌山（各局の配牌と牌山）1,100 通りがすべて違った。途中で新しいチェックポイント（u930 → u940）に読み替えた
- 学習（s1b5）の 1 更新あたりの時間：止める 12 分・休まずに作る 12 分を 2 回（最悪の負荷）。中央値 止めている間 37.72 秒（29 更新）、作っている間 39.51 秒（28 更新、+4.7%）、平均 44.44 → 46.72 秒。区切りの間のばらつき（評価の重なり）と同じくらいの差。ふだんは作り置き 3 局を保つだけなので、負荷はこれよりずっと小さい［推測］
- 本物のプロセスで：起動 → `/api/status`・`/api/next` → 子を落とす → 見張り役が 2 秒で立ち上げ直し、次の渡していない局（通し番号 1）から続く → `stop` で 3 つのプロセスとも止まり、ポートが空く
