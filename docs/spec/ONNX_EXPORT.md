# ONNX EXPORT — 方策の ONNX への書き出し（G2）

状態：G2 の実装（2026-12-07）。道具は `python/mjrl/src/mjrl/export_onnx.py`、テストは `python/mjrl/tests/test_export_onnx.py`。
対戦モード（GAME_UI・GAME_PROTOCOL）で、学習したモデルとブラウザの中で打つため（01_ARCHITECTURE：ONNX で書き出し、ONNX Runtime Web を Worker で使う）。

## 1. 使い方
```
uv run python -m mjrl.export_onnx --run runs/s2c --model runs/s2c/best.pt --out-root exports   # → exports/s2c/u1150/
uv run python -m mjrl.export_onnx --run runs/s2d --latest --out-root exports                   # 書き終わった最新のチェックポイント
uv run python -m mjrl.export_onnx --verify exports/s2c/u1150                                   # 書き出したものを確かめ直す
```
- 置き場所は runs/ の外（`exports/<実験>/u<更新>/`、git には入れない）。学習・評価には触らない（チェックポイントを読むだけ）
- `--latest` は、更新から 2 分以上経ったチェックポイント（書いている途中のものを読まない）

## 2. 書き出すもの
| ファイル | 中身 |
|---|---|
| `model.onnx` | 方策の logits だけ（価値の頭は入れない）。opset 18。案 1（`model.predict_v2`）のモデルは、方策に入る予測の頭も含む。項目を足す前に学習したモデル（`adapt_policy`）は、足した項目の次元を外す処理も含む（入力は今の観測の次元） |
| `manifest.json` | 実験・更新の番号・元のチェックポイントの sha256、ルール（プリセット・上書き・対局の長さ）、報酬の設定と観測の報酬の区画の値、観測の区画の並び、入力の名前・型・形と順番、出力、行動の番号表の版（325 個の表記の sha256）、確かめの結果 |
| `fixture/` | 決まった種の局（モデルの最大確率の行動で打った自己対戦）の判断 500 件の、入力ごとの配列と PyTorch の logits（`mjrl.rollout.forward`、fp32、CPU）。入力ごとに `<名前>.bin`（リトルエンディアンの生の配列）、型と形は `index.json`。行ごとの局面の場所は `rows.json`（`row`・`game_id`・`game_seed`〔`mj_py.game_seed(seed, game_id)`、16 進の文字列〕・`seat`・`kyoku_idx`・`event_idx`。2026-12-07、フロントの依頼。これより前に書き出したものにはない） |

### 2.1 入力（観測は mj-features が作る。D-043）
| 名前 | 型 | 形 | 要るモデル |
|---|---|---|---|
| `policy` | float32 | (batch, 441) | 全部 |
| `events` | int16 | (batch, 192, 6)。使わない行は −1 | 全部 |
| `events_len` | int32 | (batch) | 全部 |
| `mask` | bool | (batch, 行動の数)。ふつうのルールは 325、広い卓（フィーバー）は 370 | 全部 |
| `cand_x` | float32 | (batch, 837) | 候補ごとの項のあるモデル（s1b 以降） |
| `cand_waits` | int64 | (batch, 107) | 予測の頭のあるモデル（s2a 以降） |
| `opp_facts`・`table_facts` | float32 | (batch, 3, 36)・(batch, 4) | 案 1 のモデル（s2d） |
| `opp_facts_ext` | float32 | (batch, 3, 40) | 足した事実を読むモデル（s3 以降。`opp_fact_width` 76） |
| `state_x3` | float32 | (batch, 138)。形はフィーバー三麻のもの（以下 4 行も） | OBS_V3 のモデル（フィーバー三麻。`VecEnv(obs_x=3)` の版 3 の配列、OBS_V3_DESIGN §J） |
| `events_x` | int16 | (batch, 192)。`events` と同じ位置、使わない行は 0 | OBS_V3 のモデル |
| `tile_ids3` | int8 | (batch, 14) | OBS_V3 のモデル |
| `tile_x3` | float16 | (batch, 14, 126) | OBS_V3 のモデル |
| `act_x3` | float16 | (batch, 18, 83)。広い卓の枠の数（ふつうのルールは 12 枠） | OBS_V3 のモデル |
| `fever_x` | float32 | (batch, 128)。区画は manifest の `observation.fever_x_sections` | 広い卓（行動 370）のモデル |

