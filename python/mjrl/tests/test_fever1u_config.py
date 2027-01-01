"""CURRICULUM_V2 §18.6 の B（fever1u.toml。オーナー 2027-01-01 22:50）：A（fever1a.toml）との違いは、正す仕組み（打ち直しを止めて
一様との KL を入れる）と名前・種だけ。β の形は §18.6 に固定した値"""

from pathlib import Path

import pytest

from mjrl.config import load
from mjrl.ppo import kl_uniform_coef

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


def _flat(d, p=""):
    out = {}
    for k, v in d.items():
        if isinstance(v, dict):
            out |= _flat(v, p + k + ".")
        else:
            out[p + k] = v
    return out


def test_only_the_correction_differs_from_a():
    a = _flat(load(CONFIGS / "fever1a.toml").to_dict())
    b = _flat(load(CONFIGS / "fever1u.toml").to_dict())
    diff = {k for k in set(a) | set(b) if a.get(k) != b.get(k)}
    assert diff == {"name", "purpose", "seed", "env.seed", "recheck.enabled", "watch.recheck",
                    "ppo.kl_uniform", "ppo.kl_uniform_hold", "ppo.kl_uniform_power", "ppo.kl_uniform_zero_at"}
    assert b["recheck.enabled"] is False and b["name"] == "fever1u"


def test_the_fixed_beta_shape():
    c = load(CONFIGS / "fever1u.toml")
    assert kl_uniform_coef(c, 0) == kl_uniform_coef(c, 9) == 0.1
    assert kl_uniform_coef(c, 10) == pytest.approx(0.1)
    assert kl_uniform_coef(c, 100) == pytest.approx(0.01)
    assert kl_uniform_coef(c, 149) == pytest.approx(0.1 * 10 / 149)
    assert kl_uniform_coef(c, 150) == kl_uniform_coef(c, 240) == 0.0


@pytest.mark.parametrize("path", sorted(p for p in CONFIGS.glob("*.toml") if p.name != "decided_values.toml"), ids=lambda p: p.name)
def test_every_config_passes_the_eval_thread_check(path, monkeypatch):
    """評価のプロセスが起動の時にする確かめ（evaluate.apply_eval_threads）を、設定を書いた時に通す。
    2027-01-02 07:39：fever1u.toml（fever1a.toml の写し）に eval.priority = "idle" がなく、評価が 4 回落ちて watchdog が学習を止めた"""
    from mjrl import cpu_threads
    from mjrl.evaluate import apply_eval_threads

    # スレッドの数をこのテストのプロセスに入れない（確かめの分かれ道だけを通す）
    monkeypatch.setattr(cpu_threads, "apply_split", lambda torch_n, rayon_n: {"torch": torch_n, "rayon": rayon_n})
    apply_eval_threads(load(path))
