"""配信用の牌譜を作るサーバー（D-125・D-126、docs/spec/STREAM_GEN.md）。

学習とは別のプロセスで、実験の最新のチェックポイントを CPU で読み、1 局ごとに新しい牌山で打った牌譜（全情報版）と注釈を作り置きして、
127.0.0.1 の HTTP で渡す。

  uv run python -m mjrl.stream_gen serve --run runs/s1b5 [--out stream] [--port 8790] [--threads 2] [--prefill 3]
  uv run python -m mjrl.stream_gen stop [--out stream]

- `serve` は見張り役（子のプロセスが落ちたら立ち上げ直す）と子（サーバー本体）の 2 つのプロセスで動き、PID を <out>/pids.json に書く
- 牌山の種：`game_seed(STREAM_SEED, 通し番号)`。通し番号は <out>/state.json に、打つ前に進めて書く（再起動しても重ならない）
- 返す内容にパスを入れない（エラーの文もパスを伏せる）
- D-143：渡すのは今の実験（--run）の、今のモデルから --max-lag 更新以内のモデルで打った作り置きだけ（前の実験の局・古いモデルの局は
  保存のフォルダに残すが渡さない）
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import threading
import time
import traceback
from dataclasses import dataclass, field
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import mj_py
import numpy as np
import torch

from . import checkpoint
from .config import Config, from_dict
from .diagnose import load_any, model_from_dict
from .model import dims_of, x_env_kw
from .rollout import TENSOR_KEYS, forward, to_device

# 牌山の種の名前空間（学習 game_seed(env.seed, i)・samples game_seed(777, i)／game_seed(777 ^ FRESH_NS, i)・評価 eval_seed(…) と別）
STREAM_SEED = 0x5354_5245_414D_4744  # "STREAMGD"
# 牌譜の game_id の前の部分（mjpy-<これ>-<通し番号>）
STREAM_LABEL = 9090
ACTION_INDEX = {nm: i for i, nm in enumerate(mj_py.action_names())}
STAGE_LABEL = {"1a": "①-a", "1b": "①-b", "2": "②", "3": "③"}


def stage_label(reward) -> str:
    """画面に出す段の名前：設定の stage_name（新①〜⑨、CURRICULUM_V2）があればそれ、なければ stage から（旧の実験）"""
    return reward.stage_name or STAGE_LABEL.get(reward.stage, reward.stage)


# 新しい出力の場所の通し番号の始まり（案 B）：[COUNTER_BASE_LO, COUNTER_BASE_HI) から一様に。1 つの場所は 1 日 1 万局でも 2^20 局は何百年も先なので、
# 2 つの場所の通し番号の範囲が重なる確率は、ほぼ（場所の数の 2 乗）× 2^21 ÷ 2^40 で無視できる
COUNTER_BASE_LO = 1 << 20
COUNTER_BASE_HI = 1 << 40


def new_counter_base() -> int:
    import secrets

    return COUNTER_BASE_LO + secrets.randbelow(COUNTER_BASE_HI - COUNTER_BASE_LO)


def wall_seed(counter: int) -> int:
    return int(mj_py.game_seed(STREAM_SEED, int(counter)))


def scrub(msg: str) -> str:
    """エラーの文からパス・ユーザー名を伏せる"""
    msg = re.sub(r"[A-Za-z]:[\\/][^\s'\"]*", "<path>", msg)
    msg = re.sub(r"(?<![\w.])/(?:Users|home|tmp|mnt)/[^\s'\"]*", "<path>", msg)
    return msg[-2000:]


def atomic_write(path: Path, text: str) -> None:
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


@dataclass
class Seat:
    """席の打ち手の決め方：latest（実験の最新）・rulebot・snap:<更新>（実験の models/snap_u*.pt）"""

    spec: str
    label: str = ""
    model: object = None
    update: int | None = None


@dataclass
class GenState:
    model_label: str = ""
    model_update: int | None = None
    model_file: str = ""
    generated: int = 0
    last_generated_at: str | None = None
    last_error: dict | None = None
    seconds_recent: list = field(default_factory=list)
    model_weights: str = ""  # "ema"（評価・採用と同じ重み）・"model"（EMA のないチェックポイントの学習中の重み）
    ranker_from: str | None = None  # 着順の予測を読んだファイル（③ の半荘でなく予測を使わない時は None）


class Generator:
    def __init__(self, run: Path, out: Path, seats: list[str], modes: list[str], threads: int, keep: int, min_ckpt_age: float = 2.0,
                 predict_detail: bool = True, max_lag: int = 0, rules: str | None = None):
        torch.set_num_threads(max(1, threads))
        self.run = run
        self.out = out
        self.games = out / "games"
        self.games.mkdir(parents=True, exist_ok=True)
        self.cfg: Config = from_dict(json.loads((run / "config.json").read_text(encoding="utf-8")))
        if rules:
            # --rules（2026-12-18、オーナーの決定）：古いモデルの間は凍結の名前（tenhou-sanma-v1）で打つ。着順の予測の局の後の計算も同じ名前に
            old = self.cfg.env.rules
            self.cfg.env.rules = rules
            if self.cfg.model.rank_rules == old:
                self.cfg.model.rank_rules = rules
        self.run_name = self.cfg.name
        self.modes = modes
        self.keep = keep
        self.min_ckpt_age = min_ckpt_age
        self.predict_detail = predict_detail
        self.max_lag = max_lag
        e = self.cfg.env
        self.n = 3 if "sanma" in e.rules else 4
        probe = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides())
        self.dims = dims_of(probe)
        if len(seats) != self.n:
            raise ValueError(f"seats: {self.n} 席分が要る（{seats}）")
        self.seats = [Seat(s) for s in seats]
        self.st = GenState()
        self.lock = threading.Lock()
        self.cv = threading.Condition(self.lock)
        self.counter = self._load_counter()
        self.latest = None  # (model, update, file name)
        # 版を決めて流す（オーナー 2026-12-24）：モデルの席が全部同じ snap:<N> なら、着順の予測と meta もその版（ckpt/u<N>.pt）から取り、
        # 最新のチェックポイントには読み替えない。作り置きもその版の局だけを渡す
        specs = {s.spec for s in self.seats if s.spec != "rulebot"}
        self.pin = int(next(iter(specs))[5:]) if len(specs) == 1 and next(iter(specs)).startswith("snap:") else None
        # ③ の着順の予測（チェックポイントの stage3 の版。注釈の rank に使う。半荘で ③ の実験だけ、2026-12-10）
        self.ranker = None

    # ---- 通し番号（牌山の種）
    def _load_counter(self) -> int:
        """続きの通し番号。出力の場所を初めて作る時（state.json も保存した局もない）は、始まりを乱数で決めて state.json に残す
        （counter_base、2026-12-25 オーナーの案 B：別の出力の場所〔段ごとの stream_<名前>〕が同じ牌山の並びを繰り返さない）。
        前からある場所（counter_base のない state.json）は今までどおり続きから"""
        c = None
        self.counter_base = None
        sp = self.out / "state.json"
        if sp.exists():
            st = json.loads(sp.read_text(encoding="utf-8"))
            c = int(st["next_counter"])
            self.counter_base = st.get("counter_base")
        # state.json が古くても、保存済みの局より後から数える
        for p in self.games.glob("*.meta.json"):
            try:
                c = max(c or 0, int(json.loads(p.read_text(encoding="utf-8"))["counter"]) + 1)
            except (ValueError, KeyError, OSError):
                continue
        if c is None:
            c = self.counter_base = new_counter_base()
            atomic_write(sp, json.dumps({"next_counter": c, "counter_base": c}))
        return c

    def mode_of(self, counter: int) -> str:
        """その局の打ち方：(通し番号 − counter_base) % 打ち方の数（オーナー 2026-12-26）。出力の場所ごとに打ち方の一覧の 1 つ目
        （最大確率）から始まり、起動し直しても続きの並びが途切れない。counter_base のない前からの場所は今までどおり通し番号で選ぶ。
        前は通し番号だけで選んでいたので、案 B の乱数の始まりが奇数だと確率どおりの打ち方から始まった（牌山の種は変えない）"""
        base = 0 if self.counter_base is None else int(self.counter_base)
        return self.modes[(int(counter) - base) % len(self.modes)]

    def _reserve(self) -> int:
        c = self.counter
        self.counter += 1
        atomic_write(self.out / "state.json", json.dumps({"next_counter": self.counter, "counter_base": self.counter_base}))
        return c

    # ---- モデル
    def load_pinned(self) -> None:
        """snap:<N> の版を読む：席の重みは models/snap_u<N>.pt（学習が EMA の重みを書く）、着順の予測は ckpt/u<N>.pt（なければ ckpt_eval/u<N>.pt）"""
        n = self.pin
        snap = self.run / "models" / f"snap_u{n:07d}.pt"
        m, upd = load_any(snap, self.cfg, self.dims)
        m.eval()
        ck = next((p for p in (self.run / "ckpt" / f"u{n:07d}.pt", self.run / "ckpt_eval" / f"u{n:07d}.pt") if p.exists()), None)
        if ck is None:
            if needs_ranker(self.cfg):
                raise FileNotFoundError(f"snap:{n}: ckpt/u{n:07d}.pt も ckpt_eval/u{n:07d}.pt もない（着順の予測をその版から取れない）")
            self.ranker = None
        else:
            self.ranker = load_ranker_from(torch.load(ck, map_location="cpu", weights_only=False), self.cfg, self.n)
        upd = n if upd is None else upd
        for s in self.seats:
            if s.spec == f"snap:{n}":
                s.model, s.update, s.label = m, upd, f"{self.run_name}@u{upd}"
        self.latest = (m, upd, snap.name)
        with self.lock:
            self.st.model_label = f"{self.run_name}@u{upd}"
            self.st.model_update = upd
            self.st.model_file = snap.name
            self.st.model_weights = "ema"
            self.st.ranker_from = None if self.ranker is None else ck.name

    def refresh_model(self) -> None:
        """実験の最新のチェックポイント（書き終わったもの）に読み替える。読めなければ前のモデルのまま。
        版を決めている時（snap:<N>）は、最初に 1 回その版を読むだけ"""
        if self.pin is not None:
            if self.latest is None:
                self.load_pinned()
            return
        ck = checkpoint.latest(self.run / "ckpt")
        if ck is None:
            if self.latest is None:
                raise FileNotFoundError("no checkpoint yet")
            return
        if self.latest is not None and self.latest[2] == ck.name:
            return
        # 書き終わった直後は次の局で読む（0 なら待たない。ファイルの時刻は丸めで今より少し先になることがあるので、0 のときは比べない）
        if self.min_ckpt_age > 0 and time.time() - ck.stat().st_mtime < self.min_ckpt_age:
            return
        try:
            d = torch.load(ck, map_location="cpu", weights_only=False)
            # latest も EMA の重みで打つ（評価・採用と同じ重み。オーナー 2026-12-24）。EMA のないチェックポイントは学習中の重み
            dw, weights = stream_weights(d)
            m, upd = model_from_dict(dw, self.cfg, self.dims, source=str(ck))
            m.eval()
            self.ranker = load_ranker_from(d, self.cfg, self.n)
            self.latest = (m, upd, ck.name)
            with self.lock:
                self.st.model_label = f"{self.run_name}@u{upd}"
                self.st.model_update = upd
                self.st.model_file = ck.name
                self.st.model_weights = weights
                self.st.ranker_from = None if self.ranker is None else ck.name
        except Exception as ex:  # noqa: BLE001
            self.error(f"checkpoint {ck.name} not loaded, keeping previous model: {ex!r}")
            if self.latest is None:
                raise

    def seat_players(self) -> list[Seat]:
        out = []
        for s in self.seats:
            if s.spec == "latest":
                m, upd, _ = self.latest
                out.append(Seat("latest", f"{self.run_name}@u{upd}", m, upd))
            elif s.spec == "rulebot":
                out.append(Seat("rulebot", "rulebot"))
            elif s.spec.startswith("snap:"):
                if s.model is None:
                    u = int(s.spec[5:])
                    s.model, s.update = load_any(self.run / "models" / f"snap_u{u:07d}.pt", self.cfg, self.dims)
                    s.label = f"{self.run_name}@u{s.update if s.update is not None else u}"
                out.append(s)
            else:
                raise ValueError(f"seat spec {s.spec!r}")
        return out

    def error(self, msg: str) -> None:
        with self.lock:
            self.st.last_error = {"time": now_iso(), "message": scrub(msg)}

    # ---- 1 局
    def play_one(self) -> dict:
        self.refresh_model()
        players = self.seat_players()
        counter = self._reserve()
        mode = self.mode_of(counter)
        seed = wall_seed(counter)
        t0 = time.time()
        log, annots = play_game(self.cfg, players, mode, counter, seed, self.n, self.predict_detail, self.ranker)
        secs = time.time() - t0
        gid = mj_py.log_game_id(STREAM_LABEL, counter)
        stem = f"{gid}.{mode}"
        meta = {"game_id": gid, "counter": counter, "wall_seed": f"{seed:#x}", "selection": mode,
                "model": players[0].label if players[0].spec != "rulebot" else self.st.model_label,
                "run": self.run_name, "model_update": self.latest[1], "model_file": self.latest[2],
                "model_weights": self.st.model_weights, "ranker_from": self.st.ranker_from,
                "players": [p.label for p in players], "stage": self.cfg.reward.stage,
                "stage_label": stage_label(self.cfg.reward),
                "created_at": now_iso(), "seconds": round(secs, 3), "served_at": None}
        (self.games / f"{stem}.mjlog.jsonl").write_text(log, encoding="utf-8")
        (self.games / f"{stem}.annot.jsonl").write_text("".join(json.dumps(a, ensure_ascii=False) + "\n" for a in annots), encoding="utf-8")
        atomic_write(self.games / f"{stem}.meta.json", json.dumps(meta, ensure_ascii=False))
        with self.lock:
            self.st.generated += 1
            self.st.last_generated_at = meta["created_at"]
            self.st.seconds_recent = (self.st.seconds_recent + [secs])[-20:]
        self.prune()
        return meta

    # ---- 作り置き
    def metas(self) -> list[dict]:
        out = []
        for p in self.games.glob("*.meta.json"):
            try:
                out.append(json.loads(p.read_text(encoding="utf-8")))
            except (ValueError, OSError):
                continue
        return sorted(out, key=lambda m: m["counter"])

    def classify(self, m: dict) -> str:
        """まだ渡していない作り置きの分け方（D-143）："ready"（渡す候補）・"other_run"（今の --run と違う実験）・"old_model"（今のモデルより
        max_lag 更新を超えて古い、またはモデルをまだ読んでいない）。D-143 より前の作り置きは run・model_update の欄がないので、model の
        ラベル（"<実験>@u<更新>"）から読む"""
        run, upd = meta_run_update(m)
        if run != self.run_name:
            return "other_run"
        cur = self.latest
        if cur is None:
            return "old_model"
        if self.pin is not None:
            # 版を決めている時は、その版・そのファイルの局だけ
            return "ready" if upd == cur[1] and m.get("model_file") == cur[2] else "old_model"
        if upd is None or cur[1] is None:
            return "ready" if m.get("model_file") == cur[2] else "old_model"
        return "ready" if upd >= cur[1] - self.max_lag else "old_model"

    def unserved(self) -> dict[str, list[dict]]:
        out: dict[str, list[dict]] = {"ready": [], "other_run": [], "old_model": []}
        for m in self.metas():
            if m["served_at"] is None:
                out[self.classify(m)].append(m)
        return out

    def ready(self) -> list[dict]:
        return self.unserved()["ready"]

    def take(self) -> dict | None:
        """渡す候補のうち、一番新しいモデルの、一番古い局を渡す（渡した印を付ける）。候補がなければ None（D-143）"""
        with self.lock:
            r = self.ready()
            if not r:
                return None
            m = min(r, key=lambda x: (-(meta_run_update(x)[1] or 0), x["counter"]))
            stem = f"{m['game_id']}.{m['selection']}"
            m["served_at"] = now_iso()
            atomic_write(self.games / f"{stem}.meta.json", json.dumps(m, ensure_ascii=False))
            self.cv.notify_all()
        log = (self.games / f"{stem}.mjlog.jsonl").read_text(encoding="utf-8")
        ann = (self.games / f"{stem}.annot.jsonl").read_text(encoding="utf-8")
        return {**{k: v for k, v in m.items() if k != "seconds"},
                "mjlog": [json.loads(x) for x in log.splitlines() if x.strip()],
                "annot": [json.loads(x) for x in ann.splitlines() if x.strip()]}

    def prune(self) -> None:
        """保存する局の数を keep 以下にする（古いものから。渡したものを先に消す）"""
        ms = self.metas()
        extra = len(ms) - self.keep
        if extra <= 0:
            return
        order = [m for m in ms if m["served_at"] is not None] + [m for m in ms if m["served_at"] is None]
        for m in order[:extra]:
            stem = f"{m['game_id']}.{m['selection']}"
            for suf in (".meta.json", ".mjlog.jsonl", ".annot.jsonl"):
                (self.games / f"{stem}{suf}").unlink(missing_ok=True)

    def status(self) -> dict:
        u = self.unserved()
        with self.lock:
            s = self.st
            return {"model": s.model_label or None, "model_update": s.model_update, "stage": self.cfg.reward.stage,
                    "stage_label": stage_label(self.cfg.reward), "run": self.run_name,
                    "ready": len(u["ready"]), "excluded": len(u["other_run"]) + len(u["old_model"]),
                    "excluded_other_run": len(u["other_run"]), "excluded_old_model": len(u["old_model"]), "max_lag": self.max_lag,
                    "generated": s.generated, "last_generated_at": s.last_generated_at, "last_error": s.last_error,
                    "seconds_per_game_recent": round(float(np.mean(s.seconds_recent)), 3) if s.seconds_recent else None,
                    "selection_cycle": self.modes, "seats": [x.spec for x in self.seats], **runtime_info(self.ranker is not None, points_outlook(self.cfg))}

    def fill_once(self, prefill: int) -> str:
        """作り置きが prefill より少なければ 1 局作る。例外は記録する。返り値："made"・"full"・"error\""""
        try:
            # 先に新しいチェックポイントを読む（/api/status の model が今のモデルを指し、古いモデルの作り置きが候補から外れる。D-143）
            self.refresh_model()
            if len(self.ready()) >= prefill:
                return "full"
            self.play_one()
            return "made"
        except Exception as ex:  # noqa: BLE001
            self.error(f"{ex!r}\n{traceback.format_exc(limit=3)}")
            return "error"

    def loop(self, prefill: int, stop: threading.Event) -> None:
        """fill_once を繰り返す。満ちていれば頼まれるまで待ち、例外のあとは間を空けて続ける"""
        fails = 0
        while not stop.is_set():
            r = self.fill_once(prefill)
            if r == "made":
                fails = 0
            elif r == "full":
                with self.cv:
                    self.cv.wait(timeout=5.0)
            else:
                fails += 1
                stop.wait(min(60.0, 2.0 ** min(fails, 6)))


