"""調査 ② の案 A（2026-12-10、③ から使う）：分岐の学び直し（D-099）で、大明槓ができる判断を必ず抜き取る（recheck.always_kinds）"""

import mj_py
import numpy as np
import torch

from mjrl.config import load
from mjrl.recheck_train import Rechecker

NAMES = mj_py.action_names()
IDX = {n: i for i, n in enumerate(NAMES)}


class StubEnv:
    def __init__(self):
        self.calls = []

    def branch(self, did, cands, reps, seed):
        self.calls.append((did, list(cands)))
        return len(cands) * reps


def batch(n: int, daiminkan_rows: set[int]):
    mask = np.zeros((n, len(NAMES)), bool)
    for i in range(n):
        mask[i, IDX["dahai:1p"]] = mask[i, IDX["dahai:2p"]] = True
        if i in daiminkan_rows:
            mask[i] = False
            mask[i, IDX["daiminkan"]] = mask[i, IDX["pon:C,C"]] = mask[i, IDX["pass"]] = True
    return {"mask": mask, "decision_id": np.arange(n, dtype=np.int64) + 100, "seat": np.zeros(n, np.int64),
            "policy": np.zeros((n, 4), np.float32)}


def make(always):
    cfg = load(__import__("pathlib").Path(__file__).resolve().parents[1] / "configs" / "tiny-test.toml")
    cfg.recheck.enabled = True
    cfg.recheck.frac = 0.0
    cfg.recheck.max_per_step = 2
    cfg.recheck.always_kinds = always
    env = StubEnv()
    return Rechecker(cfg, env, 3, 1), env


def probs_for(b):
    p = b["mask"].astype(np.float32)
    # 大明槓の確率は低く（候補の上位に入らなくても候補に入ることを確かめる）
    p[:, IDX["daiminkan"]] *= 0.01
    return torch.from_numpy(p / p.sum(1, keepdims=True))


def test_daiminkan_decisions_are_always_branched_and_daiminkan_is_a_candidate():
    b = batch(6, {1, 4, 5})
    rc, env = make(["daiminkan"])
    li = np.arange(6)
    actions = np.array([IDX["dahai:1p"], IDX["pon:C,C"], IDX["dahai:1p"], IDX["dahai:1p"], IDX["pass"], IDX["pon:C,C"]])
    rc.select(b, li, probs_for(b), actions, np.zeros((6, 3), np.int64), update=0)
    got = {did - 100 for did, _ in env.calls}
    assert got == {1, 4, 5}, "大明槓ができる判断は frac = 0 でも、1 step の上限（2）を超えても全部抜き取る"
    for _, cands in env.calls:
        assert IDX["daiminkan"] in cands


def test_without_always_kinds_nothing_changes():
    b = batch(6, {1, 4, 5})
    rc, env = make([])
    rc.select(b, np.arange(6), probs_for(b), np.zeros(6, np.int64) + IDX["dahai:1p"], np.zeros((6, 3), np.int64), update=0)
    assert env.calls == [], "frac = 0 なら何も抜き取らない（今までどおり）"
