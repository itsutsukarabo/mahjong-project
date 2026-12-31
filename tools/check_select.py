#!/usr/bin/env python3
"""手元の検査（tools/check.sh）で回す段を、変えた所から選ぶ（案 A、オーナー 2026-12-30。DEV_SETUP §6.2.5）。

  python -I -X utf8 tools/check_select.py <BASE>        # git diff --name-only BASE...HEAD のファイルから選ぶ
  python -I -X utf8 tools/check_select.py --files a b   # 与えたファイルから選ぶ（テスト用）

出力は 2 行：
  stages=<段をカンマで>
  reason=<段ごとに、そう決めた元のファイルを 1 つと数（全部の時は、その理由）>

段（check.sh の順）：
  fmt      cargo fmt --check
  gen      生成物の突き合わせ（キーの一覧・CI の組・牌譜の見本・カタログ・log の TS 型・シナリオ）
  ci       CI の組だけ（tools/ci_groups.py check。gen に含まれる）
  clippy   cargo clippy
  mjpy     手元のコードからの mj_py（pytest が使う）
  rust     cargo のテスト（nextest と doc）
  web      pnpm install・WASM・型の検査・web の単体テスト
  pytest   pytest の 3 組
  pydocs   docs を読む python のテスト（test_learning_checks.py）だけ。pytest があれば要らない

決まり：
- 全部の検査は、今までどおり push の後の CI と nightly で回す。手元の検査は、変えた所の段だけ
- 迷う所は回す側に倒す。表に当てはまらない所・差分が分からない時（BASE がない・読めない・差分が空）は全部
- MJ_CHECK_ALL=1 なら全部（check.sh が見る）
- **手元で飛ばした段が CI か nightly で落ちたら、すぐ直し、その落ち方を手元で捕まえる行を下の RULES に 1 本足す**
  （どのファイルを変えた時に、どの段を回せば捕まえられたか。テストも test_push_queue.py の表の確かめに足す。オーナー 2026-12-30）

標準ライブラリだけ。
"""
import fnmatch
import subprocess
import sys

STAGES = ["fmt", "gen", "ci", "clippy", "mjpy", "rust", "web", "pytest", "pydocs"]
ALL = set(STAGES) - {"pydocs"}

# 上から順に見て、最初に当たった行の段を足す（どのファイルも 1 行だけ）。パターンは fnmatch（* は / もまたぐ）
RULES = [
    # Rust は mj-wasm を通って web に、mj-py を通って pytest に効くので全部。tools は check.sh・push.sh などの道具
    (["crates/*", "Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "rules/*", "fixtures/*", "tools/*"], ALL),
    (["python/*", "pyproject.toml", "uv.lock"], {"gen", "mjpy", "pytest"}),
    (["web/*", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"], {"gen", "web"}),
    # セッションの決まり・問いの箱（SESSION_RULES §3）：どのテストも読まない（2026-12-31 に git grep で確かめた）。生成物の突き合わせだけ回す
    # （Q-フィーバー-14。12/31 の問いの箱だけの push で、web の段の配信のテストが重さで落ち、問いが main に入らなかった）
    (["docs/research/OPEN_QUESTIONS.md", "docs/research/OPEN_QUESTIONS_DONE.md", "docs/research/SESSION_RULES.md"], {"gen"}),
    # docs を読むテスト：Rust（cargo のテスト）・web（credits・render-3d・配信の wasm.test.ts など）・python（test_learning_checks.py）
    (["docs/*", "*.md"], {"gen", "rust", "web", "mjpy", "pydocs"}),
    ([".github/workflows/*.yml"], {"ci"}),
]


def select(files):
    """(段の集合, {段: 元のファイルの一覧}, 全部にした理由 or None)"""
    if not files:
        return set(ALL), {}, "no changed files"
    stages, why = set(), {}
    for f in files:
        for pats, st in RULES:
            if any(fnmatch.fnmatchcase(f, p) for p in pats):
                break
        else:
            return set(ALL), {}, f"not in the table: {f}"
        for s in st:
            why.setdefault(s, []).append(f)
        stages |= st
    if ALL <= stages:
        return set(ALL), why, None
    if "pytest" in stages:
        stages.discard("pydocs")
    if "gen" in stages:
        stages.discard("ci")
    return stages, why, None


def format_lines(stages, why, all_reason):
    out = ["stages=" + ",".join(s for s in STAGES if s in stages)]
    if all_reason:
        out.append(f"reason=all ({all_reason})")
    else:
        out.append("reason=" + "; ".join(f"{s}: {why[s][0]}" + (f" +{len(why[s]) - 1}" if len(why[s]) > 1 else "")
                                         for s in STAGES if s in stages and s in why))
    return out


def changed(base):
    r = subprocess.run(["git", "diff", "--name-only", "--no-renames", f"{base}...HEAD"], capture_output=True, text=True, encoding="utf-8")
    if r.returncode:
        return None
    return [x for x in r.stdout.splitlines() if x]


def main(a):
    if a[:1] == ["--files"]:
        files = a[1:]
        res = select(files)
    elif len(a) == 1 and a[0]:
        files = changed(a[0])
        res = select(files) if files is not None else (set(ALL), {}, f"cannot read the diff from {a[0]}")
    else:
        res = (set(ALL), {}, "no base")
    print("\n".join(format_lines(*res)))


if __name__ == "__main__":
    main(sys.argv[1:])