def meta_run_update(m: dict) -> tuple[str, int | None]:
    """作り置きの実験の名前と、打ったモデルの更新。欄がなければ model のラベル（"<実験>@u<更新>"）から読む"""
    if "run" in m:
        return m["run"], m.get("model_update")
    label = m.get("model") or ""
    run, sep, upd = label.rpartition("@u")
    if not sep:
        return label, None
    try:
        return run, int(upd)
    except ValueError:
        return run, None


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def runtime_info(ranker: bool, points: bool = False) -> dict:
    """どの Python の環境（と mj-py）で動いているか（2026-12-10：配信のサーバーは専用の環境 .venv-stream で動かす。パスは出さず名前だけ）"""
    built = datetime.fromtimestamp(Path(mj_py.__file__).stat().st_mtime, tz=timezone.utc).isoformat(timespec="seconds")
    has = hasattr(mj_py, "after_kyoku")
    return {"python_env": Path(sys.prefix).name, "mj_py_built_at": built,
            # 2026-12-25（オーナー）：フィーバーの② は点の見込み（value_outlook の unit "points"、着順の予測なし）
            "annotation_extras": ["rank", "value_outlook", "gap"] if ranker and has else (["value_outlook_points", "gap"] if points else [])}


def stream_weights(d: dict) -> tuple[dict, str]:
    """配信で打つ重み：チェックポイントに EMA があれば EMA を d["model"] に置いた写しと "ema"、なければそのままと "model"（学習中の重み）"""
    if d.get("ema") is not None:
        return {**d, "model": d["ema"]}, "ema"
    return d, "model"


