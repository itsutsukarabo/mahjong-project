//! Python の呼び出し口（PyO3）。`maturin develop` / `maturin build` でビルドする（`crates/mj-py/pyproject.toml`）。
//!
//! ```python
//! import mj_py
//! env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=64, seed=1, threads=0,
//!                    reward="tenhou-sanma-7dan+", record_logs=False, max_events=192, overrides="",
//!                    first_game_index=0, schedule=None)
//! b = env.observe()                       # dict of numpy arrays（行 = 判断ポイント）
//! b = env.step(b["decision_id"], actions) # actions: 行ごとの行動の番号（0〜324）
//! ```
//! - `schedule`：`[(game_id, game_seed, [席ごとに RuleBot か]), ...]`（評価。尽きたら `env.is_done`）
//! - `obs_x`：観測の足した配列の版。`True`／`2` は OBS_V2（`state_x`・`events_x`・`tile_x`・`act_x`）、`3` は版 3（`state_x3`・`events_x`・
//!   `tile_ids3`・`tile_x3`・`act_x3`・`obs_ver`、OBS_V3_DESIGN §J）。`obs_x_seats` は決めた対局ごとの席ごとの版（`[[3, 2, 2], ...]`、0 はなし）
//! - `skip_win`：3 着確定の和了の印 `skip_win`（行ごとの int8、0 外さない・1 ツモ・2 ロン・3 北へのロン・4 槍槓。CURRICULUM_V2 §5）も返し、
//!   RuleBot の席はその和了をしない。`mask`・牌譜は変えない。呼ぶ側が天鳳の報酬で学んでいるときだけ立てる
//! - `label_han_step`：放銃の打点の翻の段の答え `label_han_step`（行 × 3 × 37 の int8、CURRICULUM_V2 §9.2。D-100 の答えのデータで入力ではない）も返す。
//!   `debug_obs` も立てると、前に絞らずに作った `debug_han_step_full` も返す（絞りの確かめ用）
//! - `starts`・`start_bag`・`stop_at`（CURRICULUM_V2 §14、`Game::from_state`）：`starts` は `schedule` と同じ長さの、局の始まりの状態の dict
//!   （`after_kyoku` の `start` と同じ形：`scores`・`bakaze`・`kyoku`〔1 始まり〕・`honba`・`kyotaku`・`oya`）か None（東 1 局）の一覧。
//!   `start_bag` は `schedule` がないときの状態の袋（対局の通し番号ごとに `splitmix64(seed ^ g)` で 1 つ引く）。`stop_at` は (場風, 局〔1 始まり〕)：
//!   局が替わってその局の始まりになったら卓を閉じ、`finished` に `stopped: True` と `stop_state`（`kyoku_ends` の `next` と同じ形）を付ける
//!   （順位・報酬は 0）。`reshuffles`・`record_logs` とは一緒に使えず、状態が `TableState::check` に通らなければ `ValueError`
//! - 終わった対局（`b["finished"]`）の `stats` は席ごとの打ち方の統計（`mj_bots::stats::SeatStats` の欄の名前の dict）
//!
//! 卓の進行と観測づくりの間は GIL を手放す。

use crate::env::{Batch, EnvConfig, GameSpec, VecEnv as Inner};
use mj_bots::stats::SeatStats;
use mj_core::game::TableState;
use mj_core::rules::presets;
use mj_features::obs::{AUX_SECTIONS, EVENT_FIELDS};
use mj_features::reward::RewardSpec;
use mj_features::{ActionId, NUM_ACTIONS, id_to_action};
use numpy::ndarray::{Array1, Array2, Array3};
use numpy::{IntoPyArray, PyReadonlyArray1};
use pyo3::exceptions::PyValueError;
use pyo3::prelude::*;
use pyo3::types::{PyBool, PyDict, PyList};

#[pyclass(unsendable)]
struct VecEnv {
    inner: Inner,
    /// OBS_V2：tile_x・act_x を f32 のまま返す（確かめ用。既定は f16、オーナー 2026-12-14 の (a)）
    obs_x_f32: bool,
}

fn stats_dict<'py>(py: Python<'py>, stats: &[SeatStats]) -> PyResult<Bound<'py, PyDict>> {
    let d = PyDict::new(py);
    let col = |f: fn(&SeatStats) -> i64| stats.iter().map(f).collect::<Vec<i64>>();
    d.set_item("kyokus", col(|s| i64::from(s.kyokus)))?;
    d.set_item("hora", col(|s| i64::from(s.hora)))?;
    d.set_item("tsumo", col(|s| i64::from(s.tsumo)))?;
    d.set_item("hora_points", col(|s| s.hora_points))?;
    d.set_item("deal_in", col(|s| i64::from(s.deal_in)))?;
    d.set_item("riichi", col(|s| i64::from(s.riichi)))?;
    d.set_item("call", col(|s| i64::from(s.call)))?;
    d.set_item("exhaustive", col(|s| i64::from(s.exhaustive)))?;
    d.set_item("exhaustive_tenpai", col(|s| i64::from(s.exhaustive_tenpai)))?;
    d.set_item("score_delta", col(|s| s.score_delta))?;
    d.set_item("hora_delta", col(|s| s.hora_delta))?;
    Ok(d)
}

/// 見ていない牌の混ぜ直し（D-093）：(ツモ山の先頭から引いた枚数, 末尾から引いた嶺上の枚数, めくれた表示牌の枚数, 混ぜる種)
type Reshuffle = (u64, u64, u64, u64);

