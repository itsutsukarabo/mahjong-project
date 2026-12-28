"""評価（RL_TRAINING §6、D-052〜D-056）。学習とは別のプロセスで、学習が書いたモデル（runs/<name>/eval_queue/）を読んで回す。

uv run mjrl-eval --run runs/<name> [--once] [--walls N]

- 三麻のデュプリケート：評価用の牌山（学習の game_seed とは別の名前空間）を、2つの打ち手 A（候補）・B（相手）で
  席の並び6通り（AAB・ABA・BAA・ABB・BAB・BBA）に打つ。指標の差は牌山ごとにまとめてから平均と 95% の区間を出す
- 相手：直近の最良のモデル（runs/<name>/best.pt）・記念のチェックポイント（新しい順に eval.memorials 個）・RuleBot（最低ライン）
- 行動は方策から引く（乱数は評価のシードから。同じモデルなら同じ結果）
- 書くもの：eval.jsonl（評価ごとの結果）・pairs.jsonl（レーティングのもとの勝ち負け）・rating.jsonl（全打ち手のレーティング）・
  curriculum.jsonl（D-055 の目安の判定。達しても切り替えない、D-056）
"""

from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import time
from pathlib import Path

import mj_py
import numpy as np
import torch

from .config import Config, from_dict
from .model import MjModel, x_env_kw
from .pool import _mix
from .rating import fit
from .rollout import TENSOR_KEYS, forward, take, to_device
from .stats import COUNTS, JsonlLog, read_jsonl

# 席の並び（三麻）：A が座る席
ARRANGEMENTS_3 = [
    (True, True, False),
    (True, False, True),
    (False, True, True),
    (True, False, False),
    (False, True, False),
    (False, False, True),
]
METRICS = (
    "hora_rate",
    "deal_in_rate",
    "riichi_rate",
    "call_rate",
    "avg_rank",
    "score_delta",
    "reward",
    # ①-b の報酬の形（符号 · log(1 + |局収支| / 1万)。対局全体の局収支で近似。D-114 で ①-b の主な指標）
    "reward_1b",
    # D-128：② の報酬（①-b の報酬の形 ＋ 席の段位のプリセットの順位点を正規化したもの）
    "reward_2",
    # CURRICULUM_V2 §17.2：フィーバーの① の報酬（和了の回数 ＋ 荒牌流局で聴牌なら 1）の局あたり
    "fever_reward",
)
# 終わりの報酬（エンジンの rewards_normalized）から作る量。env.reward ＝ "none"（報酬なし。フィーバーの①・②、CURRICULUM_V2 §17.2・§17.7）では記録しない
REWARD_METRICS = ("reward", "reward_2")


def metrics_for(reward: str) -> tuple[str, ...]:
    """評価で記録する量（env.reward が "none" なら終わりの報酬から作る量を外す）"""
    return tuple(m for m in METRICS if m not in REWARD_METRICS) if reward == "none" else METRICS


# D-055 の「極端な値」：この範囲の外なら報酬の抜け道の兆候
EXTREME = {"deal_in_rate": (0.005, 0.6), "call_rate": (0.005, 0.95), "riichi_rate": (0.005, 0.9)}


def eval_seed(base: int, w: int) -> int:
    """評価用の牌山のシード（学習は splitmix(seed ^ splitmix(i)) なので名前空間が違う）"""
    return int(_mix(np.array([base * 1_000_003 + w], dtype=np.uint64))[0] >> np.uint64(1))


class Player:
    def __init__(self, name: str, model: MjModel | None):
        self.name = name
        self.model = model  # None は RuleBot（Rust の中で打つ）


def play_duplicate(
    cfg: Config, a: Player, opps: list[Player], walls: int, dev: torch.device, seed: int, greedy: bool = False,
    wall_base: int | None = None, duplicate: bool = True,
) -> dict:
    """A と各相手のデュプリケート。greedy なら両方とも一番確率の高い行動、でなければ確率どおりに抽選（RuleBot は Rust の中で決まった手）。
    牌山は `eval_seed(wall_base, w)`（既定は `cfg.eval.seed`＝選定用。D-098 の最終確認用は `cfg.eval.final_seed`）。
    返り値：相手の名前 → 牌山ごとの指標・2席の組の勝ち負け"""
    base = cfg.eval.seed if wall_base is None else wall_base
    e = cfg.env
    nseat = 3
    arr = ARRANGEMENTS_3
    sched = []
    for oi, b in enumerate(opps):
        for w in range(walls):
            for ai, pat in enumerate(arr):
                # D-120：デュプリケートでなければ 1 局ごとに別の牌山（席の並びの 6 局をまとめて 1 つの単位として数えるのは同じ）
                gs = eval_seed(base, w) if duplicate else eval_seed(base, w * len(arr) + ai)
                gid = (oi * walls + w) * len(arr) + ai
                bots = [(not x) and b.model is None for x in pat]
                sched.append((gid, gs, bots))
    env = mj_py.VecEnv(
        rules=e.rules,
        num_tables=cfg.eval.tables,
        seed=cfg.eval.seed,
        threads=e.threads,
        reward=e.reward,
        max_events=e.max_events,
        overrides=e.overrides(),
        schedule=sched,
        **x_env_kw(cfg, *(p_.model for p_ in (a, *opps))),
    )
    gen = torch.Generator(device=dev).manual_seed(seed)
    fins: list[dict] = []
    b_ = env.observe()
    fins += b_["finished"]
    while not env.is_done:
        gid = b_["game_id"]
        seat = b_["seat"].astype(np.int64)
        oi = gid // (walls * len(arr))
        ai = gid % len(arr)
        is_a = np.array(arr)[ai, seat]
        actions = np.zeros(len(gid), np.int64)
        t = to_device(b_, TENSOR_KEYS, dev)
        with torch.no_grad():
            groups = [(np.nonzero(is_a)[0], a.model)]
            for k, p in enumerate(opps):
                groups.append((np.nonzero((~is_a) & (oi == k))[0], p.model))
            for idx, m in groups:
                if len(idx) == 0:
                    continue
                assert m is not None, "RuleBot seats are played in Rust"
                o = forward(m, take(t, torch.from_numpy(idx).to(dev)), cfg.ppo.bf16, critic=False)
                if greedy:
                    actions[idx] = o.logits.float().argmax(-1).cpu().numpy()
                else:
                    pr = torch.softmax(o.logits.float(), -1)
                    actions[idx] = torch.multinomial(pr, 1, generator=gen).squeeze(1).cpu().numpy()
        b_ = env.step(b_["decision_id"], actions)
        fins += b_["finished"]
    return summarize(fins, opps, walls, arr, nseat, metrics_for(e.reward))


