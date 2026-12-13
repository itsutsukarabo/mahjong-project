"""tools/push.sh（main への push の順番待ち）のテスト。仮の origin（bare）と写しを作り、検査は数秒眠るだけの check.sh に置き換える。"""

import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
# 検査：始まりと終わりを記録する。CHECK_FAIL があれば落ちる
CHECK = """#!/usr/bin/env bash
echo "start $(basename "$PWD") $(date +%s%N)" >>"$CHECK_LOG"
sleep "${CHECK_SECONDS:-1}"
echo "end $(basename "$PWD") $(date +%s%N)" >>"$CHECK_LOG"
[ -z "${CHECK_FAIL:-}" ]
"""
HOOK = '#!/usr/bin/env bash\nexec bash "$(git rev-parse --show-toplevel)/tools/check.sh"\n'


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
        # pre-push フックの中から回ると GIT_DIR などが渡ってくる。残すと本物のリポジトリに触るので、必ず外す
        self.env = {k: v for k, v in os.environ.items() if not k.startswith(("GIT_", "MJ_PUSH_"))}
        if sys.platform == "win32":
            self.env["PATH"] = str(Path(BASH).parent) + os.pathsep + self.env["PATH"]
        self.env |= {
            "MJ_PUSH_LOCK": self.lock.as_posix(),
            "MJ_PUSH_POLL": "1",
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
        for path, text in (("tools/check.sh", CHECK), (".githooks/pre-push", HOOK)):
            (seed / path).write_text(text, encoding="utf-8", newline="\n")
            (seed / path).chmod(0o755)
        self.git(seed, "add", "-A")
        self.git(seed, "commit", "-q", "-m", "seed")
        self.git(seed, "push", "-q", "--no-verify", "origin", "HEAD:main")

    def git(self, cwd, *a):
        return subprocess.run(["git", *a], cwd=cwd, env=self.env, check=True, capture_output=True, text=True, encoding="utf-8").stdout

    def clone(self, name):
        self.git(self.tmp, "clone", "-q", "origin.git", name)
        self.git(self.tmp / name, "checkout", "-q", "-B", "main")
        self.git(self.tmp / name, "config", "core.hooksPath", ".githooks")
        return self.tmp / name

    def commit(self, repo, name):
        (repo / name).write_text(name, encoding="utf-8")
        self.git(repo, "add", name)
        self.git(repo, "commit", "-q", "-m", name)

    def start(self, repo, *args, **env):
        out = open(self.tmp / f"{repo.name}.out", "wb")
        p = subprocess.Popen([BASH, "tools/push.sh", *args], cwd=repo, env=self.env | env, stdout=out, stderr=subprocess.STDOUT)
        p.out = Path(out.name)
        return p

    def finish(self, p):
        rc = p.wait(timeout=120)
        return rc, p.out.read_text(encoding="utf-8")

    def files(self):
        return set(self.git(self.tmp / "origin.git", "ls-tree", "-r", "--name-only", "main").split())

    def put_lock(self, pid, age):
        self.lock.mkdir()
        (self.lock / "owner").write_text(
            f"token=old\nname=other\ndir=/elsewhere\npid={pid}\nsince={int(time.time()) - age}\n", encoding="utf-8", newline="\n"
        )


@pytest.fixture
def repos(tmp_path):
    return Repos(tmp_path)


def until(cond, what, seconds=60):
    end = time.time() + seconds
    while not cond():
        assert time.time() < end, what
        time.sleep(0.1)


def dead_pid():
    p = subprocess.Popen([sys.executable, "-c", ""])
    p.wait()
    return p.pid


def test_two_at_once_one_waits_and_both_get_pushed(repos):
    a, b = repos.clone("a"), repos.clone("b")
    repos.commit(a, "fa")
    repos.commit(b, "fb")
    ps = [repos.start(r, "--name", f"session-{r.name}", CHECK_SECONDS="3") for r in (a, b)]
    outs = [repos.finish(p) for p in ps]
    assert [rc for rc, _ in outs] == [0, 0], outs
    assert {"fa", "fb"} <= repos.files()
    # 検査が重なっていない：start・end が交互で、同じ写しの組。後の方も 1 回で済む（先を越されない）
    log = [line.split()[:2] for line in repos.check_log.read_text().splitlines()]
    assert [x[0] for x in log] == ["start", "end"] * 2
    assert log[0][1] == log[1][1] != log[2][1] == log[3][1]
    first, second = log[0][1], log[2][1]
    waited = dict(zip("ab", (o for _, o in outs)))[second]
    assert "待っています" in waited and f"session-{first}" in waited
    assert not repos.lock.exists()


def test_failed_check_returns_the_lock_and_does_not_push(repos):
    a = repos.clone("a")
    repos.commit(a, "fa")
    rc, out = repos.finish(repos.start(a, CHECK_FAIL="1"))
    assert rc != 0 and "fa" not in repos.files()
    assert not repos.lock.exists(), out


def test_stopped_midway_returns_the_lock_and_never_pushes(repos):
    a = repos.clone("a")
    repos.commit(a, "fa")
    # 合図は bash から送る（Windows の Python は SIGTERM を送れず、trap が動かない強制終了になる）
    code = 'bash tools/push.sh & p=$!; until [ -s "$CHECK_LOG" ]; do sleep 0.2; done; kill -TERM $p; wait $p; echo "rc=$?"'
    r = subprocess.run([BASH, "-c", code], cwd=a, env=repos.env | {"CHECK_SECONDS": "3"}, capture_output=True, text=True, encoding="utf-8", timeout=120)
    assert "rc=143" in r.stdout, r.stdout + r.stderr
    assert not repos.lock.exists(), r.stdout
    # 鍵を返した後に、残った git push が通らない
    time.sleep(4)
    assert "fa" not in repos.files()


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


def test_stops_on_uncommitted_changes_and_on_files_not_named(repos):
    a = repos.clone("a")
    repos.commit(a, "fa")
    rc, out = repos.finish(repos.start(a, "docs", "fb"))
    assert rc != 0 and "指定していないファイル" in out and "fa" in out
    (a / "fa").write_text("edited", encoding="utf-8")
    rc, out = repos.finish(repos.start(a))
    assert rc != 0 and "コミットしていない変更" in out
    assert "fa" not in repos.files() and not repos.lock.exists() and not repos.check_log.exists()


def test_overtaken_by_a_push_without_the_lock_takes_it_in_and_retries(repos):
    a, b = repos.clone("a"), repos.clone("b")
    repos.commit(a, "fa")
    repos.commit(b, "fb")
    p = repos.start(a, CHECK_SECONDS="2")
    until(repos.check_log.exists, "check started")
    repos.git(b, "push", "-q", "--no-verify", "origin", "HEAD:main")
    rc, out = repos.finish(p)
    assert rc == 0 and "先を越されました" in out, out
    assert {"fa", "fb"} <= repos.files()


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
