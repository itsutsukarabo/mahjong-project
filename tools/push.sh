#!/usr/bin/env bash
# main への push の順番待ち（オーナー 2026-12-13）。使い方は docs/research/DEV_SETUP.md §6。
#   bash tools/push.sh [--name セッションの名前] [--dry-run] [触ったファイル・フォルダ...]
# 番号札を取って並ぶ → 鍵を取る → 最新を取り込む（rebase）→ 差分の確かめ → 検査（tools/check.sh）→ push → 鍵を返す。
# 鍵は着いた順（オーナー 2026-12-14）：$LOCK.queue/ に着いた時刻の札を置き、生きている札のうち一番前の人だけが鍵を取りに行く。
set -uo pipefail

LOCK="${MJ_PUSH_LOCK:-$HOME/.mj-push-lock}" # リポジトリの外。同じ PC の全部のセッションで共通
POLL="${MJ_PUSH_POLL:-15}"                  # 待つ間隔（秒）
STALE="${MJ_PUSH_STALE:-2400}"              # これを過ぎて残っている鍵は、持ち主が生きていなければ外す（秒）
TRIES=3                                     # 鍵を使わない push に先を越されたときの、やり直しの上限
QUEUE="$LOCK.queue"                          # 番号札の置き場（札の名前は着いた時刻〔ナノ秒、19 桁〕-PID）
TOKEN="" CHILD="" RC=0 TICKET=""

say() { echo "[push $(date +%T)] $*"; }
die() { say "止まります：$*"; exit 1; }
field() { sed -n "s/^$1=//p" "$LOCK/owner" 2>/dev/null; }
my_pid() { cat "/proc/$$/winpid" 2>/dev/null || echo $$; } # Git Bash では Windows の PID

# 持ち主のプロセスが生きているか。分からないときは「生きている」とする（外さない側）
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

release() {
  drop_ticket
  [ -n "$TOKEN" ] && [ "$(field token)" = "$TOKEN" ] && rm -rf "$LOCK" && say "鍵を返しました"
  TOKEN=""
}

# 番号札を置く（書いてから名前を付けるので、ほかの人が書きかけの札を読むことはない）
take_ticket() {
  local id
  [ -d "$(dirname "$LOCK")" ] || die "鍵の場所がありません：$LOCK"
  mkdir "$QUEUE" 2>/dev/null || [ -d "$QUEUE" ] || die "番号札の場所を作れません：$QUEUE"
  id="$(date +%s%N)-$(my_pid)"
  printf 'pid=%s\nname=%s\ndir=%s\ntime=%s\n' "$(my_pid)" "$NAME" "$PWD" "$(date '+%F %T')" >"$QUEUE/.$id" &&
    mv "$QUEUE/.$id" "$QUEUE/$id" || die "番号札を置けません：$QUEUE"
  TICKET="$QUEUE/$id"
}

drop_ticket() {
  [ -n "$TICKET" ] && rm -f "$TICKET"
  TICKET=""
}

# 札を着いた順に（名前の時刻は桁が同じなので、文字の順＝時刻の順）
tickets() { ls "$QUEUE" 2>/dev/null | LC_ALL=C sort; }

# 自分より前の、一番前の生きている札（なければ空）。持ち主が死んでいる札は消す（誰が消してもよい）
ahead() {
  local f pid
  for f in $(tickets); do
    [ "$QUEUE/$f" = "$TICKET" ] && return 0
    pid="$(sed -n 's/^pid=//p' "$QUEUE/$f" 2>/dev/null)"
    if [ -n "$pid" ] && ! alive "$pid"; then
      rm -f "$QUEUE/$f" && say "持ち主のいない番号札を消しました（$f）" >&2 # 標準出力は札の名前だけ
      continue
    fi
    [ -e "$QUEUE/$f" ] || continue # 待つ間にほかが消した
    echo "$f"
    return 0
  done
}

