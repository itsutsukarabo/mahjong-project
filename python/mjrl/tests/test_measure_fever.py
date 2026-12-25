"""打ち方の指標のフィーバー向けの欄（measure の "fever"、オーナー 2026-12-25：配信の打ち方の指標）の確かめ。
1a〜1c 立直の分け方（ダマの翻・他家の立直）、抜く確率、フィーバーの発動・発動した局の和了の数、和了・放銃の率、和了 1 回の点（レーキの後）・放銃 1 回の失点。
天鳳・雀魂の卓には欄を足さない（行は前と同じ）。牌譜の kita・ankan・kakan の tsumogiri の欄（D-146）は読まない（D-147 の A）"""

from __future__ import annotations

import json
from pathlib import Path

import mj_py
import pytest
import torch

from mjrl import measure
from mjrl.config import load
from mjrl.measure import Acts, behavior_row, fever_logs, run as measure_run
from mjrl.model import dims_of
from mjrl.train import build_model

CFGS = Path(__file__).resolve().parents[1] / "configs"


def _log(events: list[dict]) -> str:
    return "\n".join(json.dumps(e) for e in events)


def _kyoku(*evs: dict, rake=(0, 0, 0)) -> list[dict]:
    return [{"type": "kyoku_start"}, *evs, {"type": "kyoku_end", "rake": list(rake)}]


def test_fever_logs_counts_by_kyoku():
    log = _log(
        # 局 1：席 0 がフィーバー（立直）、ロン 20 点（席 1 から）→ ツモ 3 点ずつ。和了者のレーキ 2 + 1
        _kyoku(
            {"type": "reach_accepted", "actor": 0, "fever": {"double": False}},
            {"type": "kita", "actor": 0, "pai": "1m", "fever": {"double": True}, "tsumogiri": True},  # 同じ人の 2 回目は数えない
            {"type": "hora", "actor": 0, "target": 1, "deltas": [20, -20, 0]},
            {"type": "hora", "actor": 0, "target": 0, "deltas": [6, -3, -3]},
            rake=(3, 0, 0),
        )
        # 局 2：フィーバーなし、席 2 がロン 4 点（席 0 から）、レーキ 1
        + _kyoku({"type": "reach_accepted", "actor": 1}, {"type": "hora", "actor": 2, "target": 0, "deltas": [-4, 0, 4]}, rake=(0, 0, 1))
        # 局 3：流局
        + _kyoku()
    )
    c = fever_logs([log])
    assert (c["kyokus"], c["fever_kyokus"], c["fever_entries"], c["hora_in_fever_kyokus"]) == (3, 1, 1, 2)
    assert (c["seat_kyokus"], c["hora"], c["deal_in"]) == (9, 3, 2)
    assert c["won_points"] == (26 - 3) + (4 - 1)
    assert c["deal_in_points"] == 20 + 4


def test_fever_logs_ignore_the_d146_tsumogiri_field():
    """D-147 の A：kita・ankan・kakan の tsumogiri の欄を消しても、全部 true・全部 false にしても同じ"""
    evs = _kyoku(
        {"type": "kita", "actor": 1, "pai": "Fm", "fever": {"double": False}, "tsumogiri": False},
        {"type": "ankan", "actor": 2, "consumed": ["2p"] * 4, "tsumogiri": True},
        {"type": "hora", "actor": 1, "target": 2, "deltas": [0, 10, -10]},
        rake=(0, 1, 0),
    )

    def edit(v):
        out = []
        for e in evs:
            e = dict(e)
            if e["type"] in ("kita", "ankan", "kakan"):
                if v is None:
                    e.pop("tsumogiri", None)
                else:
                    e["tsumogiri"] = v
            out.append(e)
        return _log(out)

    base = fever_logs([_log(evs)])
    for v in (None, True, False):
        assert fever_logs([edit(v)]) == base, v


@pytest.fixture(scope="module")
def fever_run():
    cfg = load(CFGS / "fever2.toml")
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    torch.manual_seed(0)
    m = build_model(cfg, dims_of(probe), torch.device("cpu")).eval()
    return measure_run(m, cfg, 12, 456, (), Acts(probe.num_actions), probe.policy_layout, torch.device("cpu"))


def test_fever_block_is_consistent(fever_run):
    f = fever_run["fever"]
    row = behavior_row(fever_run)
    assert row["fever"] == f
    n = f["riichi_all"]["n"]
    # 1a〜1c・2 の分け方は、全部の立直の判断を分ける
    assert sum(f["riichi_by_dama_han"][h]["n"] for h in ("no_yaku", "one_han", "two_plus")) == n
    assert sum(f["riichi_opp_riichi"][h]["n"] for h in ("opp_riichi", "no_opp_riichi")) == n
    for v in [*f["riichi_by_dama_han"].values(), *f["riichi_opp_riichi"].values(), f["riichi_all"], *f["nuki"].values()]:
        assert v["p"] is None or 0.0 <= v["p"] <= 1.0 + 1e-6
    # 抜ける判断の数：牌ごとの和 ≧ 判断の数（一度に 2 つ抜ける時がある）
    assert sum(f["nuki"][t]["n"] for t in ("1m", "Fm", "Bm", "N")) >= f["nuki"]["all"]["n"] > 0
    assert f["fever_rate"]["n"] > 0 and f["hora_rate"]["n"] == 3 * f["fever_rate"]["n"]
    assert 0 <= f["fever_rate"]["fever_kyokus"] <= f["fever_rate"]["n"]


def test_tenhou_rows_have_no_fever_block():
    """天鳳三麻の卓には欄を足さない"""
    cfg = load(CFGS / "s3d3.toml") if (CFGS / "s3d3.toml").exists() else None
    if cfg is None:
        pytest.skip("s3d3.toml がない")
    assert not measure.is_fever(cfg)
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    torch.manual_seed(0)
    m = build_model(cfg, dims_of(probe), torch.device("cpu")).eval()
    r = measure_run(m, cfg, 4, 456, (), Acts(probe.num_actions), probe.policy_layout, torch.device("cpu"))
    assert "fever" not in r and "fever" not in behavior_row(r)
