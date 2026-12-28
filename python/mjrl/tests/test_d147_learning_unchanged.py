"""D-147：北抜き・暗槓・加槓の「ツモった牌を使ったか」（D-146）は学習の仕組みに入れない。それを実装の前と後で同じ値になることで確かめる。

- 実装の前の値を `d147_golden.json` に固定し、実装の後に同じかを比べる（作り直し：`MJ_D147_BLESS=1`。実装の前のコードでだけ作り直す）
- 学習の入力（全部の判断ポイントの観測）・合法手の印・行動の番号・報酬・対局の終わりの記録（予測の頭の答えを含む）・rollout の行・AI の注釈
- 牌譜を読む学習の道具（validate_annotations・打ち方の指標・放銃の内訳・放銃と着順・runs の比べ）が、牌譜の新しい欄があってもなくても、
  欄の値が何でも同じ結果になる
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
import warnings
from pathlib import Path

import mj_py
import numpy as np
import pytest
import torch

from mjrl.config import load

ROOT = Path(__file__).resolve().parents[3]
GOLDEN = Path(__file__).with_name("d147_golden.json")
BLESS = os.environ.get("MJ_D147_BLESS") == "1"
CONFIGS = ROOT / "python" / "mjrl" / "configs"
ROW_KEYS = ("policy", "events_len", "events_overflow", "mask", "critic", "aux", "cand_x", "cand_waits", "label_deal_in", "shanten",
            "branch_of", "branch_rep")
SPECIAL = ("kita", "ankan", "kakan", "daiminkan")
NAMES = mj_py.action_names()

# rollout_tiny の重みの固定の値（d147_golden.json の "weights" 503c3276…）は、torch の既定の 12 スレッド（この PC の論理コア 24 の半分）
# で作った（2026-12-06、db4db16d〜a205bd82。check.sh・push.sh はスレッドの数を決めていない）。重みは torch の CPU のスレッドの数で変わる
# （2026-12-28 の実測：12 → 503c3276・6 → 71b7376e・4 → 4ec85e6d・2 → 04676842・1 → 3d674c1b。interop の数は効かない）ので、
# テストの中で作った時の数に固定し、終わりに元に戻す（OMP_NUM_THREADS=4 などで pytest を回しても同じ値と比べる。オーナー 2026-12-28）
GOLDEN_TORCH_THREADS = 12
SPECIAL_IDX = np.array([i for i, n in enumerate(NAMES) if n.split(":")[0] in SPECIAL])


def golden() -> dict:
    return json.loads(GOLDEN.read_text(encoding="utf-8")) if GOLDEN.exists() else {}


def check_golden(key: str, value: dict) -> None:
    g = golden()
    if BLESS:
        g[key] = value
        GOLDEN.write_text(json.dumps(g, ensure_ascii=False, indent=1, sort_keys=True) + "\n", encoding="utf-8")
        return
    got = json.dumps(value, sort_keys=True)
    if key not in g and "/" in key:
        # OS ごとの値で、この OS の値がまだない：値を出して飛ばす（実装の前のコードの CI で出した値を固定する）
        warnings.warn(f"D147_GOLDEN {key} {got}")
        pytest.skip(f"{key}: この OS の固定の値がまだない")
    assert key in g, f"{key}: 固定の値がない（MJ_D147_BLESS=1 で実装の前のコードから作る）。今の値 {got}"
    assert value == g[key], f"{key}: 実装の前と違う。今の値 {got}"


def sha(*parts: bytes) -> str:
    h = hashlib.sha256()
    for p in parts:
        h.update(p)
    return h.hexdigest()


def choose(row_key: tuple, mask: np.ndarray) -> int:
    """局面の ID だけで決まる行動（表の並びに依らない）。北抜き・槓ができれば多めに選ぶ（その場面を多く通るため）"""
    legal = np.nonzero(mask)[0]
    rng = np.random.default_rng(int.from_bytes(hashlib.sha256(repr(row_key).encode()).digest()[:8], "little"))
    special = np.intersect1d(legal, SPECIAL_IDX)
    if len(special) and rng.random() < 0.6:
        return int(rng.choice(special))
    return int(rng.choice(legal))


def play_rows(rules: str, games: int, length: str, seed: int) -> dict:
    sched = []
    for g in range(games):
        # 半分の対局は 1 席を RuleBot（RuleBot の注釈も通す）。全席 RuleBot の卓は環境が受け付けない
        bots = [False] * 3 if g % 2 == 0 else [s == g % 3 for s in range(3)]
        sched.append((g, int(mj_py.game_seed(seed, g)), bots))
    env = mj_py.VecEnv(rules=rules, num_tables=16, seed=seed, threads=1, record_logs=True, overrides=f"[table]\nlength = '{length}'",
                       schedule=sched)
    rows: dict[tuple, str] = {}
    fins = []
    b = env.observe()
    while not env.is_done:
        n = len(b["decision_id"])
        acts = np.zeros(n, np.int64)
        for i in range(n):
            key = (int(b["game_id"][i]), int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i]))
            assert key not in rows
            acts[i] = choose(key, b["mask"][i])
            el = int(b["events_len"][i])
            parts = [np.ascontiguousarray(b[k][i]).tobytes() for k in ROW_KEYS] + [np.ascontiguousarray(b["events"][i][:el]).tobytes()]
            rows[key] = sha(*parts, str(int(acts[i])).encode())
        b = env.step(b["decision_id"], acts)
        fins += b["finished"]
    assert len(fins) == games
    kinds = {k: 0 for k in SPECIAL}
    fin_digest = {}
    for f in fins:
        for line in f["log_jsonl"].splitlines():
            t = json.loads(line)["type"]
            if t in kinds:
                kinds[t] += 1
        # kyoku_end（2026-12-10、③）：半荘の枝分かれの卓だけが持つ局の終わりの記録（ふつうの卓は None）。対局の中身ではないので数えない
        rest = {k: v for k, v in f.items() if k not in ("log_jsonl", "kyoku_end")}
        fin_digest[int(f["game_id"])] = sha(json.dumps(rest, sort_keys=True, default=str).encode())
    return {
        "games": games, "decisions": len(rows), "events": kinds,
        "rows_sha": sha(*(f"{k}:{v}".encode() for k, v in sorted(rows.items()))),
        "finished_sha": sha(*(f"{k}:{v}".encode() for k, v in sorted(fin_digest.items()))),
    }


@pytest.mark.parametrize("rules", ["tenhou-sanma", "mjsoul-sanma"])
@pytest.mark.parametrize("length,games", [("single", 200), ("hanchan", 20)])
def test_d147_observations_rewards_and_records_unchanged(rules, length, games):
    """全部の判断ポイントの観測（バイト）・選んだ行動・対局の終わりの記録（報酬・統計・予測の頭の答え・RuleBot の判断）が実装の前と同じ。
    北抜き・暗槓・加槓を通る局が入っている"""
    # 金の値は直す前の値で取った：凍結した名前で回す（2026-12-18、SANMA_RULES_FIX_PLAN §2。金の値の鍵は今の名前のまま）
    r = play_rows(f"{rules}-v1", games, length, 20261206)
    assert r["events"]["kita"] > 0 and r["events"]["ankan"] > 0 and r["events"]["kakan"] > 0, r["events"]
    check_golden(f"rows/{rules}/{length}", r)


def test_d147_action_space_unchanged():
    """行動の番号と名前の対応、観測の区画の大きさ（合法手の印の並び）が同じ。北抜きは 74 番の `kita` 1 つ"""
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=1, seed=0)
    v = {"names_sha": sha("\n".join(NAMES).encode()), "num_actions": env.num_actions, "policy_layout": env.policy_layout,
         "policy_dim": env.policy_dim, "critic_dim": env.critic_dim, "cand_x_dim": env.cand_x_dim, "aux_dim": env.aux_dim,
         "max_events": env.max_events, "aux_sections": mj_py.aux_sections(), "rule_feature_keys": mj_py.rule_feature_keys()}
    v = json.loads(json.dumps(v))
    assert [n for n in NAMES if n.startswith("kita")] == ["kita"] and NAMES.index("kita") == 74
    check_golden("action_space", v)


def tiny_cfg():
    cfg = load(CONFIGS / "tiny-test.toml")
    # 金の値は直す前の値で取った：凍結した名前で回す（2026-12-18、SANMA_RULES_FIX_PLAN §2）
    assert cfg.env.rules == "tenhou-sanma-v1"  # 既定は凍結の名前（区切り 0）
    cfg.env.rules = "tenhou-sanma-v1"
    cfg.env.threads = 1
    cfg.samples.every = 0
    return cfg


# D-151・D-152 で足した行の欄（予測の頭 predict_v2 の入力と答え。predict_v2 を使わない学習では使わない）
D151_NEW_KEYS = {"opp_facts", "table_facts", "label_ron_by", "label_tenpai_rule", "draw_ok", "draw_tenpai_rel",
                 # 2026-12-10：予測の頭だけが読む足した事実（方策の観測ではない）
                 "opp_facts_ext"}


def test_d147_rollout_rows_unchanged(tmp_path, monkeypatch):
    """小さな設定（CPU）で決まった種の 3 回の更新の rollout の行（観測・行動・報酬・done・next・確率）と、更新の後の重みが同じ"""
    from mjrl import rollout
    from mjrl.train import Trainer

    torch.manual_seed(0)
    seen = []
    real = rollout.Collector.collect

    def wrapped(self, *a, **k):
        rows = real(self, *a, **k)
        parts = [np.ascontiguousarray(x).tobytes() for x in (rows.table, rows.seat, rows.game_id, rows.step, rows.phi, rows.reward,
                                                             rows.done, rows.next)]
        # D-147 で固定した欄（D-151・D-152 で足した欄は除く）
        for name in sorted(k for k in rows.t if k not in D151_NEW_KEYS):
            parts.append(name.encode() + rows.t[name].detach().cpu().contiguous().numpy().tobytes())
        seen.append(sha(*parts))
        return rows

    monkeypatch.setattr(rollout.Collector, "collect", wrapped)
    before = torch.get_num_threads()
    torch.set_num_threads(GOLDEN_TORCH_THREADS)
    try:
        tr = Trainer(tiny_cfg(), tmp_path / "run")
        tr.train(max_updates=3, log_every=0)
    finally:
        torch.set_num_threads(before)
    w = sha(*(k.encode() + v.detach().cpu().contiguous().numpy().tobytes() for k, v in sorted(tr.model.state_dict().items())))
    assert len(seen) == 3
    # 小さなモデルの計算（PyTorch の CPU の浮動小数点）は計算機で結果が少し違う。固定の値は Windows（実装の前と後を手元で比べた）だけ。
    # Linux の CI は、実装の前の同じコード（2de0e61）を 2 回回して値が違った（run 47557164784：rows[0] 17faa9a8… → 再実行 96172650…。
    # ランナーの CPU が変わるため）ので、値を出すだけで比べない
    got = {"rows": seen, "weights": w}
    if sys.platform != "win32":
        warnings.warn(f"D147_GOLDEN rollout_tiny/{sys.platform} {json.dumps(got, sort_keys=True)}")
        pytest.skip("rollout の固定の値は Windows だけ（Linux の CI は同じコードでも計算機で値が変わる）")
    check_golden(f"rollout_tiny/{sys.platform}", got)


def tiny_model(cfg):
    from mjrl.model import Dims, MjModel

    env = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    torch.manual_seed(7)
    return MjModel(cfg.model, Dims(env.policy_dim, env.critic_dim, env.max_events)).eval()


def test_d147_annotations_unchanged(tmp_path):
    """AI の注釈の decision・choices（と RuleBot の注釈）が同じ。北抜きは `kita` のまま（`kita:tsumogiri` を出さない）"""
    from mjrl.samples import play_mode

    cfg = tiny_cfg()
    cfg.samples.games = 40
    m = tiny_model(cfg)
    out = {}
    for mode in ("greedy", "sample"):
        paths = play_mode(cfg, m, torch.device("cpu"), tmp_path / mode, 0, "d147", mode)
        rows = []
        assert paths and all(p.name.endswith(".mjlog.jsonl") for p in paths)
        for p in sorted(paths):
            for x in p.with_name(p.name.replace(".mjlog.", ".annot.")).read_text(encoding="utf-8").splitlines():
                a = json.loads(x)
                rows.append(json.dumps([a["game_id"], a["kyoku_idx"], a["event_idx"], a["seat"], a["model"], a["decision"], a.get("choices")]))
                assert "kita:tsumogiri" not in [a["decision"], *(a.get("choices") or [])]
        out[mode] = {"n": len(rows), "sha": sha(*(r.encode() for r in rows)),
                     "kita": sum('"kita"' in r for r in rows)}
    assert out["greedy"]["kita"] + out["sample"]["kita"] > 0
    check_golden("annotations_tiny", out)


# ---- 牌譜を読む学習の道具：新しい欄があってもなくても、値が何でも同じ結果
VARIANTS = ("as_is", "stripped", "all_true", "all_false")


def edit_log(log: str, variant: str) -> str:
    if variant == "as_is":
        return log
    out = []
    for line in log.splitlines():
        e = json.loads(line)
        if e["type"] in ("kita", "ankan", "kakan"):
            e.pop("tsumogiri", None)
            if variant != "stripped":
                e["tsumogiri"] = variant == "all_true"
        out.append(json.dumps(e, ensure_ascii=False))
    return "\n".join(out) + "\n"


class EditedEnv:
    """mj_py.VecEnv の代わり：終わった対局の牌譜の kita・ankan・kakan の欄を変える（ほかは同じ）"""

    variant = "as_is"

    def __init__(self, *a, **k):
        k["threads"] = 1  # 表の並びを決める（抽選の乱数の割り当てが変わらないように）
        self._env = mj_py.VecEnv(*a, **k)

    def __getattr__(self, name):
        return getattr(self._env, name)

    def _fix(self, b):
        for f in b["finished"]:
            if f.get("log_jsonl"):
                f["log_jsonl"] = edit_log(f["log_jsonl"], EditedEnv.variant)
        return b

    def observe(self):
        return self._fix(self._env.observe())

    def step(self, *a, **k):
        return self._fix(self._env.step(*a, **k))


def validate(log: str, ann: str):
    try:
        return mj_py.validate_annotations(log, ann)
    except ValueError as ex:
        return f"error: {ex}"


def run_log_tools(variant: str, tmp: Path, monkeypatch) -> dict:
    from mjrl import dealin_rank, diagnose_dealin, measure, samples

    EditedEnv.variant = variant
    fake = type("mj_py_edited", (), {k: getattr(mj_py, k) for k in dir(mj_py) if not k.startswith("__")})
    fake.VecEnv = EditedEnv
    for mod in (dealin_rank, diagnose_dealin, measure, samples):
        monkeypatch.setattr(mod, "mj_py", fake, raising=False)
    cfg = tiny_cfg()
    cfg.eval.walls = 6
    cfg.samples.games = 12
    m = tiny_model(cfg)
    dev = torch.device("cpu")
    res = {}
    fins = dealin_rank.play(cfg, m, 6, True, dev, 3)
    res["dealin_rank"] = dealin_rank.count(fins)
    res["diagnose_dealin"] = dict(diagnose_dealin.play(cfg, m, 6, True, 3))
    acts = measure.Acts()
    layout = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, overrides=cfg.env.overrides()).policy_layout
    res["measure"] = measure.run(m, cfg, 12, 5, (1,), acts, layout, dev)
    paths = samples.play_mode(cfg, m, dev, tmp / variant, 0, "d147", "greedy")
    logs = sorted(p for p in paths if p.name.endswith(".mjlog.jsonl"))
    res["validate"] = [validate(p.read_text(encoding="utf-8"), p.with_name(p.name.replace(".mjlog.", ".annot.")).read_text(encoding="utf-8"))
                       for p in logs]
    return json.loads(json.dumps(res, default=str, sort_keys=True))


@pytest.mark.parametrize("variant", VARIANTS[1:])
def test_d147_log_tools_ignore_the_field(variant, tmp_path, monkeypatch):
    """放銃と着順（dealin_rank）・放銃の内訳（diagnose_dealin）・打ち方の指標（measure）・注釈の再生の確かめ（validate_annotations）が、
    kita・ankan・kakan の tsumogiri の欄を消しても、全部 true・全部 false にしても、そのままのときと同じ"""
    base = run_log_tools("as_is", tmp_path, monkeypatch)
    other = run_log_tools(variant, tmp_path, monkeypatch)
    if variant != "stripped" and engine_format_version() == "0.5":
        # 実装の前の再生（mj-log replay）は牌譜のイベントの欄を全部比べるので、欄を足した牌譜は通らない。実装の後は通ることを確かめる
        base.pop("validate")
        other.pop("validate")
    assert other == base


def engine_format_version() -> str:
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=1, seed=0, record_logs=True, overrides="[table]\nlength = 'single'")
    b = env.observe()
    while True:
        b = env.step(b["decision_id"], np.array([int(np.nonzero(m)[0][0]) for m in b["mask"]], np.int64))
        if b["finished"]:
            return json.loads(b["finished"][0]["log_jsonl"].splitlines()[0])["format_version"]


# ---- D-150：Linux の CI でも見張る形（小数の計算のぶれに左右されない）
class SeededCategorical:
    """モデルの出力に頼らない行動の選び方：合法手（ロジットが -1e9 で埋められていないもの）から、種で決まる乱数で選ぶ。
    表の並びは env.threads = 1 で決まるので、同じコードなら OS・計算機によらず同じ行動になる"""

    rng = np.random.default_rng(0)

    def __init__(self, logits=None, **_):
        self.logits = logits

    def sample(self):
        lg = self.logits.detach().float().cpu().numpy()
        a = [int(SeededCategorical.rng.choice(np.nonzero(r > -1e8)[0])) for r in lg]
        return torch.tensor(a, dtype=torch.int64, device=self.logits.device)

    def log_prob(self, a):
        return torch.zeros(len(a), device=a.device)


# モデルの出力（小数）から作る欄は比べない
FLOAT_FROM_MODEL = {"logp", "value"}
# D-150 で固定した欄（D-151・D-152 で足した予測の頭の入力・答えの欄は、今までの欄が変わらないことを見るために外す。足した欄は別のテスト）
D150_KEYS = ("action", "aux", "cand_waits", "cand_x", "critic", "delta_rel", "events", "events_len", "label_deal_in", "mask", "outcome_ok",
             "policy", "winner_rel", "yaku", "yaku_has")


def test_d150_rollout_rows_with_seeded_actions(tmp_path, monkeypatch):
    """種で決まる行動で 3 回分の rollout を集め、行（観測・合法手の印・行動・報酬・done・next・φ・予測の頭の答え）をバイト単位で比べる。
    モデルの出力（logp・value）以外は、エンジンと numpy の決まった計算なので、どの OS でも同じ値になる（Linux の CI でも見張る）"""
    from mjrl import rollout
    from mjrl.train import Trainer

    torch.manual_seed(0)
    SeededCategorical.rng = np.random.default_rng(20261206)
    monkeypatch.setattr(rollout.torch.distributions, "Categorical", SeededCategorical)
    cfg = tiny_cfg()
    cfg.ppo.steps_per_update = 120  # 1 局が終わる（done・報酬・予測の頭の答えの行が入る）だけの長さ
    cfg.model.predict = cfg.model.cand_head = cfg.model.cand_v2 = cfg.model.cand_kan = True  # 予測の頭の答え（D-100）の行も作る
    tr = Trainer(cfg, tmp_path / "run")
    tr._opponents()
    out = []
    keys = None
    for _ in range(3):
        rows = tr.collector.collect(tr.model, tr.opponents, tr.timer, tr.sampler, tr.accum)
        parts = [np.ascontiguousarray(x).tobytes() for x in (rows.table, rows.seat, rows.game_id, rows.step, rows.phi, rows.reward,
                                                             rows.done, rows.next)]
        keys = sorted(k for k in rows.t if k in D150_KEYS)
        for name in keys:
            parts.append(name.encode() + rows.t[name].detach().cpu().contiguous().numpy().tobytes())
        out.append({"n": len(rows), "done": int(rows.done.sum()), "sha": sha(*parts)})
    assert all(o["n"] > 0 for o in out) and sum(o["done"] for o in out) > 0
    assert "action" in keys and "mask" in keys
    check_golden("rollout_seeded", {"updates": out, "keys": keys})


PROBE = r"""
import hashlib, json, os, sys, tempfile
from pathlib import Path
import numpy as np, torch
sys.path.insert(0, sys.argv[1])
from test_d147_learning_unchanged import tiny_cfg
from mjrl.train import Trainer
if os.environ.get("D150_THREADS"):
    torch.set_num_threads(int(os.environ["D150_THREADS"]))
