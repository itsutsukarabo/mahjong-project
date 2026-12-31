"""G2：チェックポイントの方策（行動の logits）だけを ONNX に書き出す（対戦モードで、ブラウザの ONNX Runtime Web が Worker の中で使う。
01_ARCHITECTURE「ONNX で書き出し」）。

uv run python -m mjrl.export_onnx --run runs/s2c --model runs/s2c/best.pt --out exports/s2c/u1150
uv run python -m mjrl.export_onnx --run runs/s2d --latest --out-root exports          # その実験の最新のチェックポイント
uv run python -m mjrl.export_onnx --verify exports/s2c/u1150                            # 書き出したものを確かめ直す

- 入力は mj-features が作る席の観測のうち、方策に要るものだけ（policy・events・events_len・mask、候補ごとの項があれば cand_x、
  予測の頭があれば cand_waits、案 1（predict_v2）なら opp_facts・table_facts）。価値の頭は入れない。
  OBS_V3 のモデルは版 3 の配列（X3_KEYS）、広い卓（フィーバー、行動 370）のモデルは fever_x も（2026-12-31、Q-学習-1。OBS_V2 はまだ）
- 案 1 の予測が方策に入るモデル（D-151・D-158）は、その予測の頭も方策の計算に含める（モデルの forward をそのまま書き出す）
- 項目を足す前に学習したモデル（`adapt_policy`）は、足した項目の次元を外す処理も ONNX に入れる。入力は今の観測の次元のまま
- 出力 `logits`（batch, 行動の数）：使えない行動は −1e9。softmax が方策の確率。行動の数と名前は卓（VecEnv）の num_actions・env_action_names から
  （ふつうのルールは 325、広い卓は 370）
- 一緒に置くもの：`manifest.json`（実験・更新・ルール・報酬の設定と観測の報酬の区画の値・入力の形と順番・行動の番号表の版・確かめの結果）、
  `fixture/`（決まった種の局の判断ごとの入力と PyTorch の logits。入力ごとに 1 つの .bin〔リトルエンディアン〕と index.json）
- 確かめ：fixture の全部の行で、ONNX Runtime（CPU）の logits と PyTorch の logits の差（合法手だけ）が上限以下で、最大確率の行動が全部同じ
"""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import time
from pathlib import Path

import numpy as np
import torch

FORMAT = "mj-onnx-policy/1"
OPSET = 18
# 2026-12-11（オーナーの判断 案 2）：確かめは確率（合法手の softmax の後）の差 ≤ PROB_TOLERANCE と、最大確率の行動の一致で判定する。
# logits の差は記録だけ（PyTorch 自身でも CPU と GPU で logits が 2e-3 ほど違う。ONNX_EXPORT §3）
PROB_TOLERANCE = 1e-4
ILLEGAL = -1e9


def x_inputs(model) -> list[str]:
    """足した配列のうち方策の計算に要るもの（policy_inputs の後ろに付く順番）：OBS_V3 の版 3 の配列（X3_KEYS）と、広い卓の fever_x。
    2026-12-31（Q-学習-1）：フィーバー三麻のモデル（obs_v3・広い卓 370）を書き出すため。ほかのモデルは空（今までの入力と同じ）"""
    from .model import X3_KEYS

    keys = list(X3_KEYS) if getattr(model, "obs_v3", False) else []
    if getattr(model, "wide", False):
        keys.append("fever_x")
    # Q-学習-5：フィーバーの観測の版 2 のモデルだけ（今の版のモデルの入力の並びは変わらない）
    if getattr(model, "fever_opp", False):
        keys.append("fever_opp")
    return keys


def policy_inputs(model) -> list[str]:
    """方策の計算に要る観測の名前（ONNX の入力の順番）"""
    if getattr(model, "obs_v2", False):
        # OBS_V2：足した配列（state_x・events_x・tile_x・act_x）の書き出しと、配信・ブラウザ（WASM）の観測の口はまだない（ONNX_EXPORT §6）
        raise NotImplementedError("ONNX export of obs_v2 models (OBS_V2 arrays) is not implemented yet")
    keys = ["policy", "events", "events_len", "mask"]
    if model.cand_head is not None:
        keys.append("cand_x")
    if model.predict is not None or model.predict2 is not None:
        keys.append("cand_waits")
    if model.predict2 is not None:
        keys += ["opp_facts", "table_facts"]
        if model.predict2.fact_width > 36:
            # 2026-12-10：足した事実を読むモデルだけ（今までのモデルの入力は変えない）
            keys.append("opp_facts_ext")
    return keys + x_inputs(model)


