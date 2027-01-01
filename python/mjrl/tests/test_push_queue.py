"""tools/push.sh（main への push の順番待ち）のテスト。仮の origin（bare）と写しを作り、検査は数秒眠るだけの check.sh に置き換える。

案 B（オーナー 2026-12-15）：検査は鍵の外で、写しごとの push 用の作業フォルダ（git worktree、`<写しの名前>-<道の印>`）で回る。
pre-push フックは本物（.githooks/pre-push）を使い、検査した中身と同じものを push するときは検査を飛ばすことも確かめる。"""

import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
# 検査：始まりと終わりを記録する。CHECK_FAIL があれば落ちる。CHECK_GATE があれば、決まった秒数ではなく、テストが門（Repos.open）を開けるまで
# 終わらない（PC が混んでいると、秒数では「検査の間に」の順番が崩れる。2026-12-16 に 2 人の検査が重ならずに落ちた）
CHECK = """#!/usr/bin/env bash
w="$(basename "$PWD")"
echo "start ${w%-*} $(date +%s%N)" >>"$CHECK_LOG"
# push.sh が渡す MJ_CHECK_BASE（案 A）を書く
if [ -n "${CHECK_BASE_LOG:-}" ]; then echo "${MJ_CHECK_BASE:-none} $(git rev-parse origin/main)" >>"$CHECK_BASE_LOG"; fi
if [ -n "${CHECK_GATE:-}" ]; then
  n="$(grep -c "^start ${w%-*} " "$CHECK_LOG")"
  until [ -e "$CHECK_GATE.${w%-*}.$n" ]; do sleep 0.2; done
else
  sleep "${CHECK_SECONDS:-1}"
fi
echo "end ${w%-*} $(date +%s%N)" >>"$CHECK_LOG"
if [ -n "${CHECK_PRIORITY:-}" ]; then "$CHECK_PYTHON" -I "$CHECK_PRIORITY"; fi
# フックが付けるスレッドの上限を書く（Q-フィーバー-14 の b）
if [ -n "${CHECK_ENV_LOG:-}" ]; then echo "${OMP_NUM_THREADS:--} ${MKL_NUM_THREADS:--} ${RAYON_NUM_THREADS:--} ${MJ_CHECK_TEST_THREADS:--}" >>"$CHECK_ENV_LOG"; fi
echo "said by ${w%-*}"
if [ -n "${MJ_CHECK_LOGS:-}" ]; then echo "detail ${CHECK_FAIL:-ok}" >"$MJ_CHECK_LOGS/pytest-2.log"; fi
# 止まる組（Q-フィーバー-22）：本物の tools/run_deadline.py の上限で、眠り続ける python を止める。止まる python の PID を書く
if [ -n "${CHECK_STUCK:-}" ]; then
  "$CHECK_PYTHON" -I tools/run_deadline.py --seconds "$CHECK_STUCK" --name pytest-1 -- "$CHECK_PYTHON" -I -c \
    "import os, time; open(os.environ['CHECK_LOG'] + '.stuck', 'w').write(str(os.getpid())); time.sleep(300)" || exit $?
fi
[ -z "${CHECK_FAIL:-}" ]
"""
# 自分と、自分が起動した子の優先度を書く
PRIORITY = """import os, subprocess, sys
def now():
    if sys.platform != "win32":
        return os.getpriority(os.PRIO_PROCESS, 0)
    import ctypes
    k = ctypes.windll.kernel32
    k.GetCurrentProcess.restype = ctypes.c_void_p
    k.GetPriorityClass.argtypes = [ctypes.c_void_p]
    return k.GetPriorityClass(k.GetCurrentProcess())
with open(os.environ["CHECK_LOG"] + ".priority", "a") as f:
    f.write(f"{now()}\\n")
if len(sys.argv) == 1:
    subprocess.run([sys.executable, "-I", __file__, "child"], check=True)
"""


def find_bash():
    if sys.platform != "win32":
        return "bash"
    # PATH の bash は WSL のことがあるので、Git に付いているものを使う
    core = Path(subprocess.run(["git", "--exec-path"], capture_output=True, text=True, check=True).stdout.strip())
    return str(core.parents[2] / "usr" / "bin" / "bash.exe")


BASH = find_bash()


class Repos:
    def __init__(self, tmp):
        self.tmp, self.lock, self.check_log = tmp, tmp / "lock", tmp / "check.log"
        self.queue = tmp / "lock.queue"
        self.wt_root, self.free = tmp / "wt", tmp / "free_mb"
        self.free.write_text("100000", encoding="utf-8")
        self.commit_mb = tmp / "commit_mb"  # OS のコミット済み（load.log の commit=。オーナー 2026-12-27）
        self.commit_mb.write_text("50000", encoding="utf-8")
        self.npool_mb = tmp / "npool_mb"  # nonpaged pool（load.log の npool=。オーナー 2026-12-28）
        self.npool_mb.write_text("835", encoding="utf-8")
        # 検査の間の負荷の記録（案 D）：ふだんは数字をすぐ返す偽物（本物の PowerShell は 1 回 3 秒ほどかかる）。本物は 1 つのテストだけ
        self.load_sample = self.script("load_sample.sh", 'echo "cpu=42% top=x(1,5%,Normal)"')
        # pre-push フックの中から回ると GIT_DIR などが渡ってくる。残すと本物のリポジトリに触るので、必ず外す。
        # 本物の push の検査の中で回ると MJ_CHECK_LOGS（その回の記録のフォルダ）も渡ってくる。残すと、偽の検査が本物の pytest-2.log を
        # 上書きする（o41 で起きた。オーナー 2026-12-20）ので、MJ_CHECK_ で始まるものも外す
        self.env = {k: v for k, v in os.environ.items() if not k.startswith(("GIT_", "MJ_PUSH_", "MJ_CHECK_"))}
        if sys.platform == "win32":
            self.env["PATH"] = str(Path(BASH).parent) + os.pathsep + self.env["PATH"]
        self.env |= {
            "MJ_PUSH_LOCK": self.lock.as_posix(),
            # 待つ間隔は短く（本物は 15 秒・2 秒。テストの時間の大半が待ちだった。2026-12-19）
            "MJ_PUSH_POLL": "0.3",
            "MJ_PUSH_CHECK_POLL": "0.3",
            "MJ_PUSH_WT_ROOT": self.wt_root.as_posix(),
            "MJ_PUSH_DISK_MIN_GB": "0",
            "MJ_PUSH_FREE_MB_FILE": self.free.as_posix(),
            "MJ_PUSH_COMMIT_MB_FILE": self.commit_mb.as_posix(),
            "MJ_PUSH_NPOOL_MB_FILE": self.npool_mb.as_posix(),
            "MJ_PUSH_LOAD_SAMPLE": self.load_sample.as_posix(),
            "MJ_PUSH_LOAD_POLL": "0.3",
            "CHECK_LOG": self.check_log.as_posix(),
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            **{f"GIT_{w}_{k}": v for w in ("AUTHOR", "COMMITTER") for k, v in (("NAME", "t"), ("EMAIL", "t@example.invalid"))},
        }
        self.git(tmp, "init", "-q", "--bare", "-b", "main", "origin.git")
        seed = self.clone("seed")
        (seed / "tools").mkdir()
        (seed / ".githooks").mkdir()
        shutil.copy(ROOT / "tools" / "push.sh", seed / "tools" / "push.sh")
        shutil.copy(ROOT / "tools" / "realign.sh", seed / "tools" / "realign.sh")
        shutil.copy(ROOT / "tools" / "run_deadline.py", seed / "tools" / "run_deadline.py")
        hook = (ROOT / ".githooks" / "pre-push").read_text(encoding="utf-8")
        for path, text in (("tools/check.sh", CHECK), (".githooks/pre-push", hook)):
            (seed / path).write_text(text, encoding="utf-8", newline="\n")
            (seed / path).chmod(0o755)
        self.git(seed, "add", "-A")
        self.git(seed, "commit", "-q", "-m", "seed")
        self.git(seed, "push", "-q", "--no-verify", "origin", "HEAD:main")

    def script(self, name, body):
        p = self.tmp / name
        p.write_text("#!/usr/bin/env bash\n" + body + "\n", encoding="utf-8", newline="\n")
        p.chmod(0o755)
        return p

    def load_logs(self, repo):
        # その写しの検査の記録のフォルダごとの load.log（新しい順）
        return [d / "load.log" for d in sorted(self.wt_root.glob(f"{repo.name}-*.logs/*"), reverse=True) if d.is_dir()]

    def git(self, cwd, *a):
        return subprocess.run(["git", *a], cwd=cwd, env=self.env, check=True, capture_output=True, text=True, encoding="utf-8").stdout

    def clone(self, name):
        self.git(self.tmp, "clone", "-q", "origin.git", name)
        self.git(self.tmp / name, "checkout", "-q", "-B", "main")
        self.git(self.tmp / name, "config", "core.hooksPath", ".githooks")
        return self.tmp / name

    def worktree(self, base, name):
        # 本物の作業フォルダと同じく、1 つのリポジトリの作業の木（stash・ref を分け合う）
        path = self.tmp / name
        self.git(base, "worktree", "add", "-q", "-b", f"work-{name}", str(path), "origin/main")
        return path

    def worktrees(self):
        # push 用の作業フォルダ（横の <名前>.logs は検査の記録）
        return [p for p in self.wt_root.iterdir() if p.is_dir() and p.suffix != ".logs"]

    def stashes(self, repo):
        return self.git(repo, "stash", "list")

    def realign(self, repo, *args):
        r = subprocess.run([BASH, "tools/realign.sh", *args], cwd=repo, env=self.env, capture_output=True, text=True, encoding="utf-8", timeout=300)
        return r.returncode, r.stdout + r.stderr

    def commit(self, repo, name):
        (repo / name).write_text(name, encoding="utf-8")
        self.git(repo, "add", name)
        self.git(repo, "commit", "-q", "-m", name)

    def start(self, repo, *args, **env):
        out = open(self.tmp / f"{repo.name}.out", "wb")
        p = subprocess.Popen([BASH, "tools/push.sh", *args], cwd=repo, env=self.env | env, stdout=out, stderr=subprocess.STDOUT)
        p.out = Path(out.name)
        return p

    def finish(self, p, seconds=900):
        # 時間切れなら、途中までの出力・検査の記録・鍵を見せて落ちる。push.sh は残さない（鍵を待ち続けて 16 時間残ったことがある。2026-12-16）
        try:
            rc = p.wait(timeout=seconds)
        except subprocess.TimeoutExpired:
            stop_all([p])
            left = sorted(x.relative_to(self.tmp).as_posix() for x in self.tmp.glob("lock*/**/*"))
            out = p.out.read_text(encoding="utf-8", errors="replace")
            pytest.fail(f"{seconds} 秒で終わりません。検査の記録 {self.checks()}、鍵・札・枠 {left}、途中までの出力：\n{out}", pytrace=False)
        return rc, p.out.read_text(encoding="utf-8", errors="replace")

    def shell(self, repo, code, seconds=300, **env):
        # bash の短いプログラムを最後まで回す。出力はパイプでなくファイルで受け、待つのはプロセスの終わりだけ。push.sh が止まるときの taskkill が
        # 検査の bash の fork の途中に当たると、できかけの子が 300 秒（MSYS の待ちの上限）何もせずに残り、パイプだとその間ずっと閉じない（2026-12-16 の時間切れ）
        with open(self.tmp / f"{repo.name}.out", "wb") as out:
            p = subprocess.Popen([BASH, "-c", code], cwd=repo, env=self.env | env, stdout=out, stderr=subprocess.STDOUT)
        p.out = Path(out.name)
        return self.finish(p, seconds)[1]

    def gated(self, repo, *args, **env):
        return self.start(repo, *args, CHECK_GATE=(self.tmp / "gate").as_posix(), **env)

    def open(self, name, *nth):
        # name の nth 回目の検査を終わらせる（始まる前に開けておけば、待たずに終わる）
        for n in nth:
            (self.tmp / f"gate.{name}.{n}").touch()

    def started(self, name):
        return self.checks().count(["start", name])

    def load_lines(self, repo):
        """いちばん新しい検査の記録の load.log の行（まだなければ空）"""
        logs = self.load_logs(repo)
        return logs[0].read_text(encoding="utf-8").splitlines() if logs and logs[0].exists() else []

    def check_while(self, repo, ready, what, *nth, **env):
        """検査を門で止めたまま push.sh を回し、ready() が真になってから検査を終わらせ（nth 回目、既定は 1 回目）、終わりを待つ（B2、オーナー 2026-12-30）。
        前は検査を決まった秒数（CHECK_SECONDS）だけ眠らせ、その間に負荷の記録が書かれる前提だった。PC が混むと記録の 1 回目より先に検査が終わり、
        行がない・記録の子が起動していないで落ちた（2026-12-30 16:40〜17:16 の 2 本）"""
        p = self.gated(repo, **env)
        try:
            until(ready, what)
            self.open(repo.name, *(nth or (1,)))
            return self.finish(p)
        finally:
            stop_all([p])

    def files(self):
        return set(self.git(self.tmp / "origin.git", "ls-tree", "-r", "--name-only", "main").split())

    def main_log(self):
        return self.git(self.tmp / "origin.git", "log", "--format=%s", "main").split()

    def checks(self):
        return [line.split()[:2] for line in self.check_log.read_text().splitlines()] if self.check_log.exists() else []

    def put_lock(self, pid, age):
        self.lock.mkdir()
        (self.lock / "owner").write_text(
            f"token=old\nname=other\ndir=/elsewhere\npid={pid}\nsince={int(time.time()) - age}\n", encoding="utf-8", newline="\n"
        )


@pytest.fixture
def repos(tmp_path):
    return Repos(tmp_path)


def until(cond, what, seconds=600):
    end = time.time() + seconds
    while not cond():
        assert time.time() < end, what
        time.sleep(0.1)


def dead_pid():
    p = subprocess.Popen([sys.executable, "-c", ""])
    p.wait()
    return p.pid


def max_overlap(log):
    n = m = 0
    for kind, _ in log:
        n += 1 if kind == "start" else -1
        m = max(m, n)
    return m


def test_two_at_once_check_outside_the_lock_and_both_get_pushed(repos):
    # 2 人の検査は鍵の外で同時に回る。先に push した人の後、もう 1 人は main が進んだので取り込み直して検査し直す
    a, b = repos.clone("a"), repos.clone("b")
    repos.commit(a, "fa")
    repos.commit(b, "fb")
    ps = [repos.gated(r, "--name", f"session-{r.name}") for r in (a, b)]
    try:
        until(lambda: repos.started("a") == repos.started("b") == 1, "both checks run at once")
        assert not repos.lock.exists()
        for name in "ab":
            repos.open(name, 1, 2)
        outs = [repos.finish(p) for p in ps]
    finally:
        stop_all(ps)
    assert [rc for rc, _ in outs] == [0, 0], outs
    assert {"fa", "fb"} <= repos.files()
    log = repos.checks()
    assert max_overlap(log) == 2, log
    assert sorted(x[1] for x in log if x[0] == "start") in (list("aab"), list("abb"))
    assert sum("main が進みました" in o for _, o in outs) == 1, outs
    # フックは検査した中身と同じなので検査を飛ばす（検査は push.sh の鍵の外のものだけ）
    assert all("検査を飛ばします" in o for _, o in outs), outs
    assert not repos.lock.exists() and tickets(repos) == [] and slots(repos) == []


def test_at_most_max_checks_at_once(repos):
    rs = [repos.clone(n) for n in "abc"]
    for r in rs:
        repos.commit(r, f"f{r.name}")
    ps = [repos.gated(r, MJ_PUSH_MAX_CHECKS="2") for r in rs]
    try:
        until(lambda: len(repos.checks()) == 2 and any(has(p, "検査の枠の空きを待っています") for p in ps), "two check, the third waits")
        for name in "abc":
            repos.open(name, 1, 2, 3)
        outs = [repos.finish(p) for p in ps]
    finally:
        stop_all(ps)
    assert [rc for rc, _ in outs] == [0, 0, 0], outs
    assert max_overlap(repos.checks()) == 2, repos.checks()
    assert any("検査の枠の空きを待っています" in o for _, o in outs), outs
    assert {"fa", "fb", "fc"} <= repos.files() and slots(repos) == []


def test_waits_for_free_memory_before_checking(repos):
    a = repos.clone("a")
    repos.commit(a, "fa")
    repos.free.write_text("1000", encoding="utf-8")
    p = repos.start(a)
    try:
        until(lambda: "空きメモリが 1000 MB" in p.out.read_text(encoding="utf-8"), "waits for memory")
        time.sleep(2)
        assert repos.checks() == []
        repos.free.write_text("20000", encoding="utf-8")
        rc, out = repos.finish(p)
    finally:
        stop_all([p])
    assert rc == 0 and "fa" in repos.files(), out
    assert slots(repos) == []


def test_worktree_is_reused_and_the_session_folder_is_left_alone(repos):
    a = repos.clone("a")
    repos.commit(a, "fa")
    rc, out = repos.finish(repos.start(a))
    assert rc == 0 and "作りました" in out, out
    repos.commit(a, "fa2")
    rc, out2 = repos.finish(repos.start(a))
    assert rc == 0 and "使います" in out2, out2
    wts = [p.name for p in repos.worktrees()]
    assert len(wts) == 1 and wts[0].startswith("a-"), wts
    # 作業フォルダの枝は push.sh が動かさない（取り込みは push 用の作業フォルダで）
    assert repos.git(a, "rev-parse", "--abbrev-ref", "HEAD").strip() == "main"


