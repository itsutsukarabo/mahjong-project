"""学習ありの重さの測り直しの集計（STREAM_UI §3.10）。画面の 10 秒ごとの重さ（配信のサーバーの --perf-log）を、学習の側の処理の時間帯
（runs/<run> の各 jsonl の time と seconds）・GPU のメモリ（nvidia-smi 1 秒ごと）と突き合わせる。

  nvidia-smi --query-gpu=timestamp,memory.used,utilization.gpu --format=csv,noheader -l 1 > vram1s.csv   （測る間、別に回す）
  python -X utf8 perf-vs-training.py <runs/実験名> <配信のサーバーの --perf-log のファイル> <vram1s.csv>
学習のフォルダは読むだけ。"""
import json, sys, datetime, statistics, os

RUN, PERF, VRAM = sys.argv[1], sys.argv[2], sys.argv[3]
SKIP_FIRST = 1  # 開いた直後の 10 秒（予算の決まりで除く）

wins = [json.loads(l) for l in open(PERF, encoding="utf8") if l.strip()]
t_lo = wins[0]["t"] / 1000 - 10
t_hi = wins[-1]["t"] / 1000

# 学習の側の処理の時間帯
phases = []
for name, label in [("eval.jsonl", "重い評価"), ("light.jsonl", "軽い評価"), ("quality.jsonl", "質の検査"), ("predict_eval.jsonl", "予測の評価"), ("behavior.jsonl", "行動の検査"), ("heads_eval.jsonl", "頭の評価"), ("pairs.jsonl", "対の評価")]:
    p = os.path.join(RUN, name)
    if not os.path.exists(p):
        continue
    for l in open(p, encoding="utf8"):
        try:
            d = json.loads(l)
        except Exception:
            continue
        if "time" in d and "seconds" in d:
            a, b = d["time"] - d["seconds"], d["time"]
            if b >= t_lo and a <= t_hi:
                phases.append((a, b, f"{label} u{d.get('update')}"))
upd = []
for l in open(os.path.join(RUN, "stats.jsonl"), encoding="utf8"):
    d = json.loads(l)
    if t_lo - 120 <= d["time"] <= t_hi + 60:
        upd.append((d["time"], d["update"]))

# GPU のメモリ（1 秒ごと）
vram = []
for l in open(VRAM, encoding="utf8", errors="ignore"):
    parts = [x.strip() for x in l.split(",")]
    if len(parts) < 3 or "MiB" not in parts[1]:
        continue
    ts = datetime.datetime.strptime(parts[0], "%Y/%m/%d %H:%M:%S.%f").timestamp()
    vram.append((ts, int(parts[1].split()[0]), int(parts[2].split()[0])))


def hm(t):
    return datetime.datetime.fromtimestamp(t).strftime("%H:%M:%S")


def phase_at(a, b):
    out = [n for (x, y, n) in phases if x <= b and y >= a]
    u = [n for (t, n) in upd if a - 60 <= t <= b + 60]
    return out, u


rows = []
for w in wins:
    b = w["t"] / 1000
    a = b - w["span"] / 1000
    v = [m for (t, m, _) in vram if a <= t <= b]
    g = [u for (t, _, u) in vram if a <= t <= b]
    rows.append({**w, "a": a, "b": b, "vmax": max(v) if v else None, "gutil": statistics.mean(g) if g else None})

body = rows[SKIP_FIRST:]
mins = sum(r["span"] for r in body) / 60000
print(f"windows {len(rows)} (skip first {SKIP_FIRST}), {hm(rows[0]['a'])}–{hm(rows[-1]['b'])}, {mins:.1f} min")
print(f"fps avg {statistics.mean(r['fps'] for r in body):.1f}, min {min(r['fps'] for r in body)}")
print(f"p95 worst {max(r['p95'] for r in body)}, windows p95>17.5: {sum(r['p95'] > 17.5 for r in body)}")
o50 = sum(r["over50"] for r in body)
print(f"over50 total {o50} = {o50 / mins * 10:.2f} per 10 min; max frame {max(r['max'] for r in body)} ms")
print(f"long tasks {sum(r['longTasks'] for r in body)}, longMax {max(r['longMax'] for r in body)}")
print(f"degraded windows {sum(r['degraded'] for r in body)}, hidden {sum(r['hidden'] for r in body)}")
hv = [r["heapMB"] for r in body if r["heapMB"] is not None]
print(f"heap {hv[0]} -> {hv[-1]} (max {max(hv)})")
vv = [m for (t, m, _) in vram if rows[0]["a"] <= t <= rows[-1]["b"]]
print(f"VRAM (whole GPU, 1 s) min {min(vv)} / median {statistics.median(vv)} / max {max(vv)} MiB; samples {len(vv)}")
print("first window:", {k: rows[0][k] for k in ("fps", "p95", "max", "over50", "longTasks", "longMax", "slow")})
print()
print("bad windows (p95>17.5 or any frame >50ms or long task), after the first:")
for r in body:
    if r["p95"] > 17.5 or r["over50"] > 0 or r["longTasks"] > 0:
        ph, u = phase_at(r["a"], r["b"])
        print(f"  {hm(r['a'])}–{hm(r['b'])} fps {r['fps']} p95 {r['p95']} max {r['max']} over50 {r['over50']} long {r['longTasks']}/{r['longMax']} VRAM max {r['vmax']} util {r['gutil'] and round(r['gutil'])} | {', '.join(ph) or '学習の更新のみ'} | slow {r['slow']}")
print()
print("training phases in range:")
for a, b, n in sorted(phases):
    v = [m for (t, m, _) in vram if a <= t <= b]
    w = [r for r in body if r["a"] <= b and r["b"] >= a]
    print(f"  {hm(a)}–{hm(b)} {n}: VRAM max {max(v) if v else '-'} MiB, page over50 {sum(x['over50'] for x in w)}, worst p95 {max((x['p95'] for x in w), default='-')}")
print("updates:", [u for _, u in upd][:1], "…", [u for _, u in upd][-1:])
# VRAM の推移（1 分ごとの最大）
print()
print("VRAM per minute (max MiB / mean util%):")
t = rows[0]["a"]
line = []
while t < rows[-1]["b"]:
    v = [(m, u) for (x, m, u) in vram if t <= x < t + 60]
    if v:
        line.append(f"{hm(t)[:5]} {max(m for m, _ in v)}/{round(statistics.mean(u for _, u in v))}")
    t += 60
print("  " + "  ".join(line))
