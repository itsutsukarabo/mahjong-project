"""mjrl のテスト（CPU で数十秒。`uv run pytest python/mjrl/tests`）。"""

from __future__ import annotations

import json
import shutil
import tempfile
from pathlib import Path

import mj_py
import numpy as np
import pytest
import torch

from mjrl import checkpoint
from mjrl.config import Config, load
from mjrl.evaluate import Evaluator
from mjrl.model import Dims, MjModel
from mjrl.pool import LATEST, Pool
from mjrl.rating import fit
from mjrl.rollout import Rows, gae
from mjrl.samples import play_and_write
from mjrl.ppo import minibatches
from mjrl.stats import DiscardStats, dahai_tiles, read_jsonl
from mjrl.train import Trainer

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


def tiny(**over) -> Config:
    cfg = load(CONFIGS / "tiny-test.toml")
    for k, v in over.items():
        sec, key = k.split("__")
        setattr(getattr(cfg, sec), key, v)
    return cfg


def env_batch(rows: int = 64) -> dict:
    env = mj_py.VecEnv(num_tables=16, seed=5, overrides="[table]\nlength = 'single'")
    rng = np.random.default_rng(0)
    b = env.observe()
    out = []
    n = 0
    while n < rows:
        out.append(b)
        n += len(b["decision_id"])
        a = (rng.random(b["mask"].shape) * b["mask"]).argmax(1).astype(np.int64)
        b = env.step(b["decision_id"], a)
    keys = ["policy", "events", "events_len", "mask", "critic", "aux"]
    return {k: torch.from_numpy(np.concatenate([x[k] for x in out])[:rows]) for k in keys}


def test_policy_does_not_depend_on_critic_input():
    """D-049：隠れた情報（critic）を乱数に変えても、方策の出力（と補助タスクの頭）は変わらない。価値は変わる"""
    torch.manual_seed(0)
    cfg = tiny()
    t = env_batch()
    m = MjModel(cfg.model, Dims(t["policy"].shape[1], t["critic"].shape[1], 192))
    m.eval()
    with torch.no_grad():
        a = m(t["policy"], t["events"], t["events_len"], t["mask"], t["critic"])
        noise = torch.randn_like(t["critic"]) * 3
        b = m(t["policy"], t["events"], t["events_len"], t["mask"], noise)
        c = m(t["policy"], t["events"], t["events_len"], t["mask"], None)
    assert torch.equal(a.logits, b.logits)
    assert torch.equal(a.logits, c.logits)
    for k in ("hand", "shanten", "tenpai", "waits"):
        assert torch.equal(getattr(a, k), getattr(b, k))
    assert not torch.allclose(a.value, b.value)
    # 勾配でも：方策の損失から critic の入力の枝へ勾配が流れない
    m.zero_grad()
    out = m(t["policy"], t["events"], t["events_len"], t["mask"], t["critic"])
    torch.log_softmax(out.logits, -1).sum().backward()
    assert all(p.grad is None or torch.count_nonzero(p.grad) == 0 for p in m.critic_in.parameters())


def test_illegal_actions_get_zero_probability():
    torch.manual_seed(1)
    cfg = tiny()
    t = env_batch()
    m = MjModel(cfg.model, Dims(t["policy"].shape[1], t["critic"].shape[1], 192))
    with torch.no_grad():
        p = torch.softmax(m(t["policy"], t["events"], t["events_len"], t["mask"], None).logits, -1)
    assert float(p[~t["mask"]].max()) == 0.0


def ref_gae(rows: Rows, v: np.ndarray, gamma: float, lam: float) -> np.ndarray:
    """1行ずつ後ろからたどる素朴な GAE（テストの基準）"""
    adv = np.zeros(len(rows))
    for i in reversed(range(len(rows))):
        nx = rows.next[i]
        if rows.done[i]:
            adv[i] = rows.reward[i] - v[i]
        elif nx >= 0:
            adv[i] = rows.reward[i] + gamma * v[nx] - v[i] + gamma * lam * adv[nx]
    return adv


def test_gae_matches_reference():
    rng = np.random.default_rng(0)
    # 3本の軌跡（step の順に行が並ぶ）。1本目は終わり、2本目は末尾が未解決、3本目は持ち越し（step = -1）から始まる
    step = np.array([-1, 0, 0, 1, 1, 2, 2, 3, 4])
    nxt = np.array([2, 3, 4, 5, 6, 7, -1, 8, -1])
    done = np.array([False, False, False, False, False, True, False, False, True])
    rows = Rows(step=step, next=nxt, done=done, reward=rng.normal(size=9), table=np.zeros(9, np.int64))
    v = rng.normal(size=9)
    adv, ret, train = gae(rows, v, 0.99, 0.9)
    ref = ref_gae(rows, v, 0.99, 0.9)
    assert np.allclose(adv[train], ref[train])
    assert list(train) == [True, True, True, True, True, True, False, True, True]
    assert np.allclose(ret, adv + v)


def test_pool_assignment():
    cfg = tiny()
    p = Pool(cfg.pool, 1)
    g = np.arange(1000)
    assert (p.assign(g, 3) == LATEST).all()
    cfg.pool.self_only = False
    cfg.pool.n = 4
    p = Pool(cfg.pool, 1)
    # 過去がまだない：全員が最新で埋まる
    assert (p.assign(g, 3) == LATEST).all()
    p.past = [type("E", (), {"version": v})() for v in (10, 20)]
    a = p.assign(g, 3)
    assert np.array_equal(a, p.assign(g, 3)), "deterministic"
    assert ((a == LATEST).any(axis=1)).all(), "at least one latest per table"
    frac = (a == LATEST).mean()
    assert 0.5 < frac < 0.85, frac  # 最新 50% ＋ 過去の窓の空き（n=4 のうち 2）を最新で埋める
    # 新しいものほど多い
    assert (a == 20).sum() > (a == 10).sum() > 0


def test_rating_recovers_strength():
    # A が B に 3:1 → Elo の差 ≈ 400 log10(3) ≈ 191
    r = fit([{"a": "A", "b": "B", "wins_a": 3000, "wins_b": 1000, "draws": 0}, {"a": "A", "b": "rulebot", "wins_a": 2000, "wins_b": 2000, "draws": 0}])
    assert r["rulebot"] == 1000.0
    assert abs((r["A"] - r["B"]) - 190.8) < 5
    assert abs(r["A"] - 1000.0) < 5


def test_samples_open_in_replay(tmp_path):
    """自己対戦の牌譜と注釈が、エンジンで再生して判断ポイント・選択肢と一致する（牌譜再生画面でそのまま開ける）"""
    cfg = tiny()
    cfg.samples.games = 2
    t = env_batch(8)
    m = MjModel(cfg.model, Dims(t["policy"].shape[1], t["critic"].shape[1], 192))
    paths = play_and_write(cfg, m, torch.device("cpu"), tmp_path, 0, "tiny@u0")
    assert len(paths) == 4
    seeds: dict[str, list[int]] = {"sample": [], "greedy": []}
    for p in paths:
        mode = p.name.split(".")[-3]
        assert mode in seeds
        ann = p.with_name(p.name.replace(".mjlog.jsonl", ".annot.jsonl"))
        n = mj_py.validate_annotations(p.read_text(encoding="utf-8"), ann.read_text(encoding="utf-8"))
        assert n > 5
        rows = [json.loads(x) for x in ann.read_text(encoding="utf-8").splitlines()]
        assert all(r["selection"] == mode for r in rows)
        if mode == "greedy":
            # 一番確率の高い行動を選んでいる（同じ確率なら番号の小さい方 ＝ policy の並びの先）
            assert all(r["decision"] == max(r["policy"], key=lambda x: x[1])[0] for r in rows)
        first = json.loads(p.read_text(encoding="utf-8").splitlines()[0])
        seeds[mode].append(first["seed"]["game_seed"])
    # 抽選と一番確率の高い行動は同じ牌山（別の game_id）
    assert sorted(seeds["sample"]) == sorted(seeds["greedy"])


def run_updates(run: Path, cfg: Config, n: int) -> Trainer:
    tr = Trainer(cfg, run)
    tr.train(max_updates=n, log_every=0)
    return tr


@pytest.mark.parametrize("self_only", [True, False])
def test_resume_matches_uninterrupted(tmp_path, self_only):
    """途中で止めて再開しても、止めずに回したのと同じ形の記録になる（D-058：数値の完全な再現は求めない）"""
    over = dict(pool__self_only=self_only, pool__save_every=2, pool__n=2, pool__memorial_every=4, samples__every=0)
    a = run_updates(tmp_path / "a", tiny(**over), 6)
    b1 = run_updates(tmp_path / "b", tiny(**over), 3)
    gi = b1.collector.env.next_game_index
    del b1
    b2 = Trainer(tiny(**over), tmp_path / "b")
    assert b2.update_idx == 3
    # 再開した環境は保存した通し番号から卓の数だけ新しい対局を始める（進行中だった対局は捨てる）
    assert b2.collector.env.next_game_index == gi + b2.cfg.env.tables, "env restarts from the saved game index"
    b2.train(max_updates=3, log_every=0)
    sa = read_jsonl(tmp_path / "a" / "stats.jsonl")
    sb = read_jsonl(tmp_path / "b" / "stats.jsonl")
    assert [r["update"] for r in sa] == [r["update"] for r in sb] == list(range(1, 7))
    assert b2.update_idx == a.update_idx == 6
    assert [e.version for e in b2.pool.past] == [e.version for e in a.pool.past]
    assert [e.version for e in b2.pool.memorial] == [e.version for e in a.pool.memorial]
    if not self_only:
        assert [e.version for e in a.pool.past] == [4, 6]
    ev = [json.loads(x)["event"] for x in (tmp_path / "b" / "events.jsonl").read_text(encoding="utf-8").splitlines()]
    assert ev.count("resume") == 1
    # チェックポイントは壊れずに読める・古いものは消える
    ck = checkpoint.latest(tmp_path / "b" / "ckpt")
    assert ck is not None and ck.name == "u0000006.pt"
    assert len(list((tmp_path / "b" / "ckpt").glob("u*.pt"))) <= 2
    # 評価のプロセス（別のプロセスで回す前提。ここでは同じプロセスで1回）
    ev = Evaluator(tmp_path / "b", walls=2)
    rows = [ev.evaluate(p) for p in ev.pending()]
    assert rows and all("rulebot" in r["results"] for r in rows)
    # 抽選（レーティングの既定）と一番確率の高い行動の両方で評価する
    assert all(r["mode"] == "sample" and "rulebot" in r["results_by_mode"]["greedy"] for r in rows)
    rt = read_jsonl(tmp_path / "b" / "rating.jsonl")
    assert rt and set(rt[-1]["by_mode"]) == {"sample", "greedy"}
    assert read_jsonl(tmp_path / "b" / "curriculum.jsonl")
    # 評価の途中で落ちた後：eval.jsonl に行のない候補の組を消し、評価済みなのに残った待ちのファイルを消す
    pairs = tmp_path / "b" / "pairs.jsonl"
    n_pairs = len(read_jsonl(pairs))
    with open(pairs, "a", encoding="utf-8") as f:
        f.write(json.dumps({"a": "u9999999", "b": "rulebot", "update": 9999999, "mode": "sample", "wins_a": 1, "wins_b": 0, "draws": 0}) + "\n")
    q = tmp_path / "b" / "eval_queue"
    q.mkdir(exist_ok=True)
    (q / f"{rows[0]['candidate']}.pt").write_bytes(b"x")
    ev2 = Evaluator(tmp_path / "b", walls=2)
    assert len(read_jsonl(pairs)) == n_pairs
    assert ev2.pending() == [] and not (q / f"{rows[0]['candidate']}.pt").exists()


@pytest.mark.skipif(not torch.cuda.is_available(), reason="GPU を見せていない（既定。conftest.py）。学習の起動の前に MJ_TEST_GPU=1 で手で回す")
def test_resume_on_gpu(tmp_path):
    """GPU に読み込んだチェックポイントから再開できる（乱数の状態の tensor が GPU に移っても戻せる。試運転で見つけた不具合）"""
    over = dict(samples__every=0)
    cfg = tiny(**over)
    cfg.device = "cuda"
    cfg.gpu.memory_fraction = 0.1
    run_updates(tmp_path / "g", cfg, 2)
    cfg2 = tiny(**over)
    cfg2.device = "cuda"
    cfg2.gpu.memory_fraction = 0.1
    tr = Trainer(cfg2, tmp_path / "g")
    assert tr.update_idx == 2
    tr.train(max_updates=1, log_every=0)
    assert tr.update_idx == 3


@pytest.mark.parametrize("grouped", [False, True])
def test_minibatches_cover_every_row_once(grouped):
    """ミニバッチは学習する行をちょうど1回ずつ含む。長さでまとめたときは、ミニバッチの中の長さの幅が混ぜた場合より狭い（D-063）"""
    gen = torch.Generator().manual_seed(0)
    idx = torch.arange(10, 1010)
    lens = torch.randint(1, 192, (1000,), generator=gen)
    mbs = minibatches(idx, lens, 128, grouped, gen)
    allv = torch.cat(mbs)
    assert sorted(allv.tolist()) == idx.tolist()
    assert all(len(m) >= 64 for m in mbs)
    spread = np.mean([float(lens[m - 10].max() - lens[m - 10].min()) for m in mbs])
    assert (spread < 40) if grouped else (spread > 150)


