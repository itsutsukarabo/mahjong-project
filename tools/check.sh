#!/usr/bin/env bash
# CI（.github/workflows/ci.yml）と同じ検査を手元で回す。1つでも失敗したら非ゼロで終わる。
# pre-push フック（.githooks/pre-push）から呼ばれる。手で回すときは `bash tools/check.sh`。
# 順番は速い確かめが先（DEV_SETUP §6.2 の G、オーナー 2026-12-15）：fmt → キーの一覧・CI の組・牌譜サンプル・カタログ・TS の型・シナリオ（1〜2 分）
# → clippy → mj_py → web の用意（pnpm install・WASM） → cargo のテストと pytest を並べて（オーナー 2026-12-15、§6.2.5）。
# web（型の検査・単体テスト）は cargo のテストが終わってから、pytest と並べて回す（同時に動くものを減らす。オーナー 2026-12-19）。
# web はオーナー 2026-12-19 の案 B：CI の web の仕事と同じ `pnpm typecheck`・`pnpm test` を毎回。Playwright は入れない）
set -euo pipefail
export PATH="$HOME/.cargo/bin:$PATH"
cd "$(dirname "$0")/.."
# ---- git の環境変数を外す（ここから。test_push_queue.py が切り出して回す）
# pre-push フックから呼ばれると、git はリポジトリを指す環境変数（GIT_DIR など）を付けてフックを起動する（git の文書 githooks の始め：
# 「Environment variables, such as GIT_DIR, GIT_WORK_TREE, etc., are exported so that Git commands run by the hook can correctly
# locate the repository」）。そのまま検査を回すと、仮のフォルダで git init・commit をするテスト（配信の wasm.test.ts など）が、
# 仮のフォルダではなくこのリポジトリの git を相手に動く（2026-12-26 20:22、仮のブランチへの push の検査で、共有の .git/config が
# core.bare = true になり、作業フォルダのブランチに 4 つの commit が載った）。外す一覧は、git の文書 git-rev-parse の --local-env-vars
# （「List the GIT_* environment variables that are local to the repository」）を git 2.55 で出したものと、今の git が出すもの。
# 外した後も、この検査は作業の木の一番上（上の cd）で回るので、git は .git から同じリポジトリを見つける
# shellcheck disable=SC2046 # 名前に空白はない
unset GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_CONFIG GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT GIT_OBJECT_DIRECTORY GIT_DIR GIT_WORK_TREE \
  GIT_IMPLICIT_WORK_TREE GIT_GRAFT_FILE GIT_INDEX_FILE GIT_NO_REPLACE_OBJECTS GIT_REPLACE_REF_BASE GIT_PREFIX GIT_SHALLOW_FILE \
  GIT_COMMON_DIR $(git rev-parse --local-env-vars 2>/dev/null || true)
# ---- git の環境変数を外す（ここまで）
step() { echo "== $* ($(date +%T))"; }
PY=""
for c in python python3; do
  if "$c" -c "import sys" >/dev/null 2>&1; then PY="$c"; break; fi
done
[ -n "$PY" ] || { echo "python not found"; exit 1; }
# ---- 回す段を選ぶ（案 A、オーナー 2026-12-30。DEV_SETUP §6.2.5）：push.sh は取り込んだ main の番号を MJ_CHECK_BASE で渡す。
# 段は tools/check_select.py が BASE...HEAD の変えた所から決める。BASE がない（pre-push のフック・手で回す）・MJ_CHECK_ALL=1 の時は全部。
# 全部の検査は CI と nightly。選んだ段と理由は、この出力（check.log）と、push.sh の記録の mj-push-log に stages=・reason= で残す
if [ -n "${MJ_CHECK_ALL:-}" ] && [ "${MJ_CHECK_ALL}" != 0 ]; then
  SELECT="$("$PY" -I -X utf8 tools/check_select.py | tr -d '\r')"
  SELECT="${SELECT/reason=all (no base)/reason=all (MJ_CHECK_ALL)}"
else
  SELECT="$("$PY" -I -X utf8 tools/check_select.py "${MJ_CHECK_BASE:-}" | tr -d '\r')"