fn to_py<'py>(
    py: Python<'py>,
    inner: &Inner,
    x_f32: bool,
    mut b: Batch,
) -> PyResult<Bound<'py, PyDict>> {
    let n = b.decision_id.len();
    let d = PyDict::new(py);
    let err = |e: numpy::ndarray::ShapeError| PyValueError::new_err(e.to_string());
    d.set_item("decision_id", Array1::from(b.decision_id).into_pyarray(py))?;
    d.set_item("table", Array1::from(b.table).into_pyarray(py))?;
    d.set_item("seat", Array1::from(b.seat).into_pyarray(py))?;
    d.set_item("game_id", Array1::from(b.game_id).into_pyarray(py))?;
    d.set_item("kyoku_idx", Array1::from(b.kyoku_idx).into_pyarray(py))?;
    d.set_item("event_idx", Array1::from(b.event_idx).into_pyarray(py))?;
    d.set_item("shanten", Array1::from(b.shanten).into_pyarray(py))?;
    d.set_item("kyotaku_now", Array1::from(b.kyotaku_now).into_pyarray(py))?;
    d.set_item("branch_of", Array1::from(b.branch_of).into_pyarray(py))?;
    d.set_item(
        "cand_waits",
        Array2::from_shape_vec((n, inner.cand_wait_slots()), b.cand_waits)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    d.set_item("branch_rep", Array1::from(b.branch_rep).into_pyarray(py))?;
    d.set_item("branch_cand", Array1::from(b.branch_cand).into_pyarray(py))?;
    // D-100 の答え（隠れた情報。損失だけに使う）：行 × 34、その種類の牌を今切ったら他家がロンできるか
    d.set_item(
        "label_deal_in",
        Array2::from_shape_vec((n, 34), b.deal_in)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    // D-151・D-152
    d.set_item(
        "opp_facts",
        Array3::from_shape_vec((n, 3, mj_features::obs::OPP_FACT_WIDTH), b.opp_facts)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    // 2026-12-10：相手ごとの足した事実（通った牌・役牌の副露）
    d.set_item(
        "opp_facts_ext",
        Array3::from_shape_vec(
            (n, 3, mj_features::obs::OPP_FACT_EXT_WIDTH),
            b.opp_facts_ext,
        )
        .map_err(err)?
        .into_pyarray(py),
    )?;
    d.set_item(
        "table_facts",
        Array2::from_shape_vec((n, mj_features::obs::TABLE_FACTS), b.table_facts)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    // F1-5b：広い卓（フィーバー）だけ `fever_x`（ほかはキーを出さない：今までの行の欄の一覧を変えない）
    if inner.wide() {
        d.set_item(
            "fever_x",
            Array2::from_shape_vec((n, mj_features::obs::FEVER_X), b.fever_x)
                .map_err(err)?
                .into_pyarray(py),
        )?;
        // フィーバーの観測の版 2（Q-学習-5 の答え）：`fever_opp=True` のときだけ（ほかはキーを出さない）
        if inner.fever_opp() {
            d.set_item(
                "fever_opp",
                Array2::from_shape_vec((n, mj_features::obs::FEVER_OPP), b.fever_opp)
                    .map_err(err)?
                    .into_pyarray(py),
            )?;
        }
    }
    d.set_item(
        "label_ron_by",
        Array3::from_shape_vec((n, 3, 34), b.ron_by)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    d.set_item(
        "label_tenpai_rule",
        Array2::from_shape_vec((n, 3), b.tenpai_rule)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    // CURRICULUM_V2 §5：3 着確定の和了の印（`skip_win` のときだけ。ほかはキーを出さない）。0 外さない、1 ツモ、2 ロン、3 北へのロン、4 槍槓
    if inner.skip_win() {
        d.set_item("skip_win", Array1::from_vec(b.skip_win).into_pyarray(py))?;
    }
    // CURRICULUM_V2 §9.2 の答え（隠れた情報。損失と測りだけに使う）：`label_han_step` のときだけ（ほかはキーを出さない：今までの行の欄の一覧を変えない）
    if inner.label_han_step() {
        let nt = mj_features::NUM_TILES;
        d.set_item(
            "label_han_step",
            Array3::from_shape_vec((n, 3, nt), b.han_step)
                .map_err(err)?
                .into_pyarray(py),
        )?;
        if inner.debug_obs() {
            d.set_item(
                "debug_han_step_full",
                Array3::from_shape_vec((n, 3, nt), b.debug_han_step_full)
                    .map_err(err)?
                    .into_pyarray(py),
            )?;
        }
    }
    d.set_item(
        "policy",
        Array2::from_shape_vec((n, inner.policy_dim()), b.policy)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    d.set_item(
        "events",
        Array3::from_shape_vec((n, inner.max_events(), EVENT_FIELDS), b.events)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    d.set_item("events_len", Array1::from(b.events_len).into_pyarray(py))?;
    d.set_item(
        "events_overflow",
        Array1::from(b.events_overflow).into_pyarray(py),
    )?;
    d.set_item(
        "mask",
        Array2::from_shape_vec((n, inner.num_actions()), b.mask)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    d.set_item(
        "critic",
        Array2::from_shape_vec((n, inner.critic_dim()), b.critic)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    d.set_item(
        "aux",
        Array2::from_shape_vec((n, inner.aux_dim()), b.aux)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    d.set_item(
        "cand_x",
        Array2::from_shape_vec((n, inner.cand_x_dim()), b.cand_x)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    // OBS_V2（`obs_x` のときだけ。ほかはキーを出さない：今までの行の欄の一覧を変えない）
    if inner.obs_x() {
        use mj_features::obs::{ACT_X_PER, ACT_X_SLOTS, STATE_X, TILE_X_PER};
        d.set_item(
            "state_x",
            Array2::from_shape_vec((n, STATE_X), b.state_x)
                .map_err(err)?
                .into_pyarray(py),
        )?;
        d.set_item(
            "events_x",
            Array2::from_shape_vec((n, inner.max_events()), std::mem::take(&mut b.events_x))
                .map_err(err)?
                .into_pyarray(py),
        )?;
        // tile_x・act_x は行の大きさの大部分なので f16 で返す（オーナー 2026-12-14 の (a)。モデルは足した層の前で f32 に戻す）。
        // 値の誤差は python/mjrl/tests/test_obs_x.py が obs_x_f32 と比べて見る
        let half = |a: Bound<'py, PyAny>| -> PyResult<Bound<'py, PyAny>> {
            if x_f32 {
                Ok(a)
            } else {
                a.call_method1("astype", ("float16",))
            }
        };
        d.set_item(
            "tile_x",
            half(
                Array3::from_shape_vec((n, mj_features::NUM_TILES, TILE_X_PER), b.tile_x)
                    .map_err(err)?
                    .into_pyarray(py)
                    .into_any(),
            )?,
        )?;
        d.set_item(
            "act_x",
            half(
                Array3::from_shape_vec((n, ACT_X_SLOTS, ACT_X_PER), b.act_x)
                    .map_err(err)?
                    .into_pyarray(py)
                    .into_any(),
            )?,
        )?;
    }
    // 版 3（版 3 の席があるときだけ）
    if inner.obs_x3() {
        use mj_features::obs::{ACT_X3_PER, TILE_X3_ROWS};
        let (per, slots) = inner.x3_dims();
        let state_len = inner.x3_state_len();
        let half = |a: Bound<'py, PyAny>| -> PyResult<Bound<'py, PyAny>> {
            if x_f32 {
                Ok(a)
            } else {
                a.call_method1("astype", ("float16",))
            }
        };
        if !inner.obs_x() {
            d.set_item(
                "events_x",
                Array2::from_shape_vec((n, inner.max_events()), std::mem::take(&mut b.events_x))
                    .map_err(err)?
                    .into_pyarray(py),
            )?;
        }
        d.set_item(
            "state_x3",
            Array2::from_shape_vec((n, state_len), b.state_x3)
                .map_err(err)?
                .into_pyarray(py),
        )?;
        d.set_item(
            "tile_ids3",
            Array2::from_shape_vec((n, TILE_X3_ROWS), b.tile_ids3)
                .map_err(err)?
                .into_pyarray(py),
        )?;
        d.set_item(
            "tile_x3",
            half(
                Array3::from_shape_vec((n, TILE_X3_ROWS, per), b.tile_x3)
                    .map_err(err)?
                    .into_pyarray(py)
                    .into_any(),
            )?,
        )?;
        d.set_item(
            "act_x3",
            half(
                Array3::from_shape_vec((n, slots, ACT_X3_PER), b.act_x3)
                    .map_err(err)?
                    .into_pyarray(py)
                    .into_any(),
            )?,
        )?;
        d.set_item("obs_ver", b.obs_ver.into_pyarray(py))?;
    }
    if !b.debug_melds.is_empty() {
        d.set_item(
            "debug_hand",
            Array2::from_shape_vec((n, 34), b.debug_hand)
                .map_err(err)?
                .into_pyarray(py),
        )?;
        d.set_item("debug_melds", b.debug_melds.into_pyarray(py))?;
        d.set_item(
            "debug_cand_shanten",
            Array2::from_shape_vec((n, 34), b.debug_cand_shanten)
                .map_err(err)?
                .into_pyarray(py),
        )?;
        d.set_item(
            "debug_cand_shanten_std",
            Array2::from_shape_vec((n, 34), b.debug_cand_shanten_std)
                .map_err(err)?
                .into_pyarray(py),
        )?;
        d.set_item(
            "debug_analysis",
            Array2::from_shape_vec((n, crate::env::DEBUG_ANALYSIS), b.debug_analysis)
                .map_err(err)?
                .into_pyarray(py),
        )?;
    }
    let fin = PyList::empty(py);
    for f in b.finished {
        let x = PyDict::new(py);
        x.set_item("game_id", f.game_id)?;
        x.set_item("game_seed", f.game_seed)?;
        x.set_item("table", f.table)?;
        x.set_item("scores", f.scores)?;
        // Vec<u8> のままだと Python の bytes になるので整数の list にする
        x.set_item(
            "ranks",
            f.ranks.iter().map(|&r| i64::from(r)).collect::<Vec<_>>(),
        )?;
        // 報酬なし（reward = "none"）は鍵を置かない（読む所があれば KeyError で落ちる。CURRICULUM_V2 §17.2）
        if let Some(r) = f.rewards {
            x.set_item("rewards", r)?;
        }
        if let Some(r) = f.rewards_normalized {
            x.set_item("rewards_normalized", r)?;
        }
        x.set_item("presets", f.presets)?;
        x.set_item("kyokus", f.kyokus)?;
        x.set_item("stats", stats_dict(py, &f.stats)?)?;
        x.set_item("bots", f.bots)?;
        let bd = PyList::empty(py);
        for b in &f.bot_decisions {
            let y = PyDict::new(py);
            y.set_item("kyoku_idx", b.kyoku_idx)?;
            y.set_item("event_idx", b.event_idx)?;
            y.set_item("seat", b.seat)?;
            y.set_item("decision", &b.decision)?;
            y.set_item("choices", &b.choices)?;
            bd.append(y)?;
        }
        x.set_item("bot_decisions", bd)?;
        // 席ごとの最後の局の鳴いた手の形：-1 鳴いていない、0 ノーテン、1 聴牌で役のある待ちなし、2 聴牌で役のある待ちあり（和了は stats の hora）
        let oe: Vec<i8> = f
            .open_end
            .iter()
            .map(|o| match o {
                None => -1,
                Some(e) if !e.tenpai => 0,
                Some(e) if !e.yaku_wait => 1,
                Some(_) => 2,
            })
            .collect();
        let oy: Vec<bool> = f
            .open_end
            .iter()
            .map(|o| o.is_some_and(|e| e.yakuhai_call))
            .collect();
        x.set_item("open_end", oe)?;
        x.set_item("open_yakuhai", oy)?;
        x.set_item("overflow", f.overflow)?;
        x.set_item("log_jsonl", f.log_jsonl)?;
        // 枝分かれの卓（D-099）：(もとの判断ポイントの ID, 判断した席, 候補の番号, 繰り返しの番号)。ふつうの対局は None
        x.set_item(
            "branch",
            f.branch.map(|b| (b.parent, b.seat, b.cand, b.rep)),
        )?;
        // D-100：席ごとのあがり役の答え（46 の 0/1、答えがない席は None）
        // Vec<u8> のままだと bytes になるので整数の list にする
        let yl: Vec<Option<Vec<i64>>> = f
            .yaku_label
            .iter()
            .map(|o| {
                o.as_ref()
                    .map(|v| v.iter().map(|&x| i64::from(x)).collect())
            })
            .collect();
        x.set_item("yaku_label", yl)?;
        // ③：半荘の枝分かれの卓の、その局の終わりの記録（ほかは None）
        match &f.kyoku_end {
            Some(r) => x.set_item("kyoku_end", kyoku_end_dict(py, r)?)?,
            None => x.set_item("kyoku_end", py.None())?,
        }
        // CURRICULUM_V2 §14 の 3：`stop_at` で閉じた卓だけ（ほかの卓の dict は今までと同じ）
        if let Some(st) = &f.stopped {
            x.set_item("stopped", true)?;
            x.set_item("stop_state", state_dict(py, st)?)?;
        }
        fin.append(x)?;
    }
    d.set_item("finished", fin)?;
    // ③（2026-12-10）：行ごとのその局の始まりの状態と、この呼び出しの間に終わった局の記録
    d.set_item(
        "kyoku_start_scores",
        Array2::from_shape_vec((n, 4), b.kyoku_start_scores)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    // 2026-12-25：行ごとの判断の時点の持ち点（配信の注釈の change_pt。学習の入力ではない）
    d.set_item(
        "scores_now",
        Array2::from_shape_vec((n, 4), b.scores_now)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    d.set_item(
        "kyoku_start_info",
        Array2::from_shape_vec((n, 5), b.kyoku_start_info)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    d.set_item(
        "reward_rank_points",
        Array2::from_shape_vec((n, 4), b.reward_rank_points)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    d.set_item("reward_coef", Array1::from(b.reward_coef).into_pyarray(py))?;
    d.set_item("reward_base", Array1::from(b.reward_base).into_pyarray(py))?;
    d.set_item(
        "reward_preset_ids",
        Array2::from_shape_vec((n, 4), b.reward_preset_ids)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    let ke = PyList::empty(py);
    for r in &b.kyoku_ends {
        ke.append(kyoku_end_dict(py, r)?)?;
    }
    d.set_item("kyoku_ends", ke)?;
    Ok(d)
}

/// 局の始まりの状態の dict（`after_kyoku` の `start` と同じ形、`kyoku` は 1 始まり）を `TableState` にして `check` で確かめる。
/// `scores` は人数より長くてよいが、余りは 0（四麻の幅の配列の三麻）
fn table_state_of(
    d: &Bound<'_, PyDict>,
    rules: &mj_core::rules::Rules,
) -> Result<TableState, String> {
    let get = |k: &str| -> Result<Bound<'_, PyAny>, String> {
        d.get_item(k)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("{k} is missing"))
    };
    let n = usize::from(rules.table.num_players);
    let scores: Vec<i32> = get("scores")?
        .extract()
        .map_err(|e| format!("scores: {e}"))?;
    if scores.len() < n || scores[n..].iter().any(|&x| x != 0) {
        return Err(format!(
            "scores must have {n} seats (extra entries must be 0)"
        ));
    }
    let num = |k: &str| -> Result<u32, String> {
        get(k)?.extract::<u32>().map_err(|e| format!("{k}: {e}"))
    };
    let small = |k: &str| -> Result<u8, String> {
        u8::try_from(num(k)?).map_err(|_| format!("{k} is too large"))
    };
    let kyoku = small("kyoku")?;
    if kyoku == 0 {
        return Err("kyoku is 1-based".to_string());
    }
    let st = TableState {
        bakaze: small("bakaze")?,
        kyoku_num: kyoku - 1,
        honba: num("honba")?,
        kyotaku: num("kyotaku")?,
        oya: small("oya")?,
        scores: scores[..n].to_vec(),
    };
    st.check(rules)?;
    Ok(st)
}

fn state_dict<'py>(py: Python<'py>, s: &crate::env::KyokuState) -> PyResult<Bound<'py, PyDict>> {
    let d = PyDict::new(py);
    d.set_item("scores", s.scores.clone())?;
    d.set_item("bakaze", s.bakaze)?;
    d.set_item("kyoku", s.kyoku)?;
    d.set_item("honba", s.honba)?;
    d.set_item("kyotaku", s.kyotaku)?;
    d.set_item("oya", s.oya)?;
    Ok(d)
}

/// 終わった局の記録（`env::KyokuEndRec`）
fn kyoku_end_dict<'py>(
    py: Python<'py>,
    r: &crate::env::KyokuEndRec,
) -> PyResult<Bound<'py, PyDict>> {
    let d = PyDict::new(py);
    d.set_item("table", r.table)?;
    d.set_item("game_id", r.game_id)?;
    d.set_item("kyoku_idx", r.kyoku_idx)?;
    d.set_item("start", state_dict(py, &r.start)?)?;
    d.set_item("scores_after", r.scores_after.clone())?;
    match &r.next {
        Some(nx) => d.set_item("next", state_dict(py, nx)?)?,
        None => d.set_item("next", py.None())?,
    }
    d.set_item("game_over", r.game_over)?;
    d.set_item(
        "winners",
        r.winners.iter().map(|&w| i64::from(w)).collect::<Vec<_>>(),
    )?;
    d.set_item("deltas", r.deltas.clone())?;
    let yl: Vec<Option<Vec<i64>>> = r
        .yaku_label
        .iter()
        .map(|o| {
            o.as_ref()
                .map(|v| v.iter().map(|&x| i64::from(x)).collect())
        })
        .collect();
    d.set_item("yaku_label", yl)?;
    d.set_item("exhaustive", r.exhaustive)?;
    d.set_item("tenpai", r.tenpai.clone())?;
    d.set_item("dealt_in", r.dealt_in.clone())?;
    d.set_item("dora_han", r.dora_han.clone())?;
    d.set_item("win_class", r.win_class.clone())?;
    Ok(d)
}

#[pymethods]
impl VecEnv {
    #[new]
    #[pyo3(signature = (rules="tenhou-sanma", num_tables=64, seed=0, threads=0, reward="tenhou-sanma-7dan+", record_logs=false, max_events=192, overrides="", first_game_index=0, schedule=None, debug_obs=false, player_names=None, reshuffles=None, obs_x=None, obs_x_f32=false, obs_x_seats=None, label_han_step=false, starts=None, start_bag=None, stop_at=None, skip_win=false, fever_opp=false))]
    #[allow(clippy::too_many_arguments)]
    fn new(
        rules: &str,
        num_tables: usize,
        seed: u64,
        threads: usize,
        reward: &str,
        record_logs: bool,
        max_events: usize,
        overrides: &str,
        first_game_index: u64,
        schedule: Option<Vec<(i64, u64, Vec<bool>)>>,
        debug_obs: bool,
        player_names: Option<Vec<Vec<String>>>,
        reshuffles: Option<Vec<Option<Reshuffle>>>,
        obs_x: Option<&Bound<'_, PyAny>>,
        obs_x_f32: bool,
        obs_x_seats: Option<Vec<Vec<u8>>>,
        label_han_step: bool,
        starts: Option<Vec<Option<Bound<'_, PyDict>>>>,
        start_bag: Option<Vec<Bound<'_, PyDict>>>,
        stop_at: Option<(u8, u8)>,
        skip_win: bool,
        fever_opp: bool,
    ) -> PyResult<Self> {
        let rules = build_rules(rules, overrides)?;
        // obs_x：None・False は なし、True・2 は版 2、3 は版 3
        let ver: u8 = match obs_x {
            None => 0,
            Some(x) if x.is_instance_of::<PyBool>() => 2 * u8::from(x.extract::<bool>()?),
            Some(x) => match x.extract::<u8>() {
                Ok(v @ (0 | 2 | 3)) => v,
                _ => return Err(PyValueError::new_err("obs_x must be a bool, 2 or 3")),
            },
        };
        // 広い卓（フィーバーなど）は、行動の番号 370・`fever_x`・版 3 の広い形で返す（CURRICULUM_V2 §17.2、オーナー 2026-12-21）。
        // 版 2 の足した配列は広い卓の形を返さない（版 3 を使う）
        if rules.fever.enabled() && !mj_features::wide::is_wide(&rules) {
            // フィーバーの情報（`fever_x`）は広い卓の観測だけにある
            return Err(PyValueError::new_err(
                "fever rules without the wide tile set are not supported by the environment (no fever_x)",
            ));
        }
        if fever_opp && !mj_features::wide::is_wide(&rules) {
            return Err(PyValueError::new_err(
                "fever_opp needs a wide table (fever); other tables have no fever_opp",
            ));
        }
        if mj_features::wide::is_wide(&rules) && ver == 2 {
            return Err(PyValueError::new_err(
                "obs_x version 2 does not support wide tables (fever); use obs_x=3",
            ));
        }
        let reward = RewardSpec::parse(reward)
            .ok_or_else(|| PyValueError::new_err(format!("unknown reward {reward}")))?;
        let n = usize::from(rules.table.num_players);
        // CURRICULUM_V2 §14：始まりの状態（受け取る時に全部を TableState::check で確かめる）
        let starts: Option<Vec<Option<TableState>>> = match starts {
            None => None,
            Some(v) => Some(
                v.iter()
                    .enumerate()
                    .map(|(i, d)| {
                        d.as_ref()
                            .map(|d| {
                                table_state_of(d, &rules)
                                    .map_err(|e| PyValueError::new_err(format!("starts[{i}]: {e}")))
                            })
                            .transpose()
                    })
                    .collect::<PyResult<_>>()?,
            ),
        };
        let start_bag: Option<Vec<TableState>> = match start_bag {
            None => None,
            Some(v) => {
                if v.is_empty() {
                    return Err(PyValueError::new_err("start_bag is empty"));
                }
                Some(
                    v.iter()
                        .enumerate()
                        .map(|(i, d)| {
                            table_state_of(d, &rules)
                                .map_err(|e| PyValueError::new_err(format!("start_bag[{i}]: {e}")))
                        })
                        .collect::<PyResult<_>>()?,
                )
            }
        };
        let any_start = start_bag.is_some()
            || starts
                .as_ref()
                .is_some_and(|v| v.iter().any(Option::is_some));
        if any_start
            && reshuffles
                .as_ref()
                .is_some_and(|r| r.iter().any(Option::is_some))
        {
            return Err(PyValueError::new_err(
                "starts/start_bag cannot be used with reshuffles (reshuffles need the East 1 wall)",
            ));
        }
        if any_start && record_logs {
            return Err(PyValueError::new_err(
                "starts/start_bag cannot be used with record_logs (no log for games from a start state)",
            ));
        }
        if start_bag.is_some() && schedule.is_some() {
            return Err(PyValueError::new_err(
                "start_bag is for games without a schedule (use starts with a schedule)",
            ));
        }
        if let Some(v) = &starts
            && schedule.as_ref().is_none_or(|s| s.len() != v.len())
        {
            return Err(PyValueError::new_err(
                "starts must have one entry per schedule game",
            ));
        }
        let stop_at = match stop_at {
            None => None,
            Some((bw, k)) => {
                if k == 0 || usize::from(k) > n || bw > 3 {
                    return Err(PyValueError::new_err(format!(
                        "stop_at = ({bw}, {k}): the wind is 0..=3 and kyoku is 1-based (1..={n})"
                    )));
                }
                Some((bw, k - 1))
            }
        };
        let mut starts_it = starts.map(|v| v.into_iter());
        let schedule = match schedule {
            None => None,
            Some(s) => {
                if let Some(pn) = &player_names
                    && pn.len() != s.len()
                {
                    return Err(PyValueError::new_err(
                        "player_names must have one entry per schedule game",
                    ));
                }
                if let Some(o) = &obs_x_seats
                    && o.len() != s.len()
                {
                    return Err(PyValueError::new_err(
                        "obs_x_seats must have one entry per schedule game",
                    ));
                }
                if let Some(r) = &reshuffles
                    && r.len() != s.len()
                {
                    return Err(PyValueError::new_err(
                        "reshuffles must have one entry per schedule game",
                    ));
                }
                if reshuffles
                    .as_ref()
                    .is_some_and(|r| r.iter().any(|x| x.is_some()))
                    && rules.table.length != mj_core::rules::GameLength::Single
                {
                    return Err(PyValueError::new_err("reshuffles need single-kyoku games"));
                }
                // 段 F1-1b：1 局戦の牌山の混ぜ直しは今の山の形だけ
                if reshuffles
                    .as_ref()
                    .is_some_and(|r| r.iter().any(|x| x.is_some()))
                    && rules.wall.layout != mj_core::rules::WallLayout::DeadWallConstant
                {
                    return Err(PyValueError::new_err(
                        "reshuffles need wall.layout = dead_wall_constant",
                    ));
                }
                let mut names_it = player_names.map(|v| v.into_iter());
                let mut resh_it = reshuffles.map(|v| v.into_iter());
                let mut ox_it = obs_x_seats.map(|v| v.into_iter());
                let mut v = Vec::with_capacity(s.len());
                for (game_id, game_seed, bots) in s {
                    let names = names_it.as_mut().and_then(|it| it.next());
                    if names.as_ref().is_some_and(|x| x.len() != n) {
                        return Err(PyValueError::new_err(format!(
                            "game {game_id}: player_names must have {n} names"
                        )));
                    }
                    if bots.len() != n || bots.iter().all(|&b| b) {
                        return Err(PyValueError::new_err(format!(
                            "game {game_id}: bots must have {n} seats and at least one non-bot seat"
                        )));
                    }
                    let ox = ox_it.as_mut().and_then(|it| it.next());
                    if ox
                        .as_ref()
                        .is_some_and(|x| x.len() != n || x.iter().any(|v| !matches!(v, 0 | 2 | 3)))
                    {
                        return Err(PyValueError::new_err(format!(
                            "game {game_id}: obs_x_seats must have {n} versions (0, 2 or 3)"
                        )));
                    }
                    v.push(GameSpec {
                        game_id,
                        game_seed,
                        bots,
                        names,
                        reshuffle: resh_it.as_mut().and_then(|it| it.next()).flatten(),
                        obs_x: ox,
                        start: starts_it.as_mut().and_then(|it| it.next()).flatten(),
                    });
                }
                Some(v)
            }
        };
        Ok(Self {
            inner: Inner::new(EnvConfig {
                threads,
                record_logs,
                max_events,
                first_game_index,
                schedule,
                debug_obs,
                obs_x: ver == 2,
                obs_x3: ver == 3,
                label_han_step,
                skip_win,
                start_bag,
                stop_at,
                fever_opp,
                ..EnvConfig::new(rules, num_tables, seed, reward)
            }),
            obs_x_f32,
        })
    }

    #[getter]
    fn policy_dim(&self) -> usize {
        self.inner.policy_dim()
    }

    /// 観測の `rules_ext`（ルールの項目のうち `policy` の `rules` 区画にないもの。並びは `rule_ext_keys()`。OBSERVATION §5.5）
    #[getter]
    fn rules_ext(&self) -> Vec<f32> {
        self.inner.rules_ext().to_vec()
    }

    /// 方策の入力の区画：(名前, 始まりの位置, 次元)。OBSERVATION §2 の順
    #[getter]
    fn policy_layout(&self) -> Vec<(String, usize, usize)> {
        let mut off = 0;
        self.inner
            .policy_sections()
            .iter()
            .map(|(n, d)| {
                let r = (n.to_string(), off, *d);
                off += d;
                r
            })
            .collect()
    }

    #[getter]
    fn critic_dim(&self) -> usize {
        self.inner.critic_dim()
    }

    /// 打牌・ポン・見送りの候補ごとの特徴の次元（`cand_x`、D-083・D-084・D-087）
    #[getter]
    fn cand_x_dim(&self) -> usize {
        self.inner.cand_x_dim()
    }

    /// OBS_V2：足した配列の形（`obs_x` のとき `observe`・`step` が返す）：(state_x, tile_x の牌の番号の数, 牌ごとの欄, act_x の枠, 枠ごとの欄)
    #[getter]
    fn obs_x_dims(&self) -> (usize, usize, usize, usize, usize) {
        use mj_features::obs::{ACT_X_PER, ACT_X_SLOTS, STATE_X, TILE_X_PER};
        (
            STATE_X,
            mj_features::NUM_TILES,
            TILE_X_PER,
            ACT_X_SLOTS,
            ACT_X_PER,
        )
    }

    /// 版 2 の足した配列を返すか（`obs_x`）
    #[getter]
    fn obs_x(&self) -> bool {
        self.inner.obs_x()
    }

    /// 版 3 の足した配列を返すか
    #[getter]
    fn obs_x3(&self) -> bool {
        self.inner.obs_x3()
    }

    /// 版 3 の配列の形：(state_x3, tile_x3 の行の数, 行ごとの欄, act_x3 の枠, 枠ごとの欄)
    #[getter]
    fn obs_x3_dims(&self) -> (usize, usize, usize, usize, usize) {
        use mj_features::obs::{ACT_X3_PER, TILE_X3_ROWS};
        let (per, slots) = self.inner.x3_dims();
        (
            self.inner.x3_state_len(),
            TILE_X3_ROWS,
            per,
            slots,
            ACT_X3_PER,
        )
    }

    #[getter]
    fn aux_dim(&self) -> usize {
        self.inner.aux_dim()
    }

    #[getter]
    fn max_events(&self) -> usize {
        self.inner.max_events()
    }

    /// これまでにイベント列が上限を超えた行の数（D-045）
    #[getter]
    fn overflow_total(&self) -> u64 {
        self.inner.overflow_total()
    }

    /// 広い卓の番号のない合法手の累計（オーナー 2026-12-25、案 2。`env::IdlessCounts`）：
    /// (外した判断の数, 外した手の数, 方策に渡さずに一番小さい手を打った判断の数)。広くない卓は (0, 0, 0)
    #[getter]
    fn idless_totals(&self) -> (u64, u64, u64) {
        self.inner.idless_totals()
    }

    /// 次に始める対局の通し番号（チェックポイントに保存し、再開のとき `first_game_index` に渡す）
    #[getter]
    fn next_game_index(&self) -> u64 {
        self.inner.next_game_index()
    }

    /// 時間の内訳（秒の累計）：`advance`（局の進行）・`observe`（観測づくり）・`pack`（行列への詰め直し）
    #[getter]
    fn timing(&self) -> (f64, f64, f64) {
        let t = self.inner.timing();
        (t.advance, t.observe, t.pack)
    }

    /// `schedule` の対局がすべて終わった
    #[getter]
    fn is_done(&self) -> bool {
        self.inner.is_done()
    }

    /// 行動の数（ふつうのルールは 325、広い卓〔フィーバー〕は 370）
    #[getter]
    fn num_actions(&self) -> usize {
        self.inner.num_actions()
    }

    /// 広い卓か（`mj_features::wide::is_wide`）
    #[getter]
    fn wide(&self) -> bool {
        self.inner.wide()
    }

    /// この環境の行動の名前（番号の順。広い卓は 370 個。ふつうのルールは `action_names()` と同じ）
    fn env_action_names(&self) -> Vec<String> {
        self.inner.action_names()
    }

    fn observe<'py>(&mut self, py: Python<'py>) -> PyResult<Bound<'py, PyDict>> {
        let inner = &mut self.inner;
        let b = py.detach(|| inner.observe());
        to_py(py, &self.inner, self.obs_x_f32, b)
    }

    /// 待っている判断ポイントの卓の牌山の進み：(ツモ山の先頭から引いた枚数, 末尾から引いた嶺上の枚数, めくれた表示牌の枚数)
    fn wall_progress(&self, decision_id: i64) -> PyResult<(u64, u64, u64)> {
        self.inner
            .wall_progress(decision_id)
            .map_err(|e| PyValueError::new_err(e.to_string()))
    }

    /// 待っている判断ポイントの局面を複製して、候補ごと・繰り返しごとの枝分かれの卓を作る（D-099。`VecEnv::branch`）。作った卓の数を返す
    fn branch(
        &mut self,
        decision_id: i64,
        actions: Vec<i64>,
        reps: u32,
        seed: u64,
    ) -> PyResult<usize> {
        self.inner
            .branch(decision_id, &actions, reps, seed)
            .map_err(|e| PyValueError::new_err(e.to_string()))
    }

    /// CURRICULUM_V2 §7：`branch` に候補ごとの「ポンの後に切る牌」（`thens`、−1 はなし）を足したもの
    fn branch_then(
        &mut self,
        decision_id: i64,
        actions: Vec<i64>,
        thens: Vec<i64>,
        reps: u32,
        seed: u64,
    ) -> PyResult<usize> {
        self.inner
            .branch_then(decision_id, &actions, &thens, reps, seed)
            .map_err(|e| PyValueError::new_err(e.to_string()))
    }

    /// CURRICULUM_V2 §7：判断 `decision_id` で行動 `action`（ポン）を取り、ほかの席が見送ったときの、その席の次の判断の観測（1 行、局の状態は変えない）
    fn follow_observe<'py>(
        &mut self,
        py: Python<'py>,
        decision_id: i64,
        action: i64,
    ) -> PyResult<Bound<'py, PyDict>> {
        let b = self
            .inner
            .follow_observe(decision_id, action)
            .map_err(|e| PyValueError::new_err(e.to_string()))?;
        to_py(py, &self.inner, self.obs_x_f32, b)
    }

    /// D-107 の分析：打牌・北抜き・槓の候補ごとの (行動の番号, 待ちのビット, 見えている牌から数えた残り, 引ける山の残り, 王牌の残り)
    fn wait_detail(&self, decision_id: i64) -> PyResult<Vec<crate::env::WaitDetail>> {
        self.inner
            .wait_detail(decision_id)
            .map_err(|e| PyValueError::new_err(e.to_string()))
    }

    /// 待っている判断ポイントで RuleBot が選ぶ行動の番号（`no_riichi` なら立直を選ばない）。局の状態は変えない
    #[pyo3(signature = (decision_id, no_riichi=false))]
    fn bot_actions<'py>(
        &self,
        py: Python<'py>,
        decision_id: PyReadonlyArray1<'py, i64>,
        no_riichi: bool,
    ) -> PyResult<Bound<'py, numpy::PyArray1<i64>>> {
        let ids = decision_id.as_slice()?.to_vec();
        let out = self
            .inner
            .bot_actions(&ids, no_riichi)
            .map_err(|e| PyValueError::new_err(e.to_string()))?;
        Ok(out.into_pyarray(py))
    }

    fn step<'py>(
        &mut self,
        py: Python<'py>,
        decision_id: PyReadonlyArray1<'py, i64>,
        actions: PyReadonlyArray1<'py, i64>,
    ) -> PyResult<Bound<'py, PyDict>> {
        let ids = decision_id.as_slice()?.to_vec();
        let acts = actions.as_slice()?.to_vec();
        if ids.len() != acts.len() {
            return Err(PyValueError::new_err(
                "decision_id and actions differ in length",
            ));
        }
        let inner = &mut self.inner;
        let b = py
            .detach(|| inner.step(&ids, &acts))
            .map_err(|e| PyValueError::new_err(e.to_string()))?;
        to_py(py, &self.inner, self.obs_x_f32, b)
    }
}

/// 行動の番号（0〜324）の表記（DECISION_POINTS §5。注釈の `decision`・`choices` に使う）
/// プリセットの名前と上書き（TOML）からルールを作る
fn build_rules(rules: &str, overrides: &str) -> PyResult<mj_core::rules::Rules> {
    // 名前は mj-core の `presets::by_name`（tenhou-sanma・mjsoul-sanma・凍結した tenhou-sanma-v1・mjsoul-sanma-v1・
    // fever-sanma・test-yonma。2026-12-18、SANMA_RULES_FIX_PLAN §3）
    let base = presets::by_name(rules)
        .ok_or_else(|| PyValueError::new_err(format!("unknown rules {rules}")))?;
    Ok(if overrides.is_empty() {
        base
    } else {
        presets::with(&base, overrides)
    })
}

/// ルールは（名前, 上書き）ごとに 1 回だけ作る（注釈 1 半荘で 2 万回ほど呼ぶ。毎回 TOML を読むと 1 回 約 235µs だった）
fn cached_rules(rules: &str, overrides: &str) -> PyResult<std::sync::Arc<mj_core::rules::Rules>> {
    thread_local! {
        static RULES: std::cell::RefCell<std::collections::HashMap<(String, String), std::sync::Arc<mj_core::rules::Rules>>> =
            std::cell::RefCell::new(std::collections::HashMap::new());
    }
    let key = (rules.to_string(), overrides.to_string());
    if let Some(r) = RULES.with(|c| c.borrow().get(&key).cloned()) {
        return Ok(r);
    }
    let r = std::sync::Arc::new(build_rules(rules, overrides)?);
    RULES.with(|c| c.borrow_mut().insert(key, r.clone()));
    Ok(r)
}

/// `after_kyoku` をまとめて（2026-12-11、オーナーの指示 5-4：着順への寄与を学習の中で出すときの重さを測るため）。
/// 行 × [場風（0 = 東）, 何局目（1 始まり）, 本場, 供託, 親] の `start_info`、行 × 人数の `start_scores`・`scores_after`、
/// 行の `kyotaku_next`・`hora`（0/1）・`oya_flag`（0/1、和了なら「和了した人に親がいる」、流局なら「親が聴牌」）。
/// 戻り値：{"game_over"（行、0/1）, "next_info"（行 × 5、終局なら 0）, "next_scores"（行 × 人数）, "ranks"（行 × 人数、終局の順位 1 始まり、続くなら 0）}
#[pyfunction]
#[allow(clippy::too_many_arguments)]
fn after_kyoku_batch<'py>(
    py: Python<'py>,
    rules: &str,
    overrides: &str,
    start_info: numpy::PyReadonlyArray2<'py, i32>,
    start_scores: numpy::PyReadonlyArray2<'py, i32>,
    scores_after: numpy::PyReadonlyArray2<'py, i32>,
    kyotaku_next: PyReadonlyArray1<'py, i32>,
    hora: PyReadonlyArray1<'py, i32>,
    oya_flag: PyReadonlyArray1<'py, i32>,
) -> PyResult<Bound<'py, PyDict>> {
    use mj_core::game::{AfterKyoku, KyokuResult, TableState};
    let r = cached_rules(rules, overrides)?;
    let n = usize::from(r.table.num_players);
    let info = start_info.as_array();
    let ss = start_scores.as_array();
    let sa = scores_after.as_array();
    let kt = kyotaku_next.as_slice()?;
    let ho = hora.as_slice()?;
    let fl = oya_flag.as_slice()?;
    let rows = info.nrows();
    if info.ncols() != 5
        || ss.nrows() != rows
        || sa.nrows() != rows
        || ss.ncols() < n
        || sa.ncols() < n
        || kt.len() != rows
        || ho.len() != rows
        || fl.len() != rows
    {
        return Err(PyValueError::new_err("after_kyoku_batch: shapes"));
    }
    let mut over = vec![0u8; rows];
    let mut next_info = vec![0i32; rows * 5];
    let mut next_scores = vec![0i32; rows * n];
    let mut ranks = vec![0i32; rows * n];
    for i in 0..rows {
        if info[[i, 1]] < 1 {
            return Err(PyValueError::new_err("start kyoku is 1-based"));
        }
        let st = TableState {
            bakaze: info[[i, 0]] as u8,
            kyoku_num: (info[[i, 1]] - 1) as u8,
            honba: info[[i, 2]] as u32,
            kyotaku: info[[i, 3]] as u32,
            oya: info[[i, 4]] as u8,
            scores: (0..n).map(|s| ss[[i, s]]).collect(),
        };
        let after: Vec<i32> = (0..n).map(|s| sa[[i, s]]).collect();
        let result = if ho[i] != 0 {
            KyokuResult::Hora {
                oya_won: fl[i] != 0,
            }
        } else {
            KyokuResult::Exhaustive {
                oya_tenpai: fl[i] != 0,
            }
        };
        match mj_core::game::after_kyoku(&r, &st, &after, kt[i].max(0) as u32, result) {
            AfterKyoku::Next(t) => {
                next_info[i * 5..i * 5 + 5].copy_from_slice(&[
                    i32::from(t.bakaze),
                    i32::from(t.kyoku_num) + 1,
                    t.honba as i32,
                    t.kyotaku as i32,
                    i32::from(t.oya),
                ]);
                next_scores[i * n..i * n + n].copy_from_slice(&t.scores);
            }
            AfterKyoku::End(e) => {
                over[i] = 1;
                next_scores[i * n..i * n + n].copy_from_slice(&e.scores);
                for s in 0..n {
                    ranks[i * n + s] = i32::from(e.ranks[s]);
                }
            }
        }
    }
    let err = |e: numpy::ndarray::ShapeError| PyValueError::new_err(e.to_string());
    let d = PyDict::new(py);
    d.set_item("game_over", Array1::from(over).into_pyarray(py))?;
    d.set_item(
        "next_info",
        Array2::from_shape_vec((rows, 5), next_info)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    d.set_item(
        "next_scores",
        Array2::from_shape_vec((rows, n), next_scores)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    d.set_item(
        "ranks",
        Array2::from_shape_vec((rows, n), ranks)
            .map_err(err)?
            .into_pyarray(py),
    )?;
    Ok(d)
}

/// ③ の注釈の「半荘の最後の着順の予測」（2026-12-10、オーナーの判断 案 A）：局の始まりの状態（`kyoku_start_*` と同じ形の dict。何局目は 1 始まり）と
/// 仮の局の結果から、次の局の始まりの状態か半荘の終わりを返す（mj-core の `game::after_kyoku`。ルールは Python に書かない）。
/// `hora`：和了なら `oya_flag` は「和了した人に親がいる」、荒牌流局なら「親が聴牌」。
/// 戻り値：{"game_over", "next"（状態の dict、終局なら None）, "scores"（終局の持ち点）, "ranks"（終局の順位、1 始まり）}
#[pyfunction]
#[pyo3(signature = (rules, overrides, start, scores_after, kyotaku_next, hora, oya_flag))]
#[allow(clippy::too_many_arguments)]
fn after_kyoku<'py>(
    py: Python<'py>,
    rules: &str,
    overrides: &str,
    start: &Bound<'py, PyDict>,
    scores_after: Vec<i32>,
    kyotaku_next: u32,
    hora: bool,
    oya_flag: bool,
) -> PyResult<Bound<'py, PyDict>> {
    use mj_core::game::{AfterKyoku, KyokuResult, TableState};
    let r = cached_rules(rules, overrides)?;
    let get = |k: &str| -> PyResult<Bound<'py, PyAny>> {
        start
            .get_item(k)?
            .ok_or_else(|| PyValueError::new_err(format!("start.{k} is missing")))
    };
    let n = usize::from(r.table.num_players);
    let scores: Vec<i32> = get("scores")?.extract()?;
    if scores.len() < n || scores_after.len() != n {
        return Err(PyValueError::new_err("scores length"));
    }
    let kyoku: u8 = get("kyoku")?.extract()?;
    if kyoku == 0 {
        return Err(PyValueError::new_err("start.kyoku is 1-based"));
    }
    let st = TableState {
        bakaze: get("bakaze")?.extract()?,
        kyoku_num: kyoku - 1,
        honba: get("honba")?.extract()?,
        kyotaku: get("kyotaku")?.extract()?,
        oya: get("oya")?.extract()?,
        scores: scores[..n].to_vec(),
    };
    let result = if hora {
        KyokuResult::Hora { oya_won: oya_flag }
    } else {
        KyokuResult::Exhaustive {
            oya_tenpai: oya_flag,
        }
    };
    let d = PyDict::new(py);
    match mj_core::game::after_kyoku(&r, &st, &scores_after, kyotaku_next, result) {
        AfterKyoku::Next(s) => {
            let x = PyDict::new(py);
            x.set_item("scores", s.scores.clone())?;
            x.set_item("bakaze", s.bakaze)?;
            x.set_item("kyoku", s.kyoku_num + 1)?;
            x.set_item("honba", s.honba)?;
            x.set_item("kyotaku", s.kyotaku)?;
            x.set_item("oya", s.oya)?;
            d.set_item("game_over", false)?;
            d.set_item("next", x)?;
            d.set_item("scores", py.None())?;
            d.set_item("ranks", py.None())?;
        }
        AfterKyoku::End(e) => {
            d.set_item("game_over", true)?;
            d.set_item("next", py.None())?;
            d.set_item("scores", e.scores.clone())?;
            // Vec<u8> は bytes になるので整数の list で渡す
            d.set_item(
                "ranks",
                e.ranks.iter().map(|&r| u32::from(r)).collect::<Vec<_>>(),
            )?;
        }
    }
    Ok(d)
}