torch.manual_seed(0)
tr = Trainer(tiny_cfg(), Path(tempfile.mkdtemp()) / "run")
tr.train(max_updates=3, log_every=0)
h = hashlib.sha256()
for k, v in sorted(tr.model.state_dict().items()):
    h.update(k.encode() + v.detach().cpu().contiguous().numpy().tobytes())
print("D150_PROBE_RESULT", h.hexdigest())
"""


def test_d150_float_variance_probe(tmp_path):
    """D-150 の調べ（比べない）：小さなモデルの 3 回の更新の後の重みが、PyTorch のスレッドの数・CPU の命令の選び方の設定でどう変わるかを出す。
    CI を何度か回して、同じ設定で値が変わらないかを見る（結果は警告として出る）"""
    import platform
    import subprocess

    cpu = platform.processor() or ""
    try:
        cpu = next(x.split(":", 1)[1].strip() for x in Path("/proc/cpuinfo").read_text().splitlines() if x.startswith("model name"))
    except (OSError, StopIteration):
        pass
    settings = {
        "default": {},
        "threads1": {"D150_THREADS": "1", "OMP_NUM_THREADS": "1", "MKL_NUM_THREADS": "1"},
        "threads1_generic_cpu": {"D150_THREADS": "1", "OMP_NUM_THREADS": "1", "MKL_NUM_THREADS": "1", "ATEN_CPU_CAPABILITY": "default",
                                 "MKL_CBWR": "COMPATIBLE", "DNNL_MAX_CPU_ISA": "SSE41"},
    }
    res = {}
    for name, env in settings.items():
        r = subprocess.run([sys.executable, "-c", PROBE, str(Path(__file__).parent)], env={**os.environ, **env}, capture_output=True,
                           text=True, timeout=900)
        line = [x for x in r.stdout.splitlines() if x.startswith("D150_PROBE_RESULT")]
        res[name] = line[0].split()[1][:16] if line else f"error {r.returncode}: {r.stderr[-300:]}"
    warnings.warn(f"D150_PROBE {sys.platform} cpu={cpu!r} {json.dumps(res)}")
    assert all(not v.startswith("error") for v in res.values()), res
