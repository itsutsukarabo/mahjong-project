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


def test_r6b_h_configs_add_only_h_and_watches():
    """H のやり直し（RECHECK_CORRECT_PLAN §2.1・§8.7、オーナー 2026-12-27）：前の 2 本にそれぞれ H・ロジットの幅の見張り・幹の全体の勾配の記録だけを足し、
    2 本の違いは今までどおりエントロピーの重みだけ。coef は H の形で測り直した値（runs/recheck0/fever1_u25_h の coef_pick 0.3）"""
    added = {"recheck.logit_stop": True, "watch.logit_spread": True, "ppo.grad_share_all": True}
    for old, new in [("r6b_cur", "r6b_cur_h"), ("r6b_beta", "r6b_beta_h")]:
        a = flat(load(CONFIGS / f"{old}.toml").to_dict())
        b = flat(load(CONFIGS / f"{new}.toml").to_dict())
        diff = {k for k in a.keys() | b.keys() if a.get(k) != b.get(k)}
        assert diff == {"name", "purpose"} | set(added), (new, diff)
        assert b["name"] == new
        for k, v in added.items():
            assert (a[k], b[k]) == (False, v), k
        assert b["recheck.coef"] == 0.3 and b["recheck.strength"] == "logit" and b["stop_at_update"] == 75
    c = flat(load(CONFIGS / "r6b_cur_h.toml").to_dict())
    d = flat(load(CONFIGS / "r6b_beta_h.toml").to_dict())
    assert {k for k in c.keys() | d.keys() if c.get(k) != d.get(k)} == {"name", "purpose", "ppo.ent_coef", "ppo.ent_coef_final"}