def test_stops_when_the_disk_is_short_or_a_foreign_folder_is_in_the_way(repos):
    a = repos.clone("a")
    repos.commit(a, "fa")
    rc, out = repos.finish(repos.start(a, MJ_PUSH_DISK_MIN_GB="1000000"))
    assert rc != 0 and "ディスクの空き" in out, out
    assert not repos.wt_root.exists() or not any(repos.wt_root.iterdir())
    # 置き場に、このリポジトリのものでないフォルダがあれば、消さずに止まる
    rc, out = repos.finish(repos.start(a, "--dry-run"))
    wt = next(iter(repos.worktrees()))
    subprocess.run(["git", "worktree", "remove", "--force", str(wt)], cwd=a, env=repos.env, check=True)
    wt.mkdir()
    (wt / "keep.txt").write_text("someone else's", encoding="utf-8")
    rc, out = repos.finish(repos.start(a))
    assert rc != 0 and "このリポジトリのものでないフォルダ" in out, out
    assert (wt / "keep.txt").read_text(encoding="utf-8") == "someone else's"
    assert "fa" not in repos.files() and not repos.lock.exists()


def test_session_keeps_working_during_the_check_and_realigns_after_push(repos):
    # 検査の間に作業フォルダでコミット・書き替えをしても、push されるのは起動したときの HEAD だけ。
    # push の後に fetch と rebase --autostash で、push したコミットは同じ中身として消え、後のコミットと書きかけは残る
    a = repos.clone("a")
    repos.commit(a, "fa")
    p = repos.gated(a)
    try:
        until(lambda: repos.checks() != [], "check started")
        repos.commit(a, "fa2")
        (a / "wip").write_text("writing", encoding="utf-8")
        repos.git(a, "add", "wip")
        (a / "fa").write_text("edited while checking", encoding="utf-8")
        repos.open("a", 1)
        rc, out = repos.finish(p)
    finally:
        stop_all([p])
    assert rc == 0, out
    assert "fa" in repos.files() and "fa2" not in repos.files() and "wip" not in repos.files()
    assert repos.git(repos.tmp / "origin.git", "show", "main:fa") == "fa"
    assert "tools/realign.sh" in out
    # 書きかけがあると、--wip なしでは止まって何も変えない
    head = repos.git(a, "rev-parse", "HEAD")
    rc, o = repos.realign(a)
    assert rc != 0 and "コミットしていない変更" in o, o
    assert repos.git(a, "rev-parse", "HEAD") == head
    # --wip：仮のコミットにして合わせ、仮のコミットを外す。stash は使わない
    rc, o = repos.realign(a, "--wip")
    assert rc == 0, o
    assert repos.git(a, "log", "--format=%s", "origin/main..HEAD").split() == ["fa2"]
    assert (a / "fa").read_text(encoding="utf-8") == "edited while checking"
    assert (a / "wip").read_text(encoding="utf-8") == "writing"
    assert set(repos.git(a, "status", "--porcelain").split()) >= {"fa", "wip"}
    assert repos.stashes(a) == ""


def test_outer_check_logs_are_left_alone(tmp_path, monkeypatch):
    """本物の push の検査の中で回るとき（外に MJ_CHECK_LOGS がある）、偽の検査は外の記録を書き替えない。
    push.sh を通る検査（push.sh が自分の記録のフォルダを渡す）と、フックが直に回す検査（何も渡さない）の両方"""
    outer = tmp_path / "outer-logs"
    outer.mkdir()
    real = "pytest-2: ok  177 passed\n"
    (outer / "pytest-2.log").write_text(real, encoding="utf-8")
    monkeypatch.setenv("MJ_CHECK_LOGS", outer.as_posix())
    monkeypatch.setenv("MJ_CHECK_SOMETHING", "x")
    (tmp_path / "r").mkdir()
    repos = Repos(tmp_path / "r")
    assert not any(k.startswith("MJ_CHECK_") for k in repos.env)
    a = repos.clone("a")
    repos.commit(a, "fa")
    rc, out = repos.finish(repos.start(a))
    assert rc == 0, out
    assert "detail ok" in "".join(p.read_text() for p in repos.wt_root.glob("a-*.logs/*/pytest-2.log"))
    repos.realign(a)
    repos.commit(a, "fb")
    rc, out = repos.finish(repos.start(a, "--dry-run"))
    assert rc == 0, out
    wt = next(iter(repos.worktrees()))
    gitdir = Path(repos.git(wt, "rev-parse", "--absolute-git-dir").strip())
    (gitdir / "mj-checked-tree").write_text("0" * 40 + "\n", encoding="utf-8")
    r = subprocess.run(["git", "push", "origin", "HEAD:main"], cwd=wt, env=repos.env, capture_output=True, text=True, encoding="utf-8")
    assert r.returncode == 0, r.stderr
    assert [x[0] for x in repos.checks()] == ["start", "end", "start", "end"]
    assert (outer / "pytest-2.log").read_text(encoding="utf-8") == real
    assert sorted(p.name for p in outer.iterdir()) == ["pytest-2.log"]


def test_hook_still_checks_a_tree_that_was_not_checked(repos):
    # 印と違う中身（ここでは印を書き替える）を push するときは、フックが検査を回す
    a = repos.clone("a")
    repos.commit(a, "fa")
    rc, out = repos.finish(repos.start(a, "--dry-run"))
    wt = next(iter(repos.worktrees()))
    gitdir = Path(repos.git(wt, "rev-parse", "--absolute-git-dir").strip())
    (gitdir / "mj-checked-tree").write_text("0" * 40 + "\n", encoding="utf-8")
    r = subprocess.run(["git", "push", "origin", "HEAD:main"], cwd=wt, env=repos.env, capture_output=True, text=True, encoding="utf-8")
    assert r.returncode == 0, r.stderr
    assert [x[0] for x in repos.checks()] == ["start", "end"] and "検査を飛ばします" not in r.stdout + r.stderr


def _hook_push(repos, cwd, *refspecs, **env):
    # フックの付ける値を見るので、テストを回す所のスレッドの上限は渡さない
    e = {k: v for k, v in repos.env.items() if k not in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "RAYON_NUM_THREADS")} | env
    r = subprocess.run(["git", "push", "origin", *refspecs], cwd=cwd, env=e, capture_output=True, text=True, encoding="utf-8")
    return r.returncode, r.stdout + r.stderr


def _hook_env(repos):
    script = repos.tmp / "priority.py"
    script.write_text(PRIORITY, encoding="utf-8")
    return {"CHECK_PRIORITY": script.as_posix(), "CHECK_PYTHON": Path(sys.executable).as_posix(),
            "CHECK_ENV_LOG": (repos.tmp / "env.log").as_posix()}


def test_hook_skips_the_check_for_a_push_that_only_deletes(repos):
    """消すだけの push（送る側の sha が全部 0）は、送る中身がないので検査を回さない。消す ref と送る ref が混じれば検査する
    （Q-フィーバー-14 の b、オーナー 2026-12-31。12/31 14:13 に仮のブランチを消す push の検査が重くした）"""
    a = repos.clone("a")
    repos.commit(a, "fa")
    rc, out = _hook_push(repos, a, "HEAD:refs/heads/side", "HEAD:refs/heads/side2")
    assert rc == 0, out
    assert [x[0] for x in repos.checks()] == ["start", "end"]
    rc, out = _hook_push(repos, a, "--delete", "side")
    assert rc == 0, out
    assert "消すだけの push なので、検査を飛ばします" in out
    assert [x[0] for x in repos.checks()] == ["start", "end"]  # 増えない
    assert "side" not in repos.git(repos.tmp / "origin.git", "branch", "--format=%(refname:short)").split()
    rc, out = _hook_push(repos, a, ":side2", "HEAD:refs/heads/side3")
    assert rc == 0, out
    assert [x[0] for x in repos.checks()] == ["start", "end", "start", "end"] and "検査を飛ばします" not in out


def test_hook_check_in_a_work_folder_runs_idle_with_thread_limits(repos):
    """作業フォルダの git push の検査は、Idle の優先度（Linux は nice 19）・OMP/MKL 1・RAYON 2・cargo のテスト 6 本で回り、
    検査の子も受け継ぐ。決まっている値はそのまま（Q-フィーバー-14 の b）"""
    env = _hook_env(repos)
    a = repos.clone("a")
    repos.commit(a, "fa")
    rc, out = _hook_push(repos, a, "HEAD:refs/heads/side", **env)
    assert rc == 0, out
    assert "検査を Idle の優先度で回します" in out
    repos.commit(a, "fb")
    rc, out = _hook_push(repos, a, "HEAD:refs/heads/side", RAYON_NUM_THREADS="3", MJ_CHECK_TEST_THREADS="4", **env)
    assert rc == 0, out
    assert (repos.tmp / "env.log").read_text().split("\n")[:2] == ["1 1 2 6", "1 1 3 4"]
    idle = 0x40 if sys.platform == "win32" else 19
    got = [int(v) for v in Path(f"{repos.check_log}.priority").read_text().split()]
    assert got == [idle] * 4, got  # 検査と、検査の子。2 回


def test_hook_check_in_the_push_sh_folder_keeps_its_priority_and_threads(repos):
    """push.sh の push 用の作業フォルダ（~/.mj-push-wt）の中でフックが検査する時（印と違う中身）は、今までどおりの優先度・スレッド
    （push.sh の検査は変えない。Q-フィーバー-14 の b）"""
    env = _hook_env(repos)
    a = repos.clone("a")
    repos.commit(a, "fa")
    rc, out = repos.finish(repos.start(a, "--dry-run"))
    assert rc == 0, out
    wt = next(iter(repos.worktrees()))
    gitdir = Path(repos.git(wt, "rev-parse", "--absolute-git-dir").strip())
    (gitdir / "mj-checked-tree").write_text("0" * 40 + "\n", encoding="utf-8")
    rc, out = _hook_push(repos, wt, "HEAD:main", **env)
    assert rc == 0, out
    # 検査は回り、上限は付かない（優先度は起動した所のまま。テストを Idle で回すこともあるので、値は比べない）
    assert [x[0] for x in repos.checks()][-2:] == ["start", "end"] and "Idle" not in out
    assert (repos.tmp / "env.log").read_text().split("\n")[0] == "- - - -"


def test_failed_check_returns_the_lock_and_does_not_push(repos):
    a = repos.clone("a")
    repos.commit(a, "fa")
    rc, out = repos.finish(repos.start(a, CHECK_FAIL="1"))
    assert rc != 0 and "fa" not in repos.files()
    assert not repos.lock.exists() and slots(repos) == [], out


def test_stopped_midway_returns_the_lock_and_never_pushes(repos):
    a = repos.clone("a")
    repos.commit(a, "fa")
    # 合図は bash から送る（Windows の Python は SIGTERM を送れず、trap が動かない強制終了になる）
    code = 'bash tools/push.sh & p=$!; until [ -s "$CHECK_LOG" ]; do sleep 0.2; done; kill -TERM $p; wait $p; echo "rc=$?"'
    out = repos.shell(a, code, CHECK_GATE=(repos.tmp / "gate").as_posix())
    assert "rc=143" in out, out
    assert not repos.lock.exists() and slots(repos) == [], out
    # 検査も止まっている（終わりの記録が出ない）。鍵を返した後に、残った git push が通らない
    repos.open("a", 1)
    time.sleep(3)
    assert "fa" not in repos.files()
    assert [x[0] for x in repos.checks()] == ["start"]


def _last_line_is_the_end(out, rc):
    # 最後の行（シェルの rc= の行を除く）が「終わりました（終了コード N）」で、N が本当の終了コード（DEV_SETUP §6.1）
    lines = [x for x in out.splitlines() if x.strip() and not x.startswith("rc=")]
    assert re.fullmatch(rf"\[push \d\d:\d\d:\d\d\] 終わりました（終了コード {rc}）", lines[-1]), out
    assert sum("終わりました" in x for x in lines) == 1, out


def test_the_last_line_says_it_ended_with_the_exit_code(repos):
    # 成功
    a = repos.clone("a")
    repos.commit(a, "fa")
    rc, out = repos.finish(repos.start(a))
    assert rc == 0 and "fa" in repos.files(), out
    _last_line_is_the_end(out, 0)
    # 失敗（検査が通らない）
    repos.commit(a, "fb")
    rc, out = repos.finish(repos.start(a, CHECK_FAIL="1"))
    assert rc == 1 and "fb" not in repos.files(), out
    _last_line_is_the_end(out, 1)
    # 止めた（TERM）。合図は bash から送る
    code = 'bash tools/push.sh & p=$!; until [ -s "$CHECK_LOG" ]; do sleep 0.2; done; kill -TERM $p; wait $p; echo "rc=$?"'
    repos.check_log.unlink(missing_ok=True)
    out = repos.shell(a, code, CHECK_GATE=(repos.tmp / "gate").as_posix())
    assert "rc=143" in out, out
    _last_line_is_the_end(out, 143)
    assert not repos.lock.exists() and slots(repos) == [], out


def test_shell_does_not_wait_for_leftover_children_and_shows_the_output_on_timeout(repos):
    # テストの道具のテスト：出力を持ったままの子が残っていても待たない。時間切れなら、途中までの出力が落ちた理由に入る
    t0 = time.time()
    assert "rc=0" in repos.shell(repos.tmp, "sleep 60 & echo rc=0")
    assert time.time() - t0 < 40
    with pytest.raises(pytest.fail.Exception, match="(?s)途中までの出力.*half"):
        repos.shell(repos.tmp, "echo half; sleep 60; echo rest", seconds=3)


def test_old_lock_of_a_dead_process_is_removed(repos):
    a = repos.clone("a")
    repos.commit(a, "fa")
    repos.put_lock(dead_pid(), age=5000)
    rc, out = repos.finish(repos.start(a))
    assert rc == 0 and "古い鍵を外しました" in out, out
    assert "fa" in repos.files() and not repos.lock.exists()


@pytest.mark.parametrize("alive", [True, False])
def test_lock_is_kept_when_the_owner_lives_or_the_lock_is_recent(repos, alive):
    a = repos.clone("a")
    repos.commit(a, "fa")
    owner = subprocess.Popen([BASH, "-c", "read x"], stdin=subprocess.PIPE)
    try:
        # 生きている持ち主の古い鍵／生きていない持ち主の新しい鍵
        repos.put_lock(owner.pid if alive else dead_pid(), age=5000 if alive else 60)
        p = repos.start(a)
        until(lambda: "待っています" in p.out.read_text(encoding="utf-8"), "waits")
        time.sleep(3)
        assert (repos.lock / "owner").read_text(encoding="utf-8").startswith("token=old")
        assert ("生きているので外しません" in p.out.read_text(encoding="utf-8")) == alive
        shutil.rmtree(repos.lock)  # 持ち主が返した
        rc, out = repos.finish(p)
        assert rc == 0 and "fa" in repos.files(), out
    finally:
        owner.communicate(b"\n")


def test_stops_on_files_not_named_and_does_not_push_uncommitted_changes(repos):
    a = repos.clone("a")
    repos.commit(a, "fa")
    rc, out = repos.finish(repos.start(a, "docs", "fb"))
    assert rc != 0 and "指定していないファイル" in out and "fa" in out
    assert "fa" not in repos.files() and not repos.lock.exists() and repos.checks() == []
    # コミットしていない変更は止めない（push には入らない。案 B では検査の間も作業を続けてよい）
    (a / "fa").write_text("edited", encoding="utf-8")
    rc, out = repos.finish(repos.start(a))
    assert rc == 0 and "コミットしていない変更があります（push には入りません）" in out, out
    assert repos.git(repos.tmp / "origin.git", "show", "main:fa") == "fa"


def test_overtaken_by_a_push_without_the_lock_takes_it_in_and_retries(repos):
    a, b = repos.clone("a"), repos.clone("b")
    repos.commit(a, "fa")
    repos.commit(b, "fb")
    p = repos.gated(a)
    try:
        until(lambda: repos.started("a") == 1, "check started")
        repos.git(b, "push", "-q", "--no-verify", "origin", "HEAD:main")
        repos.open("a", 1, 2)
        rc, out = repos.finish(p)
    finally:
        stop_all([p])
    # 鍵を取ったときに main が検査の時から進んでいるので、取り込み直して検査し直す
    assert rc == 0 and "main が進みました" in out, out
    assert {"fa", "fb"} <= repos.files()
    assert [x[0] for x in repos.checks()] == ["start", "end"] * 2


def test_conflict_with_main_stops_and_restores_the_branch(repos):
    a, b = repos.clone("a"), repos.clone("b")
    repos.commit(a, "same")
    (b / "same").write_text("other", encoding="utf-8")
    repos.git(b, "add", "same")
    repos.git(b, "commit", "-q", "-m", "same")
    repos.git(b, "push", "-q", "--no-verify", "origin", "HEAD:main")
    head = repos.git(a, "rev-parse", "HEAD")
    rc, out = repos.finish(repos.start(a))
    assert rc != 0 and "ぶつかりました" in out, out
    assert repos.git(a, "rev-parse", "HEAD") == head and repos.git(a, "status", "--porcelain") == ""
    assert not repos.lock.exists()


