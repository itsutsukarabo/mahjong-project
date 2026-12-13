"""tools/check.sh が手元のコードから作った mj_py で、テスト（子のプロセスも）が回っていることの確かめ。

uv は mj-core などの変更では .venv の mj_py を作り直さないので、古いエンジンのまま D-147 の A テストが通ることがあった（2026-12-13）。
"""

import os
import subprocess
import sys
from pathlib import Path

import pytest

BUILT = os.environ.get("MJ_CHECK_MJ_PY")


@pytest.mark.skipif(not BUILT, reason="tools/check.sh から回すときだけ")
def test_tests_use_the_mj_py_built_from_this_tree():
    code = "import mj_py; print(mj_py.mj_py.__file__)"
    child = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, encoding="utf-8", check=True)
    import mj_py

    for used in (Path(mj_py.mj_py.__file__), Path(child.stdout.strip())):
        assert used.resolve().is_relative_to(Path(BUILT).resolve()), f"check.sh の mj_py でない：{used}"
