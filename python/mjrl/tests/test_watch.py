"""CURRICULUM_V2 §9.2 の見張り（watch、測るだけ。オーナー 2026-12-18）：予測の項の効き、「確信しているのに打ち比べと逆」の割合、
種類ごとの完了の数、段 B の当たり（選ばなかった候補）。既定（watch の全部 false）では今までの記録のまま"""

import numpy as np
import pytest
import torch
from test_mjrl import run_updates, tiny
from test_recheck_always import IDX, make
from test_recheck_shift import pending

from mjrl.recheck_train import STRATA
from mjrl.stats import read_jsonl

D1, D2 = IDX["dahai:1p"], IDX["dahai:2p"]


def test_contrary_counts_confident_decisions_where_the_recheck_disagrees():
    rc, _ = make([])
    rc.watch = True
    # 確信（0.95）していて、打ち比べでは逆（D2 が 0.3 上、ぶれ 1e-3 なので 2 SE を超える）
    p = pending("discard", [D1, D2], {D1: 0.95, D2: 0.05}, [0.0, 0.3])
    rc.pending[1] = p
    rc._complete(1, p)
    # 確信していない
    p = pending("discard", [D1, D2], {D1: 0.6, D2: 0.4}, [0.0, 0.3])
    rc.pending[2] = p
    rc._complete(2, p)
    # 確信していて、打ち比べと同じ向き
    p = pending("riichi", [D1, D2], {D1: 0.97, D2: 0.03}, [0.3, 0.0])
    rc.pending[3] = p
    rc._complete(3, p)
    w = rc.take_stats()["watch"]["contrary_by_kind"]
    assert w["discard"] == {"completed": 2, "confident": 1, "contrary": 1, "contrary_2se": 1}
    assert w["riichi"] == {"completed": 1, "confident": 1, "contrary": 0, "contrary_2se": 0}
    assert not rc.contrary.any(), "取ったら 0 に戻す"


def test_watch_off_keeps_the_old_records(tmp_path):
    cfg = tiny(samples__every=0)
    run_updates(tmp_path / "a", cfg, 2)
    st = read_jsonl(tmp_path / "a" / "stats.jsonl")
    assert all("watch" not in r for r in st)


def test_learning_with_the_watches(tmp_path):
    """予測の頭のあるモデルで、予測の項の効き・逆の割合・段 B の当たりが stats に書かれる。見張りは学習を変えない"""
    over = dict(model__cand_head=True, model__cand_v2=True, model__cand_kan=True, model__predict=True,
                recheck__enabled=True, recheck__frac=0.05, recheck__reps=2, samples__every=0, ppo__steps_per_update=64)
    cfg = tiny(**over, watch__term_effect=True, watch__recheck=True, watch__adv_split_at=3, recheck__strength="single", recheck__target_center="now",
               recheck__weight_once=True, recheck__target_form="linear", recheck__rows_per_minibatch=4)
    tr = run_updates(tmp_path / "w", cfg, 4)
    st = read_jsonl(tmp_path / "w" / "stats.jsonl")
    sp = [r["adv_split"] for r in st if "adv_split" in r]
    assert len(sp) == 1 and sp[0]["var_adv"] > 0 and 0 <= sp[0]["share_own"] <= sp[0]["share_low"] <= sp[0]["share_high"]
    te = [r["watch"]["term_effect"] for r in st]
    assert all(x["decisions"] > 0 and 0 <= x["changed_frac"] <= 1 for x in te)
    assert set().union(*(x["by_kind"] for x in te)) <= set(STRATA)
    rw = [r["recheck"]["watch"] for r in st]
    assert sum(sum(v["completed"] for v in x["contrary_by_kind"].values()) for x in rw) > 0
    sb = [x["stage_b_unchosen"] for x in rw if x["stage_b_unchosen"]]
    assert sb and all(0 <= x["brier"] <= 2 and x["n_cands"] > 0 and 0 <= x["self_win_ece"] <= 1 for x in sb)
    assert all(sum(n for *_, n in x["self_win_calib"]) == x["n_cands"] for x in sb)
    # 見張りは学習を変えない
    t2 = run_updates(tmp_path / "n", tiny(**over, recheck__strength="single", recheck__target_center="now", recheck__weight_once=True,
                                          recheck__target_form="linear", recheck__rows_per_minibatch=4), 4)
    assert all(torch.equal(x, y) for x, y in zip(tr.model.state_dict().values(), t2.model.state_dict().values()))


def test_adv_split_follows_the_chain_of_later_decisions():
    """F(行) ＝ (γλ)² × (q[次の種類] ＋ F(次))：3 行のつながり（0 → 1 → 2、2 で局の終わり）"""
    from mjrl.rollout import Rows, adv_split

    rows = Rows(table=np.zeros(3, np.int64), step=np.array([0, 1, 2]), done=np.array([False, False, True]), next=np.array([1, 2, -1]))
    kind = np.array([6, 5, 6])
    q = np.zeros(len(STRATA))
    q[5], q[6] = 0.01, 0.002
    r = adv_split(rows, np.array([0.1, -0.1, 0.3]), np.ones(3, bool), kind, q, 1.0, 0.5)
    f1 = 0.25 * 0.002
    f0 = 0.25 * (0.01 + f1)
    assert r["own_later"] == pytest.approx((f0 + f1) / 3)