def summarize(fins: list[dict], opps: list[Player], walls: int, arr, nseat: int, metrics: tuple[str, ...] = METRICS) -> dict:
    """metrics に reward・reward_2 があれば、終わりの報酬（rewards_normalized）を読む（報酬なしの卓の結果では KeyError で落ちる）"""
    out = {}
    has_reward = any(m in metrics for m in REWARD_METRICS)
    na = len(arr)
    by_gid = {f["game_id"]: f for f in fins}
    assert len(by_gid) == len(opps) * walls * na, (len(by_gid), len(opps) * walls * na)
    for oi, b in enumerate(opps):
        per_wall = {m: np.zeros((walls, 2)) for m in metrics}
        counts = {"a": {k: 0.0 for k in COUNTS}, "b": {k: 0.0 for k in COUNTS}}
        ranks = {"a": [], "b": []}
        wins_a = wins_b = draws = 0
        for w in range(walls):
            acc = {m: [[], []] for m in metrics}
            for ai, pat in enumerate(arr):
                f = by_gid[(oi * walls + w) * na + ai]
                st = f["stats"]
                for s in range(nseat):
                    side = 0 if pat[s] else 1
                    k = max(st["kyokus"][s], 1)
                    acc["hora_rate"][side].append(st["hora"][s] / k)
                    acc["deal_in_rate"][side].append(st["deal_in"][s] / k)
                    acc["riichi_rate"][side].append(st["riichi"][s] / k)
                    acc["call_rate"][side].append(st["call"][s] / k)
                    acc["avg_rank"][side].append(f["ranks"][s])
                    acc["score_delta"][side].append(st["score_delta"][s] / k)
                    if has_reward:
                        acc["reward"][side].append(f["rewards_normalized"][s])
                        acc["reward_2"][side].append(f["rewards_normalized"][s])  # D-135：② の報酬（reward と同じ値。D-132 の鍵の名前として残す）
                    acc["reward_1b"][side].append(math.copysign(math.log1p(abs(st["score_delta"][s]) / 10000.0), st["score_delta"][s]))
                    acc["fever_reward"][side].append((st["hora"][s] + st["exhaustive_tenpai"][s]) / k)
                    sd = "a" if pat[s] else "b"
                    for c in COUNTS:
                        counts[sd][c] += st[c][s]
                    ranks[sd].append(f["ranks"][s])
                sc = f["scores"]
                for i in range(nseat):
                    for j in range(i + 1, nseat):
                        if pat[i] == pat[j]:
                            continue
                        ia, ib = (i, j) if pat[i] else (j, i)
                        if sc[ia] > sc[ib]:
                            wins_a += 1
                        elif sc[ia] < sc[ib]:
                            wins_b += 1
                        else:
                            draws += 1
            for m in metrics:
                per_wall[m][w] = [np.mean(acc[m][0]), np.mean(acc[m][1])]
        res = {"walls": walls, "games": walls * na, "metrics": {}, "pairs": {"wins_a": wins_a, "wins_b": wins_b, "draws": draws}}
        for m in metrics:
            d = per_wall[m][:, 0] - per_wall[m][:, 1]
            sd = float(d.std(ddof=1)) if walls > 1 else float("nan")
            half = 1.96 * sd / math.sqrt(walls) if walls > 1 else float("nan")
            res["metrics"][m] = {
                "a": float(per_wall[m][:, 0].mean()),
                "b": float(per_wall[m][:, 1].mean()),
                "diff": float(d.mean()),
                "ci95": [float(d.mean() - half), float(d.mean() + half)],
                "sd_per_wall": sd,
            }
        res["counts"] = counts
        res["sd_per_seat_game"] = {
            "avg_rank_a": float(np.std(ranks["a"], ddof=1)) if len(ranks["a"]) > 1 else None,
        }
        out[b.name] = res
    return out


def apply_eval_threads(cfg: Config) -> dict | None:
    """新しい ② の評価のプロセスのスレッド（オーナー 2026-12-29 04:40、案 (b) ＋ Idle）。eval.torch_threads・eval.env_threads が 0 なら何もしない（前の形）。
    1 以上なら torch と卓（rayon）を cpu_threads.apply_split で決め、この評価のプロセスの設定の写しの env.threads を env_threads にする
    （柱・行動の指標などの卓は env.threads か cpu_threads.env_threads() を使う。config.json は書き替えない）。
    priority = "idle" のない形は使わない（学習の 12 と合わせて 12 を越えるのは、評価が Idle で譲る時だけの例外）"""
    e = cfg.eval
    if e.priority not in ("", "idle"):
        raise ValueError(f"eval.priority = {e.priority!r} (expected '' or 'idle')")
    if e.torch_threads <= 0 and e.env_threads <= 0:
        return None
    if e.torch_threads <= 0 or e.env_threads <= 0:
        raise ValueError(f"eval.torch_threads と eval.env_threads は両方 1 以上：{e.torch_threads}, {e.env_threads}")
    if e.priority != "idle":
        raise ValueError("eval.torch_threads・eval.env_threads を使う時は eval.priority = 'idle'（オーナー 2026-12-29）")
    from . import cpu_threads

    ct = cpu_threads.apply_split(e.torch_threads, e.env_threads)
    cfg.env.threads = e.env_threads
    return ct


