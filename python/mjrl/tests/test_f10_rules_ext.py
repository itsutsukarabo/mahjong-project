"""段 F1-0（2026-12-07）：mj-py が観測の rules_ext（policy の rules 区画にないルールの項目）を渡し、policy の次元と rules 区画は変わらない"""

import mj_py


def test_rules_ext_is_separate_from_policy():
    # 2026-12-18（D-173）：値の並びは凍結の名前（直す前の値）で確かめる。直した名前は新しいキー 3 つの値だけが違う
    for rules in ("tenhou-sanma-v1", "mjsoul-sanma-v1"):
        env = mj_py.VecEnv(rules=rules, num_tables=1, seed=0)
        assert env.policy_dim == 441
        layout = {n: d for n, _, d in env.policy_layout}
        assert layout["rules"] == 129 == len(mj_py.rule_feature_keys())
        keys = mj_py.rule_ext_keys()
        # カタログの順（2026-12-11：段 F1-1a の牌の項目は tiles の位置に入る。rules_ext を読むモデルはまだない。並びは F1-6 の前に固める）
        # 2026-12-12（段 F1-1b）：山の形・嶺上牌の別の列・カンドラの列のキー（列挙は値ごとの one-hot）が wall の位置に入る。段 F1-1d で wall.haitei_on_last_rinshan も
        # 2026-12-14（段 F1-2）：形に使えない牌（1m・3m・5m）・国士無双だけの牌（1m）・7 を 9 と読む色（m）が tiles の位置に、4 枚使いの七対子が yaku の位置（draws の後）に入る
        # 2026-12-14（段 F1-2 の 3 つ目）：点数の方式（2 値）・1 翻あたりの点・1 翻の昇格が points の位置（先頭）に。リーチのみの出和了・役満の翻・レーキは末尾の方
        assert keys == [*["points.scoring"] * 2, "points.ron_per_han", "points.tsumo_each_per_han",
                        # 2026-12-14（段 F1-3 の 2 つ目）：アリスの 1 ヒットあたりの点（ロン・ツモの 1 人分）が points の位置に
                        "points.ron_per_hit", "points.tsumo_each_per_hit", "points.one_han_promote_to",
                        "tiles.manzu=ones_sevens_fi_ba", "tiles.red_sevens.m", "tiles.red_sevens.p", "tiles.red_sevens.s", "tiles.rainbow_sevens.m",
                        "tiles.rainbow_sevens.p", "tiles.rainbow_sevens.s", "tiles.pocchi", *["tiles.dead"] * 3, "tiles.kokushi_only", "tiles.seven_as_nine", "wall.layout", "wall.layout", "wall.rinshan_tiles",
                        "wall.kan_dora_column_drawn", "wall.kan_dora_column_drawn", "wall.haitei_on_last_rinshan", "calls.kan_on_haitei",
                        # 2026-12-18（フィーバー、オーナーの決定）：立直の後の和了の強制が riichi の位置に
                        "riichi.auto_win_after_riichi",
                        # 2026-12-18（D-173）：後めくりのカンドラと槍槓・北へのロンの順が dora の位置（先頭）に
                        "dora.chankan_precedes_pending_kan_dora", "dora.kita_ron_precedes_pending_kan_dora",
                        # 2026-12-14（段 F1-2 の 2 つ目）：赤 7・虹 7 の翻が dora の位置に
                        "dora.red_seven_han", "dora.rainbow_seven_han", "kita.on_haitei", "kita.discardable",
                        # 2026-12-13（段 F1-1c、D-171）：抜きドラの牌（N・1m・3m・5m）、補充のツモの扱い、抜いた牌へのロンができる手
                        *["kita.tiles"] * 4, *["kita.replacement_draw"] * 2, *["kita.ron_on_kita_hands"] * 2,
                        # 2026-12-18（D-173）：四槓の後の北抜きで流れるかが draws の位置（先頭）に
                        "draws.kita_after_fourth_kan_aborts",
                        # 2026-12-14（段 F1-2 の 4 つ目）：流しの役の大きさ（mangan・yakuman）が draws の位置に
                        *["draws.nagashi_value"] * 2, "yaku.chiitoi_quads",
                        # 同じく、混全帯么九・純全帯么九・混老頭の翻（門前・副露）と足した役満 4 つが yaku の位置に
                        "yaku.han.chanta_closed", "yaku.han.chanta_open", "yaku.han.junchan_closed", "yaku.han.junchan_open",
                        "yaku.han.honroutou_closed", "yaku.han.honroutou_open", *["yaku.extra_yakuman"] * 4,
                        "yaku.riichi_only_ron_yakuman", "yakuman.han_value", "yakuman.suuankou_han",
                        # 2026-12-19（フィーバー、オーナーの決定）：四暗刻単騎の翻が yakuman の位置（59 番）に
                        "yakuman.suuankou_han_tanki", *["rake.mode"] * 2, "rake.min", "rake.unit", "rake.max",
                        # 2026-12-15（段 F1-4 の 2 つ目）：フィーバーのレーキ（和了 1 回あたり・上限）が rake の位置に
                        "rake.fever_per_win", "rake.fever_max",
                        # 2026-12-14（段 F1-3 の 1 つ目）：アリス（真偽）、判定の種類 3 つ（各 3 値）、転落カウントの初期値（2 値）が末尾に
                        "alice.enabled", *["alice.mode_pocchi_ippatsu_tsumo"] * 3, *["alice.mode_ippatsu_tsumo"] * 3,
                        *["alice.mode_other"] * 3, *["alice.fall_start"] * 2,
                        # 同じく 2 つ目：役満のヒット
                        "alice.hits_on_yakuman",
                        # 2026-12-15（段 F1-4 の 1 つ目）：フィーバーの発動（7 の枚数、抜いた牌 N・1m・3m・5m の集合）とダブルの 3 つが末尾に
                        "fever.trigger_sevens", *["fever.trigger_nuki"] * 4, "fever.double_both", "fever.double_two_sevens",
                        "fever.double_all_nuki",
                        # 同じく 2 つ目：テンパイ賞
                        "fever.tenpai_bonus_each",
                        # 同じく 3 つ目：ダブルフィーバーの三元牌、白ポッチの自動のツモ和了
                        "fever.double_sangen_as_pocchi",
                        # 2026-12-18（フィーバー、オーナーの決定）：抜きでの昇格、フィーバーの人の暗槓・抜きは自動（fever の末尾）
                        "fever.promote_on_kita", "fever.auto_kan_kita",
                        "pocchi.auto_tsumo_after_riichi",
                        # 2026-12-19（フィーバー、オーナーの決定）：白ポッチの和了牌の決め方（max_with_alice・points_then_alice）が末尾に
                        *["pocchi.win_tile"] * 2,
                        # 2026-12-28（フィーバー、オーナーの案 B）：フリテンアガリ禁止はカタログの末尾に足したので、前の 95 列の後ろの 96 列目
                        "calls.furiten_tsumo"]
        ext = list(env.rules_ext)
        assert len(ext) == len(keys) == 96
        # 足す前の動作（フリテンでもツモ和了できる）は 1
        assert ext[95] == 1.0
        # 2026-12-19 の 2 つも足す前の値：四暗刻単騎 0（59 番）、白ポッチの和了牌は max_with_alice（one-hot の 1 つ目）
        assert ext[59] == 0.0 and ext[93:95] == [1.0, 0.0]
        # アリスなし。判定の種類の既定は tulip_tulip（3 つ目）・tulip_alice（2 つ目）・alice_alice（1 つ目）、転落は rainbow_count（1 つ目）
        assert ext[67:80] == [0.0] + [0.0, 0.0, 1.0] + [0.0, 1.0, 0.0] + [1.0, 0.0, 0.0] + [1.0, 0.0] + [0.0]
        # フィーバーなし（テンパイ賞は使わない数のキーの既定 5）。2026-12-18 の 3 つ（立直の後の和了の強制は 27 番）も足す前の値 0
        assert ext[80:88] == [0.0] * 8 and ext[88] > 0 and ext[89:93] == [0.0] * 4
        assert ext[keys.index("riichi.auto_win_after_riichi")] == 0.0
        # 点数の方式 fu_han・レーキ none は one-hot の 1 つ目
        assert ext[0:2] == [1.0, 0.0] and ext[keys.index("rake.mode"):][:2] == [1.0, 0.0]
        # 2026-12-18（D-173）：足す前の値は槍槓が先 false・北へのロンが先 true・四槓の後の北抜きで流れる false（その前の 27 番は立直の後の和了の強制 false）
        assert ext[7:46] == [0.0] * 8 + [0.0] * 5 + [1.0, 0.0, 0.0, 1.0, 0.0, 0.0] + [0.0] + [0.0] + [0.0, 1.0] + [0.0] * 2 + [0.0, 1.0] + [1.0, 0.0, 0.0, 0.0] + [1.0, 0.0] + [1.0, 0.0] + [0.0] + [1.0, 0.0] + [0.0]
        # 翻の上書きの既定（今の翻）：混全帯么九 2・1、純全帯么九 3・2、混老頭 2・2。同じ翻は同じ値、足した役満はどれも 0
        han = dict(zip(keys[46:52], ext[46:52]))
        assert han["yaku.han.chanta_closed"] == han["yaku.han.junchan_open"] == han["yaku.han.honroutou_closed"] == han["yaku.han.honroutou_open"]
        assert 0 < han["yaku.han.chanta_open"] < han["yaku.han.chanta_closed"] < han["yaku.han.junchan_closed"]
        assert ext[52:57] == [0.0] * 5
        # 今の卓でも 0 でない数の値（使わないキーの既定）：1 翻あたりの点・役満の翻・レーキの数
        named = dict(zip(keys, ext))
        assert all(named[k] > 0 for k in ("points.ron_per_han", "points.tsumo_each_per_han", "points.ron_per_hit", "points.tsumo_each_per_hit", "yakuman.han_value", "yakuman.suuankou_han", "rake.min", "rake.unit", "rake.max", "rake.fever_per_win", "rake.fever_max", "fever.tenpai_bonus_each"))
        assert named["points.one_han_promote_to"] == 0
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=1, seed=0, overrides="[kita]\non_haitei = true\ndiscardable = false")
    named = dict(zip(mj_py.rule_ext_keys(), env.rules_ext))
    assert [named["calls.kan_on_haitei"], named["kita.on_haitei"], named["kita.discardable"]] == [0.0, 1.0, 0.0]
    assert env.policy_dim == 441


