"""mj_py.hora_deltas（懸念 1 の Q1 の P1、オーナー 2026-12-12）が、エンジンの局の終わりの点数の移動（牌譜の hora.deltas）と一致するテスト（D-145）。
翻・符・役満・本場・供託・ツモ・ロン・親・子の組み合わせを、自己対戦の牌譜の和了 1 人の局で確かめる"""

from __future__ import annotations

import json

import mj_py
import numpy as np
import pytest

OV = "[table]\nlength = 'hanchan'"


def hora_kyoku(games: int, seed: int):
    """和了 1 人・包なしの局の (局の始まり〔kyotaku は和了の時点の本数〕, 和了のイベント)"""
    # 2 席は RuleBot（和了が起きるように）
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=16, seed=seed, overrides=OV, record_logs=True,
                       schedule=[(g, mj_py.game_seed(seed, g), [s != 0 for s in range(3)]) for g in range(games)])
    rng = np.random.default_rng(seed)
    out = []
    b = env.observe()
    while not env.is_done:
        for f in b["finished"]:
            if f.get("branch") is not None or not f.get("log_jsonl"):
                continue
            start, horas = None, []
            for line in f["log_jsonl"].splitlines():
                e = json.loads(line)
                if e["type"] == "kyoku_start":
                    start, horas = dict(e), []
                elif e["type"] == "reach_accepted":
                    start["kyotaku"] = e["kyotaku"]  # 和了の時点の供託（局の中の立直の分を含む）
                elif e["type"] == "hora":
                    horas.append(e)
                elif e["type"] == "kyoku_end" and len(horas) == 1 and horas[0].get("pao") is None:
                    out.append((start, horas[0]))
        n = len(b["decision_id"])
        acts = np.array([int(rng.choice(np.nonzero(b["mask"][i])[0])) for i in range(n)], np.int64)
        b = env.step(b["decision_id"], acts)
    return out


@pytest.fixture(scope="module")
def kyoku():
    return hora_kyoku(60, 11)


def test_hora_deltas_matches_engine_kyoku_ends(kyoku):
    seen = {"tsumo": 0, "ron": 0, "oya": 0, "honba": 0, "kyotaku": 0, "limits": set(), "fu": set()}
    for ks, h in kyoku:
        start = {"oya": ks["oya"], "honba": ks["honba"], "kyotaku": ks["kyotaku"]}
        w, t = h["actor"], h["target"]
        loser = None if t == w else t
        got = mj_py.hora_deltas("tenhou-sanma", OV, start, w, loser, h["han"], h["fu"], h["yakuman"])
        assert got["deltas"] == h["deltas"], (ks["kyoku_idx"] if "kyoku_idx" in ks else None, h, got)
        assert got["points"] == h["points"]
        assert got["limit"] == h["limit"]
        seen["tsumo" if loser is None else "ron"] += 1
        seen["oya"] += int(w == ks["oya"])
        seen["honba"] += int(ks["honba"] > 0)
        seen["kyotaku"] += int(ks["kyotaku"] > 0)
        seen["limits"].add(h["limit"])
        if h["limit"] == "none":
            seen["fu"].add(h["fu"])
    assert seen["tsumo"] >= 20 and seen["ron"] >= 20 and seen["oya"] >= 10, seen
    assert seen["honba"] >= 10 and seen["kyotaku"] >= 10, seen
    assert {"none", "mangan", "haneman", "baiman"} <= seen["limits"], seen
    assert len(seen["fu"]) >= 4, seen


