"""実験の設定（1実験1ファイル、`python/mjrl/configs/*.toml`。冒頭の `purpose` に「何を確かめる実験か」を書く）。

値の意味と初期値の根拠は docs/spec/RL_TRAINING.md（§2.2 PPO、§3 プール、§5 統計、§6 評価）。
"""

from __future__ import annotations

import dataclasses
import tomllib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


@dataclass
class EnvCfg:
    rules: str = "tenhou-sanma-v1"  # 凍結の名前（旧の値、SANMA_RULES_FIX_PLAN §2）。新① からの設定は直した名前を書く
    # 1局戦（①・②）は single、③は hanchan
    length: str = "single"
    tables: int = 512
    # 卓（mj-py の rayon の池）のスレッドの数。0 は rayon の既定（RAYON_NUM_THREADS か論理コアの数）
    threads: int = 0
    # 学習のプロセスの torch（OpenMP・MKL）のスレッドの数（2026-12-28、オーナー：新しい ② の T1・T2）。0 は今までどおり決めない（torch の既定）。
    # 1 以上なら train.py の始めに cpu_threads.apply_split(torch_threads, threads) で決める（interop 1・OMP/MKL/RAYON の環境の変数も）
    torch_threads: int = 0
    seed: int = 1
    reward: str = "tenhou-sanma-7dan+"
    max_events: int = 192
    # CURRICULUM_V2 §14・§17.4：学習の卓の始まりの状態の袋（mjrl.start_bag のファイル、jsonl.gz）。空なら東 1 局から（今までと同じ）。
    # 学習の卓（Collector）だけに使う。評価の始まりの状態は評価の設定で決める
    start_bag: str = ""
    # CURRICULUM_V2 §5：3 着確定の和了を AI の手から外す（mj-py の skip_win の印。学習・評価・配信の方策と RuleBot の席）。
    # §5 の条件 1（天鳳の報酬で学んでいる：点数の係数 0）を満たす段（新③ 以降）だけで立てる。合法手（mask）・牌譜は変えない
    skip_win: bool = False

    def overrides(self) -> str:
        return "" if self.length == "hanchan" else f"[table]\nlength = '{self.length}'"


@dataclass
class ModelCfg:
    # D-048：中の案（4層・256次元）
    layers: int = 4
    d_model: int = 256
    heads: int = 8
    ff: int = 1024
    critic_hidden: int = 128
    # D-071：打牌の行動の logit に、その候補自身の特徴から全候補で共有する小さなネットワークで計算した項を足す
    cand_head: bool = False
    cand_hidden: int = 64
    # D-083・D-084・D-087：候補ごとの項に、mj-features の cand_x（待ち・ダマの役と点数・良い形・守り）を足し、
    # 立直の打牌だけに足す項・ポンの項・見送りの項を持つ（cand_head と一緒に使う）
    cand_v2: bool = False
    # D-101：北抜き・暗槓・加槓・大明槓の候補ごとの項（cand_x の末尾の 70 × 6。最後の層は 0 で始める。cand_v2 が要る）
    cand_kan: bool = False
    # D-100・D-105：判断の材料を予測する頭（mjrl.predict）を学習の中に入れ、段 B の予測（放銃・和了する人・点数の移動）と
    # 山の残りの読み（待ちの、山に残っていそうな枚数と見えている牌から数えた残り）を、候補ごとの方策の項の入力に足す（最後の層は 0 で始める）
    predict: bool = False
    predict_hidden: int = 128
    # 予測の頭の人数（三麻は 3）
    predict_players: int = 3
    # D-151：予測の作りの直し（案 1、mjrl.predict_v2）。読みは相手ごとの理解から一緒に、結論は読みから順序立てて組み立てる。
    # predict と一緒に使う（predict の段 A・段 B と方策の項の入り口を置き換える。入り口は 0 で始める）
    predict_v2: bool = False
    # 2026-12-10（調査 ④B・L3、③ から使う）：予測の頭が読む相手ごとの事実の幅。36 ＝ D-151 の事実だけ（s2d まで）、
    # 76 ＝ 通った牌 34 と役牌の副露 6 を足したもの（mj-features の OPP_FACT_WIDTH）。観測の事実は常に 76 で、モデルは先頭のこの幅だけを読む
    opp_fact_width: int = 36
    # L3：役牌をポン・槓した相手の、その役牌の役の予測を作りで 1 にする（立直している相手を聴牌に置くのと同じく、ルールで決まる事実。
    # opp_fact_width = 76 のときだけ使える）
    yakuhai_fixed: bool = False
    # 2026-12-11（オーナーの判断、s3b）：方策の候補ごとの項に、予測の頭の材料を全部（相手ごとの放銃・和了する人・和了した人ごとの点の動き・
    # 点差・局の後の着順の確率・着順への寄与・待ちの残り）入れる、少し大きな項（mjrl.rank_contrib.POLICY3_FEATS）。最後の層は 0 で始める。
    # 着順の予測の仕組み（RankNet）の写しをモデルの中に持つ（学習はしない。③ の学ばせ直しのたびに写す）。predict_v2 と一緒に使う
    pred_policy3: bool = False
    # 2026-12-11（オーナーの判断、聴牌のずれの直し ①）：相手の聴牌を、シャンテン数の分類から切り離した専用の出力（BCE）で学ぶ。立直した相手は 1
    tenpai_bce: bool = False
    # OBS_V2（OBS_V2_PLAN、D-170・2026-12-13 のオーナーの決定）：観測の新しい版の足した配列（mj-py の obs_x）を読む。足した層の最後は 0 で始める
    # （始めた直後の方策は同じ）。cand_v2 が要る。学習・評価・見張り・配信の VecEnv は obs_x=True で作る（mjrl.model.obs_x_of）
    obs_v2: bool = False
    # OBS_V3（OBS_V3_DESIGN §J、オーナー 2026-12-19 の案 M1）：観測の版 3 の配列（mj-py の obs_x=3：state_x3・events_x・tile_ids3・tile_x3・act_x3）を読む。
    # 入れ方は版 2 と同じ（state_x3 は MLP で状態トークンに足す、tile_x3 は行ごとの MLP を tile_ids3 で 37 種の候補に置く、act_x3 は枠ごとの MLP）。
    # rules_x3 は読まない（新①）。新① はゼロから始めるので、足した層もふつうの初め方（最後の層を 0 にしない）。obs_v2 と一緒には使わない。cand_v2 が要る
    obs_v3: bool = False
    # CURRICULUM_V2 §9.2（オーナー 2026-12-19）：放銃の打点の翻の段の頭（打牌の候補ごと × 相手ごとに、当たらない・1〜4 翻・満貫〜役満の 10 区分）。
    # 答えは mj-py の label_han_step（VecEnv(label_han_step=True)、Kyoku::deal_in_by の本物の値）。入力は段 B と同じものを止めて通す（幹・段 A・方策に流さない。
    # まず測るだけ）。predict_v2 が要る。既定 false（今までのモデル・チェックポイントはそのまま）
    han_step_head: bool = False
    # OBS_V3_DESIGN §D.3・§J.11（オーナー 2026-12-18 の決定、2026-12-20 に新① の前に入れる）：鳴き・槓・北抜きの枠の行動の項（act_x3 の枠ごとの MLP）の入力に、
    # 段 A の牌ごとの放銃の確率 p（deal_in_kind、勾配を止める）から (a) 切れる牌の印の中の p の最小・(b) 形を保つ牌の印の p の 2 つを足す（印が全部 0 の枠は 0）。
    # obs_v3 と predict_v2 が要る。既定 false
    call_terms_v3: bool = False
    # pred_policy3 の局の後の計算に使うルール（Config を読むときに env から入れる）と、着順の予測の仕組みの大きさ・配給原点
    rank_rules: str = ""
    rank_overrides: str = ""
    rank_hidden: int = 64
    rank_start_points: int = 35000
    # CURRICULUM_V2 §17.2（フィーバーの①、2026-12-22）：広い卓の足した配列 `fever_x`（128）を状態トークンに足す（MLP）。広い卓（行動 370）の卓だけ
    fever_x: bool = False
    # Q-学習-5 の答え（オーナー 2026-12-31）：フィーバーの観測の版 2。相手の抜きでの昇格の近さ `fever_opp`（24）も状態トークンに足す（MLP）。
    # fever_x が要る。卓は mj_py.VecEnv(..., fever_opp=True)（x_env_kw が渡す）。false なら今の版（入力は 1 ビットも変わらない）
    fever_opp: bool = False
    # CURRICULUM_V2 §16 の 1・3：ルールの配列 `rules_x3`（rules 129 ＋ rules_ext の固定の一覧）を状態トークンに足す（MLP）。値はルールで決まる定数
    # （`rules_x3_rules`・`rules_x3_overrides`。Config を読むときに env から入れる）。列の名前の一覧はモデルのファイルに残り（`rules_x3_keys`）、
    # 読み込むときに今の一覧の始まりと同じかを確かめる（mjrl.checkpoint.check_rules_x3）
    rules_x3: bool = False
    rules_x3_rules: str = ""
    rules_x3_overrides: str = ""
    rules_x3_keys: list = field(default_factory=list)
    # CURRICULUM_V2 §17.8.16（オーナー 2026-12-24）：局の点の移動の予測（段 B の delta・delta_log・delta_given_winner・draw_delta）の単位。
    # 点 ÷ delta_scale で学び、注釈・分析は × delta_scale で点に戻す。供託 1 本の値（riichi_deposit ÷ delta_scale）と聴牌料（観測の
    # 点 ÷ points_scale → 点 ÷ delta_scale）はルール（delta_rules・delta_overrides。Config を読むときに env から入れる）から決める。
    # delta_rules が空（この欄の前のモデルのファイル）なら前の決まった値（供託 0.1・聴牌料はそのまま、割る数 10000）
    delta_scale: float = 10000.0
    delta_rules: str = ""
    delta_overrides: str = ""


