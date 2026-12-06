"""段 F1-0（2026-12-07）：mj-py が観測の rules_ext（policy の rules 区画にないルールの項目）を渡し、policy の次元と rules 区画は変わらない"""

import mj_py


def test_rules_ext_is_separate_from_policy():
    for rules in ("tenhou-sanma", "mjsoul-sanma"):
        env = mj_py.VecEnv(rules=rules, num_tables=1, seed=0)
        assert env.policy_dim == 441
        layout = {n: d for n, _, d in env.policy_layout}
        assert layout["rules"] == 129 == len(mj_py.rule_feature_keys())
        keys = mj_py.rule_ext_keys()
        assert keys == ["calls.kan_on_haitei", "kita.on_haitei", "kita.discardable"]
        assert list(env.rules_ext) == [0.0, 0.0, 1.0]
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=1, seed=0, overrides="[kita]\non_haitei = true\ndiscardable = false")
    assert list(env.rules_ext) == [0.0, 1.0, 0.0]
    assert env.policy_dim == 441