def slots(repos):
    d = repos.lock.parent / "lock.checks"
    return sorted(p.name for p in d.iterdir()) if d.exists() else []


def tickets(repos):
    # push.sh と同じく（`ls` で読む）、書きかけの札（点で始まる仮の名前。書いてから名前を付ける）は数えない。前は数えたので、書きかけの札を
    # 「着いた」とみなし、1.5 秒眠って隠していた（オーナー 2026-12-31 の 7 で見つけた）
    return sorted(p.name for p in repos.queue.iterdir() if not p.name.startswith(".")) if repos.queue.exists() else []


def ticket_names(repos):
    """鍵の順番の札を並び順に、札に書いた名前で（札の名前は着いた時刻のナノ秒。push.sh は名前の順に並べる）"""
    names = []
    for t in tickets(repos):
        f = repos.queue / t
        text = f.read_text(encoding="utf-8") if f.exists() else ""
        names.append(next((x[5:] for x in text.splitlines() if x.startswith("name=")), "?"))
    return names


def watch_lines(trace, low=None):
    """検査の見張りが 1 回ごとに書いた行（MJ_PUSH_WATCH_TRACE）。low を渡すと、その空きを見た行だけ"""
    lines = trace.read_text(encoding="utf-8").splitlines() if trace.exists() else []
    return [x for x in lines if low is None or x.startswith(f"f={low} ")]


def stop_own(p):
    """自分が起動して、まだ wait していない Popen の木を止める。Windows は tools/run_deadline.py の stop_tree（木を写し、子は親より後に
    作られた物だけ、親から先に 1 つずつ、止める直前に作られた時刻を確かめる。/T は使わない：決まりの文書 8 版 §6）。根の作られた時刻は
    今読む：Popen が根のハンドルを持っていて、まだ wait していないので、根の番号はほかのプロセスに使い回されていない"""
    if sys.platform == "win32":
        m = _deadline_mod()
        t = m.ctime(p.pid)
        if t is not None:
            m.stop_tree(p.pid, t)
    else:
        p.kill()


def stop_all(ps):
    # 落ちたテストが、鍵を待ち続ける push.sh を残さない（木ごと。stop_own）
    for p in ps:
        if p.poll() is None:
            stop_own(p)
            p.wait()


def live_owner():
    return subprocess.Popen([BASH, "-c", "read x"], stdin=subprocess.PIPE)


def test_three_staggered_push_in_arrival_order(repos):
    # 鍵を持つ人がいる間に c・a・b の順に着く。鍵が空いたら、着いた順に 1 人ずつ検査して push する（名前の順や先着の競争ではない）
    owner, ps = live_owner(), []
    try:
        repos.put_lock(owner.pid, age=60)
        for name in "cab":
            r = repos.clone(name)
            repos.commit(r, f"f{name}")
            ps.append(repos.start(r, "--name", f"session-{name}"))
            until(lambda: len(tickets(repos)) == len(ps), f"ticket of {name}")
            # 前は 1.5 秒眠って「札の時刻がはっきり違う」ことにしていた。札の名前はナノ秒なので、並びが着いた順かを確かめる（オーナー 2026-12-31 の 7）
            until(lambda: "?" not in ticket_names(repos), f"ticket of {name} is written")
            assert ticket_names(repos) == [f"session-{x}" for x in "cab"[: len(ps)]], (ticket_names(repos), tickets(repos))
        until(lambda: "順番を待っています" in ps[2].out.read_text(encoding="utf-8"), "b waits its turn")
        out_b = ps[2].out.read_text(encoding="utf-8")
        assert "前に 2 人" in out_b and "先頭：session-c" in out_b, out_b
        shutil.rmtree(repos.lock)  # 持ち主が返した
        outs = [repos.finish(p) for p in ps]
    finally:
        owner.communicate(b"\n")
        stop_all(ps)
    assert [rc for rc, _ in outs] == [0, 0, 0], outs
    # 検査は鍵の外で済ませて札を取り、鍵が空いたら着いた順に push する（後の人は main が進んだので検査し直す）
    assert repos.main_log()[:3] == ["fb", "fa", "fc"], repos.main_log()
    assert {"fc", "fa", "fb"} <= repos.files()
    assert tickets(repos) == [] and not repos.lock.exists()


def test_a_recheck_keeps_the_place_in_line(repos):
    """検査し直しの間も鍵の順番の場所を持つ（オーナー 2026-12-28、CI 52236600981 の test_three_staggered_push_in_arrival_order）。
    c・a・b の順に着き、c の push で main が進むので a・b とも検査し直す。a の検査は長く（4 秒）、b は短い（0.3 秒）。
    前は鍵を返す時に札も手放したので、検査し直しの早く終わった b が a を抜いた（来た順に push できない）。今は a の場所の後ろで b が待つ"""
    owner, ps = live_owner(), []
    try:
        repos.put_lock(owner.pid, age=60)
        for name, sec in [("c", "0.3"), ("a", "4"), ("b", "0.3")]:
            r = repos.clone(name)
            repos.commit(r, f"f{name}")
            ps.append(repos.start(r, "--name", f"session-{name}", CHECK_SECONDS=sec))
            until(lambda: len(tickets(repos)) == len(ps), f"ticket of {name}")
            # 前は 1.5 秒眠って「札の時刻がはっきり違う」ことにしていた。札の名前はナノ秒なので、並びが着いた順かを確かめる（オーナー 2026-12-31 の 7）
            until(lambda: "?" not in ticket_names(repos), f"ticket of {name} is written")
            assert ticket_names(repos) == [f"session-{x}" for x in "cab"[: len(ps)]], (ticket_names(repos), tickets(repos))
        shutil.rmtree(repos.lock)  # 持ち主が返した
        outs = [repos.finish(p) for p in ps]
    finally:
        owner.communicate(b"\n")
        stop_all(ps)
    assert [rc for rc, _ in outs] == [0, 0, 0], outs
    assert repos.main_log()[:3] == ["fb", "fa", "fc"], (repos.main_log(), outs)
    out_a = outs[1][1]
    assert "鍵の順番の場所は残してあります" in out_a, out_a
    assert tickets(repos) == [] and not repos.lock.exists()


def test_the_place_in_line_is_returned_when_stopped(repos):
    """検査し直しの間（鍵の順番の場所だけを持つ間）に止められても、その札は残らない（TERM で止める。終わりの処理が札を消す）。
    a の検査し直し（2 回目の検査）は門で止めておき、合図はわざと 8 秒遅らせて送る。前は検査し直しを 3 秒で終わらせていたので、合図が遅れると
    a が push まで済ませて終わり、rc=0 で落ちた（CI 52541436466、2026-12-29。Linux ではこの間が 3〜4 秒しかない。直す前の形に 20 秒の遅れを入れると
    手元の Windows でも毎回落ちることを確かめた、2026-12-30）"""
    import threading

    owner, ps = live_owner(), []
    c, a = repos.clone("c"), repos.clone("a")
    repos.commit(c, "fc")
    repos.commit(a, "fa")
    try:
        repos.put_lock(owner.pid, age=60)
        ps.append(repos.start(c, "--name", "session-c", CHECK_SECONDS="0.3"))
        until(lambda: len(tickets(repos)) == 1, "ticket of c")

        def let_go():  # a が札を取ったら持ち主が鍵を返す（c が push して main が進み、a は検査し直す）
            until(lambda: len(tickets(repos)) == 2, "ticket of a")
            shutil.rmtree(repos.lock)

        th = threading.Thread(target=let_go)
        th.start()
        out_a = repos.tmp / "a_push.out"
        repos.open("a", 1)  # 1 回目の検査はすぐ終わる。2 回目（検査し直し）は門が開かないので、止められるまで終わらない
        code = (
            f'bash tools/push.sh --name session-a >"{out_a.as_posix()}" 2>&1 & p=$!; '
            f'until grep -q "鍵の順番の場所は残してあります" "{out_a.as_posix()}" 2>/dev/null; do sleep 0.2; done; sleep 8; '
            f'ls "{repos.queue.as_posix()}" | wc -l | sed "s/^ */held=/"; kill -TERM $p; wait $p; echo "rc=$?"'
        )
        out = repos.shell(a, code, CHECK_GATE=(repos.tmp / "gate").as_posix())
        th.join()
        assert "held=1" in out and "rc=143" in out, (out, out_a.read_text(encoding="utf-8"))
        # 止めたのは検査し直しの途中（a の 2 回目の検査は始まったが終わっていない）
        assert [x for x in repos.checks() if x[1] == "a"] == [["start", "a"], ["end", "a"], ["start", "a"]], repos.checks()
        assert repos.finish(ps[0])[0] == 0
    finally:
        owner.communicate(b"\n")
        stop_all(ps)
    assert tickets(repos) == [], tickets(repos)
    assert repos.main_log()[:1] == ["fc"], repos.main_log()


def test_stopped_while_waiting_leaves_no_ticket(repos):
    a = repos.clone("a")
    repos.commit(a, "fa")
    owner = live_owner()
    try:
        repos.put_lock(owner.pid, age=60)
        q = repos.queue.as_posix()
        code = f'bash tools/push.sh & p=$!; until [ -n "$(ls {q} 2>/dev/null)" ]; do sleep 0.2; done; sleep 1; kill -TERM $p; wait $p; echo "rc=$?"'
        out = repos.shell(a, code)
        assert "rc=143" in out, out
        assert tickets(repos) == []
        # 人の鍵には触らない
        assert (repos.lock / "owner").read_text(encoding="utf-8").startswith("token=old")
    finally:
        owner.communicate(b"\n")
    assert "fa" not in repos.files()


def test_ticket_of_a_dead_process_is_removed(repos):
    # 強制終了などで残った札（持ち主の PID が死んでいる）は、後の人が消して進む。生きている人の札の後ろには並ぶ
    a = repos.clone("a")
    repos.commit(a, "fa")
    repos.queue.mkdir()
    dead = dead_pid()
    (repos.queue / f"0000000000000000001-{dead}").write_text(f"pid={dead}\nname=gone\n", encoding="utf-8", newline="\n")
    rc, out = repos.finish(repos.start(a))
    assert rc == 0 and "持ち主のいない番号札を消しました" in out, out
    assert "fa" in repos.files() and tickets(repos) == []


def test_two_worktrees_of_one_repo_push_and_realign_at_the_same_time(repos):
    # 本物と同じ形：2 つのセッションの作業フォルダが、1 つのリポジトリの作業の木。同時に push.sh を動かし、
    # 検査の間にどちらも書きかけを作り、push の後に同時に realign.sh --wip で合わせる。stash を使わないので、ぶつからない
    base = repos.clone("base")
    a, b = repos.worktree(base, "a"), repos.worktree(base, "b")
    repos.commit(a, "fa")
    repos.commit(b, "fb")
    ps = [repos.gated(r, "--name", f"session-{r.name}") for r in (a, b)]
    try:
        until(lambda: repos.started("a") == repos.started("b") == 1, "both checks started")
        for r in (a, b):
            (r / f"wip-{r.name}").write_text("writing", encoding="utf-8")
            repos.open(r.name, 1, 2)
        outs = [repos.finish(p) for p in ps]
    finally:
        stop_all(ps)
    assert [rc for rc, _ in outs] == [0, 0], outs
    assert {"fa", "fb"} <= repos.files()
    # push 用の作業フォルダは 2 つ（セッションごと）
    assert sorted(p.name.split("-")[0] for p in repos.worktrees()) == ["a", "b"]
    rs = [subprocess.Popen([BASH, "tools/realign.sh", "--wip"], cwd=r, env=repos.env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) for r in (a, b)]
    got = [(p.wait(timeout=300), p.stdout.read().decode("utf-8")) for p in rs]
    assert [rc for rc, _ in got] == [0, 0], got
    for r in (a, b):
        assert repos.git(r, "rev-list", "--count", "origin/main..HEAD").strip() == "0"
        assert (r / f"wip-{r.name}").read_text(encoding="utf-8") == "writing"
    assert repos.stashes(base) == ""


def test_push_worktree_is_made_again_while_another_worktree_is_half_made(repos):
    # ほかの作業の木が同時に作業フォルダを作っている途中（中身がまだ空の commondir）だと git worktree add が落ちる（2026-12-27 18:43）。
    # その作りかけが消えるまで作り直し、push まで進む
    a = repos.clone("a")
    repos.commit(a, "fa")
    half = a / ".git" / "worktrees" / "half"
    half.mkdir(parents=True)
    (half / "locked").write_text("initializing\n", encoding="utf-8")
    (half / "gitdir").write_text((repos.tmp / "half" / ".git").as_posix() + "\n", encoding="utf-8")
    (half / "commondir").write_text("", encoding="utf-8")
    p = repos.start(a)
    try:
        until(lambda: "1 回目" in p.out.read_text(encoding="utf-8", errors="replace"), "first retry")
        shutil.rmtree(half)
        rc, out = repos.finish(p)
    finally:
        stop_all([p])
    assert rc == 0 and "push 用の作業フォルダを作りました" in out, out
    assert "failed to read" in out and "fa" in repos.files(), out


def worktree_records(repos, repo):
    """git worktree list --porcelain の記録ごとの行（空の行で区切られた塊。HEAD の行は commit で動くので外す）"""
    out = repos.git(repo, "worktree", "list", "--porcelain").replace("\r", "")
    return ["\n".join(l for l in b.strip().splitlines() if not l.startswith("HEAD ")) for b in out.split("\n\n") if b.strip()]


def test_push_worktree_is_made_again_when_only_its_record_is_left_and_other_records_stay(repos):
    # push 用の作業フォルダを消して記録だけが残っている時、その場所だけを作り直して push まで進む。共有の git の掃除
    # （git worktree prune）はしない：同じリポジトリのほかの作業の木の記録（フォルダを消したもの・あるもの）は前と同じ
    # （SESSION_RULES 8 版 §6、Q-フィーバー-17 の答え。直す前の push.sh では、消したほかの木の記録が prune で消えて落ちた）
    a = repos.clone("a")
    repos.commit(a, "fa")
    rc, out = repos.finish(repos.start(a))
    assert rc == 0 and "作りました" in out, out
    (wt,) = repos.worktrees()
    gone, live = repos.worktree(a, "gone"), repos.worktree(a, "live")
    shutil.rmtree(gone)
    shutil.rmtree(wt)
    others = [b for b in worktree_records(repos, a) if wt.name not in b]
    assert any("gone" in b for b in others) and any("live" in b for b in others), others
    repos.commit(a, "fa2")
    rc, out = repos.finish(repos.start(a))
    assert rc == 0 and "記録だけが残っています" in out and "作りました" in out, out
    assert {"fa", "fa2"} <= repos.files()
    assert [b for b in worktree_records(repos, a) if wt.name not in b] == others
    assert wt.is_dir() and any(wt.name in b for b in worktree_records(repos, a))


def test_push_sh_runs_no_worktree_prune():
    # 共有の git の掃除をしない（SESSION_RULES 8 版 §6）：注でない行に git worktree prune がない
    lines = (ROOT / "tools" / "push.sh").read_text(encoding="utf-8").splitlines()
    assert [l for l in lines if "worktree prune" in l and not l.lstrip().startswith("#")] == []


def test_third_try_checks_while_holding_the_lock_and_always_gets_in(repos):
    # 検査の間に 2 回続けて main が進んでも、3 回目は鍵を持ったまま検査するので、後から来た push は待ち、必ず入る（オーナー 2026-12-16）
    a, b, c = repos.clone("a"), repos.clone("b"), repos.clone("c")
    repos.commit(a, "fa")
    repos.commit(c, "fc")
    started = repos.started
    ps = [repos.gated(a, "--name", "session-a")]
    try:
        for i in (1, 2):
            until(lambda: started("a") == i, f"check {i} of a")
            assert not repos.lock.exists()
            repos.commit(b, f"fb{i}")
            repos.git(b, "push", "-q", "--no-verify", "origin", "HEAD:main")
            repos.open("a", i)
        until(lambda: started("a") == 3, "check 3 of a")
        assert "name=session-a" in (repos.lock / "owner").read_text(encoding="utf-8")
        ps.append(repos.start(c, CHECK_SECONDS="0"))  # 検査は先に終わるが、鍵の前で待つ
        until(lambda: has(ps[1], "鍵の持ち主：session-a"), "c waits for the lock")
        repos.open("a", 3)
        outs = [repos.finish(p) for p in ps]
    finally:
        stop_all(ps)
    assert [rc for rc, _ in outs] == [0, 0], outs
    assert "持ったまま検査します" in outs[0][1] and "持ったまま" not in outs[1][1], outs
    assert repos.main_log()[:4] == ["fc", "fa", "fb2", "fb1"], repos.main_log()
    assert started("a") == 3
    assert not repos.lock.exists() and slots(repos) == [] and tickets(repos) == [] and slot_tickets(repos) == []


def slot_tickets(repos):
    d = repos.lock.parent / "lock.checks.queue"
    return sorted(p.name for p in d.iterdir() if not p.name.startswith(".")) if d.exists() else []  # 書きかけの札は数えない（tickets と同じ）


def hold_slot(repos, pid):
    slot = repos.lock.parent / "lock.checks" / "1"
    slot.mkdir(parents=True)
    (slot / "owner").write_text("name=other\n", encoding="utf-8", newline="\n")
    (slot / "pid").write_text(f"{pid}\n", encoding="utf-8", newline="\n")
    return slot