@dataclass
class PpoCfg:
    # 2026-12-11（オーナーの判断、s3b・s3c の始め直し）：学習率・エントロピー係数の下げ方の位置をこの更新の数だけ進めて始める（続きの実験。u560 から続けるなら 560）
    schedule_offset: int = 0
    # 2026-12-11：このチェックポイントの最適化の状態（Adam のモーメント）を、名前の同じ重みに引き継ぐ（空なら引き継がない）
    init_optimizer_from: str = ""
    # 2026-12-11（s3b）：0 から育つ候補ごとの項 pred_policy3 だけの学習率（下げ方は本体と同じ割合）
    p3_lr: float = 1e-4
    # 2026-12-17（オーナー）：OBS_V2 の足した欄を読む層（model の x_*）だけの学習率（下げ方は本体と同じ割合）。0 なら今までどおり本体と同じ 1 つの組
    x_lr: float = 0.0
    steps_per_update: int = 128
    minibatch: int = 4096
    epochs: int = 3
    clip: float = 0.2
    gamma: float = 0.995
    lam: float = 0.95
    lr: float = 3e-4
    lr_final: float = 3e-5
    ent_coef: float = 0.01
    ent_coef_final: float = 0.001
    vf_coef: float = 0.5
    value_clip: float = 0.2
    max_grad_norm: float = 0.5
    target_kl: float = 0.02
    # 学習率・エントロピー係数を下げきる更新の回数。D-136：0 なら実験の長さ（stop_at_update）に合わせる
    # （以前の既定 20,000 では実際にはほぼ一定だった。以前の実験は config に 20000 と書いてあるのでそのまま再開できる）
    total_updates: int = 0
    # BF16 の自動混合精度（Transformer の部分）
    bf16: bool = True
    # 案 2（オーナー 2026-12-24、フィーバーの② から）：集めの推論（学ぶ席・相手の席）を、1 回に並ぶ行がこれより多い step だけ、この行の数ずつ区切って回す。
    # 0 なら区切らない（今までの設定と 1 ビットも同じ）。この数以下の step は区切らない形と同じ呼び方。CPU では区切っても 1 ビットも同じ。
    # GPU では区切ると値が変わる（bf16 の行列の積が行の数で変わる。区切らない形でも並ぶ行の数で変わるのと同じ大きさ、2026-12-24 の測り）
    infer_chunk: int = 0
    # CURRICULUM_V2 §18.5 の b（オーナー 2027-01-01）：集めの 1 step の行を、推論 1 回分ずつ CPU で取ってから GPU に移す（rollout.row_putter）。
    # false は今までどおり step の行を全部 GPU に移す（打ち直しの卓が 35 万を越えると、ここで GPU のメモリが足りなくなった。runs/fever1a_trial32 の u3）。
    # 取る行と順は同じなので、渡る値は 1 ビットも同じ（test_h2d_rows）
    h2d_rows: bool = False
    # D-063 案1：イベント列の長さの近い行でミニバッチを作る（ミニバッチの順番は乱数で混ぜる）
    length_grouped: bool = False
    # アドバンテージの正規化："minibatch"（ミニバッチごと）か "batch"（1回の更新のデータ全体で1回）。
    # 長さでまとめたミニバッチは局の序盤・終盤に偏るので、ミニバッチごとに正規化すると局面の段階ごとの差が消える。"batch" を使う
    adv_norm: str = "minibatch"
    # D-061：共有の幹にかかる勾配の大きさを項ごとに測るミニバッチの数（1回の更新の最初から。0 で測らない）
    grad_share_minibatches: int = 1
    # RECHECK_CORRECT_PLAN §2.4・§8 の 0 の測り（G5）：上と同じミニバッチで、幹にかかる全体の勾配（全部の項の和、全体のクリップの前）の大きさと、
    # 打ち比べの項の大きさ ÷ それ を記録する（grad_trunk_all・grad_trunk_recheck_over_all）。既定の False は今まで（記録しない）
    grad_share_all: bool = False
    # D-117：頭ごとの損失を、学ぶ前（新しい対局の行）と学んだ後で測る行の数（0 で測らない）
    heads_check_rows: int = 2048
    # D-070：ポン・大明槓ができる判断にだけ、エントロピーの下限の損失 call_ent_coef × max(0, call_ent_floor − H) を足す
    # （その判断の行の平均。0 で足さない）
    call_ent_coef: float = 0.0
    # CURRICULUM_V2 §18.6（B、Q-学習-9。オーナー 2027-01-01 22:50）：合法手の一様な分布との KL(一様 ‖ π) の重み β（ppo.kl_uniform_coef）。
    # 0 なら足さない（今の学習と同じ）。方策の更新 u < kl_uniform_hold は kl_uniform、その後は kl_uniform × (hold ÷ u)^kl_uniform_power、
    # kl_uniform_zero_at（> 0）からは 0
    kl_uniform: float = 0.0
    kl_uniform_hold: int = 1
    kl_uniform_power: float = 0.5
    kl_uniform_zero_at: int = 0
    call_ent_floor: float = 0.3
    # ---- CURRICULUM_V2 §8.1・§13.5（オーナー 2026-12-18）：新しい段の学習率・エントロピーの形。既定（"linear"）は今までどおり
    # "linear"：学習率・エントロピー係数を実験の長さで線形に下げる（D-136）。
    # "warmup_floor"：価値だけの期間（value_only_updates）の後、最初の warmup_updates で 0 から lr まで上げ、
    # 予定の長さ（total_updates。価値だけの期間を含めない）の decay_frac で lr_final まで線形に下げ、以後は lr_final のまま。
    # エントロピー係数は ent_hold まで ent_coef、ent_decay_end までに ent_coef_final へ線形、以後は ent_coef_final
    schedule_form: str = "linear"
    warmup_updates: int = 10
    decay_frac: float = 0.75
    ent_hold: int = 0
    ent_decay_end: int = 0
    # 報酬が変わる段の初めに、幹も方策の頭も止めて価値の頭（value_head・critic_in）だけを学ぶ更新の数（§8.1 の 4）。0 なら使わない
    value_only_updates: int = 0
    # CURRICULUM_V2 §17.8.7 の案 2（2026-12-22）：価値だけの期間に、方策の頭（とほかの頭）は止めたまま、幹も価値の損失で学ぶ。
    # 幹が動くので方策も動く：その期間の近似 KL（方策の期間と同じ式）を stats の train.approx_kl に残す。既定 false（今までの設定は何も変わらない）
    value_only_trunk: bool = False
    # 設定の誤りの見張り（§8.1 の表）：方策を学ぶ更新の band_from〜band_to の近似 KL・クリップの割合の中央値が帯 [下, 上] の外なら、
    # 自動で直さず STOP を置いて止まり、events.jsonl に書く。空なら見ない
    kl_band: list = field(default_factory=list)
    clip_band: list = field(default_factory=list)
    band_from: int = 10
    band_to: int = 50
    # Q-学習-3 の答え a（オーナー 2026-12-31）：学習率の下限の段の帯を、その段の始めの方策の更新の窓 [始め, 終わり]（両端を含む、方策の更新の番号）の
    # 近似 KL・クリップの割合から作る（§8.1 の式：実測の最小の 1/2 〜 最大の 2 倍、4 桁に丸める）。作った帯は run の band_floor.json と events.jsonl の
    # band_floor_made に残し、窓の終わりより後の見張り（_watch_band）はこの帯で見る。窓の中の見張りはしない。窓より前は kl_band・clip_band のまま。
    # 知らせるだけで STOP は置かない（今の見張りと同じ）。空なら今まで
    band_floor_make: list = field(default_factory=list)


