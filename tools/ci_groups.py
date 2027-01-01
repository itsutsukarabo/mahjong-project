#!/usr/bin/env python3
"""CI（.github/workflows/ci.yml）の Playwright と pytest を、並べて回す組に分ける（docs/research/DEV_SETUP.md §6.2 の A・A''、オーナー 2026-12-15）。

  python -I -X utf8 tools/ci_groups.py playwright <組>   # その組の playwright test の引数を 1 行で書く
  python -I -X utf8 tools/ci_groups.py playwright-check  # web/apps/replay で playwright test --list を回し、どのテストもちょうど 1 つの組に入ることを確かめる
  python -I -X utf8 tools/ci_groups.py pytest <組>       # その組のテストのファイルを 1 行に 1 つ書く
  python -I -X utf8 tools/ci_groups.py check             # 組み立てなしの確かめ（pytest のファイルの漏れ・重なり、ci.yml の matrix と組の名前）
  python -I -X utf8 tools/ci_groups.py pytest-times a.xml b.xml ...   # 記録の時間（PYTEST_TIMES）を junit の XML から書き直す
  python -I -X utf8 tools/ci_groups.py pytest-local <組> 手元の時間.json  # 手元の検査（check.sh）の組。手元の Windows の時間で分ける（B1、オーナー 2026-12-30）
  python -I -X utf8 tools/ci_groups.py check-local 手元の時間.json       # 手元の組でも、どのファイルもちょうど 1 つの組に入るか
  python -I -X utf8 tools/ci_groups.py pytest-local-seconds <組> 手元の時間.json  # その手元の組の見込みの秒（整数。check.sh の組の時間の上限に使う。Q-フィーバー-22）
  python -I -X utf8 tools/ci_groups.py local-times 手元の時間.json a.xml b.xml ...  # 手元の検査が通った時の XML から、手元の時間を書き直す
  python -I -X utf8 tools/ci_groups.py slow-tests nextest.log [秒]    # cargo nextest の出力から、秒（既定 60）を超えたテストを長い順に Markdown の表で書く（落とさない。DEV_SETUP §6.2 の O4）

標準ライブラリだけ。テストのファイル・設定は変えない。
"""
import json
import os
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
    # 対戦の写し（@game-shot の印のテスト）は 1 つの組に（対戦の案、オーナー 2026-12-27）。pc-1・pc-2 からは外す（playwright-check の
    # 「どのテストもちょうど 1 つの組」のため）。印のテスト（web/apps/replay/tests/game-shots.spec.ts、45e7ef13）が main に入ったので
    # --pass-with-no-tests は外した（オーナー 2026-12-27）。印の書き間違いなどで 0 本になると、組も playwright-check も落ちる
    "pc-1": ["--project", "pc", "--shard=1/2", "--grep-invert", "@game-shot"],
    "pc-2": ["--project", "pc", "--shard=2/2", "--grep-invert", "@game-shot"],
    "phone-stream-720": ["--project", "phone", "--project", "stream-720"],
    "stream": ["--project", "stream", "--project", "stream-light"],  # stream-light（autolight.spec）は stream の後に一人で（オーナー 2026-12-23）
    "perf": ["--project", "stream-perf", "--no-deps"],
    "game-shots": ["--project", "pc", "--grep", "@game-shot"],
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