# 前の人がいなくなるまで待つ（同じ前の人を待つ間は、1 分に 1 回だけ知らせる）
wait_turn() {
  local t0 last="" f n mins me="${TICKET##*/}"
  t0=$(date +%s)
  while f="$(ahead)" && [ -n "$f" ]; do
    mins=$((($(date +%s) - t0) / 60))
    if [ "$last" != "$f $mins" ]; then
      last="$f $mins"
      n=$(tickets | awk -v me="$me" '$0 == me { exit } { c++ } END { print c + 0 }')
      say "順番を待っています（$mins 分）。前に $n 人、先頭：$(sed -n 's/^name=//p' "$QUEUE/$f" 2>/dev/null)（PID ${f##*-}）"
    fi
    run sleep "$POLL"
  done
}

# プロセスとその子孫の PID（深い方から）。pgrep がなければ自分だけ
tree_of() {
  local c
  if command -v pgrep >/dev/null 2>&1; then
    for c in $(pgrep -P "$1"); do tree_of "$c"; done
  fi
  echo "$1"
}

# 止められたとき：先に子（git push・検査）を止める。鍵を返した後に push が通らないように
stop() {
  trap '' INT TERM HUP
  if [ -n "$CHILD" ]; then
    local w
    w="$(cat "/proc/$CHILD/winpid" 2>/dev/null)"
    if [ -n "$w" ] && command -v taskkill >/dev/null 2>&1; then
      MSYS_NO_PATHCONV=1 taskkill /T /F /PID "$w" >/dev/null 2>&1
    fi
    # Linux など taskkill のない所：子の下の孫（git push・フック・検査）まで止める
    kill -TERM $(tree_of "$CHILD") 2>/dev/null
    wait "$CHILD" 2>/dev/null
  fi
  say "途中で止められました"
  exit "$1"
}

# 子を裏で動かして待つ（表で動かすと、止める合図が子の終わりまで届かない）
run() {
  "$@" &
  CHILD=$!
  wait "$CHILD"
  RC=$?
  CHILD=""
  return "$RC"
}

# 古い鍵を外す。外す人は 1 人だけ（$LOCK.break）。見たときと同じ鍵のままかを、もう一度確かめてから外す
break_stale() {
  mkdir "$LOCK.break" 2>/dev/null || { say "ほかが古い鍵を外しています（続くなら $LOCK.break を確かめてください）"; return; }
  if [ "$(field token)" = "$1" ]; then
    rm -rf "$LOCK"
    say "古い鍵を外しました（持ち主のプロセスはもうありません）"
  fi
  rmdir "$LOCK.break"
}

acquire() {
  local t0 last="" token pid since age who state
  take_ticket
  wait_turn
  t0=$(date +%s)
  while ! mkdir "$LOCK" 2>/dev/null; do
    [ -d "$(dirname "$LOCK")" ] || die "鍵の場所がありません：$LOCK"
    token="$(field token)" pid="$(field pid)" since="$(field since)"
    # 取った直後で持ち主がまだ書かれていないときは、フォルダの時刻を使う
    [ -n "$since" ] || since="$(stat -c %Y "$LOCK" 2>/dev/null)" || continue
    [ -n "$since" ] || continue
    age=$(($(date +%s) - since))
    who="$(field name)（$(field dir)、PID ${pid:-?}）"
    state=fresh
    if [ "$age" -ge "$STALE" ]; then
      if [ -n "$pid" ] && alive "$pid"; then
        state=old-alive
      else
        break_stale "$token"
        continue
      fi
    fi
    # 同じ鍵を待つ間は、1 分に 1 回だけ知らせる
    if [ "$last" != "$token $state $((age / 60))" ]; then
      last="$token $state $((age / 60))"
      say "待っています（$((($(date +%s) - t0) / 60)) 分）。鍵の持ち主：$who、$((age / 60)) 分前から"
      [ "$state" = old-alive ] && say "注意：鍵が古いですが、持ち主は生きているので外しません"
    fi
    run sleep "$POLL"
  done
  TOKEN="$$-$RANDOM$RANDOM-$(date +%s)"
  printf 'token=%s\nname=%s\ndir=%s\npid=%s\nsince=%s\ntime=%s\n' \
    "$TOKEN" "$NAME" "$PWD" "$(my_pid)" "$(date +%s)" "$(date '+%F %T')" >"$LOCK/owner"
  drop_ticket # 鍵を取ったら札は要らない（次の人が鍵の前で待つ）
  say "鍵を取りました（$NAME）"
}