def test_hora_deltas_grid_is_consistent():
    """翻・符の並び：手の値は翻・符について減らない。供託は和了者だけが受け取る。点数の移動の合計は供託の分"""
    start = {"oya": 0, "honba": 2, "kyotaku": 3}
    for w, loser in [(0, None), (1, None), (1, 0), (2, 1)]:
        prev = -1
        for han in range(1, 14):
            for fu in (30, 40, 50, 60, 70):
                g = mj_py.hora_deltas("tenhou-sanma", OV, start, w, loser, han, fu)
                assert sum(g["deltas"]) == 3 * 1000
                if fu == 30:
                    assert g["points"] >= prev
                    prev = g["points"]
    y = mj_py.hora_deltas("tenhou-sanma", OV, start, 1, 0, 0, 0, 1)
    assert y["limit"] == "yakuman" and y["points"] == 32000
    with pytest.raises(ValueError):
        mj_py.hora_deltas("tenhou-sanma", OV, start, 1, 1, 1, 30)


def test_noten_deltas_matches_engine_exhaustive_draws():
    """mj_py.noten_deltas（Q1 の数え直し、オーナー 2026-12-12 の 4）が、自己対戦の荒牌流局の ryukyoku.deltas と一致する（聴牌の人数 0〜3 のうち出たもの）"""
    seed, games = 5, 40
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=16, seed=seed, overrides=OV, record_logs=True,
                       schedule=[(g, mj_py.game_seed(seed, g), [s != 0 for s in range(3)]) for g in range(games)])
    rng = np.random.default_rng(seed)
    seen = set()
    b = env.observe()
    while not env.is_done:
        for f in b["finished"]:
            if f.get("branch") is not None or not f.get("log_jsonl"):
                continue
            for line in f["log_jsonl"].splitlines():
                e = json.loads(line)
                if e["type"] == "ryukyoku" and e["reason"] == "exhaustive":
                    assert mj_py.noten_deltas("tenhou-sanma", OV, e["tenpai"]) == e["deltas"], e
                    seen.add(sum(e["tenpai"]))
        n = len(b["decision_id"])
        acts = np.array([int(rng.choice(np.nonzero(b["mask"][i])[0])) for i in range(n)], np.int64)
        b = env.step(b["decision_id"], acts)
    assert {1, 2} <= seen, seen
    assert mj_py.noten_deltas("tenhou-sanma", OV, [True, False, False]) == [2000, -1000, -1000]
    assert mj_py.noten_deltas("tenhou-sanma", OV, [False, False, False]) == [0, 0, 0]
    with pytest.raises(ValueError):
        mj_py.noten_deltas("tenhou-sanma", OV, [True, False])


@pytest.mark.parametrize("rules,ron,tsumo_each", [
    ("tenhou-sanma", 200, 100), ("mjsoul-sanma", 200, 100),  # 直した値（SANMA_RULES_FIX_PLAN §1 の 1・2、オーナー 2026-12-18）
    ("tenhou-sanma-v1", 1000, 500), ("mjsoul-sanma-v1", 300, 100),  # 凍結の名前（直す前の値、§2）
])
def test_honba_amounts_by_rule_name(rules, ron, tsumo_each):
    """本場 1 本の額：ロンは放銃者が ron 点、ツモは和了者以外の 1 人ずつ tsumo_each 点を余分に払う。
    本場 3 本で直した値は 600 点（OBS_COVERAGE §4）、凍結の天鳳三麻は 3,000 点"""
    for honba in (1, 3):
        for w, loser in [(0, None), (1, None), (1, 0), (2, 1)]:
            base = mj_py.hora_deltas(rules, OV, {"oya": 0, "honba": 0, "kyotaku": 0}, w, loser, 3, 30)["deltas"]
            got = mj_py.hora_deltas(rules, OV, {"oya": 0, "honba": honba, "kyotaku": 0}, w, loser, 3, 30)["deltas"]
            extra = [g - b for g, b in zip(got, base)]
            if loser is None:
                want = [honba * tsumo_each * 2 if s == w else -honba * tsumo_each for s in range(3)]
            else:
                want = [honba * ron if s == w else -honba * ron if s == loser else 0 for s in range(3)]
            assert extra == want, (rules, honba, w, loser, extra)
