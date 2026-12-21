"""新③ の始まりの状態の袋（mjrl.start_bag、CURRICULUM_V2 §3・§14・§17.4）と、学習の卓（Collector）への渡し方"""

from __future__ import annotations

import gzip
import json

import numpy as np
import pytest

from mjrl import start_bag as sb


def _row(i, bakaze="S", kyoku=3, scores=(40000, 35000, 30000), surplus=(0, 0, 0), honba=0, kyotaku=0, oya=2, chiicha=0):
    return {"game_id": f"g{i}", "kyoku_idx": 7, "bakaze": bakaze, "kyoku": kyoku, "oya": oya, "chiicha": chiicha, "honba": honba, "kyotaku": kyotaku,
            "scores": list(scores), "honba_surplus": list(surplus), "rule_version": "old:honba1000/500", "pseudo": True}


def _write_rows(path, rows):
    with gzip.open(path, "wt", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r) + "\n")


def test_w1_rows_keep_the_total_and_follow_the_honba_and_kyotaku_shares():
    rows = sb.w1_rows(20000, 1, 3, 2, np.random.default_rng(0))
    for r in rows[:2000]:
        assert sum(r["scores"]) == 105000 - 1000 * r["kyotaku"] and all(x >= 0 and x % 100 == 0 for x in r["scores"])
        assert (r["bakaze"], r["kyoku"], r["oya"], r["src"]) == (1, 3, 2, "w1") and 0 <= r["honba"] <= 6
    kt = np.bincount([r["kyotaku"] for r in rows], minlength=3) / len(rows)
    assert np.allclose(kt, sb.KYOTAKU_P, atol=0.01)
    hb = np.bincount([r["honba"] for r in rows], minlength=7) / len(rows)
    assert abs(hb[0] - 0.5 / (1 - 0.5 ** 7)) < 0.01 and abs(hb[1] - 0.25 / (1 - 0.5 ** 7)) < 0.01
    # 点の三角形の上で一様：1 人の持ち点の平均は 3 分の 1、2 位以下の人が 0 点〜の幅いっぱいに出る
    first = np.array([r["scores"][0] for r in rows if r["kyotaku"] == 0])
    assert abs(first.mean() - 35000) < 700 and first.min() < 2000 and first.max() > 100000


def test_build_corrects_scores_drops_unchecked_rows_and_mixes_w1(tmp_path):
    p = tmp_path / "rows.jsonl.gz"
    rows = [_row(i, scores=(40000 + 100 * i, 35000, 30000 - 100 * i), surplus=(300, -300, 0), honba=1) for i in range(14)]
    rows.append(_row(100, scores=(500, 74500, 30000), surplus=(1000, -1000, 0)))  # 直すと 0 点未満 → 捨てる
    rows.append(_row(101, bakaze="S", kyoku=2, oya=1))  # ほかの局は入れない
    rows.append(_row(102, bakaze="E", kyoku=3))
    _write_rows(p, rows)
    head, bag = sb.build(p, "S", 3, 0.3, seed=5)
    raw = [r for r in bag if r["src"] == "raw"]
    assert head["raw_rows"] == 15 and head["raw_rejected"] == 1 and head["raw_kept"] == len(raw) == 14
    assert head["w1"] == 6 and head["total"] == 20  # 14 ÷ 0.7 × 0.3 = 6
    assert raw[0]["scores"] == [39700, 35300, 30000] and raw[0]["honba"] == 1 and (raw[0]["bakaze"], raw[0]["kyoku"], raw[0]["oya"]) == (1, 3, 2)
    assert (raw[0]["game_id"], raw[0]["kyoku_idx"]) == ("g0", 7)
    # 種で決まる。ファイルに書いて読むと同じ
    assert sb.build(p, "S", 3, 0.3, seed=5) == (head, bag)
    out = tmp_path / "bag.jsonl.gz"
    sb.write(out, head, bag)
    assert sb.load(out) == (head, bag)
    assert sb.as_env_bag(bag)[0] == {"scores": [39700, 35300, 30000], "bakaze": 1, "kyoku": 3, "honba": 1, "kyotaku": 0, "oya": 2}
    # 起家が席 0 でない行は断る（mj-py は席 0 を起家として始める）
    _write_rows(p, [_row(0, chiicha=1)])
    with pytest.raises(ValueError, match="chiicha"):
        sb.build(p, "S", 3, 0.3, seed=5)


def test_collector_passes_the_bag_and_refuses_another_rule(tmp_path, monkeypatch):
    import mj_py

    from mjrl import rollout
    from test_mjrl import tiny

    p = tmp_path / "rows.jsonl.gz"
    _write_rows(p, [_row(i, scores=(40000 + 100 * i, 35000, 30000 - 100 * i)) for i in range(7)])
    head, bag = sb.build(p, "S", 3, 0.3, seed=1)
    out = tmp_path / "bag.jsonl.gz"
    sb.write(out, head, bag)
    cfg = tiny(env__rules="tenhou-sanma", env__length="hanchan", env__start_bag=str(out))
    assert rollout.start_bag_of(cfg) == sb.as_env_bag(bag)
    seen = {}
    real = mj_py.VecEnv

    def spy(*a, **k):
        seen.update(k)
        return real(*a, **k)

    monkeypatch.setattr(rollout.mj_py, "VecEnv", spy)
    from mjrl.pool import Pool
    import torch

    rollout.Collector(cfg, Pool(cfg.pool, cfg.seed), torch.device("cpu"))
    assert seen["start_bag"] == sb.as_env_bag(bag)
    with pytest.raises(ValueError, match="built for rules"):
        rollout.start_bag_of(tiny(env__rules="tenhou-sanma", env__length="single", env__start_bag=str(out)))