def test_check_slots_are_given_in_arrival_order_and_dead_tickets_are_skipped(repos):
    # 枠は 1 つで、持ち主がいる。死んだ人の札の後ろに c・a・b の順に並ぶ。c だけは見に来る間隔が長く、先着の競争なら a・b に負ける
    owner, ps = live_owner(), []
    dead = dead_pid()
    q = repos.lock.parent / "lock.checks.queue"
    q.mkdir()
    (q / f"0000000000000000001-{dead}").write_text(f"pid={dead}\nname=gone\n", encoding="utf-8", newline="\n")
    try:
        slot = hold_slot(repos, owner.pid)
        for n, name in enumerate("cab"):
            r = repos.clone(name)
            repos.commit(r, f"f{name}")
            ps.append(repos.start(r, "--name", f"session-{name}", CHECK_SECONDS="1", MJ_PUSH_MAX_CHECKS="1", MJ_PUSH_POLL="6" if name == "c" else "1"))
            # 死んだ人の札は最初に見た人（c）が消す
            until(lambda: len([t for t in slot_tickets(repos) if not t.startswith("0")]) == n + 1, f"slot ticket of {name}")
        until(lambda: "検査の枠の順番を待っています" in ps[2].out.read_text(encoding="utf-8"), "b waits its turn")
        assert "先頭：session-c" in ps[2].out.read_text(encoding="utf-8")
        assert len(slot_tickets(repos)) == 3 and repos.checks() == []
        # 待つ間に main が進む。検査の前に取り込み直すので、古い main の上の検査をしない
        d = repos.clone("d")
        repos.commit(d, "fd")
        repos.git(d, "push", "-q", "--no-verify", "origin", "HEAD:main")
        shutil.rmtree(slot)  # 持ち主が返した
        outs = [repos.finish(p) for p in ps]
    finally:
        owner.communicate(b"\n")
        stop_all(ps)
    assert [rc for rc, _ in outs] == [0, 0, 0], outs
    starts = [x[1] for x in repos.checks() if x[0] == "start"]
    assert starts[:3] == ["c", "a", "b"], starts
    assert "持ち主のいない番号札を消しました" in outs[0][1] and "検査の前に取り込み直します" in outs[0][1], outs[0]
    assert "検査の間に main が進みました" not in outs[0][1], outs[0]
    assert max_overlap(repos.checks()) == 1
    assert {"fa", "fb", "fc", "fd"} <= repos.files() and slots(repos) == [] and slot_tickets(repos) == []


def test_stopped_while_waiting_for_a_slot_leaves_no_ticket(repos):
    a = repos.clone("a")
    repos.commit(a, "fa")
    owner = live_owner()
    try:
        slot = hold_slot(repos, owner.pid)
        q = f"{repos.lock.as_posix()}.checks.queue"
        code = f'bash tools/push.sh & p=$!; until [ -n "$(ls {q} 2>/dev/null)" ]; do sleep 0.2; done; sleep 1; kill -TERM $p; wait $p; echo "rc=$?"'
        out = repos.shell(a, code, MJ_PUSH_MAX_CHECKS="1")
        assert "rc=143" in out, out
        # 自分の札は残さず、人の枠には触らない
        assert slot_tickets(repos) == [] and (slot / "pid").read_text().strip() == str(owner.pid)
    finally:
        owner.communicate(b"\n")
    assert repos.checks() == [] and "fa" not in repos.files()


def test_push_ends_normally_when_the_script_is_rewritten_while_it_runs(repos):
    """検査の間に作業フォルダの push.sh を書き替えても（案 B で許している）、push した後の終わり方が変わらない。
    bash は最後まで読まずに動き始めるので、`main "$@"` の後に行があると、書き替えた後のファイルのずれた位置を読む
    （2026-12-16、push は済んだのに構文エラーで終了コード 2 になった）"""
    a = repos.clone("a")
    repos.commit(a, "a1.txt")
    script = a / "tools" / "push.sh"
    p = repos.gated(a, "a1.txt")
    until(lambda: repos.checks(), "the check to start")
    text = script.read_text(encoding="utf-8")
    # 同じファイルを書き替える（前に足して、元の `main "$@"` の直後の位置に壊れた行が来るようにする）
    head, tail = text.split('\nmain "$@"', 1)
    with open(script, "r+", encoding="utf-8", newline="\n") as f:
        f.write(head + "\n" + ")) broken\n" * 400 + 'main "$@"' + tail)
    repos.open("a", 1)
    rc, out = repos.finish(p)
    assert "syntax error" not in out and "broken" not in out, out
    assert rc == 0, out
    assert "a1.txt" in repos.files()


def has(p, text):
    return text in p.out.read_text(encoding="utf-8")


def test_second_check_needs_memory_for_two(repos):
    """1 本目は空き 19 GB（8 ＋ 11）、2 本目は 30 GB（8 ＋ 11 × 2）以上で始める。2 本目は枠を持たずに待つ（オーナー 2026-12-16）"""
    owner = live_owner()
    a, p = repos.clone("a"), None
    repos.commit(a, "fa")
    try:
        slot = hold_slot(repos, owner.pid)
        repos.free.write_text(str(30 * 1024 - 1), encoding="utf-8")
        p = repos.start(a)
        until(lambda: has(p, "検査 2 つ目に要る 30 GB"), "waits for memory for two")
        assert repos.checks() == [] and slots(repos) == ["1"]
        repos.free.write_text(str(30 * 1024), encoding="utf-8")
        rc, out = repos.finish(p)
        assert rc == 0 and slots(repos) == ["1"], out
        # 枠が空けば、19 GB でよい
        shutil.rmtree(slot)
        repos.git(a, "fetch", "-q")
        repos.commit(a, "fa2")
        repos.free.write_text(str(19 * 1024 - 1), encoding="utf-8")
        p = repos.start(a)
        until(lambda: has(p, "検査 1 つ目に要る 19 GB"), "waits for memory for one")
        repos.free.write_text(str(19 * 1024), encoding="utf-8")
        rc, out = repos.finish(p)
    finally:
        owner.communicate(b"\n")
        stop_all([p] if p else [])
    assert rc == 0 and {"fa", "fa2"} <= repos.files(), out


def test_check_stops_when_memory_runs_low_and_starts_again(repos):
    """検査の間に空きが 9.5 GB を割ったら、検査を止めて枠を返し、空いたらやり直して push する"""
    a = repos.clone("a")
    repos.commit(a, "fa")
    p = repos.gated(a)
    try:
        until(lambda: repos.checks() == [["start", "a"]], "the check starts")
        repos.free.write_text("9727", encoding="utf-8")
        until(lambda: has(p, "検査を止めました（1 回目）") and has(p, "検査 1 つ目に要る 19 GB"), "stops and waits")
        assert slots(repos) == [] and not repos.lock.exists()
        repos.open("a", 1, 2)
        time.sleep(3)  # 門を開けても、止めた検査は最後まで行かない
        assert repos.checks() == [["start", "a"]]
        repos.free.write_text("20000", encoding="utf-8")
        rc, out = repos.finish(p)
    finally:
        stop_all([p])
    assert rc == 0 and "fa" in repos.files(), out
    assert repos.checks() == [["start", "a"], ["start", "a"], ["end", "a"]]
    assert slots(repos) == [] and slot_tickets(repos) == [] and not repos.lock.exists()


def test_the_newer_of_two_checks_stops_first(repos):
    """2 つ同時に検査している間に空きが減ったら、後から始めた方だけが止まる。先の検査は、空きが戻れば最後まで行く"""
    a, b = repos.clone("a"), repos.clone("b")
    repos.commit(a, "fa")
    repos.commit(b, "fb")
    trace = repos.tmp / "watch-a.log"
    ps = [repos.gated(a, MJ_PUSH_MEM_GRACE="600", MJ_PUSH_WATCH_TRACE=trace.as_posix())]
    try:
        until(lambda: ["start", "a"] in repos.checks(), "a starts")
        ps.append(repos.gated(b, MJ_PUSH_MEM_GRACE="600"))
        until(lambda: ["start", "b"] in repos.checks(), "b starts")
        repos.free.write_text("9000", encoding="utf-8")
        until(lambda: has(ps[1], "検査を止めました（1 回目）"), "b stops")
        # b が枠を返した後も、空きが戻るまで a は待つ（2026-12-18、混んだ PC で両方が止まった）。前は 5 秒眠るだけで、混むと a の見張りが
        # 低い空きを一度も見ないまま戻すことがあった（確かめたいことが起きない）。b が止まった後に a の見張りが 2 回は低い空きを見るまで待つ
        n = len(watch_lines(trace, 9000))
        until(lambda: len(watch_lines(trace, 9000)) >= n + 2, "a sees the low memory twice after b stopped")
        repos.free.write_text("100000", encoding="utf-8")
        repos.open("a", 1)
        repos.open("b", 2, 3)
        outs = [repos.finish(p) for p in ps]
    finally:
        stop_all(ps)
    assert [rc for rc, _ in outs] == [0, 0], outs
    assert "検査を止めました" not in outs[0][1], outs[0]
    assert {"fa", "fb"} <= repos.files() and slots(repos) == []


def test_the_older_check_waits_even_if_it_first_sees_low_memory_after_the_newer_one_stopped(repos):
    """先の検査の見張りが遅く、空きの減りを初めて見た時に後の検査がもう止まって枠を返していても、先の検査は止まらない
    （CI 50976206568、2026-12-22 13:55 JST の 1 回目で両方が止まった。先の見張りを 4 秒にして必ずその順にする）"""
    a, b = repos.clone("a"), repos.clone("b")
    repos.commit(a, "fa")
    repos.commit(b, "fb")
    trace = repos.tmp / "watch-a.log"
    ps = [repos.gated(a, MJ_PUSH_MEM_GRACE="600", MJ_PUSH_CHECK_POLL="4", MJ_PUSH_WATCH_TRACE=trace.as_posix())]
    try:
        until(lambda: ["start", "a"] in repos.checks(), "a starts")
        ps.append(repos.gated(b, MJ_PUSH_MEM_GRACE="600"))
        until(lambda: ["start", "b"] in repos.checks(), "b starts")
        # 空きが減る前に、a の見張りが b の枠を一度は見る（前は 5 秒眠るだけ。オーナー 2026-12-31 の 7：見張りの記録の行で待つ）
        until(lambda: any(not x.endswith("seen=") for x in watch_lines(trace, 100000)), "a sees b's slot")
        repos.free.write_text("9000", encoding="utf-8")
        until(lambda: has(ps[1], "検査を止めました（1 回目）"), "b stops")
        # b が枠を返した後に、a の見張りが 2 回は減りを見る（前は 9 秒眠るだけ）
        n = len(watch_lines(trace, 9000))
        until(lambda: len(watch_lines(trace, 9000)) >= n + 2, "a sees the low memory twice after b stopped")
        assert not has(ps[0], "検査を止めました"), ps[0].out.read_text(encoding="utf-8")
        repos.free.write_text("100000", encoding="utf-8")
        # a の見張りは 4 秒ごとなので、検査の終わりに気づくのも遅れ、先に b が push することがある。そのときの取り込み直しの 2 回目も開けておく
        repos.open("a", 1, 2)
        repos.open("b", 2, 3)
        outs = [repos.finish(p) for p in ps]
    finally:
        stop_all(ps)
    assert [rc for rc, _ in outs] == [0, 0], outs
    assert "検査を止めました" not in outs[0][1], outs[0]
    assert {"fa", "fb"} <= repos.files() and slots(repos) == []

def test_low_memory_while_holding_the_lock_returns_the_lock(repos):
    """鍵を持ったままの 3 回目でも、空きが 8 GB を割ったら鍵も返して待つ（ほかの push を止めない）"""
    a, b = repos.clone("a"), repos.clone("b")
    repos.commit(a, "fa")
    started = lambda: repos.started("a")
    p = repos.gated(a)
    try:
        for i in (1, 2):
            until(lambda: started() == i, f"check {i}")
            repos.commit(b, f"fb{i}")
            repos.git(b, "push", "-q", "--no-verify", "origin", "HEAD:main")
            repos.open("a", i)
        until(lambda: started() == 3 and repos.lock.exists(), "check 3 with the lock")
        repos.free.write_text("5000", encoding="utf-8")
        until(lambda: has(p, "検査を止めました（1 回目）"), "stops")
        repos.free.write_text("100000", encoding="utf-8")
        repos.open("a", 4)
        rc, out = repos.finish(p)
    finally:
        stop_all([p])
    assert rc == 0 and "fa" in repos.files(), out
    assert out.count("持ったまま検査します") == 2 and out.count("鍵を返しました") == 4, out
    assert not repos.lock.exists() and slots(repos) == []


# Windows の優先度の組の、低い順（Idle・BelowNormal・Normal・AboveNormal・High・Realtime）
WIN_PRIORITY_ORDER = [0x40, 0x4000, 0x20, 0x8000, 0x80, 0x100]


def lower_priority(x, y):
    if sys.platform == "win32":
        return min(x, y, key=WIN_PRIORITY_ORDER.index)
    return max(x, y)  # nice は大きいほど低い


def test_the_check_and_its_children_run_at_a_lower_priority(repos):
    """検査と、検査が起動した子は BelowNormal（Linux は nice 10）。もう下がっている所から push.sh を起動しても、それより下げない。
    期待する値は、push.sh を起動した所の優先度と BelowNormal の低い方（テストを Idle の中で回しても通る。2026-12-23、学習のセッションが Idle で回して落ちた）"""
    script = repos.tmp / "priority.py"
    script.write_text(PRIORITY, encoding="utf-8")
    start = repos.tmp / "start"
    env = {"CHECK_PRIORITY": script.as_posix(), "CHECK_PYTHON": Path(sys.executable).as_posix(), "START_LOG": start.as_posix()}
    # push.sh を起動する所の優先度を、起動の直前に同じ道具で測る（子は起こさない）
    measure = 'CHECK_LOG="$START_LOG" "$CHECK_PYTHON" -I "$CHECK_PRIORITY" child && bash tools/push.sh'
    a = repos.clone("a")
    for i, code in enumerate((measure, f"nice -n $((10 - $(nice))) bash -c '{measure}'")):
        repos.commit(a, f"f{i}")
        out = repos.shell(a, f'{code}; echo "rc=$?"', **env)
        assert "rc=0" in out, out
    below = 0x4000 if sys.platform == "win32" else 10
    starts = [int(v) for v in Path(f"{start}.priority").read_text().split()]
    assert len(starts) == 2, starts
    got = [int(v) for v in Path(f"{repos.check_log}.priority").read_text().split()]
    assert got == [lower_priority(below, starts[0])] * 2 + [lower_priority(below, starts[1])] * 2, (got, starts)


def test_each_check_leaves_its_own_logs_and_only_old_ones_of_push_sh_are_removed(repos):
    """落ちた回の記録が、次の回の後も残る。古い記録を消すとき、push.sh の印のないフォルダ・名前の形の違うものには触らない"""
    a = repos.clone("a")
    repos.commit(a, "fa")
    rc, out = repos.finish(repos.start(a, "--name", "session-a", CHECK_FAIL="broken"))
    assert rc != 0
    (root,) = repos.wt_root.glob("a-*.logs")
    (bad,) = root.iterdir()
    assert bad.name in out  # 落ちたときの知らせに、記録の場所が出る
    assert (bad / "pytest-2.log").read_text().strip() == "detail broken"
    until(lambda: "said by a" in (bad / "check.log").read_text(), "check.log")  # 止まった時の打ち切りだけ（前は 20 秒）
    mark = (bad / "mj-push-log").read_text(encoding="utf-8")
    assert "name=session-a" in mark and "rc=1" in mark
    # 印のないフォルダと、形の違う名前（どちらも一番古い）
    foreign, other = root / "20200101-000000-abc1234-1", root / "notes"
    foreign.mkdir()
    other.mkdir()
    (other / "mj-push-log").touch()
    for i in range(3):
        time.sleep(1.1)  # 名前の時刻（秒）で並ぶ
        repos.commit(a, f"f{i}")
        rc, out = repos.finish(repos.start(a, MJ_PUSH_KEEP_LOGS="3"))
        assert rc == 0, out
        assert bad.exists() == (i < 2)
    assert foreign.exists() and other.exists()
    assert len(list(root.iterdir())) == 3 + 2