class PolicyLogits(torch.nn.Module):
    """方策の logits だけを返す（価値の頭は呼ばない）"""

    def __init__(self, model, keys: list[str]):
        super().__init__()
        self.model = model
        self.keys = keys
        self.xkeys = x_inputs(model)

    def forward(self, *xs):
        t = dict(zip(self.keys, xs))
        extra = (t["opp_facts"], t["table_facts"], t.get("opp_facts_ext")) if self.model.predict2 is not None else ()
        # 足した配列は rollout.forward と同じ obs_x の辞書で渡す（足した配列のないモデルは今までと同じ呼び方）
        kw = {"obs_x": {k: t[k] for k in self.xkeys}} if self.xkeys else {}
        return self.model(t["policy"], t["events"], t["events_len"], t["mask"], None, t.get("cand_x"), t.get("cand_waits"), *extra, **kw).logits


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def actions_version(env=None) -> dict:
    """行動の番号表の版。env（VecEnv）を渡すとその卓の名札（env_action_names。広い卓は 370 個）から、渡さないと mj_py.action_names()（325 個）から。
    ふつうのルールの卓では env_action_names は action_names と同じなので、今までのモデルの manifest は変わらない"""
    import mj_py

    names = list(env.env_action_names()) if env is not None else mj_py.action_names()
    spec = ("docs/spec/ACTION_SPACE.md（D-038：番号は変えない。0〜324）" if len(names) == mj_py.NUM_ACTIONS else
            f"docs/spec/ACTION_SPACE.md（D-038：0〜324 は同じ番号）と広い卓の足した行動（325〜{len(names) - 1}、mj_py.wide_action_names）")
    return {"count": len(names), "names_sha256": hashlib.sha256("\n".join(names).encode()).hexdigest(), "spec": spec}