/// 懸念 1 の Q1（オーナー 2026-12-12、P1）：翻・符の和了 1 人の点数の移動（mj-core の `yaku::base_and_limit` と `score::hora_deltas`。
/// ルールは Python に書かない）。`start`：局の状態（`after_kyoku` と同じ形の dict。使うのは `oya`・`honba`・`kyotaku`〔和了の時点の供託の本数。局の中の立直の分を含めるのは呼び出し側〕）。
/// `loser` が None ならツモ。供託（`kyotaku` × `points.riichi_deposit`）は和了者が受け取る（和了 1 人の局のエンジンと同じ）。包は扱わない。
/// 戻り値：{"deltas"（席ごと、供託を含む。牌譜の `hora.deltas` と同じ）, "points"（手の値、本場を除く）, "base"（基本点）, "limit"（区分）}
#[pyfunction]
#[pyo3(signature = (rules, overrides, start, winner, loser, han, fu, yakuman=0))]
#[allow(clippy::too_many_arguments)]
fn hora_deltas<'py>(
    py: Python<'py>,
    rules: &str,
    overrides: &str,
    start: &Bound<'py, PyDict>,
    winner: u8,
    loser: Option<u8>,
    han: u8,
    fu: u8,
    yakuman: u8,
) -> PyResult<Bound<'py, PyDict>> {
    let r = cached_rules(rules, overrides)?;
    let get = |k: &str| -> PyResult<Bound<'py, PyAny>> {
        start
            .get_item(k)?
            .ok_or_else(|| PyValueError::new_err(format!("start.{k} is missing")))
    };
    let n = r.table.num_players;
    if winner >= n || loser.is_some_and(|l| l >= n || l == winner) {
        return Err(PyValueError::new_err("hora_deltas: winner/loser"));
    }
    let ctx = mj_core::score::PayCtx {
        n,
        oya: get("oya")?.extract()?,
        honba: get("honba")?.extract()?,
    };
    let kyotaku: u32 = get("kyotaku")?.extract()?;
    let (base, limit) = mj_core::yaku::base_and_limit(&r, han, fu, yakuman);
    let (mut deltas, points) =
        mj_core::score::hora_deltas(&r, ctx, winner, loser, base, None, true);
    deltas[usize::from(winner)] += kyotaku as i32 * r.points.riichi_deposit;
    let d = PyDict::new(py);
    d.set_item("deltas", deltas)?;
    d.set_item("points", points)?;
    d.set_item("base", base)?;
    d.set_item("limit", limit.as_str())?;
    Ok(d)
}