- どの入力が要るかは `manifest.json` の `inputs`（順番もこのとおり）
- **観測の報酬の区画**（`policy` の 435〜440、REWARD_CONFIG §5）：学習では席ごとに抽選した報酬のプリセットの値が入る（`tenhou-sanma-7dan+` なら `[1, 0, −1, 0, 0, 0]` など）。ブラウザでも `manifest.json` の `reward.section.observed` のどれかを入れる（全部 0 の `RewardInput::default()` は学習で見ていない値）
- 出力 `logits`（float32、(batch, 行動の数)）：使えない行動は −1e9。softmax が方策の確率。行動の番号は ACTION_SPACE（D-038）。
  広い卓は 0〜324 が同じ番号で、325〜369 が足した行動（`mj_py.wide_action_names`）。行動の数と名前の表の sha256 は、卓（VecEnv）の
  `num_actions`・`env_action_names` から manifest の `outputs`・`actions` に書く（2026-12-31、Q-学習-1。前は `mj_py.NUM_ACTIONS`〔325〕の決め打ち）
- OBS_V3・広い卓のモデルの manifest の `observation` には、`obs_ver`（3）・`wide`・`num_actions`・`fever_x_sections`・`fever_x_dim`・
  `rules_x3`（ルールの列の元。モデルの中の定数で、入力ではない）が足される。足した配列のないモデルの manifest は前と同じ

## 3. 確かめ（書き出すたびに行い、manifest の `verification` に書く。失敗なら書き出しを失敗にする）
- fixture の全部の行を ONNX Runtime（Python、CPU）で 1 回に流し、**合法手の確率（合法手だけの softmax の後）の差の最大が 1e-4 以下**
- 先頭 20 行を 1 行ずつ（batch 1、ブラウザと同じ）流しても同じ上限以下
- 最大確率の行動が全部同じ、使えない行動は全部 −1e9
- logits の差（`max_abs_diff_legal`・`batch1_max_abs_diff_legal`）は**記録だけ**（判定に使わない）
- 判定を logits の差 ≤ 1e-3 から確率に変えた理由（2026-12-11、オーナーの判断 案 2、D-164）：③ の学習が進むにつれ、ONNX と PyTorch の logits の差が u0 の 2e-5 から u300 の 5.5e-4 に増えた
  （確率の差は 1.2e-5 以下、最大確率は全部一致）。予測の頭の計算が数値の丸めに敏感で、学習で育った予測の項の重みがその差を広げる。
  **PyTorch 自身でも、同じモデル（③ の u50・u300）で CPU と GPU の logits が 1.7e-3〜2.6e-3 違う**ので、logits の 1e-3 は計算の順の違いで超えうる。方策として効くのは確率なので、確率で判定する
- テスト（CI）：小さなモデルの 3 つの作り（予測の頭なし・あり・案 1）と、項目を足す前に学習したモデルで、上の確かめが通ること。manifest の中身

## 4. 書き出したもの（2026-12-07）
| モデル | 置き場所 | 入力 | 合法手の差の最大（500 件／1 行ずつ 20 件） | 最大確率の行動の一致 |
|---|---|---|---|---|
| s2c の最良（u1150） | `exports/s2c/u1150/` | 6 個 | 1.53e-5 ／ 1.34e-5 | 500/500 |
| 基準 s2b-B/u300（元の作り） | `exports/s2b-B/u300/` | 6 個 | 1.53e-5 ／ 7.63e-6 | 500/500 |
| s2d の最新（u410、書き出した時点） | `exports/s2d/u410/` | 8 個 | 2.29e-5 ／ 7.63e-6 | 500/500 |


### 4.1 フィーバー三麻のモデル（2026-12-31、Q-学習-1）
| モデル | 置き場所 | 入力 | 合法手の確率の差の最大（500 件／1 行ずつ 20 件） | logits の差の最大（記録だけ） | 最大確率の行動の一致 |
|---|---|---|---|---|---|
| fever2b の best.json（u800。`runs/fever2b/best.pt` ＝ u800 の EMA の重み、sha256 84d8c994…） | `C:/Users/tetsu/mj-exports-next/fever2b/u800/` | 15 個 | 3.56e-6 ／ 7.36e-7 | 2.57e-5 | 500/500 |

- 置き場所は ③ のモデル（入力 opp_facts_ext が増えた時）と同じ形：対戦の受け口（manifest の読み方）ができるまでは `mahjong-dev/exports` に置かない
  （そこは mj-wasm のテスト `fixture_observations_are_rebuilt_exactly` が全部のモデルを読む）。対戦は `MJ_EXPORTS` で指して試せる