@dataclass
class ProbeCfg:
    """止める決まりの見張り：決まった仕事を短く回して、その秒を基準と比べる（オーナー 2026-12-24、フィーバーの② から。CURRICULUM_V2 §17.8.15）。
    仕事の中身（枝分かれの卓・半荘の数）によらず、機械と学習のプロセスの遅れだけを測る。every 0 なら回さない（今までの設定は変わらない）。
    数（基準の回数・倍率・続けて超える回数）は始める前に固定する（§17.8.15）"""

    every: int = 0  # この更新ごとに回す（0 は回さない）
    tables: int = 64  # 決まった卓の数（牌山の種は seed から固定）
    steps: int = 40  # 集めの step の数
    train_minibatches: int = 8  # 学びの前向き・逆向き（重みは更新しない）のミニバッチの数
    minibatch: int = 256
    seed: int = 0x5EED_2412
    base_n: int = 5  # 基準：始めと再開の後、重ならない最初の 5 回の中央値
    slow: float = 1.2  # 基準の 1.2 倍を超えたら遅い
    consecutive: int = 2  # 遅いが 2 回続いたら止める（重なった回は判定しない・数えない）


@dataclass
class WatchCfg:
    """CURRICULUM_V2 §9.2 の見張り（測るだけ。学習は変えない。オーナー 2026-12-18）。既定は全部 false（今までの記録のまま）"""

    # RECHECK_CORRECT_PLAN §2.1 の H の見張り（オーナー 2026-12-27）：毎更新、学んだ後の重みで PPO の行からでたらめに 4,096 行の合法手のロジットの幅
    # （最大 − 最小）・|ロジット| の最大を種類ごとに（中央値・90%）stats の watch.logit_spread に書く（runs/collapse6b の collapse_probe と同じ物差し）。知らせるだけ
    logit_spread: bool = False
    # 予測の項の効き：学習する席の判断（合法手 2 つ以上）で、予測の項を 0 にすると一番の手が変わる割合（種類ごと、毎更新。u50 ごとは stats から集める）
    term_effect: bool = False
    # E：打ち比べの見張り。「確信しているのに打ち比べと逆」の割合（種類ごと）、種類ごとの完了の数、
    # 段 B の当たり（その更新で初めて使う判断の選ばなかった候補、学ぶ前の予測。和了する人の Brier と自分の和了の較正）
    recheck: bool = False
    # G：利得のぶれの内訳（CURRICULUM_V2 §9.2、新① の u50 ごろに 1 回）。この更新の番号で 1 回だけ測る（0 は測らない）。
    # 完全な Q があれば消せる「後の自分の手の抽選のぶれ」が GAE の利得の分散に占める割合。種類ごとの手の本当の差 q は打ち比べの平均[A²]（strength = "kind"・"single"）
    adv_split_at: int = 0


@dataclass
class PredictLossCfg:
    """D-100：予測の頭の損失の重み（model.predict のとき）"""

    yaku: float = 0.1
    deal_in: float = 0.1
    winner: float = 0.1
    delta: float = 0.1
    # 選ばなかった候補（D-099 の枝分かれの結果）の重み
    branch: float = 0.1
    # 2026-12-15（オーナー、STAGE3_PLAN §11.5）：枝分かれの結果で学ぶ項（winner ＋ delta）の、1 更新の重みの合計。0 より大きければ、recheck の強さの設定
    # （coef・spread・rows_per_minibatch・strength・weight_once・grad_cap）から切り離し、持っておく判断の全部の平均に この値 を掛けて、1 更新に 1 回だけ
    # （最初のエポックの最初のミニバッチ）学ぶ。このとき branch は使わない。0 なら今まで（recheck の損失の中で branch を掛け、recheck.coef と
    # 使い回しの回数もそのまま掛かる：1 更新の合計は s3d1 0.05・s3d2 4.2・s3d2c 21.0 になり、s3d2・s3d2c で delta の頭が壊れた）
    branch_per_update: float = 0.0
    # D-116：結果の予測は、ためた終わった対局から何ミニバッチごとに学ぶか
    outcome_every: int = 8
    # D-116：ためる更新の数と、1回の更新でためる行の数の上限
    outcome_buffer_updates: int = 4
    outcome_rows_per_update: int = 16_000
    # D-151（predict_v2）：相手ごとの「今この牌でロンされるか」の答え（段 A と段 B をつなぐ。読みと幹に流す、D-153）
    ron_by: float = 0.1
    # D-151（predict_v2）：流局したときの聴牌（局の結果の答え。幹と段 A には流さない）
    draw_tenpai: float = 0.05
    # OBS_V2 §4（B6 の 2）：打点の区分の頭（model.obs_v2・model.obs_v3 のモデルだけが持つ。幹と段 A には流さない）
    win_class: float = 0.05
    # CURRICULUM_V2 §9.2：放銃の打点の翻の段の頭（model.han_step_head のときだけ。幹と段 A には流さない）
    han_step: float = 0.05


