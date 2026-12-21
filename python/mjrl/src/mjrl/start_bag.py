"""新③ の始まりの状態の袋（CURRICULUM_V2 §3・§14・§17.4、CURRICULUM_V2_S11_MATERIALS 1(a) の推奨。オーナー 2026-12-21）。

- 生データ：`runs/start_states_oldrule/rows.jsonl.gz`（旧ルールの自己対戦の半荘の局の始まり。天鳳のデータは使わない）のうち、その局（新③ は南 3 局）の行。
  持ち点は直した点（`scores − honba_surplus`：新しいルールの本場だったらの点）。mj-py の `TableState::check` に通らない行は捨てる
- 広い分布 W1：Dirichlet(1,1,1) で 105,000 − 供託 × 1,000 を 100 点単位に分ける（点の三角形の上で一様）。本場は 0 本場 50%・1 本場 25%・…（幾何、6 まで）、
  供託は 0/1/2 本を 75/18/7%。袋の中の割合を `w1_frac`（新③ は 30%）にする（mj-py は袋から一様に引くので、袋の中の割合がそのまま引く割合）
- 袋の 1 行は mj-py の `start_bag` の dict（`scores`・`bakaze`〔0 東 1 南 2 西〕・`kyoku`〔1 始まり〕・`honba`・`kyotaku`・`oya`）に、出どころの `src`（raw／w1）と
  生データの行の印（`game_id`・`kyoku_idx`）を足したもの。mj-py に渡す時は `as_env_bag` で 6 つの鍵だけにする
- 作り方は種で決まる（同じ種・同じ生データなら同じ袋）。ファイル（jsonl.gz）の頭の行に作り方と数を書く

uv run python -m mjrl.start_bag --rows runs/start_states_oldrule/rows.jsonl.gz --out runs/bags/new3_s3.jsonl.gz --bakaze S --kyoku 3 --w1-frac 0.3 --seed 3
"""

from __future__ import annotations

import argparse
import gzip
import json
from pathlib import Path

import numpy as np

BAKAZE = {"E": 0, "S": 1, "W": 2, "N": 3}
KEYS = ("scores", "bakaze", "kyoku", "honba", "kyotaku", "oya")
TOTAL = 105_000
STICK = 1_000
HONBA_MAX = 6
KYOTAKU_P = (0.75, 0.18, 0.07)


def env_state(d: dict) -> dict:
    return {k: d[k] for k in KEYS}


def as_env_bag(rows: list[dict]) -> list[dict]:
    return [env_state(r) for r in rows]


def check_ok(states: list[dict], rules: str = "tenhou-sanma", overrides: str = "") -> list[bool]:
    """mj-py の `start_bag` が受け取るか（`TableState::check`）を 1 つずつ。受け取らない状態は ValueError の中身で分かる"""
    import mj_py

    out = []
    for s in states:
        try:
            mj_py.VecEnv(rules=rules, num_tables=1, seed=0, threads=1, overrides=overrides, start_bag=[env_state(s)])
            out.append(True)
        except ValueError:
            out.append(False)
    return out


def raw_rows(path: Path, bakaze: str, kyoku: int) -> list[dict]:
    out = []
    with gzip.open(path, "rt", encoding="utf-8") as f:
        for line in f:
            r = json.loads(line)
            if r["bakaze"] != bakaze or int(r["kyoku"]) != kyoku:
                continue
            if int(r.get("chiicha", 0)) != 0:
                raise ValueError(f"{r['game_id']} kyoku_idx {r['kyoku_idx']}: chiicha {r['chiicha']} (mj-py starts with seat 0 as chiicha)")
            sc = [int(a) - int(b) for a, b in zip(r["scores"], r["honba_surplus"])]
            out.append({"scores": sc, "bakaze": BAKAZE[bakaze], "kyoku": kyoku, "honba": int(r["honba"]), "kyotaku": int(r["kyotaku"]),
                        "oya": int(r["oya"]), "src": "raw", "game_id": r["game_id"], "kyoku_idx": int(r["kyoku_idx"])})
    return out