# ---- 検査の間の負荷の記録（案 D、オーナー 2026-12-26。DEV_SETUP §6.1）
LOAD_LINE = re.compile(r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d cpu=(\d+%|\?) free=\d*MB commit=(\d+|\?)MB npool=(\d+|\?)MB top=.*")


def win_procs():
    """Windows の PID → 起動した時刻（Win32_Process の CreationDate の UTC の Ticks。kill_tree_win の start= と同じ値）"""
    out = subprocess.run(["powershell.exe", "-NoProfile", "-Command",
                          "Get-CimInstance Win32_Process | % { '' + $_.ProcessId + ' ' + $_.CreationDate.ToUniversalTime().Ticks }"],
                         capture_output=True, text=True, timeout=60).stdout.split()
    return {int(a): int(b) for a, b in zip(out[::2], out[1::2]) if b.isdigit()}


def same_alive(pid, start):
    """その PID・その起動した時刻のプロセスがまだ一覧にあるか。番号だけでは見ない（止めた後に番号がほかのプロセスに使い回される）"""
    return win_procs().get(pid) == start


def pid_alive(pid):
    if sys.platform == "win32":
        # バイトのまま読む：いない PID の時の tasklist の知らせは日本語（コードページ 932）で、-X utf8 の text=True で読むと、
        # 読む糸の UnicodeDecodeError で stdout が None になり、TypeError で落ちた（2027-01-02 00:40、手元の全部の回で 2 本）
        out = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"], capture_output=True).stdout
        return f'"{pid}"'.encode("ascii") in out
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


@pytest.mark.skipif(sys.platform != "win32", reason="Windows の PowerShell の記録")
@pytest.mark.parametrize("stopped", [False, True])
def test_a_slow_recorder_does_not_hold_the_check(repos, stopped):
    """記録の PowerShell の起動が遅れて load.id がまだない時（混んだ PC の Idle）も、検査の終わり・メモリで止める時に待ち続けず、
    記録のプロセスも木ごと止まる（2026-12-27、対戦の o53 で test_low_memory_while_holding_the_lock_returns_the_lock が 180 秒を越えた。
    直す前の形では、このテストも落ちる）"""
    a = repos.clone("a")
    repos.commit(a, "fa")
    env = dict(MJ_PUSH_LOAD_ID_DELAY="30", MJ_PUSH_LOAD_POLL="0.3")
    if stopped:
        # 1 回目の検査を門で止めたまま空きを減らして止め、戻して 2 回目を通す（前は 6 秒眠る検査で、混むと減らす前に終わることがありえた）
        p = repos.gated(a, **env)
        try:
            until(lambda: repos.started("a") >= 1, "check 1")
            repos.free.write_text("5000", encoding="utf-8")
            until(lambda: has(p, "検査を止めました（1 回目）"), "stops")
            repos.free.write_text("100000", encoding="utf-8")
            repos.open("a", 2)
            rc, out = repos.finish(p)
        finally:
            stop_all([p])
    else:
        # 検査が始まったら終わらせる（load.id を書く前の 30 秒の遅れの中で、記録を止める）
        rc, out = repos.check_while(a, lambda: repos.started("a") >= 1, "check 1", **env)
    assert rc == 0 and "fa" in repos.files(), out
    # 前は「全体が 120 秒より短い」も見ていた（load.id を待たずに止めたことの代わり）。混むと長さは延びるので、止めた形（by=child）だけを見る
    logs = repos.load_logs(a)
    assert len(logs) == (2 if stopped else 1), logs
    marks = [(x.parent / "mj-push-log").read_text(encoding="utf-8") for x in logs]
    got = [re.search(r"^load_stopped=(\d+)( by=child)?$", m, re.M) for m in marks]
    assert all(got), marks
    # load.id を書く前（30 秒の遅れの中）に止めたので、子の Windows の PID で止めた。止めたプロセスはいなくなる
    assert all(g.group(2) for g in got), marks
    # 前は止めた直後に PID の番号だけを 1 回見ていた（2027-01-01 19:25、配信の手元で load_stopped=35224 が生きていると見えて落ちた）。
    # 番号は使い回され、混んだ PC では一覧から消えるのも遅れる（test_tree_stop_on_a_real_windows_tree と同じ）。止めた PID と起動した時刻の組
    # （kill_tree_win の killed= と start=）が一覧からいなくなるまで待つ。打ち切りの 300 秒は揺れを隠すためのものではなく、「消えるまで待つ」の
    # 上限（止め損ねた時に終わらないテストにしないため。オーナー 2027-01-01 23:15）
    stops = [re.search(rf"^tree_stop load killed={g.group(1)} start=(\d+)$", m, re.M) for g, m in zip(got, marks)]
    assert all(stops), marks
    pairs = [(int(g.group(1)), int(s.group(1))) for g, s in zip(got, stops)]
    until(lambda: not [p for p in pairs if same_alive(*p)], f"the recorder is gone: {pairs} {marks}", seconds=300)
    sizes = [x.stat().st_size if x.exists() else 0 for x in logs]
    time.sleep(2)
    assert sizes == [x.stat().st_size if x.exists() else 0 for x in logs]




@pytest.mark.skipif(sys.platform != "win32", reason="Windows の tasklist")
def test_pid_alive_says_no_for_a_gone_pid_in_any_code_page():
    """いなくなったプロセスの PID：tasklist は日本語の知らせを出す。前の pid_alive（text=True）は -X utf8 で読めずに TypeError で落ちた"""
    q = subprocess.Popen([sys.executable, "-c", "pass"])
    q.wait(60)
    until(lambda: not pid_alive(q.pid), f"{q.pid} is gone", seconds=60)

@pytest.mark.skipif(sys.platform != "win32", reason="Windows の PID と起動した時刻")
def test_a_reused_pid_is_not_taken_for_the_stopped_recorder():
    """止めた記録の PID の番号が、ほかのプロセスに使い回された形：番号だけで見る形（pid_alive、前の test_a_slow_recorder_does_not_hold_the_check）は
    「止めた記録がまだ生きている」と取り違える。PID と起動した時刻の組で見る形（same_alive）は取り違えない（2027-01-01 19:25 の配信の落ち。
    元が使い回しか、消えるのが遅れたのかは、落ちた時の記録が残っていなくて分からない［推測］。どちらでも、組で見て、いなくなるまで待つ）"""
    q = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(300)"])
    try:
        now = win_procs()
        assert q.pid in now
        start = now[q.pid]
        # 止めた記録 = 同じ番号で、q より前に起動していたプロセス（もういない）
        stopped = (q.pid, start - 10)
        assert pid_alive(stopped[0])  # 前の見方：番号が一覧にあるので「まだ生きている」と取り違える
        assert not same_alive(*stopped)  # 組で見ると、止めた記録はもういない
        assert same_alive(q.pid, start)  # 生きている q 自身は、組で見ても生きている
    finally:
        q.kill()
        q.wait(30)

def check_sh_env_block():
    """tools/check.sh の「git の環境変数を外す」の所"""
    s = (ROOT / "tools/check.sh").read_text(encoding="utf-8")
    m = re.search(r"^# ---- git の環境変数を外す（ここから.*?^# ---- git の環境変数を外す（ここまで）$", s, re.S | re.M)
    assert m, "the block is missing in check.sh"
    return m.group(0)


def tree_state(git_dir: Path, worktree_git_dir: Path):
    """使い捨てのリポジトリの config・ブランチ（refs/heads・refs/tags と packed-refs）・worktree の index と HEAD のバイト。
    refs/remotes は push そのものが書くので見ない"""
    files = [git_dir / "config", git_dir / "packed-refs", worktree_git_dir / "index", worktree_git_dir / "HEAD"]
    files += sorted((git_dir / "refs" / "heads").rglob("*")) + sorted((git_dir / "refs" / "tags").rglob("*"))
    return {str(p): p.read_bytes() for p in files if p.is_file()}


@pytest.mark.parametrize("cleared", [True, False])
def test_the_check_in_a_pre_push_hook_does_not_touch_the_repository(tmp_path, cleared):
    """pre-push フックの中の検査で、仮のフォルダに git init・commit をするテスト（配信の wasm.test.ts の形）が、
    リポジトリ（ここでは使い捨て：本物のリポジトリとは別）の config・ブランチ・index に触らない（check.sh の始めで git の環境変数を外す）。
    外さない形（cleared=False）では、触ることも確かめる（2026-12-26 20:22 に、共有の .git/config が core.bare = true になった形）"""
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=str(tmp_path / "gitconfig"), GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.invalid")

    def git(cwd, *a):
        return subprocess.run(["git", *a], cwd=cwd, env=env, capture_output=True, text=True, check=True).stdout.strip()

    main, remote, scratch = tmp_path / "main", tmp_path / "remote.git", tmp_path / "scratch"
    scratch.mkdir()
    git(tmp_path, "init", "-q", "--bare", "-b", "main", str(remote))
    git(tmp_path, "init", "-q", "-b", "main", str(main))
    (main / "a.txt").write_text("a\n", encoding="utf-8")
    git(main, "add", "a.txt")
    git(main, "commit", "-q", "-m", "a")
    git(main, "remote", "add", "origin", remote.as_posix())
    wt = tmp_path / "wt"
    git(main, "worktree", "add", "-q", "-b", "side", str(wt))
    (wt / "b.txt").write_text("b\n", encoding="utf-8")
    git(wt, "add", "b.txt")
    git(wt, "commit", "-q", "-m", "b")
    hooks = tmp_path / "hooks"
    hooks.mkdir()
    # 検査の形：check.sh と同じく作業の木の一番上から、外す所を回し、仮のフォルダで git init・add・commit
    body = (check_sh_env_block() if cleared else "") + f'\ncd "{scratch.as_posix()}" && git init -q -b main h && cd h && echo x > f && git add f && git commit -q -m v1\n'
    (hooks / "pre-push").write_text("#!/usr/bin/env bash\nset -euo pipefail\n" + body, encoding="utf-8", newline="\n")
    # Linux の git は、実行の権限のないフックを飛ばす（Windows は見ない。CI 52036526194 の mjrl 1 で、フックが動かず落ちた）
    (hooks / "pre-push").chmod(0o755)
    git(main, "config", "core.hooksPath", hooks.as_posix())
    git_dir, wt_git_dir = main / ".git", main / ".git" / "worktrees" / "wt"
    before = tree_state(git_dir, wt_git_dir)
    r = subprocess.run(["git", "push", "-q", "origin", "side:refs/heads/side"], cwd=wt, env=env, capture_output=True, text=True)
    after = tree_state(git_dir, wt_git_dir)
    # フックが本当に動いたこと（仮のフォルダに commit ができた。動かなければ、この確かめは何も見ていない）
    assert (scratch / "h" / "f").exists(), (r.returncode, r.stderr)
    if cleared:
        assert r.returncode == 0, r.stderr
        assert after == before, [k for k in set(before) | set(after) if before.get(k) != after.get(k)]
        assert git(scratch / "h", "log", "--format=%s") == "v1"
        assert git(main, "rev-parse", "--is-bare-repository") == "false"
    else:
        # 外さないと、リポジトリの config・ブランチ・index が書き替わる（直す前の形で落ちることの確かめ）
        changed = sorted(Path(k).relative_to(main).as_posix() for k in set(before) | set(after) if before.get(k) != after.get(k))
        print("changed without clearing:", changed)
        assert changed


def with_arg(text):
    """コマンドの行に text のあるプロセスの PID（自分の問い合わせは除く）"""
    if sys.platform == "win32":
        code = f"Get-CimInstance Win32_Process | Where-Object {{ $_.CommandLine -like '*{text}*' -and $_.ProcessId -ne $PID }} | ForEach-Object {{ $_.ProcessId }}"
        out = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", code], capture_output=True, text=True).stdout
    else:
        out = subprocess.run(["pgrep", "-f", text], capture_output=True, text=True).stdout
    return [int(x) for x in out.split()]


def test_load_lines_are_written_during_the_check(repos):
    a = repos.clone("a")
    repos.commit(a, "fa")
    rc, out = repos.check_while(a, lambda: len(repos.load_lines(a)) >= 2, "two load lines")
    assert rc == 0 and "fa" in repos.files(), out
    (log,) = repos.load_logs(a)
    lines = log.read_text(encoding="utf-8").splitlines()
    assert len(lines) >= 2, lines
    for line in lines:
        assert re.fullmatch(r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d cpu=42% free=100000MB commit=50000MB npool=835MB top=x\(1,5%,Normal\)", line), line
    mark = (log.parent / "mj-push-log").read_text(encoding="utf-8")
    assert re.search(r"^load_pid=\d+ (load_id=load\.id|load_start=\d+)$", mark, re.M), mark
    if sys.platform == "win32":
        assert re.search(r"^load_stopped=\d+$", mark, re.M), mark


def test_npool_is_written_and_is_a_question_mark_when_it_cannot_be_read(repos):
    """nonpaged pool の欄（オーナー 2026-12-28）：commit の後ろに MB で書く。読めなければ ?（検査は止めない）"""
    a = repos.clone("a")
    repos.commit(a, "fa")
    repos.npool_mb.write_text("25600", encoding="utf-8")
    rc, out = repos.check_while(a, lambda: repos.load_lines(a), "a load line")
    assert rc == 0, out
    (log,) = repos.load_logs(a)
    lines = log.read_text(encoding="utf-8").splitlines()
    assert lines and all(LOAD_LINE.fullmatch(x) and " commit=50000MB npool=25600MB top=" in x for x in lines), lines
    b = repos.clone("b")
    repos.commit(b, "fb")
    rc, out = repos.check_while(b, lambda: repos.load_lines(b), "a load line", MJ_PUSH_NPOOL_MB_FILE=(repos.tmp / "no_such_file").as_posix())
    assert rc == 0 and "fb" in repos.files(), out
    (log,) = repos.load_logs(b)
    lines = log.read_text(encoding="utf-8").splitlines()
    assert lines and all(LOAD_LINE.fullmatch(x) and " npool=?MB " in x for x in lines), lines


def test_the_check_goes_on_when_the_load_cannot_be_read(repos):
    a = repos.clone("a")
    repos.commit(a, "fa")
    bad = repos.script("bad_sample.sh", "echo broken; exit 1")
    rc, out = repos.check_while(a, lambda: repos.load_lines(a), "a load line", MJ_PUSH_LOAD_SAMPLE=bad.as_posix())
    assert rc == 0 and "fa" in repos.files(), out
    (log,) = repos.load_logs(a)
    lines = log.read_text(encoding="utf-8").splitlines()
    assert lines and all(LOAD_LINE.fullmatch(x) and "cpu=?" in x and "取れませんでした（broken）" in x for x in lines), lines


@pytest.mark.parametrize("fail", [False, True])
def test_the_load_recorder_does_not_outlive_the_check(repos, fail):
    """記録の 1 回分が返ってこない（PowerShell が固まったなど）ときも、検査の終わり（落ちた時を含む）に木ごと止まり、残らない。
    固まる 1 回分は、印の付いた sleep に exec する（bash を間に残さない。印で、その sleep が残っていないかまで見る）"""
    a = repos.clone("a")
    repos.commit(a, "fa")
    pids = repos.tmp / "sampler.pid"
    mark = f"600.{os.getpid()}{int(time.time() * 1000) % 100000:05d}"
    hang = repos.script(
        "hang_sample.sh", f'read -r w </proc/$$/winpid 2>/dev/null || w=$$; echo "$w" >>"{pids.as_posix()}"; exec sleep {mark}'
    )
    # 固まる 1 回分が起動して PID を書いてから、検査を終わらせる（前は 2 秒眠るだけで、混むと起動の前に検査が終わった）
    rc, out = repos.check_while(a, lambda: pids.exists() and pids.read_text().split(), "the sampler starts",
                                MJ_PUSH_LOAD_SAMPLE=hang.as_posix(), **({"CHECK_FAIL": "1"} if fail else {}))
    assert (rc != 0) == fail, out
    got = [int(x) for x in pids.read_text().split()]
    assert got, "the sampler never started"
    until(lambda: not any(pid_alive(p) for p in got) and not with_arg(mark), f"sampler left: {got} {with_arg(mark)}")  # 止まった時の打ち切りだけ（前は 20 秒）
    if fail:
        assert "検査の間の負荷：記録がありません" in out, out


def test_a_failed_check_reports_the_load(repos):
    a = repos.clone("a")
    repos.commit(a, "fa")
    rc, out = repos.check_while(a, lambda: len(repos.load_lines(a)) >= 3, "three load lines", CHECK_FAIL="1")
    assert rc == 1, out
    assert "検査の間の負荷（" in out and "終わりの前の 3 回：" in out and "CPU が一番高かった回：" in out, out
    assert re.search(r"^    \d{4}-\d\d-\d\d \d\d:\d\d:\d\d cpu=42% free=100000MB commit=50000MB npool=835MB top=x\(1,5%,Normal\)$", out, re.M), out
    _last_line_is_the_end(out, 1)


def test_the_real_sampler_writes_a_line(repos):
    """置き換えない本物（Windows は PowerShell、Linux は /proc/stat と ps）。数字が取れても取れなくても、形のとおりの行が書かれる"""
    a = repos.clone("a")
    repos.commit(a, "fa")
    rc, out = repos.check_while(a, lambda: repos.load_lines(a), "a real load line",
                                MJ_PUSH_LOAD_SAMPLE="", MJ_PUSH_LOAD_POLL="1", MJ_PUSH_COMMIT_MB_FILE="", MJ_PUSH_NPOOL_MB_FILE="")
    assert rc == 0, out
    (log,) = repos.load_logs(a)
    lines = log.read_text(encoding="utf-8").splitlines()
    assert lines and all(LOAD_LINE.fullmatch(x) for x in lines), lines
    # 上から 5 つは「名前(PID,%,優先度,作業フォルダの名前)」。優先度・名前が読めなければ ?。空の欄はない（2026-12-26 に空の優先度が出た）
    # その後に、作業セット（Linux は RSS）の大きい順に 5 つ「mem=名前(PID,GB,作業フォルダの名前)」と、本物の OS のコミット済み（オーナー 2026-12-27）
    got = 0
    for x in lines:
        assert re.search(r" commit=\d+MB ", x), x  # 本物の OS からは数が取れる
        # nonpaged pool は Windows では数が取れる。Linux には同じものがないので ?（オーナー 2026-12-28）
        assert re.search(r" npool=\d+MB " if sys.platform == "win32" else r" npool=\?MB ", x), x
        top = x.split(" top=", 1)[1]
        if top.startswith("?"):
            continue
        top, mem = top.split(" mem=", 1)
        assert TOP_LINE.fullmatch(top), x
        assert mem == "?" or MEM_LINE.fullmatch(mem), x
        got += mem != "?"
    assert got, lines


ENTRY = r".+?\(\d+,\d+%,[^,()]*[^,() ][^,()]*,[^,()\s]+\)"
TOP_LINE = re.compile(rf"(?:{ENTRY}(?: {ENTRY})*)?")
MEM_ENTRY = r".+?\(\d+,\d+\.\d\dGB,[^,()\s]+\)"
MEM_LINE = re.compile(rf"{MEM_ENTRY}(?: {MEM_ENTRY}){{0,4}}")


def load_funcs():
    """push.sh の PowerShell の関数の塊（PS_LOAD_FUNCS）"""
    m = re.search(r"^PS_LOAD_FUNCS='\n(.*?)\n'\n", (ROOT / "tools/push.sh").read_text(encoding="utf-8"), re.S | re.M)
    assert m, "PS_LOAD_FUNCS not found"
    return m.group(1)


def run_ps(tmp, body):
    p = tmp / "funcs.ps1"
    p.write_text(load_funcs() + "\n" + body + "\n", encoding="utf-8-sig")
    r = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(p)], capture_output=True, text=True, encoding="utf-8")
    assert r.returncode == 0, r.stderr
    return r.stdout.strip()