def points_outlook(cfg: Config) -> bool:
    """フィーバーの②（報酬 f2 ＝ レーキの後の点 ÷ score_scale、1 局戦）：注釈に点の見込み（rank_forecast.points_annotation）を作る"""
    return cfg.reward.stage == "f2" and cfg.env.length == "single"


def needs_ranker(cfg: Config) -> bool:
    return cfg.reward.stage == "3" and cfg.env.length != "single"


def load_ranker(ck: Path, cfg: Config, n: int):
    """チェックポイントのファイルから（load_ranker_from）"""
    if not needs_ranker(cfg):
        return None
    return load_ranker_from(torch.load(ck, map_location="cpu", weights_only=False), cfg, n)


def load_ranker_from(d: dict, cfg: Config, n: int):
    """チェックポイントの ③ の着順の予測（stage3 の版）。③ の半荘の実験でなければ None（注釈に rank を出さない）。
    学ばせた版がまだなければ版 0（今の持ち点の順位）"""
    if cfg.reward.stage != "3" or cfg.env.length == "single":
        return None
    from .stage3 import NetRankPredictor, RankNet, RuleRankPredictor

    st = d.get("stage3")
    if not st or st.get("net") is None:
        return RuleRankPredictor(n)
    net = RankNet(n, st["hidden"])
    net.load_state_dict(st["net"])
    return NetRankPredictor(net, n, cfg.stage3.start_points, f"u{st['last_retrain']}")