def local_times(path):
    """手元の検査の組に使う時間（B1、オーナー 2026-12-30）。手元の時間の記録（手元の検査が通った時の XML から作る）にあるファイルはその時間、
    ないファイル（新しいもの）は CI の時間に「手元 ÷ CI」の中央の倍率を掛けたもの。手元の記録がない・読めない時は CI の時間のまま（今までの組）。
    CI の組（pytest <組>）は今までどおり CI の時間だけで分ける"""
    ci = load_times()
    try:
        loc = json.loads(Path(path).read_text(encoding="utf-8"))
        loc = {k: float(v) for k, v in loc.items()}
    except (OSError, ValueError, AttributeError):
        return ci, "ci"
    ratios = sorted(loc[f] / ci[f] for f in loc if ci.get(f, 0) > 0)
    k = ratios[len(ratios) // 2] if ratios else 1.0
    t = {f: v * k for f, v in ci.items()}
    t.update(loc)
    return t, f"local ({len(loc)} files, x{k:.2f} for the rest)"


def check_groups(files, times, what):
    groups, total = pytest_groups(files, times)
    if not files or Counter(f for g in groups for f in g) != Counter(files):
        die(f"pytest のファイルが、ちょうど 1 つの組に入っていません（{what}）")
    if not all(groups):
        die(f"空の pytest の組があります（{what}）")
    return groups, total


def write_local_times(out, paths):
    """手元の検査が通った時の XML（3 つの組）から、手元の時間を書き直す。ほかの検査が同時に読むので、別の名前に書いてから置き換える"""
    t = Counter()
    for p in paths:
        for c in ET.parse(p).iter("testcase"):
            name = next(x for x in c.get("classname").split(".") if x.startswith("test_") or x.endswith("_test"))
            t[f"{name}.py"] += float(c.get("time"))
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(f"{out.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps({k: round(v, 1) for k, v in sorted(t.items())}, indent=1) + "\n", encoding="utf-8", newline="\n")
    os.replace(tmp, out)
    print(f"local times: {len(t)} files, {sum(t.values()):.0f}s -> {out}")


def matrix(text, job):
    """ci.yml の仕事 job の `group: [a, b]`"""
    m = re.search(rf"^  {job}:\n((?:(?:    .*)?\n)+)", text, re.M)
    g = m and re.search(r"^\s+group: \[(.*)\]\s*$", m[1], re.M)
    return [x.strip().strip('"') for x in g[1].split(",")] if g else None


def check():
    files, times = pytest_files(), load_times()
    groups, total = check_groups(files, times, "CI の組")
    text = CI.read_text(encoding="utf-8")
    for job, want in (("mjrl", [str(i + 1) for i in range(PYTEST_GROUPS)]), ("web-e2e", list(PLAYWRIGHT))):
        got = matrix(text, job)
        if got != want:
            die(f"ci.yml の {job} の matrix（{got}）が組の名前（{want}）と違います")
    new = [f for f in files if f not in times]
    print(f"ci groups OK: pytest {len(files)} files in {PYTEST_GROUPS} groups "
          f"({', '.join(f'{t:.0f}s' for t in total)}), not in the record: {new or 'none'}; playwright {len(PLAYWRIGHT)} groups")


def playwright_list(args, name="（全部）"):
    npx = "npx.cmd" if sys.platform == "win32" else "npx"
    r = subprocess.run([npx, "playwright", "test", "--list", *args], cwd=REPLAY, capture_output=True, text=True, encoding="utf-8")
    # どの組もテストが 1 本以上（0 本の組は、印や project の名前の書き間違いで黙って何も回さない。オーナー 2026-12-27）。
    # --pass-with-no-tests がないと 0 本で「No tests found」・終了コード 1、あると「Total: 0 tests」・0（Playwright 1.65.1）。どちらも落とす
    if "No tests found" in r.stdout + r.stderr or re.search(r"^Total: 0 tests", r.stdout, re.M):
        die(f"組 {name} のテストが 0 本です（playwright test --list {' '.join(args)}）。印・project の名前が合っているか見てください")
    if r.returncode:
        die(f"playwright test --list {' '.join(args)}：{r.stdout[-2000:]}{r.stderr[-2000:]}")
    tests = [line.strip() for line in r.stdout.splitlines() if re.match(r"\s*\[[^\]]+\] › ", line)]
    total = re.search(r"^Total: (\d+) tests?", r.stdout, re.M)
    if not total or int(total[1]) != len(tests):
        die(f"playwright test --list の読み取りが合いません（{len(tests)} 本、{total and total[0]}）")
    return Counter(tests)


def playwright_check():
    whole = playwright_list([])
    parts = {name: playwright_list(args, name) for name, args in PLAYWRIGHT.items()}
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


# nextest の 1 行（色の符号を外した後）：「PASS [  12.345s] (  3/624) mj-core::deal_in deal_in_matches_every_ron」
NEXTEST_LINE = re.compile(r"^\s*(PASS|FAIL|SIGSEGV|SIGABRT|TIMEOUT|LEAK)\s*\[\s*([\d.]+)s\]\s*(?:\(\s*\d+/\d+\)\s*)?(\S+)\s+(\S+)")
ANSI = re.compile(r"\x1b\[[0-9;]*m")


def slow_tests(path, over):
    """テスト 1 本の的（既定の数で 60 秒以下、CI の速い回。オーナー 2026-12-19）を超えたものを知らせる。終了コードはいつも 0"""
    seen = {}
    for line in Path(path).read_text(encoding="utf-8", errors="replace").splitlines():
        # GitHub のログの頭の時刻は付かない（tee の写し）。付いていても外す
        m = NEXTEST_LINE.match(re.sub(r"^\S+Z ", "", ANSI.sub("", line)))
        if m:
            seen[(m.group(3), m.group(4))] = (float(m.group(2)), m.group(1))
    total = sum(t for t, _ in seen.values())
    slow = sorted(((t, r, b, n) for (b, n), (t, r) in seen.items() if t > over), reverse=True)
    print(f"### cargo のテストの時間（{len(seen)} 本、1 本ごとの合計 {total:.0f} 秒。push ごとの CI の的：既定の数で 1 本 {over:g} 秒以下・合計 1,500 秒以下）\n")
    if not seen:
        print("nextest の行が読めませんでした（出力の形が変わったか、テストが回っていない）")
        return
    if not slow:
        print(f"{over:g} 秒を超えたテストはありません")
        return
    print(f"{over:g} 秒を超えたテスト {len(slow)} 本（合わせて {sum(s[0] for s in slow):.0f} 秒）\n")
    print("| 秒 | 結果 | 実行ファイル | テスト |\n|---:|---|---|---|")
    for t, r, b, n in slow:
        print(f"| {t:.1f} | {r} | `{b}` | `{n}` |")


def main(a):
    if a[:1] == ["playwright"] and len(a) == 2 and a[1] in PLAYWRIGHT:
        print(" ".join(PLAYWRIGHT[a[1]]))
    elif a[:1] == ["pytest"] and len(a) == 2 and a[1] in [str(i + 1) for i in range(PYTEST_GROUPS)]:
        for f in pytest_groups(pytest_files(), load_times())[0][int(a[1]) - 1]:
            print((TESTS / f).relative_to(ROOT).as_posix())
    elif a[:1] == ["pytest-local"] and len(a) == 3 and a[1] in [str(i + 1) for i in range(PYTEST_GROUPS)]:
        for f in pytest_groups(pytest_files(), local_times(a[2])[0])[0][int(a[1]) - 1]:
            print((TESTS / f).relative_to(ROOT).as_posix())
    elif a[:1] == ["pytest-local-seconds"] and len(a) == 3 and a[1] in [str(i + 1) for i in range(PYTEST_GROUPS)]:
        print(round(pytest_groups(pytest_files(), local_times(a[2])[0])[1][int(a[1]) - 1]))
    elif a[:1] == ["check-local"] and len(a) == 2:
        times, what = local_times(a[1])
        _, total = check_groups(pytest_files(), times, "手元の組")
        print(f"local pytest groups OK: {what}, {', '.join(f'{t:.0f}s' for t in total)}")
    elif a[:1] == ["local-times"] and len(a) > 2:
        write_local_times(a[1], a[2:])
    elif a == ["check"]:
        check()
    elif a == ["playwright-check"]:
        playwright_check()
    elif a[:1] == ["slow-tests"] and len(a) in (2, 3):
        slow_tests(a[1], float(a[2]) if len(a) == 3 else 60.0)
    elif a[:1] == ["pytest-times"] and len(a) > 1:
        write_times(a[1:])
    else:
        die(f"使い方が違います：{a}\n{__doc__}")


if __name__ == "__main__":
    main(sys.argv[1:])