/// 懸念 1 の Q1 の数え直し（オーナー 2026-12-12 の 4）：荒牌流局（`exhaustive`）の聴牌料の移動（mj-core の `score::noten_deltas`。
/// ルールは Python に書かない）。`tenpai`：席ごとの聴牌（形式聴牌・ノーテン宣言の扱いは呼び出し側）。供託は動かない（場に残る）。
/// 戻り値：席ごとの点数の移動（牌譜の `ryukyoku.deltas` と同じ）
#[pyfunction]
fn noten_deltas(rules: &str, overrides: &str, tenpai: Vec<bool>) -> PyResult<Vec<i32>> {
    let r = cached_rules(rules, overrides)?;
    if tenpai.len() != usize::from(r.table.num_players) {
        return Err(PyValueError::new_err(
            "noten_deltas: tenpai must have one entry per seat",
        ));
    }
    Ok(mj_core::score::noten_deltas(&r, &tenpai))
}

/// 報酬のプリセットの表（REWARD_CONFIG §3、2026-12-11：注釈の V を段位の pt に戻すため）：
/// [{"id", "rank_points"（正規化の前、1 位から）, "score_coef", "score_base", "scale"（人数 n での正規化の幅）}]
#[pyfunction]
#[pyo3(signature = (num_players=3))]
fn reward_presets(py: Python<'_>, num_players: u8) -> PyResult<Vec<Bound<'_, PyDict>>> {
    mj_features::reward::PRESETS
        .iter()
        .map(|p| {
            let d = PyDict::new(py);
            d.set_item("id", p.id)?;
            d.set_item(
                "rank_points",
                p.rank_points[..usize::from(num_players)].to_vec(),
            )?;
            d.set_item("score_coef", p.score_coef)?;
            d.set_item("score_base", p.score_base)?;
            d.set_item("scale", p.scale(num_players))?;
            Ok(d)
        })
        .collect()
}

#[pyfunction]
fn action_names() -> Vec<String> {
    (0..NUM_ACTIONS)
        .map(|i| id_to_action(ActionId(i as u16)).to_string())
        .collect()
}

/// 広い卓（フィーバー）の行動の名前（番号 0〜369 の順。0〜324 は `action_names()` と同じ。表は mj_features::wide、ACTION_SPACE §7）
#[pyfunction]
fn wide_action_names() -> Vec<String> {
    (0..mj_features::wide::NUM_ACTIONS_WIDE)
        .map(|i| mj_features::wide::wide_id_to_action(ActionId(i as u16)).to_string())
        .collect()
}

/// 広い卓の `fever_x` の区画（名前, 幅）の並び（mj_features::obs::FEVER_X_SECTIONS。モデルが区画の位置を読む）
#[pyfunction]
fn fever_x_sections() -> Vec<(String, usize)> {
    mj_features::obs::FEVER_X_SECTIONS
        .iter()
        .map(|(n, w)| (n.to_string(), *w))
        .collect()
}

/// フィーバーの観測の版 2 の `fever_opp` の区画（名前, 幅）の並び（mj_features::obs::FEVER_OPP_SECTIONS）
#[pyfunction]
fn fever_opp_sections() -> Vec<(String, usize)> {
    mj_features::obs::FEVER_OPP_SECTIONS
        .iter()
        .map(|(n, w)| (n.to_string(), *w))
        .collect()
}

/// 広い卓の足した牌の名前（牌の番号 37〜43 の順）
#[pyfunction]
fn wide_new_tile_names() -> Vec<String> {
    mj_features::wide::new_tiles()
        .iter()
        .map(|t| t.to_string())
        .collect()
}

/// 牌譜の `game_id`（環境のシードと対局の番号から。注釈のキー）
#[pyfunction]
fn log_game_id(seed: u64, game_id: i64) -> String {
    crate::env::log_game_id(seed, game_id)
}

/// 通し番号 `game_index` の対局の牌山のシード（`first_game_index` で始めた対局と同じ牌山を `schedule` で打つときに使う）
#[pyfunction]
fn game_seed(seed: u64, game_index: u64) -> u64 {
    crate::env::game_seed(seed, game_index)
}

/// 方策の入力の `rules` 区画の各次元のルールの項目（カタログのキー）
#[pyfunction]
fn rule_feature_keys() -> Vec<String> {
    mj_features::obs::rule_feature_keys()
        .into_iter()
        .map(String::from)
        .collect()
}

/// `rules_ext` の各次元がどのルールの項目か（足した列挙の値は `キー=値`）
#[pyfunction]
fn rule_ext_keys() -> Vec<String> {
    mj_features::obs::rule_ext_keys()
}

/// 版 3 の `rules_x3` の列の名前（`rules` 129 列 ＋ `rules_ext` の固定の一覧。CURRICULUM_V2 §16 の 1。重ならない名前：
/// `キー`・`キー[i]`・`キー=値`）。チェックポイントに残し、読み込むときに始まりが同じかを確かめる
#[pyfunction]
fn rules_x3_keys() -> Vec<String> {
    mj_features::obs::rules_x3_keys()
}

/// 版 3 の `rules_x3` の値（列ごとにルールに依らない固定の割る数で割って ±4 で切る。CURRICULUM_V2 §16 の 3）。
/// `rules` はプリセットの名前、`overrides` は上書きの TOML（空なら上書きなし）
#[pyfunction]
#[pyo3(signature = (rules, overrides = ""))]
fn rules_x3(rules: &str, overrides: &str) -> PyResult<Vec<f32>> {
    Ok(mj_features::obs::rules_x3(&build_rules(rules, overrides)?))
}

/// 補助タスクのラベルの区画（名前, 次元）
#[pyfunction]
fn aux_sections() -> Vec<(String, usize)> {
    AUX_SECTIONS
        .iter()
        .map(|(n, d)| (n.to_string(), *d))
        .collect()
}

/// 牌譜（全情報版の JSONL）と注釈（JSONL）を検査する：注釈のキー・選択肢の形（`mj_log::validate_annotations`）に加え、
/// エンジンで再生して注釈の位置が判断ポイントで `decision`・`choices` がエンジンと一致すること。注釈の数を返す
#[pyfunction]
fn validate_annotations(log_jsonl: &str, annot_jsonl: &str) -> PyResult<usize> {
    let e = |x: mj_log::LogError| PyValueError::new_err(x.to_string());
    let log = mj_log::parse_jsonl(log_jsonl).map_err(e)?;
    let ann = mj_log::parse_jsonl(annot_jsonl).map_err(e)?;
    mj_log::validate_annotations(&ann, &log).map_err(e)?;
    let decisions = mj_log::replay::replay(&log).map_err(e)?;
    mj_log::replay::check_annotations(&ann, &decisions).map_err(e)
}

#[pymodule]
fn mj_py(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_class::<VecEnv>()?;
    m.add("NUM_ACTIONS", NUM_ACTIONS)?;
    m.add_function(wrap_pyfunction!(action_names, m)?)?;
    m.add_function(wrap_pyfunction!(wide_action_names, m)?)?;
    m.add_function(wrap_pyfunction!(wide_new_tile_names, m)?)?;
    m.add_function(wrap_pyfunction!(fever_x_sections, m)?)?;
    m.add_function(wrap_pyfunction!(fever_opp_sections, m)?)?;
    m.add_function(wrap_pyfunction!(after_kyoku, m)?)?;
    m.add_function(wrap_pyfunction!(reward_presets, m)?)?;
    m.add_function(wrap_pyfunction!(after_kyoku_batch, m)?)?;
    m.add_function(wrap_pyfunction!(hora_deltas, m)?)?;
    m.add_function(wrap_pyfunction!(noten_deltas, m)?)?;
    m.add_function(wrap_pyfunction!(log_game_id, m)?)?;
    m.add_function(wrap_pyfunction!(aux_sections, m)?)?;
    m.add_function(wrap_pyfunction!(game_seed, m)?)?;
    m.add_function(wrap_pyfunction!(rule_feature_keys, m)?)?;
    m.add_function(wrap_pyfunction!(rule_ext_keys, m)?)?;
    m.add_function(wrap_pyfunction!(rules_x3_keys, m)?)?;
    m.add_function(wrap_pyfunction!(rules_x3, m)?)?;
    m.add_function(wrap_pyfunction!(validate_annotations, m)?)?;
    Ok(())
}
