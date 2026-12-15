#!/usr/bin/env bash
# CI（.github/workflows/ci.yml）と同じ検査を手元で回す。1つでも失敗したら非ゼロで終わる。
# pre-push フック（.githooks/pre-push）から呼ばれる。手で回すときは `bash tools/check.sh`。
# 順番は速い確かめが先（DEV_SETUP §6.2 の G、オーナー 2026-12-15）：fmt → キーの一覧・CI の組・牌譜サンプル・カタログ・TS の型・シナリオ（1〜2 分）
# → clippy → cargo test → mj_py → pytest
set -euo pipefail
export PATH="$HOME/.cargo/bin:$PATH"
cd "$(dirname "$0")/.."
step() { echo "== $*"; }
step "cargo fmt --check"
cargo fmt --all -- --check
PY=""
for c in python python3; do
  if "$c" -c "import sys" >/dev/null 2>&1; then PY="$c"; break; fi
done
[ -n "$PY" ] || { echo "python not found"; exit 1; }
step "rule key lists (rules.rs / make_sample_log.py / f10_rules_v1.rs)"
"$PY" -I -X utf8 tools/check_key_lists.py
step "CI groups (pytest files / ci.yml matrix)"
"$PY" -I -X utf8 tools/ci_groups.py check
step "log samples"
"$PY" -I -X utf8 docs/spec/samples/make_sample_log.py --check
step "rules catalog / coverage / questions"
cargo run --locked -q -p rules-catalog -- check
cargo run --locked -q -p rules-catalog -- coverage --strict
cargo run --locked -q -p rules-catalog -- questions-check rules/mjsoul-sanma.toml docs/spec/RULES_QUESTIONS_MJSOUL.md
step "log TS types (web/packages/log-types) are generated from mj-log"
cargo test --locked -q -p mj-log --features ts --test ts_types
step "scenarios list"
cargo run --locked -q -p mj-scenarios -- check
step "cargo clippy"
cargo clippy -q --workspace --all-targets --locked -- -D warnings
step "cargo test"
log="$(mktemp)"
if ! cargo test -q --workspace --locked >"$log" 2>&1; then
  grep -E "panicked|FAILED|error" "$log" | head -40
  rm -f "$log"
  echo "TESTS FAILED"
  exit 1
fi
grep -E "^test result" "$log" | awk '{p+=$4; f+=$6} END {print "tests: " p " passed, " f " failed"}'
rm -f "$log"
step "mj_py from this tree (target/check-mj-py)"
# Python のテストが古いエンジンで通らないように、手元のコードから mj_py を作り、下の pytest にだけ使わせる（PYTHONPATH）。
# uv は mj-core などの変更では .venv の mj_py を作り直さない。.venv は学習が使っていることがあるので入れ替えない。
# 変更がなければ cargo が飛ばす。使われたことは python/mjrl/tests/test_check_mj_py.py が確かめる
cargo build -q --release --locked -p mj-py --features python,pyo3/extension-module --target-dir target
CHECK_MJ_PY="$PWD/target/check-mj-py"
rm -rf "$CHECK_MJ_PY"
mkdir -p "$CHECK_MJ_PY/mj_py"
echo "from .mj_py import *" >"$CHECK_MJ_PY/mj_py/__init__.py"
if [ -f target/release/mj_py.dll ]; then
  cp target/release/mj_py.dll "$CHECK_MJ_PY/mj_py/mj_py.pyd"
else
  cp target/release/libmj_py.so "$CHECK_MJ_PY/mj_py/mj_py.abi3.so"
fi
step "mjrl (python/mjrl/tests, uv)"
MJ_CHECK_MJ_PY="$CHECK_MJ_PY" PYTHONPATH="$CHECK_MJ_PY" "$PY" -m uv run --frozen pytest python/mjrl/tests -q -p no:cacheprovider
echo "ALL CHECKS OK"
