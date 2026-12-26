"""6b の柱 2 の対の比べ（mjrl.pillar2_pair、RECHECK_CORRECT_PLAN §8.1）：同じ牌山で 2 つの候補を打たせ、差の区間を出す。
止めても続きから（npz があれば打たない）。同じ重みの 2 つなら差は 0、区間の数は pillars.ci95 と同じ"""
from __future__ import annotations

import json

import numpy as np
import pytest
import torch

from mjrl import checkpoint, pillar2_pair, pillars

pytest.importorskip("mj_py")


def _setup(tmp_path):
    from mjrl.config import load
    from mjrl.train import Trainer, model_file
    from test_obs_v3_model import CONFIGS

    cfg = load(CONFIGS / "tiny-test.toml")
    cfg.eval.p2_walls, cfg.eval.p2_seed = 2, 777
    files = []
    for s in (1, 2):
        cfg.seed = s
        tr = Trainer(cfg, tmp_path / f"t{s}")
        p = tmp_path / f"m{s}.pt"
        checkpoint.atomic_save(model_file(tr.model, cfg, 0), p)
        files.append(p)
        del tr
    cfg.eval.p2_opponents = (f"o1={files[0]}",)
    cfg.eval.p2_rulebot = True
    form = tmp_path / "form"
    form.mkdir()
    (form / "config.json").write_text(json.dumps(cfg.to_dict()), encoding="utf-8")
    return form, files


def test_pair_diff_and_resume(tmp_path, monkeypatch):
    form, (m1, m2) = _setup(tmp_path)
    out = tmp_path / "out"
    args = ["--form-run", str(form), "--update", "25", "--out", str(out), "--cand", f"cur={m1}", "--cand", f"beta={m2}", "--threads", "2"]
    calls = []
    real = pillar2_pair.play_h2h

    def spy(*a, **k):
        calls.append(1)
        return real(*a, **k)

    monkeypatch.setattr(pillar2_pair, "play_h2h", spy)
    pillar2_pair.main(args)
    assert len(calls) == 4  # 候補 2 × 相手 2（o1・RuleBot）
    r = json.loads((out / "pair_u0000025.json").read_text(encoding="utf-8"))
    assert r["opponents"] == ["o1", "rulebot"] and r["self_opponents"] == ["o1"]
    za = np.load(out / "cur_u0000025_o1.npz")
    zb = np.load(out / "beta_u0000025_o1.npz")
    m, lo, hi, _ = pillars.ci95((zb["a"] - zb["b"]) - (za["a"] - za["b"]))
    assert r["pair"]["name"] == "beta - cur" and np.isclose(r["pair"]["diff"], m) and np.allclose(r["pair"]["ci95"], [lo, hi])
    # 続きから：npz があれば打たない
    calls.clear()
    pillar2_pair.main(args)
    assert calls == []
    # 同じ重みの 2 つなら差は 0
    out2 = tmp_path / "same"
    pillar2_pair.main(["--form-run", str(form), "--update", "25", "--out", str(out2), "--cand", f"a={m1}", "--cand", f"b={m1}", "--threads", "2"])
    r2 = json.loads((out2 / "pair_u0000025.json").read_text(encoding="utf-8"))
    assert r2["pair"]["diff"] == 0.0
