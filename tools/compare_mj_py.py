"""新旧の mj-py の配列が 1 ビットも変わらないことの突き合わせ（FEVER_RULES_PLAN §21.4。D-147）。

    .venv/Scripts/python.exe tools/compare_mj_py.py <古い mj_py の置き場> <新しい mj_py の置き場> [--rows 44800]

置き場は `import mj_py` できるフォルダ（`tools/check.sh` が作る `target/check-mj-py` と同じ形。学習の .venv は使わない）。
2 つを別々のプロセスで読み、同じ種・同じ行動で同じ数の行を作り、`VecEnv` の返す全部の配列（形・型・中身）と、終わった局・対局の記録を比べる。
天鳳三麻・雀魂三麻の半荘で、`obs_x` が False と True の 4 通り。行動はマスクと判断の番号だけから決めるので、観測の値が変わっても対局は同じに進む。

- 新しい方にだけある配列は知らせるだけ（足すのはよい）。古い方にある配列がなくなる・変わると、非ゼロで終わる
- 配列の名前ごとの指紋は `--json` でファイルに残せる
"""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path

RULES = ("tenhou-sanma", "mjsoul-sanma")


def child(where: str, rules: str, obs_x: bool, rows: int) -> None:
    sys.path.insert(0, where)
    import mj_py
    import numpy as np

    used = Path(mj_py.__file__).resolve()
    if Path(where).resolve() not in used.parents:
        sys.exit(f"mj_py を {where} から読めていません：{used}")
    env = mj_py.VecEnv(rules=rules, num_tables=64, seed=20261217, threads=2, obs_x=obs_x, overrides="[table]\nlength = 'hanchan'")
    digests: dict[str, hashlib._Hash] = {}
    info: dict[str, str] = {}
    n = 0
    b = env.observe()
    while n < rows:
        count = len(b["decision_id"])
        for k, v in b.items():
            h = digests.setdefault(k, hashlib.sha256())
            if isinstance(v, np.ndarray):
                info[k] = f"{v.dtype} {list(v.shape[1:])}"
                h.update(f"{v.dtype}{v.shape}".encode())
                h.update(np.ascontiguousarray(v).tobytes())
            else:
                info[k] = type(v).__name__
                h.update(plain(v).encode())
        n += count
        # 行ごとに、合法手のうち（判断の番号 × 大きな素数）番目
        acts = []
        for d, m in zip(b["decision_id"], b["mask"]):
            legal = np.nonzero(m)[0]
            acts.append(int(legal[(int(d) * 2654435761 >> 7) % len(legal)]))
        b = env.step(b["decision_id"], np.array(acts, dtype=np.int64))
    print(json.dumps({"rows": n, "arrays": {k: [info[k], h.hexdigest()[:16]] for k, h in digests.items()}}))


def plain(v: object) -> str:
    """辞書・配列の入った記録を、並びの決まった文字にする"""
    import numpy as np

    if isinstance(v, np.ndarray):
        return f"{v.dtype}{v.shape}{v.tobytes().hex()}"
    if isinstance(v, dict):
        return "{" + ",".join(f"{k}:{plain(v[k])}" for k in sorted(v, key=str)) + "}"
    if isinstance(v, (list, tuple)):
        return "[" + ",".join(plain(x) for x in v) + "]"
    return repr(v)


def run(where: str, rules: str, obs_x: bool, rows: int) -> dict:
    p = subprocess.run(
        [sys.executable, "-X", "utf8", __file__, where, where, "--child", rules, "--rows", str(rows)] + (["--obs-x"] if obs_x else []),
        capture_output=True, text=True, encoding="utf8",
    )
    if p.returncode:
        sys.exit(f"{where}（{rules}）が止まりました：\n{p.stdout}{p.stderr}")
    return json.loads(p.stdout.splitlines()[-1])


def main() -> None:
    sys.stdout.reconfigure(encoding="utf8")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("old")
    ap.add_argument("new")
    ap.add_argument("--rows", type=int, default=44800)
    ap.add_argument("--json", help="指紋を書くファイル")
    ap.add_argument("--child", help=argparse.SUPPRESS)
    ap.add_argument("--obs-x", action="store_true", help=argparse.SUPPRESS)
    a = ap.parse_args()
    if a.child:
        child(a.old, a.child, a.obs_x, a.rows)
        return
    bad, out = 0, {}
    for rules in RULES:
        for obs_x in (False, True):
            o, n = (run(w, rules, obs_x, a.rows) for w in (a.old, a.new))
            name = f"{rules} obs_x={obs_x}"
            out[name] = {"old": o, "new": n}
            diff = [k for k, v in o["arrays"].items() if n["arrays"].get(k) != v]
            added = sorted(set(n["arrays"]) - set(o["arrays"]))
            same = len(o["arrays"]) - len(diff)
            print(f"{name}：{o['rows']} 行、同じ {same}・違う {len(diff)}" + (f"・足した {added}" if added else ""))
            if o["rows"] != n["rows"]:
                print(f"  行の数が違います：{o['rows']} と {n['rows']}")
                bad += 1
            for k in diff:
                print(f"  違う：{k}  {o['arrays'][k]} → {n['arrays'].get(k)}")
            bad += len(diff)
    if a.json:
        Path(a.json).write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf8", newline="\n")
    print("全部同じ" if not bad else f"違いが {bad} 個あります")
    sys.exit(bool(bad))


if __name__ == "__main__":
    main()
