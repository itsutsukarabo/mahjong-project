"""新しい ② の評価のプロセス（オーナー 2026-12-29 04:40）：
- 評価のスレッドの数（eval.torch_threads・eval.env_threads）を変えても、柱 1・柱 2 の数（判定に使う値と牌山ごとの値）が同じ
- スレッドの鍵は eval.priority = "idle" の時だけ使える
- 学習が、最後に終わった柱 2 の点より eval.wait_lag_updates 以上先なら待ち、評価が追いついたら進む。既定（0）は待たない。
  待つ間は EVAL_WAIT に見回りの時刻を書き（watchdog が止まったと読まない）、STOP で止まれる
"""

from __future__ import annotations

import json
import os
import shutil
import threading
import time

import numpy as np
import pytest
import torch

from mjrl import watchdog
from mjrl.evaluate import Evaluator, apply_eval_threads
from mjrl.stats import read_jsonl
from test_pillars import _cfg

DROP = {"time", "seconds", "at"}


def _rows(path):
    return [{k: v for k, v in r.items() if k not in DROP} for r in read_jsonl(path)]


def _set_eval(run, **kv):
    p = run / "config.json"
    d = json.loads(p.read_text(encoding="utf-8"))
    d["eval"].update(kv)
    d["device"] = "cpu"
    p.write_text(json.dumps(d), encoding="utf-8")


@pytest.fixture
def keep_threads():
    n = torch.get_num_threads()
    env = {k: os.environ.get(k) for k in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "RAYON_NUM_THREADS")}
    yield
    torch.set_num_threads(n)
    for k, v in env.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v


def test_pillar_numbers_do_not_depend_on_the_eval_threads(tmp_path, keep_threads):
    from test_mjrl import run_updates

    cfg, run = _cfg(tmp_path)
    cfg.device = "cpu"
    run_updates(run, cfg, 4)
    run2 = tmp_path / "r2"
    shutil.copytree(run, run2)
    out = {}
    for r, (tn, en) in ((run, (1, 1)), (run2, (3, 4))):
        _set_eval(r, torch_threads=tn, env_threads=en, priority="idle")
        ev = Evaluator(r)
        assert torch.get_num_threads() == tn and ev.cfg.env.threads == en and ev.threads["rayon"] == en
        for p in ev.pending():
            ev.evaluate(p)
        out[r] = (_rows(r / "pillar1.jsonl"), _rows(r / "pillar2.jsonl"))
        assert [x["update"] for x in out[r][0]] == [4] and [x["update"] for x in out[r][1]] == [4]
    assert out[run] == out[run2]
    for name in ("p1_u0000004.npz", "p2_u0000004.npz"):
        a, b = np.load(run / "pillars" / name), np.load(run2 / "pillars" / name)
        assert sorted(a.files) == sorted(b.files)
        for k in a.files:
            assert np.array_equal(a[k], b[k]), (name, k)


def test_eval_threads_need_the_idle_priority(tmp_path, keep_threads):
    cfg, _ = _cfg(tmp_path)
    assert apply_eval_threads(cfg) is None  # 既定：何もしない
    cfg.eval.torch_threads, cfg.eval.env_threads = 2, 4
    with pytest.raises(ValueError, match="idle"):
        apply_eval_threads(cfg)
    cfg.eval.env_threads = 0
    cfg.eval.priority = "idle"
    with pytest.raises(ValueError, match="両方"):
        apply_eval_threads(cfg)
    cfg.eval.env_threads = 4
    ct = apply_eval_threads(cfg)
    assert (ct["torch"], ct["rayon"], cfg.env.threads) == (2, 4, 4)
    cfg.eval.priority = "high"
    with pytest.raises(ValueError, match="priority"):
        apply_eval_threads(cfg)


def _trainer(tmp_path, lag):
    from mjrl.train import Trainer

    cfg, run = _cfg(tmp_path)
    cfg.eval.wait_lag_updates = lag
    tr = Trainer(cfg, run)
    tr.EVAL_WAIT_POLL_S = 0.05
    return tr, run


# 学習が待つ間の上限（テストが止まらないための物。ふだんは数秒で終わる）
TRAIN_LIMIT_S = 300


def _read_beat(path, tries=200):
    """EVAL_WAIT を読む。学習は 0.05 秒ごとに os.replace で置き換えるので、Windows では置き換えの最中に開くと
    PermissionError・FileNotFoundError になることがある（1/1 に手元で 1 回の読みの約 0.4%）。少し待って読み直す"""
    for i in range(tries):
        try:
            with open(path, encoding="utf-8") as f:
                return json.loads(f.read())
        except (OSError, json.JSONDecodeError):
            if i == tries - 1:
                raise
            time.sleep(0.02)


def _when_waiting(run, fn, timeout=600):
    """学習が待ち始めたら（EVAL_WAIT ができたら）fn を呼ぶ（評価のプロセスの代わり）。
    読みで何が起きても fn は呼ぶ（呼ばないと学習が待ち続けて、テストが止まる：2027-01-01 15:31 の push の検査）。起きたことは seen["error"]"""
    seen = {}

    def go():
        try:
            t0 = time.time()
            while not (run / "EVAL_WAIT").exists():
                if time.time() - t0 > timeout:
                    seen["error"] = "EVAL_WAIT did not appear"
                    return
                time.sleep(0.02)
            time.sleep(0.3)
            seen["beat"] = _read_beat(run / "EVAL_WAIT")
            seen["fresh"] = watchdog.eval_waiting(run, 60.0)
            seen["stats"] = len(read_jsonl(run / "stats.jsonl"))
        except Exception as e:  # noqa: BLE001 — 何が起きても下で fn を呼ぶ
            seen["error"] = repr(e)
        finally:
            fn()

    th = threading.Thread(target=go, daemon=True)
    th.start()
    return th, seen


