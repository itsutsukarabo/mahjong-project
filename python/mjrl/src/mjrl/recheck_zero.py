"""RECHECK_CORRECT_PLAN §8 の 0 の測りの学習の道の分（学ばない。重みは読むだけで、書き戻さない）。

uv run python -m mjrl.recheck_zero --src-run runs/fever2 --model runs/fever2/best.pt --run runs/recheck0/train \
    --optimizer-ref runs/fever2/ckpt_eval/u0000300.pt --threads 12

6a の出発点の重み（② の u300）と 6a の設定（R1：reps 8・frac 0.0005、S/E の分け、学習率 1e−5 の一定、warmup なし、価値だけの期間なし、
watch.recheck true、record_picks と record_all）で、卓を回して集めるだけ（PPO の更新はしない）。
1. 段 A（--updates-a 更新）：strength single ＋ S/E で判断を完了させ、完了した判断の（候補の π_old、打ち直しの値）から σ_ref（§2.3、sigma_ref_of）。
   どの更新でも σ_adv（その更新の GAE の利得の標準偏差、学習の行）、watch.recheck の重さ（stage_b_check と _watch_contrary の秒、GPU の最大）、
   record_picks の大きさ（書いた行・npz・牌譜のバイト）、1 更新の秒・PC のメモリを記録する。
2. 段 B（--updates-b 更新）：strength logit（案 L、sigma_ref は段 A の値）に替え、段 A で完了した判断は捨てる（目標の形が違うため）。
3. 段 B の最後の更新の集めの行と完了した判断で、coef の候補ごとに 1 更新分（ppo.epochs × 全部のミニバッチ）を学び、PPO の approx_kl・clip_frac、
   ρ（打ち比べの判断の候補の中のロジットの動き ÷ 目標の動き、判断ごと）、打ち比べと PPO の幹の勾配の割合（‖g_r‖ ÷ ‖g_all‖、全体のクリップの前、
   ppo.grad_share_all）、価値 ÷ 方策の幹の勾配、説明された分散（G5）を測り、重みと Adam をもとに戻す（全部の候補で同じ行・同じミニバッチの順）。
   決まり（§2.4）：KL と clip_frac がどちらも帯の上の端（ppo.kl_band・ppo.clip_band の上）を越えない候補の一番大きいもの。
   主は空の Adam（今までの段の始め方：fever2 は fever1/best.pt から空の Adam）。--optimizer-ref なら、その Adam の状態を引き継いだ形も参考に測る
"""

from __future__ import annotations

import argparse
import copy
import json
import time
from pathlib import Path

import numpy as np
import torch

from . import cpu_threads
from .config import from_dict
from .hostmem import free_gb, process_gb
from .ppo import update as ppo_update
from .recheck_train import Rechecker, beta_of, sigma_ref_of
from .rollout import forward, gae
from .train import Trainer, continue_optimizer, save_picks

COEFS = (0.0, 0.01, 0.03, 0.1, 0.3, 1.0)
# 止める線（学習の memwatch と同じ）：集めの GPU の最大が枠（gpu.memory_fraction × GPU の全部）の 90% を越えたら。PC の空きが 8 GB を割ったら（D-167）
GPU_LINE = 0.90
FREE_GB_MIN = 8.0


def guard(tr: Trainer, log) -> None:
    fg = free_gb()
    peak = torch.cuda.max_memory_allocated() / 2**20 if tr.dev.type == "cuda" else 0.0
    lim = GPU_LINE * tr.cfg.gpu.memory_fraction * torch.cuda.get_device_properties(0).total_memory / 2**20 if tr.dev.type == "cuda" else float("inf")
    if peak > lim or fg < FREE_GB_MIN:
        log({"event": "stop_guard", "gpu_peak_mb": peak, "gpu_line_mb": lim, "free_gb": fg})
        raise SystemExit(f"recheck_zero stopped by the guard: gpu peak {peak:.0f} MiB (line {lim:.0f}), free {fg:.2f} GB")


