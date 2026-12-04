# 配信用の牌譜を作るサーバー（STREAM_GEN、D-125・D-126）

配信画面（フロント）が流す局を、学習中の最新のモデルでその場で打って渡すサーバー。学習とは別のプロセスで、CPU で推論する。
実装は `python/mjrl/src/mjrl/stream_gen.py`。

## 1. 役割
- 実験の**最新のチェックポイント**（`runs/<実験>/ckpt/u*.pt`、最良ではなく最新）を読み、頼まれる前に数局を**作り置き**して、`GET /api/next` で 1 局ずつ渡す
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
- 落ちて立ち上げ直した記録：`<out>/restarts.jsonl`（時刻と終了コード。間を 2, 4, 8 … 最大 60 秒空ける）
- 局を作る途中の例外（モデルが読めない、エンジンの例外など）は子の中で記録して、間を空けて続ける（`/api/status` の `last_error`）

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
| `--modes` | `greedy,sample` | 選び方を局ごとに順に回す（`greedy`：一番確率の高い行動、`sample`：確率どおりに抽選） |
| `--wait` | 20 | `/api/next` で作り置きがないとき待つ秒数（過ぎたら 503） |

## 4. やり取りの形
返す内容に **PC のパス・ユーザー名は入れない**（エラーの文もパスを `<path>` に伏せる）。文字コードは UTF-8 の JSON。

### `GET /api/next`
一番古い、まだ渡していない局を 1 つ返し、渡した印を付ける（同じ局を二度渡さない）。作り置きがなければ、作り終わるまで最大 `--wait` 秒待ち、それでもなければ **503**（`{"status": "not_ready", "retry_after": 5}`、ヘッダ `Retry-After: 5`）。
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
{"model": "s1b5@u930", "model_update": 930, "stage": "1b", "stage_label": "①-b", "ready": 3, "generated": 57,
 "last_generated_at": "2026-12-05T00:53:21+00:00", "last_error": null, "seconds_per_game_recent": 0.236,
 "selection_cycle": ["greedy", "sample"], "seats": ["latest", "latest", "latest"]}
```
- `last_error`：`{"time": ..., "message": ...}`（直近の 1 つ。パスは伏せる）

## 5. 牌山の種（D-126）
- 種 ＝ `game_seed(STREAM_SEED, 通し番号)`。`STREAM_SEED = 0x5354_5245_414D_4744`（"STREAMGD"）。`game_seed` は mj-py の種の混ぜ方（学習・samples と同じ関数）
- 学習（`game_seed(env.seed, i)`）・samples（`game_seed(777, i)`・`game_seed(777 ^ FRESH_NS, i)`）・評価・軽い評価・最終確認（`eval_seed(…)`、別の混ぜ方）とは名前空間が違う。テストで、それぞれ 20,000 個の種と重ならないことを確かめる
- 通し番号は `<out>/state.json`（`{"next_counter": N}`）に、**打つ前に**進めて書く。起動のときは `state.json` と、保存してある局の番号の一番大きいものの次の、大きい方から数える（`state.json` が消えても重ならない）
- 牌譜の `game_id` は `mjpy-9090-<通し番号>`、種は牌譜の `game_start.seed.game_seed` に入るので、同じ局をあとで再現できる
- 保存：`<out>/games/<game_id>.<greedy|sample>.mjlog.jsonl`・`.annot.jsonl`・`.meta.json`（返す欄のうち牌譜・注釈以外。`served_at` が渡した印）

## 6. 実測（2026-12-05、s1b5 の学習中、`--threads 2`）
- 1 局を作る時間・1,000 局を続けて作ったときの種と牌山の重なり・学習の 1 更新あたりの時間への影響：作業 23 の報告（DECISIONS D-125 の追記）に書く
