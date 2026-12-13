"""③ の見張り（オーナー 2026-12-10、STAGE3_PLAN §7.3）：重い評価（eval.jsonl の 1 行）ごとに、評価に入っていない見る項目を測って
runs/<実験>/stage3_watch.jsonl に書く。最良が更新されたら、そのチェックポイントを ONNX で書き出す。

学習・評価の外側の別のプロセス（CPU だけ。GPU のメモリ D-138 に足さない）。学習・評価のファイルは読むだけ。
途中で止めても、書いた行の update を飛ばして続きから測る（再開）。

測るもの（評価がもう測っているもの：立直の割合 behavior.jsonl・17 の決まりと L1〜L5 predict_audit.jsonl・放銃の予測 predict.jsonl）
  kita_first   親の第 1 ツモ（北抜きが合法手）での P(北抜き)。いつも同じ局面（牌山の種 20261207 の 3,000 局の最初の判断、約 1,320 局面）
  calls        自己対戦（抽選、共通乱数）での大明槓・鳴いてのタンヤオのポン（調査 ②・③ と同じ場面の切り方）
  card         予測の通信簿の較正（聴牌・放銃の ECE、和了する人の交差エントロピー、待ちの AUC。1 局戦、s3_init と同じ種で比べられる）
  yardsticks   物差し：答えが分岐で分かっている間違いの割合（mjrl.yardsticks、手順 ⓪。自己対戦・最大確率。直す目標にはしない）
  rank         着順の予測の仕組みの直近の学ばせ直しの検証（stats.jsonl の stage3.last_retrain：Brier・対数損失、版 0 との比べ）

使い方（mahjong-project で）：
  python -m mjrl.stage3_watch --run runs/s3 --export-root C:/Users/tetsu/mj-exports-next
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from collections import defaultdict
from dataclasses import replace
from pathlib import Path

import mj_py
import numpy as np
import torch

from .config import Config, from_dict
from .riichi_branch import crn_uniform, policy_probs, sample_crn
from .stats import JsonlLog, read_jsonl
from .model import x_env_kw

NAMES = mj_py.action_names()
HEAD = np.array([n.split(":")[0] for n in NAMES])
IDX = {n: i for i, n in enumerate(NAMES)}
KITA, DAIMINKAN, PASS, RON = IDX["kita"], IDX["daiminkan"], IDX["pass"], IDX["ron"]
HONORS = "ESWNPFC"
# 牌の種類（34）：萬子 0〜8・筒子 9〜17・索子 18〜26・字牌 27〜33
YAOCHU = {0, 8, 9, 17, 18, 26, *range(27, 34)}
TANYAO_OK = set(range(10, 17)) | set(range(19, 26))  # 筒子・索子の 2〜8（三麻は萬子の 2〜8 がない）
KITA_SEED = 20261207
KITA_GAMES = 3000
YARDSTICK_SEED = 20261213
CARD_SEED = 134_001  # mjrl.predict_card の既定（s2d/u1087・s3_init の通信簿と同じ局）


def kind_of_name(t: str) -> int:
    t = t.rstrip("r")
    if t in HONORS:
        return 27 + HONORS.index(t)
    return "mps".index(t[1]) * 9 + int(t[0]) - 1


PON_KIND = {i: kind_of_name(n.split(":")[1].split(",")[0]) for i, n in enumerate(NAMES) if HEAD[i] == "pon"}


def tile_index_kind(ti: int) -> int:
    """牌の番号 37（ACTION_SPACE §2）→ 種類 34"""
    suit, r = divmod(ti, 10) if ti < 30 else (3, ti - 30)
    if suit == 3:
        return 27 + r
    return suit * 9 + (4 if r == 4 else (r if r < 4 else r - 1))


def own_meld_kinds(b: dict, i: int) -> list[int]:
    """自分の副露（イベント列の席は自分から見た相対、0 が自分）の牌の種類"""
    ev = b["events"][i][: int(b["events_len"][i])]
    return [tile_index_kind(int(tile)) for t, s, tile in ev[:, :3] if s == 0 and t in (6, 7, 8, 9, 10) and tile < 37]


def single_cfg(cfg: Config) -> Config:
    """1 局戦の設定（局面・通信簿を ③ の前と同じ条件で比べる）"""
    return replace(cfg, env=replace(cfg.env, length="single"))


def make_env(cfg: Config, sched: list, tables: int = 256):
    e = cfg.env
    return mj_py.VecEnv(rules=e.rules, num_tables=min(tables, len(sched)), seed=e.seed, threads=2, reward=e.reward, max_events=e.max_events,
                        overrides=e.overrides(), schedule=sched, **x_env_kw(cfg))


def kita_first(model, cfg: Config, games: int = KITA_GAMES, seed: int = KITA_SEED) -> dict:
    """親の第 1 ツモで北抜きが合法手の局面（いつも同じ）での P(北抜き) の平均と、一番の確率が北抜きの割合"""
    sched = [(g, mj_py.game_seed(seed, g), [False] * 3) for g in range(games)]
    env = make_env(single_cfg(cfg), sched, tables=games)
    b = env.observe()
    rows = np.array([i for i in range(len(b["seat"])) if b["seat"][i] == 0 and b["event_idx"][i] == 1 and b["mask"][i][KITA]], dtype=np.int64)
    if len(rows) == 0:
        return {"n": 0, "p_kita_mean": None, "share_argmax_kita": None}
    p = np.concatenate([policy_probs(model, b, rows[i : i + 256]) for i in range(0, len(rows), 256)])
    return {"n": int(len(rows)), "p_kita_mean": float(p[:, KITA].mean()), "share_argmax_kita": float((p.argmax(1) == KITA).mean())}


def calls(model, cfg: Config, games: int, seed: int) -> dict:
    """自己対戦（抽選、共通乱数）で、大明槓とタンヤオのポンの場面ごとの確率の平均と選んだ割合。
    S2：字牌を 3 枚持っていて大明槓・ポンができる（ロンはできない）。S3：筒子・索子の 2〜8 をポンできる（ロン・大明槓はできない）"""
    sched = [(g, mj_py.game_seed(seed, g), [False] * 3) for g in range(games)]
    env = make_env(cfg, sched, tables=64)
    acc: dict[str, dict] = defaultdict(lambda: {"n": 0, "p_sum": 0.0, "chosen": 0})
    kyokus = set()
    daiminkan_taken = 0
    b = env.observe()
    while not env.is_done:
        n = len(b["decision_id"])
        if n == 0:
            break
        p = policy_probs(model, b, np.arange(n))
        acts = np.zeros(n, np.int64)
        for i in range(n):
            a = sample_crn(p[i], crn_uniform(seed, int(b["game_id"][i]), int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i])))
            acts[i] = a
            kyokus.add((int(b["game_id"][i]), int(b["kyoku_idx"][i])))
            daiminkan_taken += a == DAIMINKAN
            legal = np.nonzero(b["mask"][i])[0]
            ls = set(int(x) for x in legal)
            if RON in ls:
                continue
            hand = np.rint(b["policy"][i, :34] * 4).astype(int)
            pons = [j for j in legal if HEAD[j] == "pon"]
            if DAIMINKAN in ls:
                k = acc["daiminkan_legal"]
                k["n"] += 1
                k["p_sum"] += float(p[i, DAIMINKAN])
                k["chosen"] += a == DAIMINKAN
                if any(PON_KIND[j] >= 27 and hand[PON_KIND[j]] == 3 for j in pons):
                    for nm, sel in (("S2_daiminkan", [DAIMINKAN]), ("S2_pon", pons), ("S2_pass", [PASS])):
                        k = acc[nm]
                        k["n"] += 1
                        k["p_sum"] += float(p[i, sel].sum())
                        k["chosen"] += int(a in sel)
                continue
            tp = [j for j in pons if PON_KIND[j] in TANYAO_OK]
            if tp:
                yao = int(sum(hand[k] for k in YAOCHU))
                melds = own_meld_kinds(b, i)
                bucket = "S3_tanyao_ready" if yao <= 1 and all(m in TANYAO_OK for m in melds) else "S3_other"
                for nm in ("S3_all", bucket):
                    k = acc[nm]
                    k["n"] += 1
                    k["p_sum"] += float(p[i, tp].sum())
                    k["chosen"] += int(a in tp)
        b = env.step(b["decision_id"], acts)
    out = {nm: {"n": v["n"], "p_mean": v["p_sum"] / v["n"] if v["n"] else None, "chosen_share": v["chosen"] / v["n"] if v["n"] else None}
           for nm, v in sorted(acc.items())}
    out["daiminkan_per_kyoku"] = daiminkan_taken / max(1, len(kyokus))
    out["games"] = games
    out["kyokus"] = len(kyokus)
    return out


CARD_KEYS = ("tenpai/ece", "tenpai/auc", "tenpai/brier", "waits/auc_pooled", "deal_in_all_candidates/ece", "deal_in_all_candidates/auc",
             "deal_in_all_candidates/brier", "winner_chosen/cross_entropy", "yaku/brier_all", "shanten/accuracy")


def card_calibration(model, cfg: Config, games: int, seed: int = CARD_SEED) -> dict:
    """予測の通信簿（1 局戦、分岐なし）の較正の数字だけ"""
    from .predict_card import card

    c = card(model, single_cfg(cfg), games, seed, torch.device("cpu"), 0, 1)
    out = {"games": games, "seconds": round(c["seconds"], 1)}
    for k in CARD_KEYS:
        d = c
        for part in k.split("/"):
            d = d.get(part) if isinstance(d, dict) else None
        out[k] = d
    return out


def rank_report(run: Path, upd: int) -> dict | None:
    """stats.jsonl の、この更新までで直近の着順の予測の仕組みの記録"""
    rows = [r for r in read_jsonl(run / "stats.jsonl") if "stage3" in r and r.get("update", 0) <= upd]
    return rows[-1]["stage3"] if rows else None


def candidate_path(run: Path, upd: int) -> Path | None:
    """評価した更新のチェックポイント（ckpt/ → models/ の順）"""
    for p in (run / "ckpt" / f"u{upd:07d}.pt", run / "models" / f"snap_u{upd:07d}.pt"):
        if p.exists():
            return p
    return None


def best_source(run: Path, upd: int) -> Path | None:
    """最良になった更新のモデル：best.json の update が一致すれば best.pt（ID で突き合わせる）、違えばその更新のチェックポイント"""
    bj = run / "best.json"
    if bj.exists():
        try:
            if int(json.loads(bj.read_text(encoding="utf-8")).get("update", -1)) == upd and (run / "best.pt").exists():
                return run / "best.pt"
        except (ValueError, OSError):
            pass
    return candidate_path(run, upd)


EXPORT_TIMEOUT_S = 1800.0


def export_onnx(run: Path, model: Path, out: Path, timeout: float = EXPORT_TIMEOUT_S) -> dict:
    """mjrl.export_onnx を別のプロセスで（CPU）。出力の最後の JSON 行を返す。時間切れなら書き出しをあきらめて測るのを続ける"""
    env = {**os.environ, "CUDA_VISIBLE_DEVICES": "", "PYTHONIOENCODING": "utf-8"}
    try:
        r = subprocess.run([sys.executable, "-X", "utf8", "-m", "mjrl.export_onnx", "--run", str(run), "--model", str(model), "--out", str(out)],
                           capture_output=True, text=True, encoding="utf-8", env=env, timeout=timeout)
    except subprocess.TimeoutExpired:
        return {"returncode": None, "out": str(out), "model": str(model), "ok": False, "error": f"timeout after {timeout:.0f}s"}
    lines = [x for x in r.stdout.splitlines() if x.startswith("{")]
    res = json.loads(lines[-1]) if lines else {}
    return {"returncode": r.returncode, "out": str(out), "model": str(model), "ok": bool(res.get("verification", {}).get("ok")) and r.returncode == 0,
            "verification": res.get("verification"), "stderr_tail": r.stderr[-400:] if r.returncode else ""}


def say(msg: str) -> None:
    """段ごとの時刻（どこで時間がかかったかを後から読めるように）"""
    print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}", flush=True)


class Watch:
    def __init__(self, run: Path, export_root: Path | None, calls_games: int, card_games: int, threads: int, yardstick_games: int = 0,
                 branch_ref: Path | None = None):
        torch.set_num_threads(max(1, threads))
        self.run = run
        self.export_root = export_root
        self.calls_games = calls_games
        self.card_games = card_games
        self.yardstick_games = yardstick_games
        self.branch_ref = torch.load(branch_ref, weights_only=False) if branch_ref else None
        self.cfg: Config = from_dict(json.loads((run / "config.json").read_text(encoding="utf-8")))
        self.log = JsonlLog(run / "stage3_watch.jsonl")

    def done_updates(self) -> set[int]:
        return {int(r["update"]) for r in read_jsonl(self.run / "stage3_watch.jsonl")}

    def pending(self) -> list[dict]:
        done = self.done_updates()
        return [r for r in read_jsonl(self.run / "eval.jsonl") if int(r["update"]) not in done]

    def measure(self, row: dict) -> dict:
        from .diagnose import load_any
        from .model import dims_of

        upd = int(row["update"])
        out: dict = {"update": upd, "candidate": row.get("candidate"), "time": time.time(), "became_best": bool(row.get("became_best"))}
        path = candidate_path(self.run, upd)
        if row.get("became_best") and self.export_root is not None:
            src = best_source(self.run, upd)
            say(f"u{upd} onnx export from {src}")
            out["onnx"] = export_onnx(self.run, src, self.export_root / self.cfg.name / f"u{upd}") if src else {"ok": False, "error": "no checkpoint"}
        if path is None:
            out["error"] = f"no checkpoint for u{upd:07d}"
            return out
        e = self.cfg.env
        probe = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides())
        model, _ = load_any(path, self.cfg, dims_of(probe))
        model.eval()
        t0 = time.time()
        say(f"u{upd} kita_first")
        out["kita_first"] = kita_first(model, self.cfg)
        if self.calls_games:
            say(f"u{upd} calls")
            out["calls"] = calls(model, self.cfg, self.calls_games, self.cfg.eval.seed + 61_000_000 + upd)
        if self.card_games:
            say(f"u{upd} card")
            out["card"] = card_calibration(model, self.cfg, self.card_games)
        if self.yardstick_games:
            from .yardsticks import measure as yardsticks

            # 牌山の種は更新によらず同じ（更新どうしを同じ牌山の始まりで比べる）
            say(f"u{upd} yardsticks")
            out["yardsticks"] = yardsticks(model, self.cfg, self.yardstick_games, YARDSTICK_SEED, ref=self.branch_ref)
        say(f"u{upd} done in {time.time() - t0:.0f}s")
        out["rank"] = rank_report(self.run, upd)
        out["seconds"] = round(time.time() - t0, 1)
        return out

    def once(self) -> int:
        n = 0
        for row in self.pending():
            self.log.append(self.measure(row))
            n += 1
        return n

    def train_done(self) -> bool:
        """学習が止まった（STOP がある、または上限の更新まで学んだ）"""
        if (self.run / "STOP").exists():
            return True
        st = read_jsonl(self.run / "stats.jsonl")
        cap = self.cfg.stop_at_update
        return bool(cap and st and int(st[-1].get("update", 0)) >= cap)

    def finished(self) -> bool:
        """学習が止まり、評価の待ち（eval_queue。評価は行を書いてから消す）がなく、測っていない評価の行もない。
        評価を止めた（STOP_EVAL）なら、残っている待ちはもう評価されないので見ない"""
        if not self.train_done():
            return False
        # 待ち → 行 の順に見る（この間に評価が終わっても、行の方で気づく）
        waiting = [] if (self.run / "STOP_EVAL").exists() else list((self.run / "eval_queue").glob("u*.pt"))
        return not waiting and not self.pending()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--export-root", default=None, help="最良が更新されたら ONNX を <ここ>/<実験>/u<更新> に書き出す（なしなら書き出さない）")
    ap.add_argument("--calls-games", type=int, default=100, help="大明槓・タンヤオのポンを測る自己対戦の対局の数（その実験の長さ、③ は半荘）")
    ap.add_argument("--card-games", type=int, default=3000, help="頭の較正を測る通信簿の局の数（1 局戦）")
    ap.add_argument("--yardstick-games", type=int, default=300, help="物差し（mjrl.yardsticks）を測る自己対戦の半荘の数（0 なら測らない）")
    ap.add_argument("--branch-ref", default=None, help="物差しの確率の帯ごとに並べる枝の答え（mjrl.branch_ref のファイル。なしなら並べない）")
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--poll", type=float, default=60.0)
    ap.add_argument("--once", action="store_true", help="いま書かれている評価の行だけ測って終わる")
    ap.add_argument("--idle-exit", type=float, default=600.0, help="学習が止まり、評価の待ちも測っていない行もない状態がこの秒数続けば終わる（最後の評価を待つ）")
    a = ap.parse_args()
    # 学習と同時に起動したとき、学習が config.json を書くまで待つ
    while not (Path(a.run) / "config.json").exists():
        time.sleep(a.poll)
    w = Watch(Path(a.run), Path(a.export_root) if a.export_root else None, a.calls_games, a.card_games, a.threads, a.yardstick_games,
              Path(a.branch_ref) if a.branch_ref else None)
    idle_since = None  # 全部終わっていると初めて分かった時刻
    while True:
        n = w.once()
        if n:
            print(f"stage3_watch: measured {n} eval row(s)", flush=True)
        if a.once:
            break
        idle_since = (idle_since or time.time()) if w.finished() else None
        if idle_since is not None and time.time() - idle_since > a.idle_exit:
            break
        time.sleep(a.poll)


if __name__ == "__main__":
    main()