def test_discard_stats_read_rust_shanten():
    """打牌の候補ごとのシャンテン数の読み方が Rust の値と合う：14枚形（和了形を除く）では、候補の中の最小 ＝ 今のシャンテン数。
    最小の候補を選べば悪化は 0、最大の候補（最小より大きいとき）を選べば必ず悪化に数える"""
    env = mj_py.VecEnv(num_tables=16, seed=7, overrides="[table]\nlength = 'single'")
    names = mj_py.action_names()
    ds = DiscardStats(env.policy_layout, names, 3)
    tile = dahai_tiles(names)
    assert names[int(np.nonzero(tile == 0)[0][0])] == "dahai:1m"
    rng = np.random.default_rng(1)
    b = env.observe()
    checked = 0
    for _ in range(300):
        pol = b["policy"]
        cand = pol[:, ds.dc : ds.dc + 37] > 0.5
        csh = np.rint(pol[:, ds.dc + 37 : ds.dc + 74] * 8 - 1)
        has = cand.any(1)
        best = np.where(cand, csh, 99).min(1)
        sh = b["shanten"].astype(np.int64)
        m = has & (sh >= 0)
        assert (best[m] == sh[m]).all()
        checked += int(m.sum())
        # 打牌の行動のうち、切った後のシャンテン数が最小／最大のもの
        acts_best = np.zeros(len(pol), np.int64)
        acts_worst = np.zeros(len(pol), np.int64)
        for i in np.nonzero(has)[0]:
            legal = [a for a in np.nonzero(b["mask"][i])[0] if tile[a] >= 0]
            v = [csh[i, tile[a]] for a in legal]
            acts_best[i] = legal[int(np.argmin(v))]
            acts_worst[i] = legal[int(np.argmax(v))]
        ds.add(pol[has], {"sample": acts_best[has], "greedy": acts_worst[has]})
        a = (rng.random(b["mask"].shape) * b["mask"]).argmax(1).astype(np.int64)
        b = env.step(b["decision_id"], a)
    out = ds.take()
    assert checked > 500
    for c in DiscardStats.CONDS:
        assert out["sample"][c]["worsen"] == 0
    tot = sum(out["greedy"][c]["discards"] for c in DiscardStats.CONDS)
    worse = sum(out["greedy"][c]["worsen"] for c in DiscardStats.CONDS)
    assert tot > 500 and worse > 0.5 * tot
    assert out["greedy"]["opp_riichi"]["discards"] > 0


def test_grad_shares_recorded(tmp_path):
    """共有の幹にかかる勾配の大きさの割合が項ごとに記録され、合計が 1（D-061）。長さでまとめたミニバッチでも学習が回る（D-063）"""
    cfg = tiny(samples__every=0, ppo__length_grouped=True, ppo__adv_norm="batch")
    tr = run_updates(tmp_path / "g", cfg, 2)
    st = read_jsonl(tmp_path / "g" / "stats.jsonl")
    tr_ = st[-1]["train"]
    keys = ["policy", "value", "entropy", "opp_hand", "opp_shanten", "opp_tenpai", "opp_waits"]
    assert abs(sum(tr_[f"grad_share_{k}"] for k in keys) - 1) < 1e-6
    assert all(tr_[f"grad_trunk_{k}"] > 0 for k in keys)
    d = st[-1]["discard"]
    assert d["sample"]["no_riichi"]["discards"] > 0
    assert "slow_update" in st[-1]
    del tr


def test_reward_1b_is_signed_log1p_of_hora_delta():
    """①-b の報酬：和了の精算（hora_delta）を 1万点で割って log1p で縮める。符号は保つ（RL_TRAINING §2.3）"""
    from mjrl.config import RewardCfg
    from mjrl.rollout import terminal_reward

    fa = {"hora_delta": np.array([[12000, -12000, 0], [-3900, 0, 3900]]), "score_delta": np.array([[11000, -12000, 1000], [0, 0, 0]]),
          "hora": np.array([[1, 0, 0], [0, 0, 1]])}
    r = terminal_reward(RewardCfg(stage="1b", b_source="hora_delta"), fa)
    assert np.allclose(r, np.sign(fa["hora_delta"]) * np.log1p(np.abs(fa["hora_delta"]) / 10000))
    assert r[0, 0] == pytest.approx(np.log1p(1.2)) and r[0, 1] == pytest.approx(-np.log1p(1.2)) and r[0, 2] == 0
    r2 = terminal_reward(RewardCfg(stage="1b"), fa)  # D-073：既定は局の点数の移動すべて（score_delta）
    assert r2[0, 2] == pytest.approx(np.log1p(0.1))
    assert (terminal_reward(RewardCfg(stage="1a"), fa) == fa["hora"]).all()


def test_pool_runs_with_1b(tmp_path):
    """①-b の対戦相手のプール（D-052）が学習の中で動く：過去のモデルが入り、席が最新と過去に分かれ、学習の行は最新の席だけ"""
    cfg = tiny(samples__every=0, pool__self_only=False, pool__save_every=2, pool__n=2, pool__memorial_every=100)
    cfg.reward.stage = "1b"
    tr = run_updates(tmp_path / "p", cfg, 7)
    st = read_jsonl(tmp_path / "p" / "stats.jsonl")
    assert [e.version for e in tr.pool.past] == [4, 6]
    labels = set().union(*(r["play"].keys() for r in st[3:]))
    assert "latest" in labels and any(x.startswith("v") for x in labels), labels
    # 対局が終わらなかった更新は None（小さな設定では起こる）
    assert any(r["reward"]["terminal_mean_latest"] is not None for r in st)
    assert all("hora_delta" in r["play"]["latest"]["counts"] for r in st if "latest" in r["play"])


class _DiscardStub(torch.nn.Module):
    """打牌の候補のうち「切った後のシャンテン数」が最大（worst）か最小（best）の牌を選ぶ打ち手（シャンテン報酬のテスト用）"""

    def __init__(self, layout, dims, worst: bool):
        super().__init__()
        from mjrl.stats import dahai_tiles

        off = {n: o for n, o, _ in layout}
        self.dc = off["discard_candidates"]
        self.tile = torch.from_numpy(dahai_tiles(mj_py.action_names()))
        self.worst = worst
        self.dims = dims
        self.w = torch.nn.Parameter(torch.zeros(1))

    def forward(self, policy, events, events_len, mask, critic, cand_x=None, cand_waits=None):
        from mjrl.model import Output

        b = policy.shape[0]
        sh = policy[:, self.dc + 37 : self.dc + 74] * 8 - 1  # (B, 37)
        t = self.tile.clamp(min=0)
        score = sh[:, t] * (1.0 if self.worst else -1.0)  # 打牌の行動ごとの切った後のシャンテン数
        logits = torch.where(self.tile >= 0, score * 50.0, torch.zeros_like(score))
        logits = logits.masked_fill(~mask, -1e9)
        z = torch.zeros(b)
        return Output(logits=logits, value=z, hand=torch.zeros(b, 3, 34, 5), shanten=torch.zeros(b, 3, 10), tenpai=torch.zeros(b, 3), waits=torch.zeros(b, 3, 34))


@pytest.mark.parametrize("worst", [True, False])
def test_shanten_shaping_sign_and_timing(worst):
    """ポテンシャル型のシャンテン報酬（D-051）：行の報酬 = γΦ(その席の次の判断ポイント) − Φ(この判断ポイント)、局の終わりは 終わりの報酬 − Φ。
    Φ = −係数 × シャンテン数（普通の手・七対子・国士無双の最小、観測の自分のシャンテン数）。
    シャンテン数が戻る（次の判断ポイントで増える）行は負、進む行は正。わざとシャンテン数を戻す打ち手では負の行が多く、最善の打ち手では少ない"""
    from mjrl.pool import Pool
    from mjrl.rollout import Collector
    from mjrl.stats import Accum
    from mjrl.timing import GpuSampler, Timer

    cfg = tiny()
    cfg.env.tables = 16
    cfg.ppo.steps_per_update = 150
    col = Collector(cfg, Pool(cfg.pool, 0), torch.device("cpu"))
    stub = _DiscardStub(col.env.policy_layout, None, worst)

    class _G:
        def sample(self):
            pass

    rows = col.collect(stub, {}, Timer(), _G(), Accum())
    g, c = cfg.ppo.gamma, cfg.reward.shanten_coef
    sh = -rows.phi / c
    nxt = rows.next
    mid = (nxt >= 0) & ~rows.done
    exp = g * rows.phi[nxt[mid]] - rows.phi[mid]
    assert np.allclose(rows.reward[mid], exp)
    up = mid.copy()
    up[mid] = sh[nxt[mid]] > sh[mid]  # 次の判断ポイントでシャンテン数が増えた（戻った）
    down = mid.copy()
    down[mid] = sh[nxt[mid]] < sh[mid]
    assert up.any() and down.any()
    assert (rows.reward[up] < 0).all() and (rows.reward[down] > 0).all()
    # 次の判断ポイントは同じ卓・同じ席・同じ対局で、後の step
    assert (rows.table[nxt[mid]] == rows.table[mid]).all() and (rows.seat[nxt[mid]] == rows.seat[mid]).all()
    assert (rows.game_id[nxt[mid]] == rows.game_id[mid]).all() and (rows.step[nxt[mid]] > rows.step[mid]).all()
    # 局の終わり：①-a は 和了 − Φ（Φ_end = 0）
    d = rows.done
    assert d.any()
    assert np.allclose(rows.reward[d] + rows.phi[d], np.round(rows.reward[d] + rows.phi[d]))
    frac_up = up.sum() / mid.sum()
    if worst:
        assert frac_up > 0.15, frac_up
    else:
        assert frac_up < 0.1, frac_up


class _TripletBreaker(_DiscardStub):
    """暗刻があればその牌を切り、なければ切った後のシャンテン数が最小の牌を切る"""

    def __init__(self, layout, dims):
        super().__init__(layout, dims, worst=False)
        off = {n: o for n, o, _ in layout}
        self.ho = off["hand"]
        from mjrl.diagnose import SLOT_KIND

        self.kind = torch.from_numpy(SLOT_KIND)

    def forward(self, policy, events, events_len, mask, critic, cand_x=None, cand_waits=None):
        out = super().forward(policy, events, events_len, mask, critic, cand_x)
        cnt = torch.round(policy[:, self.ho : self.ho + 34] * 4)  # 手の中の牌の種類ごとの枚数
        t = self.tile.clamp(min=0)
        trip = (cnt[:, self.kind[t]] == 3) & (self.tile >= 0)
        out.logits = torch.where(trip & mask, out.logits + 1000.0, out.logits)
        return out


def test_breaking_a_triplet_gets_negative_shaping():
    """暗刻から1枚切ってシャンテン数が戻る打牌：その席の次の判断ポイントが（ツモの前の）他家の打牌への応答なら、報酬は負（γΦ' − Φ < 0）"""
    from mjrl.diagnose import SLOT_KIND
    from mjrl.pool import Pool
    from mjrl.rollout import Collector
    from mjrl.stats import Accum
    from mjrl.timing import Timer

    cfg = tiny()
    cfg.env.tables = 32
    cfg.ppo.steps_per_update = 150
    col = Collector(cfg, Pool(cfg.pool, 0), torch.device("cpu"))
    off = {n: o for n, o, _ in col.env.policy_layout}
    dc, ho = off["discard_candidates"], off["hand"]
    stub = _TripletBreaker(col.env.policy_layout, None)

    class _G:
        def sample(self):
            pass

    rows = col.collect(stub, {}, Timer(), _G(), Accum())
    pol = rows.t["policy"].numpy()
    act = rows.t["action"].numpy()
    msk = rows.t["mask"].numpy()
    tile = stub.tile.numpy()
    names = mj_py.action_names()
    pass_id = names.index("pass")
    checked = 0
    for i in np.nonzero((rows.next >= 0) & ~rows.done)[0]:
        t = tile[act[i]]
        if t < 0:
            continue
        k = SLOT_KIND[t]
        if round(pol[i, ho + k] * 4) != 3:
            continue
        cand = pol[i, dc : dc + 37] > 0.5
        csh = np.rint(pol[i, dc + 37 : dc + 74] * 8 - 1)
        if not csh[t] > csh[cand].min():
            continue  # 暗刻を崩してもシャンテン数が戻らない場面
        j = rows.next[i]
        if not msk[j, pass_id]:
            continue  # 次がツモの後の判断（ツモでシャンテン数が戻ることがある）
        assert rows.reward[i] < 0, (i, rows.reward[i])
        checked += 1
    assert checked >= 3, checked


def _cand_env_batch():
    env = mj_py.VecEnv(num_tables=16, seed=5, overrides="[table]\nlength = 'single'")
    from mjrl.model import dims_of

    return env, dims_of(env)


def test_cand_head_starts_at_zero_and_maps_discards():
    """D-071：候補ごとの項は 0 から始まる（入れた直後の方策は入れないときと同じ）。打牌・立直の打牌の行動だけに、その牌の候補の項が足される"""
    from mjrl.config import ModelCfg
    from mjrl.model import cand_tables

    env, dims = _cand_env_batch()
    t = env_batch(64)
    torch.manual_seed(0)
    a = MjModel(ModelCfg(layers=1, d_model=32, heads=2, ff=64, critic_hidden=16), dims)
    torch.manual_seed(0)
    b = MjModel(ModelCfg(layers=1, d_model=32, heads=2, ff=64, critic_hidden=16, cand_head=True, cand_hidden=8), dims)
    b.load_state_dict(a.state_dict(), strict=False)
    oa = a(t["policy"], t["events"], t["events_len"], t["mask"], t["critic"])
    ob = b(t["policy"], t["events"], t["events_len"], t["mask"], t["critic"])
    assert torch.equal(oa.logits, ob.logits)
    # 最後の層を動かすと、打牌の行動だけが変わり、同じ牌の手出し・ツモ切り・立直の打牌には同じ項が足される
    torch.nn.init.normal_(b.cand_head[-1].weight)
    term = b.cand_logits(t["policy"])
    slot, _ = cand_tables()
    names = mj_py.action_names()
    assert (term[:, torch.from_numpy(slot < 0)] == 0).all()
    i5 = names.index("dahai:5m")
    assert torch.allclose(term[:, i5], term[:, names.index("dahai:5m:tsumogiri")])
    assert torch.allclose(term[:, i5], term[:, names.index("reach:5m")])
    # 隠れた情報を変えても方策は変わらない（D-049）
    t2 = dict(t)
    t2["critic"] = torch.rand_like(t["critic"])
    assert torch.equal(b(t["policy"], t["events"], t["events_len"], t["mask"], t["critic"]).logits,
                       b(t2["policy"], t2["events"], t2["events_len"], t2["mask"], t2["critic"]).logits)