@dataclass
class RewardCfg:
    # 1a：和了 = +1（D-051）。1b：局収支（±打点 ÷ score_scale を log1p で縮める）。2・3 は次の段で作る。
    # f1：フィーバーの①（和了の回数 ＋ 荒牌流局で聴牌なら 1。CURRICULUM_V2 §17.2）
    # f2：フィーバーの②（局の報酬 ＝ レーキの後の点の差 ÷ score_scale。log をかけない。CURRICULUM_V2 §17.7 の 1）。
    #     score_scale と shanten_coef は設定に書いた値だけを使う（既定の値では動かさない：from_dict が落ちる。F2_EXPLICIT）
    stage: str = "1a"
    # 段の名前（CURRICULUM_V2 の新①〜⑨。オーナー 2026-12-19 の案 S1）：画面・記録に出す名前。stage（報酬の段の鍵）とは別。
    # 空なら書かない（旧の実験。配信は stage から今の stageLabel で出す）。stats.jsonl・curriculum.jsonl・eval.jsonl・チェックポイントに入る
    stage_name: str = ""
    # ポテンシャル Φ = −シャンテン数 × shanten_coef（γ は ppo.gamma と同じ、D-051）
    shanten_coef: float = 0.1
    # 1b：局収支のもと（D-073 で既定は "score_delta"）。"hora_delta"（和了の精算 hora.deltas の和：和了者 ＋、放銃者・ツモの支払い −。本場・供託を含み、
    # 立直棒・ノーテン罰符を含まない）か "score_delta"（局の始めと終わりの持ち点の差。立直棒・ノーテン罰符も含む）
    b_source: str = "score_delta"
    # 1b：報酬 = sign(v) · log1p(|v| / score_scale)（02_RL_DESIGN：1万点で割って log1p）
    score_scale: float = 10000.0


@dataclass
class Stage3Cfg:
    """③（半荘、STAGE3_PLAN §6、2026-12-10）：着順の予測の仕組みを ③ の対局で並列に学ぶ"""

    # この回数の更新ごとに学ばせ直す（新しい版は、それから始まる対局から使う。進行中の対局は始めの版のまま）
    retrain_every: int = 25
    # 学ばせ直すのに要る局の始まりの状態の数（それまでは版 0：今の持ち点の順位）
    min_states: int = 20_000
    # 取っておく状態の数の上限（古いものから捨てる）
    data_cap: int = 200_000
    epochs: int = 3
    lr: float = 1e-3
    hidden: int = 64
    # 配給原点（予測の仕組みの入力の持ち点の基準）
    start_points: int = 35000
    # 2026-12-11（s3b・s3c）：③ の続きを始めるとき、このチェックポイントの着順の予測の仕組み（stage3 の版）を最初の版にする（空なら版 0）
    init_net_from: str = ""


@dataclass
class AuxCfg:
    # D-050：重み 0.1 から（タスクごと）
    opp_hand: float = 0.1
    opp_shanten: float = 0.1
    opp_tenpai: float = 0.1
    opp_waits: float = 0.1


@dataclass
class PoolCfg:
    # D-052。①-a は self_only = true（自分自身とだけ打つ）
    self_only: bool = True
    latest_frac: float = 0.5
    # 「最新から n バージョン以内」の n と、プールに入れる間隔（更新の回数）
    n: int = 10
    save_every: int = 50
    # 新しいものほど重く：重み ∝ decay^(新しい方からの順番)
    decay: float = 0.8
    # 記念のチェックポイント（D-053）を残す間隔
    memorial_every: int = 1000
    # D-130：1 回の更新で過去の席に座らせる版の数（重み ∝ decay^j で重複ありで引く。0 なら窓の全部から）
    active_k: int = 0


@dataclass
class CkptCfg:
    every: int = 10
    keep: int = 3
    # この更新の回数のモデルを runs/<name>/models/ に残す（後で比べるため。評価の待ちとは別）
    model_snapshots: tuple[int, ...] = ()


@dataclass
class SamplesCfg:
    # 一定間隔で最新のモデルの自己対戦の牌譜（全情報版）と注釈を runs/<name>/samples/ に書く
    every: int = 50
    games: int = 2
    seed: int = 777
    # 行動の選び方："sample"（確率どおりに抽選）・"greedy"（一番確率の高い行動）。それぞれ games 局（同じ牌山）
    modes: tuple[str, ...] = ("sample", "greedy")
    # 選び方ごとの局の数（0 なら games）。greedy の局は sample の局と同じ牌山から順に使う
    games_sample: int = 0
    games_greedy: int = 0
    # 2026-12-04：半分は毎回同じ牌山（fixed：同じ配牌で打ち方の変化を見る）、半分は毎回新しい牌山（fresh：学習・評価と重ならない名前空間）。
    # ファイルは <game_id>.<fixed|fresh>.<sample|greedy>.mjlog.jsonl（RL_TRAINING §18）。False なら今までどおり（回ごとに牌山を進める）
    fresh_half: bool = False
    # D-134：注釈に全部の候補の予測と切る前の読みを書く（LOG_FORMAT §6.1。予測の頭のあるモデルのとき）
    predict_detail: bool = True


@dataclass
class GpuCfg:
    # 温度による待機（02_RL_DESIGN）：limit 以上なら resume 以下に下がるまで待つ
    temp_limit: int = 83
    temp_resume: int = 78
    # PyTorch が使ってよい VRAM の割合（ほかのアプリと合わせて VRAM を超えると、Windows は共有メモリに溢れさせて極端に遅くなる）。
    # D-138：学習・評価・配信を合わせて一番重い瞬間でも 13.0GB 以下（既定は D-138 の値。以前の実験は config.json に値が残る）
    # 2026-12-19（オーナーの OK）：0.45 → 0.39（6,358 MiB。OBS_V3_DESIGN §J.12。num_ooms が 1 回でも、1 更新が 20% 以上延びたら止めて報告）
    memory_fraction: float = 0.39
    # D-129：評価のプロセスの割合と、PyTorch のメモリの確保の仕方（PYTORCH_CUDA_ALLOC_CONF。空なら触らない。最初の確保より前に設定する）
    eval_memory_fraction: float = 0.1
    alloc_conf: str = "expandable_segments:True"
    # D-138：学習の Transformer の層の中の値を backward で計算し直す（学習の中身は同じ。メモリの最大が下がり、時間が少し延びる）
    grad_checkpoint: bool = True


