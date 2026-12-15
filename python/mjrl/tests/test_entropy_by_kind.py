"""本 2 の確かめのための記録（オーナー 2026-12-14、D-145）：学習の stats に、判断の種類ごとのエントロピーと、(a′)（recheck.target_floor）が
下限まで上げた判断・候補の数を書く。記録だけで、学習の動き（損失・勾配・重み）は変えない。target_floor = 0（既定）では (a′) の記録は書かない"""

from __future__ import annotations

import json
import sys

import mj_py
import numpy as np
import torch
from test_mjrl import run_updates, tiny
from test_recheck_always import IDX, make
from test_recheck_shift import pending

import mjrl.ppo as ppo
from mjrl.ppo import ENT_KINDS, row_kinds
from mjrl.probes.random_regret import kind_of


def test_row_kinds_match_the_yardstick_kinds():
    """種類の決め方は物差し（random_regret.kind_of）と同じ。合法手が 1 つの行は −1"""
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=16, seed=4, overrides="[table]\nlength = 'hanchan'")
    rng = np.random.default_rng(4)
    b = env.observe()
    seen: dict[str, int] = {}
    for _ in range(400):
        m = b["mask"]
        got = row_kinds(torch.from_numpy(m)).tolist()
        for row, k in zip(m, got):
            if row.sum() < 2:
                assert k == -1
            else:
                assert ENT_KINDS[k] == kind_of(row)
                seen[ENT_KINDS[k]] = seen.get(ENT_KINDS[k], 0) + 1
        b = env.step(b["decision_id"], np.array([int(rng.choice(np.nonzero(x)[0])) for x in m]))
    assert {"discard", "riichi", "pon", "kita"} <= set(seen)


def test_training_records_entropy_by_kind_without_changing_learning(tmp_path, monkeypatch):
    """2 回の更新の後の重みは、記録を消した場合と同じ。stats の entropy_by_kind は 0 以上で、行の数は「学習の行 × エポック」以下"""
    a = run_updates(tmp_path / "a", tiny(samples__every=0), 2)
    rows = [json.loads(x)["train"] for x in (tmp_path / "a" / "stats.jsonl").read_text(encoding="utf-8").splitlines()]
    for r in rows:
        assert r["entropy_by_kind"] and all(v >= 0 for v in r["entropy_by_kind"].values())
        assert set(r["entropy_by_kind"]) <= set(ENT_KINDS) and sum(r["entropy_rows_by_kind"].values()) <= r["train_rows"] * r["epochs_run"]
        assert "discard" in r["entropy_by_kind"]
    # 重みの値の比べは Windows だけ（D-150）。CI の Linux で、記録と関係のない push で 1 回ずれた（run 49628062586）
    if sys.platform != "win32":
        return
    monkeypatch.setattr(ppo, "row_kinds", lambda mask: torch.full((len(mask),), -1, dtype=torch.long, device=mask.device))
    b = run_updates(tmp_path / "b", tiny(samples__every=0), 2)
    for (n, x), (_, y) in zip(a.model.state_dict().items(), b.model.state_dict().items()):
        assert torch.equal(x, y), n


def test_recheck_records_floor_raises_by_kind_only_with_target_floor():
    d1, d2, d3 = IDX["dahai:1p"], IDX["dahai:2p"], IDX["dahai:3p"]
    # 一番の手 d1（0.97）より d2 がはっきり良い（持ち上がる）、d3 ははっきり悪い（持ち上がらない）。d2 は 0.05 より低い
    case = ("discard", [d1, d2, d3], {d1: 0.97, d2: 0.02, d3: 0.01}, [0.0, 0.5, -0.5])
    rc, _ = make([])
    rc.rc.target_floor = 0.05
    rc.pending[1] = pending(*case)
    rc._complete(1, rc.pending[1])
    # 良い候補がもう 0.05 以上なら、上げない（数えない）
    rc.pending[2] = pending("discard", [d1, d2], {d1: 0.9, d2: 0.1}, [0.0, 0.5])
    rc._complete(2, rc.pending[2])
    st = rc.take_stats()
    assert st["floor_raised_by_kind"] == {"discard": 1} and st["floor_raised_cands_by_kind"] == {"discard": 1}
    assert st["floor_completed_by_kind"] == {"discard": 2}
    # 次の更新の記録は 0 から
    assert "floor_raised_by_kind" in rc.take_stats() and rc.take_stats()["floor_raised_by_kind"] == {}
    off, _ = make([])
    assert off.rc.target_floor == 0
    off.pending[1] = pending(*case)
    off._complete(1, off.pending[1])
    st = off.take_stats()
    assert not {"floor_raised_by_kind", "floor_raised_cands_by_kind", "floor_completed_by_kind"} & set(st)