def test_s1a2_options_run(tmp_path):
    """D-070・D-071・D-072 の設定で学習が回る：鳴きの判断のエントロピーと下限の損失が記録され、決めた更新の回数で止まり、
    比べるためのモデルが残り、牌譜は選び方ごとの局の数だけ書かれる"""
    cfg = tiny(model__cand_head=True, model__cand_hidden=8, ppo__call_ent_coef=0.5, ckpt__model_snapshots=(2, 3),
               samples__every=3, samples__games_sample=1, samples__games_greedy=2)
    cfg.stop_at_update = 4
    tr = run_updates(tmp_path / "s", cfg, 10)
    assert tr.update_idx == 4
    st = read_jsonl(tmp_path / "s" / "stats.jsonl")
    assert len(st) == 4
    assert all("loss_call_floor" in r["train"] and "call_below_floor_frac" in r["train"] for r in st)
    assert any(r["train"]["call_rows"] > 0 for r in st)
    assert sorted(p.name for p in (tmp_path / "s" / "models").glob("snap_*")) == ["snap_u0000002.pt", "snap_u0000003.pt"]
    s3 = sorted(p.name for p in (tmp_path / "s" / "samples" / "u0000003").glob("*.mjlog.jsonl"))
    assert sum(".greedy." in n for n in s3) == 2 and sum(".sample." in n for n in s3) == 1
    ev = [json.loads(x)["event"] for x in (tmp_path / "s" / "events.jsonl").read_text(encoding="utf-8").splitlines()]
    assert "stop_at_update" in ev
    # スナップショットは cand_head 付きで読み直せる
    from mjrl.train import load_model_file

    m = load_model_file(tmp_path / "s" / "models" / "snap_u0000003.pt", torch.device("cpu"))
    assert m.cand_head is not None


def test_reward_1b_extreme_values():
    """D-074：大きな放銃（負の値）・大きな和了でも計算が壊れない（有限・符号を保つ・単調・0 は 0）"""
    from mjrl.config import RewardCfg
    from mjrl.rollout import terminal_reward

    v = np.array([[-10**9, -200000, -96000, -48000, -12000, -1000, -100, 0, 100, 1000, 12000, 48000, 96000, 200000, 10**9]], dtype=np.int64)
    r = terminal_reward(RewardCfg(stage="1b"), {"score_delta": v})[0]
    assert np.isfinite(r).all()
    assert (np.sign(r) == np.sign(v[0])).all()
    assert (np.diff(r) > 0).all()
    assert r[7] == 0
    assert np.allclose(r, -r[::-1])  # 正と負で同じ大きさ
    assert r[3] == pytest.approx(-np.log1p(4.8))  # 48,000 の放銃 → −1.758


def test_samples_names_and_all_seat_annotations(tmp_path):
    """牌譜の players の name に席の打ち手を書き、相手の席の判断にも注釈を書く（過去のモデルは確率と価値、RuleBot は選んだ行動だけ）"""
    from mjrl.pool import LATEST, Pool

    cfg = tiny(pool__self_only=False, pool__n=2, pool__latest_frac=0.5)
    cfg.samples.games = 4
    t = env_batch(8)
    from mjrl.model import dims_of

    env = mj_py.VecEnv(num_tables=1, seed=0, overrides="[table]\nlength = 'single'")
    dims = dims_of(env)
    latest = MjModel(cfg.model, dims)
    past = MjModel(cfg.model, dims)
    pool = Pool(cfg.pool, 0)
    f = tmp_path / "v.pt"
    torch.save({"model": past.state_dict()}, f)
    pool.add(200, f, tmp_path / "pool")
    paths = play_and_write(cfg, latest, torch.device("cpu"), tmp_path / "out", 0, "tiny@u300", pool, {200: past}, bots=[False, False, True])
    assert len(paths) == 8
    seen_names = set()
    for p in paths:
        log = [json.loads(x) for x in p.read_text(encoding="utf-8").splitlines()]
        names = [x["name"] for x in log[0]["players"]]
        seen_names |= set(names)
        assert names[2] == "rulebot" and all(n in ("tiny@u300", "pool@u200") for n in names[:2])
        ann_path = p.with_name(p.name.replace(".mjlog.jsonl", ".annot.jsonl"))
        n = mj_py.validate_annotations(p.read_text(encoding="utf-8"), ann_path.read_text(encoding="utf-8"))
        rows = [json.loads(x) for x in ann_path.read_text(encoding="utf-8").splitlines()]
        assert n == len(rows)
        for r in rows:
            assert r["model"] == names[r["seat"]]
            if r["model"] == "rulebot":
                assert "policy" not in r and "value" not in r
            else:
                assert "policy" in r and "value" in r
        assert any(r["model"] == "rulebot" for r in rows)
    assert "pool@u200" in seen_names and "tiny@u300" in seen_names


def test_lineage_rating_links_runs(tmp_path):
    """D-078：2つの実験の pairs.jsonl をつなぐと、つないだ点（前の実験の u175 と次の実験の u0）が同じ打ち手になり、
    同じ強さで、RuleBot は 1000 のまま。名前には実験の名前が付き、実験ごとの名前の衝突（両方の u0）が起きない"""
    from mjrl.evaluate import lineage_pairs
    from mjrl.rating import fit

    a, b = tmp_path / "s1a2", tmp_path / "s1b"
    for d, name, link in ((a, "s1a2", ""), (b, "s1b", "s1a2/u0000175")):
        d.mkdir()
        (d / "config.json").write_text(json.dumps({"name": name, "eval": {"link_u0_to": link}}), encoding="utf-8")
    row = lambda x, y, wa, wb: {"a": x, "b": y, "update": 0, "mode": "sample", "wins_a": wa, "wins_b": wb, "draws": 0}  # noqa: E731
    pa = [row("u0000000", "rulebot", 10, 90), row("u0000175", "rulebot", 45, 55), row("u0000175", "u0000000", 80, 20)]
    pb = [row("u0000000", "rulebot", 45, 55), row("u0000025", "u0000000", 60, 40), row("u0000025", "rulebot", 50, 50)]
    for d, rows in ((a, pa), (b, pb)):
        (d / "pairs.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    lp, links = lineage_pairs(b, [str(a)])
    assert links == {"s1b/u0000000": "s1a2/u0000175"}
    names = {r["a"] for r in lp} | {r["b"] for r in lp}
    assert names == {"s1a2/u0000000", "s1a2/u0000175", "s1b/u0000025", "rulebot"}
    r = fit(lp)
    assert r["rulebot"] == 1000.0
    # つないだ点は1つの打ち手：s1b/u0 の強さは s1a2/u175 の強さ（同じ値）
    assert r[links["s1b/u0000000"]] == r["s1a2/u0000175"]
    # 実験ごとのレーティング（つながない）は今までどおり
    ra = fit(read_jsonl(a / "pairs.jsonl"))
    assert set(ra) == {"u0000000", "u0000175", "rulebot"} and ra["rulebot"] == 1000.0
    # 次の実験の u0 の対戦結果（45-55）が s1a2/u175 の結果に足されている
    assert r["s1b/u0000025"] > r["s1a2/u0000175"] > r["s1a2/u0000000"]


def test_open_hand_end_stats(tmp_path):
    """鳴いた後の局の終わりの形（Rust の Kyoku::open_hand_end）：役牌を鳴いた手は、聴牌なら必ず役のある待ちがある。
    学習の統計に鳴いた局の数と役のない聴牌の割合が出る"""
    env = mj_py.VecEnv(num_tables=64, seed=3, overrides="[table]\nlength = 'single'")
    rng = np.random.default_rng(0)
    b = env.observe()
    fins = []
    while len(fins) < 300:
        a = (rng.random(b["mask"].shape) * b["mask"]).argmax(1).astype(np.int64)
        b = env.step(b["decision_id"], a)
        fins += b["finished"]
    oe = np.array([f["open_end"] for f in fins])
    oy = np.array([f["open_yakuhai"] for f in fins])
    assert (oe >= 0).sum() > 100 and oy.any()
    assert not (oy & (oe == 1)).any()
    assert ((oe == -1) <= ~oy).all()
    cfg = tiny(samples__every=0)
    run_updates(tmp_path / "o", cfg, 8)
    st = read_jsonl(tmp_path / "o" / "stats.jsonl")
    lat = [r["play"]["latest"] for r in st if "latest" in r["play"]]
    assert any("open_other_called_per_kyoku" in x or "open_yakuhai_called_per_kyoku" in x for x in lat)
    assert all("terminal_by_outcome" in r["reward"] for r in st)


def test_samples_right_after_pool_add(tmp_path):
    """プールに入れたばかりの版が牌譜の席に座っても落ちない（s1b の u100 で落ちた不具合の回帰テスト：
    プールの窓を 1 にして、牌譜の更新と同じ更新でプールに入れる）"""
    cfg = tiny(pool__self_only=False, pool__save_every=2, pool__n=1, pool__latest_frac=0.0, samples__every=2, samples__games=2)
    tr = run_updates(tmp_path / "p", cfg, 4)
    assert tr.update_idx == 4
    names = set()
    for p in (tmp_path / "p" / "samples" / "u0000004").glob("*.mjlog.jsonl"):
        names |= {x["name"] for x in json.loads(p.read_text(encoding="utf-8").splitlines()[0])["players"]}
    assert "pool@u4" in names


def test_measure_runs_and_debug_analysis_shape(tmp_path):
    """作業 7 の計測が回る（局面の分析：mj-core の kyoku::analysis を debug_obs で返す。行 × 218）"""
    from mjrl.measure import Acts, run

    env = mj_py.VecEnv(num_tables=4, seed=1, overrides="[table]\nlength = 'single'", debug_obs=True)
    b = env.observe()
    assert b["debug_analysis"].shape == (len(b["decision_id"]), 320)  # 2026-12-28：後ろに [286, 320)〔立直した後の b_nuki、RECHECK_CORRECT_PLAN §8.13〕
    cfg = tiny()
    from mjrl.model import dims_of

    m = MjModel(cfg.model, dims_of(env))
    out = run(m, cfg, 20, 3, (), Acts(), env.policy_layout)
    assert out["games"] == 20
    assert out["riichi_decisions"] or out["pon"]
    assert 0 <= out["defense"]["p_not_genbutsu"] <= 1


def test_cand_v2_starts_at_zero_and_heads_touch_only_their_actions():
    """D-083・D-084・D-087（cand_v2）：0 で始めた項で、入れた直後の方策は入れないとき（cand_head だけ）と同じ。
    立直の打牌だけの項は立直の行動だけを、ポンと見送りの項はポンできる判断だけを動かす"""
    from mjrl.config import ModelCfg
    from mjrl.model import CAND_PER_TILE, CAND_X, CAND_X_KAN, call_tables, dims_of

    env = mj_py.VecEnv(num_tables=32, seed=9, overrides="[table]\nlength = 'single'")
    assert env.cand_x_dim == CAND_X_KAN and CAND_X < CAND_X_KAN  # D-101 で末尾に北抜き・槓の区画を足した（cand_v2 の区画の位置は同じ）
    dims = dims_of(env)
    rng = np.random.default_rng(0)
    b = env.observe()
    rows = []
    while sum(len(x["decision_id"]) for x in rows) < 400:
        rows.append(b)
        a = (rng.random(b["mask"].shape) * b["mask"]).argmax(1).astype(np.int64)
        b = env.step(b["decision_id"], a)
    keys = ["policy", "events", "events_len", "mask", "critic", "cand_x"]
    t = {k: torch.from_numpy(np.concatenate([x[k] for x in rows])) for k in keys}
    assert t["cand_x"].shape[1] == CAND_X_KAN
    reach, pon, pas = call_tables()
    pon_rows = t["mask"][:, torch.from_numpy(pon)].any(1)
    o = 37 * CAND_PER_TILE
    # ポンできる判断のときだけ、ポン・見送りの特徴に「ある」が立つ
    assert torch.equal(t["cand_x"][:, o + 5] > 0.5, pon_rows)
    assert pon_rows.any() and (~pon_rows).any()
    mc = dict(layers=1, d_model=32, heads=2, ff=64, critic_hidden=16, cand_head=True, cand_hidden=8)
    torch.manual_seed(0)
    a1 = MjModel(ModelCfg(**mc), dims)
    torch.manual_seed(0)
    a2 = MjModel(ModelCfg(**mc, cand_v2=True), dims)
    # cand_head は入力の幅が違う（6 と 17）ので写さない（どちらも 0 で始まる）
    a2.load_state_dict({k: v for k, v in a1.state_dict().items() if not k.startswith("cand_head")}, strict=False)
    run = lambda m: m(t["policy"], t["events"], t["events_len"], t["mask"], t["critic"], t["cand_x"]).logits  # noqa: E731
    base = run(a2)
    assert torch.equal(base, run(a1))
    # 立直の打牌だけの項
    torch.nn.init.normal_(a2.riichi_head[-1].weight)
    d = run(a2) - base
    rmask = torch.from_numpy(reach)
    assert (d[:, ~rmask].abs() == 0).all() and (d[:, rmask].abs() > 0).any()
    torch.nn.init.zeros_(a2.riichi_head[-1].weight)
    # 見送りの項：ポンできる判断の pass だけ
    torch.nn.init.normal_(a2.pass_head[-1].weight)
    torch.nn.init.normal_(a2.pass_head[-1].bias)
    d = run(a2) - base
    pmask = torch.from_numpy(pas)
    assert (d[:, ~pmask].abs() == 0).all()
    assert (d[~pon_rows][:, pmask].abs() == 0).all() and (d[pon_rows][:, pmask].abs() > 0).any()



def test_reshuffle_keeps_everything_seen_and_the_remaining_tiles():
    """D-093：局面から混ぜ直して打ち直すと、局面での観測（方策の入力）と、他家の手牌・シャンテン数（critic）・山の進みは同じ"""
    from mjrl.riichi_branch import obs_digest

    over = "[table]\nlength = 'single'"
    gs = mj_py.game_seed(5, 0)
    rng = np.random.default_rng(0)
    env = mj_py.VecEnv(num_tables=1, seed=5, overrides=over, schedule=[(0, gs, [False] * 3)])
    b = env.observe()
    hist = []
    for _ in range(25):
        a = (rng.random(b["mask"].shape) * b["mask"]).argmax(1).astype(np.int64)
        hist.append([(int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i]), int(a[i])) for i in range(len(a))])
        b = env.step(b["decision_id"], a)
        if env.is_done:
            break
    assert len(b["decision_id"]) > 0
    i = 0
    target = (int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i]))
    dig, critic, prog = obs_digest(b, i), b["critic"][i].copy(), env.wall_progress(int(b["decision_id"][i]))
    for seed in (1, 2):
        e2 = mj_py.VecEnv(num_tables=1, seed=5, overrides=over, schedule=[(0, gs, [False] * 3)], reshuffles=[(*prog, seed)])
        b2 = e2.observe()
        for step in hist:
            acts = {(k, ev, s): a for k, ev, s, a in step}
            b2 = e2.step(b2["decision_id"], np.array([acts[(int(b2["kyoku_idx"][j]), int(b2["event_idx"][j]), int(b2["seat"][j]))]
                                                    for j in range(len(b2["decision_id"]))], dtype=np.int64))
        j = [(int(b2["kyoku_idx"][x]), int(b2["event_idx"][x]), int(b2["seat"][x])) for x in range(len(b2["decision_id"]))].index(target)
        assert obs_digest(b2, j) == dig
        # 他家の手牌（critic の先頭 102）と他家のシャンテン数（最後の 3）は同じ。ツモ山の残り・裏ドラの区画は混ぜ直しで変わりうる
        # （見ていない牌の集合が同じことは mj-py の reshuffle_keeps_seen_tiles_and_the_multiset で確かめる）
        assert np.array_equal(b2["critic"][j][:102], critic[:102])
        assert np.array_equal(b2["critic"][j][-3:], critic[-3:])
        assert e2.wall_progress(int(b2["decision_id"][j])) == prog


