"""フィーバーの①の評価で回る道具（行動の測り measure・放銃の予測の較正 deal_in_eval）が広い卓（行動 370）で動く（CURRICULUM_V2 §17.2、
オーナー 2026-12-22：フィーバーの①の学習・評価・記録で使う道具は広い表に対応させる）。ふつうの卓（325）の表は前と同じ"""

from __future__ import annotations

from pathlib import Path

import mj_py
import numpy as np
import pytest
import torch

from mjrl.config import load
from mjrl.measure import Acts, behavior_row, run as measure_run
from mjrl.model import dims_of
from mjrl.predict import deal_in_eval
from mjrl.train import build_model

CFG = Path(__file__).resolve().parents[1] / "configs" / "fever1.toml"


def _old_acts_tile_kind() -> np.ndarray:
    """直す前の Acts の tile_kind（ふつうの表だけを読む形）"""
    from mjrl.diagnose import SLOT_KIND
    from mjrl.stats import TILE_NAMES

    idx = {n: i for i, n in enumerate(TILE_NAMES)}
    names = mj_py.action_names()
    out = np.full(len(names), -1)
    for a, n in enumerate(names):
        p = n.split(":")
        if p[0] in ("dahai", "reach"):
            out[a] = SLOT_KIND[idx[p[1]]]
    return out


def test_acts_tables_narrow_unchanged_and_wide_new_tiles_take_their_kind():
    a = Acts()
    assert len(a.is_reach) == 325
    assert np.array_equal(a.tile_kind, _old_acts_tile_kind())
    w = Acts(370)
    names = mj_py.wide_action_names()
    assert len(w.is_reach) == 370
    # 0〜324 はふつうの表と同じ
    for f in ("is_reach", "is_dahai", "is_pon", "is_pass", "discard", "tile_kind"):
        assert np.array_equal(getattr(w, f)[:325], getattr(a, f)), f
    assert {k: v for k, v in w.dahai_of_reach.items() if k < 325} == a.dahai_of_reach
    ids = {n: i for i, n in enumerate(names)}
    # 足した牌：7m 赤・虹 → 7m（種類 6）、7p → 15、7s → 24、白ポッチ → 白（31）
    for t, k in (("7mr", 6), ("7mn", 6), ("7pr", 15), ("7pn", 15), ("7sr", 24), ("7sn", 24), ("Pp", 31)):
        for kind in ("dahai", "reach"):
            for suf in ("", ":tsumogiri"):
                assert w.tile_kind[ids[f"{kind}:{t}{suf}"]] == k, (kind, t, suf)
        assert w.dahai_of_reach[ids[f"reach:{t}"]] == ids[f"dahai:{t}"]
        assert w.is_pon[ids[{"7mr": "pon:7mr,7mr", "7mn": "pon:7mr,7mn", "7pr": "pon:7pr,7pr", "7pn": "pon:7pr,7pn",
                             "7sr": "pon:7sr,7sr", "7sn": "pon:7sr,7sn", "Pp": "pon:Pp,P"}[t]]]
    # 北以外の抜きドラは打牌でない
    for n in ("kita:1m", "kita:Fm", "kita:Bm"):
        assert w.tile_kind[ids[n]] == -1 and not w.discard[ids[n]]


@pytest.fixture(scope="module")
def wide():
    cfg = load(CFG)
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    torch.manual_seed(0)
    m = build_model(cfg, dims_of(probe), torch.device("cpu")).eval()
    assert m.wide and m.dims.num_actions == 370
    return cfg, probe, m


def test_behavior_runs_on_the_wide_table(wide):
    cfg, probe, m = wide
    r = measure_run(m, cfg, 8, 456, (), Acts(probe.num_actions), probe.policy_layout, torch.device("cpu"))
    assert r["games"] == 8
    row = behavior_row(r)
    # フィーバーのルールの卓には "fever" の欄が足される（2026-12-25。天鳳・雀魂の行は前と同じ 5 つ）
    assert set(row) == {"riichi", "tenpai_max_wait", "tenpai_max_wait_given_tenpai", "pon", "defense", "fever"}


def test_deal_in_eval_runs_on_the_wide_table(wide):
    cfg, _, m = wide
    r = deal_in_eval(m, cfg, 8, 123, torch.device("cpu"))
    assert r["games"] == 8 and r["pairs"] > 0


def test_quality_collect_runs_on_the_wide_table(wide):
    """判断の質（D-107）。フィーバーの①の設定では回らない（quality_per_kind 0・軽い評価なし）が、同じ道具を広い卓でも使えるように"""
    from mjrl.quality import collect, summarize

    cfg, _, m = wide
    decs, counts = collect(m, cfg, 4, 77, 2, 2, torch.device("cpu"), np.random.default_rng(0))
    assert sum(counts["seen"].values()) > 0
    assert all(c < 370 for d in decs for c in d["cands"])
    summarize(decs, 2)
