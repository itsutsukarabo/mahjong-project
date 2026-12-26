"""6b の 2 本の設定（RECHECK_CORRECT_PLAN §8.1、オーナー 2026-12-27 の始める条件 c）：違いはエントロピーの重みだけ。
出発点・種・相手・学習率・R1・S/E・案 L・coef・branch_chunk・watch.recheck・record_all は同じで、決めた値になっている"""
from pathlib import Path

from mjrl.config import load

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


def flat(d, p=""):
    out = {}
    for k, v in d.items():
        if isinstance(v, dict):
            out |= flat(v, p + k + ".")
        else:
            out[p + k] = v
    return out


def test_r6b_configs_differ_only_in_entropy():
    a = flat(load(CONFIGS / "r6b_cur.toml").to_dict())
    b = flat(load(CONFIGS / "r6b_beta.toml").to_dict())
    diff = {k for k in a.keys() | b.keys() if a.get(k) != b.get(k)}
    assert diff == {"name", "purpose", "ppo.ent_coef", "ppo.ent_coef_final"}
    assert (a["ppo.ent_coef"], a["ppo.ent_coef_final"]) == (0.01, 0.001)
    assert b["ppo.ent_coef"] == b["ppo.ent_coef_final"] == 0.2652
    want = {"init_from": "", "seed": 21, "env.seed": 20261223, "pool.self_only": True, "ppo.lr": 3e-4, "ppo.lr_final": 3e-5, "ppo.warmup_updates": 10,
            "recheck.reps": 8, "recheck.frac": 0.0005, "recheck.se_split": True, "recheck.se_sign_agree": False, "recheck.strength": "logit",
            "recheck.sigma_ref": 0.05387879257882586, "recheck.coef": 0.3, "recheck.branch_chunk": 1024, "recheck.record_all": True,
            "recheck.record_picks": True, "watch.recheck": True, "model.delta_scale": 20.0, "stop_at_update": 75, "reward.stage": "f1"}
    for k, v in want.items():
        assert a[k] == v, k