def fake_work(tmp):
    wf = tmp / "wf-load-name"
    (wf / ".git").mkdir(parents=True)
    (wf / "sub").mkdir()
    return wf


def stop_tree(p):
    """自分が起動した Popen だけを、木ごと止める（stop_own）"""
    if p.poll() is None:
        stop_own(p)
    p.wait(30)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows の PowerShell の記録")
def test_memory_top_and_commit_are_written_or_a_question_mark(tmp_path):
    """メモリの上から 5 つ（作業セット）とコミット済み（オーナー 2026-12-27）。読めない時は ?（検査は止めない）"""
    wf = fake_work(tmp_path)
    # 作業フォルダの道を引数に持ち、200 MB ほど抱えるプロセス。上から 5 つに入らなくてもよいが、入ったら名前が付く
    big = subprocess.Popen([sys.executable, "-c", "import time; b = bytearray(200 << 20); time.sleep(120)", str(wf / "sub" / "x.txt")])
    try:
        time.sleep(2)
        out = run_ps(tmp_path, '"[" + (MemTop) + "][" + (Commit) + "]"')
        mem, commit = re.fullmatch(r"\[(.*)\]\[(.*)\]", out).groups()
        assert MEM_LINE.fullmatch(mem) and len(mem.split(") ")) == 5, out
        sizes = [float(x) for x in re.findall(r",(\d+\.\d\d)GB,", mem)]
        assert sizes == sorted(sizes, reverse=True) and sizes[0] > 0, out
        assert re.fullmatch(r"\d+", commit) and int(commit) > 0, out
        # 読めない時：Get-Process・Get-CimInstance が投げる形（関数は同じ名前のコマンドより先に呼ばれる）
        out = run_ps(tmp_path, 'function Get-Process { throw "x" }; function Get-CimInstance { throw "x" }; "[" + (MemTop) + "][" + (Commit) + "]"')
        assert out == "[?][?]", out
    finally:
        stop_tree(big)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows の PowerShell の記録")
def test_a_blank_priority_is_written_as_a_question_mark(tmp_path):
    """優先度が空・読めない時は ?（空の欄を残さない）"""
    out = run_ps(tmp_path, '"[{0}][{1}][{2}][{3}]" -f (Prio ([pscustomobject]@{ PriorityClass = $null })), (Prio ([pscustomobject]@{ PriorityClass = "" })), (Prio ([pscustomobject]@{ PriorityClass = " " })), (Prio ([pscustomobject]@{ PriorityClass = "Idle" }))')
    assert out == "[?][?][?][Idle]"


@pytest.mark.skipif(sys.platform != "win32", reason="Windows の PowerShell の記録")
def test_the_work_folder_name_is_found_or_a_question_mark(tmp_path):
    """コマンドの行の道から .git のあるフォルダの名前が付く。道のない子は親から。取れなければ ?（System・もうない PID）"""
    wf = fake_work(tmp_path)
    arg = str(wf / "sub" / "x.txt")
    direct = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)", arg])
    # 子（ping。exe も引数も作業フォルダの外）を起動して待つ親。親の引数に作業フォルダの道
    parent = subprocess.Popen([sys.executable, "-c", "import subprocess, sys; subprocess.run(['ping', '-n', '120', '127.0.0.1'], stdout=subprocess.DEVNULL)", arg])
    try:
        child = None
        for _ in range(100):
            # venv の python.exe は本物の python を子として起動するので、孫まで見る
            ids = run_ps(
                tmp_path,
                f'$all = Get-CimInstance Win32_Process; $mid = @({parent.pid}) + @($all | Where-Object {{ $_.ParentProcessId -eq {parent.pid} }} | ForEach-Object {{ $_.ProcessId }}); '
                '($all | Where-Object { $_.Name -eq "PING.EXE" -and $mid -contains $_.ParentProcessId }).ProcessId',
            )
            if ids:
                child = int(ids.split()[0])
                break
            time.sleep(0.3)
        assert child, "ping did not start"
        gone = subprocess.Popen([sys.executable, "-c", "pass"])
        gone.wait(30)
        out = run_ps(tmp_path, f'"[{{0}}][{{1}}][{{2}}][{{3}}]" -f (Folder {direct.pid}), (Folder {child}), (Folder 4), (Folder {gone.pid})')
        assert out == "[wf-load-name][wf-load-name][?][?]", out
    finally:
        stop_tree(direct)
        stop_tree(parent)


def test_the_linux_work_folder_name_is_found_or_a_question_mark(tmp_path):
    """Linux（CI）の記録：プロセスの今のフォルダから .git のあるフォルダの名前。取れなければ ?"""
    wf = fake_work(tmp_path)
    fn = re.search(r"^work_folder\(\) \{\n.*?\n\}\n", (ROOT / "tools/push.sh").read_text(encoding="utf-8"), re.S | re.M)
    assert fn
    script = fn.group(0) + 'cd "$1/sub"; sleep 60 & p=$!; a=$(work_folder "$p"); kill "$p"; wait "$p" 2>/dev/null; echo "[$a][$(work_folder "$p")]"'
    r = subprocess.run([BASH, "-c", script, "x", wf.as_posix()], capture_output=True, text=True, timeout=60)
    assert r.stdout.strip() == "[wf-load-name][?]", (r.stdout, r.stderr)


# ---- tools/wait_checks.sh（d1、オーナー 2026-12-27）：push の検査の枠が空くまで待つ。見るだけで枠を書き替えない
WAIT = ROOT / "tools" / "wait_checks.sh"


def wait_checks(tmp, *args, poll="0.2", **kw):
    env = {k: v for k, v in os.environ.items() if not k.startswith(("GIT_", "MJ_PUSH_", "MJ_CHECK_", "MJ_WAIT_"))}
    if sys.platform == "win32":
        env["PATH"] = str(Path(BASH).parent) + os.pathsep + env["PATH"]
    env |= {"MJ_PUSH_LOCK": (tmp / "lock").as_posix(), "MJ_WAIT_CHECKS_POLL": poll}
    return subprocess.Popen([BASH, WAIT.as_posix(), *args], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, encoding="utf-8", **kw)


def put_slot(tmp, n, pid, name="other"):
    slot = tmp / "lock.checks" / str(n)
    slot.mkdir(parents=True)
    (slot / "owner").write_text(f"name={name}\n", encoding="utf-8", newline="\n")
    if pid is not None:
        (slot / "pid").write_text(f"{pid}\n", encoding="utf-8", newline="\n")
    return slot


def snapshot(d):
    return sorted((p.relative_to(d).as_posix(), p.read_bytes() if p.is_file() else b"") for p in d.rglob("*"))


def test_wait_checks_returns_at_once_without_a_live_check(tmp_path):
    # 枠の場所がない・持ち主の死んだ枠だけ、のどちらも空とみなす（死んだ枠は外さない：外すのは push.sh）
    p = wait_checks(tmp_path, "--once")
    assert p.wait(60) == 0, p.stdout.read()
    put_slot(tmp_path, 1, dead_pid())
    before = snapshot(tmp_path)
    p = wait_checks(tmp_path)
    out = p.communicate(timeout=60)[0]
    assert p.returncode == 0 and "push の検査はありません" in out, out
    assert snapshot(tmp_path) == before


def test_wait_checks_once_reports_who_is_checking(tmp_path):
    owner = live_owner()
    try:
        put_slot(tmp_path, 2, owner.pid, name="対戦")
        put_slot(tmp_path, 1, None, name="配信")  # 書きかけ（pid がまだない）は検査中とみなす
        before = snapshot(tmp_path)
        p = wait_checks(tmp_path, "--once")
        out = p.communicate(timeout=60)[0]
        assert p.returncode == 1, out
        assert f"対戦（PID {owner.pid}）" in out and "配信（PID ?）" in out, out
        assert snapshot(tmp_path) == before
    finally:
        stop_all([owner])


def test_wait_checks_waits_until_the_slot_is_free_then_runs_the_command(tmp_path):
    owner = live_owner()
    mark = tmp_path / "ran"
    try:
        slot = put_slot(tmp_path, 1, owner.pid)
        p = wait_checks(tmp_path, "--", BASH, "-c", f'echo yes >"{mark.as_posix()}"; exit 7')
        time.sleep(1.5)
        assert p.poll() is None and not mark.exists(), "検査中なのに待たなかった"
        shutil.rmtree(slot)  # 検査が終わって枠が返された
        out = p.communicate(timeout=60)[0]
        assert p.returncode == 7, out  # 続けて回したコマンドの終了コード
        assert mark.read_text(encoding="utf-8").strip() == "yes"
        assert "待っています" in out, out
    finally:
        stop_all([owner])


def test_wait_checks_gives_up_after_the_timeout(tmp_path):
    owner = live_owner()
    try:
        put_slot(tmp_path, 1, owner.pid)
        t = time.time()
        p = wait_checks(tmp_path, "--timeout", "1")
        out = p.communicate(timeout=60)[0]
        assert p.returncode == 2 and "1 秒待っても" in out, out
        assert time.time() - t < 30
        p = wait_checks(tmp_path, "--timeout", "x")
        assert p.wait(60) == 64
    finally:
        stop_all([owner])


# ---- kill_tree_win（Windows の木の止め方。起動した時刻で親子を照合する。オーナー 2026-12-30、push.sh の説明の 1〜6）
needs_ps = pytest.mark.skipif(shutil.which("powershell.exe") is None, reason="kill_tree_win は Windows の PowerShell で動く")


def kill_tree(tmp_path, root, snaps, ticks="", now=None, **env):
    """偽のプロセスの一覧（snaps[0] は初めの一覧、snaps[n] は n 回目の見回しの一覧。足りなければ最後の一覧）で kill_tree_win を回す。
    戻り値は（出力の行、止めた PID の順）"""
    fake = tmp_path / "procs"
    for i, rows in enumerate(snaps):
        (tmp_path / f"procs.{i}").write_text("".join(f"{a} {b} {c}\n" for a, b, c in rows), encoding="ascii")
    fake.write_text((tmp_path / f"procs.{len(snaps) - 1}").read_text(encoding="ascii"), encoding="ascii")
    kills = tmp_path / "kills"
    kills.unlink(missing_ok=True)
    e = os.environ | env | {"MJ_KT_FAKE": str(fake), "MJ_KT_FAKE_KILLS": str(kills)}
    if now is not None:
        (tmp_path / "now").write_text("".join(f"{a} {b} {c}\n" for a, b, c in now), encoding="ascii")
        e["MJ_KT_FAKE_NOW"] = str(tmp_path / "now")
    code = 'export MJ_PUSH_LIB=1; source "$1"; LOGS=""; kill_tree_win "$2" "$3" t'
    out = subprocess.run([BASH, "-c", code, "_", (ROOT / "tools" / "push.sh").as_posix(), str(root), ticks], env=e, capture_output=True, text=True, timeout=120)
    got = [int(x) for x in kills.read_text(encoding="ascii").split()] if kills.exists() else []
    return out.stdout.split(), got


# 根 R（100）の下に、R より後に起動した子 A（101）と孫 B（102）。X（90）も親の番号は R だが、R より前に起動している
# （R の番号が使い回される前の、別のプロセスの子）。X の子 X2（91）。関係のない U（200）
TREE = [(1, 0, 10), (100, 1, 1000), (101, 100, 1100), (102, 101, 1200), (90, 100, 900), (91, 90, 950), (200, 1, 1050)]


@needs_ps
def test_tree_stop_follows_only_children_started_after_their_parent(tmp_path):
    out, got = kill_tree(tmp_path, 100, [TREE])
    assert got == [100, 101, 102], out  # 親から先に、1 つずつ
    assert out == ["killed=100", "start=1000", "killed=101", "start=1100", "killed=102", "start=1200"], out


@needs_ps
def test_tree_stop_without_the_time_check_takes_the_reused_pid(tmp_path):
    """わざと照合を外す（taskkill /T と同じ、親の番号だけでたどる）と、使い回しの X とその子まで止めてしまう（照合が要ることの確かめ）"""
    _, got = kill_tree(tmp_path, 100, [TREE], MJ_KT_NO_TIME="1")
    assert 90 in got and 91 in got, got


@needs_ps
def test_tree_stop_of_a_reused_parent_pid_leaves_the_older_root(tmp_path):
    """2026-12-29 06:06 ごろの件の見込みの場面：学習の根 R（300）の親（すぐ終わった 50）の番号が、R より後に起動した別のプロセス Y に
    使い回されている。Y を止めても、Y の子として R の木をたどらない"""
    rows = [(1, 0, 10), (300, 50, 1000), (301, 300, 1100), (50, 1, 2000), (51, 50, 2100)]
    out, got = kill_tree(tmp_path, 50, [rows])
    assert got == [50, 51], out


@needs_ps
def test_tree_stop_also_stops_children_born_while_stopping(tmp_path):
    """止めている間に生まれた子（親は木の中、起動した時刻は親より後）は見回して止める。親より前に起動したもの（番号の使い回し）は見回しでも取らない"""
    late = TREE + [(103, 102, 1300), (92, 101, 1050)]
    out, got = kill_tree(tmp_path, 100, [TREE, late, late + [(104, 103, 1400)]])
    assert got == [100, 101, 102, 103, 104], out
    assert 92 not in got


@needs_ps
def test_tree_stop_rechecks_the_start_time_just_before_stopping(tmp_path):
    """止める直前に起動した時刻を見直す：一覧を取った後で A（101）の番号が別のプロセスに使い回されていれば、A は止めない"""
    now = [r if r[0] != 101 else (101, 100, 5000) for r in TREE]
    out, got = kill_tree(tmp_path, 100, [TREE], now=now)
    assert 101 not in got and 100 in got, out
    assert "skipped=101" in out and "start-time-changed" in out, out


@needs_ps
def test_tree_stop_needs_the_root_start_time_to_match(tmp_path):
    out, got = kill_tree(tmp_path, 100, [TREE], ticks="999")
    assert got == [] and out == ["skipped=100", "root-start-time-differs"], out
    out, got = kill_tree(tmp_path, 100, [TREE], ticks="1000")
    assert got == [100, 101, 102], out


def walk_tree(snap: dict[int, tuple[int, str]], root: int) -> list[int]:
    """snap（PID → (親の PID, 起動した時刻)）で root の木の PID をたどる。子は親より後に起動したものだけ（push.sh の kill_tree_win と同じ）。
    親の PID の欄は、親が終わった後もそのまま残り、同じ番号が後で別のプロセスに使われると、その古い子が木の子に見える
    （2027-01-01 02:2x、配信の push の検査で木に関わらない 10 個が入り、いなくなるのを 300 秒待って落ちた）"""
    kids: dict[int, list[int]] = {}
    for a, (b, t) in snap.items():
        kids.setdefault(b, []).append(a)
    seen, todo = [], [root]
    while todo:
        x = todo.pop()
        seen.append(x)
        todo += [k for k in kids.get(x, []) if k not in seen and k != x and x in snap and int(snap[k][1]) >= int(snap[x][1])]
    return seen


def test_walk_tree_leaves_out_older_processes_whose_parent_number_was_reused():
    """木の根の番号を親の欄に持つが、根より前に起動したプロセス（番号の使い回し）は木に入れない。根より後の子・孫は入る"""
    snap = {
        100: (1, "500"),   # 根
        101: (100, "600"),  # 子
        102: (101, "700"),  # 孫
        200: (100, "300"),  # 根より前に起動：前に 100 番だった別のプロセスの子
        201: (200, "800"),  # その子（200 より後）も木の外
        202: (101, "550"),  # 子 101 より前に起動：101 番の使い回し
    }
    assert sorted(walk_tree(snap, 100)) == [100, 101, 102]