@pytest.mark.parametrize("stage,rank_hi,deal_in_a,r1b_lo,ref_lo,reached", [
    ("1b", 0.05, 0.30, -0.01, None, True),   # D-132：①-b → ② は伸びが止まった＋①-b の報酬で RuleBot に負けていない（着順・放銃率は見ない）
    ("1b", -0.05, 0.10, -0.03, None, False),  # ①-b の報酬が許容幅（0.017）を超えて RuleBot より悪い
    ("2", -0.01, 0.30, 0.0, None, True),      # D-139：② → ③ は放銃率を見ない（記録だけ）
    ("2", 0.01, 0.12, 0.0, None, False),      # 着順で RuleBot に勝つ（必要条件）
    ("2", -0.01, 0.12, 0.0, None, True),
    ("2", -0.01, 0.12, 0.0, -0.01, True),     # D-141：基準のモデルに着順で負けていない（差の区間の上端 +0.01 が許容幅 0.017 より下）
    ("2", -0.01, 0.12, 0.0, 0.02, False),     # 基準のモデルに許容幅を超えて負けている（着順は大きいほど悪い）
])
def test_curriculum_gate_d132(tmp_path, stage, rank_hi, deal_in_a, r1b_lo, ref_lo, reached):
    from types import SimpleNamespace

    from mjrl.evaluate import EXTREME, Evaluator
    from mjrl.stats import JsonlLog

    hist = [{"best_before": "u1", "became_best": False}] * 3
    (tmp_path / "eval.jsonl").write_text("".join(json.dumps(h) + "\n" for h in hist), encoding="utf-8")
    m = {k: {"a": (lo + hi) / 2, "b": (lo + hi) / 2, "ci95": [-1.0, 1.0]} for k, (lo, hi) in EXTREME.items()}
    m["avg_rank"] = {"a": 1.9, "b": 2.05, "ci95": [rank_hi - 0.05, rank_hi]}
    m["deal_in_rate"] = {"a": deal_in_a, "b": 0.11, "ci95": [0.0, 0.0]}
    m["reward"] = {"a": 0.1, "b": 0.0, "ci95": [0.01, 0.2]}
    m["hora_rate"] = {"a": 0.3, "b": 0.3, "ci95": [-0.01, 0.01]}
    m["reward_1b"] = {"a": 0.0, "b": 0.0, "diff": 0.0, "ci95": [r1b_lo, r1b_lo + 0.02]}
    m["reward_2"] = {"a": 0.0, "b": 0.0, "diff": 0.0, "ci95": [-0.01, 0.01]}
    m["score_delta"] = {"a": 0.0, "b": 0.0, "diff": 0.0, "ci95": [-1.0, 1.0]}
    ref = "s2b-B/u0000300" if ref_lo is not None else ""
    fake = SimpleNamespace(cfg=SimpleNamespace(reward=SimpleNamespace(stage=stage),
                                               eval=SimpleNamespace(stop_training_on_gate=False, noninferior_margin=0.017,
                                                                    reference="ref.pt" if ref else "", reference_name=ref)),
                           run=tmp_path, cur_log=JsonlLog(tmp_path / "curriculum.jsonl"))
    res = {"rulebot": {"metrics": m}}
    if ref:
        res[ref] = {"metrics": {"avg_rank": {"a": 2.0, "b": 2.0, "diff": ref_lo + 0.01, "ci95": [ref_lo, ref_lo + 0.02]}}}
    Evaluator.curriculum(fake, {"update": 10, "candidate": "u10", "results": res})
    row = read_jsonl(tmp_path / "curriculum.jsonl")[-1]
    assert row["reached"] is reached, row
    if stage == "2":
        assert row["conditions"]["deal_in_within_rulebot_plus_3pt"] is (deal_in_a <= 0.11 + 0.03)


def test_final_check_walls_are_disjoint_from_selection_walls():
    """D-098：最終確認用の牌山は選定用の牌山と重ならない（既定の設定と s1a3 の設定で）"""
    from mjrl.config import Config, load
    from mjrl.evaluate import eval_seed
    from mjrl.final_check import check_disjoint

    for cfg in (Config(), load(str(Path(__file__).resolve().parents[1] / "configs" / "s1a3.toml"))):
        check_disjoint(cfg)
        sel = {eval_seed(cfg.eval.seed, w) for w in range(max(cfg.eval.walls, 2000))}
        fin = {eval_seed(cfg.eval.final_seed, w) for w in range(cfg.eval.final_walls)}
        assert len(fin) == cfg.eval.final_walls and not (sel & fin)


def test_recheck_branches_are_played_and_trained(tmp_path):
    """D-099：学習中に抜き取った判断を枝分かれさせ、局の終わりまで打って目標を作り、損失に入れる。枝分かれの卓の行は学習の行に入らない"""
    from mjrl.stats import read_jsonl

    cfg = tiny(recheck__enabled=True, recheck__frac=0.05, recheck__reps=2, recheck__max_per_step=2, samples__every=0)
    tr = run_updates(tmp_path / "r", cfg, 4)
    st = read_jsonl(tmp_path / "r" / "stats.jsonl")
    rc = [r["recheck"] for r in st]
    assert sum(r["branched"] for r in rc) > 0 and sum(r["branch_tables"] for r in rc) > 0
    assert sum(r["completed"] for r in rc) > 0, rc
    used = [r["train"]["loss_recheck"] for r in st if r["train"].get("loss_recheck") is not None]
    assert used and all(np.isfinite(x) for x in used)
    # 枝分かれの卓は学習の卓の番号の外にあり、学習の行は学習の卓だけ
    rows = tr.collector.carry
    assert (rows.table < cfg.env.tables).all()
    # D-100 のデータ：枝ごとの点数の移動と和了した席
    rk = tr.collector.recheck
    assert rk.done and all(d.deltas.shape == (len(d.cands), 2, tr.collector.num_players) and d.winner.shape == (len(d.cands), 2) for d in rk.done)
    # 終わった枝は件数だけ数える（貯めない。手順 ⓪ の誤り 8）
    assert isinstance(rk.outcomes, int) and rk.outcomes >= sum(len(d.cands) * 2 for d in rk.done)
    assert rc[-1]["outcomes"] == rk.outcomes


def test_d101_kan_term_starts_at_zero_and_matches_north_discard():
    """D-101：北抜き・槓の項は 0 で始めるので入れた直後の方策は変わらない。北抜きの候補の特徴は、北を切る打牌の聴牌と合う"""
    from mjrl.model import CAND_KAN, CAND_KAN_SLOTS, CAND_PER_TILE, CAND_X, CAND_X_KAN, MjModel, dims_of, kan_tables

    env = mj_py.VecEnv(num_tables=32, seed=11, overrides="[table]\nlength = 'single'")
    assert env.cand_x_dim == CAND_X_KAN
    dims = dims_of(env)
    torch.manual_seed(0)
    base = tiny(model__cand_head=True, model__cand_v2=True).model
    a = MjModel(base, dims)
    kan_cfg = tiny(model__cand_head=True, model__cand_v2=True, model__cand_kan=True).model
    b_ = MjModel(kan_cfg, dims)
    b_.load_state_dict(a.state_dict(), strict=False)
    rng = np.random.default_rng(0)
    b = env.observe()
    from mjrl.rollout import TENSOR_KEYS, forward, to_device

    seen_kita = 0
    names = mj_py.action_names()
    kita = names.index("kita")
    n_slot = {"N": None}
    from mjrl.stats import TILE_NAMES

    n_slot = TILE_NAMES.index("N")
    for _ in range(60):
        t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
        with torch.no_grad():
            la = forward(a, t, False, critic=False).logits
            lb = forward(b_, t, False, critic=False).logits
        assert torch.equal(la, lb), "zero-initialised kan term leaves the policy unchanged"
        for i in np.nonzero(b["mask"][:, kita])[0]:
            cx = b["cand_x"][i]
            o = CAND_X  # 北抜きは D-101 の区画の先頭
            assert cx[o] == 1.0
            # 北を切る打牌で聴牌（牌ごとの特徴の 0 番目）⇔ 北抜きの後のシャンテン数 0
            if b["mask"][i, names.index("dahai:N")] or b["mask"][i, names.index("dahai:N:tsumogiri")]:
                assert (cx[n_slot * CAND_PER_TILE] == 1.0) == (cx[o + 1] == 0.0)
            seen_kita += 1
        a_ = (rng.random(b["mask"].shape) * b["mask"]).argmax(1).astype(np.int64)
        b = env.step(b["decision_id"], a_)
    assert seen_kita > 0
    assert (kan_tables() >= 0).sum() == 1 + 1 + 34 + 37 and CAND_KAN * CAND_KAN_SLOTS == CAND_X_KAN - CAND_X


def test_d100_outcomes_are_matched_by_id_and_inputs_have_no_hidden_info():
    """D-100：局の結果は game_id で行に付け、付かない行があれば止まる。予測の入力に隠れた情報（aux・critic・答え）は入らない"""
    from mjrl.predict import PredictHeads, rel_outcome
    from mjrl.predict_train import attach_outcomes

    # 相対の席：席 1 から見て、和了した席 2 は相対 1、流局は 3（三麻）
    w, d = rel_outcome(np.array([1, 1]), np.array([2, -1]), np.array([[-1000, -2000, 3000], [0, 1000, -1000]], float), 3)
    assert w.tolist() == [1, 3] and d[0].tolist() == [-2000, 3000, -1000]
    rows = {"game_id": np.array([5, 5, 6]), "seat": np.array([0, 1, 2]), "action": np.array([0, 0, 0])}
    ch = {"rows": dict(rows), "games": {5: {"winner": 0, "deltas": [1000, -1000, 0], "yaku": [None] * 3, "deal_in_seat": [1]}}, "n": 3, "branches": []}
    with pytest.raises(AssertionError):
        attach_outcomes(ch)
    # 入力に隠れた情報がない：h・cand_x・行動だけを受け取る（aux などを変えても予測は同じ）
    heads = PredictHeads(16, 3)
    class M:  # 段 A の頭だけを持つ代わり
        tenpai_head = torch.nn.Linear(16, 3)
        waits_head = torch.nn.Linear(16, 3 * 34)
        hand_head = torch.nn.Linear(16, 3 * 34 * 5)
    h = torch.randn(4, 16)
    cx = torch.randn(4, 837)
    a = heads.stage_a(M, h)
    out1 = heads.stage_b(h, a, cx, torch.arange(4), torch.tensor([0, 1, 2, 3]))
    import inspect

    sig = list(inspect.signature(heads.stage_b).parameters)
    assert sig == ["h", "a", "cand_x", "rows", "acts"]
    out2 = heads.stage_b(h, heads.stage_a(M, h), cx, torch.arange(4), torch.tensor([0, 1, 2, 3]))
    assert all(torch.equal(out1[k], out2[k]) for k in out1)


def test_expected_rank_from_winner_predictions():
    """D-100：和了する人ごとの点数の移動の予測と持ち点から順位の期待値（手で数えた例）"""
    from mjrl.predict import expected_rank

    scores = np.array([30000.0, 35000.0, 40000.0])
    dgw = np.array([[12000, -6000, -6000], [-8000, 8000, 0], [0, -3000, 3000]], float)
    # 自分が和了すれば 42000 で1位、他家1 なら 22000・43000・40000 で3位、他家2 なら 30000・32000・43000 で3位、流局（移動なし）なら3位
    p = np.array([0.5, 0.25, 0.25, 0.0])
    delta = (p[:3, None] * dgw).sum(0)
    r = expected_rank(scores, p, dgw, delta)
    assert abs(r[0] - (0.5 * 1 + 0.25 * 3 + 0.25 * 3)) < 1e-9
    assert abs(r.sum() - 6.0) < 1e-9


