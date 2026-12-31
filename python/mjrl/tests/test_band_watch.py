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


def test_floor_band_is_made_from_its_window_and_used_after_it(tmp_path, monkeypatch):
    """Q-学習-3 の答え a（オーナー 2026-12-31）：下限の段の帯を、その段の始めの窓（band_floor_make）の最小の 1/2 〜 最大の 2 倍で作り、
    窓の中は見ず、窓の後の見張りはその帯で見る（kl_band・clip_band は使わない）。窓より前は今の帯"""
    import json

    from mjrl import train as T
    from mjrl.ppo import policy_update_index
    from mjrl.stats import read_jsonl

    monkeypatch.setattr(T, "BAND_WATCH_EVERY", 1)
    cfg = cfg_v2(total_updates=10, kl_band=[0.0, 1e9], band_from=0, band_to=0)
    cfg.samples.every = 0
    cfg.ppo.band_floor_make = [2, 3]
    run = tmp_path / "run"
    T.Trainer(cfg, run).train(max_updates=6, log_every=0)
    stats = read_jsonl(run / "stats.jsonl")
    pus = {int(r["update"]): policy_update_index(cfg, int(r["update"]) - 1) for r in stats}
    ev = read_jsonl(run / "events.jsonl")
    made = [e for e in ev if e["event"] == "band_floor_made"]
    assert len(made) == 1
    fb = json.loads((run / "band_floor.json").read_text(encoding="utf-8"))
    win = [float(r["train"]["approx_kl"]) for r in stats if 2 <= pus[int(r["update"])] <= 3 and r["train"].get("phase") != "value_only"]
    assert fb["window"] == [2, 3] and fb["rows"] == len(win) == 2
    assert fb["kl_band"] == [float(f"{min(win) / 2:.4g}"), float(f"{max(win) * 2:.4g}")]
    w = [e for e in ev if e["event"] == "band_watch"]
    # 方策の更新 1 は今の帯、2・3 は窓の中で見ない、4 と 5 は下限の段の帯
    assert [e["policy_update"] for e in w] == [p for p in sorted(set(pus.values())) if p >= 1 and not 2 <= p <= 3]
    for e in w:
        if e["policy_update"] > 3:
            assert e["band_stage"] == "floor" and e["result"]["approx_kl"]["band"] == fb["kl_band"]
        else:
            assert e["band_stage"] == "main" and e["result"]["approx_kl"]["band"] == [0.0, 1e9]
