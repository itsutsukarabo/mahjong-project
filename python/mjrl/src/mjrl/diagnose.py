"""学習の停滞と「シャンテン数を戻す打牌」の診断（CPU だけで回す）。

uv run python -m mjrl.diagnose --run runs/s1a-night1 --models memorial/v0000000-interval.pt,... --games 400 --out <dir>

モデルごとに、そのモデル同士の自己対戦（抽選）を CPU で回し（同じ牌山）、判断ポイントごとに次を集める：
- 判断の種類（打牌・立直・北抜き・ツモ和了・ロン・ポン/大明槓）ごとのエントロピー
- ポンできる場面でのポン（・大明槓）の確率（役牌とそれ以外）
- シャンテン数を悪化させる打牌（他家の立直がない局面）：崩した牌の種類（字牌・1m/9m・筒子・索子）と形（孤立牌・その他の1枚・対子・暗刻・4枚）。
  悪化の判定はエンジンの手（`debug_obs`：`Kyoku::concealed_counts` と mj-core の `ShantenCalc` で直接計算）で行う
- 入力の確かめ：観測の「打牌の候補ごとの切った後のシャンテン数」・手牌の区画と、エンジンで直接計算した値の一致
  （観測の候補の位置 0〜36 → 牌の種類 は、ここで ACTION_SPACE §2 の表から作った対応で引く。観測の実装の tile_index は使わない）
- ポテンシャル型のシャンテン報酬（学習と同じ式）の局ごとの合計と、和了の報酬の比較
結果は <out>/diagnose.json に書く。
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import math
from collections import defaultdict
from pathlib import Path

import mj_py
import numpy as np
import torch

from . import cpu_threads
from .config import ModelCfg, from_dict
from .model import Dims, MjModel, dims_of, upgrade_state_dict, x_env_kw
from .rollout import TENSOR_KEYS, forward, to_device
from .stats import TILE_NAMES

SUIT = {"m": 0, "p": 9, "s": 18}
HONORS = ("E", "S", "W", "N", "P", "F", "C")


def kind_of_name(name: str) -> int:
    """牌の表記 → 牌の種類（0〜33：萬子・筒子・索子・字牌の順、mj-core の TileKind::index と同じ並び）"""
    if name in HONORS:
        return 27 + HONORS.index(name)
    return SUIT[name[1]] + int(name[0]) - 1


SLOT_KIND = np.array([kind_of_name(n) for n in TILE_NAMES])


def kind_class(k: int) -> str:
    if k >= 27:
        return "honor"
    if k in (0, 8):
        return "1m9m"
    return "pin" if k < 18 else "sou"


def shape_of(hand: np.ndarray, k: int) -> str:
    c = int(hand[k])
    if c >= 4:
        return "quad"
    if c == 3:
        return "triplet"
    if c == 2:
        return "pair"
    if k >= 27:
        return "isolated"
    base, num = (k // 9) * 9, k % 9
    near = any(0 <= num + d < 9 and hand[base + num + d] > 0 for d in (-2, -1, 1, 2))
    return "single_connected" if near else "isolated"


def load_any(path: Path, run_cfg, dims: Dims) -> tuple[MjModel, int | None]:
    return model_from_dict(torch.load(path, map_location="cpu", weights_only=False), run_cfg, dims, source=str(path))


def model_cfg_of(d: dict, run_cfg, source: str = "") -> tuple[ModelCfg, str]:
    """読み込んだ中身 d の重みに合うモデルの設定と、どこから読んだか（エラーの文に出す）。
    モデルのファイル（models/snap_*.pt）は model_cfg をそのまま使う。model_cfg のないチェックポイント（ckpt/u*.pt）は run_cfg.model を使い、
    rules_x3 の列の一覧だけは、チェックポイントの中の config（重みと一緒に書いた設定）から取る（CURRICULUM_V2 §16 の 1：保存した一覧の分だけ読む）。
    run_cfg は runs/<run>/config.json から読むことが多く、その一覧は空のことがある（2027-01-01 まで、モデルが一覧を埋める前に書いていた）"""
    where = source or "the loaded dict"
    if "model_cfg" in d:
        return ModelCfg(**d["model_cfg"]), f"model_cfg of {where}"
    mcfg = run_cfg.model
    keys = ((d.get("config") or {}).get("model") or {}).get("rules_x3_keys")
    if getattr(mcfg, "rules_x3", False) and keys:
        return dataclasses.replace(mcfg, rules_x3_keys=list(keys)), f"run config with rules_x3_keys from config of {where}"
    return mcfg, f"run config (no model_cfg or saved rules_x3_keys in {where})"


def model_from_dict(d: dict, run_cfg, dims: Dims, source: str = "") -> tuple[MjModel, int | None]:
    """読み込んだチェックポイント・モデルのファイルの中身（d["model"] の重み）からモデルを作る。source は読んだ道（エラーの文に出す）"""
    mcfg, where = model_cfg_of(d, run_cfg, source)
    m = MjModel(mcfg, Dims(**d["dims"]) if "dims" in d else dims, source=where)
    m.load_state_dict(upgrade_state_dict(d["model"]))
    m.eval()
    if m.dims.policy != dims.policy:
        # 項目を足す前に学習したモデル（今の観測で動かす）
        from .model import adapt_policy

        probe = mj_py.VecEnv(rules=run_cfg.env.rules, num_tables=1, seed=0, reward=run_cfg.env.reward, overrides=run_cfg.env.overrides())
        adapt_policy(m, probe)
    return m, d.get("update")


def entropy(p: np.ndarray) -> np.ndarray:
    q = np.where(p > 0, p, 1.0)
    return -(p * np.log(q)).sum(-1)


class Names:
    def __init__(self) -> None:
        self.names = mj_py.action_names()
        n = len(self.names)
        self.kind = np.array([nm.split(":")[0] for nm in self.names])
        self.tile = np.full(n, -1)
        for a, nm in enumerate(self.names):
            p = nm.split(":")
            if p[0] == "dahai":
                self.tile[a] = kind_of_name(p[1])
        self.pon_kind = np.full(n, -1)
        for a, nm in enumerate(self.names):
            p = nm.split(":")
            if p[0] == "pon":
                self.pon_kind[a] = kind_of_name(p[1].split(",")[0])
        self.is_pon = self.kind == "pon"
        self.is_dmk = self.kind == "daiminkan"
        self.is_dahai = self.kind == "dahai"


def decision_type(mask: np.ndarray, nm: Names) -> np.ndarray:
    has = lambda k: (mask & (nm.kind == k)).any(1)  # noqa: E731
    resp = has("pass")
    t = np.full(len(mask), "discard", dtype=object)
    t[~resp & has("kita")] = "kita"
    t[~resp & has("reach")] = "riichi"
    t[~resp & has("tsumo")] = "tsumo"
    t[resp & (has("pon") | has("daiminkan"))] = "pon_or_daiminkan"
    t[resp & has("ron")] = "ron"
    t[resp & ~(has("pon") | has("daiminkan") | has("ron"))] = "pass_other"
    return t


def run_model(model: MjModel, cfg, layout, games: int, seed: int, gamma: float, coef: float, nm: Names) -> dict:
    e = cfg.env
    env = mj_py.VecEnv(
        rules=e.rules, num_tables=min(128, games), seed=seed, threads=cpu_threads.env_threads(), reward=e.reward, max_events=e.max_events,
        overrides=e.overrides(), schedule=[(i, mj_py.game_seed(seed, i), [False] * 3) for i in range(games)], debug_obs=True,
        **x_env_kw(cfg, model),
    )
    off = {n: o for n, o, _ in layout}
    dc, so, ho, to = off["discard_candidates"], off["seats"], off["hand"], off["table"]
    gen = torch.Generator().manual_seed(seed)
    acc = {
        "ent": defaultdict(list),
        "pon": defaultdict(list),  # 役牌かどうか → (ポンの確率, 大明槓の確率, 抽選でポンしたか)
        "worse": defaultdict(lambda: [0, 0, 0]),  # (mode, class, shape) → [打牌, 悪化（最小のシャンテン数）, 悪化（普通の手だけ）]
        "worse_kind": defaultdict(lambda: [0, 0, 0]),  # (mode, 牌の種類, 形) → [打牌, 悪化（最小）, 悪化（普通の手）]（字牌・1m・9m だけ）
        "check": defaultdict(int),
        "check_examples": [],
        "shaping": [],
    }
    last_sh: dict[tuple[int, int], list[float]] = {}
    b = env.observe()
    while not env.is_done:
        n = len(b["decision_id"])
        if n == 0:
            break
        t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
        with torch.no_grad():
            out = forward(model, t, False, critic=False)
            probs = torch.softmax(out.logits.float(), -1).numpy()
        a = torch.multinomial(torch.from_numpy(probs), 1, generator=gen).squeeze(1).numpy()
        g = probs.argmax(-1)
        mask = b["mask"]
        pol = b["policy"]
        typ = decision_type(mask, nm)
        ent = entropy(probs)
        for ty in np.unique(typ):
            acc["ent"][ty] += ent[typ == ty].tolist()
        # ---- ポン：役牌（三元牌・場風 E・自風）
        oya_rel = pol[:, to + 8 : to + 12].argmax(1)
        jikaze = (3 - oya_rel) % 3  # 三麻：自分から見た親の相対の席 r → 自風の番号（0=E）
        for i in np.nonzero(typ == "pon_or_daiminkan")[0]:
            legal = mask[i]
            pk = nm.pon_kind[legal & nm.is_pon]
            kind = int(pk[0]) if len(pk) else int(SLOT_KIND[0])
            yak = kind in (31, 32, 33, 27) or kind == 27 + int(jikaze[i])
            p_pon = float(probs[i][legal & nm.is_pon].sum())
            p_dmk = float(probs[i][legal & nm.is_dmk].sum())
            acc["pon"]["yakuhai" if yak else "other"].append((p_pon, p_dmk, bool(nm.is_pon[a[i]]), bool(nm.is_pon[g[i]])))
        # ---- 入力の確かめ（打牌の候補がある行すべて）
        cand = pol[:, dc : dc + 37] > 0.5
        csh = np.rint(pol[:, dc + 37 : dc + 74] * 8 - 1).astype(int)
        dh = b["debug_hand"]
        dcs = b["debug_cand_shanten"]
        dstd = b["debug_cand_shanten_std"]
        obs_hand = np.rint(pol[:, ho : ho + 34] * 4).astype(int)
        for i in np.nonzero(cand.any(1))[0]:
            acc["check"]["rows"] += 1
            for s in np.nonzero(cand[i])[0]:
                k = SLOT_KIND[s]
                acc["check"]["candidates"] += 1
                cls = kind_class(k)
                acc["check"][f"candidates_{cls}"] += 1
                if dcs[i, k] == -2:
                    acc["check"]["slot_not_engine_candidate"] += 1
                elif csh[i, s] != dcs[i, k]:
                    acc["check"]["shanten_mismatch"] += 1
                    acc["check"][f"shanten_mismatch_{cls}"] += 1
                    if len(acc["check_examples"]) < 20:
                        acc["check_examples"].append({"slot": int(s), "tile": TILE_NAMES[s], "obs": int(csh[i, s]), "engine": int(dcs[i, k]), "hand": dh[i].tolist()})
            eng_c = set(np.nonzero(dcs[i] != -2)[0].tolist())
            obs_c = set(SLOT_KIND[np.nonzero(cand[i])[0]].tolist())
            if eng_c != obs_c:
                acc["check"]["candidate_set_mismatch"] += 1
            # 手牌の区画（観測は手の中の牌 = エンジンの concealed_counts と同じはず）
            if not (obs_hand[i] == dh[i]).all():
                acc["check"]["hand_mismatch"] += 1
        # ---- シャンテン数を悪化させる打牌（他家の立直なし）：エンジンの値で判定
        riichi = np.zeros(n, bool)
        for r in (1, 2):
            riichi |= pol[:, so + r * 7 + 3] > 0.5
        for mode, act in (("sample", a), ("greedy", g)):
            for i in np.nonzero(~riichi & nm.is_dahai[act])[0]:
                k = nm.tile[act[i]]
                valid = dcs[i][dcs[i] != -2]
                if len(valid) == 0:
                    continue
                worse = dcs[i, k] > valid.min()
                vstd = dstd[i][dstd[i] != -2]
                worse_std = dstd[i, k] > vstd.min()
                key = (mode, kind_class(k), shape_of(dh[i], k))
                acc["worse"][key][0] += 1
                acc["worse"][key][1] += int(worse)
                acc["worse"][key][2] += int(worse_std)
                if kind_class(k) in ("honor", "1m9m"):
                    kk = (mode, TILE_NAMES[int(np.nonzero(SLOT_KIND == k)[0][0])], key[2])
                    acc["worse_kind"][kk][0] += 1
                    acc["worse_kind"][kk][1] += int(worse)
                    acc["worse_kind"][kk][2] += int(worse_std)
        # ---- シャンテン報酬（学習と同じ：Φ = −coef × 観測の自分のシャンテン数、席の次の判断ポイントで γΦ' − Φ、終わりで −Φ）
        sh = b["shanten"].astype(float)
        for i in range(n):
            key = (int(b["game_id"][i]), int(b["seat"][i]))
            last_sh.setdefault(key, []).append(sh[i])
        b = env.step(b["decision_id"], a.astype(np.int64))
        for f in b["finished"]:
            for s in range(3):
                seq = last_sh.pop((f["game_id"], s), [])
                if not seq:
                    continue
                phi = [-coef * x for x in seq]
                shaping = sum(gamma * phi[j + 1] - phi[j] for j in range(len(phi) - 1)) - phi[-1]
                acc["shaping"].append((shaping, int(f["stats"]["hora"][s]), len(seq)))
    return acc


def summarize(acc: dict) -> dict:
    out: dict = {"entropy": {k: {"mean": float(np.mean(v)), "n": len(v)} for k, v in sorted(acc["ent"].items())}}
    out["pon"] = {}
    for k, v in acc["pon"].items():
        arr = np.array(v, dtype=float)
        out["pon"][k] = {"n": len(v), "p_pon_mean": float(arr[:, 0].mean()), "p_dmk_mean": float(arr[:, 1].mean()),
                         "sampled_pon_rate": float(arr[:, 2].mean()), "greedy_pon_rate": float(arr[:, 3].mean()),
                         "p_pon_median": float(np.median(arr[:, 0]))}
    w = {}
    for (mode, cls, shp), (d, x, xs) in sorted(acc["worse"].items()):
        w.setdefault(mode, {}).setdefault(cls, {})[shp] = {"discards": d, "worsen": x, "rate": x / d if d else None, "worsen_std": xs, "rate_std": xs / d if d else None}
    for mode in w:
        tot_d = sum(v["discards"] for c in w[mode].values() for v in c.values())
        tot_w = sum(v["worsen"] for c in w[mode].values() for v in c.values())
        tot_s = sum(v["worsen_std"] for c in w[mode].values() for v in c.values())
        w[mode]["_total"] = {"discards": tot_d, "worsen": tot_w, "rate": tot_w / tot_d if tot_d else None, "worsen_std": tot_s, "rate_std": tot_s / tot_d if tot_d else None}
        for cls in [c for c in w[mode] if c != "_total"]:
            cd = sum(v["discards"] for v in w[mode][cls].values())
            cw = sum(v["worsen"] for v in w[mode][cls].values())
            cs = sum(v["worsen_std"] for v in w[mode][cls].values())
            w[mode][cls]["_all"] = {"discards": cd, "worsen": cw, "rate": cw / cd if cd else None, "share_of_worsen": cw / tot_w if tot_w else None, "worsen_std": cs, "rate_std": cs / cd if cd else None}
    out["worsen"] = w
    out["worsen_by_kind"] = {f"{m}|{t}|{shp}": {"discards": d, "worsen": x, "worsen_std": xs} for (m, t, shp), (d, x, xs) in sorted(acc["worse_kind"].items())}
    out["input_check"] = dict(acc["check"])
    out["input_check_examples"] = acc["check_examples"]
    sh = np.array(acc["shaping"], dtype=float)
    if len(sh):
        out["shaping"] = {
            "seat_kyokus": len(sh),
            "sum_mean": float(sh[:, 0].mean()),
            "sum_abs_mean": float(np.abs(sh[:, 0]).mean()),
            "sum_mean_when_hora": float(sh[sh[:, 1] > 0, 0].mean()) if (sh[:, 1] > 0).any() else None,
            "sum_mean_when_no_hora": float(sh[sh[:, 1] == 0, 0].mean()),
            "hora_reward_mean": float(sh[:, 1].mean()),
            "decisions_per_seat_kyoku": float(sh[:, 2].mean()),
        }
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--models", required=True, help="run からの相対パスのカンマ区切り")
    ap.add_argument("--games", type=int, default=400)
    ap.add_argument("--seed", type=int, default=31337)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    run = Path(a.run)
    cfg = from_dict(json.loads((run / "config.json").read_text(encoding="utf-8")))
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    dims = dims_of(probe)
    layout = probe.policy_layout
    nm = Names()
    res = {}
    for rel in a.models.split(","):
        m, upd = load_any(run / rel, cfg, dims)
        acc = run_model(m, cfg, layout, a.games, a.seed, cfg.ppo.gamma, cfg.reward.shanten_coef, nm)
        res[rel] = {"update": upd, **summarize(acc)}
        e = res[rel]
        print(rel, "update", upd, "entropy", {k: round(v["mean"], 3) for k, v in e["entropy"].items()},
              "pon", {k: round(v["p_pon_mean"], 4) for k, v in e["pon"].items()},
              "worsen", round(e["worsen"]["sample"]["_total"]["rate"], 4), "check", e["input_check"], flush=True)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "diagnose.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