@dataclass
class EvalCfg:
    # 評価用の牌山（学習の game_seed とは別の名前空間）。三麻はデュプリケートで席の並び6通り
    seed: int = 900001
    walls: int = 500
    tables: int = 256
    # 何更新ごとのチェックポイントを評価するか
    every: int = 50
    memorials: int = 3
    # CURRICULUM_V2 §8.2・§13.6（オーナー 2026-12-18）：重みの移動平均（EMA）を評価だけに使う。1 更新ごとに EMA ← ema_decay × EMA ＋ (1 − ema_decay) × 今の重み。
    # 評価の待ち行列（eval_queue）とスナップショット（ckpt.model_snapshots）に書くモデルを EMA の重みにする。
    # 自己対戦・プールの相手・打ち比べ・学習・配信用の途中の牌譜（samples）は今の重みのまま。0 なら使わない（今まで）
    ema_decay: float = 0.0
    # 行動の選び方（両方の打ち手に同じものを使う）："sample"（確率どおりに抽選）・"greedy"（一番確率の高い行動）
    modes: tuple[str, ...] = ("sample", "greedy")
    # 最良のモデルの更新・カリキュラムの目安・rating.jsonl の ratings に使う選び方（ほかの選び方は by_mode に記録する）
    rating_mode: str = "sample"
    # 目安（D-060 など）に達したら、学習を止める（runs/<name>/STOP を置く。段の切り替えはしない、D-056。D-072）
    stop_training_on_gate: bool = False
    # D-078：レーティングを実験をまたいでつなぐ。前の段の実験の run-dir（古い順）。その pairs.jsonl も読み、
    # 名前に実験の名前を付けて（s1a2/u0000175 など）1つの計算にまとめ、runs/<name>/rating_lineage.jsonl に書く
    lineage_runs: tuple[str, ...] = ()
    # この実験の u0（u0000000）と同じ打ち手として結ぶ、前の実験の打ち手（例 "s1a2/u0000175"。init_from のモデル）
    link_u0_to: str = ""
    # D-079：段を切り替えたときだけ、前の段の最良のモデルと対局させる（u0 の次の評価で1回）
    prev_best: str = ""
    prev_best_name: str = ""
    # D-141：基準のモデル。重い評価のたびに RuleBot と並べて対局させ（レーティングにも載る）、② → ③ の目安で非劣性を見る（空なら使わない）
    reference: str = ""
    reference_name: str = ""
    # D-088：評価のたびに、候補同士の自己対戦（評価の牌山の名前空間）で行動の指標を測って behavior.jsonl に書く局の数（0 で測らない）
    behavior_games: int = 0
    # D-098：段の終わりの比較（実験どうし・目安の確認）に使う最終確認用の牌山。最良のモデルの選定には一度も使わない（mjrl.final_check）
    final_seed: int = 4200001
    final_walls: int = 2000
    # D-107：評価のたびに、判断の種類ごとにこの数を抜き取って判断の質（期待値の高い方を選んだ割合）を測り quality.jsonl に書く（0 で測らない）
    quality_per_kind: int = 0
    quality_reps: int = 8
    # D-109：判断の質は何更新ごとに測るか
    quality_every: int = 50
    # D-114：軽い評価（RuleBot と、毎回新しい牌山）。何更新ごとか（0 で使わない）と牌山の数、牌山の名前空間
    light_every: int = 0
    light_walls: int = 300
    light_seed: int = 7_100_001
    # D-114：伸びが止まった判定（light_every のとき）。直近 growth_evals 回の軽い評価の傾き（growth_span 更新あたり）の 95% 区間の上端が
    # growth_min より小さい（growth_modes の全部で）
    growth_evals: int = 12
    growth_span: int = 60
    growth_min: float = 0.01
    growth_modes: tuple[str, ...] = ("sample", "greedy")
    # D-114：最良の採用。"significant"（今まで：有意に勝つ）か "noninferior"（差の区間の下端が −noninferior_margin より上）
    adopt: str = "significant"
    noninferior_margin: float = 0.015
    # CURRICULUM_V2 §9.3・§9.4（新①・新② の門、オーナー 2026-12-18・12-19）："vs_past_best" なら、重い評価のたびに候補を前の最良（過去の自分）と
    # 同じ牌山・席の 6 通りで比べ（adopt は "significant"：差の 95% 区間の下が 0 より上で勝ち、勝てば置き換える）、eval.jsonl に gate を書く。
    # gate_streak 回続けて勝てず、gate_min_updates 更新が済んだら reached（RuleBot の門は使わない）。空なら今まで（段ごとの D-055 の目安）
    gate: str = ""
    gate_streak: int = 3
    gate_min_updates: int = 0
    # D-124：軽い評価のたびに、北抜きの見送りの割合と北抜きだけの判断の質を測る（抜き取る北抜きの判断の数。0 で測らない）と自己対戦の局の数
    kita_watch_per_kind: int = 0
    kita_watch_games: int = 400
    # D-120：重い評価・軽い評価をデュプリケートで打つか（False なら 1 局ごとに新しい牌山。重い評価も評価ごとに新しい牌山）
    duplicate: bool = True
    # D-117：頭の新しい行の損失が、評価で 2 回続けて割合だけの予測より悪ければ学習を止める（heads_eval.jsonl）
    heads_stop: bool = True
    # この更新より前の評価は数えない（学び始めの頭は割合だけの予測より悪いのが当たり前）
    heads_stop_from: int = 50
    # 頭ごとの数え始め（その頭だけ、この更新より前の評価は数えない。記録はする）。CURRICULUM_V2 §17.8.16：フィーバーの① で delta の割り方を
    # u83 で直したので、delta は直した後の 2 回目の評価（u125）から数える（{delta = 125}）。ない頭は heads_stop_from
    heads_start: dict = field(default_factory=dict)
    # D-134：評価のたびに予測の通信簿（mjrl.predict_card）を predict_card.jsonl に書く自己対戦の局の数（0 で書かない）と、選ばなかった候補を
    # 複製して打つ判断の数（種類ごと）・繰り返し
    predict_card_games: int = 0
    # D-156：評価のたびに予測のつじつまの検品（mjrl.predict_audit）を predict_audit.jsonl に書く自己対戦の局の数（0 で書かない）
    predict_audit_games: int = 0
    predict_card_branch_per_kind: int = 30
    predict_card_reps: int = 16
    # D-112・D-113：model.predict のとき、評価のたびに放銃の予測の較正・順番の正しさを測る自己対戦の局の数（0 で測らない）
    predict_games: int = 0
    # CURRICULUM_V2 §17.8（オーナー 2026-12-21）：評価の新しい形（柱 1〜3、mjrl.pillars）。"pillars" なら門（gate）の代わりに使う（gate は空にする）。空なら今まで
    scheme: str = ""
    # 柱 1（採用）：何更新ごとか・牌山の数・牌山の名前空間（＋ 更新の番号で毎回新しい組）・相手 X に選ぶ snap の間隔
    p1_every: int = 25
    p1_walls: int = 3200
    p1_seed: int = 40_900_001
    p1_versions_every: int = 25
    # 最初の「前に採用したモデル」：モデルのファイル（評価用、EMA の重み）・更新の番号・完全なチェックポイント（後戻り用）
    p1_start: str = ""
    p1_start_update: int = 0
    p1_start_ckpt: str = ""
    # 柱 2（伸びと忘れの見張り、止め時）：何更新ごとか・相手ごとの牌山の数・牌山の名前空間（毎回同じ組）・相手（"名前=モデルのファイル"）と RuleBot
    p2_every: int = 50
    p2_walls: int = 2000
    p2_seed: int = 45_900_001
    p2_opponents: tuple[str, ...] = ()
    p2_rulebot: bool = True
    # 止め時：過去の自分の相手の平均の線の、直近 p2_points 点の傾き（p2_span 更新あたり）の 95% 区間（ブートストラップ p2_boot 回）の上端が p2_eps より下
    p2_points: int = 6
    p2_span: int = 200
    p2_eps: float = 0.0123
    p2_boot: int = 2000
    # 柱 3（後戻り）：柱 1 で何回続けて有意に弱いと出たら、最後に採用したチェックポイントに戻すか
    p3_after: int = 2
    # 新③（CURRICULUM_V2 §17.8.4・§17.9、オーナー 2026-12-22）：柱 1・柱 2 の対局の始まりの状態の袋（mjrl.start_bag のファイル）。
    # 牌山ごとに 1 つ、牌山の種（柱 1 は p1_seed ＋ 更新、柱 2 は p2_seed）から決まる番号で引く。空なら env.start_bag、それも空なら東 1 局から
    start_bag: str = ""
    # 柱 1 の相手 X に、この run の snap のほかに入れるモデル（"名前=パス"。新③ の最初のうちの新② の snap）。
    # この run の snap が p1_x_extra_until 個になるまで入れる（記録の x_versions では -1, -2, … の番号）
    p1_x_extra: tuple[str, ...] = ()
    p1_x_extra_until: int = 4
    # 新しい ② の評価のプロセス（オーナー 2026-12-29 04:40）：torch と卓のスレッドの数（0 は前のまま：torch は既定、卓は env.threads）。
    # 1 以上なら evaluate.py の Evaluator が cpu_threads.apply_split で決め、評価の中の卓（柱・行動の指標など）を env_threads にする。
    # どちらかが 1 以上なら priority = "idle" が要る（評価のプロセスが自分を Idle にする。学習の 12 と合わせて 12 を越えるのは Idle の時だけの例外）
    torch_threads: int = 0
    env_threads: int = 0
    priority: str = ""
    # 学習が待つ（オーナー 2026-12-29 04:40）：学習の更新の番号が、最後に終わった柱 2 の点（pillar2.jsonl・後戻りで飛ばした pillars/skipped.jsonl）より
    # この数以上先なら、次の更新の前に、評価が追いつくまで待つ（0 は待たない。前の形）。scheme = "pillars" の時だけ
    wait_lag_updates: int = 0