# 自分が触っていないファイルが差分に入っていないか
check_files() {
  local mine="$1" got extra f p ok
  got="$(git diff --name-only --no-renames origin/main HEAD | sort -u)"
  say "push するコミットとファイル："
  git log --format='  %h %s' origin/main..HEAD
  sed 's/^/    /' <<<"$got"
  extra="$(comm -13 <(echo "$mine") <(echo "$got"))"
  [ -z "$extra" ] || die "自分のコミットにないファイルが差分に入っています：$extra"
  [ "${#PATHS[@]}" -gt 0 ] || return 0
  while IFS= read -r f; do
    ok=""
    for p in "${PATHS[@]}"; do
      p="${p%/}"
      [[ "$f" == "$p" || "$f" == "$p"/* ]] && ok=1
    done
    [ -n "$ok" ] || die "指定していないファイルが差分に入っています：$f"
  done <<<"$got"
}

main() {
  NAME="" DRY="" PATHS=()
  while [ $# -gt 0 ]; do
    case "$1" in
      --name) [ $# -ge 2 ] || die "--name の後に名前が要ります"; NAME="$2"; shift ;;
      --dry-run) DRY=1 ;;
      -*) die "知らない指定：$1" ;;
      *) PATHS+=("$1") ;;
    esac
    shift
  done
  cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1
  NAME="${NAME:-$(basename "$PWD")}"
  git diff --quiet HEAD -- || die "コミットしていない変更があります（検査する中身と push する中身が変わる）"
  [ -z "$(git ls-files --others --exclude-standard)" ] || say "注意：git に入っていないファイルがあります（push には入りません）"

  trap release EXIT
  trap 'stop 130' INT
  trap 'stop 143' TERM
  trap 'stop 129' HUP
  acquire

  local i base mine log both
  log="$LOCK/push.log"
  for ((i = 1; i <= TRIES; i++)); do
    run git fetch -q origin main || die "fetch に失敗しました"
    base="$(git merge-base HEAD origin/main)" || die "origin/main とつながっていません"
    mine="$(git log --format= --name-only --no-renames "$base..HEAD" | sort -u)"
    both="$(comm -12 <(echo "$mine") <(git diff --name-only --no-renames "$base" origin/main | sort -u))"
    [ -z "$both" ] || say "注意：main でも変わったファイルです。取り込んだ後の中身を見てください：$(xargs <<<"$both")"
    if ! run git rebase -q origin/main; then
      git rebase --abort
      die "最新の取り込みで、ぶつかりました（手元は元に戻しました）"
    fi
    [ -n "$(git rev-list origin/main..HEAD)" ] || { say "push するコミットはありません"; return 0; }
    check_files "$mine"
    [ -z "$DRY" ] || { say "--dry-run なので、検査と push はしません"; return 0; }
    # 検査は pre-push フックが回す。フックが効いていないリポジトリでは、ここで回す
    if [ "$(git config core.hooksPath)" != ".githooks" ]; then
      run bash tools/check.sh || die "検査が通りませんでした"
    fi
    say "検査と push を始めます（$(git rev-parse --short HEAD)）"
    run bash -c 'set -o pipefail; git push origin HEAD:main 2>&1 | tee "$1"' _ "$log" &&
      { say "push しました（$(git rev-parse --short HEAD)）"; return 0; }
    grep -qE '^ ! \[(remote )?rejected\]' "$log" || die "検査か push が通りませんでした"
    say "ほかの push に先を越されました。取り込み直します（$i/$TRIES）"
  done
  die "$TRIES 回とも先を越されました"
}

# 取り込みでこのファイル自身が変わっても動くように、全部読み込んでから動かす
main "$@"
exit