def test_recheck_strata_and_per_kind_sampling(tmp_path):
    """D-106：判断の種類は合法手でまれな行動から順に決め、種類ごとに少なくとも per_kind_min を見込んで抜き取る"""
    from mjrl.recheck_train import STRATA, strata_tables, stratum_of
    from mjrl.stats import read_jsonl

    names = mj_py.action_names()
    t = strata_tables()
    m = np.zeros((3, len(names)), bool)
    m[0, [names.index("dahai:1p"), names.index("kita")]] = True
    m[1, [names.index("dahai:1p"), names.index("reach:1p"), names.index("ankan:1p")]] = True
    m[2, [names.index("pass"), names.index("pon:1p,1p")]] = True
    assert [STRATA[k] for k in stratum_of(m, t)] == ["kita", "ankan", "pon"]
    cfg = tiny(recheck__enabled=True, recheck__frac=0.0001, recheck__reps=2, recheck__per_kind_min=3, recheck__max_per_step=8, samples__every=0)
    run_updates(tmp_path / "k", cfg, 4)
    rc = [r["recheck"] for r in read_jsonl(tmp_path / "k" / "stats.jsonl")]
    later = rc[1:]
    assert sum(sum(r["branched_by_kind"].values()) for r in later) > 0
    assert set(later[-1]["branched_by_kind"]) == set(STRATA)


def test_d100_predict_in_training_starts_at_zero_and_trains(tmp_path):
    """D-100・D-105：予測の頭を学習に入れる。0 で始めた方策の項で、入れた直後の方策は入れないときと同じ。学習が回り、予測の損失が出る"""
    from mjrl.model import MjModel, dims_of
    from mjrl.rollout import TENSOR_KEYS, forward, to_device
    from mjrl.stats import read_jsonl

    env = mj_py.VecEnv(num_tables=16, seed=3, overrides="[table]\nlength = 'single'")
    dims = dims_of(env)
    torch.manual_seed(0)
    a = MjModel(tiny(model__cand_head=True, model__cand_v2=True, model__cand_kan=True).model, dims)
    b_ = MjModel(tiny(model__cand_head=True, model__cand_v2=True, model__cand_kan=True, model__predict=True).model, dims)
    b_.load_state_dict(a.state_dict(), strict=False)
    b = env.observe()
    for _ in range(20):
        t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
        with torch.no_grad():
            la = forward(a, t, False, critic=False).logits
            ob = forward(b_, t, False, critic=False)
        assert torch.equal(la, ob.logits)
        assert ob.pred is not None and len(ob.pred["rows"]) == int(b["mask"].sum())
        b = env.step(b["decision_id"], np.array([int(np.nonzero(m)[0][0]) for m in b["mask"]], np.int64))
    cfg = tiny(model__cand_head=True, model__cand_v2=True, model__cand_kan=True, model__predict=True,
               recheck__enabled=True, recheck__frac=0.05, recheck__reps=2, samples__every=0)
    run_updates(tmp_path / "p", cfg, 12)
    st = read_jsonl(tmp_path / "p" / "stats.jsonl")
    keys = set().union(*(set(r["train"]) for r in st))
    assert {"loss_predict_yaku", "loss_predict_deal_in"} <= keys
    assert any("loss_predict_winner" in r["train"] for r in st)
    assert all(np.isfinite(r["train"]["loss_total"]) for r in st)


def test_isotonic_map_is_monotone_and_deal_in_eval_runs():
    """D-112：単調な対応表は予測が上がると補正後も下がらない。D-113 の記録が回る（0 から始めた頭で）"""
    from mjrl.model import MjModel, dims_of
    from mjrl.predict import deal_in_eval, isotonic_map

    rng = np.random.default_rng(0)
    p = rng.random(5000)
    y = (rng.random(5000) < p * 0.7).astype(float)
    m = isotonic_map(p, y)
    cal = [x["calibrated"] for x in m]
    assert all(a <= b + 1e-12 for a, b in zip(cal, cal[1:]))
    cfg = tiny(model__cand_head=True, model__cand_v2=True, model__cand_kan=True, model__predict=True)
    env = mj_py.VecEnv(num_tables=4, seed=3, overrides="[table]\nlength = 'single'")
    model = MjModel(cfg.model, dims_of(env)).eval()
    r = deal_in_eval(model, cfg, 6, 5, torch.device("cpu"))
    assert r["pairs"] > 0 and {"all", "danger", "isotonic_map", "winner"} <= set(r)
    assert r["winner"]["rows_without_kyoku_end"] == 0


def test_deal_in_eval_winner_is_per_kyoku():
    """2026-12-18（CURRICULUM_V2 の 2 の g）：和了した人の答えは (対局, 局) ごと。半荘で、前の局の行に最後の局の和了者を付けない"""
    from mjrl.predict import winner_labels

    # 対局 7：局 0 は席 1 が和了、局 1 は流局、局 2 は席 2 が和了。対局 8 の局 0 は記録がない
    outcome = {(7, 0): 1, (7, 1): -1, (7, 2): 2}
    gids, kidx, seats = [7, 7, 7, 7, 8], [0, 0, 1, 2, 0], [0, 1, 2, 2, 0]
    wr, ok = winner_labels(gids, kidx, seats, outcome, 3)
    assert ok.tolist() == [True, True, True, True, False]
    # 席から見た相対：局 0 の席 0 から席 1 は 1、席 1 自身は 0。局 1 は流局（3）。局 2 の席 2 自身は 0
    assert wr[:4].tolist() == [1, 0, 3, 0]


def test_deal_in_eval_hanchan_labels_every_row():
    """半荘でも全部の行に局の終わりの答えが付く（対局ごとの答えだった時は、最後の局の和了者が全部の局に付いていた）"""
    from mjrl.model import MjModel, dims_of
    from mjrl.predict import deal_in_eval

    cfg = tiny(model__cand_head=True, model__cand_v2=True, model__cand_kan=True, model__predict=True)
    cfg.env.length = "hanchan"
    env = mj_py.VecEnv(num_tables=2, seed=3)
    model = MjModel(cfg.model, dims_of(env)).eval()
    r = deal_in_eval(model, cfg, 2, 5, torch.device("cpu"))
    assert r["winner"]["rows"] > 0 and r["winner"]["rows_without_kyoku_end"] == 0


def test_samples_fresh_half_names_and_walls(tmp_path):
    """2026-12-04：配信用の牌譜は半分が毎回同じ牌山（fixed）、半分が毎回新しい牌山（fresh）。名前で分かり、fixed は回をまたいで同じ配牌"""
    from mjrl.model import MjModel, dims_of
    from mjrl.samples import play_and_write

    cfg = tiny(samples__fresh_half=True, samples__games=4)
    env = mj_py.VecEnv(num_tables=2, seed=3, overrides="[table]\nlength = 'single'")
    model = MjModel(cfg.model, dims_of(env)).eval()
    out = []
    for rnd in (0, 1):
        ps = play_and_write(cfg, model, torch.device("cpu"), tmp_path / f"r{rnd}", rnd, f"t@u{rnd}")
        out.append(sorted(p.name for p in ps))
    names = out[0]
    assert sum(".fixed.sample." in n for n in names) == 2 and sum(".fresh.sample." in n for n in names) == 2
    def deal(p):
        ev = [json.loads(x) for x in p.read_text(encoding="utf-8").splitlines()]
        return [e["tehais"] for e in ev if e.get("type") == "kyoku_start"]
    f0 = [p for p in (tmp_path / "r0").glob("*.fixed.sample.mjlog.jsonl")]
    f1 = [p for p in (tmp_path / "r1").glob("*.fixed.sample.mjlog.jsonl")]
    assert sorted(x.name for x in f0) == sorted(x.name for x in f1)
    assert all(deal(a) == deal(tmp_path / "r1" / a.name) for a in f0), "fixed walls repeat across rounds"
    n0 = sorted(p.name for p in (tmp_path / "r0").glob("*.fresh.sample.mjlog.jsonl"))
    n1 = sorted(p.name for p in (tmp_path / "r1").glob("*.fresh.sample.mjlog.jsonl"))
    assert not set(n0) & set(n1), "fresh walls are new each round"


def test_d116_outcome_losses_do_not_reach_the_trunk():
    """D-116：和了する人・点数の移動の損失は共有の幹に勾配を流さない（頭の中の重みには流れる）。放銃の損失は今までどおり幹に流れる"""
    from mjrl.model import MjModel, dims_of
    from mjrl.predict import _init_discard_kind, predict_losses
    from mjrl.rollout import TENSOR_KEYS, forward, to_device

    _init_discard_kind()
    env = mj_py.VecEnv(num_tables=8, seed=3, overrides="[table]\nlength = 'single'")
    cfg = tiny(model__cand_head=True, model__cand_v2=True, model__cand_kan=True, model__predict=True)
    torch.manual_seed(0)
    m = MjModel(cfg.model, dims_of(env))
    b = env.observe()
    for _ in range(30):
        b = env.step(b["decision_id"], np.array([int(np.nonzero(x)[0][0]) for x in b["mask"]], np.int64))
    t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
    nrow = len(t["mask"])
    g = torch.Generator().manual_seed(1)
    t["action"] = torch.tensor([int(np.nonzero(x)[0][0]) for x in b["mask"]])
    t["outcome_ok"] = torch.ones(nrow, dtype=torch.bool)
    t["winner_rel"] = torch.randint(0, 4, (nrow,), generator=g)
    t["delta_rel"] = torch.randn(nrow, 3, generator=g) * 5000
    trunk = list(m.trunk_parameters())

    def grads(keys):
        m.zero_grad(set_to_none=True)
        out = forward(m, t, False, critic=False)
        sum(predict_losses(out.pred, t, 3, keys=keys).values()).backward()
        tr = sum(float(p.grad.abs().sum()) for p in trunk if p.grad is not None)
        head = sum(float(p.grad.abs().sum()) for p in m.predict.b_out.parameters() if p.grad is not None)
        return tr, head

    tr, head = grads(("winner", "delta"))
    assert tr == 0.0 and head > 0.0
    tr2, _ = grads(("deal_in",))
    assert tr2 > 0.0


def test_d116_buffer_labels_match_by_game_id_and_d117_heads_are_logged(tmp_path):
    """D-116：ためた行の答え（和了した席・点数の移動）は、その行の game_id の局の結果と一致する。D-117：頭ごとの学ぶ前・後と割合だけの損失が記録される"""
    from mjrl.rollout import Collector
    from mjrl.stats import read_jsonl

    cfg = tiny(model__cand_head=True, model__cand_v2=True, model__cand_kan=True, model__predict=True, samples__every=0)
    seen: dict[int, tuple] = {}
    orig = Collector._stash_and_ready

    def spy(self, rows):
        seen.update(self.game_outcome)
        return orig(self, rows)

    Collector._stash_and_ready = spy
    try:
        tr = Trainer(cfg, tmp_path / "r")
        checked = 0
        for _ in range(6):
            tr.step()
            new = tr.collector.pred_new
            if new is None:
                continue
            n = tr.collector.num_players
            for i in range(len(new["outcome_ok"])):
                gid, seat = int(new["game_id"][i]), int(new["seat"][i])
                w, d = seen[gid][0], seen[gid][1]
                assert int(new["winner_rel"][i]) == (n if w < 0 else (w - seat) % n)
                assert [float(x) for x in new["delta_rel"][i]] == [float(d[(seat + j) % n]) for j in range(n)]
                checked += 1
        assert checked > 0
        # ためる行は直近 outcome_buffer_updates 回の更新分だけ
        assert len(tr.collector.pred_buffer) <= cfg.predict_loss.outcome_buffer_updates
    finally:
        Collector._stash_and_ready = orig
    st = read_jsonl(tmp_path / "r" / "stats.jsonl")
    keys = set().union(*(set(r["train"]) for r in st))
    for h in ("value", "opp_tenpai", "deal_in"):
        assert {f"heads_fresh_{h}_loss", f"heads_fresh_{h}_base", f"heads_post_{h}_loss"} <= keys, h
    assert any("heads_fresh_winner_loss" in r["train"] for r in st)


def test_d117_stops_when_a_head_is_worse_than_the_base_rate_twice():
    """D-117：評価のたびに前の評価からの更新の平均で比べ、同じ頭が 2 回続けて割合だけの予測より悪ければ止める。始めの評価は数えない"""
    from mjrl.heads_check import judge, should_stop

    def stats(u, winner, base=1.0):
        return {"update": u, "train": {"heads_fresh_winner_loss": winner, "heads_fresh_winner_base": base, "heads_post_winner_loss": 0.3,
                                        "heads_fresh_value_loss": 0.1, "heads_fresh_value_base": 0.2}}

    rows = [stats(u, 0.9) for u in range(1, 26)] + [stats(u, 1.2) for u in range(26, 51)] + [stats(u, 1.3) for u in range(51, 76)]
    h = []
    for lo, hi in ((0, 25), (25, 50), (50, 75)):
        h.append({"update": hi, **judge(rows, lo, hi)})
    assert h[0]["heads"]["winner"]["worse_than_base"] is False
    assert abs(h[1]["heads"]["winner"]["fresh_minus_post"] - 0.9) < 1e-9
    assert should_stop(h[:2]) == []  # 1 回だけ
    assert should_stop(h) == ["winner"]  # 2 回続けて
    assert should_stop(h, start=75) == []  # 始めの評価は数えない


