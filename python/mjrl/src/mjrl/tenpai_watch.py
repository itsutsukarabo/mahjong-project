"""立直していない相手の聴牌の較正の見張り（オーナーの判断 2026-12-11。s3b・s3c で使った runs/s3_probe/tenpai_watch.py を、実験を引数で選べるようにしたもの）。
予測の見張り（mjrl.predict_monitor）の行を読むだけ。sample の tenpai_ece_no_riichi が 3 回続けて前の評価より大きくなったら、知らせて終わる。
見張る実験の学習が全部終われば（watchdog.jsonl の watchdog_end）終わる。学習は止めない

  python -m mjrl.tenpai_watch --run runs/s3d1
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

from .stats import read_jsonl

KEY = "tenpai_ece_no_riichi"


def series(run: Path) -> list[tuple[int, float]]:
    p = run / "predict_monitor.jsonl"
    rows = read_jsonl(p) if p.exists() else []
    return sorted((int(r["update"]), float(r["metrics"]["sample"]["splits"]["all"][KEY])) for r in rows if r.get("update") != "baseline")


def rising(s: list[tuple[int, float]], times: int = 3) -> list[tuple[int, float]] | None:
    """値が times 回続けて大きくなった所（times + 1 個の評価）。なければ None"""
    for i in range(times, len(s)):
        w = s[i - times : i + 1]
        if all(a[1] < b[1] for a, b in zip(w, w[1:])):
            return w
    return None


def ended(run: Path) -> bool:
    """見張り役（mjrl.watchdog）が終わったか：最後の watchdog_start の後に watchdog_end がある。終わった実験を延ばすと（§11.2、2026-12-16）、
    前の終わりの記録が残ったまま続きが始まるので、記録があるだけでは終わりとしない"""
    p = run / "watchdog.jsonl"
    ev = [r.get("event") for r in read_jsonl(p)] if p.exists() else []
    return next((e == "watchdog_end" for e in reversed(ev) if e in ("watchdog_start", "watchdog_end")), False)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", type=Path, action="append", required=True)
    ap.add_argument("--poll", type=float, default=600.0)
    a = ap.parse_args()
    while True:
        over = all(ended(r) for r in a.run)  # 先に見る：終わった後に書かれた行も、下で 1 回は見る
        for r in a.run:
            w = rising(series(r))
            if w:
                print(json.dumps({"run": str(r), "rising": w}), flush=True)
                return
        if over:
            print(json.dumps({"done": True, **{str(r): series(r) for r in a.run}}), flush=True)
            return
        time.sleep(a.poll)


if __name__ == "__main__":
    main()
