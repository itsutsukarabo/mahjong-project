"""モデルに打たせる卓は、どれも x_env_kw（OBS_V2 のモデルなら足した配列を返す）で作る。
本 3 の最初の起動（2026-12-16）で、見本の対局と評価の卓が抜けていて KeyError: 'state_x' で止まった"""

import ast
from pathlib import Path

import mjrl

SRC = Path(mjrl.__file__).parent
# ONNX の書き出しは obs_v2 のモデルを先に断る（NotImplementedError）
EXEMPT = {"export_onnx.py"}


def test_every_scheduled_env_asks_for_the_arrays_the_model_reads():
    bad, seen = [], 0
    for p in sorted(SRC.rglob("*.py")):
        if p.name in EXEMPT:
            continue
        for c in ast.walk(ast.parse(p.read_text(encoding="utf-8"))):
            if not (isinstance(c, ast.Call) and isinstance(c.func, ast.Attribute) and c.func.attr == "VecEnv"):
                continue
            kw = {k.arg for k in c.keywords}
            if "schedule" not in kw:
                continue  # 配列の幅を聞くだけの卓・学習の卓（rollout.py は obs_x_of で渡す）
            seen += 1
            star = " ".join(ast.unparse(k.value) for k in c.keywords if k.arg is None)
            if "x_env_kw" not in star and "obs_x" not in star and "obs_x" not in kw:
                bad.append(f"{p.relative_to(SRC)}:{c.lineno}")
    assert seen > 15 and not bad, bad