def dir_bytes(run: Path) -> dict:
    f = run / "recheck_picks.jsonl"
    d = run / "recheck_picks"
    npz = list(d.glob("*.npz")) if d.exists() else []
    logs = list(d.glob("*.mjlog.jsonl")) if d.exists() else []
    return {"lines": sum(1 for _ in open(f, encoding="utf-8")) if f.exists() else 0, "lines_bytes": f.stat().st_size if f.exists() else 0,
            "npz": len(npz), "npz_bytes": sum(x.stat().st_size for x in npz), "logs": len(logs), "logs_bytes": sum(x.stat().st_size for x in logs)}


def cand_logits(model, rb: dict, bf16: bool, chunk: int = 512) -> np.ndarray:
    """打ち比べの判断の行のロジットを、候補（logit_mask）の中で平均を引いたもの（候補でない所は 0）"""
    m = rb["logit_mask"]
    n = len(m)
    out = []
    with torch.no_grad():
        for s in range(0, n, chunk):
            t = {k: v[s : s + chunk] for k, v in rb["t"].items()}
            z = forward(model, t, bf16, critic=False).logits.float()
            mk = m[s : s + chunk]
            zc = torch.where(mk, z, torch.zeros_like(z))
            mean = zc.sum(1, keepdim=True) / mk.sum(1, keepdim=True).clamp(min=1)
            out.append(torch.where(mk, z - mean, torch.zeros_like(z)).cpu().numpy())
    return np.concatenate(out)


def rho_of(z0: np.ndarray, z1: np.ndarray, shift: np.ndarray) -> dict:
    """判断ごとの ρ ＝ ⟨Δz̃, s⟩ ／ ⟨s, s⟩（動きの向きへの射影。s ＝ 0 の判断は除く）"""
    ss = (shift * shift).sum(1)
    ok = ss > 0
    if not ok.any():
        return {"n": 0}
    r = ((z1 - z0) * shift).sum(1)[ok] / ss[ok]
    q = np.quantile(r, [0.1, 0.25, 0.5, 0.75, 0.9])
    return {"n": int(ok.sum()), "mean": float(r.mean()), "median": float(q[2]), "q10": float(q[0]), "q25": float(q[1]), "q75": float(q[3]),
            "q90": float(q[4]), "frac_pos": float((r > 0).mean())}


KEEP = ("approx_kl", "clip_frac", "grad_norm", "grad_clipped_frac", "explained_variance", "grad_trunk_policy", "grad_trunk_value",
        "grad_trunk_recheck", "grad_trunk_all", "grad_trunk_recheck_over_all", "loss_recheck", "loss_policy", "loss_value", "entropy",
        "epochs_run", "minibatches", "lr", "ent_coef", "recheck_rows")


def sweep(tr: Trainer, rows, adv, ret, train, rb: dict, coefs, band, label: str, log) -> list[dict]:
    c = tr.cfg
    col = tr.collector
    model, opt = tr.model, tr.opt
    snap_m, snap_o = copy.deepcopy(model.state_dict()), copy.deepcopy(opt.state_dict())
    z0 = cand_logits(model, rb, c.ppo.bf16)
    shift = rb["logit_shift"].cpu().numpy()
    out = []
    for coef in coefs:
        model.load_state_dict(snap_m)
        opt.load_state_dict(snap_o)
        c.recheck.coef = coef
        gen = torch.Generator().manual_seed(4242)
        t0 = time.perf_counter()
        losses = ppo_update(c, model, opt, rows, adv, ret, train, tr.update_idx, col.num_players, gen, recheck=rb,
                            pred_extra=getattr(col, "pred_ready", None), pred_new=getattr(col, "pred_new", None))
        if tr.dev.type == "cuda":
            torch.cuda.synchronize()
        sec = time.perf_counter() - t0
        z1 = cand_logits(model, rb, c.ppo.bf16)
        rec = {"label": label, "coef": coef, "seconds": sec, **{k: losses.get(k) for k in KEEP}, "rho": rho_of(z0, z1, shift)}
        gp, gv = rec.get("grad_trunk_policy"), rec.get("grad_trunk_value")
        rec["value_over_policy_trunk"] = gv / gp if gp else None
        rec["in_band"] = bool(rec["approx_kl"] <= band["kl_hi"] and rec["clip_frac"] <= band["clip_hi"])
        out.append(rec)
        log(rec)
    model.load_state_dict(snap_m)
    opt.load_state_dict(snap_o)
    return out


