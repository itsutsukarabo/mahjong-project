"""新しいフィーバーの②（configs/fever2b.toml、オーナー 2026-12-28 20:30）：fever2.toml から変えたのは name・purpose・打ち比べを外す・学習のスレッド・
柱 2 の点の重みを u1050 まで残すこと、だけか"""

from __future__ import annotations

from pathlib import Path

from mjrl.config import load

CFGS = Path(__file__).resolve().parents[1] / "configs"


def _flat(d, pre=""):
    out = {}
    for k, v in d.items():
        if isinstance(v, dict):
            out |= _flat(v, f"{pre}{k}.")
        else:
            out[f"{pre}{k}"] = v
    return out


def test_only_the_decided_keys_differ():
    a, b = load(CFGS / "fever2.toml"), load(CFGS / "fever2b.toml")
    fa, fb = _flat(a.to_dict()), _flat(b.to_dict())
    diff = {k for k in fa.keys() | fb.keys() if fa.get(k) != fb.get(k)}
    rech = {k for k in diff if k.startswith("recheck.")}
    assert diff - rech == {"name", "purpose", "env.torch_threads", "env.threads", "ckpt.model_snapshots"}, sorted(diff - rech)
    assert a.recheck.enabled and not b.recheck.enabled
    assert b.name == "fever2b" and b.init_from == "runs/fever1/best.pt"
    assert list(b.ckpt.model_snapshots) == list(range(25, 1051, 25))
    assert set(range(50, 1051, 50)) <= set(b.ckpt.model_snapshots)  # 柱 2 の点の重み
    assert b.env.torch_threads + (b.env.threads or b.env.torch_threads) <= 12