def collect(model, cfg, rows: int, seed: int) -> tuple[dict[str, np.ndarray], np.ndarray, list[dict]]:
    """決まった種の局をモデルの最大確率の行動で打ち、判断ごとの入力と PyTorch の logits（学習・評価と同じ `rollout.forward`、fp32）を集める"""
    import mj_py

    from .model import x_env_kw
    from .rollout import TENSOR_KEYS, forward, to_device

    e = cfg.env
    keys = policy_inputs(model)
    n = 3 if "sanma" in e.rules else 4
    games = max(8, rows // 20)
    sched = [(i, mj_py.game_seed(seed, i), [False] * n) for i in range(games)]
    env = mj_py.VecEnv(rules=e.rules, num_tables=min(16, games), seed=seed, threads=1, reward=e.reward, max_events=e.max_events,
                       overrides=e.overrides(), schedule=sched, **x_env_kw(model))
    got: dict[str, list[np.ndarray]] = {k: [] for k in keys}
    logits: list[np.ndarray] = []
    meta: list[dict] = []
    total = 0
    b = env.observe()
    while not env.is_done and total < rows:
        t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
        with torch.no_grad():
            lg = forward(model, t, False, critic=False).logits.float().numpy()
        take = min(len(lg), rows - total)
        for k in keys:
            got[k].append(np.asarray(b[k])[:take])
        logits.append(lg[:take])
        # 行ごとの局面の場所（フロントが同じ局面を作り直すため）：対局の番号と種（u64 なので 16 進の文字列）・席・局・イベントの番号
        for i in range(take):
            g = int(b["game_id"][i])
            meta.append({"row": total + i, "game_id": g, "game_seed": f"0x{mj_py.game_seed(seed, g):016x}", "seat": int(b["seat"][i]),
                         "kyoku_idx": int(b["kyoku_idx"][i]), "event_idx": int(b["event_idx"][i])})
        total += take
        b = env.step(b["decision_id"], lg.argmax(1).astype(np.int64))
    if total < rows:
        raise RuntimeError(f"only {total} decisions from {games} games")
    return {k: np.concatenate(v) for k, v in got.items()}, np.concatenate(logits), meta


def save_fixture(d: Path, inputs: dict[str, np.ndarray], logits: np.ndarray, meta: list[dict] | None = None) -> dict:
    d.mkdir(parents=True, exist_ok=True)
    index = {}
    for k, v in [*inputs.items(), ("logits_torch", logits)]:
        v = np.ascontiguousarray(v)
        v.astype(v.dtype.newbyteorder("<")).tofile(d / f"{k}.bin")
        index[k] = {"file": f"{k}.bin", "dtype": str(v.dtype), "shape": list(v.shape)}
    (d / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8")
    if meta is not None:
        (d / "rows.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    return index


def load_fixture(d: Path) -> tuple[dict[str, np.ndarray], np.ndarray]:
    index = json.loads((d / "index.json").read_text(encoding="utf-8"))
    arr = {k: np.fromfile(d / v["file"], dtype=np.dtype(v["dtype"]).newbyteorder("<")).reshape(v["shape"]) for k, v in index.items()}
    return {k: v for k, v in arr.items() if k != "logits_torch"}, arr["logits_torch"]


def check(onnx_path: Path, inputs: dict[str, np.ndarray], ref: np.ndarray, single_rows: int = 20) -> dict:
    """ONNX Runtime（CPU）で fixture の入力を流し、PyTorch の logits と比べる（合法手だけ）。1 行ずつ（batch 1、ブラウザと同じ）も少し確かめる"""
    import onnxruntime as ort

    s = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    got = s.run(["logits"], inputs)[0]
    legal = inputs["mask"].astype(bool)
    diff = np.abs(got - ref)[legal]
    pdiff = np.abs(legal_probs(got, legal) - legal_probs(ref, legal))
    single, single_p = 0.0, 0.0
    for i in range(min(single_rows, len(ref))):
        g = s.run(["logits"], {k: v[i : i + 1] for k, v in inputs.items()})[0]
        single = max(single, float(np.abs(g[0] - ref[i])[legal[i]].max()))
        single_p = max(single_p, float(np.abs(legal_probs(g, legal[i : i + 1]) - legal_probs(ref[i : i + 1], legal[i : i + 1])).max()))
    am_g = np.where(legal, got, -np.inf).argmax(1)
    am_r = np.where(legal, ref, -np.inf).argmax(1)
    return {"rows": int(len(ref)), "max_prob_diff_legal": float(pdiff.max()), "batch1_max_prob_diff_legal": single_p,
            "prob_tolerance": PROB_TOLERANCE, "criterion": "確率の差 ≤ prob_tolerance と最大確率の行動の一致（logits の差は記録だけ）",
            "max_abs_diff_legal": float(diff.max()), "mean_abs_diff_legal": float(diff.mean()),
            "batch1_rows": min(single_rows, len(ref)), "batch1_max_abs_diff_legal": single,
            "argmax_agree": float((am_g == am_r).mean()), "illegal_all_masked": bool((got[~legal] <= ILLEGAL / 2).all()),
            "ok": bool(pdiff.max() <= PROB_TOLERANCE and single_p <= PROB_TOLERANCE and (am_g == am_r).all() and (got[~legal] <= ILLEGAL / 2).all())}


def legal_probs(logits: np.ndarray, legal: np.ndarray) -> np.ndarray:
    """合法手だけの softmax（float64。使えない行動は 0）"""
    x = np.where(legal, logits.astype(np.float64), -np.inf)
    x = x - x.max(1, keepdims=True)
    e = np.where(legal, np.exp(x), 0.0)
    return e / e.sum(1, keepdims=True)


def reward_section(inputs: dict[str, np.ndarray], layout) -> dict:
    off = {n: (o, k) for n, o, k in layout}
    o, k = off["reward"]
    vals, counts = np.unique(np.round(inputs["policy"][:, o : o + k], 6), axis=0, return_counts=True)
    return {"offset": int(o), "length": int(k), "observed": [{"values": v.tolist(), "rows": int(c)} for v, c in zip(vals, counts)]}


def git_commit() -> str | None:
    try:
        return subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True, check=True,
                              cwd=Path(__file__).resolve().parent).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None


def export_model(model, cfg, out: Path, source: dict, rows: int = 500, seed: int = 20261207) -> dict:
    """モデル（読み込んだもの）を out に書き出し、確かめた結果を manifest に書く。失敗なら RuntimeError"""
    import mj_py
    import onnxruntime as ort

    if getattr(model, "pred_policy3", None) is not None:
        # 2026-12-11（s3b）：方策の項がエンジン（局の後の計算）と着順の予測を挟むので、ONNX だけでは同じ方策にならない
        raise ValueError("pred_policy3 models need the engine between the predict head and the policy term; not exportable to ONNX as is")
    model = model.eval().float().cpu()
    keys = policy_inputs(model)
    e = cfg.env
    inputs, ref, meta = collect(model, cfg, rows, seed)
    out.mkdir(parents=True, exist_ok=True)
    onnx_path = out / "model.onnx"
    args = tuple(torch.from_numpy(inputs[k][:2]) for k in keys)
    batch = torch.export.Dim("batch")
    torch.onnx.export(PolicyLogits(model, keys).eval(), args, str(onnx_path), input_names=keys, output_names=["logits"], dynamo=True,
                      dynamic_shapes=(tuple({0: batch} for _ in keys),), opset_version=OPSET, external_data=False, verbose=False)
    save_fixture(out / "fixture", inputs, ref, meta)
    ver = check(onnx_path, inputs, ref)
    from .model import x_env_kw

    probe = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides(), **x_env_kw(model))
    manifest = {
        "format": FORMAT,
        "experiment": source.get("experiment", cfg.name),
        "update": source.get("update"),
        "source": source,
        "model": {"predict_v2": model.predict2 is not None, "predict": model.predict is not None, "cand_head": model.cand_head is not None,
                  "trained_policy_dim": int(model.dims.policy), "drops_added_rule_features": model.policy_keep is not None,
                  "value_head": False},
        "rules": {"preset": e.rules, "overrides": e.overrides(), "length": e.length},
        "reward": {"spec": e.reward, "note": "観測の policy の reward 区画（REWARD_CONFIG §5）。学習では席ごとに抽選したプリセットの値が入る。"
                   "ブラウザでは observed のどれか（学習で使った値）を入れる", "section": reward_section(inputs, probe.policy_layout)},
        "observation": {"policy_dim": int(probe.policy_dim), "policy_layout": [list(x) for x in probe.policy_layout],
                        "rule_feature_keys_sha256": hashlib.sha256("\n".join(mj_py.rule_feature_keys()).encode()).hexdigest(),
                        "max_events": int(e.max_events), "events_padding": -1,
                        **x_observation(model, probe, cfg)},
        "inputs": [{"name": k, "dtype": str(inputs[k].dtype), "shape": ["batch", *inputs[k].shape[1:]]} for k in keys],
        "outputs": [{"name": "logits", "dtype": "float32", "shape": ["batch", int(probe.num_actions)],
                     "note": f"使えない行動は {ILLEGAL:g}。softmax が方策の確率"}],
        "actions": actions_version(probe),
        "onnx": {"file": "model.onnx", "sha256": sha256_file(onnx_path), "bytes": onnx_path.stat().st_size, "opset": OPSET,
                 "torch": torch.__version__, "onnxruntime": ort.__version__},
        "fixture": {"dir": "fixture", "rows": rows, "seed": seed, "selection": "最大確率の行動で打った自己対戦の全部の判断（先頭から rows 件）",
                    "reference": "mjrl.rollout.forward（fp32、CPU）の logits",
                    "rows_file": "rows.json",
                    "rows_note": "行ごとの局面の場所：row・game_id・game_seed（mj_py.game_seed(seed, game_id)、16 進の文字列）・seat・kyoku_idx・event_idx。"
                                 "対局は rules と seed（chacha8-v1 の牌山）から、全員がこのモデルの最大確率の行動で打って作り直せる"},
        "verification": ver,
        "exported_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "git": git_commit(),
    }
    (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
    if not ver["ok"]:
        raise RuntimeError(f"ONNX output differs from PyTorch: {ver}")
    return manifest


def x_observation(model, probe, cfg) -> dict:
    """足した配列を読むモデルだけ（2026-12-31、Q-学習-1）：観測の版（obs_x=3 の版 3）、広い卓の fever_x の区画、モデルの中の rules_x3 の元（入力ではない）。
    足した配列のないモデルは空（今までの manifest と同じ）"""
    import mj_py

    out: dict = {}
    if getattr(model, "obs_v3", False):
        out["obs_ver"] = 3
        out["obs_x_note"] = "VecEnv(obs_x=3) の版 3 の配列（OBS_V3_DESIGN §J）。events_x は events と同じ位置・長さ（使わない行は 0）"
    if getattr(model, "wide", False):
        out["wide"] = True
        out["num_actions"] = int(probe.num_actions)
        out["fever_x_sections"] = [list(x) for x in mj_py.fever_x_sections()]
        out["fever_x_dim"] = int(sum(w for _, w in mj_py.fever_x_sections()))
    if getattr(model, "x_rules", None) is not None:
        c = cfg.model
        out["rules_x3"] = {"note": "ルールの列はモデルの中の定数（学習の時のルールから作った。ONNX の入力ではない）",
                           "keys_sha256": hashlib.sha256("\n".join(mj_py.rules_x3_keys()).encode()).hexdigest(),
                           "rules": c.rules_x3_rules, "overrides": c.rules_x3_overrides}
    return out


def latest_checkpoint(run: Path, settle_seconds: float = 120.0) -> Path:
    """書き終わったチェックポイントのうち最新（書いている途中のものを避けるため、更新から settle_seconds 経ったもの）"""
    now = time.time()
    ok = [p for p in sorted((run / "ckpt").glob("u*.pt")) if now - p.stat().st_mtime >= settle_seconds]
    if not ok:
        raise FileNotFoundError(f"no settled checkpoint in {run / 'ckpt'}")
    return ok[-1]


def experiment_name(run: Path, ckpt: Path, cfg_name: str) -> str:
    """manifest の実験名：チェックポイントが実験のフォルダの中なら設定の名前、外（たとえば runs/s3_init の出発点）ならそのフォルダの名前
    （2026-12-10：s3_init を --run runs/s2d で書き出すと実験名が s2d になり、出発点が分からなかった）"""
    try:
        ckpt.resolve().relative_to(run.resolve())
        return cfg_name
    except ValueError:
        return ckpt.resolve().parent.name


def export_checkpoint(run: Path, ckpt: Path, out: Path | None, out_root: Path | None, rows: int, seed: int) -> dict:
    import mj_py

    from .config import from_dict
    from .diagnose import load_any
    from .model import dims_of

    cfg = from_dict(json.loads((run / "config.json").read_text(encoding="utf-8")))
    e = cfg.env
    probe = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides())
    model, upd = load_any(ckpt, cfg, dims_of(probe))
    name = experiment_name(run, ckpt, cfg.name)
    if out is None:
        out = (out_root or Path("exports")) / name / f"u{upd}"
    src = {"checkpoint": str(ckpt), "sha256": sha256_file(ckpt), "update": upd, "run": str(run), "experiment": name, "config_name": cfg.name}
    m = export_model(model, cfg, out, src, rows, seed)
    return {"out": str(out), "verification": m["verification"]}


def verify(out: Path) -> dict:
    """書き出したもの（model.onnx と fixture）を確かめ直す"""
    inputs, ref = load_fixture(out / "fixture")
    m = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
    if sha256_file(out / "model.onnx") != m["onnx"]["sha256"]:
        raise RuntimeError("model.onnx does not match manifest")
    return check(out / "model.onnx", inputs, ref)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run")
    ap.add_argument("--model")
    ap.add_argument("--latest", action="store_true", help="--run の最新のチェックポイント（書き終わったもの）")
    ap.add_argument("--out")
    ap.add_argument("--out-root", default="exports")
    ap.add_argument("--rows", type=int, default=500)
    ap.add_argument("--seed", type=int, default=20261207)
    ap.add_argument("--verify")
    a = ap.parse_args()
    if a.verify:
        res = verify(Path(a.verify))
    else:
        run = Path(a.run)
        ckpt = latest_checkpoint(run) if a.latest else Path(a.model)
        res = export_checkpoint(run, ckpt, Path(a.out) if a.out else None, Path(a.out_root), a.rows, a.seed)
    print(json.dumps(res, ensure_ascii=False))
    if not (res.get("verification", res)).get("ok"):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
