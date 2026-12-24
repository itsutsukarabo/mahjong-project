"""配信の打ち手の重み（オーナー 2026-12-24）：
1. latest は EMA の重みで打つ（評価・採用と同じ重み）。EMA のないチェックポイントは学習中の重み
2. 席が全部同じ snap:<N> なら、着順の予測と meta もその版（ckpt/u<N>.pt）から取り、最新のチェックポイントに読み替えない。作り置きはその版の局だけを渡す"""
import json

import pytest
import torch

from mjrl import stream_gen
from mjrl.stream_gen import Generator, stream_weights
from test_mjrl import run_updates, tiny

mj_py = pytest.importorskip("mj_py")


@pytest.fixture(scope="module")
def run(tmp_path_factory):
    r = tmp_path_factory.mktemp("sg") / "run"
    cfg = tiny(eval__ema_decay=0.9, ckpt__model_snapshots=(2,), ckpt__every=1, samples__every=0)
    run_updates(r, cfg, 3)
    assert (r / "models" / "snap_u0000002.pt").exists() and (r / "ckpt" / "u0000002.pt").exists() and (r / "ckpt" / "u0000003.pt").exists()
    return r


def gen(run, tmp_path, seats):
    n = 3 if "sanma" in json.loads((run / "config.json").read_text(encoding="utf-8"))["env"]["rules"] else 4
    return Generator(run, tmp_path / "out", [seats] * n if isinstance(seats, str) else seats, ["sample"], 1, 10, min_ckpt_age=0.0)


def same(sd_a: dict, sd_b: dict) -> bool:
    return sd_a.keys() == sd_b.keys() and all(torch.equal(sd_a[k].cpu(), sd_b[k].cpu()) for k in sd_a)


def test_latest_streams_the_ema_weights(run, tmp_path):
    g = gen(run, tmp_path, "latest")
    g.refresh_model()
    ck = torch.load(run / "ckpt" / "u0000003.pt", map_location="cpu", weights_only=False)
    m, upd, name = g.latest
    assert (upd, name, g.st.model_weights) == (3, "u0000003.pt", "ema")
    sd = m.state_dict()
    floats = [k for k in sd if sd[k].is_floating_point()]
    assert all(torch.equal(sd[k], ck["ema"][k]) for k in floats)
    # 学習中の重みとは違う（3 更新で EMA は追いついていない）
    assert any(not torch.equal(sd[k], ck["model"][k]) for k in floats)


def test_checkpoint_without_ema_streams_the_training_weights():
    d = {"model": {"w": torch.ones(1)}}
    out, w = stream_weights(d)
    assert w == "model" and out is d
    out, w = stream_weights({"model": {"w": torch.ones(1)}, "ema": {"w": torch.zeros(1)}})
    assert w == "ema" and torch.equal(out["model"]["w"], torch.zeros(1))


def test_snap_seats_pin_the_ranker_and_meta(run, tmp_path, monkeypatch):
    seen = []
    real = stream_gen.load_ranker_from

    def spy(d, cfg, n):
        seen.append(d["update"])
        return real(d, cfg, n)

    monkeypatch.setattr(stream_gen, "load_ranker_from", spy)
    g = gen(run, tmp_path, "snap:2")
    assert g.pin == 2
    g.refresh_model()
    g.refresh_model()  # 2 回目は読み直さない（最新の u3 にも読み替えない）
    m, upd, name = g.latest
    # tiny は ③ の半荘でないので予測は None（読んだ ckpt は u2：spy で確かめる）
    assert (upd, name, g.st.model_weights, g.st.ranker_from, g.ranker) == (2, "snap_u0000002.pt", "ema", None, None)
    assert seen == [2]
    snap = torch.load(run / "models" / "snap_u0000002.pt", map_location="cpu", weights_only=False)
    assert same(m.state_dict(), snap["model"])
    players = g.seat_players()
    assert all(p.label.endswith("@u2") and p.model is m for p in players)
    # 作り置き：その版・そのファイルの局だけを渡す（u3 の latest で作った局は渡さない）
    base = {"run": g.run_name, "served_at": None}
    assert g.classify({**base, "model_update": 2, "model_file": "snap_u0000002.pt"}) == "ready"
    assert g.classify({**base, "model_update": 3, "model_file": "u0000003.pt"}) == "old_model"
    assert g.classify({**base, "model_update": 2, "model_file": "u0000002.pt"}) == "old_model"


def test_snap_meta_written_by_play_one(run, tmp_path):
    g = gen(run, tmp_path, "snap:2")
    meta = g.play_one()
    assert (meta["model_update"], meta["model_file"], meta["model_weights"], meta["ranker_from"]) == (2, "snap_u0000002.pt", "ema", None)
    assert meta["model"].endswith("@u2")


def test_mixed_seats_are_not_pinned(run, tmp_path):
    n = len(gen(run, tmp_path, "latest").seats)
    g = gen(run, tmp_path, ["snap:2"] + ["latest"] * (n - 1))
    assert g.pin is None
    g.refresh_model()
    assert g.latest[1] == 3 and g.st.model_weights == "ema"


def test_ranker_comes_from_the_pinned_checkpoint_for_stage3(tmp_path):
    """③ の半荘の設定なら、着順の予測はその版の ckpt の stage3（ここでは中身を直に作って確かめる）"""
    from mjrl.config import from_dict

    cfg = tiny()
    d = cfg.to_dict()
    d["reward"]["stage"] = "3"
    d["env"]["length"] = "hanchan"
    c3 = from_dict(d)
    assert stream_gen.needs_ranker(c3)
    from mjrl.stage3 import RankNet

    net = RankNet(3, 8)
    p = stream_gen.load_ranker_from({"stage3": {"net": net.state_dict(), "hidden": 8, "last_retrain": 286}}, c3, 3)
    assert p.version_name == "u286"
    assert stream_gen.load_ranker_from({"stage3": {"net": None}}, c3, 3).version_name == "rule"


def test_pinned_ranker_reads_the_pinned_checkpoint_for_stage3(run, tmp_path, monkeypatch):
    """③ の半荘なら、snap:<N> の着順の予測は ckpt/u<N>.pt の stage3 から（最新の u3 からではない）"""
    from mjrl.stage3 import RuleRankPredictor

    monkeypatch.setattr(stream_gen, "needs_ranker", lambda cfg: True)
    got = []
    monkeypatch.setattr(stream_gen, "load_ranker_from", lambda d, cfg, n: got.append(d["update"]) or RuleRankPredictor(n))
    g = gen(run, tmp_path, "snap:2")
    g.refresh_model()
    assert got == [2] and g.st.ranker_from == "u0000002.pt" and g.ranker is not None
    (run / "ckpt" / "u0000002.pt").rename(run / "ckpt" / "u0000002.pt.away")
    try:
        g2 = gen(run, tmp_path / "b", "snap:2")
        with pytest.raises(FileNotFoundError):
            g2.refresh_model()
    finally:
        (run / "ckpt" / "u0000002.pt.away").rename(run / "ckpt" / "u0000002.pt")