@needs_ps
def test_tree_stop_on_a_real_windows_tree(tmp_path):
    """本物のプロセス：python の木（子 2 つ、それぞれ孫 1 つ）を止めると全部いなくなり、木の外の python は残る"""
    code = ("import subprocess, sys, time; "
            "[subprocess.Popen([sys.executable, '-c', \"import subprocess,sys,time; subprocess.Popen([sys.executable,'-c','import time; time.sleep(900)']); time.sleep(900)\"]) for _ in range(2)]; "
            "time.sleep(900)")
    # 眠りは、下の「いなくなるまで待つ」の打ち切り（300 秒）より長くする。止め損ねた木が、自分で終わって通ることのないように
    other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(900)"])
    root = subprocess.Popen([sys.executable, "-c", code])
    try:
        def snap():
            """PID → (親の PID, 起動した時刻)"""
            out = subprocess.run(["powershell.exe", "-NoProfile", "-Command",
                                  "Get-CimInstance Win32_Process | % { '' + $_.ProcessId + ' ' + $_.ParentProcessId + ' ' + $_.CreationDate.ToUniversalTime().Ticks }"],
                                 capture_output=True, text=True, timeout=60).stdout.split()
            return {int(a): (int(b), c) for a, b, c in zip(out[::3], out[1::3], out[2::3])}

        def tree_pids():
            return walk_tree(snap(), root.pid)

        until(lambda: len(tree_pids()) >= 5, "the tree has started")
        before = tree_pids()
        born = {k: v[1] for k, v in snap().items() if k in before}
        code = 'export MJ_PUSH_LIB=1; source "$1"; LOGS=""; kill_tree_win "$2" "" t'
        out = subprocess.run([BASH, "-c", code, "_", (ROOT / "tools" / "push.sh").as_posix(), str(root.pid)], capture_output=True, text=True, timeout=120).stdout
        root.wait(30)
        # 止めたプロセスが一覧から消えるのは、止めた後すぐとは限らない（混んだ PC で、12/31 05:39 に配信の手元で 5 つ残って落ちた）。
        # いなくなるまで待ち、打ち切り（300 秒）は止まった時のためだけ。同じ PID の別のプロセスと取り違えないよう、起動した時刻でも比べる
        def left():
            now = snap()
            return [p for p in before if p in now and now[p][1] == born.get(p)]

        until(lambda: left() == [], f"the tree is gone: {before} {out}", seconds=300)
        assert other.poll() is None, "木の外の python まで止まった"
    finally:
        for p in (root, other):
            if p.poll() is None:
                p.kill()


# ---- 待った時間の記録（オーナー 2026-12-30）：枠（順番と空きメモリ）と鍵を待った秒を、検査の記録の mj-push-log に書く。
# 待ちの長さの上限は見ない（混んだ PC では長くなるだけ）。テストは push.sh が「待っています」と言ったのを見てから、さらに 2 秒持ってから放すので、
# 書かれた秒は 2 以上になる
def push_marks(repos, repo):
    """その写しの検査の記録の mj-push-log の全部（新しい順とは限らない）"""
    return [dict(x.split("=", 1) for x in (log.parent / "mj-push-log").read_text(encoding="utf-8").splitlines() if "=" in x)
            for log in repos.load_logs(repo) if (log.parent / "mj-push-log").exists()]


def push_mark(repos, repo):
    (log,) = repos.load_logs(repo)[:1]
    return dict(x.split("=", 1) for x in (log.parent / "mj-push-log").read_text(encoding="utf-8").splitlines() if "=" in x)


def test_the_waits_for_a_slot_and_the_lock_are_in_the_record(repos):
    a = repos.clone("a")
    repos.commit(a, "fa")
    owner = live_owner()
    try:
        slots_held = [put_slot(repos.tmp, n, owner.pid) for n in (1, 2)]
        repos.put_lock(owner.pid, age=60)
        p = repos.start(a, CHECK_SECONDS="0.3")
        until(lambda: "検査の枠の空きを待っています" in p.out.read_text(encoding="utf-8"), "a waits for a slot")
        time.sleep(2)
        shutil.rmtree(slots_held[0])
        until(lambda: "鍵の持ち主" in p.out.read_text(encoding="utf-8"), "a waits for the lock")
        time.sleep(2)
        shutil.rmtree(repos.lock)
        rc, out = repos.finish(p)
    finally:
        owner.communicate(b"\n")
    assert rc == 0, out
    m = push_mark(repos, a)
    assert int(m["slot_wait"]) >= 2 and int(m["mem_wait"]) == 0, m
    assert int(m["lock_wait"]) >= 2, m


def test_the_wait_for_free_memory_is_in_the_record(repos):
    a = repos.clone("a")
    repos.commit(a, "fa")
    repos.free.write_text("1000", encoding="ascii")  # 8 GB ＋ 11 GB に足りない
    p = repos.start(a, CHECK_SECONDS="0.3")
    try:
        until(lambda: "空きメモリが 1000 MB" in p.out.read_text(encoding="utf-8"), "a waits for memory")
        time.sleep(2)
        repos.free.write_text("64000", encoding="ascii")
        rc, out = repos.finish(p)
    finally:
        stop_all([p])
    assert rc == 0, out
    m = push_mark(repos, a)
    assert int(m["mem_wait"]) >= 2 and int(m["slot_wait"]) >= int(m["mem_wait"]), m
    assert int(m["lock_wait"]) >= 0, m


# ---- 手元の pytest の組（B1、オーナー 2026-12-30）：手元の時間の記録で分け、どのファイルもちょうど 1 つの組に入る。CI の組は CI の時間のまま
def ci_groups(*a):
    r = subprocess.run([sys.executable, "-I", "-X", "utf8", str(ROOT / "tools" / "ci_groups.py"), *a], capture_output=True, text=True, encoding="utf-8")
    assert r.returncode == 0, r.stderr
    return r.stdout


def test_the_local_pytest_groups_use_the_local_times_and_cover_every_file_once(tmp_path):
    ci = [ci_groups("pytest", g).split() for g in "123"]
    files = sorted(f for g in ci for f in g)
    # 手元では 1 つのファイルだけがとても長い形：そのファイルは 1 人だけの組になる
    names = [Path(f).name for f in files]
    heavy = names[-1]
    local = tmp_path / "local.json"
    local.write_text(json.dumps({n: (10000.0 if n == heavy else 1.0) for n in names}), encoding="utf-8")
    got = [ci_groups("pytest-local", g, str(local)).split() for g in "123"]
    assert sorted(f for g in got for f in g) == files  # ちょうど 1 回ずつ
    (alone,) = [g for g in got if any(f.endswith(heavy) for f in g)]
    assert len(alone) == 1, alone
    assert "local pytest groups OK: local" in ci_groups("check-local", str(local))
    # 記録がない・壊れている時は、CI の組と同じ
    assert [ci_groups("pytest-local", g, str(tmp_path / "none.json")).split() for g in "123"] == ci
    (tmp_path / "bad.json").write_text("{", encoding="utf-8")
    assert [ci_groups("pytest-local", g, str(tmp_path / "bad.json")).split() for g in "123"] == ci
    # CI の組（pytest <組>）は、手元の記録があっても変わらない
    assert [ci_groups("pytest", g).split() for g in "123"] == ci


def test_the_local_times_are_written_from_the_junit_files(tmp_path):
    xml = tmp_path / "p.xml"
    xml.write_text('<testsuites><testsuite><testcase classname="python.mjrl.tests.test_a" name="x" time="1.5"/>'
                   '<testcase classname="python.mjrl.tests.test_a.K" name="y" time="2.0"/>'
                   '<testcase classname="python.mjrl.tests.test_b" name="z" time="3"/></testsuite></testsuites>', encoding="utf-8")
    out = tmp_path / "sub" / "local.json"
    ci_groups("local-times", str(out), str(xml))
    assert json.loads(out.read_text(encoding="utf-8")) == {"test_a.py": 3.5, "test_b.py": 3.0}
    assert not list(out.parent.glob("*.tmp"))


# ---- 案 A（オーナー 2026-12-30）：手元の検査で回す段を、変えた所から選ぶ（tools/check_select.py）。全部は CI と nightly
ALL_STAGES = "fmt,gen,ci,clippy,mjpy,rust,web,pytest"


def check_select(*files):
    r = subprocess.run([sys.executable, "-I", "-X", "utf8", str(ROOT / "tools" / "check_select.py"), "--files", *files],
                       capture_output=True, text=True, encoding="utf-8")
    assert r.returncode == 0, r.stderr
    lines = dict(x.split("=", 1) for x in r.stdout.splitlines())
    return lines["stages"], lines["reason"]


@pytest.mark.parametrize(("path", "stages"), [
    # 表の行ごと（DEV_SETUP §6.2.5 の表）。Rust・ルール・道具は全部
    ("crates/mj-core/src/lib.rs", ALL_STAGES),
    ("Cargo.lock", ALL_STAGES),
    ("rules/tenhou-sanma.toml", ALL_STAGES),
    ("fixtures/x.json", ALL_STAGES),
    ("tools/push.sh", ALL_STAGES),
    ("tools/check_select.py", ALL_STAGES),
    ("crates/mj-core/README.md", ALL_STAGES),  # crates の中の md は crates の行
    ("python/mjrl/train.py", "gen,mjpy,pytest"),
    ("uv.lock", "gen,mjpy,pytest"),
    ("pyproject.toml", "gen,mjpy,pytest"),
    ("web/apps/replay/src/x.ts", "gen,web"),
    ("web/apps/stream/README.md", "gen,web"),  # web の中の md は web の行
    ("pnpm-lock.yaml", "gen,web"),
    ("package.json", "gen,web"),
    ("docs/spec/LOG_FORMAT.md", "gen,mjpy,rust,web,pydocs"),
    ("CLAUDE.md", "gen,mjpy,rust,web,pydocs"),
    ("docs/research/OPEN_QUESTIONS.md", "gen"),  # 問いの箱・決まりの文書はどのテストも読まない（Q-フィーバー-14）
    ("docs/research/OPEN_QUESTIONS_DONE.md", "gen"),
    ("docs/research/SESSION_RULES.md", "gen"),
    ("docs/research/DEV_SETUP.md", "gen,mjpy,rust,web,pydocs"),  # ほかの docs は今までどおり
    (".github/workflows/ci.yml", "ci"),
    (".github/pytest-times.json", ALL_STAGES),  # .github のほかは全部
    (".githooks/pre-push", ALL_STAGES),  # 表にない所は全部
    ("stream_x/a.txt", ALL_STAGES),
])
def test_the_stages_follow_the_table(path, stages):
    got, reason = check_select(path)
    assert got == stages, (path, reason)


# 問いの箱・決まりの文書（check_select の表で gen だけの 3 つ。Q-フィーバー-14 の a）
GEN_ONLY_DOCS = ("docs/research/OPEN_QUESTIONS.md", "docs/research/OPEN_QUESTIONS_DONE.md", "docs/research/SESSION_RULES.md")
# 表とそのテストのほかに、名前を書いてよい所（文書の中は除く）
GEN_ONLY_DOCS_NAMED_IN = {"tools/check_select.py", "python/mjrl/tests/test_push_queue.py"}
COMMENT_STARTS = ("#", "//", "/*", "*", "--", "<!--")
LISTS_DOCS = re.compile(r"(read_dir|glob|rglob|iterdir|readdirSync|readdir|walk|listdir|scandir)\b.{0,80}docs|docs.{0,80}(read_dir|glob|rglob|iterdir|readdirSync|readdir|walk|listdir|scandir)\b")


def test_no_test_reads_the_docs_that_only_run_gen():
    """OPEN_QUESTIONS.md・OPEN_QUESTIONS_DONE.md・SESSION_RULES.md を読むテストが 1 つもないこと（オーナー 2026-12-31、Q-フィーバー-14 の a の条件）。
    この 3 つだけの直しは gen の段だけ回すので、読むテストが足されると、そのテストが検査で黙って回らなくなる。足されたらここが落ちる：
    tools/check_select.py の表の行を直す（読む段を足す）合図。調べるのは git の中の文書（.md・docs/）のほかの全部のファイルで、
    名前（拡張子なしでも）をコメントの外に書いている行と、docs のフォルダを並べて読む行"""
    for f in GEN_ONLY_DOCS:
        assert check_select(f)[0] == "gen", f  # この確かめが守っている表の行
    files = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, capture_output=True, check=True).stdout.decode("utf-8").split("\0")
    names = sorted({Path(f).stem for f in GEN_ONLY_DOCS} | {"OPEN_QUESTIONS"})
    named, lists = [], []
    for f in files:
        if not f or f.endswith(".md") or f.startswith("docs/") or f in GEN_ONLY_DOCS_NAMED_IN:
            continue
        path = ROOT / f
        if not path.is_file() or path.stat().st_size > 4_000_000:
            continue
        text = path.read_bytes().decode("utf-8", errors="ignore")
        for i, line in enumerate(text.splitlines(), 1):
            code = line.strip()
            if any(n in line for n in names) and not code.startswith(COMMENT_STARTS):
                named.append(f"{f}:{i}: {code[:120]}")
            if LISTS_DOCS.search(line):
                lists.append(f"{f}:{i}: {code[:120]}")
    assert not named, "問いの箱・決まりの文書を読む所がある（tools/check_select.py の表の行を直す）：\n" + "\n".join(named)
    assert not lists, "docs のフォルダを並べて読む所がある（gen だけの 3 つも読む。tools/check_select.py の表の行を直す）：\n" + "\n".join(lists)


def test_the_docs_guard_finds_a_test_that_reads_the_question_box(tmp_path):
    # 上の確かめが、本当に読む所を見つけること（コメントの中の名前は数えない）
    names = ["OPEN_QUESTIONS", "OPEN_QUESTIONS_DONE", "SESSION_RULES"]
    def hits(line):
        return any(n in line for n in names) and not line.strip().startswith(COMMENT_STARTS)
    assert hits('  const s = readFileSync("../../docs/research/SESSION_RULES.md", "utf8");')
    assert hits('    let t = include_str!("../../../docs/research/OPEN_QUESTIONS.md");')
    assert not hits("  // SESSION_RULES §2.1 の 1")
    assert not hits("    # OPEN_QUESTIONS の節")
    assert LISTS_DOCS.search('for p in (ROOT / "docs").rglob("*.md"):')
    assert LISTS_DOCS.search('fs.readdirSync(path.join(root, "docs", "research"))')


def test_the_stages_of_a_mixed_diff_are_added_up():
    # python と web：両方の段。pydocs は pytest があれば要らない。ci は gen に入る
    assert check_select("python/mjrl/a.py", "web/x.ts")[0] == "gen,mjpy,web,pytest"
    assert check_select("docs/a.md", "python/mjrl/a.py")[0] == "gen,mjpy,rust,web,pytest"
    assert check_select("docs/research/OPEN_QUESTIONS.md", "docs/spec/GAME_UI.md")[0] == "gen,mjpy,rust,web,pydocs"
    assert check_select(".github/workflows/ci.yml", "web/x.ts")[0] == "gen,web"
    # 1 つでも全部の行・表にない所があれば全部
    assert check_select("web/x.ts", "crates/a.rs")[0] == ALL_STAGES
    stages, reason = check_select("web/x.ts", "odd/file")
    assert stages == ALL_STAGES and reason == "all (not in the table: odd/file)"
    # 理由は段ごとに元のファイルと、ほかの数
    assert check_select("web/a.ts", "web/b.ts")[1] == "gen: web/a.ts +1; web: web/a.ts +1"


def test_no_diff_or_no_base_means_every_stage():
    assert check_select() == (ALL_STAGES, "all (no changed files)")
    r = subprocess.run([sys.executable, "-I", "-X", "utf8", str(ROOT / "tools" / "check_select.py")], capture_output=True, text=True, encoding="utf-8")
    assert r.stdout.splitlines() == [f"stages={ALL_STAGES}", "reason=all (no base)"]


def select_repo(tmp_path):
    """check.sh と check_select.py を写した使い捨てのリポジトリ（本物とは別）。main の上に web だけを変えた commit を 1 つ"""
    repo = tmp_path / "r"
    (repo / "tools").mkdir(parents=True)
    for f in ("check.sh", "check_select.py"):
        shutil.copy(ROOT / "tools" / f, repo / "tools" / f)
    env = {k: v for k, v in os.environ.items() if not k.startswith(("GIT_", "MJ_CHECK_"))}
    env |= {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
            "PATH": os.pathsep.join([str(Path(sys.executable).parent), str(Path(BASH).parent), env["PATH"]]),
            **{f"GIT_{w}_{k}": v for w in ("AUTHOR", "COMMITTER") for k, v in (("NAME", "t"), ("EMAIL", "t@example.invalid"))}}
    git = lambda *a: subprocess.run(["git", *a], cwd=repo, env=env, check=True, capture_output=True, text=True, encoding="utf-8").stdout.strip()
    git("init", "-q", "-b", "main")
    git("add", ".")
    git("commit", "-q", "-m", "base")
    base = git("rev-parse", "HEAD")
    (repo / "web").mkdir()
    (repo / "web" / "a.ts").write_text("x\n", encoding="utf-8")
    git("add", ".")
    git("commit", "-q", "-m", "web")
    return repo, env, base


def run_select_only(repo, env, **more):
    r = subprocess.run([BASH, "tools/check.sh"], cwd=repo, env=env | {"MJ_CHECK_SELECT_ONLY": "1"} | more, capture_output=True, text=True, encoding="utf-8")
    assert r.returncode == 0, r.stdout + r.stderr
    return r.stdout