def test_training_waits_for_pillar2_and_goes_on_when_it_catches_up(tmp_path):
    tr, run = _trainer(tmp_path, 4)

    def p2_done():
        with open(run / "pillar2.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps({"update": 4}) + "\n")

    th, seen = _when_waiting(run, p2_done)
    tr.train(max_updates=6, max_seconds=TRAIN_LIMIT_S, log_every=0)
    th.join(5)
    assert "error" not in seen, seen
    # u4 を終えた所で待ち（4 − 0 ≥ 4）、柱 2 の u4 が終わったら u6 まで進む（6 − 4 ＜ 4）
    assert seen["beat"]["update"] == 4 and seen["beat"]["last_pillar2"] == 0 and seen["fresh"] and seen["stats"] == 4
    st = read_jsonl(run / "stats.jsonl")
    assert [r["update"] for r in st] == [1, 2, 3, 4, 5, 6]
    assert st[4]["eval_wait_s"] > 0.2 and all(r["eval_wait_s"] == 0 for i, r in enumerate(st) if i != 4)
    ev = [r for r in read_jsonl(run / "events.jsonl") if r["event"].startswith("eval_wait")]
    assert [r["event"] for r in ev] == ["eval_wait_start", "eval_wait_end"]
    assert ev[0]["update"] == 4 and ev[0]["lag"] == 4 and ev[1]["last_pillar2"] == 4 and ev[1]["seconds"] > 0.2
    assert not (run / "EVAL_WAIT").exists()


def test_skipped_pillar2_points_count_as_done(tmp_path):
    tr, run = _trainer(tmp_path, 4)
    (run / "pillars").mkdir(exist_ok=True)
    (run / "pillars" / "skipped.jsonl").write_text(json.dumps({"update": 6}) + "\n" + json.dumps({"update": 8}) + "\n", encoding="utf-8")
    (run / "pillar2.jsonl").write_text(json.dumps({"update": 4}) + "\n", encoding="utf-8")
    assert tr.last_pillar2() == 8  # p2_every 4：u6 は柱 2 の点でないので数えない、u8 は数える


def _stop_while_waiting(tmp_path, limit_s=TRAIN_LIMIT_S):
    tr, run = _trainer(tmp_path, 2)
    th, seen = _when_waiting(run, lambda: (run / "STOP").write_text("manual\n", encoding="utf-8"))
    tr.train(max_updates=6, max_seconds=limit_s, log_every=0)
    th.join(5)
    assert "error" not in seen, seen
    assert [r["update"] for r in read_jsonl(run / "stats.jsonl")] == [1, 2]
    ev = read_jsonl(run / "events.jsonl")
    end = [r for r in ev if r["event"] == "eval_wait_end"]
    assert len(end) == 1 and end[0]["stopped"] and ev[-1]["event"] == "stop" and not (run / "EVAL_WAIT").exists()
    assert ev[-1]["by"] == "STOP", ev[-1]  # 時間の上限でなく、STOP で止まった


def test_stop_while_waiting_ends_the_training(tmp_path):
    _stop_while_waiting(tmp_path)


def test_stop_while_waiting_when_the_beat_file_is_busy(tmp_path, monkeypatch):
    """2027-01-01 15:31 の push の検査で止まった形：EVAL_WAIT を開いた時に、置き換えの最中で PermissionError・FileNotFoundError になる。
    前の形はスレッドがそこで死んで STOP を書かず、学習が待ち続けた（上限がないと止まる。ここでは 30 秒の上限で止まって落ちる）"""
    import builtins

    real_open, fails = builtins.open, [PermissionError(13, "Access is denied"), FileNotFoundError(2, "gone"), PermissionError(13, "Access is denied")]

    def busy_open(file, *a, **kw):
        if os.path.basename(str(file)) == "EVAL_WAIT" and fails:
            raise fails.pop(0)
        return real_open(file, *a, **kw)

    monkeypatch.setattr(builtins, "open", busy_open)
    _stop_while_waiting(tmp_path, limit_s=30)
    assert not fails  # 3 回とも当たった


def test_default_does_not_wait(tmp_path):
    tr, run = _trainer(tmp_path, 0)
    tr.train(max_updates=5, log_every=0)
    st = read_jsonl(run / "stats.jsonl")
    assert [r["update"] for r in st] == [1, 2, 3, 4, 5] and all("eval_wait_s" not in r for r in st)
    assert not any(r["event"].startswith("eval_wait") for r in read_jsonl(run / "events.jsonl"))


def test_watchdog_reads_only_a_fresh_eval_wait(tmp_path):
    assert not watchdog.eval_waiting(tmp_path, 60.0)
    p = tmp_path / "EVAL_WAIT"
    p.write_text("{}", encoding="utf-8")
    assert watchdog.eval_waiting(tmp_path, 60.0)
    old = time.time() - 3600
    os.utime(p, (old, old))
    assert not watchdog.eval_waiting(tmp_path, 60.0)  # 落ちた学習の残り：止まりの見張りを止めない


def test_set_idle_priority_lowers_only_its_own_process():
    """別のプロセスの中で呼ぶ（テストのプロセス自身の優先度は変えない）"""
    import subprocess
    import sys

    r = subprocess.run([sys.executable, "-c", "from mjrl.evaluate import set_idle_priority; print(set_idle_priority())"],
                       capture_output=True, text=True, timeout=300)
    assert r.returncode == 0, r.stderr
    assert r.stdout.strip().splitlines()[-1] == ("idle" if os.name == "nt" else "nice19")
