"""調べの段を順に回すときの記録：済んだ段は飛ばし、失敗した段が 1 つでもあれば「全部終わった」を成功と書かない（docs/research/DEV_SETUP.md §7）。

2026-12-12 の件：PC の再起動で落ちた段があるのに chain2_done が ok: true になり、起動し直すと済んだ Q1 をもう一度回した。

- 記録は 1 行の JSON（run・step・ok・at ＋ 自由な欄）を足していく。段の成否は、その段の**いちばん新しい**記録で決める
- 書きかけの行（落ちたとき）は読み飛ばす。その段は済んでいないことになる
- 別のプロセスに任せる段は、終了コードだけでなく結果のファイル（peakrun.py の mem.json と出力）で確かめる：`output_done`
"""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from pathlib import Path


class Chain:
    def __init__(self, log: Path) -> None:
        self.log = log
        self.required: list[tuple[str, str]] = []

    def note(self, run: str, step: str, ok: bool, **kw: object) -> None:
        rec = {"run": run, "step": step, "ok": ok, **kw, "at": time.strftime("%Y-%m-%d %H:%M:%S")}
        self.log.parent.mkdir(parents=True, exist_ok=True)
        data = self.log.read_bytes() if self.log.exists() else b""
        with self.log.open("ab") as f:
            # 前の行が書きかけで切れていたら、行を分ける
            f.write((b"\n" if data and not data.endswith(b"\n") else b"") + json.dumps(rec, ensure_ascii=False).encode() + b"\n")
        print(rec, flush=True)

    def latest(self) -> dict[tuple[str, str], bool]:
        out: dict[tuple[str, str], bool] = {}
        if self.log.exists():
            for line in self.log.read_bytes().splitlines():
                try:
                    r = json.loads(line)
                    out[(r["run"], r["step"])] = r["ok"] is True
                except (ValueError, KeyError, TypeError):
                    continue
        return out

    def todo(self, run: str, step: str) -> bool:
        """この段を回す必要があるか。呼んだ段は `finish` が成否を確かめる"""
        if (run, step) not in self.required:
            self.required.append((run, step))
        return not self.latest().get((run, step), False)

    def step(self, run: str, step: str, fn: Callable[[], int]) -> bool:
        """済んでいなければ fn（終了コードを返す）を回して記録する"""
        if not self.todo(run, step):
            return True
        t = time.time()
        code = fn()
        self.note(run, step, code == 0, code=code, seconds=round(time.time() - t, 1))
        return code == 0

    def finish(self, step: str) -> bool:
        """`todo`・`step` で扱った段が全部済んでいるときだけ ok: true。そうでなければ ok: false と、済んでいない段の名前"""
        latest = self.latest()
        failed = [f"{r}/{s}" for r, s in self.required if not latest.get((r, s), False)]
        self.note("-", step, not failed, **({"failed": failed} if failed else {}))
        return not failed


def output_done(mem: Path, out: Path, ckpt: str, since: float | None = None) -> bool:
    """peakrun.py で回した調べが終わっているか：mem.json が done、同じチェックポイント、出力が JSON として読める。
    since を渡すと、それより前に書かれた mem.json は認めない（回し直しが落ちて、前の結果が残っているとき）"""
    try:
        if since is not None and mem.stat().st_mtime < since:
            return False
        m = json.loads(mem.read_text(encoding="utf-8"))
        json.loads(out.read_text(encoding="utf-8"))
        args = m["args"]
        return m["status"] == "done" and Path(args[args.index("--ckpt") + 1]).parts[-3:] == Path(ckpt).parts[-3:]
    except (OSError, ValueError, KeyError, TypeError):
        return False
