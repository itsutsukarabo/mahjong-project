"""RECHECK_CORRECT_PLAN §8.8（オーナー 2026-12-28 の 1b）：確かめの局面の組（mjrl.recheck_probe）の 1 回の推論を infer_chunk 行ずつに分ける。
u25 の重みで枝分かれの卓が増え、1,024 行の推論 1 回が道具のメモリの上限（0.2）に当たったため、分ける行を小さくする。
test_branch_chunk と同じ形：CPU の小さいモデルで、分けない（10⁹）と 2 通りの分け方（64・17、test_branch_chunk と同じ）で、局面・打ち直しの値（各回の局の終わりの報酬と fever_score）・
印（D・R・N・X）・各回の値が 1 ビットも同じ。わざと壊した形（組の境の 1 行の推論を、合法手の中で同じ確率にする）では違いが出る。
CPU では 7 行以下に分けると、行列の掛け算の道筋が変わって確率に 1e-8 ほどの違いが出る（2026-12-28 に測った。17 行から上は同じ）ので、ここでは使わない"""
import numpy as np
import pytest
import torch

mj_py = pytest.importorskip("mj_py")

from pathlib import Path

from mjrl import recheck_probe as rp
from mjrl import riichi_branch as rb
from mjrl.config import load
from mjrl.model import MjModel, dims_of

CONFIGS = Path(__file__).resolve().parents[1] / "configs"
GAMES, SEED, N_STATES, REPS = 300, 781099, 8, 4
UNSPLIT = 10**9


@pytest.fixture(scope="module")
def setup():
    cfg = load(CONFIGS / "r6b_cur_h.toml")
    m = cfg.model
    m.layers, m.d_model, m.heads, m.ff, m.cand_hidden = 1, 32, 2, 64, 16
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    torch.manual_seed(3)
    model = MjModel(cfg.model, dims_of(probe), fresh=True).eval()
    return cfg, model, rb.acts_for(probe), probe.policy_layout


def collect(setup, chunk):
    cfg, model, acts, layout = setup
    return rp.collect_branch(model, cfg, GAMES, SEED, acts, layout, N_STATES, REPS, torch.device("cpu"), 8192, lambda s: None, chunk)


def fingerprint(states, br) -> tuple:
    st = [(s["game"], s["seat"], tuple(s["key"]), s["reach_action"], s["dahai_action"], s["p_riichi"], s["p_dama"]) for s in states]
    res = sorted((k, v["reward"], v["fever_score"]) for k, v in br["results"].items())
    ms = [(m["mark"], m["mark_fever_score"], tuple(m["r"]), tuple(m["d1"]), m["t_s"]) for m in rp.marks(states, br["results"], REPS)]
    return st, res, ms, br["games_finished"], br["games_to_last_state"]


def spy(monkeypatch):
    seen = []
    real = rp.probs

    def f(model, b, dev, chunk=1024):
        seen.append((len(b["decision_id"]), chunk))
        return real(model, b, dev, chunk)

    monkeypatch.setattr(rp, "probs", f)
    return seen


@pytest.fixture(scope="module")
def ref(setup):
    states, br = collect(setup, UNSPLIT)
    return fingerprint(states, br)


def counts_ok(done: int, last: int, games: int = GAMES) -> bool:
    """打った対局の数の 2 つ（recheck_probe.collect_branch の games_finished・games_to_last_state）の、いつも成り立つ関係。
    元の対局は schedule の番号の順に min(256, games) の卓（riichi_branch.make_env）で始まり、終わった卓で次の番号を始めるので、
    最後に局面を取った対局（番号 ＋ 1 ＝ last）は始めた対局（min(games, 卓 ＋ done)）の中にある。その対局はまだ終わっていないことがあるので、
    last ≦ done とは限らない（2026-12-29：ルールの列が 224 → 225 になり、新しく作るモデルの重みが変わって 244 ＞ 239 で落ちた。§8.8 の β の u25 も 33,606 ＞ 33,594）"""
    tables = min(256, games)
    return 0 < last <= min(games, tables + done) and 0 <= done <= games


def test_counts_relation():
    """関係の形：途中の対局から最後の局面を取っても成り立ち、始めていない番号の局面は外れる"""
    assert counts_ok(239, 244) and counts_ok(251, 244)
    assert counts_ok(0, 256) and not counts_ok(0, 257)
    assert not counts_ok(10, 0) and not counts_ok(GAMES + 1, 1) and not counts_ok(10, GAMES + 1)


def test_infer_chunk_does_not_change_results(setup, ref, monkeypatch):
    st, res, ms, done, last = ref
    assert len(st) == N_STATES and len(res) == N_STATES * 2 * REPS
    # 守りたいこと：打った対局の数が、取った局面と食い違わない（数え違いで 0 や上限の外にならない）。分け方で変わらないことは下の got == ref で見る
    assert counts_ok(done, last), (done, last)
    seen = spy(monkeypatch)
    for chunk in (64, 17):
        seen.clear()
        got = fingerprint(*collect(setup, chunk))
        assert {c for _, c in seen} == {chunk}
        assert any(n > chunk for n, _ in seen), "分かれた step がある"
        assert got == ref, chunk


def test_broken_split_is_detected(setup, ref, monkeypatch):
    """組の境の 1 行（2 つ目からの組の先頭）の推論を、合法手の中で同じ確率にすると、局面か打ち直しの値か印が変わる"""
    real = rp.probs
    hit = []

    def broken(model, b, dev, chunk=1024):
        pr = real(model, b, dev, chunk)
        at = np.arange(chunk, len(b["decision_id"]), chunk)
        if len(at):
            mk = np.asarray(b["mask"])[at].astype(np.float32)
            pr[at] = mk / mk.sum(1, keepdims=True)
            hit.append(len(at))
        return pr

    monkeypatch.setattr(rp, "probs", broken)
    got = fingerprint(*collect(setup, 17))
    assert sum(hit) > 0
    assert got != ref