def test_d114_light_eval_growth_and_noninferior_adoption(tmp_path):
    """D-114：軽い評価は light_every ごとに毎回新しい牌山で、重い評価は every ごと。伸びの判定は傾きの区間の上端、採用は非劣性"""
    from mjrl.evaluate import growth, noninferior, t975
    from mjrl.stats import read_jsonl

    # 傾き：決まった直線なら区間の幅は 0。t 分布の点は表の値に近い（自由度 10 で 2.228）
    rows = [{"update": u, "by_mode": {"sample": {"hora_rate": {"diff": 0.001 * u}}}} for u in range(0, 60, 5)]
    g = growth(rows, "hora_rate", "sample", 12, 60)
    assert abs(g["slope"] - 0.06) < 1e-12 and abs(g["ci95"][1] - 0.06) < 1e-9
    assert growth(rows, "hora_rate", "sample", 13, 60) is None
    assert abs(t975(10) - 2.228) < 0.005
    assert noninferior({"ci95": [-0.01, 0.02]}, 0.015) and not noninferior({"ci95": [-0.02, 0.01]}, 0.015)
    assert noninferior({"ci95": [-0.05, 0.02]}, 0.03, lower_is_better=True)
    cfg = tiny(eval__every=4, eval__light_every=2, eval__light_walls=2, eval__growth_evals=3, eval__adopt="noninferior", samples__every=0)
    run_updates(tmp_path / "r", cfg, 8)
    ev = Evaluator(tmp_path / "r", walls=2)
    rows = [ev.evaluate(p) for p in ev.pending()]
    heavy = [r for r in rows if r is not None]
    light = read_jsonl(tmp_path / "r" / "light.jsonl")
    assert [r["update"] for r in light] == sorted({u for u in range(0, 9) if u % 2 == 0} & {r["update"] for r in light})
    assert {r["update"] for r in light} >= {2, 6} and {r["update"] for r in heavy} <= {0, 4, 8}
    assert all(set(r["by_mode"]) == {"sample", "greedy"} for r in light)
    assert not list((tmp_path / "r" / "eval_queue").glob("*.pt"))
    cur = read_jsonl(tmp_path / "r" / "curriculum.jsonl")
    assert cur and "growth" in cur[-1]["conditions"]


def test_d116_old_predict_weights_load_with_the_same_predictions():
    """D-116 より前の予測の頭の重み（b_out がない）は、b の写しを b_out に入れて読み、予測は前と同じ"""
    from mjrl.model import MjModel, dims_of, upgrade_state_dict

    env = mj_py.VecEnv(num_tables=2, seed=3, overrides="[table]\nlength = 'single'")
    cfg = tiny(model__cand_head=True, model__cand_v2=True, model__cand_kan=True, model__predict=True)
    m = MjModel(cfg.model, dims_of(env))
    old = {k: v for k, v in m.state_dict().items() if not k.startswith("predict.b_out.")}
    m2 = MjModel(cfg.model, dims_of(env))
    m2.load_state_dict(upgrade_state_dict(old))
    for k, v in m2.state_dict().items():
        if k.startswith("predict.b_out."):
            assert torch.equal(v, old["predict.b." + k[len("predict.b_out."):]])


def test_d121_gae_same_seat_consecutive_decisions_by_hand():
    """D-121：同じ席が続けて判断する場面（北抜き → 嶺上の打牌、ロンの見送り → 自分の手番、立直の宣言 → 次の判断）と、前の回から
    持ち越した行（step = −1）で、gae が手で計算した値と一致する。次の行の値・アドバンテージが北抜きの行に伝わる"""
    from mjrl.rollout import Rows, gae

    g, lam = 0.9, 0.5
    # 席 0：行 0 =（持ち越し、step −1）打牌 → 行 1 = 北抜き（step 0）→ 行 3 = 嶺上の打牌（step 1）→ 行 5 = 和了（step 3、done）
    # 席 1：行 2 = ロンの見送り（step 0）→ 行 4 = 自分の手番で立直の宣言（step 2）→ 行 6 = 次の判断（step 4、末尾で次がない）
    step = np.array([-1, 0, 0, 1, 2, 3, 4])
    nxt = np.array([1, 3, 4, 5, 6, -1, -1])
    done = np.array([False, False, False, False, False, True, False])
    rew = np.array([0.0, 0.1, 0.0, -0.1, 0.0, 1.0, 0.0])
    val = np.array([0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8])
    rows = Rows(table=np.zeros(7, np.int64), seat=np.array([0, 0, 1, 0, 1, 0, 1]), game_id=np.zeros(7, np.int64), step=step,
                phi=np.zeros(7), reward=rew, done=done, next=nxt)
    adv, ret, train = gae(rows, val, g, lam)
    # 手で：後ろから
    a5 = 1.0 - 0.7
    a3 = (-0.1 + g * 0.7 - 0.5) + g * lam * a5
    a1 = (0.1 + g * 0.5 - 0.3) + g * lam * a3
    a0 = (0.0 + g * 0.3 - 0.2) + g * lam * a1
    a4 = 0.0 + g * 0.8 - 0.6  # 次の行（行 6）は末尾なのでアドバンテージ 0、値だけ使う
    a2 = (0.0 + g * 0.6 - 0.4) + g * lam * a4
    want = np.array([a0, a1, a2, a3, a4, a5, 0.0])
    assert np.allclose(adv, want, atol=1e-12)
    assert train.tolist() == [True] * 6 + [False]
    assert np.allclose(ret[:6], want[:6] + val[:6])


def test_d120_non_duplicate_walls_and_d124_kita_watch(tmp_path, monkeypatch):
    """D-120：デュプリケートをやめると 1 局ごとに別の牌山（評価ごとにも別）。D-124：軽い評価のたびに北抜きの見送りの割合と判断の質を記録する"""
    import mjrl.evaluate as E
    from mjrl.stats import read_jsonl

    seen = []
    real = E.mj_py.VecEnv

    def spy(*a, **k):
        if "schedule" in k:
            seen.append([s[1] for s in k["schedule"]])
        return real(*a, **k)

    cfg = tiny(eval__every=4, eval__light_every=2, eval__light_walls=2, eval__duplicate=False, eval__kita_watch_per_kind=3,
               eval__kita_watch_games=12, samples__every=0)
    run_updates(tmp_path / "r", cfg, 4)
    monkeypatch.setattr(E.mj_py, "VecEnv", spy)
    ev = Evaluator(tmp_path / "r", walls=2)
    for p in ev.pending():
        ev.evaluate(p)
    light = read_jsonl(tmp_path / "r" / "light.jsonl")
    assert light and all("kita_watch" in r for r in light)
    kw = light[-1]["kita_watch"]
    assert set(kw["skip"]) <= {"riichi", "tenpai", "not_tenpai"} and kw["taken"] <= 3
    assert sum(v["opportunities"] for v in kw["skip"].values()) > 0
    # 評価の対局（席の並び 6 局 × 2 牌山 = 相手ごとに 12 局）の牌山の種は相手ごとに全部ちがう（相手どうしは同じ牌山）。評価の間でも重ならない
    evals = [[s[i : i + 12] for i in range(0, len(s), 12)] for s in seen if len(s) % 12 == 0]
    assert evals and all(len(set(b)) == 12 for e in evals for b in e)
    assert not set(evals[0][0]) & set(evals[-1][0])


def _stream_run(tmp_path):
    cfg = tiny(model__cand_head=True, model__cand_v2=True, model__cand_kan=True, model__predict=True, samples__every=0, ckpt__every=1)
    run_updates(tmp_path / "run", cfg, 2)
    return tmp_path / "run"


def _wall_key(log: str) -> str:
    ks = [json.loads(x) for x in log.splitlines() if '"kyoku_start"' in x]
    return json.dumps([[k["tehais"], k["wall"]] for k in ks])


@pytest.mark.parametrize("base", [(1 << 20) + 1, (1 << 20) + 2])
def test_d125_stream_games_replay_and_have_the_samples_shape(tmp_path, monkeypatch, base):
    """D-125：配信用の牌譜はエンジンで最初から再生して同じイベント列になり、注釈が判断ポイントと一致する。全情報版で、イベントの
    欄は samples の牌譜と同じ。返す内容にパスが入らない。打ち方の並びは counter_base の偶奇によらず最大確率から（オーナー 2026-12-26）"""
    import urllib.request
    from http.server import ThreadingHTTPServer
    import threading

    from mjrl import stream_gen
    from mjrl.samples import play_mode
    from mjrl.stream_gen import Generator, make_handler

    monkeypatch.setattr(stream_gen, "new_counter_base", lambda: base)
    run = _stream_run(tmp_path)
    g = Generator(run, tmp_path / "stream", ["latest", "latest", "rulebot"], ["greedy", "sample"], 1, 50, min_ckpt_age=0)
    metas = [g.play_one() for _ in range(4)]
    assert [m["selection"] for m in metas] == ["greedy", "sample", "greedy", "sample"]
    keys: dict[str, set] = {}
    for m in metas:
        stem = g.games / f"{m['game_id']}.{m['selection']}"
        log = stem.with_name(stem.name + ".mjlog.jsonl").read_text(encoding="utf-8")
        ann = stem.with_name(stem.name + ".annot.jsonl").read_text(encoding="utf-8")
        assert mj_py.validate_annotations(log, ann) > 0
        ev = [json.loads(x) for x in log.splitlines()]
        assert ev[0]["visibility"] == "full" and ev[0]["seed"]["game_seed"] == m["wall_seed"]
        assert [p["name"] for p in ev[0]["players"]] == m["players"] and m["players"][2] == "rulebot"
        for e in ev:
            keys.setdefault(e["type"], set()).update(e)
    cfg = g.cfg
    cfg.samples.games = 2
    sp = play_mode(cfg, g.latest[0], torch.device("cpu"), tmp_path / "samples", 0, "x", "greedy")
    skeys: dict[str, set] = {}
    for p in sp:
        for x in p.read_text(encoding="utf-8").splitlines():
            e = json.loads(x)
            skeys.setdefault(e["type"], set()).update(e)
    # 隠れた情報の扱いが samples と同じ（全情報版：配牌・牌山・塩・ツモの牌が見える。欄の集まりは局の中身で変わるので、見える情報で比べる）
    def full_info(lines):
        for e in lines:
            if e["type"] == "kyoku_start":
                assert "wall" in e and "wall_salt" in e and all("?" not in h for h in e["tehais"])
            if e["type"] == "tsumo":
                assert e["pai"] != "?"
        return True

    assert full_info([json.loads(x) for m in metas for x in (g.games / f"{m['game_id']}.{m['selection']}.mjlog.jsonl").read_text(encoding="utf-8").splitlines()])
    assert full_info([json.loads(x) for p in sp for x in p.read_text(encoding="utf-8").splitlines()])
    assert {"kyoku_start", "tsumo", "dahai"} <= set(keys) & set(skeys)
    srv = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(g, 1.0))
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    try:
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        st = urllib.request.urlopen(base + "/api/status").read().decode("utf-8")
        nx = urllib.request.urlopen(base + "/api/next").read().decode("utf-8")
        import re

        for body in (st, nx):
            assert not re.search(r"[A-Za-z]:[\\/]", body) and "Users" not in body and str(tmp_path.name) not in body
        d = json.loads(nx)
        assert d["game_id"] == metas[0]["game_id"] and d["mjlog"][0]["type"] == "game_start" and d["annot"]
        assert {"model", "selection", "wall_seed", "created_at", "stage", "stage_label"} <= set(d)
    finally:
        srv.shutdown()


def test_d125_stream_reloads_only_finished_checkpoints_and_recovers(tmp_path):
    """D-125：新しいチェックポイントに次の局から読み替える。書きかけ（.tmp）は読まない、壊れたものは前のモデルで続ける。例外から立ち直る"""
    import shutil

    from mjrl import stream_gen
    from mjrl.stream_gen import Generator

    run = _stream_run(tmp_path)
    g = Generator(run, tmp_path / "stream", ["latest"] * 3, ["greedy"], 1, 50, min_ckpt_age=0)
    g.play_one()
    first = g.st.model_update
    ck = sorted((run / "ckpt").glob("u*.pt"))[-1]
    (run / "ckpt" / "u0000098.pt.tmp").write_bytes(b"partial")
    g.play_one()
    assert g.st.model_update == first and g.st.last_error is None
    (run / "ckpt" / "u0000099.pt").write_bytes(b"broken")
    g.play_one()
    assert g.st.model_update == first and "u0000099.pt" in g.st.last_error["message"]
    assert "Users" not in g.st.last_error["message"]
    d = torch.load(ck, map_location="cpu", weights_only=False)
    d["update"] = 100
    torch.save(d, run / "ckpt" / "u0000100.pt")
    m = g.play_one()
    assert g.st.model_update == 100 and m["model"].endswith("@u100")
    # 例外から立ち直る（1 回目の局で例外、その後は作れる）
    real = stream_gen.play_game
    calls = {"n": 0}

    def flaky(*a, **k):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("boom")
        return real(*a, **k)

    stream_gen.play_game = flaky
    try:
        # 時間に頼らず、1 回ずつ呼んで確かめる（PC に負荷がかかっていても同じ結果）
        before = len(g.ready())
        assert g.fill_once(before + 1) == "error" and "boom" in g.st.last_error["message"]
        assert g.fill_once(before + 1) == "made" and len(g.ready()) == before + 1
        assert g.fill_once(before + 1) == "full"
    finally:
        stream_gen.play_game = real
    shutil.rmtree(run / "ckpt")
    g.play_one()  # チェックポイントが消えても前のモデルで続ける


@pytest.mark.parametrize("base", [(1 << 20) + 1, (1 << 20) + 2])
def test_stream_modes_start_from_the_first_and_continue_after_restart(tmp_path, monkeypatch, base):
    """オーナー 2026-12-26：打ち方は (通し番号 − counter_base) % 打ち方の数。新しい出力の場所は偶奇によらず一覧の 1 つ目から始まり、
    state.json から起動し直しても続きの並びが途切れない。counter_base のない前からの場所は通し番号のまま選ぶ。牌山の種は通し番号のまま"""
    from mjrl import stream_gen
    from mjrl.stream_gen import Generator, wall_seed

    monkeypatch.setattr(stream_gen, "new_counter_base", lambda: base)
    run = _stream_run(tmp_path)
    out = tmp_path / "stream"
    modes = ["greedy", "sample"]
    g = Generator(run, out, ["latest"] * 3, modes, 1, 10_000, min_ckpt_age=0)
    assert g.counter == g.counter_base == base
    metas = [g.play_one() for _ in range(3)]
    g2 = Generator(run, out, ["latest"] * 3, modes, 1, 10_000, min_ckpt_age=0)
    assert g2.counter_base == base and g2.counter == base + 3
    metas += [g2.play_one() for _ in range(3)]
    assert [m["selection"] for m in metas] == ["greedy", "sample"] * 3
    assert [m["counter"] for m in metas] == list(range(base, base + 6))
    assert [m["wall_seed"] for m in metas] == [f"{wall_seed(base + i):#x}" for i in range(6)]
    # counter_base のない前からの場所：通し番号のまま（奇数なら確率どおりから）
    old = tmp_path / "old"
    old.mkdir()
    (old / "state.json").write_text(json.dumps({"next_counter": base}), encoding="utf-8")
    g3 = Generator(run, old, ["latest"] * 3, modes, 1, 10_000, min_ckpt_age=0)
    assert g3.counter_base is None and g3.mode_of(base) == modes[base % 2]