def play_game(cfg: Config, players: list[Seat], mode: str, counter: int, seed: int, n: int, predict_detail: bool = True,
              ranker=None) -> tuple[str, list[dict]]:
    """1 局を打つ（CPU）。注釈は samples と同じ形（モデルの席は確率・価値と、予測の頭があれば `predict`。predict_detail なら全部の候補の
    予測と切る前の読みも、LOG_FORMAT §6.1、D-134）。ranker（③ の着順の予測）があれば候補ごとの半荘の最後の着順の予測 `rank` も"""
    from .predict import annotation
    from .rank_forecast import points_annotation, rank_annotation, vs_chosen
    from .stage3 import KState, Preset

    e = cfg.env
    bots = [p.spec == "rulebot" for p in players]
    env = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=STREAM_LABEL, threads=1, reward=e.reward, record_logs=True,
                       max_events=e.max_events, overrides=e.overrides(), schedule=[(int(counter), int(seed), bots)],
                       player_names=[[p.label for p in players]], **x_env_kw(cfg))
    # 卓の行動の数に合わせた名前（フィーバーの広い行動 370 個。先頭の 325 個は今の名前と同じ。samples.py と同じ形、オーナー 2026-12-24）
    from .model import action_names_for

    an = np.array(action_names_for(int(getattr(env, "num_actions", len(ACTION_INDEX)))), dtype=object)
    index = {nm: i for i, nm in enumerate(an)}
    gen = torch.Generator().manual_seed(int(seed) & 0x7FFF_FFFF_FFFF_FFFF)
    annots: list[dict] = []
    log = None
    dev = torch.device("cpu")
    b = env.observe()
    while not env.is_done:
        nrow = len(b["decision_id"])
        if nrow == 0:
            break
        t = to_device(b, TENSOR_KEYS, dev)
        acts = np.zeros(nrow, np.int64)
        for i in range(nrow):
            p = players[int(b["seat"][i])]
            sub = {k: x[i : i + 1] for k, x in t.items()}
            with torch.no_grad():
                out = forward(p.model, sub, False)
            probs = torch.softmax(out.logits.float(), -1)[0]
            a = int(probs.argmax()) if mode == "greedy" else int(torch.multinomial(probs, 1, generator=gen))
            acts[i] = a
            legal = np.nonzero(b["mask"][i])[0]
            row = {"game_id": mj_py.log_game_id(STREAM_LABEL, int(b["game_id"][i])), "kyoku_idx": int(b["kyoku_idx"][i]),
                   "event_idx": int(b["event_idx"][i]), "seat": int(b["seat"][i]), "decision": an[a], "choices": [an[j] for j in legal],
                   "model": p.label, "policy": [[an[j], round(float(probs[j]), 6)] for j in legal],
                   "value": round(float(out.value.float()[0]), 6), "selection": mode}
            pr = annotation(out, 0, a, n, list(an), predict_detail)
            if pr and ranker is not None:
                st = KState.from_row(b["kyoku_start_scores"][i], b["kyoku_start_info"][i], n)
                preset = Preset(tuple(float(x) for x in b["reward_rank_points"][i]), float(b["reward_coef"][i]), int(b["reward_base"][i]))
                ids = [int(x) for x in b["reward_preset_ids"][i]] if "reward_preset_ids" in b else None
                fc = rank_annotation(out, 0, st, int(b["seat"][i]), int(b["kyotaku_now"][i]), e.rules, e.overrides(), ranker, n, preset, ids)
                # LOG_FORMAT §6.1：rank（着順の予測）・value（V の見込みと変化）・gap（各相手との点差の変化の期待値）
                # 2026-12-12（D-166 の 4）：候補の value_outlook に選んだ手との差 vs_chosen_pt（選んだ行動の pt がない行では書かない）
                diff = vs_chosen(fc, a)
                for tgt, j in [(pr, a)] + [(c, index[c["action"]]) for c in pr.get("candidates", [])]:
                    if j in fc:
                        tgt["rank"] = fc[j]["rank"]
                        tgt["value_outlook"] = fc[j]["value"]
                        tgt["gap"] = fc[j]["gap"]
                        if tgt is not pr and j in diff and fc[j]["value"] is not None:
                            tgt["value_outlook"] = {**fc[j]["value"], "vs_chosen_pt": diff[j]}
            elif pr and points_outlook(cfg):
                si = int(b["seat"][i])
                # 古い mj-py には scores_now がない：change_pt は書かない（None）
                moved = float(b["scores_now"][i][si] - b["kyoku_start_scores"][i][si]) if "scores_now" in b else None
                fc = points_annotation(out, 0, n, moved)
                diff = vs_chosen(fc, a)
                for tgt, j in [(pr, a)] + [(c, index[c["action"]]) for c in pr.get("candidates", [])]:
                    if j in fc:
                        tgt["value_outlook"] = dict(fc[j]["value"])
                        tgt["gap"] = fc[j]["gap"]
                        if tgt is not pr and j in diff:
                            tgt["value_outlook"]["vs_chosen_pt"] = diff[j]
                if "value_outlook" in pr:
                    # 確かめの欄：選んだ行の価値 × score_scale（局の点の見込み。候補ごとには出ない）
                    pr["value_outlook"]["value_points"] = round(float(out.value.float()[0]) * float(cfg.reward.score_scale), 1) + 0.0
            if pr:
                row["predict"] = pr
            annots.append(row)
        b = env.step(b["decision_id"], acts)
        for f in b["finished"]:
            log = f["log_jsonl"]
            for d in f["bot_decisions"]:
                annots.append({"game_id": mj_py.log_game_id(STREAM_LABEL, f["game_id"]), "kyoku_idx": d["kyoku_idx"],
                               "event_idx": d["event_idx"], "seat": d["seat"], "decision": d["decision"], "choices": d["choices"],
                               "model": "rulebot", "selection": mode})
    if log is None:
        raise RuntimeError("game did not finish")
    annots.sort(key=lambda r: (r["kyoku_idx"], r["event_idx"], r["seat"]))
    return log, annots


