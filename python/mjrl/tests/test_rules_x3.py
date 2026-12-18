"""版 3 の `rules_x3`（CURRICULUM_V2 §16 の 1・3）：mj-py の口と、チェックポイントの列の名前の確かめ"""

import mj_py
import pytest

from mjrl.checkpoint import RULES_X3_KEY, check_rules_x3, rules_x3_meta


def test_keys_and_values_have_the_same_width():
    keys = mj_py.rules_x3_keys()
    assert len(keys) >= 224
    assert len(set(keys)) == len(keys)
    assert keys[129 + 59] == "yakuman.suuankou_han_tanki"
    assert keys[129 + 94] == "pocchi.win_tile=points_then_alice"
    for name in ["tenhou-sanma", "mjsoul-sanma", "fever-sanma"]:
        x = mj_py.rules_x3(name)
        assert len(x) == len(keys)
        assert max(abs(v) for v in x) <= 4.0
    f = mj_py.rules_x3("fever-sanma")
    assert f[keys.index("pocchi.win_tile=points_then_alice")] == 1.0
    assert f[keys.index("table.extension_threshold")] == 4.0


def test_meta_is_the_current_list():
    assert rules_x3_meta()[RULES_X3_KEY] == list(mj_py.rules_x3_keys())


def test_saved_list_must_be_the_start_of_the_current_list():
    cur = ["a", "b", "c"]
    assert check_rules_x3(["a", "b"], cur) == 2
    assert check_rules_x3(cur, cur) == 3
    with pytest.raises(ValueError, match="column 1"):
        check_rules_x3(["a", "x"], cur)
    with pytest.raises(ValueError, match="saved 4"):
        check_rules_x3(["a", "b", "c", "d"], cur)