def test_d126_stream_walls_never_repeat(tmp_path):
    """D-126：続けて作った局と、サーバーを作り直した前後で、牌山の種と中身が重ならない。種は学習・評価・最終確認・samples の種とも重ならない"""
    from mjrl.evaluate import eval_seed
    from mjrl.samples import FRESH_NS
    from mjrl.stream_gen import Generator, wall_seed

    run = _stream_run(tmp_path)
    out = tmp_path / "stream"
    g = Generator(run, out, ["latest"] * 3, ["greedy", "sample"], 1, 10_000, min_ckpt_age=0)
    metas = [g.play_one() for _ in range(60)]
    # 作り直す（state.json を消しても、保存した局の後から数える）
    (out / "state.json").unlink()
    g2 = Generator(run, out, ["latest"] * 3, ["greedy", "sample"], 1, 10_000, min_ckpt_age=0)
    metas += [g2.play_one() for _ in range(30)]
    counters = [m["counter"] for m in metas]
    # 案 B（2026-12-25）：新しい出力の場所の始まりは乱数（state.json の counter_base）、そこから続けて数える
    base = counters[0]
    assert counters == list(range(base, base + 90))
    seeds = [m["wall_seed"] for m in metas]
    assert len(set(seeds)) == 90
    walls = [_wall_key((g.games / f"{m['game_id']}.{m['selection']}.mjlog.jsonl").read_text(encoding="utf-8")) for m in metas]
    assert len(set(walls)) == 90
    # 種の名前空間：通し番号 0..19,999 の種は、学習・samples・評価・最終確認の種（それぞれ 0..19,999）と重ならない
    mine = {wall_seed(i) for i in range(20_000)}
    others = set()
    for base in (20261201, 20261202, 20261205, 777, 777 ^ FRESH_NS):
        others |= {int(mj_py.game_seed(base, i)) for i in range(20_000)}
    for base in (900001, 900001 + 500, 7_100_001, 7_100_001 + 500, 4_200_001, 5_300_001, 8_300_001):
        others |= {eval_seed(base, i) for i in range(20_000)}
    assert len(mine) == 20_000 and not mine & others


def test_d126_stream_outputs_do_not_share_walls(tmp_path, monkeypatch):
    """案 B（オーナー 2026-12-25）：別の出力の場所（段ごとの stream_<名前>）は、通し番号の始まりを乱数で決めて state.json に残すので、
    同じ実験・同じルールでも牌山の種と game_id が重ならない。起動し直しは state.json から続ける。前からある場所（counter_base のない
    state.json）は今までどおり続きから"""
    from mjrl import stream_gen
    from mjrl.stream_gen import Generator

    run = _stream_run(tmp_path)
    metas = {}
    for name in ("stream_a", "stream_b"):
        out = tmp_path / name
        g = Generator(run, out, ["latest"] * 3, ["greedy", "sample"], 1, 10_000, min_ckpt_age=0)
        st = json.loads((out / "state.json").read_text(encoding="utf-8"))
        assert st["next_counter"] == st["counter_base"] == g.counter
        assert stream_gen.COUNTER_BASE_LO <= st["counter_base"] < stream_gen.COUNTER_BASE_HI
        metas[name] = [g.play_one() for _ in range(6)]
        # 起動し直す：state.json の続きから（始まりは引き直さない）
        g2 = Generator(run, out, ["latest"] * 3, ["greedy", "sample"], 1, 10_000, min_ckpt_age=0)
        assert g2.counter == st["counter_base"] + 6 and g2.counter_base == st["counter_base"]
        metas[name] += [g2.play_one() for _ in range(3)]
        assert [m["counter"] for m in metas[name]] == list(range(st["counter_base"], st["counter_base"] + 9))
    a, b = metas["stream_a"], metas["stream_b"]
    assert not {m["wall_seed"] for m in a} & {m["wall_seed"] for m in b}
    assert not {m["game_id"] for m in a} & {m["game_id"] for m in b}
    # 前からある場所：counter_base のない state.json は、その続きから
    old = tmp_path / "stream_old"
    old.mkdir()
    (old / "state.json").write_text(json.dumps({"next_counter": 148}), encoding="utf-8")
    g = Generator(run, old, ["latest"] * 3, ["greedy", "sample"], 1, 10_000, min_ckpt_age=0)
    assert g.counter == 148 and g.play_one()["counter"] == 148
    assert json.loads((old / "state.json").read_text(encoding="utf-8")) == {"next_counter": 149, "counter_base": None}
    # 乱数の始まりは決まった値ではない（同じ乱数を返すと 2 つの場所が重なる）
    monkeypatch.setattr(stream_gen, "new_counter_base", lambda: 5_000_000)
    g = Generator(run, tmp_path / "stream_c", ["latest"] * 3, ["greedy", "sample"], 1, 10_000, min_ckpt_age=0)
    assert g.counter == 5_000_000


def test_d143_stream_serves_only_the_current_run_and_model(tmp_path):
    """D-143：前の実験の作り置きが残っているフォルダで別の実験で起動しても、前の実験の局は渡さない（D-143 より前の欄のない作り置きも）。
    新しいモデルに読み替えた後は、古いモデルの作り置きを渡さず、新しいモデルで作り直す。/api/status に候補の数と外した数が出る"""
    import shutil

    from mjrl.stream_gen import Generator

    run_a = _stream_run(tmp_path)
    run_b = tmp_path / "run_b"
    shutil.copytree(run_a, run_b)
    c = json.loads((run_b / "config.json").read_text(encoding="utf-8"))
    c["name"] = "other-run"
    (run_b / "config.json").write_text(json.dumps(c), encoding="utf-8")
    out = tmp_path / "stream"
    ga = Generator(run_a, out, ["latest"] * 3, ["greedy"], 1, 50, min_ckpt_age=0)
    old = [ga.play_one() for _ in range(3)]
    # D-143 より前の作り置き（run・model_update の欄がない）
    legacy = ga.games / f"{old[0]['game_id']}.greedy.meta.json"
    m0 = json.loads(legacy.read_text(encoding="utf-8"))
    for k in ("run", "model_update", "model_file"):
        m0.pop(k)
    legacy.write_text(json.dumps(m0), encoding="utf-8")
    assert ga.status()["ready"] == 3 and ga.status()["excluded"] == 0

    gb = Generator(run_b, out, ["latest"] * 3, ["greedy"], 1, 50, min_ckpt_age=0)
    assert gb.take() is None  # モデルを読む前も、前の実験の局は渡さない
    st = gb.status()
    assert st["ready"] == 0 and st["excluded_other_run"] == 3 and st["excluded"] == 3
    assert gb.fill_once(2) == "made" and gb.fill_once(2) == "made" and gb.fill_once(2) == "full"
    served = [gb.take(), gb.take()]
    assert all(d["run"] == "other-run" and d["model"].startswith("other-run@") for d in served)
    assert gb.take() is None and gb.status()["excluded_other_run"] == 3
    assert all(json.loads((out / "games" / f"{m['game_id']}.greedy.meta.json").read_text(encoding="utf-8"))["served_at"] is None for m in old)

    # 同じ実験で新しいモデルに読み替えると、古いモデルの作り置きは候補から外れ、新しいモデルで作り直す
    assert gb.fill_once(2) == "made" and gb.fill_once(2) == "made"
    first = gb.st.model_update
    ck = sorted((run_b / "ckpt").glob("u*.pt"))[-1]
    d = torch.load(ck, map_location="cpu", weights_only=False)
    d["update"] = first + 10
    torch.save(d, run_b / "ckpt" / f"u{first + 10:07d}.pt")
    assert gb.fill_once(2) == "made"
    st = gb.status()
    assert st["model_update"] == first + 10 and st["ready"] == 1 and st["excluded_old_model"] == 2
    g = gb.take()
    assert g["model_update"] == first + 10 and g["model"].endswith(f"@u{first + 10}")
    assert gb.take() is None  # 古いモデルの 2 局は渡さない
    # --max-lag を広げれば古いモデルの局も候補になり、新しいモデルの局から渡す
    gb.max_lag = 10
    gb.play_one()
    assert gb.status()["ready"] == 3
    assert gb.take()["model_update"] == first + 10
    assert [gb.take()["model_update"], gb.take()["model_update"]] == [first, first]


def test_d130_pool_active_subset_keeps_the_opponent_distribution():
    """D-130：更新ごとに active_k 個の版を引き、席はその中から。1 回の更新の過去の版は active_k 個以下で、更新をまたいだ版ごとの割合は
    全部の版から引く今までの割合（∝ decay^j）に近い"""
    from mjrl.config import PoolCfg
    from mjrl.pool import LATEST, Entry, Pool

    def pool(k):
        p = Pool(PoolCfg(self_only=False, n=10, decay=0.8, active_k=k), seed=7)
        p.past = [Entry(v, f"v{v}", "") for v in range(50, 550, 50)]
        return p

    full, sub = pool(0), pool(3)
    cnt_full, cnt_sub = {}, {}
    gid = 0
    for upd in range(400):
        g = np.arange(gid, gid + 300)
        gid += 300
        full.begin_update(upd)
        sub.begin_update(upd)
        a, b = full.assign(g, 3), sub.assign(g, 3)
        vs = set(b[b != LATEST].tolist())
        assert len(vs) <= 3
        for arr, cnt in ((a, cnt_full), (b, cnt_sub)):
            for v in arr[arr != LATEST].tolist():
                cnt[v] = cnt.get(v, 0) + 1
    tf, ts = sum(cnt_full.values()), sum(cnt_sub.values())
    assert abs(tf - ts) / tf < 0.02  # 最新と過去の割合は同じ
    for v in cnt_full:
        assert abs(cnt_full[v] / tf - cnt_sub.get(v, 0) / ts) < 0.02, v
    # 同じ更新の番号なら同じ版（再開しても同じ）
    sub.begin_update(5)
    x = sub.active.copy()
    sub.begin_update(6)
    sub.begin_update(5)
    assert (sub.active == x).all()


def test_d132_stage2_gate(tmp_path):
    """D-132・D-139・D-141：② → ③ は伸びが止まった・着順で RuleBot に勝つ・基準のモデルに着順で負けていない。放銃率は記録だけで、
    目安に入れない。基準のモデルは重い評価のたびに対局の相手に入る（② の報酬の中身は D-135 のテスト）"""
    cfg = tiny(reward__stage="2", pool__self_only=False, eval__every=2, eval__light_every=1, eval__light_walls=2, eval__growth_evals=3,
               eval__adopt="noninferior", eval__noninferior_margin=0.027, samples__every=0)
    run = tmp_path / "r"
    run_updates(run, cfg, 4)
    shutil.copyfile(run / "eval_queue" / "u0000000.pt", tmp_path / "ref.pt")
    c_ = json.loads((run / "config.json").read_text(encoding="utf-8"))
    c_["eval"] |= {"reference": str(tmp_path / "ref.pt"), "reference_name": "ref/u0"}
    (run / "config.json").write_text(json.dumps(c_), encoding="utf-8")
    ev = Evaluator(run, walls=2)
    assert ev.key == "avg_rank" and ev.growth_key == "reward_2"
    rows = [x for x in (ev.evaluate(p) for p in ev.pending()) if x is not None]
    assert rows and "reward_2" in rows[-1]["results"]["rulebot"]["metrics"]
    assert all("ref/u0" in r["results"] for r in rows)
    from mjrl.stats import read_jsonl

    assert "ref/u0" in read_jsonl(run / "rating.jsonl")[-1]["ratings"]
    for c in read_jsonl(run / "curriculum.jsonl"):
        k = c["conditions"]
        assert c["target"] == "3" and {"reward_2_plateau", "rank_beats_rulebot", "deal_in_within_rulebot_plus_3pt", "rank_noninferior_to_reference"} <= set(k)
        assert c["reached"] == (k["reward_2_plateau"] and k["rank_beats_rulebot"] and k["rank_noninferior_to_reference"] and k["not_extreme"])


def test_d134_predict_card_and_annotation_detail(tmp_path):
    """D-134：予測の通信簿の項目がそろい、何も読まない場合と並ぶ。注釈の predict（LOG_FORMAT §6.1）に全部の候補と切る前の読みが入り、
    エンジンの注釈の検査を通る"""
    from mjrl.model import MjModel, dims_of
    from mjrl.predict_card import card
    from mjrl.samples import play_mode

    cfg = tiny(model__cand_head=True, model__cand_v2=True, model__cand_kan=True, model__predict=True, samples__games=2)
    env = mj_py.VecEnv(num_tables=2, seed=3, overrides="[table]\nlength = 'single'")
    model = MjModel(cfg.model, dims_of(env)).eval()
    c = card(model, cfg, 12, 5, torch.device("cpu"), branch_per_kind=2, reps=4)
    for k in ("shanten", "tenpai", "waits", "hand_and_wall", "deal_in_all_candidates", "winner_chosen", "delta_chosen", "checks"):
        assert k in c, k
    assert {"accuracy", "accuracy_base", "cross_entropy_base"} <= set(c["shanten"])
    assert {"wall_mae_per_kind", "wall_mae_per_kind_base"} <= set(c["hand_and_wall"])
    paths = play_mode(cfg, model, torch.device("cpu"), tmp_path, 0, "x", "greedy")
    for p in paths:
        ann = p.with_name(p.name.replace(".mjlog.jsonl", ".annot.jsonl")).read_text(encoding="utf-8")
        assert mj_py.validate_annotations(p.read_text(encoding="utf-8"), ann) > 0
        rows = [json.loads(x) for x in ann.splitlines()]
        pr = [r["predict"] for r in rows if "predict" in r]
        assert pr and all("candidates" in x and "reads" in x and "winner" in x for x in pr)
        x = pr[0]
        assert {c_["action"] for c_ in x["candidates"]} <= set(next(r for r in rows if r.get("predict") is x)["choices"])
        assert len(x["reads"]) == 2 and len(x["reads"][0]["shanten"]) == 10