@dataclass
class RecheckCfg:
    """D-099：確信している判断の抜き取り再検証を学習に組み込む（docs/research/RECHECK_PLAN.md §3）"""

    enabled: bool = False
    # 学習する席の判断のうち枝分かれさせる割合の目安（0.05〜0.1%）
    frac: float = 0.0005
    # 一番の確率がこれ以上の判断を優先する（確信している判断）
    conf_threshold: float = 0.9
    # 確信している判断の抜き取りの重み（そうでない判断は 1）
    conf_boost: float = 4.0
    # でたらめな抜き取りの割合（残りは確信を優先する抜き取り。偏りの補正と比べるため）
    random_share: float = 0.25
    # 繰り返しの数（D-093 の混ぜ直し、同じ回では全部の候補で同じ山と同じ行動の乱数）
    reps: int = 8
    # 方策の追加の目標 π_target ∝ π_old × exp(A/τ) の τ ＝ この倍数 × 候補の平均のぶれ（SE）の中央値（下限 tau_min）
    tau_mult: float = 2.0
    tau_min: float = 0.02
    # D-172（手順 ⓪ の誤り 3、案 (a′)）：候補の中で今の確率の一番高い手より、同じ繰り返しどうしの差の平均が「標準誤差 × target_floor_se」を超えて良い候補だけ、
    # 式の π_old をこの値（候補の中の割合）まで上げる。証拠のない候補はそのまま。0 なら今までの式
    target_floor: float = 0.0
    target_floor_se: float = 2.0
    # 2026-12-14（オーナー、STAGE3_PLAN §11.5）：目標の式の形（recheck_train.cand_target）。"exp" ＝ 今まで（π_old × exp(A/τ) を和 1 に戻す。
    # 信号がないときの平均が π_old より平らになる）、"linear" ＝ 案 (ii) π_old ⊙ (1 ＋ α λ g)、g ＝ (A − Σπ_old A)／τ、λ ＝ min(1, 1／(α max|g|))
    # （λ は A の符号を変えても同じなので、ぶれが 0 について対称なら平均がちょうど π_old）、"shrink" ＝ 案 (i) A を判断ごとの James–Stein の倍率
    # max(0, 1 − Σ Var(A)／Σ A²) で 0 の方へ縮めてから exp、"shrink_linear" ＝ 縮めてから linear
    target_form: str = "exp"
    target_alpha: float = 1.0
    # 案 (iii)：繰り返しを選ぶ回 S（偶数番）と動かす回 E（奇数番）に分け、S で一番の手との差が「標準誤差 × target_gate_se」を超える候補がある判断だけ、
    # E の値で目標を作る（ほかは π_old のまま）
    target_gate: bool = False
    target_gate_se: float = 2.0
    # 案 B（§11.4）：(a′) の選びを S で、上げ幅を E で決める（下限 ＝ target_floor × max(0, 2Φ(z_E) − 1)）。選ばれた判断は E の値で傾ける
    target_floor_split: bool = False
    # 2026-12-14（オーナー、§11.5 の (B)）：(a′)・案 B の選びの閾値 target_floor_se を「正規分布で k SE を超える片側の割合」と同じ割合の
    # t 分布（自由度 ＝ 選びに使う繰り返しの数 − 1）の点に直す（SD を少ない回数から見積もる分。S の 8 回なら 3 → 4.53）。新しい形（cand_target）だけ。False なら今まで
    target_floor_t: bool = False
    # 2026-12-14（オーナー、§11.5 の 3）：1 つの判断の重みの合計（使い回しと keep_updates の全部）を、1 回だけ学ぶときの重みに合わせる。
    # 使うたびの重みを「この更新で使う回数 × エポックの数 × 持っておく更新の数」で割る（recheck_train.once_scale）。False なら今まで
    weight_once: bool = False
    # 2026-12-14（オーナー、§11.5 の (A)、案 (iv)）：目標の中心。"old" ＝ 今まで（作った時点の π_old を傾けた目標）。"now" ＝ 学ぶときの今の方策 π_θ
    # （勾配を流さない写し）に、作った時点に決めた動き（目標 − π_old、和 0）を足し、0 未満を 0 にして和 1 に戻す（recheck_train.center_now）。
    # 勾配は「− 重み × 動き」で π_θ によらず、π_old へ引き戻す分（錨）がない
    target_center: str = "old"
    # §11.5 の (A) の (c)（オーナー 2026-12-14）：更新ごとに、recheck の判断の行と PPO の行（4,096 行）の方策の動き（学ぶ前と後の KL）と、その比を
    # stats の train.recheck_move_kl・ppo_rows_move_kl・recheck_move_kl_ratio に記録する（見張りだけで、学習は変えない）。False なら測らない
    log_move_kl: bool = False
    # 2026-12-15（オーナー、§11.5 の (b)・(オ-1)・(カ)・D (ii)）：判断ごとの強さ。"coef" ＝ 今まで（どの判断も coef）。
    # "info" ＝ 判断ごとに「PPO の行 K 本分」（K ＝ σ_adv²／Var(A)）。持ち上げの分は K·coef_a、傾けの分は K／λ_JS·coef_a
    # （coef_a ＝ τ／(N α λ σ_adv)、N は ppo.minibatch。coef は全体に掛ける倍数で、s3d2c は 1）。Var(A) と λ_JS は判断で 1 つの寄せた分散（オ-1）、
    # 案 B の選びは候補ごとの差の寄せた分散と t_point(target_floor_se, 7 ＋ d₀)（カ）、傾けはいつも E の回（D (ii)、切り替えなし）。
    # target_center = "now"・weight_once・target_form = "shrink_linear"・target_floor_split と一緒に使う（recheck_train.info_target）
    strength: str = "coef"
    # (オ-1)・(カ) の事前の値 (d₀, s₀²)：持っておく判断（直近 keep_updates 回）が prior_min_n 個に届くまでは v2 の値、届いたら更新ごとに
    # Smyth のモーメント法で見積もり直す（recheck_train.smyth_prior）
    prior_min_n: int = 512
    var_prior_d0: float = 1.67
    var_prior_s0: float = 0.0112
    sel_prior_d0: float = 1.181
    sel_prior_s0: float = 0.01203
    # 2026-12-17（オーナー、STAGE3_PLAN §13.2 の案 1）：smyth_prior で、分散がこの値以下なら 0 とみなして除く（丸めの残り 約 1e-33 が log で大きく外れ、
    # 事前の値を下げるため。本物の最小は v2 で 1.4e-8 なので 1e-12）。全部除かれたら設定の値に戻る。0 なら今まで（ちょうど 0 だけ除く）
    var_zero: float = 0.0
    # 2026-12-17（オーナー、§13.2 の案 2）、strength = "kind"：16 回をまとめて「1 回だけの答え」とみなし、強さ K を種類ごとに 1 つにする。
    # K_種類 ＝ σ_adv²／v_種類、v_種類 ＝ 平均[(答え − 今の予測)²]（recheck_train.kind_answer の e2 の、前の更新までに使った判断の平均）。
    # 数の少ない種類は全体の平均へ、全体は kind_var0（v2 の全部の判断の平均）へ、kind_prior_n 個分だけ寄せる。
    # 判断ごとの K・分散の寄せ・λ_JS・t の門・持ち上げは使わない（target_floor = 0・target_gate = false・target_floor_split = false・target_form = "linear"、
    # target_center = "now"・weight_once = true と一緒に）
    kind_prior_n: float = 50.0
    kind_var0: float = 0.01105
    # ---- CURRICULUM_V2 §7（オーナー 2026-12-18）：網羅型の打ち比べ。既定は今まで（"conf"・"top"・call_pairs なし）
    # selection = "uniform"：選択肢が 2 つ以上ある判断から同じ確率で選ぶ（確信の優先・種類ごとの割合・always_kinds を使わない）。
    # 1 更新に選ぶ数の見込みは per_update（確率 ＝ per_update ／ 選べる判断の数の移動平均。最初の更新は frac）
    selection: str = "conf"
    per_update: int = 0
    # cands = "all"：選んだ判断では合法手を全部打つ（"top" は今まで：選んだ手・確率の上位 2 つ・でたらめな 1 つ）
    cands: str = "top"
    # ポン・大明槓のできる判断（CURRICULUM_V2 §7、オーナー 2026-12-18）。False：uniform ではこの判断を選ばない（数だけ記録）。
    # True：ポンは「ポン＋切る牌」の組（切れる牌の全部）で打ち、ポンの値はポンの後の今の方策の確率で重みを付けた平均。
    # ポンの後の打牌の判断も網羅型の答えとして足す。大明槓・見送りは単独の行動。見張り pair_gap（一番良い切る牌の値を、繰り返しを半分に分けて偏らない形で）
    call_pairs: bool = False
    # strength = "single"：強さ K を全部の判断に 1 つ（σ_adv² ÷ 全体の平均[A²]。"kind" から種類分けを外したもの、§7）。
    # "kind" と同じく target_center = "now"・weight_once・target_form = "linear" と一緒に
    # 2026-12-17（オーナー、§13.2 の記録）：選んだ判断を全部 runs/<name>/recheck_picks.jsonl に 1 行ずつ（対局・局・出来事の番号・席、候補、値、強さ、押し）。記録だけ
    record_picks: bool = False
    # record_picks のとき、押しがこの値を超えた判断は、モデルの入力（npz）と、その対局の牌譜（対局が終わったとき）も recheck_picks/ に残す。0 なら残さない
    record_push: float = 0.0
    # RECHECK_CORRECT_PLAN §5.1（オーナー 2026-12-26）：record_picks のとき、record_push によらず全部の判断で入力（npz）と牌譜も残す。False は今まで
    record_all: bool = False
    # RECHECK_CORRECT_PLAN §3（オーナー 2026-12-26）：繰り返しを S（偶数番）と E（奇数番）に分ける。S の同じ回の対の差（候補 − 今の方策の見込み Σ p v）の
    # t が se_gate_k を超える候補だけを動かし、押す向きと量は E の値だけで出す（S と E の向きが逆でも、E の向きで動かす。前の形は se_sign_agree、
    # オーナー 2026-12-26 の決め）。strength = "single"・"kind"・"logit" と一緒に、reps は 4 以上の偶数。False は今まで（全部の繰り返しで答えを出す）
    se_split: bool = False
    se_gate_k: float = 2.0
    # se_split のとき、S と E の向きが逆の候補も動かさない（RECHECK_CORRECT_PLAN §3.2 の前の書き方）。E の向きで選び直すので、本当の差が 0 でも
    # 押しの平均が正に偏る（§7 の (iv)）。既定の False は、門は S だけ・向きと量は E だけで、偏らない
    se_sign_agree: bool = False
    # RECHECK_CORRECT_PLAN §2.1（strength = "logit"）：打ち直した候補の中で平均を引いたロジットに、η × Â（Â ＝ E の差 ÷ sigma_ref を ±logit_a_max で切る、
    # 候補の中で平均 0 にそろえる。|動き| の一番が logit_delta_max を越える時は全部の候補を同じ割合で縮める）を足すロジットの回帰。損失の中心は今のロジット
    # （target_center = "now"、weight_once と必ず一緒に）。sigma_ref は打ち直し 1 回の対の差の標準偏差（報酬の単位、走らせる前に測って固定）
    logit_eta: float = 0.09
    logit_delta_max: float = 0.18
    logit_a_max: float = 2.0
    # RECHECK_CORRECT_PLAN §2.1 の H（オーナー 2026-12-27、6b の 1 本目の崩れの後）：候補ごとに、今の位置（候補の中で平均を引いたロジット − 判断を作った時の
    # それ、z̃ − z̃_old）が動き s の向きに |s| まで届いていない間だけ押し、届いたら押さない（戻す力はかけない）。strength = "logit" の時だけ。既定の False は前の形
    logit_stop: bool = False
    sigma_ref: float = 0.0
    # strength = "info" の見張り（オーナー 2026-12-15）：1 つの判断の押し（強さ × 動き の全変動距離 × rows_per_minibatch、§11.5 の s×TV）が
    # この値を超えたら、その判断の中身を runs/<name>/recheck_watch.jsonl に書き、その更新は recheck を使わずに STOP を置く。0 なら見ない
    push_watch: float = 0.0
    # 抜き取りの偏りの補正の重み 1/q の上限（平均 1 に割り直す前）
    weight_cap: float = 20.0
    # 損失の係数（KL(π_target ‖ π_θ)）
    coef: float = 0.5
    # D-170（手順 ⓪ の誤り 2）：完了した判断を 1 エポックの全部のミニバッチに分けて足す。どのミニバッチでも「全部の判断の重み付き平均」の
    # 見込みになる大きさ（ほかの損失と同じ数え方）。False は今までどおり、エポックの最初のミニバッチに全部を 1 回だけ
    spread: bool = False
    # D-172：spread のとき、どのミニバッチにもこの数の判断を入れる（同じ判断を使い回す。recheck_train.repeat_batch）。平均する数が増えて勾配のぶれが
    # 小さくなり、大きさの見込みは変わらない。0 なら使い回さず、1 エポックに 1 回ずつ（判断の数 ÷ ミニバッチの数 ≈ 4〜5 個）
    rows_per_minibatch: int = 0
    # D-172（クリップの確かめ）：1 つのミニバッチの recheck の勾配の大きさを、ほかの損失の勾配の大きさのこの倍数までに抑える（向きは変えない。どの判断にも
    # 同じ倍率）。recheck が重い所でモデル全体のクリップ（ppo.max_grad_norm）に掛かり、PPO の勾配まで一緒に縮むのを防ぐ。0 なら抑えない（今まで）
    grad_cap: float = 0.0
    # 学習に使う完了した判断を、何回の更新まで持っておくか（古い π_old の目標を使い続けない）
    keep_updates: int = 4
    # 1回の判断で枝分かれさせる数の上限（1 step あたり）
    max_per_step: int = 4
    # RECHECK_CORRECT_PLAN §3.3（オーナー 2026-12-26、案 a）：枝分かれの卓の行を一度に推論する行の数。0 なら rollout.BRANCH_CHUNK（4,096、今までどおり）。
    # 集めの GPU の最大はこの推論 1 回の活性で、行の数にほぼ比べて増える。分けても各行の入力は同じ（CPU の bf16 では値が 1 ビットも同じ。GPU では
    # bf16 の積が並ぶ行の数で変わるので、ppo.infer_chunk と同じ大きさの違いが出る）
    branch_chunk: int = 0
    # D-106：判断の種類（合法手で決める：暗槓・加槓・大明槓・北抜き・立直・ポン・打牌・その他）ごとに、1 回の更新で少なくともこの数を
    # 抜き取る見込みの割合にする（まれな種類を多めに。0 で使わない）。種類ごとの判断の数は前の更新までの数の移動平均で見込む
    per_kind_min: int = 0
    # 2026-12-10（オーナーの判断、調査 ② の案 A。③ から使う）：この種類の行動が合法手にある判断は、割合 frac によらず必ず抜き取る
    # （"daiminkan" など。STRATA の名前）。候補にはその種類の行動を必ず入れる。1 step の上限 max_per_step より優先する。空なら今までどおり
    always_kinds: list = field(default_factory=list)
    # 2026-12-10（オーナーの判断、D-163。D-161 ② の直し）：always_kinds の判断から 1 更新あたりこの数だけ、でたらめに選んで必ず抜き取る
    # （確率 q ＝ min(1, 数 ／ その判断の 1 更新あたりの数の移動平均)、1 更新の上限はこの数）。0 なら全部（2026-12-10 の始めの形）
    always_per_update: int = 0