fi
STAGES=",$(sed -n 's/^stages=//p' <<<"$SELECT"),"
[ "$STAGES" != ",," ] || { echo "段を選べませんでした：$SELECT"; exit 1; }
has() { [[ "$STAGES" == *",$1,"* ]]; }
step "stages: ${STAGES:1:${#STAGES}-2}"
sed -n 's/^reason=/   reason: /p' <<<"$SELECT"
if [ -n "${MJ_CHECK_LOGS:-}" ] && [ -f "$MJ_CHECK_LOGS/mj-push-log" ]; then
  printf '%s\n' "$SELECT" >>"$MJ_CHECK_LOGS/mj-push-log"
fi
# MJ_CHECK_SELECT_ONLY=1 なら、選んだ段を書いて終わる（テスト用）
[ -z "${MJ_CHECK_SELECT_ONLY:-}" ] || exit 0
if has fmt; then
  step "cargo fmt --check"
  cargo fmt --all -- --check
fi
if has gen; then
  step "rule key lists (rules.rs / make_sample_log.py / f10_rules_v1.rs)"
  "$PY" -I -X utf8 tools/check_key_lists.py
fi
if has gen || has ci; then
  step "CI groups (pytest files / ci.yml matrix)"
  "$PY" -I -X utf8 tools/ci_groups.py check
fi
if has gen; then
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
fi
if has clippy; then
  step "cargo clippy"
  cargo clippy -q --workspace --all-targets --locked -- -D warnings
fi
CHECK_MJ_PY="$PWD/target/check-mj-py"
if has mjpy; then
step "mj_py from this tree (target/check-mj-py)"
# Python のテストが古いエンジンで通らないように、手元のコードから mj_py を作り、下の pytest にだけ使わせる（PYTHONPATH）。
# uv は mj-core などの変更では .venv の mj_py を作り直さない。.venv は学習が使っていることがあるので入れ替えない。
# 変更がなければ cargo が飛ばす。使われたことは python/mjrl/tests/test_check_mj_py.py が確かめる
cargo build -q --release --locked -p mj-py --features python,pyo3/extension-module --target-dir target
rm -rf "$CHECK_MJ_PY"
mkdir -p "$CHECK_MJ_PY/mj_py"
echo "from .mj_py import *" >"$CHECK_MJ_PY/mj_py/__init__.py"
if [ -f target/release/mj_py.dll ]; then
  cp target/release/mj_py.dll "$CHECK_MJ_PY/mj_py/mj_py.pyd"
else
  cp target/release/libmj_py.so "$CHECK_MJ_PY/mj_py/mj_py.abi3.so"
fi
fi

if has web; then
  step "web: pnpm install and the WASM (web/packages/engine/pkg)"
  # 並べる前に済ませる（WASM の組み立ては cargo の鍵を使うので）。CI の .github/actions/web-setup と同じ
  command -v pnpm >/dev/null 2>&1 || { echo "pnpm がありません（DEV_SETUP。corepack enable pnpm）"; exit 1; }
  pnpm install --frozen-lockfile --reporter=silent
  pnpm build:wasm >/dev/null
fi
# テストの段がなければ（CI の組だけの時など）ここで終わる
if ! has rust && ! has web && ! has pytest && ! has pydocs; then
  echo "ALL CHECKS OK"
  exit 0
fi

# ---- ここから並べる（オーナー 2026-12-15、DEV_SETUP §6.2.5）：cargo のテスト（nextest、実行ファイルをまたいで $TEST_THREADS 本ずつ）と、
# pytest の組（tools/ci_groups.py。CI と同じ 3 組）を同時に回す。組み立ては先に済ませる（cargo の鍵で待ち合わないように）。
# 出力は target/check-logs/（push.sh からは、回ごとの記録のフォルダ $MJ_CHECK_LOGS）に分けて書き、全部が終わってから結果を出す。1 つでも落ちたら非ゼロ
TEST_THREADS="${MJ_CHECK_TEST_THREADS:-8}"
LOGS="${MJ_CHECK_LOGS:-}"
if [ -z "$LOGS" ]; then
  LOGS="$PWD/target/check-logs"
  rm -rf "$LOGS"
fi
mkdir -p "$LOGS"
NEXTEST=""
if has rust; then
  if cargo nextest --version >/dev/null 2>&1; then NEXTEST=1; else echo "cargo-nextest がないので cargo test で回します（遅い。入れ方は DEV_SETUP §6.2.5）"; fi
  step "build the tests"
  cargo test -q --workspace --locked --no-run 2>"$LOGS/build.log" || { tail -40 "$LOGS/build.log"; exit 1; }
fi
if has pytest || has pydocs; then
  "$PY" -m uv run --frozen python -c "" # .venv をそろえるのは 1 回だけ（3 つの組が同時にしないように）