- 直し：`predict_v2.py` の段 B の、ONNX にできない 3 か所（長さがデータで決まる `torch.zeros(len(rows), …)` とその一部への書き込み、`torch.diag_embed`、
  聴牌の人数をテンソルから float にする所）を、値が 1 ビットも同じ形に替えた（`tests/test_predict_v2.py` の `test_stage_b_onnx_forms_bit_equal`：
  方策の logits・価値・予測の頭の全部の出力と全部の重みの勾配が、直す前の形と `torch.equal`。直す前の形に戻すと
  `test_fever_wide_obs_v3_model_exports_and_matches_torch` が書き出しで落ちる〔predict_v2.py:217、2026-12-31 に確かめた〕）
- 天鳳三麻の s3@u560 は、直す前と後のコードで書き出し直して比べた：fixture は全部のファイルがバイトで同じ、manifest は `onnx`（グラフが変わったので
  sha256 と大きさ 19,078,501 → 17,754,320 バイト）のほかは同じ、500 件と 1 行ずつ 50 件の ONNX Runtime の logits がビットで同じ。
  使っている `mahjong-dev/exports/s3/u560` は書き替えていない

## 5. 学習への影響
- モデルの中の待ちのビットの取り出し（`model.wait_bits`）を、ONNX が受け付ける形（ビットのシフト → 2 のべき乗での整数の割り算と 2 の余り）に書き換えた。非負の整数では同じ値（テスト `test_wait_bits_equal_bit_shift`）。D-147・D-150 のテストのまま
- `onnx`・`onnxruntime`・`onnxscript` は開発用の依存（`dev`）に足した。学習の依存は変えていない

## 6. OBS_V2 のモデル（本 3 の形）を対戦に載せるのに要るもの（案、2026-12-17。**作っていない**）
今は `export_onnx.policy_inputs` が `obs_v2` のモデルで止まる。本 3 の形を採ると決まってから作る。

**足す入力（4 個、1 行 5,268 バイト。WASM からは float32 で渡す案なら約 10 KB）**

| 名前 | 型（案） | 形 | 中身 |
|---|---|---|---|
| `state_x` | float32 | (batch, 27) | フリテン・自分のドラ・役までの距離など |
| `events_x` | int16 | (batch, 192) | 出来事ごとの赤の印。`events` と同じ位置 |
| `tile_x` | float32 | (batch, 37, 60) | 打牌の候補ごとの形・役・点差の条件 |
| `act_x` | float32 | (batch, 12, 14) | 和了・鳴き・見送りの枠 |

学習では `tile_x`・`act_x` を f16 で持つ。**WASM が f32 のまま渡すと学習と丸めが違う**ので、渡す前に f16 に丸めて戻すか、確かめの確率の差（1e-4 以下）で問題がないことを示すか、どちらかが要る。

| 仕事 | 持ち物 | 大きさ［推測］ |
|---|---|---|
| `export_onnx`：4 個の入力、fixture の卓を `obs_x=True` に（今は渡していない）、manifest の観測の版、テスト（小さな OBS_V2 のモデル） | 学習 | 60〜100 行。モデルの計算に ONNX で難しいものは見当たらないが、書き出しは未実測 |
| mj-features：`Observer::observe_with_x` がもうある | 学習 | 変更なし（f16 の丸めをここに置くなら 10 行ほど） |
| mj-wasm `model.rs`：`ModelInputs` に 4 個、`to_json`、fixture の突き合わせ、manifest の大きさの確かめ | 対戦 | 80〜150 行とテスト |
| `web/packages/engine` の `policy.ts`：`Observation` と行の組み立てに 4 個（型と形は manifest から作るので、推論の所は変わらない見込み） | 対戦 | 20〜40 行とテスト |
| オンライン対戦のサーバー：同じ `policy.ts` を使うので、通して確かめる | 対戦 | ほぼ確かめだけ |

- **順番**：① 学習が小さな OBS_V2 のモデルの書き出しと fixture を作る → ② 対戦が WASM と TS を合わせる（fixture で全部の入力が一致）→ ③ 学習が本物のモデルを書き出す。①と②の境目は上の入力の表
- **重さ（どれも未実測）**：`tile_x` の計算がブラウザの 1 手をどれだけ延ばすか。`GameSession.observation` は JSON の文字列なので、数が約 2,400 個増える。重ければ、この 4 個だけ型付きの配列で渡す。OBS_V2 でないモデルには作らない（manifest の `inputs` を見る）形にすれば、今のモデルの速さは変わらない
- ルールエンジンと観測の実装は 1 つのまま（D-043）。TS で計算し直さない
