"""1 局に 2 人以上が和了する割合（RECHECK_CORRECT_PLAN §5 の和了する人の答え、W1〜W3 を決める前の数え。牌譜を読むだけ、GPU なし）。

  python -m mjrl.count_winners runs/fever1/samples stream_fever2 runs/new3/samples ...

置き場の下の *.mjlog.jsonl を読み、局（game_id, kyoku_idx）ごとに hora の actor を時の順（event_idx）に並べて数える：
- 和了のある局、2 人以上（別の席）が和了した局、2 回以上の和了（同じ席の続く和了を含む）の局
- 今の答え（和了した席の番号の小さい人）と W1（時の順の 1 人目）が違う局
- W3（局の点の動き〔kyoku_end の scores − kyoku_start の scores〕が一番大きい席）が W1 と違う局
"""
from __future__ import annotations

import json
import sys
from collections import defaultdict
from pathlib import Path


def count(paths: list[Path]) -> dict:
    K: dict = defaultdict(lambda: {"hora": [], "start": None, "end": None})
    for p in paths:
        for line in open(p, encoding="utf-8"):
            if '"hora"' not in line and '"kyoku_start"' not in line and '"kyoku_end"' not in line:
                continue
            e = json.loads(line)
            k = (e["game_id"], e["kyoku_idx"])
            if e["type"] == "hora":
                K[k]["hora"].append((e["event_idx"], e["actor"]))
            elif e["type"] == "kyoku_start":
                K[k]["start"] = e["scores"]
            elif e["type"] == "kyoku_end":
                K[k]["end"] = e["scores"]
    win = multi_seat = multi_hora = now_ne_w1 = w3_ne_w1 = 0
    for v in K.values():
        h = sorted(v["hora"])
        if not h:
            continue
        win += 1
        seats = [a for _, a in h]
        multi_seat += len(set(seats)) >= 2
        multi_hora += len(h) >= 2
        w1 = seats[0]
        now_ne_w1 += min(seats) != w1
        if v["start"] is not None and v["end"] is not None:
            d = [b - a for a, b in zip(v["start"], v["end"])]
            w3_ne_w1 += max(range(len(d)), key=lambda s: d[s]) != w1
    return {"files": len(paths), "kyoku": len(K), "kyoku_with_hora": win, "two_or_more_seats": multi_seat, "two_or_more_hora": multi_hora,
            "now_ne_w1": now_ne_w1, "w3_ne_w1": w3_ne_w1}


def main(argv: list[str] | None = None) -> None:
    for name in argv if argv is not None else sys.argv[1:]:
        r = count(sorted(Path(name).rglob("*.mjlog.jsonl")))
        print(json.dumps({"src": name, **r, "rate_two_seats_per_kyoku": round(r["two_or_more_seats"] / max(r["kyoku"], 1), 4)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