def test_replay_reads_calls_after_riichi_and_overridden_calls():
    """エンジンでの牌譜の再生（mj_log::replay）：立直の宣言牌のポン（dahai → reach_accepted → pon）を読み、ほかの席のロンが優先されて
    牌譜に残らなかったポンの注釈も通す。乱数のモデル・プール・RuleBot の席で打った牌譜を、前は 30 の種のうち 11 局で読めなかった"""
    from mjrl.model import dims_of
    from mjrl.pool import Pool
    from mjrl.samples import play_and_write

    bad = []
    for seed in (0, 7, 13, 16):
        torch.manual_seed(seed)
        cfg = tiny(pool__self_only=False, pool__n=2, pool__latest_frac=0.5)
        cfg.samples.games = 4
        env = mj_py.VecEnv(num_tables=1, seed=0, overrides="[table]\nlength = 'single'")
        dims = dims_of(env)
        latest, past = MjModel(cfg.model, dims), MjModel(cfg.model, dims)
        d = Path(tempfile.mkdtemp())
        pool = Pool(cfg.pool, 0)
        torch.save({"model": past.state_dict()}, d / "v.pt")
        pool.add(200, d / "v.pt", d / "pool")
        for p in play_and_write(cfg, latest, torch.device("cpu"), d / "out", 0, "x", pool, {200: past}, bots=[False, False, True]):
            try:
                mj_py.validate_annotations(p.read_text(encoding="utf-8"), p.with_name(p.name.replace(".mjlog.jsonl", ".annot.jsonl")).read_text(encoding="utf-8"))
            except ValueError as e:
                bad.append((seed, p.name, str(e)[:120]))
    assert not bad, bad


# REWARD_CONFIG §3 のプリセット（順位点、持ち点の係数、基準点）
_PRESETS = {
    "tenhou-sanma-7dan-tonnan": ([135, 0, -135], 0.0, 0),
    "tenhou-sanma-8dan-tonnan": ([135, 0, -150], 0.0, 0),
    "tenhou-sanma-9dan-tonnan": ([135, 0, -165], 0.0, 0),
    "tenhou-sanma-10dan-tonnan": ([135, 0, -180], 0.0, 0),
    "mjsoul-sanma-jansei1-ouza-tonnan": ([255, 0, -255], 0.001, 35000),
    "mjsoul-sanma-jansei2-ouza-tonnan": ([255, 0, -280], 0.001, 35000),
    "mjsoul-sanma-jansei3-ouza-tonnan": ([255, 0, -305], 0.001, 35000),
}


def _random_finished(reward: str, games: int) -> list[dict]:
    env = mj_py.VecEnv(num_tables=16, seed=11, reward=reward, overrides="[table]\nlength = 'single'")
    rng = np.random.default_rng(1)
    b = env.observe()
    fin = []
    while len(fin) < games:
        a = (rng.random(b["mask"].shape) * b["mask"]).argmax(1).astype(np.int64)
        b = env.step(b["decision_id"], a)
        fin += b["finished"]
    return fin


def test_d135_stage2_reward_is_preset_reward():
    """D-135：② の報酬 ＝（順位点 ＋ 係数 ×（持ち点 − 基準））÷（1 着と 3 着の差の半分）。天鳳のプリセットは順位点だけ（持ち点に依らない）、
    雀魂のプリセットは持ち点の部分が入る。①-b の点数の部分は入らない"""
    from mjrl.config import RewardCfg
    from mjrl.rollout import terminal_reward
    from mjrl.stats import finished_arrays

    for dist, coef in (("tenhou-sanma-7dan+", 0.0), ("mjsoul-sanma-jansei+", 0.001)):
        fin = _random_finished(dist, 40)
        r = terminal_reward(RewardCfg(stage="2", score_scale=10000.0, b_source="score_delta"), finished_arrays(fin))
        seen = set()
        for g, f in enumerate(fin):
            for s in range(3):
                rp, c, base = _PRESETS[f["presets"][s]]
                assert c == coef
                seen.add(f["presets"][s])
                want = (rp[f["ranks"][s] - 1] + c * (f["scores"][s] - base)) / ((rp[0] - rp[2]) / 2)
                assert abs(r[g, s] - want) < 1e-5, (dist, f["presets"][s], f["ranks"][s], f["scores"][s], r[g, s], want)
        assert len(seen) >= 2
        if coef == 0.0:
            # 天鳳：同じプリセット・同じ着順なら持ち点が違っても同じ報酬
            assert set(np.round(r[:, 0][np.array([f["ranks"][0] == 1 and f["presets"][0] == "tenhou-sanma-7dan-tonnan" for f in fin])], 6)) <= {1.0}
        else:
            # 雀魂：1 着の報酬は持ち点で変わる
            top = [r[g, s] for g, f in enumerate(fin) for s in range(3) if f["ranks"][s] == 1]
            assert len(set(np.round(top, 6))) > 1


def test_d136_schedule_follows_run_length():
    """D-136：学習率とエントロピー係数は、total_updates = 0 なら実験の長さ（stop_at_update）で下げきる"""
    from mjrl.ppo import schedule

    cfg = tiny()
    cfg.ppo.total_updates, cfg.stop_at_update = 0, 300
    cfg.ppo.lr, cfg.ppo.lr_final, cfg.ppo.ent_coef, cfg.ppo.ent_coef_final = 1e-4, 0.0, 0.003, 0.0003
    lr0, e0 = schedule(cfg, 0)
    lr1, e1 = schedule(cfg, 150)
    lr2, e2 = schedule(cfg, 300)
    assert np.isclose(lr0, 1e-4) and np.isclose(e0, 0.003)
    assert np.isclose(lr1, 5e-5) and np.isclose(e1, 0.00165)
    assert lr2 == 0.0 and np.isclose(e2, 0.0003)
    assert schedule(cfg, 400) == schedule(cfg, 300)
    # 明示した total_updates はそのまま（以前の実験の再開）
    cfg.ppo.total_updates = 20000
    assert np.isclose(schedule(cfg, 300)[0], 1e-4 - 1e-4 * 300 / 20000)
    cfg.ppo.total_updates, cfg.stop_at_update = 0, 0
    with pytest.raises(ValueError):
        schedule(cfg, 1)


def test_d138_grad_checkpoint_same_gradients():
    """D-138：層の中の値を backward で計算し直しても、勾配と重みの名前は同じ（CPU では同じ値）"""
    torch.manual_seed(0)
    cfg = tiny()
    t = env_batch()
    m = MjModel(cfg.model, Dims(t["policy"].shape[1], t["critic"].shape[1], 192))
    ref = {k: v.clone() for k, v in m.state_dict().items()}
    grads = []
    for on in (False, True):
        m.load_state_dict(ref)
        m.set_grad_checkpoint(on)
        m.train()
        m.zero_grad()
        out = m(t["policy"], t["events"], t["events_len"], t["mask"], t["critic"])
        (out.logits.logsumexp(-1).mean() + out.value.pow(2).mean()).backward()
        grads.append({n: p.grad.clone() for n, p in m.named_parameters() if p.grad is not None})
    assert grads[0].keys() == grads[1].keys() and len(grads[0]) > 10
    for n in grads[0]:
        assert torch.allclose(grads[0][n], grads[1][n], atol=1e-6), n
    assert set(m.state_dict()) == set(ref)


def test_d149_predict_audit_records_every_rule(tmp_path):
    """D-149：予測のつじつまの検品が、小さなモデルの自己対戦の全部の判断で全部の決まりを数える（直す前は記録だけ。破れの割合は確かめない）。
    作りの上で守られるはずの決まり（直した後に 0 になることを確かめるもの）はまだない。現物の数え方は、本当の放銃の答えと矛盾しない"""
    from mjrl.predict_audit import RULES, audit_play

    run = _stream_run(tmp_path)
    res = audit_play(run, sorted((run / "ckpt").glob("u*.pt"))[-1], 12, 3, 1, "sample")
    assert res["stats"]["decisions"] > 0 and res["stats"]["pairs"] > 0
    for tab in ("strict", "loose"):
        assert set(res[tab]) == set(RULES)
    for r in ("R1_same_tile_deal_in", "R2_genbutsu_bound", "R3_tenpai_bound", "R4_wait_le_tenpai", "R6_shanten_vs_tenpai", "R7_winner_ge_deal_in",
              "R8a_hand_count", "R9a_winner_gains", "R10_delta_decomposition"):
        assert res["strict"][r]["checked"] > 0, r
    # 全員の現物を切る候補は、本当の答えも必ず放銃しない（現物の数え方がエンジンのフリテンと矛盾しない）
    v = res["card"].get("deal_in/all_genbutsu")
    assert v is None or v["mean_label"] == 0.0


def test_stream_rules_option_overrides_config_rules(tmp_path):
    """配信の --rules（2026-12-18、オーナーの決定）：指定すると config.json の env.rules の代わりにその名前で打つ（牌譜の game_start.rules に出る）。
    指定がなければ今までどおり config.json の名前"""
    from mjrl.stream_gen import Generator

    run = _stream_run(tmp_path)
    # 本場 1 本のロンの額：凍結の名前 1000、直した名前 200（SANMA_RULES_FIX_PLAN §1 の 1）
    for rules, want, honba in [(None, "tenhou-sanma-v1", 1000), ("tenhou-sanma", "tenhou-sanma", 200), ("tenhou-sanma-v1", "tenhou-sanma-v1", 1000)]:
        g = Generator(run, tmp_path / f"stream_{rules}", ["latest", "latest", "rulebot"], ["greedy"], 1, 50, min_ckpt_age=0, rules=rules)
        assert g.cfg.env.rules == want
        m = g.play_one()
        stem = g.games / f"{m['game_id']}.{m['selection']}"
        ev = [json.loads(x) for x in stem.with_name(stem.name + ".mjlog.jsonl").read_text(encoding="utf-8").splitlines()]
        assert ev[0]["type"] == "game_start" and ev[0]["rules"]["points"]["honba_ron"] == honba, ev[0]["rules"]["points"]


def test_resume_keeps_the_truncated_events_lines(tmp_path):
    """Q-学習-4（オーナー 2026-12-31）：再開でチェックポイントの後に書いた events.jsonl の行（止めた時の stop の行など）を切る時、
    その行をそのままの文字列で、いつ・どのチェックポイントで切ったかと一緒に events.truncated.jsonl に残す。events.jsonl の中身は前と同じ形
    （チェックポイントの行数まで ＋ resume の行）。切る行がない再開では events.truncated.jsonl を作らない。
    残さない形（JsonlLog.truncate に keep を渡さない）に戻すと落ちる"""
    over = dict(samples__every=0)
    run = tmp_path / "r"
    run_updates(run, tiny(**over), 2)
    ev = run / "events.jsonl"
    ck = checkpoint.latest(run / "ckpt")
    assert ck is not None and ck.name == "u0000002.pt"
    n_ck = checkpoint.load(ck, torch.device("cpu"))["events_lines"]
    before = ev.read_text(encoding="utf-8").splitlines()
    kept, tail = before[:n_ck], before[n_ck:]
    # train(max_updates) も止めた時の stop の行（length_end・by max_updates）をチェックポイントの後に書く（② で消えた行と同じ形）
    assert [json.loads(x)["event"] for x in tail] == ["stop"] and json.loads(tail[0])["by"] == "max_updates"
    # 止めた時の行（train.py は stop の行をチェックポイントの後に書く）の代わり。日本語と JSON の中の改行の印もそのまま残るか
    extra = [json.dumps({"event": "stop", "update": 2, "reason": "manual", "by": "STOP", "stop_text": "手で止める（テスト）\\n2 行目"},
                        ensure_ascii=False),
             json.dumps({"event": "x_after", "update": 2}, ensure_ascii=False)]
    with open(ev, "a", encoding="utf-8") as f:
        f.write("\n".join(extra) + "\n")
    Trainer(tiny(**over), run)
    tr = run / "events.truncated.jsonl"
    rows = read_jsonl(tr)
    assert [r["line"] for r in rows] == tail + extra, "切った行が、そのままの文字列で順に残る"
    assert [r["line_no"] for r in rows] == list(range(len(kept) + 1, len(before) + len(extra) + 1))
    assert {r["kept_lines"] for r in rows} == {len(kept)}
    assert {r["checkpoint"] for r in rows} == {str(ck)} and {r["checkpoint_update"] for r in rows} == {2}
    assert all(isinstance(r["time"], float) and len(r["truncated_at"]) == 19 for r in rows)
    after = ev.read_text(encoding="utf-8").splitlines()
    assert after[: len(kept)] == kept and len(after) == len(kept) + 1 and json.loads(after[-1])["event"] == "resume"
    # 切る行がない再開（もう一度すぐ再開する。resume の行はチェックポイントの後の行なので、それだけが残る）
    n = len(rows)
    Trainer(tiny(**over), run)
    rows2 = read_jsonl(tr)
    assert len(rows2) == n + 1 and json.loads(rows2[-1]["line"])["event"] == "resume"
    # 切る行がない時はファイルを作らない
    run2 = tmp_path / "r2"
    run_updates(run2, tiny(**over), 1)
    (run2 / "events.jsonl").write_text("\n".join((run2 / "events.jsonl").read_text(encoding="utf-8").splitlines()[: checkpoint.load(
        checkpoint.latest(run2 / "ckpt"), torch.device("cpu"))["events_lines"]]) + "\n", encoding="utf-8")
    Trainer(tiny(**over), run2)
    assert not (run2 / "events.truncated.jsonl").exists()
