"""チェックポイントと完全な再開（RL_TRAINING §3.2、D-058）。

保存するもの：モデル・最適化器・乱数（Python・NumPy・PyTorch の CPU と CUDA）・環境の「何局目まで始めたか」
（`next_game_index`）・対戦相手のプール・記念のチェックポイント・統計の行数・カリキュラムの段・更新の回数・経過時間・設定・git のコミット。
進行中の対局は保存しない（再開したら次の通し番号から新しい対局を始める）。
書き込みは一時ファイルに書いてから名前を変える（途中で落ちても壊れたチェックポイントを残さない）。
"""

from __future__ import annotations

import os
import random
import re
import subprocess
from pathlib import Path

import numpy as np
import torch

PATTERN = re.compile(r"^u(\d{7})\.pt$")


def git_commit() -> str:
    try:
        return subprocess.run(
            ["git", "rev-parse", "HEAD"], capture_output=True, text=True, check=True, timeout=10
        ).stdout.strip()
    except Exception:
        return "unknown"


def rng_state() -> dict:
    return {
        "python": random.getstate(),
        "numpy": np.random.get_state(),
        "torch": torch.get_rng_state(),
        "cuda": torch.cuda.get_rng_state_all() if torch.cuda.is_available() else [],
    }


def set_rng_state(s: dict) -> None:
    random.setstate(s["python"])
    np.random.set_state(s["numpy"])
    # チェックポイントを GPU に読み込むと乱数の状態の tensor も GPU に移るので、CPU に戻す
    torch.set_rng_state(s["torch"].cpu())
    if s["cuda"] and torch.cuda.is_available():
        torch.cuda.set_rng_state_all([x.cpu() for x in s["cuda"]])


def atomic_save(obj: dict, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    torch.save(obj, tmp)
    os.replace(tmp, path)


def save(ckpt_dir: Path, update: int, state: dict, keep: int) -> Path:
    path = ckpt_dir / f"u{update:07d}.pt"
    atomic_save(state, path)
    olds = sorted(p for p in ckpt_dir.iterdir() if PATTERN.match(p.name))
    for p in olds[:-keep]:
        p.unlink()
    return path


def latest(ckpt_dir: Path) -> Path | None:
    if not ckpt_dir.exists():
        return None
    c = sorted(p for p in ckpt_dir.iterdir() if PATTERN.match(p.name))
    return c[-1] if c else None


def load(path: Path, dev: torch.device) -> dict:
    return torch.load(path, map_location=dev, weights_only=False)


RULES_X3_KEY = "rules_x3_keys"


def rules_x3_meta() -> dict:
    """チェックポイントに残す `rules_x3` の列の名前の一覧（CURRICULUM_V2 §16 の 1。フィーバーのモデル〔F1-6〕が読む配列）"""
    import mj_py

    return {RULES_X3_KEY: list(mj_py.rules_x3_keys())}


def check_rules_x3(saved: list[str], current: list[str]) -> int:
    """読み込むときの確かめ：保存した列の名前の一覧が、今の一覧の始まりと同じか。同じなら読む列の数（保存した数）を返す。

    新しい列は末尾に足すだけの決まり（CURRICULUM_V2 §16 の 1）なので、今の一覧の方が長いのはよい（足した列はモデルが読まない）。
    途中の名前が違う・今の方が短いときは、並びが変わったので止める。
    """
    if len(saved) > len(current):
        raise ValueError(f"rules_x3: saved {len(saved)} columns, current only {len(current)}")
    for i, (a, b) in enumerate(zip(saved, current)):
        if a != b:
            raise ValueError(f"rules_x3: column {i} was {a!r}, now {b!r}")
    return len(saved)