# ---- HTTP
def make_handler(gen: Generator, wait_seconds: float):
    class H(BaseHTTPRequestHandler):
        def _send(self, code: int, obj: dict, extra: dict | None = None) -> None:
            body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Access-Control-Allow-Origin", "*")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:  # noqa: N802
            path = self.path.split("?", 1)[0]
            if path == "/api/status":
                self._send(200, gen.status())
            elif path == "/api/next":
                deadline = time.time() + wait_seconds
                while True:
                    g = gen.take()
                    if g is not None:
                        self._send(200, g)
                        return
                    if time.time() >= deadline:
                        self._send(503, {"status": "not_ready", "retry_after": 5}, {"Retry-After": "5"})
                        return
                    with gen.cv:
                        gen.cv.notify_all()
                    time.sleep(0.5)
            else:
                self._send(404, {"status": "not_found"})

        def log_message(self, fmt, *args) -> None:  # アクセスの記録は出さない（パスを出さない）
            return

    return H


def serve(a) -> None:
    gen = Generator(Path(a.run), Path(a.out), a.seats.split(","), a.modes.split(","), a.threads, a.keep, predict_detail=not a.no_predict_detail,
                    max_lag=a.max_lag, rules=a.rules)
    stop = threading.Event()
    th = threading.Thread(target=gen.loop, args=(a.prefill, stop), daemon=True)
    th.start()
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), make_handler(gen, a.wait))
    try:
        srv.serve_forever(poll_interval=0.5)
    finally:
        stop.set()
        srv.server_close()