@dataclass
class Config:
    name: str = "exp"
    purpose: str = ""
    device: str = "cuda"
    seed: int = 1
    # この更新の回数に達したら止める（再開をまたいで数える。0 なら止めない。D-072：①-a は 500）
    stop_at_update: int = 0
    # 新しい実験を、前の段のモデル（models/・best.pt・memorial/ のモデルのファイル、または ckpt/ のチェックポイント）の重みから始める。
    # 最適化器・プール・統計は新しく始める（RL_TRAINING §2.3：段を切り替えるときは新しい実験にする）。再開のときは使わない
    init_from: str = ""
    env: EnvCfg = field(default_factory=EnvCfg)
    model: ModelCfg = field(default_factory=ModelCfg)
    ppo: PpoCfg = field(default_factory=PpoCfg)
    reward: RewardCfg = field(default_factory=RewardCfg)
    aux: AuxCfg = field(default_factory=AuxCfg)
    pool: PoolCfg = field(default_factory=PoolCfg)
    ckpt: CkptCfg = field(default_factory=CkptCfg)
    samples: SamplesCfg = field(default_factory=SamplesCfg)
    gpu: GpuCfg = field(default_factory=GpuCfg)
    eval: EvalCfg = field(default_factory=EvalCfg)
    recheck: RecheckCfg = field(default_factory=RecheckCfg)
    stage3: Stage3Cfg = field(default_factory=Stage3Cfg)
    predict_loss: PredictLossCfg = field(default_factory=PredictLossCfg)
    watch: WatchCfg = field(default_factory=WatchCfg)
    probe: ProbeCfg = field(default_factory=ProbeCfg)

    def to_dict(self) -> dict[str, Any]:
        return dataclasses.asdict(self)


