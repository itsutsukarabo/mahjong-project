"""G4（RECHECK_CORRECT_PLAN §8、オーナー 2026-12-26）：band_to の後も帯を BAND_WATCH_EVERY 更新ごとに確かめ、外れたら知らせるだけ（STOP を置かない）。
target_kl で 1 更新の途中で止めたかを stats の train.kl_early_stop に書く"""
import numpy as np

from test_schedule_v2 import cfg_v2


def test_band_watch_warns_without_stop(tmp_path, monkeypatch):
    from mjrl import train as T
    from mjrl.stats import read_jsonl

    monkeypatch.setattr(T, "BAND_WATCH_EVERY", 1)
    cfg = cfg_v2(total_updates=10, kl_band=[0.0, 1e9], band_from=0, band_to=0)
    cfg.samples.every = 0
    run = tmp_path / "run"
    tr = T.Trainer(cfg, run)
    tr.train(max_updates=1, log_every=0)  # band_to の確かめ（帯の中）
    tr.cfg.ppo.kl_band = [1e8, 1e9]  # この後は帯の外
    tr.train(max_updates=2, log_every=0)
    ev = read_jsonl(run / "events.jsonl")
    assert [e["event"] for e in ev if e["event"] in ("band_check", "band_watch")] == ["band_check", "band_watch", "band_watch"]
    w = [e for e in ev if e["event"] == "band_watch"]
    assert all(e["out_of_band"] == ["approx_kl"] and e["result"]["approx_kl"]["rows"] == 1 for e in w)
    assert all("kl_early_stops" in e for e in w)
    # 知らせるだけ：STOP は置かず、3 更新とも学ぶ
    assert not (run / "STOP").exists()
    assert len(read_jsonl(run / "stats.jsonl")) == 3


def test_kl_early_stop_flag(tmp_path):
    from mjrl.stats import read_jsonl
    from mjrl.train import Trainer

    for tkl in (1e9, 1e-12):
        cfg = cfg_v2(total_updates=10)
        cfg.samples.every = 0
        cfg.ppo.target_kl = tkl
        run = tmp_path / f"run{tkl}"
        Trainer(cfg, run).train(max_updates=2, log_every=0)
        for r in read_jsonl(run / "stats.jsonl"):
            t = r["train"]
            assert t["kl_early_stop"] == (t["epochs_run"] < cfg.ppo.epochs)
            if tkl > 1:
                assert not t["kl_early_stop"]
            elif cfg.ppo.epochs > 1 and t.get("phase") != "value_only" and np.isfinite(t.get("approx_kl", np.nan)):
                assert t["kl_early_stop"]
