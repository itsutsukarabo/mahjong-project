"""段 F1-0（2026-12-07）：mj-py が観測の rules_ext（policy の rules 区画にないルールの項目）を渡し、policy の次元と rules 区画は変わらない"""

import mj_py


def test_rules_ext_is_separate_from_policy():
    for rules in ("tenhou-sanma", "mjsoul-sanma"):
        env = mj_py.VecEnv(rules=rules, num_tables=1, seed=0)
        assert env.policy_dim == 441
        layout = {n: d for n, _, d in env.policy_layout}
        assert layout["rules"] == 129 == len(mj_py.rule_feature_keys())
        keys = mj_py.rule_ext_keys()
        # カタログの順（2026-12-11：段 F1-1a の牌の項目は tiles の位置に入る。rules_ext を読むモデルはまだない。並びは F1-6 の前に固める）
        # 2026-12-12（段 F1-1b）：山の形・嶺上牌の別の列・カンドラの列のキー（列挙は値ごとの one-hot）が wall の位置に入る。段 F1-1d で wall.haitei_on_last_rinshan も
        # 2026-12-14（段 F1-2）：形に使えない牌（1m・3m・5m）・国士無双だけの牌（1m）・7 を 9 と読む色（m）が tiles の位置に、4 枚使いの七対子が yaku の位置（draws の後）に入る
        assert keys == ["tiles.manzu=ones_sevens_fi_ba", "tiles.red_sevens.m", "tiles.red_sevens.p", "tiles.red_sevens.s", "tiles.rainbow_sevens.m",
                        "tiles.rainbow_sevens.p", "tiles.rainbow_sevens.s", "tiles.pocchi", *["tiles.dead"] * 3, "tiles.kokushi_only", "tiles.seven_as_nine", "wall.layout", "wall.layout", "wall.rinshan_tiles",
                        "wall.kan_dora_column_drawn", "wall.kan_dora_column_drawn", "wall.haitei_on_last_rinshan", "calls.kan_on_haitei", "kita.on_haitei", "kita.discardable",
                        # 2026-12-13（段 F1-1c、D-171）：抜きドラの牌（N・1m・3m・5m）、補充のツモの扱い、抜いた牌へのロンができる手
                        *["kita.tiles"] * 4, *["kita.replacement_draw"] * 2, *["kita.ron_on_kita_hands"] * 2, "yaku.chiitoi_quads"]
        assert list(env.rules_ext) == [0.0] * 8 + [0.0] * 5 + [1.0, 0.0, 0.0, 1.0, 0.0, 0.0] + [0.0, 0.0, 1.0] + [1.0, 0.0, 0.0, 0.0] + [1.0, 0.0] + [1.0, 0.0] + [0.0]
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=1, seed=0, overrides="[kita]\non_haitei = true\ndiscardable = false")
    assert list(env.rules_ext)[19:22] == [0.0, 1.0, 0.0]
    assert env.policy_dim == 441


def test_tile_items_of_f1_1a_go_to_rules_ext():
    """段 F1-1a の牌の項目の値は rules_ext に入る（policy の次元・rules 区画は変わらない）"""
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=1, seed=0, overrides="[tiles]\npocchi = 1\nred_sevens = { m = 0, p = 3, s = 3 }")
    ext = dict(zip(mj_py.rule_ext_keys(), env.rules_ext))
    assert ext["tiles.pocchi"] > 0 and ext["tiles.red_sevens.p"] > 0 and ext["tiles.red_sevens.m"] == 0
    assert env.policy_dim == 441
