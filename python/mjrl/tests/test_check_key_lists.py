"""tools/check_key_lists.py の、観測に入れない play の項目（mj-features の obs.rs の NOT_OBSERVED）の扱いのテスト
（学習の頼み 2026-12-31 21:13、Q-対戦-8 の答え 2：tiles.set は観測に入れず、新しい形の卓では AI を外すだけ）。"""

import importlib.util
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location("check_key_lists", ROOT / "tools" / "check_key_lists.py")
ck = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ck)


def test_not_observed_is_read_from_obs_rs():
    assert ck.not_observed('pub const NOT_OBSERVED: &[&str] = &["tiles.set"];\n') == {"tiles.set"}
    assert ck.not_observed('pub const NOT_OBSERVED: &[&str] = &[\n    "a.b",\n    "c.d",\n];') == {"a.b", "c.d"}
    assert ck.not_observed("no list here") == set()
    # 本物の obs.rs の一覧に tiles.set がある
    assert "tiles.set" in ck.not_observed((ROOT / "crates/mj-features/src/obs.rs").read_text(encoding="utf-8"))


def test_a_play_item_that_is_not_observed_needs_no_want_row():
    added = lambda k: k in {"tiles.set", "yaku.x"}  # noqa: E731
    play = {"tiles.set", "yaku.x", "table.old"}
    # NOT_OBSERVED でなければ、want にない play の ADDED_KEYS の項目は求める
    assert ck.missing_want(play, set(), added, set()) == ["tiles.set", "yaku.x"]
    # NOT_OBSERVED の項目は求めない。ほかは今までどおり
    assert ck.missing_want(play, set(), added, {"tiles.set"}) == ["yaku.x"]
    assert ck.missing_want(play, {"yaku.x"}, added, {"tiles.set"}) == []


def test_the_key_lists_of_the_repo_agree():
    r = subprocess.run([sys.executable, "-I", str(ROOT / "tools" / "check_key_lists.py")], capture_output=True, text=True, encoding="utf-8")
    assert r.returncode == 0, r.stdout + r.stderr
