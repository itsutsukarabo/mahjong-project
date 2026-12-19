"""段の名前の欄 stage_name（CURRICULUM_V2 の新①〜⑨、オーナー 2026-12-19 の案 S1）：stage（報酬の段の鍵）は変えず、名前は別の欄"""

from types import SimpleNamespace

from mjrl.config import Config, from_dict
from mjrl.stream_gen import stage_label


def test_stage_label_prefers_stage_name():
    assert stage_label(SimpleNamespace(stage="1a", stage_name="新①")) == "新①"
    # 旧の実験（stage_name なし）は今までどおり stage から
    assert stage_label(SimpleNamespace(stage="1a", stage_name="")) == "①-a"
    assert stage_label(SimpleNamespace(stage="3", stage_name="")) == "③"


def test_stage_name_defaults_to_empty_and_round_trips():
    c = Config()
    assert c.reward.stage == "1a" and c.reward.stage_name == ""
    c.reward.stage_name = "新①"
    d = c.to_dict()
    assert d["reward"]["stage"] == "1a" and d["reward"]["stage_name"] == "新①"
    assert from_dict(d).reward.stage_name == "新①"