def test_check_sh_writes_the_stages_and_the_reason_to_its_output_and_the_push_record(tmp_path):
    repo, env, base = select_repo(tmp_path)
    logs = tmp_path / "logs"
    logs.mkdir()
    (logs / "mj-push-log").write_text("name=a\n", encoding="utf-8")
    out = run_select_only(repo, env, MJ_CHECK_BASE=base, MJ_CHECK_LOGS=logs.as_posix())
    assert "== stages: gen,web (" in out and "reason: gen: web/a.ts; web: web/a.ts" in out, out
    assert (logs / "mj-push-log").read_text(encoding="utf-8").splitlines()[1:] == ["stages=gen,web", "reason=gen: web/a.ts; web: web/a.ts"]
    # MJ_CHECK_ALL=1 なら、BASE があっても全部
    out = run_select_only(repo, env, MJ_CHECK_BASE=base, MJ_CHECK_ALL="1")
    assert f"== stages: {ALL_STAGES} (" in out and "reason: all (MJ_CHECK_ALL)" in out, out
    # BASE がない（pre-push のフック・手で回す）・読めない時は全部
    assert "reason: all (no base)" in run_select_only(repo, env)
    assert "reason: all (cannot read the diff from nosuch)" in run_select_only(repo, env, MJ_CHECK_BASE="nosuch")


def test_push_sh_gives_the_check_the_main_it_took_in(repos):
    a, b = repos.clone("a"), repos.clone("b")
    repos.commit(b, "fb")
    repos.git(b, "push", "-q", "--no-verify", "origin", "HEAD:main")
    repos.commit(a, "fa")
    log = repos.tmp / "base.log"
    rc, out = repos.finish(repos.start(a, CHECK_BASE_LOG=log.as_posix()))
    assert rc == 0, out
    lines = log.read_text(encoding="utf-8").splitlines()
    assert lines and all(x.split()[0] == x.split()[1] for x in lines), lines  # 渡した番号 ＝ その写しの origin/main（取り込んだ main）


def test_mj_check_all_goes_from_push_sh_to_the_check_and_every_stage_is_chosen(repos):
    """MJ_CHECK_ALL=1 を付けて push.sh を回すと、push 用の作業フォルダの本物の check.sh に渡り、BASE があっても全部の段になる（オーナー 2026-12-31 の 3）。
    比べ：付けない時は、web だけの変更で gen,web。check.sh は MJ_CHECK_SELECT_ONLY=1 で段を選んだら終わる（本物の検査は回さない）"""
    seed = repos.clone("s")
    for f in ("check.sh", "check_select.py"):
        shutil.copy(ROOT / "tools" / f, seed / "tools" / f)
    repos.git(seed, "add", "-A")
    repos.git(seed, "commit", "-q", "-m", "real check")
    repos.git(seed, "push", "-q", "--no-verify", "origin", "HEAD:main")
    a = repos.clone("a")
    (a / "web").mkdir()
    path = os.pathsep.join([str(Path(sys.executable).parent), repos.env["PATH"]])
    marks = []
    for name, more in (("web/x.ts", {}), ("web/y.ts", {"MJ_CHECK_ALL": "1"})):
        (a / name).write_text("x\n", encoding="utf-8")
        repos.git(a, "add", name)
        repos.git(a, "commit", "-q", "-m", name)
        rc, out = repos.finish(repos.start(a, MJ_CHECK_SELECT_ONLY="1", PATH=path, **more))
        assert rc == 0, out
        # その回の記録は、push した commit（mj-push-log の commit=）で選ぶ。記録のフォルダの名前は秒までの時刻なので、
        # 2 回の push が同じ秒に収まると、名前の順では新しい方を選べない（CI 52830922268、12/31 05:11 JST の ubuntu で落ちた）
        head = repos.git(repos.tmp / "origin.git", "rev-parse", "main").strip()
        (m,) = [m for m in push_marks(repos, a) if m.get("commit") == head]
        marks.append((m.get("stages"), m.get("reason")))
    assert marks == [("gen,web", "gen: web/x.ts; web: web/x.ts"), (ALL_STAGES, "all (MJ_CHECK_ALL)")], marks
    assert repos.main_log()[:2] == ["web/y.ts", "web/x.ts"]


def test_check_summary_does_not_end_the_check_when_a_log_has_no_matching_line(tmp_path):
    # check.sh は set -euo pipefail。web が型の検査で落ちると web.log に vitest の「Tests」の行がなく、まとめの grep の 1 で check.sh が
    # その場で終わり、裏の pytest の組を待たずに残した（2026-12-31 14:55、対戦の pre-push の検査）。まとめの行は、合う行がなくても先へ進む
    text = (ROOT / "tools" / "check.sh").read_text(encoding="utf-8")
    sum_line = next(x for x in text.splitlines() if x.startswith('    sum="$('))
    bad_block = re.search(r'^if \[ -n "\$bad" \]; then\n.*?\nfi\n', text, re.S | re.M).group(0)
    (tmp_path / "web.log").write_text("src/x.ts(1,1): error TS2322: no tests ran\n", encoding="utf-8")
    (tmp_path / "rust.log").write_text("    Finished\n", encoding="utf-8")
    script = "set -euo pipefail\nLOGS=\"$1\"\nbad=1\n" + sum_line.strip() + '\necho "sum=$sum"\n' + bad_block
    r = subprocess.run([BASH, "-c", script, "x", tmp_path.as_posix()], capture_output=True, text=True, encoding="utf-8", timeout=60)
    assert "sum=0 passed, 0 failed, 0 skipped" in r.stdout, (r.returncode, r.stdout, r.stderr)
    assert "error TS2322" in r.stdout and "TESTS FAILED" in r.stdout, r.stdout
    assert r.returncode == 1  # 落ちたことは変わらない


def test_every_playwright_install_in_the_workflows_sets_apt_timeouts_first():
    # apt に時間の上限がないと、止まった置き場の前で待ち続ける（CI 52652635966 は 6 時間、CI 53093285691〔2027-01-01 14:15 JST〕は
    # azure の置き場の Packages を 20 分待って「Playwright browser」の段の上限で止まった）。playwright の install（apt を使う）の前に、
    # 同じ段で 30 秒の上限と 3 回の取り直しを apt の設定に書く
    conf = "sudo tee /etc/apt/apt.conf.d/99mj-timeouts"
    seen = 0
    for wf in sorted((ROOT / ".github" / "workflows").glob("*.yml")):
        lines = wf.read_text(encoding="utf-8").splitlines()
        for i, line in enumerate(lines):
            if "npx playwright install" not in line:
                continue
            seen += 1
            # 同じ run の塊（上へたどって「run: |」まで）に、設定を書く行がある
            j = i
            while j > 0 and "run: |" not in lines[j]:
                j -= 1
            block = lines[j:i]
            assert any(conf in x for x in block), f"{wf.name}:{i + 1}"
            text = next(x for x in block if conf in x)
            for key in ('Acquire::Retries "3"', 'Acquire::http::Timeout "30"', 'Acquire::https::Timeout "30"'):
                assert key in text, (wf.name, key)
    assert seen >= 5, seen  # ci.yml の 2 つ・nightly・stream-soak・web-snapshots


# ---- 組の時間の上限（tools/run_deadline.py、Q-フィーバー-22 の答え a、オーナー 2027-01-01 18:50）


def _deadline_mod():
    import importlib.util

    spec = importlib.util.spec_from_file_location("run_deadline", ROOT / "tools" / "run_deadline.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def _sleeper(tmp_path, name, seconds=300):
    """テストが起動して PID を持つ、眠るだけの python（ほかのプロセスの代わり）"""
    return subprocess.Popen([sys.executable, "-I", "-c", f"import time; time.sleep({seconds})"])


def test_a_command_over_the_limit_is_stopped_with_its_own_tree_only(tmp_path):
    rd = _deadline_mod()
    other = _sleeper(tmp_path, "other")  # 木の外（止めてはいけない）
    try:
        kid = tmp_path / "kid.pid"
        code = (
            "import subprocess, sys, time\n"
            f"c = subprocess.Popen([sys.executable, '-I', '-c', 'import time; time.sleep(300)'])\n"
            f"open({str(kid)!r}, 'w').write(str(c.pid))\n"
            "time.sleep(300)\n"
        )
        t = time.monotonic()
        r = subprocess.run(
            [sys.executable, "-I", "-X", "utf8", str(ROOT / "tools" / "run_deadline.py"), "--seconds", "4", "--name", "pytest-9", "--",
             sys.executable, "-I", "-c", code],
            capture_output=True, text=True, encoding="utf-8", timeout=120,
        )
        took = time.monotonic() - t
        assert r.returncode == 124, (r.returncode, r.stderr)
        assert "pytest-9: TIMEOUT" in r.stderr, r.stderr
        assert took < 60, took
        k = int(kid.read_text())
        # 親から先に：最初の「止めた」の行は起動したコマンド、子（孫）の行はその後（Windows の venv の python.exe は、下にもう 1 つ python を起こす）
        lines = [x for x in r.stderr.splitlines() if x.startswith("止めた：")]
        stopped = [int(x.split()[0]) for x in (y.split("PID", 1)[1] for y in lines)]
        assert len(stopped) >= 2 and k in stopped[1:], r.stderr
        for _ in range(50):
            if all(rd.ctime(x) is None for x in stopped):
                break
            time.sleep(0.1)
        assert all(rd.ctime(x) is None for x in stopped), "止めた木の物が残った"
        assert "止めずに残した" not in r.stderr, r.stderr
        assert other.poll() is None, "木の外のプロセスを止めた"
    finally:
        other.kill()
        other.wait()


def test_a_command_within_the_limit_keeps_its_exit_code_and_output(tmp_path):
    r = subprocess.run(
        [sys.executable, "-I", "-X", "utf8", str(ROOT / "tools" / "run_deadline.py"), "--seconds", "60", "--name", "pytest-9", "--",
         sys.executable, "-I", "-c", "print('hello'); raise SystemExit(3)"],
        capture_output=True, text=True, encoding="utf-8", timeout=120,
    )
    assert r.returncode == 3 and r.stdout.strip() == "hello" and r.stderr == "", (r.returncode, r.stdout, r.stderr)


def test_a_reused_pid_is_left_alone(tmp_path):
    rd = _deadline_mod()
    other = _sleeper(tmp_path, "other")
    try:
        t = rd.ctime(other.pid)
        assert t is not None
        ok, why = rd.kill_checked(other.pid, t - 1)  # 写した時刻と違う：使い回しの PID とみなす
        assert not ok and "違う" in why
        assert other.poll() is None
    finally:
        other.kill()
        other.wait()


def test_a_stuck_pytest_is_stopped_and_the_log_names_the_test(tmp_path):
    (tmp_path / "test_stuck.py").write_text("import time\n\ndef test_stuck_right_here():\n    time.sleep(300)\n", encoding="utf-8")
    r = subprocess.run(
        [sys.executable, "-I", "-X", "utf8", str(ROOT / "tools" / "run_deadline.py"), "--seconds", "20", "--name", "pytest-9", "--",
         sys.executable, "-m", "pytest", "test_stuck.py", "-q", "-p", "no:cacheprovider", "-o", "faulthandler_timeout=3"],
        cwd=tmp_path, capture_output=True, text=True, encoding="utf-8", timeout=180,
    )
    out = r.stdout + r.stderr
    assert r.returncode == 124, out
    assert "Timeout (" in out and "test_stuck_right_here" in out, out
    assert "pytest-9: TIMEOUT" in out


def test_without_the_limit_a_stuck_command_does_not_end(tmp_path):
    # 直す前の形（pytest を上限なしで回す）では、止まったテストは終わらない（今日 15:31〜の対戦の push.sh の pytest-3）
    p = _sleeper(tmp_path, "stuck")
    try:
        with pytest.raises(subprocess.TimeoutExpired):
            p.wait(timeout=8)
    finally:
        p.kill()
        p.wait()


def test_check_sh_runs_each_pytest_group_under_the_limit_and_says_timeout():
    s = (ROOT / "tools" / "check.sh").read_text(encoding="utf-8")
    body = s[s.index("py_tests() {") : s.index("\n}\n", s.index("py_tests() {"))]
    assert "tools/run_deadline.py --seconds \"$limit\" --name \"pytest-$1\" --" in body
    assert "-o faulthandler_timeout=\"${MJ_CHECK_FAULT_SEC:-600}\"" in body
    assert "$((est * 3 > 3600 ? est * 3 : 3600))" in body
    assert "ci_groups.py pytest-local-seconds" in body
    loop = s[s.index('for k in "${!names[@]}"; do') :]
    assert 'elif [ "$rc" -eq 124 ]; then s=TIMEOUT bad=1' in loop
    # taskkill（/T も）をコマンドとして使わない（説明の文にだけ出る。SESSION_RULES 8 版 §6）
    assert not re.search(r"^[^#]*\btaskkill\b", s, re.M)
    rd = (ROOT / "tools" / "run_deadline.py").read_text(encoding="utf-8")
    assert "taskkill" not in rd[rd.index('"""', rd.index('"""') + 3) + 3 :]



def test_the_tests_stop_their_own_trees_without_taskkill():
    """このファイルのテストは、自分が起動した木を taskkill（/T も）で止めない（決まりの文書 8 版 §6。前は stop_all・stop_tree が
    taskkill /T /F を使っていた）。止めるのは stop_own（run_deadline.py の stop_tree）だけ"""
    s = Path(__file__).read_text(encoding="utf-8")
    assert not re.search(r'\[\s*"task' + r'kill"', s)
    assert "stop_own(p)" in s


@pytest.mark.skipif(sys.platform != "win32", reason="Windows のプロセスの木")
def test_stop_own_stops_the_whole_own_tree_and_nothing_else(tmp_path):
    """stop_own：自分が起動した python の木（venv の python.exe はその下にもう 1 つ python を起こす。その下に眠る子）を止めると、
    木の全部がいなくなり、木の外の python は残る"""
    mark = tmp_path / "child.pid"
    other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(300)"])
    child = f"import os, time; open({str(mark)!r}, 'w').write(str(os.getpid())); time.sleep(300)"
    root = subprocess.Popen([sys.executable, "-c", f"import subprocess, sys, time; subprocess.Popen([sys.executable, '-c', {child!r}]); time.sleep(300)"])
    try:
        until(lambda: mark.exists() and mark.read_text().strip().isdigit(), "the child has started", seconds=120)
        leaf = int(mark.read_text().strip())
        par, now = _parents(), win_procs()
        tree = [root.pid]
        for pid in tree:
            tree += [c for c, q in par.items() if q == pid and c not in tree and now.get(c, 0) >= now.get(pid, 0)]
        assert leaf in tree, (leaf, tree)
        pairs = [(c, now[c]) for c in tree if c in now]
        stop_own(root)
        root.wait(30)
        # 一覧から消えるのは止めた後すぐとは限らない（test_tree_stop_on_a_real_windows_tree と同じ）。300 秒は「消えるまで待つ」の上限
        until(lambda: not [k for k in pairs if same_alive(*k)], f"the tree is gone: {pairs}", seconds=300)
        assert other.poll() is None, "木の外の python まで止まった"
    finally:
        for p in (root, other):
            if p.poll() is None:
                p.kill()
                p.wait(30)


def _parents():
    """Windows の PID → 親の PID"""
    out = subprocess.run(["powershell.exe", "-NoProfile", "-Command",
                          "Get-CimInstance Win32_Process | % { '' + $_.ProcessId + ' ' + $_.ParentProcessId }"],
                         capture_output=True, text=True, timeout=60).stdout.split()
    return {int(a): int(b) for a, b in zip(out[::2], out[1::2])}

def test_group_seconds_are_the_group_totals(tmp_path):
    times = tmp_path / "t.json"
    times.write_text("{}", encoding="utf-8")
    run = lambda *a: subprocess.run([sys.executable, "-I", "-X", "utf8", str(ROOT / "tools" / "ci_groups.py"), *a],
                                    capture_output=True, text=True, encoding="utf-8", check=True).stdout
    total = run("check-local", str(times)).split(", ")[-3:]
    got = [run("pytest-local-seconds", g, str(times)).strip() for g in ("1", "2", "3")]
    want = [x.strip().rstrip("s") for x in total]
    assert [int(g) for g in got] == [round(float(w)) for w in want], (got, total)


def test_a_stuck_check_is_stopped_the_slot_is_returned_and_nothing_is_pushed(repos):
    rd = _deadline_mod()
    other = _sleeper(repos.tmp, "other")
    try:
        a = repos.clone("a")
        repos.commit(a, "fa")
        t = time.monotonic()
        rc, out = repos.finish(repos.start(a, CHECK_STUCK="4", CHECK_PYTHON=Path(sys.executable).as_posix()), seconds=300)
        assert rc != 0 and "fa" not in repos.files(), out
        assert not repos.lock.exists() and slots(repos) == [], out
        assert time.monotonic() - t < 200
        stuck = int(Path(str(repos.check_log) + ".stuck").read_text())
        for _ in range(50):
            if rd.ctime(stuck) is None:
                break
            time.sleep(0.1)
        assert rd.ctime(stuck) is None, "止まった python が残った"
        assert other.poll() is None, "検査の外のプロセスを止めた"
    finally:
        other.kill()
        other.wait()
