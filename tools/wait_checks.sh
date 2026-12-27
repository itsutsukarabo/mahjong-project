#!/usr/bin/env bash
# push の検査が動いている間（~/.mj-push-lock.checks/ に枠がある間）は待ち、枠が空いたら終わる（d1、オーナー 2026-12-27。DEV_SETUP §6.1）。
# 手元で全体のテスト（cargo test の全部・pnpm test・pytest の全部など）を回す前に使う。検査の pytest 3 組が BelowNormal で CPU を埋めると、
# 手元の Idle のテストに順番が回らず、時間を測るテストが落ちる（12/26 15:08 の配信・12/27 11:19 のフィーバー、load.log）。
#
#   bash tools/wait_checks.sh                 枠が全部空くまで待つ（終了コード 0）
#   bash tools/wait_checks.sh --once          待たずに見るだけ。空なら 0、検査中なら 1（誰の検査かを出す）
#   bash tools/wait_checks.sh --timeout 600   600 秒待っても空かなければ 2
#   bash tools/wait_checks.sh -- pnpm test    空いたら、続けてそのコマンドを回す（終了コードはそのコマンドのもの）
#
# 見るだけで、枠も札も書き替えない（持ち主の死んだ枠は push.sh が外す。ここでは空とみなすだけ）。
# 空いた直後に別の検査が始まることはある（枠を取っておく仕組みではない）。
set -uo pipefail

LOCK="${MJ_PUSH_LOCK:-$HOME/.mj-push-lock}" # push.sh と同じ
CHECKS="$LOCK.checks"
POLL="${MJ_WAIT_CHECKS_POLL:-30}"
ONCE="" TIMEOUT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --once) ONCE=1 ;;
    --timeout)
      [ $# -ge 2 ] && [[ "$2" =~ ^[0-9]+$ ]] || { echo "wait_checks: --timeout には秒（整数）を付けてください" >&2; exit 64; }
      TIMEOUT="$2"
      shift
      ;;
    --) shift; break ;;
    *) echo "wait_checks: 使い方が違います：$1（--once・--timeout 秒・-- コマンド）" >&2; exit 64 ;;
  esac
  shift
done

# 持ち主のプロセスが生きているか（push.sh の alive と同じ。分からないときは「生きている」＝検査中とみなす）
alive() {
  if command -v tasklist >/dev/null 2>&1; then
    local out
    out="$(MSYS_NO_PATHCONV=1 tasklist /FI "PID eq $1" /FO CSV /NH 2>/dev/null)" || return 0
    [ -n "$out" ] || return 0
    grep -qi "^\"bash[^\"]*\",\"$1\"" <<<"$out"
  else
    kill -0 "$1" 2>/dev/null
  fi
}

# 検査中の枠を「名前（PID）」で並べる。空なら何も出さない
busy() {
  local d pid name
  for d in "$CHECKS"/*/; do
    [ -d "$d" ] || continue
    pid="$(cat "$d/pid" 2>/dev/null)"
    # 書きかけ（pid がまだない）は生きているとみなす（push.sh と同じ）
    if [ -n "$pid" ] && ! alive "$pid"; then continue; fi
    name="$(sed -n 's/^name=//p' "$d/owner" 2>/dev/null)"
    printf '%s（PID %s）' "${name:-?}" "${pid:-?}"
  done
}

t0=$SECONDS last=""
while :; do
  who="$(busy)"
  [ -z "$who" ] && break
  if [ -n "$ONCE" ]; then
    echo "wait_checks: push の検査中です：$who"
    exit 1
  fi
  if [ -n "$TIMEOUT" ] && [ $((SECONDS - t0)) -ge "$TIMEOUT" ]; then
    echo "wait_checks: ${TIMEOUT} 秒待っても検査が終わりません：$who"
    exit 2
  fi
  m=$(((SECONDS - t0) / 60))
  [ "$last" = "$m $who" ] || echo "wait_checks: push の検査が終わるのを待っています（$m 分）：$who"
  last="$m $who"
  sleep "$POLL"
done
[ -n "$ONCE" ] || echo "wait_checks: push の検査はありません"
[ $# -eq 0 ] && exit 0
exec "$@"
