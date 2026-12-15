#!/usr/bin/env python3
"""CI（.github/workflows/ci.yml）の Playwright と pytest を、並べて回す組に分ける（docs/research/DEV_SETUP.md §6.2 の A・A''、オーナー 2026-12-15）。

  python -I -X utf8 tools/ci_groups.py playwright <組>   # その組の playwright test の引数を 1 行で書く
  python -I -X utf8 tools/ci_groups.py playwright-check  # web/apps/replay で playwright test --list を回し、どのテストもちょうど 1 つの組に入ることを確かめる
  python -I -X utf8 tools/ci_groups.py pytest <組>       # その組のテストのファイルを 1 行に 1 つ書く
  python -I -X utf8 tools/ci_groups.py check             # 組み立てなしの確かめ（pytest のファイルの漏れ・重なり、ci.yml の matrix と組の名前）
  python -I -X utf8 tools/ci_groups.py pytest-times a.xml b.xml ...   # 記録の時間（PYTEST_TIMES）を junit の XML から書き直す

標準ライブラリだけ。テストのファイル・設定は変えない。
"""
import json
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CI = ROOT / ".github/workflows/ci.yml"
REPLAY = ROOT / "web/apps/replay"
TESTS = ROOT / "python/mjrl/tests"
PYTEST_TIMES = ROOT / ".github/pytest-times.json"

# Playwright の組。長い pc を 2 つに分け、ほかの project はまるごと入れる（--shard=i/4 だけだと pc が 1 つの組に固まる）。
# perf は重さのテストなので一人で回す。--no-deps がないと、依存の project（ほかの全部）が先に回る（web/apps/stream/playwright.project.ts）
PLAYWRIGHT = {
    "pc-1": ["--project", "pc", "--shard=1/2"],
    "pc-2": ["--project", "pc", "--shard=2/2"],
    "phone-stream-720": ["--project", "phone", "--project", "stream-720"],
    "stream": ["--project", "stream"],
    "perf": ["--project", "stream-perf", "--no-deps"],
}
PYTEST_GROUPS = 3


def die(msg):
    print(f"ci_groups: {msg}", file=sys.stderr)
    sys.exit(1)


def pytest_files():
    """pytest が拾うのと同じ名前（既定の test_*.py と *_test.py）。下のフォルダも見る"""
    return sorted({p.relative_to(TESTS).as_posix() for pat in ("test_*.py", "*_test.py") for p in TESTS.rglob(pat)})


def pytest_groups(files, times):
    """長いファイルから順に、合計の一番短い組へ。記録にない新しいファイルは、記録の平均の長さとみなすので、必ずどれかの組に入る"""
    known = [times[f] for f in files if f in times]
    mean = sum(known) / len(known) if known else 1.0
    cost = {f: times.get(f, mean) for f in files}
    groups = [[] for _ in range(PYTEST_GROUPS)]
    total = [0.0] * PYTEST_GROUPS
    for f in sorted(files, key=lambda f: (-cost[f], f)):
        i = min(range(PYTEST_GROUPS), key=lambda i: (total[i], i))
        groups[i].append(f)
        total[i] += cost[f]
    return [sorted(g) for g in groups], total


def load_times():
    return json.loads(PYTEST_TIMES.read_text(encoding="utf-8"))


def matrix(text, job):
    """ci.yml の仕事 job の `group: [a, b]`"""
    m = re.search(rf"^  {job}:\n((?:(?:    .*)?\n)+)", text, re.M)
    g = m and re.search(r"^\s+group: \[(.*)\]\s*$", m[1], re.M)
    return [x.strip().strip('"') for x in g[1].split(",")] if g else None


def check():
    files, times = pytest_files(), load_times()
    groups, total = pytest_groups(files, times)
    if not files or Counter(f for g in groups for f in g) != Counter(files):
        die("pytest のファイルが、ちょうど 1 つの組に入っていません")
    if not all(groups):
        die("空の pytest の組があります")
    text = CI.read_text(encoding="utf-8")
    for job, want in (("mjrl", [str(i + 1) for i in range(PYTEST_GROUPS)]), ("web-e2e", list(PLAYWRIGHT))):
        got = matrix(text, job)
        if got != want:
            die(f"ci.yml の {job} の matrix（{got}）が組の名前（{want}）と違います")
    new = [f for f in files if f not in times]
    print(f"ci groups OK: pytest {len(files)} files in {PYTEST_GROUPS} groups "
          f"({', '.join(f'{t:.0f}s' for t in total)}), not in the record: {new or 'none'}; playwright {len(PLAYWRIGHT)} groups")


def playwright_list(args):
    npx = "npx.cmd" if sys.platform == "win32" else "npx"
    r = subprocess.run([npx, "playwright", "test", "--list", *args], cwd=REPLAY, capture_output=True, text=True, encoding="utf-8")
    if r.returncode:
        die(f"playwright test --list {' '.join(args)}：{r.stdout[-2000:]}{r.stderr[-2000:]}")
    tests = [line.strip() for line in r.stdout.splitlines() if re.match(r"\s*\[[^\]]+\] › ", line)]
    total = re.search(r"^Total: (\d+) tests?", r.stdout, re.M)
    if not total or int(total[1]) != len(tests):
        die(f"playwright test --list の読み取りが合いません（{len(tests)} 本、{total and total[0]}）")
    return Counter(tests)


def playwright_check():
    whole = playwright_list([])
    parts = {name: playwright_list(args) for name, args in PLAYWRIGHT.items()}
    got = sum(parts.values(), Counter())
    if got != whole:
        die(f"どの組にも入らない：{list((whole - got))[:5]}、重なって入る：{list((got - whole))[:5]}")
    print(f"playwright groups OK: {sum(whole.values())} tests, " + ", ".join(f"{n} {sum(c.values())}" for n, c in parts.items()))


def write_times(paths):
    t = Counter()
    for p in paths:
        for c in ET.parse(p).iter("testcase"):
            # classname は python.mjrl.tests.test_x（クラスの中なら後ろにクラスの名前）
            name = next(x for x in c.get("classname").split(".") if x.startswith("test_") or x.endswith("_test"))
            t[f"{name}.py"] += float(c.get("time"))
    PYTEST_TIMES.write_text(json.dumps({k: round(v, 1) for k, v in sorted(t.items())}, indent=1) + "\n", encoding="utf-8", newline="\n")
    print(f"{len(t)} files, {sum(t.values()):.0f}s")


def main(a):
    if a[:1] == ["playwright"] and len(a) == 2 and a[1] in PLAYWRIGHT:
        print(" ".join(PLAYWRIGHT[a[1]]))
    elif a[:1] == ["pytest"] and len(a) == 2 and a[1] in [str(i + 1) for i in range(PYTEST_GROUPS)]:
        for f in pytest_groups(pytest_files(), load_times())[0][int(a[1]) - 1]:
            print((TESTS / f).relative_to(ROOT).as_posix())
    elif a == ["check"]:
        check()
    elif a == ["playwright-check"]:
        playwright_check()
    elif a[:1] == ["pytest-times"] and len(a) > 1:
        write_times(a[1:])
    else:
        die(f"使い方が違います：{a}\n{__doc__}")


if __name__ == "__main__":
    main(sys.argv[1:])