def set_idle_priority() -> str:
    """このプロセス自身を Idle の優先度にする（ほかのプロセスの番号を探して変えない。Windows は SetPriorityClass、ほかは nice 19）。今の優先度の名前を返す"""
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes

        k = ctypes.WinDLL("kernel32", use_last_error=True)
        k.GetCurrentProcess.restype = wintypes.HANDLE
        k.SetPriorityClass.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        k.SetPriorityClass.restype = wintypes.BOOL
        k.GetPriorityClass.argtypes = [wintypes.HANDLE]
        k.GetPriorityClass.restype = wintypes.DWORD
        h = k.GetCurrentProcess()
        if not k.SetPriorityClass(h, 0x40):
            raise OSError(ctypes.get_last_error(), "SetPriorityClass(IDLE_PRIORITY_CLASS) failed")
        got = k.GetPriorityClass(h)
        return {0x40: "idle", 0x4000: "below_normal", 0x20: "normal"}.get(got, hex(got))
    os.nice(19 - os.nice(0))
    return f"nice{os.nice(0)}"


def required_walls(sd: float, delta: float) -> float | None:
    """差 delta を両側 5%・検出力 80% で見分けるのに要る牌山の数（1牌山 = 6対局）"""
    if not sd or not math.isfinite(sd) or delta <= 0:
        return None
    return ((1.96 + 0.8416) * sd / delta) ** 2


def load_model(path: Path, dev: torch.device) -> MjModel:
    from .train import load_model_file

    return load_model_file(path, dev)


def significant(m: dict) -> bool:
    return m["ci95"][0] > 0


# CURRICULUM_V2 §9.3：門で比べる量（段ごと）。新① は和了率、新② は ② の報酬（局の収支を log で圧縮、評価の reward_1b）
GATE_METRIC = {"1a": "hora_rate", "1b": "reward_1b", "f1": "fever_reward"}


def gate_of(best_name: str | None, metric: str, res: dict) -> dict:
    """§9.4 の gate の欄：前の最良（過去の自分）との比べ。前の最良がない（段の始めの出発点）なら won は True で、diff・ci95 は null"""
    if best_name is None or best_name not in res:
        return {"kind": "vs_past_best", "metric": metric, "best": best_name, "diff": None, "ci95": None, "won": best_name is None}
    m = res[best_name]["metrics"][metric]
    return {"kind": "vs_past_best", "metric": metric, "best": best_name, "diff": m["diff"], "ci95": list(m["ci95"]), "won": significant(m)}


def gate_streak(hist: list[dict]) -> int:
    """§9.4 の no_win_streak：最後から数えて、前の最良に続けて勝てなかった評価の回数（gate のある行だけを見る）"""
    n = 0
    for h in reversed([h for h in hist if "gate" in h]):
        if h["gate"]["won"]:
            break
        n += 1
    return n


def noninferior(m: dict, margin: float, lower_is_better: bool = False) -> bool:
    """D-114：差（候補 − 最良）の 95% 区間が −margin より上（着順なら +margin より下）"""
    return m["ci95"][1] < margin if lower_is_better else m["ci95"][0] > -margin


def growth(rows: list[dict], key: str, mode: str, n: int, span: int) -> dict | None:
    """D-114：直近 n 回の軽い評価の（モデル − RuleBot）の差の、更新の番号に対する直線の傾き（span 更新あたり）と 95% 区間。
    着順は小さいほど良いので符号を反す"""
    r = [x for x in rows if mode in x["by_mode"]][-n:]
    if len(r) < n or n < 3:
        return None
    u = np.array([x["update"] for x in r], float)
    y = np.array([x["by_mode"][mode][key]["diff"] for x in r], float) * (-1.0 if key == "avg_rank" else 1.0)
    uc = u - u.mean()
    slope = float((uc * (y - y.mean())).sum() / (uc ** 2).sum())
    resid = y - y.mean() - slope * uc
    se = float(np.sqrt((resid ** 2).sum() / (n - 2) / (uc ** 2).sum()))
    half = t975(n - 2) * se
    return {"from": int(u[0]), "to": int(u[-1]), "slope": slope * span, "se": se * span,
            "ci95": [(slope - half) * span, (slope + half) * span]}


def t975(df: int) -> float:
    """t 分布の 97.5% 点（正規分布の点からの展開。df ≥ 3 で誤差 0.01 未満）"""
    z = 1.959963985
    return z + (z ** 3 + z) / (4 * df) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df ** 2) + (3 * z ** 7 + 19 * z ** 5 + 17 * z ** 3 - 15 * z) / (384 * df ** 3)


def qualify(run_name: str, player: str) -> str:
    """打ち手の名前に実験の名前を付ける（rulebot と、すでに付いているものはそのまま。D-078）"""
    return player if player == "rulebot" or "/" in player else f"{run_name}/{player}"


def lineage_pairs(run: Path, lineage_runs: tuple[str, ...] | list[str]) -> tuple[list[dict], dict[str, str]]:
    """前の段の実験と今の実験の pairs.jsonl を、実験の名前を付けた名前でつなぐ（D-078）。
    各実験の u0 は、その実験の設定の eval.link_u0_to（前の実験の打ち手）と同じ打ち手として扱う（名前を置き換える）"""
    out: list[dict] = []
    links: dict[str, str] = {}
    for r in [*(Path(x) for x in lineage_runs), run]:
        rc = json.loads((r / "config.json").read_text(encoding="utf-8"))
        name = rc["name"]
        link = rc.get("eval", {}).get("link_u0_to", "")
        u0 = f"{name}/u0000000"
        if link:
            links[u0] = link

        def q(p: str, name=name, u0=u0, link=link) -> str:
            x = qualify(name, p)
            return link if link and x == u0 else x

        for row in read_jsonl(r / "pairs.jsonl"):
            out.append(row | {"a": q(row["a"]), "b": q(row["b"])})
    return out, links