fi

rust_tests() {
  if [ -n "$NEXTEST" ]; then
    cargo nextest run --workspace --locked --no-fail-fast --test-threads "$TEST_THREADS" --color never && cargo test -q --workspace --locked --doc
  else
    cargo test -q --workspace --locked --no-fail-fast
  fi
}
py_tests() {
  local files est=0 limit
  if [ "$1" = docs ]; then
    files=python/mjrl/tests/test_learning_checks.py # docs を読む python のテスト（pydocs の段）
  else
    files="$("$PY" -I -X utf8 tools/ci_groups.py pytest-local "$1" "$PY_TIMES_USED" | tr -d '\r')" && [ -n "$files" ] || return 1
    est="$("$PY" -I -X utf8 tools/ci_groups.py pytest-local-seconds "$1" "$PY_TIMES_USED" | tr -d '\r')" || return 1
  fi
  # 組の時間の上限（Q-フィーバー-22 の答え a、オーナー 2027-01-01 18:50）：見込みの 3 倍か 60 分の大きい方。越えたら tools/run_deadline.py が
  # 起動した木だけを確かめて止め、終了コード 124（下で「pytest-N: TIMEOUT」）。1 つのテストが 10 分を越えたら、pytest の faulthandler が
  # 全部のスレッドの traceback をログに書く（止まったテストの名前が分かる。止めはしない）。MJ_CHECK_PYTEST_DEADLINE・MJ_CHECK_FAULT_SEC はテスト用
  limit="${MJ_CHECK_PYTEST_DEADLINE:-$((est * 3 > 3600 ? est * 3 : 3600))}"
  echo "pytest-$1: 時間の上限 ${limit} 秒（見込み ${est} 秒）"
  # shellcheck disable=SC2086 # ファイルの名前に空白はない
  # テストごとの結果を $LOGS/pytest-<組>.xml にも書く（回ごとに、通る・落ちる・飛ばされる・xfail をテストの名前で比べるため。オーナー 2026-12-27）
  MJ_CHECK_MJ_PY="$CHECK_MJ_PY" PYTHONPATH="$CHECK_MJ_PY" "$PY" -I -X utf8 tools/run_deadline.py --seconds "$limit" --name "pytest-$1" -- \
    "$PY" -m uv run --frozen pytest $files -q -p no:cacheprovider --durations=5 -o faulthandler_timeout="${MJ_CHECK_FAULT_SEC:-600}" \
    --junitxml="$LOGS/pytest-$1.xml"
}
web_tests() {
  # 色の印を付けない（下の結果の行を読むため）
  NO_COLOR=1 FORCE_COLOR=0 pnpm typecheck && NO_COLOR=1 FORCE_COLOR=0 pnpm test
}
# cargo のテストの後に web を回す（cargo が落ちても web は回す）。終了コードと秒は $LOGS/<名前>.rc・.sec に書く。選ばなかった段は回さない
rust_then_web() {
  local r=0 w=0 t
  if has rust; then
    t=$SECONDS
    rust_tests >"$LOGS/rust.log" 2>&1 || r=$?
    echo "$r" >"$LOGS/rust.rc"
    echo $((SECONDS - t)) >"$LOGS/rust.sec"
  fi
  if has web; then
    t=$SECONDS
    web_tests >"$LOGS/web.log" 2>&1 || w=$?
    echo "$w" >"$LOGS/web.rc"
    echo $((SECONDS - t)) >"$LOGS/web.sec"
  fi
  [ "$r" -eq 0 ] && [ "$w" -eq 0 ]
}
# 手元の組は、手元の Windows の時間で分ける（B1、オーナー 2026-12-30。CI の組は CI の時間 .github/pytest-times.json のまま）。手元の時間の記録は
# 全部のセッションで 1 つ（$MJ_PYTEST_TIMES_LOCAL、既定は ~/.mj-push-wt/pytest-times-local.json）。3 つの組が同じ分け方を使うよう、始める前に
# この回の記録のフォルダへ写し（pytest-times-used.json）、それで分ける。pytest の 3 組が全部通った時だけ、この回の XML から書き直す
PY_TIMES_LOCAL="${MJ_PYTEST_TIMES_LOCAL:-$HOME/.mj-push-wt/pytest-times-local.json}"
PY_TIMES_USED="$LOGS/pytest-times-used.json"
rm -f "$PY_TIMES_USED"
if has pytest; then
  [ ! -f "$PY_TIMES_LOCAL" ] || cp "$PY_TIMES_LOCAL" "$PY_TIMES_USED"
  "$PY" -I -X utf8 tools/ci_groups.py check-local "$PY_TIMES_USED" || exit 1