def supervise(a, argv: list[str]) -> None:
    """子のプロセス（サーバー本体）を立ち上げ、落ちたら間を空けて立ち上げ直す。PID は <out>/pids.json"""
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    child_args = [sys.executable, "-m", "mjrl.stream_gen", "child", *argv]
    fails: list[float] = []
    while True:
        p = subprocess.Popen(child_args)
        rec = {"supervisor": os.getpid(), "child": p.pid, "started_at": now_iso(), "port": a.port}
        if os.name == "nt":
            # stop の照合に使う作られた時刻（決まりの 8 版 §6：tools/launch_hidden.py --stop と同じ止め方）
            from .watchdog import launch_hidden

            lh = launch_hidden()
            rec |= {"supervisor_created": lh.created_at(os.getpid()), "child_created": lh.created_at(p.pid)}
        atomic_write(out / "pids.json", json.dumps(rec))
        code = p.wait()
        now = time.time()
        fails = [t for t in fails if now - t < 600] + [now]
        with open(out / "restarts.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps({"time": now_iso(), "exit_code": code}) + "\n")
        time.sleep(min(60.0, 2.0 ** min(len(fails), 6)))


def stop_cmd(a) -> bool:
    """pids.json に書いた自分のプロセス（見張り役と子）だけを止める。止め切れたら True。
    Windows（決まりの 8 版 §6、オーナー 2027-01-01）：taskkill /T は使わず、tools/launch_hidden.py --stop と同じ止め方
    （PID と作られた時刻で照合し、作られた時刻が親より後の子だけをたどった木を親から先に 1 つずつ止める）。pids.json に作られた時刻がない
    （この直しの前に起動した）か、照合が通らなければ止めない（pids.json も残す）"""
    pf = Path(a.out) / "pids.json"
    if not pf.exists():
        print("no pids.json")
        return False
    pids = json.loads(pf.read_text(encoding="utf-8"))
    ok_all = True
    if os.name == "nt":
        from .watchdog import launch_hidden

        lh = launch_hidden()
        recs = Path(a.out) / "stop_pids.jsonl"
    for k in ("supervisor", "child"):
        pid = pids.get(k)
        if not pid:
            continue
        if os.name != "nt":
            try:
                os.kill(pid, 15)
                print(f"stopped {k} {pid}")
            except OSError as ex:
                print(f"{k} {pid}: {ex}")
            continue
        created = pids.get(f"{k}_created")
        if created is None:
            print(f"{k} {pid}: pids.json に作られた時刻がないので止めない（この直しの前に起動したもの。tools/launch_hidden.py --stop で止める）")
            ok_all = False
            continue
        if lh.created_at(pid) is None and k == "child":
            print(f"{k} {pid}: もういない（見張り役と一緒に止まった）")
            continue
        with open(recs, "a", encoding="utf-8", newline="\n") as f:
            f.write(json.dumps({"name": k, "pid": pid, "created": created, "at": pids.get("started_at")}) + "\n")
        ok, why = lh.stop(k, recs)
        print(f"{k} {pid}: {why}")
        ok_all = ok_all and ok
    if ok_all:
        pf.unlink(missing_ok=True)
    return ok_all


def check_cmd(a) -> int:
    """入れ替えの前の確かめ（オーナー 2027-01-01 23:10・23:20。8793 の入れ替えで、新しい環境が動かす run の重みを読めなかった）：
    この環境で、--run の一番新しい重み（serve と同じ道。--seats が snap:<N> ならその版）を読み、1 局作れるか。
    作った局は一時のフォルダに書いて消す（--out の作り置き・state.json には触らない）。通れば 0、落ちれば 1 を返し、結果を JSON の 1 行で出す"""
    import tempfile

    with tempfile.TemporaryDirectory(prefix="stream_check_") as tmp:
        try:
            g = Generator(Path(a.run), Path(tmp), a.seats.split(","), a.modes.split(","), a.threads, a.keep, min_ckpt_age=0.0,
                          predict_detail=not a.no_predict_detail, max_lag=a.max_lag, rules=a.rules)
            meta = g.play_one()
        except Exception as ex:  # noqa: BLE001
            print(json.dumps({"ok": False, "run": a.run, "error": scrub(repr(ex))}, ensure_ascii=False), flush=True)
            return 1
    print(json.dumps({"ok": True, "run": a.run, "model": g.st.model_label, "model_file": g.st.model_file, "model_weights": g.st.model_weights,
                      "players": meta.get("players"), **runtime_info(g.ranker is not None, points_outlook(g.cfg))}, ensure_ascii=False), flush=True)
    return 0


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["serve", "child", "stop", "check"])
    ap.add_argument("--run", default="runs/s1b5", help="実験のフォルダ（config.json と ckpt/ を読む）")
    ap.add_argument("--out", default="stream", help="作った牌譜・状態・PID を置くフォルダ（runs/ の実験のフォルダとは別）")
    ap.add_argument("--port", type=int, default=8790)
    ap.add_argument("--threads", type=int, default=2, help="推論に使う CPU のスレッドの数")
    ap.add_argument("--prefill", type=int, default=3, help="作り置きの局の数")
    ap.add_argument("--keep", type=int, default=2000, help="保存しておく局の数の上限（古いものから消す）")
    ap.add_argument("--seats", default="latest,latest,latest", help="席ごとに latest・rulebot・snap:<更新>")
    # D-127：配信の局は最大確率だけ（抽選の局は、見ている人には下手な手に見える）。交互に戻すなら --modes greedy,sample
    ap.add_argument("--modes", default="greedy", help="選び方を局ごとに順に回す（既定は greedy だけ、D-127）")
    ap.add_argument("--no-predict-detail", action="store_true", help="注釈に全部の候補の予測と切る前の読みを書かない（D-134。既定は書く）")
    ap.add_argument("--max-lag", type=int, default=0,
                    help="D-143：今のモデルより何更新古いモデルの作り置きまで渡すか（0 は今のモデルの局だけ。前の実験の局は渡さない）")
    ap.add_argument("--rules", default=None,
                    help="打つルールの名前（既定は実験の config.json の env.rules）。直す前のモデルの間は tenhou-sanma-v1（凍結の名前、SANMA_RULES_FIX_PLAN §2）")
    ap.add_argument("--wait", type=float, default=20.0, help="/api/next で作り置きがないとき待つ秒数（過ぎたら 503）")
    a, rest = ap.parse_known_args()
    if a.cmd == "stop":
        stop_cmd(a)
    elif a.cmd == "check":
        sys.exit(check_cmd(a))
    elif a.cmd == "child":
        serve(a)
    else:
        supervise(a, [x for x in sys.argv[2:]])


if __name__ == "__main__":
    main()
