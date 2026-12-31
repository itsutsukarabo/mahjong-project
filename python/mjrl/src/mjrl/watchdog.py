"""見張り役（D-064）：学習と評価のプロセスを起動し、異常終了したら最新のチェックポイントから再開する。

uv run python -m mjrl.watchdog --config python/mjrl/configs/s1a.toml --run-dir runs/<name> --hours 9 [--set k=v ...]

- 学習（`mjrl.train`）が 0 以外で終わったら（VRAM 不足の CUDA のエラーなど）、数秒待ってから同じ run-dir で起動し直す
  （学習は最新のチェックポイントから再開する。D-058）。評価（`mjrl.evaluate`）も同じ
- 学習の統計（stats.jsonl）が `--hang-minutes` 分のあいだ増えなければ、止まったものとみなしてプロセスを落として再開する
- `--crash-window-min` 分のうちに `--max-crashes` 回を超えて落ちたら、再開をやめて止まる（`give_up`）
- 学習が 0 で終わったら（時間切れ・STOP）、評価の待ち（eval_queue）がなくなるのを待ってから評価を止める
- 記録：runs/<name>/watchdog.jsonl（起動・終了・再開・理由）、pids.txt（プロセスの番号）
- 2026-12-10：PC 本体の空きメモリが `--min-free-gb` GB を下回ったら、学習を落として再開せずに止まる（`low_memory`、評価は残りを済ませて止める）。
  配信の牌譜を作るサーバーなど、見張り役が起動していないプロセスには触らない
- 2026-12-19（D-138 の調べ）：`--gpu-log-s` 秒ごとに、GPU 全体・学習と評価のプロセスの木の使用量・学習の外（全体 − 学習の側）・ほかの大きい順のプロセスを
  runs/<name>/gpu_procs.jsonl に残す（`mjrl.gpu_procs`。Windows で取れる値・取れない値はそのファイルの説明）。0 なら残さない
- 2026-12-22（CURRICULUM_V2 §17.8、オーナー）：再開の時（run-dir に config.json がある時）は、`--set` の上書きを config.json にも書いてから
  学習と評価を起動する（評価のプロセスは config.json を読むので、学習だけに渡すと評価に届かなかった）。変わった値は watchdog.jsonl の
  `config_set` に、前の config.json は config.json.before_set_<日時> に残す。`stop_at_update` だけは今までどおり学習の `_extend` が書く
  （学習率の下げ方の確かめをそこでするため）
- 2026-12-28（オーナー、6b の 2 本の run で memwatch を起動し忘れた）：集めの GPU の最大（stats の gpu.torch_max_allocated_collect_mb）が
  枠（config.json の gpu.memory_fraction × GPU の全部 vram_total_mb_max）の `--collect-mem-line`（既定 0.90）を越えたら STOP を書く
  （書き出し "watchdog_mem_stopwatch: "、stop_reason_of は stop_rule）。更新ごとの行は runs/<name>/memwatch.jsonl。前の runs/fever1_memwatch.py・
  fever2_memwatch.py と同じ線（0.45 × 16,303 の 90% ＝ 6,603 MiB）で、run ごとに手で起動しなくてよい。PC の空きは前から `--min-free-gb`
- 2026-12-29（オーナー、評価の遅れ）：学習が評価を待っている間（eval.wait_lag_updates。学習が runs/<name>/EVAL_WAIT に見回りの時刻を書く）は
  stats.jsonl が増えないが、EVAL_WAIT が `--hang-minutes` 分より新しい間は止まったとみなさない（eval_waiting）。memwatch は新しい stats の行だけを読むので
  待ちを読み違えない。PC の空きの見張り（`--min-free-gb`）は待つ間も今までどおり
- 止め方：runs/<name>/STOP を置く（学習がチェックポイントを書いて終わり、評価の残りを済ませてから終わる）
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from collections import deque
from pathlib import Path

from .config import apply_sets, from_dict
from .gpu_procs import snapshot as gpu_snapshot
from .hostmem import free_gb

POLL_S = 5.0


def tail(path: Path, n: int = 30) -> list[str]:
    if not path.exists():
        return []
    with open(path, "rb") as f:
        f.seek(0, 2)
        size = f.tell()
        f.seek(max(0, size - 16384))
        lines = f.read().decode("utf-8", "replace").splitlines()
    return lines[-n:]


def reason_of(lines: list[str]) -> str:
    """標準エラーの最後の例外の行（なければ最後の行。見張り役の区切りの行より後に何もなければ、外から落とされたとみなす）"""
    if lines and lines[-1].startswith("===== watchdog start"):
        return "no error output (killed from outside?)"
    for ln in reversed(lines):
        s = ln.strip()
        if s and ("Error" in s or "Exception" in s or s.startswith("RuntimeError") or "error" in s.lower()):
            return s[:500]
    return lines[-1].strip()[:500] if lines else ""


def launch_hidden():
    """tools/launch_hidden.py（止め方を 1 つにするため、同じ関数を使う）。リポジトリの根の tools から読む"""
    import importlib.util

    f = Path(__file__).resolve().parents[4] / "tools" / "launch_hidden.py"
    spec = importlib.util.spec_from_file_location("launch_hidden", f)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def kill_tree(c: "Child") -> None:
    """Windows では uv の仮想環境の python.exe が本物の python.exe を子として起動するので、木ごと落とす。
    SESSION_RULES 8 版 §6（オーナー 2027-01-01）：taskkill /T は使わない（親の PID の番号だけでたどり、使い回された番号のほかのプロセスまで止めうる）。
    止め方は tools/launch_hidden.py --stop と同じ：起動の時に run/watchdog_pids.jsonl に書いた PID と作られた時刻で照合し、作られた時刻が親より後の子だけを
    たどった木を、親から先に 1 つずつ taskkill /F で止める。照合が通らなければ止めない（events.jsonl に kill_refused）"""
    p = c.p
    if p is None or p.poll() is not None:
        return
    if os.name == "nt":
        ok, why = launch_hidden().stop(c.name, c.pids_file)
        c.log.write({"event": "kill_tree", "proc": c.name, "pid": p.pid, "ok": ok, "why": why})
        if not ok:
            return
    else:
        p.kill()
    try:
        p.wait(timeout=30)
    except subprocess.TimeoutExpired:
        pass


class Child:
    def __init__(self, name: str, run: Path, log: "Log"):
        self.name = name
        self.run = run
        self.log = log
        self.p: subprocess.Popen | None = None
        self.started = 0.0
        self.crashes: deque[float] = deque()
        self.restarts = 0
        self.pids_file = run / "watchdog_pids.jsonl"

    def start(self, args: list[str]) -> None:
        out = open(self.run / f"{self.name}.out.log", "ab")
        err = open(self.run / f"{self.name}.err.log", "ab")
        banner = f"\n===== watchdog start {self.name} {time.strftime('%Y-%m-%d %H:%M:%S')} =====\n".encode()
        out.write(banner)
        err.write(banner)
        out.flush()
        err.flush()
        self.err_path = self.run / f"{self.name}.err.log"
        self.p = subprocess.Popen([sys.executable, "-u", *args], stdout=out, stderr=err, cwd=os.getcwd())
        out.close()
        err.close()
        self.started = time.time()
        with open(self.run / "pids.txt", "a", encoding="utf-8") as f:
            f.write(f"{self.name} {self.p.pid} {time.strftime('%Y-%m-%d %H:%M:%S')}\n")
        if os.name == "nt":
            # kill_tree の照合に使う（tools/launch_hidden.py の記録と同じ形）
            rec = {"name": self.name, "pid": self.p.pid, "created": launch_hidden().created_at(self.p.pid), "at": time.strftime("%Y-%m-%d %H:%M:%S")}
            with open(self.pids_file, "a", encoding="utf-8", newline="\n") as f:
                f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        self.log.write({"event": "start", "proc": self.name, "pid": self.p.pid, "args": args})

    def poll(self) -> int | None:
        return None if self.p is None else self.p.poll()


class Log:
    def __init__(self, path: Path):
        self.path = path

    def write(self, row: dict) -> None:
        row = {"time": time.time(), "at": time.strftime("%Y-%m-%d %H:%M:%S"), **row}
        with open(self.path, "a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
        print(json.dumps(row, ensure_ascii=False), flush=True)


def stats_lines(run: Path) -> int:
    p = run / "stats.jsonl"
    if not p.exists():
        return 0
    with open(p, "rb") as f:
        return sum(1 for _ in f)


def _get(d: dict, key: str):
    cur = d
    for p in key.split("."):
        if not isinstance(cur, dict) or p not in cur:
            return None
        cur = cur[p]
    return cur


HOURS_MARGIN = 1.3
HOURS_RECENT = 20


def hours_needed(run: Path, stop_at: int, eval_every: int) -> dict | None:
    """G6（RECHECK_CORRECT_PLAN §8、オーナー 2026-12-26）：止める更新までに要る時間の見込み（時間）。
    残りの更新の数 × 直近 HOURS_RECENT 更新の秒の中央値 × HOURS_MARGIN ＋ 残りの評価の回数 × 評価 1 回の秒の中央値（pillar1・pillar2 の seconds の和）。
    stats.jsonl の行が 2 つより少ない（秒が測れない）か、止める更新がない時は None"""
    import statistics

    sp = run / "stats.jsonl"
    rows = [json.loads(x) for x in sp.read_text(encoding="utf-8").splitlines() if x.strip()] if sp.exists() else []
    if stop_at <= 0 or len(rows) < 2:
        return None
    cur = int(rows[-1]["update"])
    secs = [b["time"] - a["time"] for a, b in zip(rows, rows[1:])][-HOURS_RECENT:]
    med = statistics.median(secs)
    left = max(stop_at - cur, 0)
    ev_s = 0.0
    per: dict[int, float] = {}
    for name in ("pillar1.jsonl", "pillar2.jsonl"):
        f = run / name
        if f.exists():
            for x in f.read_text(encoding="utf-8").splitlines():
                if x.strip():
                    r = json.loads(x)
                    per[int(r["update"])] = per.get(int(r["update"]), 0.0) + float(r.get("seconds", 0.0))
    n_eval = len([u for u in range(cur + 1, stop_at + 1) if eval_every > 0 and u % eval_every == 0])
    if per:
        ev_s = statistics.median(per.values()) * n_eval
    need = (left * med * HOURS_MARGIN + ev_s) / 3600
    return {"update": cur, "stop_at_update": stop_at, "updates_left": left, "median_update_s": round(med, 1), "evals_left": n_eval,
            "eval_s_median": round(statistics.median(per.values()), 1) if per else None, "hours_needed": round(need, 2)}


def check_hours(run: Path, config: str, sets: list[str], hours: float, log: "Log") -> dict | None:
    """G6：手で渡した --hours が見込みより短い時だけ警告する（watchdog.jsonl の hours_short と標準エラー）。勝手に延ばさない"""
    from .config import load

    p = run / "config.json"
    cfg = from_dict(json.loads(p.read_text(encoding="utf-8"))) if p.exists() else load(config)
    if sets:
        cfg = from_dict(apply_sets(cfg.to_dict(), sets))
    est = hours_needed(run, int(cfg.stop_at_update or 0), int(cfg.eval.every or 0))
    if est is None:
        log.write({"event": "hours_check", "result": "unknown (no stats yet or no stop_at_update)", "hours": hours})
        return None
    est["hours"] = hours
    if hours < est["hours_needed"]:
        log.write({"event": "hours_short", **est})
        print(f"*** watchdog: --hours {hours} is shorter than the estimate {est['hours_needed']} h "
              f"({est['updates_left']} updates x {est['median_update_s']} s x {HOURS_MARGIN} + evals); not extended ***", file=sys.stderr, flush=True)
    else:
        log.write({"event": "hours_check", "result": "ok", **est})
    return est


def set_config_json(run: Path, sets: list[str], log: "Log") -> dict:
    """再開の時に、`--set` の上書きを run/config.json に書く（評価のプロセスにも届くように）。変わった値を返す（{key: [前, 後]}）。
    config.json がなければ（新しい実験）何もしない：学習が toml と --set から書く"""
    p = run / "config.json"
    sets = [s for s in sets if s.split("=", 1)[0].strip() != "stop_at_update"]
    if not p.exists() or not sets:
        return {}
    old = json.loads(p.read_text(encoding="utf-8"))
    new = apply_sets(old, sets)
    from_dict(new)  # 知らない名前・型の違いはここで落ちる（起動の前に）
    changed = {}
    for kv in sets:
        k = kv.split("=", 1)[0].strip()
        a, b = _get(old, k), _get(new, k)
        if a != b:
            changed[k] = [a, b]
    if changed:
        bak = run / f"config.json.before_set_{time.strftime('%Y%m%d_%H%M%S')}"
        bak.write_bytes(p.read_bytes())
        tmp = p.with_suffix(".json.tmp")
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            f.write(json.dumps(new, ensure_ascii=False, indent=1))
        tmp.replace(p)
        log.write({"event": "config_set", "changed": changed, "backup": bak.name})
    return changed


def eval_waiting(run: Path, within_s: float, now: float | None = None) -> bool:
    """学習が評価を待っている（runs/<name>/EVAL_WAIT が within_s 秒より新しい）。古い EVAL_WAIT（落ちた学習の残り）は数えない"""
    p = run / "EVAL_WAIT"
    try:
        return (time.time() if now is None else now) - p.stat().st_mtime < within_s
    except OSError:
        return False


def mem_check(run: Path, line: float, told: set) -> tuple[list[dict], dict | None]:
    """集めの GPU の最大の見張り：まだ見ていない更新の行（memwatch.jsonl に書く）と、線を越えた最初の行（なければ None）"""
    cp, sp = run / "config.json", run / "stats.jsonl"
    if line <= 0 or not cp.exists() or not sp.exists():
        return [], None
    frac = float((json.loads(cp.read_text(encoding="utf-8")).get("gpu") or {}).get("memory_fraction") or 0.0)
    if frac <= 0:
        return [], None
    rows, hit = [], None
    for ln in sp.read_text(encoding="utf-8").splitlines():
        try:
            r = json.loads(ln)
        except ValueError:
            continue
        g = r.get("gpu") or {}
        total = float(g.get("vram_total_mb_max") or 0.0)
        if "update" not in r or "torch_max_allocated_collect_mb" not in g or total <= 0 or r["update"] in told:
            continue
        told.add(r["update"])
        lim, mb = frac * total, float(g["torch_max_allocated_collect_mb"])
        d = {"update": int(r["update"]), "collect_max_mib": round(mb, 1), "limit_mib": round(lim, 1), "line_mib": round(line * lim, 1),
             "frac_of_limit": round(mb / lim, 4)}
        rows.append(d)
        if mb > line * lim and hit is None:
            hit = {"rule": "collect_mem_line", "line": line, **d}
    return rows, hit


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--run-dir", required=True)
    ap.add_argument("--hours", type=float, required=True, help="学習の時間の合計（再開をまたいで数える）")
    ap.add_argument("--set", action="append", default=[], help="mjrl.train にそのまま渡す")
    ap.add_argument("--no-eval", action="store_true")
    ap.add_argument("--max-crashes", type=int, default=3)
    ap.add_argument("--crash-window-min", type=float, default=30.0)
    ap.add_argument("--hang-minutes", type=float, default=20.0)
    ap.add_argument("--restart-delay", type=float, default=15.0)
    ap.add_argument("--eval-drain-minutes", type=float, default=30.0)
    # 2026-12-25（オーナー、runs/fever2_trial で評価が u25 の柱 1 で落ち続け、学習だけが u71 まで進んだ）：評価を立ち上げ直すのを
    # やめた時（学習と同じ --max-crashes・--crash-window-min を超えた時）、"stop" なら STOP を書いて学習も止める（"continue" は前の形）
    ap.add_argument("--eval-give-up", choices=("stop", "continue"), default="stop")
    # 2026-12-10：③ の始めに学習のプロセスが 5 更新で 34GB になり、PC 全体の空きが 3.8GB（全体 61.7GB）まで減った。空きがこれを下回ったら止める
    ap.add_argument("--min-free-gb", type=float, default=8.0)
    # 2026-12-19（D-138 の調べ、オーナー）：GPU のプロセスごとの記録の間隔（秒）。1 回に 3 秒ほど（PowerShell の性能カウンタ）
    ap.add_argument("--gpu-log-s", type=float, default=60.0)
    # 2026-12-28（オーナー）：集めの GPU の最大が枠のこの割合を越えたら STOP（memwatch。0 なら見ない）
    ap.add_argument("--collect-mem-line", type=float, default=0.90)
    a = ap.parse_args()
    run = Path(a.run_dir)
    run.mkdir(parents=True, exist_ok=True)
    log = Log(run / "watchdog.jsonl")
    deadline = time.time() + a.hours * 3600
    log.write({"event": "watchdog_start", "pid": os.getpid(), "hours": a.hours, "deadline": deadline, "config": a.config})
    for f in ("STOP", "STOP_EVAL"):
        if (run / f).exists():
            (run / f).unlink()
            log.write({"event": "removed_stale", "file": f})

    def train_args() -> list[str]:
        mins = max((deadline - time.time()) / 60, 0.0)
        args = ["-m", "mjrl.train", "--config", a.config, "--run-dir", str(run), "--max-minutes", f"{mins:.2f}"]
        for s in a.set:
            args += ["--set", s]
        return args

    set_config_json(run, a.set, log)
    check_hours(run, a.config, a.set, a.hours, log)
    train = Child("train", run, log)
    ev = Child("eval", run, log)
    train.start(train_args())
    if not a.no_eval:
        ev.start(["-m", "mjrl.evaluate", "--run", str(run)])
    last_lines, last_progress = stats_lines(run), time.time()
    gpu_log = Log(run / "gpu_procs.jsonl")
    last_gpu = 0.0
    mem_told: set = set()
    mem_lines = -1
    mem_log = Log(run / "memwatch.jsonl")
    if a.collect_mem_line > 0:
        mem_log.write({"event": "start", "line": a.collect_mem_line})
    train_done = False
    status = "done"
    try:
        while True:
            time.sleep(POLL_S)
            now = time.time()
            # ---- GPU の使用量の記録（D-138 の調べ）
            if a.gpu_log_s > 0 and now - last_gpu >= a.gpu_log_s:
                last_gpu = now
                own = {c.name: c.p.pid for c in (train, ev) if c.p is not None and c.poll() is None}
                gpu_log.path.parent.mkdir(parents=True, exist_ok=True)
                with open(gpu_log.path, "a", encoding="utf-8") as f:
                    f.write(json.dumps({"time": now, "at": time.strftime("%Y-%m-%d %H:%M:%S"), "stats_lines": stats_lines(run),
                                        **gpu_snapshot(own)}, ensure_ascii=False) + "\n")
            # ---- 集めの GPU の最大の見張り（memwatch）
            if not train_done and a.collect_mem_line > 0 and stats_lines(run) != mem_lines:
                mem_lines = stats_lines(run)
                rows, hit = mem_check(run, a.collect_mem_line, mem_told)
                for d in rows:
                    mem_log.write({"event": "row", **d})
                if hit is not None:
                    mem_log.write({"event": "stop", "hit": hit})
                    if not (run / "STOP").exists():
                        (run / "STOP").write_text("watchdog_mem_stopwatch: " + json.dumps([hit], ensure_ascii=False) + "\n", encoding="utf-8")
                    log.write({"event": "stop_training", "reason": "collect_mem_line", "hit": hit, "stats_lines": mem_lines})
                    a.collect_mem_line = 0.0
            # ---- 学習
            if not train_done and train.poll() is None:
                free = free_gb()
                if free < a.min_free_gb:
                    kill_tree(train)
                    log.write({"event": "low_memory", "proc": "train", "free_gb": round(free, 2), "min_free_gb": a.min_free_gb,
                               "stats_lines": stats_lines(run)})
                    status = "low_memory"
                    train_done = True
            if not train_done:
                code = train.poll()
                n = stats_lines(run)
                if n != last_lines:
                    last_lines, last_progress = n, now
                    train.told_wait = False
                elif code is None and eval_waiting(run, a.hang_minutes * 60, now):
                    # 学習が評価を待っている（2026-12-29）：止まったとみなさない
                    if not getattr(train, "told_wait", False):
                        log.write({"event": "train_waiting_for_eval", "stats_lines": n})
                        train.told_wait = True
                    last_progress = now
                hung = code is None and now - last_progress > a.hang_minutes * 60
                if hung:
                    log.write({"event": "hang", "proc": "train", "minutes_without_stats": round((now - last_progress) / 60, 1)})
                    kill_tree(train)
                    code = train.poll()
                if code is not None:
                    lines = tail(train.err_path)
                    log.write(
                        {
                            "event": "exit",
                            "proc": "train",
                            "code": code,
                            "seconds": round(now - train.started, 1),
                            "reason": "hang" if hung else reason_of(lines) if code != 0 else "",
                            "stderr_tail": lines[-8:] if code != 0 else [],
                        }
                    )
                    if code == 0 and not hung:
                        train_done = True
                        log.write({"event": "train_finished", "stats_lines": n})
                    elif deadline - now < 60:
                        train_done = True
                        status = "deadline_after_crash"
                    else:
                        train.crashes.append(now)
                        while train.crashes and now - train.crashes[0] > a.crash_window_min * 60:
                            train.crashes.popleft()
                        if len(train.crashes) > a.max_crashes:
                            log.write(
                                {
                                    "event": "give_up",
                                    "proc": "train",
                                    "crashes_in_window": len(train.crashes),
                                    "window_min": a.crash_window_min,
                                }
                            )
                            status = "gave_up"
                            train_done = True
                        else:
                            time.sleep(a.restart_delay)
                            train.restarts += 1
                            log.write({"event": "restart", "proc": "train", "restarts": train.restarts})
                            train.start(train_args())
                            last_progress = time.time()
            # ---- 評価
            if not a.no_eval:
                code = ev.poll()
                if code is not None:
                    if code == 0:
                        log.write({"event": "exit", "proc": "eval", "code": 0})
                        break
                    lines = tail(ev.err_path)
                    log.write({"event": "exit", "proc": "eval", "code": code, "reason": reason_of(lines), "stderr_tail": lines[-8:]})
                    ev.crashes.append(now)
                    while ev.crashes and now - ev.crashes[0] > a.crash_window_min * 60:
                        ev.crashes.popleft()
                    if len(ev.crashes) > a.max_crashes:
                        log.write({"event": "give_up", "proc": "eval", "crashes_in_window": len(ev.crashes), "window_min": a.crash_window_min})
                        if train_done:
                            break
                        a.no_eval = True
                        if a.eval_give_up == "stop":
                            # 評価のない学習を続けない：学習は次の更新の前に STOP を読み、チェックポイントを書いて終わる。
                            # 書き出しの名前が _stopwatch で終わるので、学習の stop_reason_of は stop_rule（止める決まり）に分ける
                            why = {"crashes_in_window": len(ev.crashes), "window_min": a.crash_window_min, "reason": reason_of(lines)}
                            if not (run / "STOP").exists():
                                (run / "STOP").write_text("watchdog_eval_stopwatch: " + json.dumps(why, ensure_ascii=False) + "\n", encoding="utf-8")
                            log.write({"event": "stop_training", "reason": "eval_gave_up", "stats_lines": stats_lines(run)})
                            status = "eval_gave_up"
                    else:
                        time.sleep(a.restart_delay)
                        ev.restarts += 1
                        log.write({"event": "restart", "proc": "eval", "restarts": ev.restarts})
                        ev.start(["-m", "mjrl.evaluate", "--run", str(run)])
                if train_done and ev.poll() is None and not (run / "STOP_EVAL").exists():
                    q = run / "eval_queue"
                    waiting = list(q.glob("u*.pt")) if q.exists() else []
                    drain_start = getattr(ev, "drain_start", None) or now
                    ev.drain_start = drain_start
                    if not waiting or now - drain_start > a.eval_drain_minutes * 60:
                        (run / "STOP_EVAL").write_text("watchdog\n", encoding="utf-8")
                        log.write({"event": "stop_eval", "left_in_queue": len(waiting)})
            elif train_done:
                break
    except KeyboardInterrupt:
        status = "interrupted"
        (run / "STOP").write_text("watchdog\n", encoding="utf-8")
        log.write({"event": "interrupted"})
        for c in (train, ev):
            if c.p is not None:
                try:
                    c.p.wait(timeout=300)
                except subprocess.TimeoutExpired:
                    kill_tree(c)
    log.write({"event": "watchdog_end", "status": status, "train_restarts": train.restarts, "eval_restarts": ev.restarts})
    sys.exit(0 if status == "done" else 1)


if __name__ == "__main__":
    main()