RHO_MAX = 1.0


def pick_coef(recs: list[dict]) -> float | None:
    """§2.4 の決まり（オーナー 2026-12-26 に直した形）：a. KL と clip_frac がどちらも帯の上の端を越えない、b. ρ の中央値が 1 を越えない
    （1 更新で目標の動きより多くは動かさない。δ_max の「1 回でこれ以上は動かさない」の意味を守る）。両方を満たす一番大きい coef（0 は除く）"""
    ok = [r["coef"] for r in recs if r["coef"] > 0 and r["in_band"] and r["rho"].get("n", 0) > 0 and r["rho"]["median"] <= RHO_MAX]
    return max(ok) if ok else None


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src-run", required=True)
    ap.add_argument("--model", required=True, help="重みのファイル。fresh なら設定の種（seed）から作った始めの重み（init_from のない段の u0）")
    ap.add_argument("--run", required=True, help="新しいフォルダ（あるとやめる）")
    ap.add_argument("--optimizer-ref", default="", help="参考に Adam の状態を引き継ぐチェックポイント")
    ap.add_argument("--updates-a", type=int, default=4)
    ap.add_argument("--updates-b", type=int, default=2)
    ap.add_argument("--coefs", default=",".join(str(x) for x in COEFS))
    ap.add_argument("--threads", type=int, default=12)
    ap.add_argument("--seed", type=int, default=779001)
    ap.add_argument("--grad-minibatches", type=int, default=8)
    ap.add_argument("--frac", type=float, default=0.0005, help="R1 の frac（テストの小さな卓では大きくする）")
    ap.add_argument("--lr", type=float, default=1e-5, help="coef を比べる 1 更新の学習率（一定）")
    ap.add_argument("--ref-lr", type=float, default=0.0, help="0 でなければ、空の Adam でこの学習率でも参考に比べる")
    ap.add_argument("--branch-chunk", type=int, default=0, help="0 でなければ recheck.branch_chunk（枝分かれの卓を一度に推論する行の数）をこの値に")
    ap.add_argument("--logit-stop", action="store_true", help="段 B の案 L を H（recheck.logit_stop、RECHECK_CORRECT_PLAN §2.1、オーナー 2026-12-27）で")
    ap.add_argument("--max-per-step", type=int, default=0, help="0 でなければ recheck.max_per_step（同時に枝分かれさせる判断の数）をこの値に")
    a = ap.parse_args(argv)
    # 合わせて a.threads（torch と卓に半分ずつ、interop 1。cpu_threads、オーナー 2026-12-28。前は両方に a.threads で合わせて 24）
    ct = cpu_threads.apply(a.threads)
    run = Path(a.run)
    if run.exists():
        raise SystemExit(f"{run} exists; use a new folder")
    cfg = from_dict(json.loads((Path(a.src_run) / "config.json").read_text(encoding="utf-8")))
    if a.model == "fresh":
        # 始めの重みは設定の種から作る（学習と同じ重みにするため cfg.seed は変えない）。卓の牌山だけ別の種
        cfg.init_from = ""
    else:
        cfg.init_from = a.model
        cfg.seed = a.seed
    cfg.env.seed = a.seed
    cfg.env.threads = ct["rayon"]
    r = cfg.recheck
    r.reps, r.frac, r.se_split, r.strength, r.record_picks, r.record_all = 8, a.frac, True, "single", True, True
    if a.max_per_step > 0:
        r.max_per_step = a.max_per_step
    if a.branch_chunk > 0:
        r.branch_chunk = a.branch_chunk
    cfg.watch.recheck = True
    p = cfg.ppo
    p.lr = p.lr_final = a.lr
    p.warmup_updates = 0
    p.value_only_updates = 0
    p.init_optimizer_from = ""
    p.grad_share_minibatches = a.grad_minibatches
    p.grad_share_all = True
    if len(p.kl_band) != 2 or len(p.clip_band) != 2:
        raise SystemExit("ppo.kl_band and ppo.clip_band are needed (the upper ends are the coef rule, §2.4)")
    band = {"kl_hi": float(p.kl_band[1]), "clip_hi": float(p.clip_band[1])}
    coefs = tuple(float(x) for x in a.coefs.split(","))
    tr = Trainer(cfg, run, resume=False)
    col = tr.collector
    rc: Rechecker = col.recheck
    out_log = open(run / "recheck_zero.jsonl", "a", encoding="utf-8")

    def log(x):
        out_log.write(json.dumps(x, ensure_ascii=False) + "\n")
        out_log.flush()

    # σ_ref の材料（完了した判断の候補の π_old と打ち直しの値）と watch.recheck の _watch_contrary の秒
    samples: list[tuple[np.ndarray, np.ndarray, str]] = []
    phase = {"name": "A"}
    orig_complete, orig_watch = rc._complete, rc._watch_contrary
    wsec = {"contrary": 0.0}

    def complete(did, pend):
        c = np.array(pend.cands)
        po = pend.p_old[c]
        if po.sum() > 0:
            samples.append(((po / po.sum()).astype(np.float64), pend.vals.astype(np.float64).copy(), phase["name"]))
        return orig_complete(did, pend)

    def watch(*args):
        t0 = time.perf_counter()
        orig_watch(*args)
        wsec["contrary"] += time.perf_counter() - t0

    rc._complete, rc._watch_contrary = complete, watch
    log({"event": "start", "time": time.time(), "args": vars(a), "band": band, "coefs": coefs})
    result: dict = {"args": vars(a), "band": band, "updates": []}
    sig_list = []
    b0 = dir_bytes(run)
    total = a.updates_a + a.updates_b
    for u in range(total):
        if u == a.updates_a:
            sa = [(pp, v) for pp, v, ph in samples if ph == "A"]
            sigma_ref = sigma_ref_of([x[0] for x in sa], [x[1] for x in sa])
            result["sigma_ref"] = sigma_ref
            result["sigma_ref_decisions"] = len(sa)
            r.strength, r.sigma_ref, r.logit_stop = "logit", sigma_ref, a.logit_stop
            result["logit_stop"] = a.logit_stop
            rc.done.clear()
            phase["name"] = "B"
            log({"event": "switch_to_logit", "sigma_ref": sigma_ref, "decisions": len(sa), "logit_stop": a.logit_stop})
        t0 = time.perf_counter()
        wsec["contrary"] = 0.0
        if tr.dev.type == "cuda":
            torch.cuda.reset_peak_memory_stats()
        col.update_idx = tr.update_idx
        tr._opponents()
        rows = col.collect(tr.model, tr.opponents, tr.timer, tr.sampler, tr.accum)
        t_col = time.perf_counter() - t0
        collect_peak = torch.cuda.max_memory_allocated() / 2**20 if tr.dev.type == "cuda" else None
        guard(tr, log)
        value = rows.t["value"].float().cpu().numpy().astype(np.float64)
        adv, ret, train = gae(rows, value, cfg.ppo.gamma, cfg.ppo.lam)
        sig = float(adv[train].std()) + 1e-8 if train.any() else None
        sig_list.append(sig)
        rbt = rc.batch(tr.update_idx, tr.dev, sig_adv=sig, model=tr.model)
        sb = 0.0
        sb_peak = None
        if rbt is not None:
            if tr.dev.type == "cuda":
                torch.cuda.synchronize()
                torch.cuda.reset_peak_memory_stats()
            t1 = time.perf_counter()
            rc.stage_b_check(tr.model, rbt, cfg.ppo.bf16)
            if tr.dev.type == "cuda":
                torch.cuda.synchronize()
                sb_peak = torch.cuda.max_memory_allocated() / 2**20
            sb = time.perf_counter() - t1
        save_picks(run, tr.picks_log, rc)
        b1 = dir_bytes(run)
        st = rc.take_stats()
        pm = process_gb()
        row = {"update": tr.update_idx, "phase": phase["name"], "seconds_collect": t_col, "seconds_total": time.perf_counter() - t0,
               "sig_adv": sig, "train_rows": int(train.sum()), "completed": st.get("completed"), "se_moved": st.get("se_moved"),
               "buffer": st.get("buffer"), "branch_tables": st.get("branch_tables"), "branch_rows": st.get("branch_rows"),
               "watch_seconds": {"stage_b_check": sb, "watch_contrary": wsec["contrary"]}, "stage_b_gpu_peak_mb": sb_peak,
               "contrary_by_kind": (st.get("watch") or {}).get("contrary_by_kind"),
               "picks_delta": {k: b1[k] - b0[k] for k in b1}, "host_mem": {"process_gb": round(pm["rss"], 2), "process_peak_gb": round(pm["peak"], 2),
                                                                          "free_gb": round(free_gb(), 2)},
               "gpu_collect_peak_mb": collect_peak,
               "gpu_max_allocated_mb": torch.cuda.max_memory_allocated() / 2**20 if tr.dev.type == "cuda" else None,
               "timing": tr.timer.take()}
        b0 = b1
        log(row)
        result["updates"].append(row)
        if u == total - 1:
            if rbt is None or "logit_shift" not in rbt:
                raise SystemExit("no logit decisions in the last update")
            result["sweep_rows"] = {"train_rows": int(train.sum()), "recheck_decisions": int(len(rbt["weight"])),
                                    "moved_decisions": int((rbt["logit_shift"].abs().sum(1) > 0).sum())}
            fresh_opt = copy.deepcopy(tr.opt.state_dict())
            result["sweep"] = sweep(tr, rows, adv, ret, train, rbt, coefs, band, "fresh_adam", log)
            if a.optimizer_ref:
                info = continue_optimizer(tr.opt, tr.model, Path(a.optimizer_ref))
                log({"event": "optimizer_ref", **{k: v for k, v in info.items() if isinstance(v, (int, float, str))}})
                result["sweep_ref"] = sweep(tr, rows, adv, ret, train, rbt, coefs, band, "adam_from_ref", log)
            if a.ref_lr > 0:
                tr.opt.load_state_dict(copy.deepcopy(fresh_opt))
                p.lr = p.lr_final = a.ref_lr
                result["sweep_ref_lr"] = sweep(tr, rows, adv, ret, train, rbt, coefs, band, f"fresh_adam_lr{a.ref_lr:g}", log)
                p.lr = p.lr_final = a.lr
        col.split_carry(rows)
        tr.update_idx += 1
        # 学習の Trainer.step と同じく、この更新の行（GPU の上）を次の集めの前に手放す（持ったままだと集めの GPU が 2 倍になる）
        del rows, adv, ret, train, rbt, value
        if tr.dev.type == "cuda":
            torch.cuda.empty_cache()
    sb_all = [(pp, v) for pp, v, _ in samples]
    result["sigma_ref_all_phases"] = sigma_ref_of([x[0] for x in sb_all], [x[1] for x in sb_all])
    result["sig_adv"] = {"median": float(np.median(sig_list)), "all": sig_list}
    result["beta"] = beta_of(result["sigma_ref"], result["sig_adv"]["median"], r.reps // 2)
    result["coef_pick"] = pick_coef(result["sweep"])
    if "sweep_ref" in result:
        result["coef_pick_ref"] = pick_coef(result["sweep_ref"])
    if "sweep_ref_lr" in result:
        result["coef_pick_ref_lr"] = pick_coef(result["sweep_ref_lr"])
    (run / "recheck_zero.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
    log({"event": "done", "time": time.time(), "sigma_ref": result["sigma_ref"], "beta": result["beta"], "coef_pick": result["coef_pick"]})
    print(json.dumps({k: result[k] for k in ("sigma_ref", "beta", "coef_pick")}), flush=True)


if __name__ == "__main__":
    main()