def test_tile_items_of_f1_1a_go_to_rules_ext():
    """段 F1-1a の牌の項目の値は rules_ext に入る（policy の次元・rules 区画は変わらない）"""
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=1, seed=0, overrides="[tiles]\npocchi = 1\nred_sevens = { m = 0, p = 3, s = 3 }")
    ext = dict(zip(mj_py.rule_ext_keys(), env.rules_ext))
    assert ext["tiles.pocchi"] > 0 and ext["tiles.red_sevens.p"] > 0 and ext["tiles.red_sevens.m"] == 0
    assert env.policy_dim == 441


def test_rules_ext_new_keys_by_rule_name():
    """rules_ext の 95 列（2026-12-19 に四暗刻単騎の 59 番・白ポッチの和了牌の 93・94 番が入った）のうち D-173 で足した 3 列（28・29・42 番。2026-12-18 に 27 番へ立直の後の和了の強制が入る前は 27・28・41 番）の値を、直した名前・凍結の名前で（SANMA_RULES_FIX_PLAN §1 の 8・9、§8 の 2）。
    ほかの 92 列は 4 つの名前で同じ（直した値の違いは policy の rules 区画に出る）"""
    keys = list(mj_py.rule_ext_keys())
    # 2026-12-28：96 列目にフリテンアガリ禁止（calls.furiten_tsumo、どの名前でも足す前の値 1）。前の 95 列の位置は変わらない
    assert len(keys) == 96 and keys[95] == "calls.furiten_tsumo"
    new = ["dora.chankan_precedes_pending_kan_dora", "dora.kita_ron_precedes_pending_kan_dora", "draws.kita_after_fourth_kan_aborts"]
    assert [keys.index(k) for k in new] == [28, 29, 42]
    want = {"tenhou-sanma": [1.0, 1.0, 1.0], "mjsoul-sanma": [0.0, 0.0, 0.0], "tenhou-sanma-v1": [0.0, 1.0, 0.0], "mjsoul-sanma-v1": [0.0, 1.0, 0.0]}
    ext = {r: list(mj_py.VecEnv(rules=r, num_tables=1, seed=0).rules_ext) for r in want}
    for r, w in want.items():
        assert [ext[r][i] for i in (28, 29, 42)] == w, r
    assert all(ext[r][95] == 1.0 for r in want)
    rest = [i for i in range(96) if i not in (28, 29, 42)]
    assert len({tuple(ext[r][i] for i in rest) for r in want}) == 1