fi
step "tests (stages ${STAGES:1:${#STAGES}-2}; logs in $LOGS)"
names=() pids=() groups=()
if has pytest; then groups=(1 2 3); elif has pydocs; then groups=(docs); fi
# 途中で止められたら、並べたものも止める（push.sh からは木ごと止められる）
trap 'kill "${pids[@]}" 2>/dev/null; exit 143' INT TERM HUP
if has rust || has web; then
  rust_then_web &
  names+=(rust)
  pids+=($!)
fi
for g in "${groups[@]}"; do
  py_tests "$g" >"$LOGS/pytest-$g.log" 2>&1 &
  names+=("pytest-$g")
  pids+=($!)
done
bad="" py_bad=""
for k in "${!names[@]}"; do
  rc=0
  wait "${pids[$k]}" || rc=$?
  # 124 は組の時間の上限で止めた（tools/run_deadline.py）
  if [ "$rc" -eq 0 ]; then s=ok; elif [ "$rc" -eq 124 ]; then s=TIMEOUT bad=1; else s=FAILED bad=1; fi
  if [ "${names[$k]}" = rust ]; then
    # 並べた仕事は cargo のテスト→web なので、それぞれの終了コードで分けて出す
    if has rust; then
      [ "$(cat "$LOGS/rust.rc" 2>/dev/null)" = 0 ] && s=ok || s=FAILED
      echo "rust: $s  $(grep -aE '^ +Summary |^test result: FAILED' "$LOGS/rust.log" | tail -1 | sed 's/^ *//')  ($(cat "$LOGS/rust.sec" 2>/dev/null) 秒)"
    fi
    has web || continue
    [ "$(cat "$LOGS/web.rc" 2>/dev/null)" = 0 ] && s=ok || s=FAILED
    # vitest は組ごとに「Tests  N passed」を出すので足す
    # web の型の検査などで落ちると「Tests」の行がない。grep の 1 で（pipefail と set -e で）ここで終わると、裏の pytest の組を待たずに残す
    # （2026-12-31 14:55 の対戦の pre-push の検査）。合う行がない時は 0 と数える
    sum="$( { grep -aE ' test: +Tests +[0-9]+' "$LOGS/web.log" || true; } | sed -E 's/.*Tests +//' | awk '{for(i=1;i<NF;i++){if($(i+1)~/^passed/)p+=$i;if($(i+1)~/^failed/)f+=$i;if($(i+1)~/^skipped/)k+=$i}} END{printf "%d passed, %d failed, %d skipped", p, f, k}')"
    echo "web: $s  $sum  ($(cat "$LOGS/web.sec" 2>/dev/null) 秒、cargo のテストの後)"
    continue
  fi
  [ "$s" = ok ] || py_bad=1
  echo "${names[$k]}: $s  $(grep -aE '^ +Summary |^[0-9]+ (passed|failed).* in |^test result: FAILED' "$LOGS/${names[$k]}.log" | tail -1 | sed 's/^ *//')"
done
# pytest の 3 組が全部通った時だけ、手元の時間の記録を書き直す（落ちた・止まった回の時間は使わない。B1）
if [ -z "$py_bad" ] && has pytest; then
  "$PY" -I -X utf8 tools/ci_groups.py local-times "$PY_TIMES_LOCAL" "$LOGS"/pytest-1.xml "$LOGS"/pytest-2.xml "$LOGS"/pytest-3.xml ||
    echo "注意：手元の時間の記録を書き直せませんでした（検査の結果は変わりません）"
fi
if [ -n "$bad" ]; then
  grep -hsE "^ +(FAIL|SIGABRT|ABORT|TIMEOUT|LEAK-FAIL) |panicked|^error|^FAILED |^ERROR |^pytest-[0-9a-z]+: TIMEOUT|^止め(た|ずに残した)：|^Timeout \(" "$LOGS"/rust.log "$LOGS"/pytest-*.log | sort -u | head -40 || true
  grep -hsE " (FAIL|×) | error TS[0-9]+|ERR_PNPM" "$LOGS"/web.log | sort -u | head -20 || true
  echo "TESTS FAILED（くわしくは $LOGS）"
  exit 1
fi
echo "ALL CHECKS OK"