class Evaluator:
    def __init__(self, run: Path, walls: int | None = None):
        self.run = run
        cfg = from_dict(json.loads((run / "config.json").read_text(encoding="utf-8")))
        if walls:
            cfg.eval.walls = walls
        self.cfg = cfg
        # オーナー 2026-12-29：評価のスレッド（0 なら前のまま）。牌山・柱の数は変えない
        self.threads = apply_eval_threads(cfg)
        if cfg.gpu.alloc_conf:
            # D-129：GPU のメモリを最初に確保するより前に
            os.environ["PYTORCH_CUDA_ALLOC_CONF"] = cfg.gpu.alloc_conf
        self.dev = torch.device("cuda" if torch.cuda.is_available() and cfg.device == "cuda" else "cpu")
        if self.dev.type == "cuda":
            # 学習（gpu.memory_fraction）と分け合う。D-100 の頭のあるモデルの記録（predict_eval・quality）のために 0.15 から 0.2 に。
            # D-129：設定（gpu.eval_memory_fraction）で 0.1 にもできる
            torch.cuda.set_per_process_memory_fraction(cfg.gpu.eval_memory_fraction)
        self.eval_log = JsonlLog(run / "eval.jsonl")
        self.pairs_log = JsonlLog(run / "pairs.jsonl")
        self.rating_log = JsonlLog(run / "rating.jsonl")
        self.cur_log = JsonlLog(run / "curriculum.jsonl")
        self.lineage_log = JsonlLog(run / "rating_lineage.jsonl")
        self.behavior_log = JsonlLog(run / "behavior.jsonl")
        self.quality_log = JsonlLog(run / "quality.jsonl")
        self.predict_log = JsonlLog(run / "predict_eval.jsonl")
        self.heads_log = JsonlLog(run / "heads_eval.jsonl")
        self.light_log = JsonlLog(run / "light.jsonl")
        self.card_log = JsonlLog(run / "predict_card.jsonl")
        # 段ごとの主な指標（①-a は和了率。①-b 以降は局収支、②以降は報酬）
        # D-114：①-b の主な指標は ①-b の報酬（log 圧縮）。D-128・D-132：② は採用（非劣性）を着順で、伸びの判定を ② の報酬で
        self.key = {"1a": "hora_rate", "1b": "reward_1b", "2": "avg_rank"}.get(cfg.reward.stage, "reward")
        if cfg.eval.gate:
            if cfg.eval.gate != "vs_past_best" or cfg.reward.stage not in GATE_METRIC or cfg.eval.adopt != "significant":
                raise ValueError(f"eval.gate = {cfg.eval.gate!r} needs 'vs_past_best', reward.stage in {sorted(GATE_METRIC)} and eval.adopt = 'significant'")
            self.key = GATE_METRIC[cfg.reward.stage]
        self.growth_key = {"1a": "hora_rate", "1b": "reward_1b", "2": "reward_2", "f1": "fever_reward"}.get(cfg.reward.stage, "reward")
        self.pillars = None
        if cfg.eval.scheme not in ("", "pillars"):
            raise ValueError(f"eval.scheme = {cfg.eval.scheme!r} (expected '' or 'pillars')")
        if cfg.eval.scheme == "pillars" and (cfg.eval.gate or cfg.eval.every != cfg.eval.p1_every or cfg.eval.p2_every % cfg.eval.p1_every):
            raise ValueError("eval.scheme = 'pillars' needs eval.gate = '', eval.every = eval.p1_every and eval.p2_every a multiple of it")
        self.modes = list(cfg.eval.modes)
        self.primary = cfg.eval.rating_mode
        if self.primary not in self.modes:
            raise ValueError(f"eval.rating_mode {self.primary!r} not in eval.modes {self.modes}")
        self._reconcile()

    def _reconcile(self) -> None:
        """評価の途中で落ちた後の後始末（見張り役が起動し直したとき）：eval.jsonl に行のない候補の組（pairs.jsonl）を消す。
        最良になった記録があるのに best.json が古ければ、待ちのファイルから best.pt を作り直す"""
        done = [r["candidate"] for r in read_jsonl(self.run / "eval.jsonl")]
        pairs = read_jsonl(self.run / "pairs.jsonl")
        keep = [r for r in pairs if r["a"] in done]
        if len(keep) != len(pairs):
            self.pairs_log.path.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in keep), encoding="utf-8")
            print(f"reconcile: dropped {len(pairs) - len(keep)} pair rows of unfinished evaluations", flush=True)
        rows = read_jsonl(self.run / "eval.jsonl")
        bests = [r for r in rows if r["became_best"]]
        meta = self.run / "best.json"
        if bests:
            last = bests[-1]
            cur = json.loads(meta.read_text(encoding="utf-8"))["name"] if meta.exists() else None
            src = self.run / "eval_queue" / f"{last['candidate']}.pt"
            if cur != last["candidate"] and src.exists():
                shutil.copyfile(src, self.run / "best.pt")
                meta.write_text(json.dumps({"name": last["candidate"], "update": last["update"]}), encoding="utf-8")
                print(f"reconcile: best -> {last['candidate']}", flush=True)

    def pending(self) -> list[Path]:
        q = self.run / "eval_queue"
        if not q.exists():
            return []
        done = {r["candidate"] for r in read_jsonl(self.run / "eval.jsonl")}
        out = []
        for p in sorted(q.glob("u*.pt")):
            if p.stem in done:
                p.unlink()  # 評価は済んでいて、消す前に落ちたもの
            else:
                out.append(p)
        return out

    def light(self, cand: Player, upd: int) -> dict:
        """D-114：軽い評価。RuleBot と、抽選と最大確率の両方。毎回新しい牌山（light_seed ＋ 更新の番号の名前空間）"""
        cfg = self.cfg
        t0 = time.time()
        res = {}
        for m in self.modes:
            r = play_duplicate(cfg, cand, [Player("rulebot", None)], cfg.eval.light_walls, self.dev, cfg.eval.light_seed + upd,
                               greedy=(m == "greedy"), wall_base=cfg.eval.light_seed + upd, duplicate=cfg.eval.duplicate)["rulebot"]
            res[m] = {k: {x: v[x] for x in ("a", "b", "diff", "ci95")} for k, v in r["metrics"].items()}
        row = {"update": upd, "candidate": cand.name, "time": time.time(), "seconds": time.time() - t0, "walls": cfg.eval.light_walls,
               "key": self.key, "by_mode": res}
        if cfg.eval.kita_watch_per_kind and cand.model is not None:
            row["kita_watch"] = self.kita_watch(cand, upd)
        self.light_log.append(row)
        return row

    def evaluate(self, path: Path) -> dict | None:
        cfg = self.cfg
        upd = int(path.stem[1:])
        name = f"u{upd:07d}"
        t0 = time.time()
        cand = Player(name, load_model(path, self.dev))
        if cfg.eval.light_every and upd % cfg.eval.light_every == 0 and not any(r["update"] == upd for r in read_jsonl(self.run / "light.jsonl")):
            self.light(cand, upd)
        if upd % cfg.eval.every != 0:
            # 軽い評価だけの版
            path.unlink()
            return None
        if cfg.eval.scheme == "pillars":
            # CURRICULUM_V2 §17.8：柱 1〜3（門・レーティング・カリキュラムの目安の代わり）。行動の指標（behavior.jsonl）は今までどおり
            if self.pillars is None:
                from .pillars import Pillars

                self.pillars = Pillars(self)
            self.pillars.evaluate(cand.model, path, upd)
            m = self.behavior(cand, upd, name) if cfg.eval.behavior_games else None
            # 学習の穴の洗い出し G1（オーナー 2026-12-26）：柱の形でも、門の形の見張り・記録（予測の評価・通信簿・検品・判断の質、
            # D-117 の頭の見張り）を回す。柱を入れた時（§17.8）に写し落としていた。極端な値（D-055 の線と判断ごとの確率）は自己対戦の率で見て、
            # 知らせるだけ（門の形でも extreme.jsonl を書く。門の形の D-055 の判定〔curriculum〕は今までどおり）
            self.side_evals(cand, upd, name)
            self.heads(upd)
            if m is not None:
                self.extreme(m, upd, name)
            path.unlink()
            return None
        opps: list[Player] = []
        best_meta = self.run / "best.json"
        best = json.loads(best_meta.read_text(encoding="utf-8")) if best_meta.exists() else None
        if best is not None:
            opps.append(Player(best["name"], load_model(self.run / "best.pt", self.dev)))
        mem = sorted((self.run / "memorial").glob("v*.pt")) if (self.run / "memorial").exists() else []
        seen = {p.name for p in opps}
        for mp in mem[::-1][: cfg.eval.memorials]:
            mn = f"u{int(mp.stem[1:8]):07d}"
            if mn not in seen and mn != name:
                opps.append(Player(mn, load_model(mp, self.dev)))
                seen.add(mn)
        # D-079：段を切り替えたときだけ、前の段の最良のモデルと1回対局させる（u0 の次の評価）
        pb = cfg.eval.prev_best
        if pb and upd > 0 and not any(r["b"] == cfg.eval.prev_best_name for r in read_jsonl(self.run / "pairs.jsonl")):
            opps.append(Player(cfg.eval.prev_best_name, load_model(Path(pb), self.dev)))
        # D-141：基準のモデルとも毎回打つ（今の最良と同じなら重ねない）
        if cfg.eval.reference and cfg.eval.reference_name not in {p.name for p in opps}:
            opps.append(Player(cfg.eval.reference_name, load_model(Path(cfg.eval.reference), self.dev)))
        opps.append(Player("rulebot", None))
        # D-120：デュプリケートをやめるときは、評価ごとに新しい牌山（eval.seed ＋ 更新の番号の名前空間）
        wb = None if cfg.eval.duplicate else cfg.eval.seed + upd
        by_mode = {
            m: play_duplicate(cfg, cand, opps, cfg.eval.walls, self.dev, cfg.eval.seed + upd, greedy=(m == "greedy"), wall_base=wb,
                              duplicate=cfg.eval.duplicate)
            for m in self.modes
        }
        res = by_mode[self.primary]
        for m, rm in by_mode.items():
            for o, r in rm.items():
                self.pairs_log.append({"a": name, "b": o, "update": upd, "mode": m, **r["pairs"]})
        all_pairs = read_jsonl(self.run / "pairs.jsonl")
        # mode のない行は selection を分ける前の評価（抽選）
        ratings_by_mode = {m: fit([r for r in all_pairs if r.get("mode", "sample") == m]) for m in self.modes}
        ratings = ratings_by_mode[self.primary]
        key = self.key
        if cfg.eval.adopt == "noninferior":
            # D-114：最新が今の最良より許容幅を超えて悪くなければ採用（着順は小さいほど良い）
            became_best = best is None or (
                best["name"] in res and noninferior(res[best["name"]]["metrics"][key], cfg.eval.noninferior_margin, key == "avg_rank")
            )
        else:
            became_best = best is None or (best["name"] in res and significant(res[best["name"]]["metrics"][key]))
        gate = gate_of(best["name"] if best else None, key, res) if cfg.eval.gate else None
        if gate is not None:
            # §9.4：gate のある行の became_best は「門で前の最良に有意に勝って置き換えた」（＝ gate.won）
            became_best = gate["won"]
        row = {
            "update": upd,
            "candidate": name,
            "time": time.time(),
            "seconds": time.time() - t0,
            "walls": cfg.eval.walls,
            "best_before": best["name"] if best else None,
            "became_best": became_best,
            **({"gate": gate} if gate is not None else {}),
            **({"stage_name": cfg.reward.stage_name} if cfg.reward.stage_name else {}),
            "mode": self.primary,
            "results": res,
            "results_by_mode": {m: r for m, r in by_mode.items() if m != self.primary},
            "rating": ratings.get(name),
            "rating_by_mode": {m: r.get(name) for m, r in ratings_by_mode.items()},
            "required_walls": {
                o: {
                    "hora_rate_0.01": required_walls(r["metrics"]["hora_rate"]["sd_per_wall"], 0.01),
                    "avg_rank_0.05": required_walls(r["metrics"]["avg_rank"]["sd_per_wall"], 0.05),
                    "score_delta_200": required_walls(r["metrics"]["score_delta"]["sd_per_wall"], 200.0),
                }
                for o, r in res.items()
            },
        }
        self.eval_log.append(row)
        if became_best:
            shutil.copyfile(path, self.run / "best.pt")
            best_meta.write_text(json.dumps({"name": name, "update": upd}), encoding="utf-8")
        self.rating_log.append(
            {"update": upd, "time": time.time(), "mode": self.primary, "ratings": ratings, "by_mode": ratings_by_mode}
        )
        if cfg.eval.lineage_runs:
            lp, links = lineage_pairs(self.run, cfg.eval.lineage_runs)
            lin = {m: fit([r for r in lp if r.get("mode", "sample") == m]) for m in self.modes}
            self.lineage_log.append(
                {
                    "update": upd,
                    "time": time.time(),
                    "candidate": qualify(cfg.name, name),
                    "mode": self.primary,
                    "runs": [json.loads((Path(x) / "config.json").read_text(encoding="utf-8"))["name"] for x in cfg.eval.lineage_runs] + [cfg.name],
                    "links": links,
                    "ratings": lin[self.primary],
                    "by_mode": lin,
                }
            )
        self.side_evals(cand, upd, name, behavior=True)
        self.heads(upd)
        self.curriculum(row)
        path.unlink()
        return row

    def side_evals(self, cand: Player, upd: int, name: str, behavior: bool = False) -> None:
        """門の形と柱の形の両方で回す記録：判断の質（D-107）・予測の評価（deal_in_eval）・打ち方の指標（D-088）と極端な値の見張り（G1。
        門の形だけここで、柱の形は呼ぶ側で）・予測の通信簿（D-134）・予測の検品（D-156）。どれも設定の数が 0 なら回さない"""
        cfg = self.cfg
        if cfg.eval.quality_per_kind and upd % cfg.eval.quality_every == 0:
            self.quality(cand, upd, name)
        has_pred = getattr(cand.model, "predict", None) is not None or getattr(cand.model, "predict2", None) is not None
        if cfg.eval.predict_games and has_pred:
            from .predict import deal_in_eval

            t0 = time.time()
            r = deal_in_eval(cand.model, cfg, cfg.eval.predict_games, cfg.eval.seed + 11_000_000, self.dev)
            self.predict_log.append({"update": upd, "candidate": name, "time": time.time(), "seconds": time.time() - t0, **r})
        if behavior and cfg.eval.behavior_games:
            self.extreme(self.behavior(cand, upd, name), upd, name)
        if cfg.eval.predict_card_games and has_pred:
            # D-134：予測の通信簿
            from .predict_card import card

            self.card_log.append({"update": upd, "candidate": name, "time": time.time(),
                                  **card(cand.model, cfg, cfg.eval.predict_card_games, cfg.eval.seed + 13_000_000 + upd, self.dev,
                                         cfg.eval.predict_card_branch_per_kind, cfg.eval.predict_card_reps)})
        if cfg.eval.predict_audit_games and has_pred:
            # D-156：予測のつじつまの検品（決まりごとの破れの割合と大きさ）を predict_audit.jsonl に書く
            from .predict_audit import audit_model

            t0 = time.time()
            r = audit_model(cand.model, cfg, cfg.eval.predict_audit_games, cfg.eval.seed + 14_000_000 + upd, self.dev, "sample")
            JsonlLog(self.run / "predict_audit.jsonl").append({"update": upd, "candidate": name, "time": time.time(),
                                                               "seconds": round(time.time() - t0, 1), **r})

    def extreme(self, m: dict, upd: int, name: str) -> dict:
        """G1（オーナー 2026-12-26）：門・柱の形の極端な値の見張り（extreme.jsonl）。知らせるだけ（STOP は書かない）"""
        from .extreme_watch import check

        row = {"update": upd, "candidate": name, "time": time.time(), "games": m["games"], **check(m, EXTREME)}
        JsonlLog(self.run / "extreme.jsonl").append(row)
        if row["kyoku_flags"] or row["decision_flags"]:
            print(f"*** extreme u{upd}: {'; '.join(row['kyoku_flags'] + row['decision_flags'])} (notice only) ***", flush=True)
        return row

    def heads(self, upd: int) -> None:
        """D-117：前の評価からの更新で、頭ごとの新しい行の損失を割合だけの予測と比べる。2 回続けて悪い頭があれば学習を止める"""
        from .heads_check import judge, should_stop

        hist = read_jsonl(self.run / "heads_eval.jsonl")
        lo = hist[-1]["update"] if hist else -1
        j = judge(read_jsonl(self.run / "stats.jsonl"), lo, upd)
        if not j["heads"]:
            return
        row = {"update": upd, "time": time.time(), **j}
        bad = should_stop([*hist, row], self.cfg.eval.heads_stop_from, self.cfg.eval.heads_start)
        row["stop_heads"] = bad
        self.heads_log.append(row)
        if bad and self.cfg.eval.heads_stop and not (self.run / "STOP").exists():
            (self.run / "STOP").write_text(f"D-117: heads worse than base rate twice at u{upd:07d}: {bad}\n", encoding="utf-8")
            print(f"*** D-117: wrote STOP ({bad} worse than the base-rate prediction twice) ***", flush=True)

    def behavior(self, cand: Player, upd: int, name: str) -> dict:
        """D-088：候補同士の自己対戦（抽選、評価の牌山の名前空間）で、立直・聴牌の取り方・ポン・守りの指標を測る"""
        from .measure import Acts, behavior_row, run as measure_run

        cfg = self.cfg
        t0 = time.time()
        probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
        m = measure_run(cand.model, cfg, cfg.eval.behavior_games, cfg.eval.seed + 7_000_000, (), Acts(getattr(probe, "num_actions", 325)), probe.policy_layout, self.dev)
        self.behavior_log.append(
            {"update": upd, "candidate": name, "time": time.time(), "seconds": time.time() - t0,
             "games": m["games"], "mode": "sample", **behavior_row(m)}
        )
        return m

    def kita_watch(self, cand: Player, upd: int) -> dict:
        """D-124：北抜きの見送りの割合（立直中・聴牌・聴牌でない）と、北抜きの判断だけの判断の質（D-107 と同じ測り方）。自己対戦（抽選）"""
        from .quality import collect as q_collect, summarize as q_summarize

        cfg = self.cfg
        t0 = time.time()
        seed = cfg.eval.light_seed + 50_000_000 + upd
        skip: dict = {}
        decs, counts = q_collect(cand.model, cfg, cfg.eval.kita_watch_games, seed, cfg.eval.kita_watch_per_kind, cfg.eval.quality_reps,
                                 self.dev, np.random.default_rng(seed), kinds=("kita",), kita_skip=skip)
        q = q_summarize(decs, cfg.eval.quality_reps).get("kita", {})
        return {"seconds": time.time() - t0, "skip": {k: {**v, "rate": v["skipped"] / v["opportunities"] if v["opportunities"] else None}
                                                     for k, v in sorted(skip.items())},
                "quality": q, "taken": counts["taken"]["kita"]}

    def quality(self, cand: Player, upd: int, name: str) -> None:
        """D-107：判断の質（判断の種類ごと、差の大きさの区切りごとに期待値の高い方を選んだ割合。mjrl.quality と同じ測り方）"""
        from .quality import collect as q_collect, summarize as q_summarize

        cfg = self.cfg
        t0 = time.time()
        rng = np.random.default_rng(cfg.eval.seed + 9_000_000)
        decs, counts = q_collect(cand.model, cfg, max(2000, cfg.eval.quality_per_kind * 20), cfg.eval.seed + 9_000_000,
                                 cfg.eval.quality_per_kind, cfg.eval.quality_reps, self.dev, rng)
        self.quality_log.append({"update": upd, "candidate": name, "time": time.time(), "seconds": time.time() - t0,
                                 "reps": cfg.eval.quality_reps, "counts": counts, "quality": q_summarize(decs, cfg.eval.quality_reps)})

    def curriculum(self, row: dict) -> None:
        """D-055 の目安に達したかの判定（切り替えはしない。D-056）"""
        stage = self.cfg.reward.stage
        res = row["results"]
        rb = res["rulebot"]["metrics"]
        hist = read_jsonl(self.run / "eval.jsonl")
        last3 = hist[-3:]
        ev = self.cfg.eval
        if getattr(ev, "light_every", 0):
            # D-114：直近 growth_evals 回の軽い評価の傾きの 95% 区間の上端が、意味のある伸び（growth_span 更新で growth_min）より小さい
            # （growth_modes の全部で）。「傾きが有意に 0 より大きくない」では判定しない
            lr = read_jsonl(self.run / "light.jsonl")
            g = {m: growth(lr, self.growth_key, m, ev.growth_evals, ev.growth_span) for m in ev.growth_modes}
            plateau = all(x is not None and x["ci95"][1] < ev.growth_min for x in g.values())
            cond_growth = {"growth": g, "growth_min": ev.growth_min}
        else:
            # 伸びが止まった：直近3回の評価で、候補が直近の最良のモデルに有意に勝てなかった
            plateau = len(last3) == 3 and all(
                h["best_before"] is not None and not h["became_best"] for h in last3
            )
            cond_growth = {}
        flags = []
        for m, (lo, hi) in EXTREME.items():
            v = rb[m]["a"]
            if not (lo <= v <= hi):
                flags.append(f"{m}={v:.4f} outside [{lo}, {hi}]")
        cond: dict = {"plateau_last3": plateau, "not_extreme": not flags, "extreme_flags": flags, **cond_growth}
        if getattr(ev, "gate", ""):
            # CURRICULUM_V2 §9.3・§9.4：過去の自分に gate_streak 回続けて勝てず、最短の更新が済んだら次へ（RuleBot の門は使わない。RuleBot との結果は記録だけ）
            cond["no_win_streak"] = gate_streak(hist)
            cond["min_updates_done"] = row["update"] >= ev.gate_min_updates
            cond["gate_streak_needed"] = ev.gate_streak
            reached = cond["no_win_streak"] >= ev.gate_streak and cond["min_updates_done"]
            target = {"1a": "1b", "1b": "2", "f1": "f2"}[stage]
        elif stage == "1a":
            # D-060：RuleBot の和了率を上回ることは目安から外した（参考として記録だけする）
            cond["hora_above_rulebot"] = significant(rb["hora_rate"])
            reached = plateau and not flags
            target = "1b"
        elif stage == "1b":
            cond["score_delta_plateau"] = plateau
            # D-132：①-b の報酬で RuleBot に負けていない（非劣性。着順は使わない）。そのままの点数の収支と着順は参考として記録する
            cond["reward_1b_noninferior_to_rulebot"] = noninferior(rb["reward_1b"], ev.noninferior_margin)
            cond["score_delta_vs_rulebot"] = rb["score_delta"]["diff"]
            cond["rating_above_rulebot"] = rb["avg_rank"]["ci95"][1] < 0
            cond["deal_in_within_rulebot_plus_3pt"] = rb["deal_in_rate"]["a"] <= rb["deal_in_rate"]["b"] + 0.03
            reached = plateau and cond["reward_1b_noninferior_to_rulebot"] and not flags
            target = "2"
        elif stage == "2":
            # D-132・D-139：② の報酬の伸びが止まった、RuleBot に着順で勝つ（必要条件）、D-141 の基準のモデルに着順で負けていない（非劣性）。
            # 放銃率（RuleBot ＋3 ポイント以下か）は記録だけ（D-139：着順の差が放銃の損を含んで測っている）
            cond["reward_2_plateau"] = plateau
            cond["rank_beats_rulebot"] = rb["avg_rank"]["ci95"][1] < 0
            cond["deal_in_within_rulebot_plus_3pt"] = rb["deal_in_rate"]["a"] <= rb["deal_in_rate"]["b"] + 0.03
            cond["reward_2_vs_rulebot"] = rb["reward_2"]["diff"]
            ref = self.cfg.eval.reference_name
            if self.cfg.eval.reference:
                rr = row["results"].get(ref)
                # 候補が基準のモデルそのもの（u0）なら対局しないので負けていない
                cond["rank_noninferior_to_reference"] = rr is None or noninferior(rr["metrics"]["avg_rank"], self.cfg.eval.noninferior_margin, True)
                cond["rank_vs_reference"] = rr["metrics"]["avg_rank"]["diff"] if rr else None
            reached = plateau and cond["rank_beats_rulebot"] and cond.get("rank_noninferior_to_reference", True) and not flags
            target = "3"
        elif stage == "3":
            # ③ の目安（オーナー 2026-12-10、D-139 と同じ考え方）：半荘の伸びが止まり（直近 3 回の重い評価で最良が更新されない）、RuleBot に着順で
            # 有意に勝ち、③ を始める前のモデル（基準、eval.reference）に着順で負けていない（非劣性）
            cond["hanchan_plateau"] = plateau
            cond["rank_beats_rulebot"] = rb["avg_rank"]["ci95"][1] < 0
            ref = self.cfg.eval.reference_name
            rr = row["results"].get(ref) if self.cfg.eval.reference else None
            cond["rank_noninferior_to_reference"] = rr is None or noninferior(rr["metrics"]["avg_rank"], self.cfg.eval.noninferior_margin, True)
            cond["rank_vs_reference"] = rr["metrics"]["avg_rank"]["diff"] if rr else None
            reached = plateau and cond["rank_beats_rulebot"] and cond["rank_noninferior_to_reference"] and not flags
            target = "done"
        else:
            cond["beats_rulebot"] = significant(rb["reward"])
            # D-097：放銃率が RuleBot ＋3 ポイント以下（D-082 から移した）
            cond["deal_in_within_rulebot_plus_3pt"] = rb["deal_in_rate"]["a"] <= rb["deal_in_rate"]["b"] + 0.03
            reached = cond["beats_rulebot"] and cond["deal_in_within_rulebot_plus_3pt"] and plateau and not flags
            target = "3"
        out = {"update": row["update"], "stage": stage, "target": target, "reached": reached, "conditions": cond, "time": time.time(),
               **({"stage_name": sn} if (sn := getattr(self.cfg.reward, "stage_name", "")) else {})}
        self.cur_log.append(out)
        if reached and self.cfg.eval.stop_training_on_gate and not (self.run / "STOP").exists():
            # D-072：目安に達したら学習を止める（段の切り替えはしない、D-056）
            (self.run / "STOP").write_text(f"gate reached at {row['candidate']}\n", encoding="utf-8")
            print(f"*** wrote STOP (eval.stop_training_on_gate) at {row['candidate']} ***", flush=True)
        if reached:
            print(f"*** curriculum: stage {stage} -> {target} criteria reached at {row['candidate']} (D-056: not switching) ***", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--once", action="store_true", help="待っているモデルを評価したら終わる")
    ap.add_argument("--walls", type=int)
    ap.add_argument("--poll", type=float, default=20.0)
    a = ap.parse_args()
    # 学習のプロセスが設定（config.json）を書くまで待つ
    while not (Path(a.run) / "config.json").exists():
        time.sleep(2)
    ev = Evaluator(Path(a.run), a.walls)
    # オーナー 2026-12-29：評価のプロセスは自分を Idle にする（学習・ほかのセッションの push の検査に譲る）。記録は eval_proc.jsonl と標準出力
    prio = set_idle_priority() if ev.cfg.eval.priority == "idle" else "unchanged"
    info = {"event": "eval_process", "pid": os.getpid(), "priority": prio, "threads": ev.threads, "env_threads": ev.cfg.env.threads,
            "torch_threads": torch.get_num_threads(), "time": time.time()}
    JsonlLog(Path(a.run) / "eval_proc.jsonl").append(info)
    print(json.dumps(info, ensure_ascii=False), flush=True)
    while True:
        p = ev.pending()
        if not p:
            if a.once:
                return
            if (Path(a.run) / "STOP_EVAL").exists():
                return
            time.sleep(a.poll)
            continue
        r = ev.evaluate(p[0])
        if r is None:
            continue
        rb = r["results"]["rulebot"]["metrics"]
        print(
            f"eval {r['candidate']}: rating={r['rating']:.0f} best={r['became_best']} "
            f"hora a={rb['hora_rate']['a']:.4f} rulebot={rb['hora_rate']['b']:.4f} "
            f"avg_rank a={rb['avg_rank']['a']:.3f} ({r['seconds']:.0f}s)",
            flush=True,
        )
        for m, rm in r["results_by_mode"].items():
            g = rm["rulebot"]["metrics"]
            print(
                f"  [{m}] rating={r['rating_by_mode'][m]:.0f} hora a={g['hora_rate']['a']:.4f} "
                f"rulebot={g['hora_rate']['b']:.4f} avg_rank a={g['avg_rank']['a']:.3f}",
                flush=True,
            )


if __name__ == "__main__":
    main()
