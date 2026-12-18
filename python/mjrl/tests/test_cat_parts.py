"""D-138（オーナー 2026-12-19 の b）：rollout の最後の連結（`cat_parts`）が、前の `torch.cat` と 1 ビットも同じ行を作る"""

from __future__ import annotations

import mj_py
import numpy as np
import torch

from mjrl.rollout import cat_parts, to_device

KEYS = ("policy", "events", "events_len", "mask", "critic", "aux", "cand_x", "cand_waits", "state_x3", "events_x", "tile_ids3",
        "tile_x3", "act_x3", "obs_ver")


def parts_from_env(steps: int = 12) -> list[dict[str, torch.Tensor]]:
    """VecEnv の観測から、rollout と同じ形の parts（1 手ごとの dict、行の一部だけ・行動などの欄も足す）"""
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=8, seed=3, obs_x=3)
    rng = np.random.default_rng(0)
    b = env.observe()
    parts = []
    for i in range(steps):
        t = to_device(b, KEYS, torch.device("cpu"))
        li = torch.from_numpy(np.nonzero(rng.random(len(b["decision_id"])) < 0.7)[0])
        lt = {k: v[li] for k, v in t.items()}
        lt["action"] = torch.from_numpy(rng.integers(0, 325, len(li)))
        lt["logp"] = torch.randn(len(li), dtype=torch.float32)
        lt["value"] = torch.randn(len(li), dtype=torch.bfloat16)
        parts.append(lt)
        acts = np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]])
        b = env.step(b["decision_id"], acts)
    return parts


def test_cat_parts_is_bit_for_bit_torch_cat():
    parts = parts_from_env()
    want = {k: torch.cat([p[k] for p in parts]) for k in parts[0]}
    got = cat_parts(parts)
    assert list(got) == list(want)
    for k, v in want.items():
        assert got[k].dtype == v.dtype and got[k].shape == v.shape, k
        # 浮動小数は NaN もそろえて、バイトで比べる
        assert torch.equal(got[k].view(torch.uint8) if v.is_floating_point() else got[k],
                           v.view(torch.uint8) if v.is_floating_point() else v), k
    # 元の dict は空になる（GPU では、つないだキーから順に元が解放される）
    assert all(len(p) == 0 for p in parts)


def test_cat_parts_takes_the_keys_of_the_first_part():
    a = {"x": torch.arange(3), "y": torch.ones(3)}
    b = {"x": torch.arange(2), "y": torch.zeros(2), "z": torch.ones(2)}
    got = cat_parts([a, b])
    assert list(got) == ["x", "y"]
    assert torch.equal(got["x"], torch.tensor([0, 1, 2, 0, 1]))
    assert b == {"z": b["z"]}