def _merge(obj: Any, d: dict[str, Any], path: str = "") -> Any:
    names = {f.name: f for f in dataclasses.fields(obj)}
    for k, v in d.items():
        if k not in names:
            raise ValueError(f"unknown config key {path}{k}")
        cur = getattr(obj, k)
        if dataclasses.is_dataclass(cur):
            if not isinstance(v, dict):
                raise ValueError(f"{path}{k} must be a table")
            _merge(cur, v, f"{path}{k}.")
        else:
            setattr(obj, k, type(cur)(v) if not isinstance(cur, bool) else bool(v))
    return obj


# フィーバーの② の報酬（CURRICULUM_V2 §17.7）：割る数とシャンテンの形の報酬の係数は、オーナーが決めた値を設定に書くまで学習を始めない
F2_EXPLICIT = ("score_scale", "shanten_coef")


UNDECIDED = "未決"


def undecided_keys(d: Any, path: str = "") -> list[str]:
    """設定の下書きで、オーナーが数を決めていない所（値が「未決」、または並びに「未決」がある）の鍵の名前"""
    if isinstance(d, dict):
        return [k for key, v in d.items() for k in undecided_keys(v, f"{path}{key}.")]
    if d == UNDECIDED or (isinstance(d, list) and UNDECIDED in d):
        return [path[:-1]]
    return []


def from_dict(d: dict[str, Any]) -> Config:
    und = undecided_keys(d)
    if und:
        raise ValueError(f"config has undecided values ({UNDECIDED}): {', '.join(und)}")
    cfg = _merge(Config(), d)
    if cfg.reward.stage == "f2":
        miss = [k for k in F2_EXPLICIT if k not in (d.get("reward") or {})]
        if miss:
            raise ValueError(f"reward.stage = 'f2' needs reward.{' and reward.'.join(miss)} written in the config (CURRICULUM_V2 §17.7: 未決 until the owner decides)")
        if cfg.reward.score_scale <= 0:
            raise ValueError(f"reward.score_scale = {cfg.reward.score_scale} must be > 0")
    m = cfg.model
    if m.delta_scale <= 0:
        raise ValueError(f"model.delta_scale = {m.delta_scale} must be > 0")
    if not m.delta_rules:
        m.delta_rules = cfg.env.rules
        m.delta_overrides = cfg.env.overrides()
    if m.rules_x3 and not m.rules_x3_rules:
        m.rules_x3_rules = cfg.env.rules
        m.rules_x3_overrides = cfg.env.overrides()
    if m.pred_policy3 and not m.rank_rules:
        # s3b：局の後の計算は学習の対局と同じルールで
        m.rank_rules = cfg.env.rules
        m.rank_overrides = cfg.env.overrides()
        m.rank_hidden = cfg.stage3.hidden
        m.rank_start_points = cfg.stage3.start_points
    return cfg


def apply_sets(d: dict[str, Any], sets: list[str]) -> dict[str, Any]:
    """`--set section.key=value`（値は TOML）を設定の辞書に入れた写しを返す。学習（mjrl.train）と見張り役（mjrl.watchdog が再開の時に
    config.json へ書く）で同じ読み方にする（CURRICULUM_V2 §17.8、オーナー 2026-12-22）。ない節は作る。知らない名前は from_dict で落ちる"""
    import copy

    out = copy.deepcopy(d)
    for kv in sets:
        k, v = kv.split("=", 1)
        *path, last = k.strip().split(".")
        cur = out
        for p in path:
            cur = cur.setdefault(p, {})
        cur[last] = tomllib.loads(f"x = {v}")["x"]
    return out


def load(path: str | Path) -> Config:
    with open(path, "rb") as f:
        return from_dict(tomllib.load(f))