def w1_rows(n: int, bakaze: int, kyoku: int, oya: int, rng: np.random.Generator) -> list[dict]:
    hp = np.array([0.5 ** (h + 1) for h in range(HONBA_MAX + 1)])
    hp /= hp.sum()
    out = []
    for i in range(n):
        kt = int(rng.choice(3, p=KYOTAKU_P))
        units = (TOTAL - kt * STICK) // 100
        # 点の三角形の上で一様：0..units の 2 つの切れ目（重複を許す）で 3 つに分ける ＝ 100 点単位の Dirichlet(1,1,1)
        a, b = sorted(int(x) for x in rng.integers(0, units + 1, size=2))
        sc = [a * 100, (b - a) * 100, (units - b) * 100]
        out.append({"scores": sc, "bakaze": bakaze, "kyoku": kyoku, "honba": int(rng.choice(HONBA_MAX + 1, p=hp)), "kyotaku": kt, "oya": oya,
                    "src": "w1", "w1_index": i})
    return out


def build(rows_path: Path, bakaze: str, kyoku: int, w1_frac: float, seed: int, rules: str = "tenhou-sanma", overrides: str = "") -> tuple[dict, list[dict]]:
    raw = raw_rows(rows_path, bakaze, kyoku)
    ok = check_ok(raw, rules, overrides)
    kept = [r for r, k in zip(raw, ok) if k]
    oyas = {r["oya"] for r in raw}
    if len(oyas) != 1:
        raise ValueError(f"{bakaze}{kyoku}: oya is not unique in the raw rows: {sorted(oyas)}")
    oya = oyas.pop()
    n_w1 = round(len(kept) * w1_frac / (1 - w1_frac)) if w1_frac > 0 else 0
    rng = np.random.default_rng(seed)
    w1 = []
    while len(w1) < n_w1:
        cand = w1_rows(n_w1 - len(w1), BAKAZE[bakaze], kyoku, oya, rng)
        w1 += [c for c, k in zip(cand, check_ok(cand, rules, overrides)) if k]
    for i, r in enumerate(w1):
        r["w1_index"] = i
    rows = kept + w1
    head = {"kind": "start_bag", "rows_path": str(rows_path), "bakaze": bakaze, "kyoku": kyoku, "w1_frac": w1_frac, "seed": seed, "rules": rules,
            "overrides": overrides, "scores": "scores - honba_surplus", "raw_rows": len(raw), "raw_rejected": len(raw) - len(kept),
            "raw_kept": len(kept), "w1": len(w1), "total": len(rows)}
    return head, rows


def write(path: Path, head: dict, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    with gzip.open(tmp, "wt", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps(head, ensure_ascii=False) + "\n")
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    tmp.replace(path)


def load(path: str | Path) -> tuple[dict, list[dict]]:
    """袋のファイルを読む（頭の行と、袋の行）。行の数が頭の total と合わなければ落ちる"""
    with gzip.open(path, "rt", encoding="utf-8") as f:
        head = json.loads(f.readline())
        rows = [json.loads(x) for x in f if x.strip()]
    if head.get("kind") != "start_bag" or len(rows) != head["total"]:
        raise ValueError(f"{path}: not a start bag or {len(rows)} rows != total {head.get('total')}")
    return head, rows


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rows", required=True, type=Path)
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--bakaze", default="S")
    ap.add_argument("--kyoku", type=int, default=3)
    ap.add_argument("--w1-frac", type=float, default=0.3)
    ap.add_argument("--seed", type=int, required=True)
    ap.add_argument("--rules", default="tenhou-sanma")
    a = ap.parse_args()
    head, rows = build(a.rows, a.bakaze, a.kyoku, a.w1_frac, a.seed, a.rules, "")
    write(a.out, head, rows)
    print(json.dumps(head, ensure_ascii=False))


if __name__ == "__main__":
    main()
