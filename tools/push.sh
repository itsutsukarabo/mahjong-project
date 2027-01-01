#!/usr/bin/env bash
# main への push の順番待ち（オーナー 2026-12-13）。使い方は docs/research/DEV_SETUP.md §6.1。
#   bash tools/push.sh [--name セッションの名前] [--dry-run] [触ったファイル・フォルダ...]
# 案 B（オーナー 2026-12-15）：検査は鍵の外で、セッションごとの push 用の作業フォルダ（$WT_ROOT/<作業フォルダの名前>-<道の印>、
# git worktree）で回す。作業フォルダの HEAD をそこへ取り出し、最新の main に載せ（rebase）→ 差分の確かめ →
# 検査の枠（同時に $MAX_CHECKS 人まで）と空きメモリ（$MEM_KEEP_GB ＋ $CHECK_PEAK_GB × 検査の数 GB 以上）を待って検査（tools/check.sh）→
# 番号札を取って並ぶ → 鍵を取る → main が検査の時から進んでいなければ push（pre-push フックは、検査した中身と同じなら検査を飛ばす）→ 鍵を返す。
# main が進んでいたら、鍵を返して取り込み直し、検査し直す。$TRIES 回目だけは、先に鍵を取って持ったまま検査する（その間は main が進まないので、
# 検査が通れば必ず入る。オーナー 2026-12-16）。検査の間、作業フォルダは書き替えてよい（push するのは起動したときの HEAD）。
# 鍵も検査の枠も着いた順（オーナー 2026-12-14・12-16）：$LOCK.queue/・$LOCK.checks.queue/ に着いた時刻の札を置き、生きている札のうち一番前の人だけが取りに行く。
# 検査の間に空きメモリが $MEM_STOP_MB MB を割ったら、検査を止めて枠・鍵を返し、空くのを待ってやり直す（学習ではなく検査の方を止める。オーナー 2026-12-16）。
# 検査は子のプロセスも含めて低い優先度（Windows の BelowNormal）で回す。検査の時間は 10.7 → 13.2 分、重なった学習の 1 更新は 162 → 107 秒（実測。オーナー 2026-12-17）。
# 検査の記録は回ごとに別のフォルダ（$WT_ROOT/<作業フォルダの名前>-<道の印>.logs/<始めた時刻>-<コミット>-<PID>）に残す。新しい方から $KEEP_LOGS 回ぶん（オーナー 2026-12-17）。
# 鍵を持って枠を待つことはあるが、枠を持って鍵を待つことはない（検査の後、枠を返してから鍵に並ぶ）ので、互いに待ち合って止まることはない。
set -uo pipefail

LOCK="${MJ_PUSH_LOCK:-$HOME/.mj-push-lock}" # リポジトリの外。同じ PC の全部のセッションで共通
POLL="${MJ_PUSH_POLL:-15}"                  # 待つ間隔（秒）
STALE="${MJ_PUSH_STALE:-2400}"              # これを過ぎて残っている鍵は、持ち主が生きていなければ外す（秒）
TRIES=3                                     # main が進んだ・先を越されたときの、取り込み直しの上限（最後の回は鍵を持ったまま検査する）
QUEUE="$LOCK.queue"                          # 番号札の置き場（札の名前は着いた時刻〔ナノ秒、19 桁〕-PID）
CHECKS="$LOCK.checks"                        # 検査の枠（1・2… のフォルダ。中身は持ち主の PID）
CHECKS_QUEUE="$CHECKS.queue"                 # 検査の枠の番号札の置き場（形は $QUEUE と同じ）
MAX_CHECKS="${MJ_PUSH_MAX_CHECKS:-2}"        # 鍵の外で同時に回す検査の数
MEM_KEEP_GB=8                                # 検査の間も残す空きメモリ（D-167）
CHECK_PEAK_GB=11                             # 検査 1 つの一番大きいときのメモリ（実測 11.00 GB。check.sh の回し方を変えたら測り直す。DEV_SETUP §6.2.5）
MEM_STOP_MB=9728                             # 検査の間に空きがこれ（9.5 GB ＝ 8 GB ＋ 余裕 1.5 GB）を割ったら、検査を止める
CHECK_POLL="${MJ_PUSH_CHECK_POLL:-2}"       # 検査の間に空きのメモリを見る間隔（秒。テストは短くする）
MEM_GRACE="${MJ_PUSH_MEM_GRACE:-15}"         # 後から始めた検査がほかにあるとき、先の検査はその検査が止まり空きが戻るのを、空きが減ってからこの秒数だけ待つ（8 GB を割ったら待たない）
MEM_STOPS_MAX=5                              # 空きメモリのために止めてやり直す回数の上限
LOAD_POLL="${MJ_PUSH_LOAD_POLL:-30}"         # 検査の間に PC 全体の負荷を記録する間隔（秒。案 D、オーナー 2026-12-26。DEV_SETUP §6.1）
LOAD_FILE="load.log"                         # 負荷の記録（検査の記録のフォルダの中。1 回 1 行）
LOAD_ID="load.id"                            # Windows の記録のプロセスが書く「PID 起動した時刻」（止める前に確かめる）
DISK_MIN_GB="${MJ_PUSH_DISK_MIN_GB:-12}"     # push 用の作業フォルダのある所の空き。足りなければ止まる（target と .venv で 8 GB くらい）
WT_ROOT="${MJ_PUSH_WT_ROOT:-$HOME/.mj-push-wt}" # push 用の作業フォルダの置き場（セッションの作業フォルダごとに 1 つ、使い回す）
# push 用の作業フォルダの target を 1 回だけ空にする印の値（clean_once）。Cargo.toml の [profile.*] を変えて古い成果物が大きく残るときだけ上げる
CLEAN_EPOCH="o1-2026-12-19"                  # [profile.test] opt-level = 1（DEV_SETUP §6.2.8 の O1、オーナー 2026-12-19）
CHECK_NICE=10                                # 検査の優先度（nice の値。Windows では 5〜14 が BelowNormal、15 以上が Idle）
KEEP_LOGS="${MJ_PUSH_KEEP_LOGS:-20}"         # 残す検査の記録の数（セッションの作業フォルダごと）
LOG_MARK="mj-push-log"                       # push.sh が書いた記録の印（このファイルのあるフォルダだけを消す）
TOKEN="" CHILD="" RC=0 TICKET="" PLACE="" PLACE_ID="" SLOT="" SLOT_SINCE="" WT="" LOW="" LOGS="" LOAD="" LOAD_START=""
# 待った時間（秒。オーナー 2026-12-30）：枠（順番と空きメモリ、うち空きメモリの分）と鍵。検査の記録の mj-push-log に書く。
# LOCK_LOG は、検査の後に鍵を待つ時に、その検査の記録（鍵を取ったら lock_wait= を足す）。鍵を検査の前に取った時（最後の回）は LOCK_WAIT_BEFORE に置き、次の記録に書く
SLOT_WAIT="" MEM_WAIT="" LOCK_LOG="" LOCK_WAIT_BEFORE=""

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

# 終わりの処理：鍵・札・枠を返してから、最後に必ず終わりの 1 行を書く（push.sh の終わりを待つ人の合図。「鍵を返しました」は
# やり直しの前にも出るので合図にならない。DEV_SETUP §6.1、2026-12-18）
on_exit() {
  local rc=$?
  stop_load
  release
  drop_place
  say "終わりました（終了コード $rc）"
}

release() {
  drop_ticket
  drop_slot
  [ -n "$TOKEN" ] && [ "$(field token)" = "$TOKEN" ] && rm -rf "$LOCK" && say "鍵を返しました"
  TOKEN=""
}

# 番号札を $1 に置く（書いてから名前を付けるので、ほかの人が書きかけの札を読むことはない）。持つ札は一度に 1 枚だけ
take_ticket() {
  local id q="$1"
  [ -d "$(dirname "$LOCK")" ] || die "鍵の場所がありません：$LOCK"
  mkdir "$q" 2>/dev/null || [ -d "$q" ] || die "番号札の場所を作れません：$q"
  id="$(date +%s%N)-$(my_pid)"
  printf 'pid=%s\nname=%s\ndir=%s\ntime=%s\n' "$(my_pid)" "$NAME" "$PWD" "$(date '+%F %T')" >"$q/.$id" &&
    mv "$q/.$id" "$q/$id" || die "番号札を置けません：$q"
  TICKET="$q/$id"
}

drop_ticket() {
  [ -n "$TICKET" ] && rm -f "$TICKET"
  TICKET=""
}

# 鍵の順番の場所（オーナー 2026-12-28。CI 52236600981〔12/28 15:05 JST〕の test_three_staggered_push_in_arrival_order）：
# 鍵を取った後に main が進んでいて検査し直す時・先を越された時・空きメモリで検査を止めた時は、鍵は返すが、最初の鍵の札と
# 同じ名前の札を置き直して、検査し直しの間も持つ。前は札を手放して、検査し直しが終わってから新しい札を取ったので、同じく
# 検査し直す後の人が、検査し直しの早く終わった順に抜いた（着いた順にならなかった）。後の人は、この札の前で待つ
keep_place() {
  local q="$QUEUE"
  [ -n "$PLACE_ID" ] || return 0
  mkdir "$q" 2>/dev/null || [ -d "$q" ] || die "番号札の場所を作れません：$q"
  printf 'pid=%s\nname=%s\ndir=%s\ntime=%s\n' "$(my_pid)" "$NAME" "$PWD" "$(date '+%F %T')" >"$q/.$PLACE_ID" &&
    mv -f "$q/.$PLACE_ID" "$q/$PLACE_ID" || die "番号札を置けません：$q"
  PLACE="$q/$PLACE_ID"
}

drop_place() {
  [ -n "$PLACE" ] && rm -f "$PLACE"
  PLACE=""
}

# 自分の札のある置き場の札を着いた順に（名前の時刻は桁が同じなので、文字の順＝時刻の順）
tickets() { ls "${TICKET%/*}" 2>/dev/null | LC_ALL=C sort; }

# 自分より前の、一番前の生きている札（なければ空）。持ち主が死んでいる札は消す（誰が消してもよい）
ahead() {
  local f pid q="${TICKET%/*}"
  for f in $(tickets); do
    [ "$q/$f" = "$TICKET" ] && return 0
    pid="$(sed -n 's/^pid=//p' "$q/$f" 2>/dev/null)"
    if [ -n "$pid" ] && ! alive "$pid"; then
      rm -f "$q/$f" && say "持ち主のいない番号札を消しました（$f）" >&2 # 標準出力は札の名前だけ
      continue
    fi
    [ -e "$q/$f" ] || continue # 待つ間にほかが消した
    echo "$f"
    return 0
  done
}

# 前の人がいなくなるまで待つ（同じ前の人を待つ間は、1 分に 1 回だけ知らせる）。$1 は何の順番か
wait_turn() {
  local t0 last="" f n mins me="${TICKET##*/}" q="${TICKET%/*}"
  t0=$(date +%s)
  while f="$(ahead)" && [ -n "$f" ]; do
    mins=$((($(date +%s) - t0) / 60))
    if [ "$last" != "$f $mins" ]; then
      last="$f $mins"
      n=$(tickets | awk -v me="$me" '$0 == me { exit } { c++ } END { print c + 0 }')
      say "$1順番を待っています（$mins 分）。前に $n 人、先頭：$(sed -n 's/^name=//p' "$q/$f" 2>/dev/null)（PID ${f##*-}）"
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

# ---- Windows でプロセスの木を止める（kill_tree_win。オーナー 2026-12-30。taskkill /T の置き換え）
# taskkill /T（と Git for Windows の terminate_process_tree）は、親の PID の番号（th32ParentProcessID）だけで子をたどる。親が先に終わって
# その番号が別のプロセスに使い回されると、関係のないプロセスまで木に入る（2026-12-29 06:06 ごろに学習の木が消えた件の見込み）。
# ここでは、起動した時刻で親子を照合してから止める（学習の tools/launch_hidden.py の tree・stop と同じ考え方。名前では絞らない）：
#   1. 取る値：全部のプロセスの PID・親の PID・起動した時刻（Win32_Process の ProcessId・ParentProcessId・CreationDate。
#      CreationDate は 1 µs の細かさ。UTC の Ticks で持つ）。根が見つからない・根の起動した時刻が渡された値と違う時は、何も止めない
#   2. たどり方：根から幅優先で、親の PID が木の中の P と同じで、起動した時刻が P と同じか後のものだけを子として足す。P より前に起動したものは、
#      番号が使い回される前の別のプロセスの子なので、たどらない（使い回しで紛れ込むプロセスは、必ずその親より前に起動している）
#   3. 止める順：親から先に 1 つずつ（/T は使わない。葉から止めると、まだ生きている親が次の子を起こす）
#   4. 止める直前の確かめ：その PID のプロセスを開いて（[Diagnostics.Process]::GetProcessById）、起動した時刻を 1 µs に切り捨てた値が
#      1 の値と同じ時だけ、開いたものを止める（Kill。開いたハンドルで止めるので、確かめと止める間に番号が使い回されることはない）
#   5. 見回し：止めた後、木の PID を親に持ち、起動した時刻がその親と同じか後のプロセス（止めている間に生まれた子）があれば、
#      20 回まで、0.2 秒ごとに見回して止める（学習の launch_hidden.py の 56f14f3c と同じ）
#   6. 記録：止めた PID（killed=。1 の起動した時刻を start= に添える）と止めなかった PID（skipped=、訳つき）を 1 行ずつ出す。push.sh はそれを
#      記録の mj-push-log に書く。止めた後にいなくなったかを見る時は、PID と start= の組で見る（番号は使い回されるので。2027-01-01 の配信の落ち）
# 起動した時刻の細かさ（2026-12-30 に手元で測った）：Get-Process は 100 ns、CreationDate は 1 µs。子は親の 3〜10 ms 後に起動していた。
# 使い回しで紛れ込むプロセス X は、元の親が生きている間に起動し、元の親が終わってから、根が同じ番号で起動する。X と根が同じ 1 µs に入ることは
# ないので、「同じか後」で取り違えない（「後」だけにすると、親と同じ 1 µs に起動した本当の子を落とす）
# テスト用（test_push_queue.py）：MJ_KT_FAKE は偽のプロセスの一覧（1 行に「PID 親の PID 起動した時刻」。n 回目の一覧は「MJ_KT_FAKE.n」が
# あればそれ）、止める代わりに MJ_KT_FAKE_KILLS に PID を書く。止める直前の確かめは MJ_KT_FAKE_NOW（同じ形）があればそれで見る。
# MJ_KT_NO_TIME=1 は時刻の照合を外す（/T と同じたどり方。照合が要ることを確かめるテストだけで使う）
KILL_TREE_PS='$ErrorActionPreference = "Continue"
$fake = $env:MJ_KT_FAKE
$noTime = ($env:MJ_KT_NO_TIME -eq "1")
$script:n = 0
function Read-Fake($f) {
  $rows = @()
  foreach ($l in [IO.File]::ReadAllLines($f)) {
    $x = $l.Trim() -split "\s+"
    if ($x.Count -ge 3) { $rows += [pscustomobject]@{ Id = [int]$x[0]; Parent = [int]$x[1]; Ticks = [long]$x[2] } }
  }
  return ,$rows
}
function Get-Snap {
  $script:n++
  if ($fake) {
    $f = "$fake.$($script:n - 1)"
    if (-not (Test-Path -LiteralPath $f)) { $f = $fake }
    return Read-Fake $f
  }
  $rows = @()
  foreach ($c in Get-CimInstance Win32_Process) {
    if ($c.CreationDate) { $rows += [pscustomobject]@{ Id = [int]$c.ProcessId; Parent = [int]$c.ParentProcessId; Ticks = [long]$c.CreationDate.ToUniversalTime().Ticks } }
  }
  return ,$rows
}
# 止める直前の確かめと止める：起動した時刻が $ticks と同じ時だけ止める
function Stop-Checked([int]$id, [long]$ticks) {
  if ($fake) {
    $now = $null
    if ($env:MJ_KT_FAKE_NOW) { $now = (Read-Fake $env:MJ_KT_FAKE_NOW) | Where-Object { $_.Id -eq $id } | Select-Object -First 1 } else { $now = [pscustomobject]@{ Ticks = $ticks } }
    if (-not $now) { return "skipped=$id gone" }
    if ($now.Ticks -ne $ticks) { return "skipped=$id start-time-changed" }
    Add-Content -LiteralPath $env:MJ_KT_FAKE_KILLS -Value "$id" -Encoding ascii
    return "killed=$id start=$ticks"
  }
  try { $p = [Diagnostics.Process]::GetProcessById($id) } catch { return "skipped=$id gone" }
  try {
    $g = [long]$p.StartTime.ToUniversalTime().Ticks
    # 1 µs に切り捨てる（整数で。double で割ると 18 桁の下の桁が丸められて、同じプロセスでも合わない）
    if (($g - ($g % 10)) -ne $ticks) { return "skipped=$id start-time-changed" }
    $p.Kill()
    return "killed=$id start=$ticks"
  } catch {
    $why = $_.Exception.GetType().Name
    try { if ($p.HasExited) { $why = "gone" } } catch {}
    return "skipped=$id $why"
  } finally { $p.Dispose() }
}
$root = [int]$env:MJ_KT_ROOT
$snap = Get-Snap
$r = $snap | Where-Object { $_.Id -eq $root } | Select-Object -First 1
if (-not $r) { "skipped=$root root-gone"; exit 0 }
if ($env:MJ_KT_ROOT_TICKS) {
  $ok = $false
  if ($fake) { $ok = ([long]$env:MJ_KT_ROOT_TICKS -eq $r.Ticks) } else { try { $ok = ((Get-Process -Id $root -ErrorAction Stop).StartTime.Ticks -eq [long]$env:MJ_KT_ROOT_TICKS) } catch { $ok = $false } }
  if (-not $ok) { "skipped=$root root-start-time-differs"; exit 0 }
}
$known = @{}
$known[$r.Id] = $r.Ticks
$order = New-Object System.Collections.ArrayList
[void]$order.Add($r)
$i = 0
while ($i -lt $order.Count) {
  $p = $order[$i]
  foreach ($c in $snap) {
    if ($c.Parent -eq $p.Id -and $c.Id -ne $p.Id -and -not $known.ContainsKey($c.Id) -and ($noTime -or $c.Ticks -ge $p.Ticks)) {
      $known[$c.Id] = $c.Ticks
      [void]$order.Add($c)
    }
  }
  $i++
}
foreach ($c in $order) { Stop-Checked $c.Id $c.Ticks }
for ($k = 0; $k -lt 20; $k++) {
  $late = @()
  foreach ($c in (Get-Snap)) {
    if ($known.ContainsKey($c.Parent) -and -not $known.ContainsKey($c.Id) -and $c.Id -ne $c.Parent -and ($noTime -or $c.Ticks -ge $known[$c.Parent])) { $late += $c }
  }
  if ($late.Count -eq 0) { break }
  foreach ($c in $late) { $known[$c.Id] = $c.Ticks; Stop-Checked $c.Id $c.Ticks }
  if (-not $fake) { Start-Sleep -Milliseconds 200 }
}
'

# $1 の Windows の PID の木を、起動した時刻で照合してから止める（上の 1〜6）。$2 は根の起動した時刻（Get-Process の StartTime.Ticks。
# 分かっている時だけ。違えば何も止めない）、$3 は記録の印。止めた・止めなかった PID は記録（$LOGS/$LOG_MARK）に tree_stop の行で残す
kill_tree_win() {
  local out
  out="$(MJ_KT_ROOT="$1" MJ_KT_ROOT_TICKS="${2:-}" powershell.exe -NoProfile -NonInteractive -Command "$KILL_TREE_PS" </dev/null 2>/dev/null | tr -d '\r')"
  if [ -n "$LOGS" ] && [ -d "$LOGS" ]; then
    sed "/./!d; s/^/tree_stop $3 /" <<<"$out" >>"$LOGS/$LOG_MARK"
  fi
  printf '%s\n' "$out"
}

# 止められたとき：先に子（git push・検査）を止める。鍵を返した後に push が通らないように。
# 止めるのはプロセスの木ごと（Windows は kill_tree_win、CLAUDE.md の PID の決まり）。$CHILD はこの push.sh が起動して、まだ wait で
# 刈り取っていない子なので、根の PID がほかのプロセスに使い回されていることはない（根の起動した時刻で確かめる代わり）。根の下の子は、
# kill_tree_win が起動した時刻で照合してたどる
kill_child() {
  local w
  [ -n "$CHILD" ] || return 0
  w="$(cat "/proc/$CHILD/winpid" 2>/dev/null)"
  if [ -n "$w" ] && command -v powershell.exe >/dev/null 2>&1; then
    kill_tree_win "$w" "" child >/dev/null
  fi
  # Linux など taskkill のない所：子の下の孫（git push・フック・検査）まで止める
  kill -TERM $(tree_of "$CHILD") 2>/dev/null
  wait "$CHILD" 2>/dev/null
  CHILD=""
}

stop() {
  trap '' INT TERM HUP
  stop_load
  kill_child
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

# fetch。同じリポジトリの作業の木どうしで同時に動くと、origin/main の ref の鍵でぶつかることがあるので、3 回までやり直す
fetch_main() {
  local i
  for i in 1 2 3; do
    run git fetch -q origin main && return 0
    [ "$i" = 3 ] || run sleep 2
  done
  return 1
}

# ---- 検査の枠（同時に $MAX_CHECKS 人まで、着いた順）
drop_slot() {
  [ -n "$SLOT" ] && [ "$(cat "$SLOT/pid" 2>/dev/null)" = "$(my_pid)" ] && rm -rf "$SLOT"
  SLOT=""
}

# 枠と空きメモリを一緒に待つ。見るのは札の先頭の人だけなので、2 人が同じ空きを見て同時に始めることはない。メモリを待つ間は枠を持たない
take_slot() {
  local t0 last="" n pid who mins empty others need f why ts mem_since=""
  ts=$(date +%s) MEM_WAIT=0
  mkdir -p "$CHECKS" 2>/dev/null || die "検査の枠の場所を作れません：$CHECKS"
  take_ticket "$CHECKS_QUEUE"
  wait_turn "検査の枠の"
  t0=$(date +%s)
  while :; do
    who="" empty="" others=0
    for ((n = 1; n <= MAX_CHECKS; n++)); do
      if [ ! -d "$CHECKS/$n" ]; then
        empty="${empty:-$n}"
        continue
      fi
      pid="$(cat "$CHECKS/$n/pid" 2>/dev/null)"
      # 書きかけ（pid がまだない）は生きているとみなす。持ち主の死んだ枠は外す
      if [ -n "$pid" ] && ! alive "$pid"; then
        rm -rf "$CHECKS/$n" && say "持ち主のいない検査の枠を外しました（$n）"
        continue 2
      fi
      others=$((others + 1))
      who="$who $(sed -n 's/^name=//p' "$CHECKS/$n/owner" 2>/dev/null)（PID ${pid:-?}）"
    done
    why="検査の枠の空きを待っています"
    if [ -n "$empty" ]; then
      need=$((MEM_KEEP_GB + CHECK_PEAK_GB * (others + 1)))
      f="$(free_mb)"
      [ -n "$f" ] || say "注意：空きメモリを測れませんでした（待たずに検査します）"
      if [ -z "$f" ] || [ "$f" -ge $((need * 1024)) ]; then
        mkdir "$CHECKS/$empty" 2>/dev/null || continue # 先に取られた（古い push.sh など）ので数え直す
        SLOT="$CHECKS/$empty" SLOT_SINCE="$(date +%s%N)"
        printf '%s\n' "$(my_pid)" >"$SLOT/pid"
        printf 'name=%s\ndir=%s\ntime=%s\nsince=%s\n' "$NAME" "$PWD" "$(date '+%F %T')" "$SLOT_SINCE" >"$SLOT/owner"
        drop_ticket # 枠を取ったら札は要らない（次の人が枠の前で待つ）
        [ -z "$mem_since" ] || MEM_WAIT=$((MEM_WAIT + $(date +%s) - mem_since))
        SLOT_WAIT=$(($(date +%s) - ts))
        return 0
      fi
      mem_since="${mem_since:-$(date +%s)}"
      why="空きメモリが ${f} MB で、検査 $((others + 1)) つ目に要る ${need} GB に足りません。空くのを待っています"
    fi
    if [ -z "$empty" ] && [ -n "$mem_since" ]; then # 枠が埋まった：空きメモリを待った分はここまで
      MEM_WAIT=$((MEM_WAIT + $(date +%s) - mem_since)) mem_since=""
    fi
    mins=$((($(date +%s) - t0) / 60))
    [ "$last" = "$mins ${empty:+m}" ] || say "$why（$mins 分）。検査中：${who:-なし}"
    last="$mins ${empty:+m}"
    run sleep "$POLL"
  done
}

# 空きメモリ（MB）。分からないときは空
free_mb() {
  if [ -n "${MJ_PUSH_FREE_MB_FILE:-}" ]; then # テスト用
    cat "$MJ_PUSH_FREE_MB_FILE" 2>/dev/null
  elif [ -r /proc/meminfo ] && grep -q MemAvailable /proc/meminfo && ! command -v powershell.exe >/dev/null 2>&1; then
    awk '/^MemAvailable:/ { print int($2 / 1024) }' /proc/meminfo
  elif command -v powershell.exe >/dev/null 2>&1; then
    powershell.exe -NoProfile -NonInteractive -Command '[int]((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1024)' 2>/dev/null | tr -d '\r'
  fi
}

# 検査の間の見張り用の空き（MB）。2 秒ごとに見るので、PowerShell を起動しない（Git Bash の /proc/meminfo の MemFree は Windows の空きの物理メモリ）
free_mb_fast() {
  if [ -n "${MJ_PUSH_FREE_MB_FILE:-}" ]; then
    cat "$MJ_PUSH_FREE_MB_FILE" 2>/dev/null
  else
    awk '/^MemAvailable:/ { a = $2 } /^MemFree:/ { f = $2 } END { if (a == "") a = f; if (a != "") print int(a / 1024) }' /proc/meminfo 2>/dev/null
  fi
}

# Linux：コミット済み（/proc/meminfo の Committed_AS、MB）。取れなければ ?（テストは MJ_PUSH_COMMIT_MB_FILE で置き換える）
commit_mb_fast() {
  local v=""
  if [ -n "${MJ_PUSH_COMMIT_MB_FILE:-}" ]; then
    v="$(cat "$MJ_PUSH_COMMIT_MB_FILE" 2>/dev/null)"
  else
    v="$(awk '/^Committed_AS:/ { print int($2 / 1024) }' /proc/meminfo 2>/dev/null)"
  fi
  echo "${v:-?}"
}

# Linux：nonpaged pool に当たるものがないので ?（テストは MJ_PUSH_NPOOL_MB_FILE で置き換える。オーナー 2026-12-28）
npool_mb_fast() {
  local v=""
  [ -z "${MJ_PUSH_NPOOL_MB_FILE:-}" ] || v="$(cat "$MJ_PUSH_NPOOL_MB_FILE" 2>/dev/null)"
  echo "${v:-?}"
}

# 自分より後に始めた検査がほかにあるか。since のない枠（古い push.sh）は見張りをしないので、後とはみなさない
newer_check() {
  local d t
  for d in "$CHECKS"/*/; do
    [ "${d%/}" != "$SLOT" ] || continue
    t="$(sed -n 's/^since=//p' "$d/owner" 2>/dev/null)"
    [ -n "$t" ] && [ "$t" -gt "$SLOT_SINCE" ] && return 0
  done
  return 1
}

# この回の検査の記録のフォルダを作り、古い記録を消す。消すのは、記録の置き場の中で、名前の形が合い、push.sh の印（$LOG_MARK）のあるものだけ
new_logs() {
  local root="$WT.logs" d n=0
  LOGS="$root/$(date +%Y%m%d-%H%M%S)-$(git -C "$WT" rev-parse --short HEAD)-$(my_pid)"
  mkdir -p "$LOGS" || die "検査の記録の場所を作れません：$LOGS"
  printf 'name=%s\ncommit=%s\npid=%s\nstart=%s\nslot_wait=%s\nmem_wait=%s\n' "$NAME" "$(git -C "$WT" rev-parse HEAD)" "$(my_pid)" "$(date '+%F %T')" \
    "${SLOT_WAIT:-?}" "${MEM_WAIT:-?}" >"$LOGS/$LOG_MARK"
  # 鍵を検査の前に取った時（最後の回は鍵を持ったまま検査する）は、その待ちもこの記録に書く
  [ -z "$LOCK_WAIT_BEFORE" ] || echo "lock_wait=$LOCK_WAIT_BEFORE before_check" >>"$LOGS/$LOG_MARK"
  LOCK_WAIT_BEFORE=""
  # 名前は時刻で始まるので、文字の逆順＝新しい順
  while IFS= read -r d; do
    [[ "$d" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-f]+-[0-9]+$ ]] && [ -f "$root/$d/$LOG_MARK" ] || continue
    n=$((n + 1))
    [ "$n" -le "$KEEP_LOGS" ] || rm -rf "${root:?}/$d"
  done < <(ls "$root" | LC_ALL=C sort -r)
}

# ---- 検査の間の負荷の記録（案 D、オーナー 2026-12-26）。待ちは増やさない・検査は止めない（取れなくても「取れませんでした」と書くだけ）
# 1 回 1 行：「日時 cpu=PC 全体の % free=空きメモリ MB commit=コミット済み MB npool=nonpaged pool MB top=2 秒の間に CPU を多く使った順に 5 つ〔名前(PID,1 コアを 100 とした %,優先度,作業フォルダの名前)〕
#   mem=作業セットの大きい順に 5 つ〔名前(PID,GB,作業フォルダの名前)〕」（commit・mem はオーナー 2026-12-27。取れなければ ?）
# npool は Windows の nonpaged pool（Win32_PerfRawData_PerfOS_Memory の PoolNonpagedBytes、MB）。ドライバーがメモリを返さず空きが減る時に
#   早く気づくため（2026-12-28 に 25 GB を越えて push の検査が空きを待ったまま進まず、再起動した。オーナー 2026-12-28）。Linux には同じものがないので ?
# 優先度・作業フォルダの名前が読めなければ ?（2026-12-26 の追い足し）。作業フォルダの名前は、コマンドの行と exe の道（なければ親、4 代まで）の
# 中の道を上にたどって、.git のある一番近いフォルダの名前だけ（コマンドの行は記録に写さない）
# Windows は PowerShell の 1 つのプロセスの中で繰り返す（bash で繰り返すと、止める合図が fork の途中に当たったとき、できかけの子が
# 残る。2026-12-26 のテストで残った）。止めるのは、その 1 つを、記録した PID と起動した時刻で確かめてから木ごと
# 関数の塊（PS_LOAD_FUNCS）はテスト（test_push_queue.py）が切り出して直に呼ぶ。終わりは「'」だけの行
PS_LOAD_FUNCS='
# 優先度。読めない・空なら ?
function Prio($p) {
  $v = ""
  try { $v = [string]$p.PriorityClass } catch {}
  if ([string]::IsNullOrWhiteSpace($v)) { return "?" }
  return $v
}
$script:procs = $null
$script:gitc = @{}
# 道 p を上にたどって、.git のある一番近いフォルダの名前。なければ空
function Work([string]$p) {
  try { $d = [IO.Path]::GetFullPath(($p -replace "/", "\")) } catch { return "" }
  for ($i = 0; $i -lt 20 -and $d; $i++) {
    if ($script:gitc.ContainsKey($d)) { $r = $script:gitc[$d] }
    else { $r = [IO.Directory]::Exists($d) -and (Test-Path -LiteralPath (Join-Path $d ".git")); $script:gitc[$d] = $r }
    if ($r) { return (Split-Path -Leaf $d) }
    $d = [IO.Path]::GetDirectoryName($d)
  }
  return ""
}
# プロセスの作業フォルダの名前。コマンドの行の引数の道、exe の道の順に見て、なければ親へ（4 代まで）。取れなければ ?
function Folder($id) {
  try {
    if ($null -eq $script:procs) {
      $script:procs = @{}
      foreach ($q in Get-CimInstance Win32_Process) { $script:procs[[int]$q.ProcessId] = $q }
    }
    $id = [int]$id
    for ($k = 0; $k -lt 4 -and $id -gt 4 -and $script:procs.ContainsKey($id); $k++) {
      $q = $script:procs[$id]
      $cl = [string]$q.CommandLine
      $args1 = $cl -replace "^\s*(`"[^`"]*`"|\S+)", ""
      foreach ($t in @($args1, [string]$q.ExecutablePath)) {
        foreach ($m in [regex]::Matches($t, "(?i)([a-z]:[\\/][^\s`"<>|*?]*)|(?<![\w.])/([a-z])/([^\s`"<>|*?]*)")) {
          if ($m.Groups[1].Success) { $p = $m.Groups[1].Value } else { $p = $m.Groups[2].Value + ":/" + $m.Groups[3].Value }
          $n = Work $p
          if ($n) { return $n }
        }
      }
      $id = [int]$q.ParentProcessId
    }
  } catch {}
  return "?"
}
function Free {
  try {
    if ($env:MJ_PUSH_FREE_MB_FILE) { return ([string](Get-Content -Raw $env:MJ_PUSH_FREE_MB_FILE)).Trim() }
    return [math]::Round((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1KB)
  } catch { return "" }
}
# OS の「コミット済み」（MB）＝ TotalVirtualMemorySize − FreeVirtualMemory（どちらも KB）。取れなければ ?（オーナー 2026-12-27）
function Commit {
  try {
    if ($env:MJ_PUSH_COMMIT_MB_FILE) { return ([string](Get-Content -Raw $env:MJ_PUSH_COMMIT_MB_FILE)).Trim() }
    $o = Get-CimInstance Win32_OperatingSystem
    return [math]::Round(($o.TotalVirtualMemorySize - $o.FreeVirtualMemory) / 1KB)
  } catch { return "?" }
}
# nonpaged pool（MB）。取れなければ ?（オーナー 2026-12-28）
function NPool {
  try {
    if ($env:MJ_PUSH_NPOOL_MB_FILE) { return ([string](Get-Content -Raw $env:MJ_PUSH_NPOOL_MB_FILE)).Trim() }
    return [math]::Round((Get-CimInstance Win32_PerfRawData_PerfOS_Memory).PoolNonpagedBytes / 1MB)
  } catch { return "?" }
}
# 作業セット（WorkingSet64）の大きい順に 5 つ：「名前(PID,GB,作業フォルダの名前)」。取れなければ ?（オーナー 2026-12-27）
function MemTop {
  try {
    $l = (Get-Process | Where-Object { $_.Id -ne 0 } | Sort-Object WorkingSet64 -Descending | Select-Object -First 5 | ForEach-Object { "{0}({1},{2:0.00}GB,{3})" -f $_.ProcessName, $_.Id, ($_.WorkingSet64 / 1GB), (Folder $_.Id) }) -join " "
    if ($l) { return $l }
  } catch {}
  return "?"
}
function Sample {
  if ($env:MJ_LOAD_SAMPLE) {
    $o = (& $env:MJ_LOAD_BASH $env:MJ_LOAD_SAMPLE 2>$null) -join " "
    if ($LASTEXITCODE -ne 0) { throw $o }
    return $o
  }
  $a = @{}
  foreach ($p in Get-Process) { if ($null -ne $p.CPU) { $a[$p.Id] = $p.CPU } }
  Start-Sleep -Seconds 2
  $rows = @()
  foreach ($p in Get-Process) {
    if ($null -ne $p.CPU -and $a.ContainsKey($p.Id) -and $p.Id -ne 0) {
      $d = $p.CPU - $a[$p.Id]
      if ($d -gt 0) { $rows += [pscustomobject]@{ N = $p.ProcessName; I = $p.Id; D = $d; P = (Prio $p) } }
    }
  }
  $cpu = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average
  $script:procs = $null
  $script:gitc = @{}
  $top = ($rows | Sort-Object D -Descending | Select-Object -First 5 | ForEach-Object { "{0}({1},{2}%,{3},{4})" -f $_.N, $_.I, [math]::Round(100 * $_.D / 2), $_.P, (Folder $_.I) }) -join " "
  $mem = MemTop
  return "cpu=$([math]::Round($cpu))% top=$top mem=$mem"
}
'
PS_WATCH='$ErrorActionPreference = "Stop"
$enc = New-Object System.Text.UTF8Encoding($false)
# 自分の PID と起動した時刻（止める人が、同じプロセスかを確かめる）。MJ_LOAD_ID_DELAY（秒）はテスト用：混んだ PC で起動が遅れた形をまねる
if ($env:MJ_LOAD_ID_DELAY) { Start-Sleep -Milliseconds ([int]([double]$env:MJ_LOAD_ID_DELAY * 1000)) }
try { [IO.File]::WriteAllText($env:MJ_LOAD_ID, "$PID $((Get-Process -Id $PID).StartTime.Ticks)", $enc) } catch {}
'"$PS_LOAD_FUNCS"'
while ($true) {
  $t = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
  try {
    $s = [string](Sample)
    if ($s -notmatch "^cpu=\S+ top=") { throw $s }
    $line = $s -replace "^(cpu=\S+) top=", "`$1 free=$(Free)MB commit=$(Commit)MB npool=$(NPool)MB top="
  } catch {
    $m = ([string]$_).Trim()
    if (-not $m) { $m = "出力なし" }
    if ($m.Length -gt 120) { $m = $m.Substring(0, 120) }
    $line = "cpu=? free=$(Free)MB commit=$(Commit)MB npool=$(NPool)MB top=? 取れませんでした（$m）"
  }
  try { [IO.File]::AppendAllText($env:MJ_LOAD_OUT, "$t $line`n", $enc) } catch {}
  Start-Sleep -Milliseconds ([int]([double]$env:MJ_LOAD_POLL * 1000))
}'

# Linux（PowerShell のない所）：1 回分の「cpu=… top=…」を出す。取れなければ 1 を返す（テストは MJ_PUSH_LOAD_SAMPLE で置き換える）
# Linux：プロセスの今のフォルダから上にたどって、.git のある一番近いフォルダの名前。取れなければ ?
work_folder() {
  local d
  d="$(readlink "/proc/$1/cwd" 2>/dev/null)" || d=""
  while [ -n "$d" ] && [ "$d" != / ]; do
    [ -e "$d/.git" ] && { echo "${d##*/}"; return; }
    d="${d%/*}"
  done
  echo "?"
}

load_sample() {
  local a b c d
  if [ -n "${MJ_PUSH_LOAD_SAMPLE:-}" ]; then
    "$MJ_PUSH_LOAD_SAMPLE"
  elif [ -r /proc/stat ]; then
    # /proc/stat を 2 秒あけて 2 回読む。プロセスは ps の %CPU（起動からの平均）と nice
    read -r _ a b c d _ </proc/stat
    local busy=$((a + b + c)) all=$((a + b + c + d))
    sleep 2
    read -r _ a b c d _ </proc/stat
    busy=$((a + b + c - busy)) all=$((a + b + c + d - all))
    [ "$all" -gt 0 ] || return 1
    local top="" pid comm pc ni
    while read -r pid comm pc ni; do
      top+="${top:+ }$comm($pid,${pc%%.*}%,nice $ni,$(work_folder "$pid"))"
    done < <(ps -eo pid=,comm=,pcpu=,ni= --sort=-pcpu 2>/dev/null | head -5)
    # 作業セットの代わりに RSS（KB）の大きい順に 5 つ：「名前(PID,GB,作業フォルダの名前)」
    local mem="" rss
    while read -r pid comm rss; do
      mem+="${mem:+ }$comm($pid,$(awk -v k="$rss" 'BEGIN { printf "%.2f", k / 1048576 }')GB,$(work_folder "$pid"))"
    done < <(ps -eo pid=,comm=,rss= --sort=-rss 2>/dev/null | head -5)
    echo "cpu=$((100 * busy / all))% top=$top mem=${mem:-?}"
  else
    return 1
  fi
}

load_watch() {
  local line
  while :; do
    if line="$(load_sample 2>/dev/null)" && [[ "$line" =~ ^cpu=[^\ ]+\ top= ]]; then
      line="${line%% top=*} free=$(free_mb_fast)MB commit=$(commit_mb_fast)MB npool=$(npool_mb_fast)MB top=${line#* top=}"
    else
      line="cpu=? free=$(free_mb_fast)MB commit=$(commit_mb_fast)MB npool=$(npool_mb_fast)MB top=? 取れませんでした（$(printf '%s' "${line:-出力なし}" | tr '\n' ' ' | cut -c1-120)）"
    fi
    echo "$(date '+%F %T') $line" >>"$LOGS/$LOAD_FILE"
    sleep "$LOAD_POLL"
  done
}

# 起動した時刻（/proc/<PID>/stat の 22 番目の欄。Linux の bash の記録で使う）
start_time() { cut -d' ' -f22 "/proc/$1/stat" 2>/dev/null; }

# Windows のプロセスの起動した時刻（Ticks）。分からなければ空
win_start_ticks() {
  powershell.exe -NoProfile -NonInteractive -Command "try { (Get-Process -Id $1).StartTime.Ticks } catch { '' }" 2>/dev/null | tr -d '\r\n '
}

LOAD_WIN=""
start_load() {
  rm -f "$LOGS/$LOAD_ID"
  if command -v powershell.exe >/dev/null 2>&1 && command -v cygpath >/dev/null 2>&1; then
    LOAD_WIN=1
    MJ_LOAD_OUT="$(cygpath -w "$LOGS/$LOAD_FILE")" MJ_LOAD_ID="$(cygpath -w "$LOGS/$LOAD_ID")" MJ_LOAD_POLL="$LOAD_POLL" MJ_LOAD_ID_DELAY="${MJ_PUSH_LOAD_ID_DELAY:-}" \
      MJ_LOAD_SAMPLE="${MJ_PUSH_LOAD_SAMPLE:+$(cygpath -w "$MJ_PUSH_LOAD_SAMPLE")}" MJ_LOAD_BASH="$(cygpath -w "$BASH")" \
      powershell.exe -NoProfile -NonInteractive -Command "$PS_WATCH" </dev/null >/dev/null 2>&1 &
    LOAD=$!
    # PID と起動した時刻は、PowerShell が起動してから自分で load.id に書く（bash の $! の起動した時刻は、起動の後で変わるので使わない）
    echo "load_pid=$LOAD load_id=$LOAD_ID" >>"$LOGS/$LOG_MARK"
  else
    LOAD_WIN=""
    load_watch &
    LOAD=$!
    LOAD_START="$(start_time "$LOAD")"
    if [ -n "$LOAD_START" ]; then
      echo "load_pid=$LOAD load_start=$LOAD_START" >>"$LOGS/$LOG_MARK"
    else
      echo "$(date '+%F %T') 取れませんでした（負荷の記録の起動した時刻が読めません。この回の記録は止めます）" >>"$LOGS/$LOAD_FILE"
      kill -TERM "$LOAD" 2>/dev/null
      wait "$LOAD" 2>/dev/null
      LOAD=""
    fi
  fi
}

# 自分が起動した記録のプロセスだけを、記録した PID と起動した時刻で確かめてから、木ごと止める
# 終わりを待つのは LOAD_STOP_WAIT 秒まで（出口のない wait にしない。2026-12-27：Idle の PowerShell の起動が遅れて load.id が
# まだない時に、止めないまま wait で待ち続け、push.sh のテスト test_low_memory_while_holding_the_lock_returns_the_lock が 180 秒を越えた。対戦の o53）
LOAD_STOP_WAIT="${MJ_PUSH_LOAD_STOP_WAIT:-20}"
stop_load() {
  local w="" t="" now kw="" end
  [ -n "$LOAD" ] || return 0
  if [ -n "$LOAD_WIN" ]; then
    # PowerShell がまだ load.id を書いていなければ、10 秒まで待つ（起動に 1〜2 秒、混んだ PC の Idle では、もっとかかる）。
    # 回数ではなく時刻で区切る（Idle では sleep 0.2 の 1 回が 0.2 秒より長い）
    end=$((SECONDS + 10))
    while [ ! -s "$LOGS/$LOAD_ID" ] && [ "$SECONDS" -lt "$end" ] && kill -0 "$LOAD" 2>/dev/null; do
      sleep 0.2
    done
    read -r w t <"$LOGS/$LOAD_ID" 2>/dev/null
    if [ -n "$w" ] && [ -n "$t" ] && [ "$(win_start_ticks "$w")" = "$t" ]; then
      kill_tree_win "$w" "$t" load >/dev/null
      echo "load_stopped=$w" >>"$LOGS/$LOG_MARK"
    elif kill -0 "$LOAD" 2>/dev/null; then
      # load.id がまだない・合わない：$LOAD は自分が起動して、まだ wait していない子なので、その番号はほかのプロセスに使い回されていない。
      # その子の Windows の PID（/proc/<PID>/winpid）で木ごと止める
      kw="$(cat "/proc/$LOAD/winpid" 2>/dev/null)"
      if [ -n "$kw" ]; then
        kill_tree_win "$kw" "" load >/dev/null
        echo "load_stopped=$kw by=child" >>"$LOGS/$LOG_MARK"
      else
        kill -KILL "$LOAD" 2>/dev/null
        echo "load_stopped=$LOAD by=kill" >>"$LOGS/$LOG_MARK"
      fi
    fi
  else
    now="$(start_time "$LOAD")"
    if [ -n "$now" ] && [ "$now" = "$LOAD_START" ]; then
      kill -TERM $(tree_of "$LOAD") 2>/dev/null
    elif [ -n "$now" ]; then
      say "注意：負荷の記録のプロセス（PID $LOAD）の起動した時刻が記録と違うので、止めませんでした"
    fi
  fi
  # 終わるのを、区切りを付けて待つ（終わった子は kill -0 で「ない」になる。Git Bash・Linux とも）
  end=$((SECONDS + LOAD_STOP_WAIT))
  while kill -0 "$LOAD" 2>/dev/null && [ "$SECONDS" -lt "$end" ]; do
    sleep 0.2
  done
  if kill -0 "$LOAD" 2>/dev/null; then
    say "注意：負荷の記録のプロセス（PID $LOAD）が ${LOAD_STOP_WAIT} 秒で終わらないので、待たずに進みます（$LOGS/$LOAD_ID）"
  else
    wait "$LOAD" 2>/dev/null
  fi
  LOAD="" LOAD_START=""
}

# 検査が落ちたときの報告：終わりの前の 3 回と、CPU が一番高かった回
load_report() {
  local f="$LOGS/$LOAD_FILE"
  [ -s "$f" ] || { say "検査の間の負荷：記録がありません（$f）"; return 0; }
  say "検査の間の負荷（$f、${LOAD_POLL} 秒ごと。CPU は PC 全体、top は 2 秒の間に CPU を多く使ったプロセス〔名前(PID,1 コアを 100 とした %,優先度,作業フォルダの名前)〕、commit は OS のコミット済み、mem は作業セットの大きいプロセス〔名前(PID,GB,作業フォルダの名前)〕）："
  say "  終わりの前の 3 回："
  tail -n 3 "$f" | sed 's/^/    /'
  say "  CPU が一番高かった回："
  awk 'match($0, / cpu=[0-9]+%/) { v = substr($0, RSTART + 5, RLENGTH - 6) + 0; if (best == "" || v > max) { max = v; best = $0 } } END { if (best != "") print "    " best; else print "    （数字の取れた回がありません）" }' "$f"
}

# 検査を回し、空きメモリを見張る。足りなくなったら検査だけを木ごと止めて LOW に空き（MB）を入れ、1 を返す。
# 2 つ同時のときは後から始めた方が先に止まる（両方が一度に止まらないように）
run_check() {
  local f since="" newer="" seen="" up
  LOW=""
  new_logs
  # nice は今の値に足すので、もう下がっている所から起動しても Idle まで下がらないよう、差だけ足す
  up=$((CHECK_NICE - $(nice)))
  [ "$up" -ge 0 ] || up=0
  # 止められたときに子ごと止められるよう、$CHILD に直に置く（サブシェルにしない）
  # 画面に出す分は check.log にも写す（パイプでつなぐと、残った子がパイプを持っている間ずっと待つので、プロセス置換で）
  # 取り込んだ main の番号を MJ_CHECK_BASE で渡す。check.sh は、それと HEAD の差分から回す段を選ぶ（案 A、オーナー 2026-12-30。tools/check_select.py）
  MJ_CHECK_LOGS="$LOGS" MJ_CHECK_BASE="$(git -C "$WT" rev-parse origin/main)" nice -n "$up" \
    bash -c 'cd "$1" && exec bash tools/check.sh > >(tee "$MJ_CHECK_LOGS/check.log") 2>&1' _ "$WT" &
  CHILD=$!
  start_load
  while kill -0 "$CHILD" 2>/dev/null; do
    sleep "$CHECK_POLL"
    f="$(free_mb_fast)"
    # 後の検査が最後に見えた時刻。空きが減っていない時も毎回見る（後の検査が先に減りを見て止まり、枠を返した後に、
    # こちらが初めて減りを見ることがある。CI 50976206568、2026-12-22 に両方が止まった）
    ! newer_check || seen="$(date +%s)"
    # テスト用（オーナー 2026-12-31 の 7）：見張りが見た空きと、後の検査を見た時刻を 1 回ごとに書く。テストは秒数でなく、この行の数を待つ
    [ -z "${MJ_PUSH_WATCH_TRACE:-}" ] || echo "f=$f seen=${seen:-}" >>"$MJ_PUSH_WATCH_TRACE"
    if [ -z "$f" ] || [ "$f" -ge "$MEM_STOP_MB" ]; then
      since="" newer=""
      continue
    fi
    since="${since:-$(date +%s)}"
    # 後の検査が止まって枠を返した後も、同じ空きの減りの間は待つ（止めた検査の分の空きが戻るまで。2026-12-18、両方が止まった）
    # 減りを見た時に、後の検査が MEM_GRACE 秒の内に見えていれば「後の検査がいる」とみなす
    [ -n "$newer" ] || [ -z "$seen" ] || [ $(($(date +%s) - seen)) -ge "$MEM_GRACE" ] || newer=1
    if [ "$f" -ge $((MEM_KEEP_GB * 1024)) ] && [ -n "$newer" ] && [ $(($(date +%s) - since)) -lt "$MEM_GRACE" ]; then continue; fi
    kill -0 "$CHILD" 2>/dev/null || break # もう終わっている
    LOW="$f"
    kill_child
    stop_load
    echo "end=$(date '+%F %T') stopped (free $f MB)" >>"$LOGS/$LOG_MARK"
    return 1
  done
  wait "$CHILD"
  RC=$?
  CHILD=""
  stop_load
  echo "end=$(date '+%F %T') rc=$RC" >>"$LOGS/$LOG_MARK"
  [ -z "$TOKEN" ] && LOCK_LOG="$LOGS" # この後に鍵を待つなら、その待ちをこの記録に書く（鍵をもう持っていれば待たない）
  return "$RC"
}

# ---- push 用の作業フォルダ（git worktree。セッションの作業フォルダごとに 1 つ、使い回す）
wt_path() {
  local h
  h="$(printf '%s' "$1" | git hash-object --stdin | cut -c1-8)"
  echo "$WT_ROOT/$(basename "$1")-$h"
}

wt_prepare() {
  local common mine avail
  WT="$(wt_path "$PWD")"
  mkdir -p "$WT_ROOT" || die "push 用の作業フォルダの置き場を作れません：$WT_ROOT"
  avail="$(df -Pk "$WT_ROOT" 2>/dev/null | awk 'NR == 2 { print int($4 / 1048576) }')"
  if [ -n "$avail" ] && [ "$avail" -lt "$DISK_MIN_GB" ]; then
    die "ディスクの空きが ${avail} GB で、push 用の作業フォルダに要る ${DISK_MIN_GB} GB に足りません（$WT_ROOT）"
  fi
  mine="$(cd "$(git rev-parse --git-common-dir)" && pwd -P)"
  if [ -e "$WT" ]; then
    common="$(cd "$WT" 2>/dev/null && cd "$(git rev-parse --git-common-dir 2>/dev/null)" 2>/dev/null && pwd -P)"
    # ほかのリポジトリのもの・壊れたものは消さない（自分が作ったと確かめられないので、止まって知らせる）
    [ "$common" = "$mine" ] || die "push 用の作業フォルダの場所に、このリポジトリのものでないフォルダがあります：$WT（中を確かめて移してください）"
    say "push 用の作業フォルダを使います：$WT"
  else
    # 自分の場所 $WT の記録だけが残っている（フォルダを消した後）時は、その場所だけを add -f で作り直す。共有の git の掃除
    # （git worktree prune）はしない：ほかの作業の木の記録に触るため（SESSION_RULES 8 版 §6、Q-フィーバー-17 の答え）。
    # -f が許すのは「記録だけが残っている場所」の上書きだけ（--detach なので、枝の重なりには関わらない）
    local force="" rec
    rec="$(cd "$WT_ROOT" && { pwd -W 2>/dev/null || pwd -P; })/$(basename "$WT")"
    if git worktree list --porcelain | tr -d '\r' | grep -qixF "worktree $rec"; then
      force="-f"
      say "push 用の作業フォルダの記録だけが残っています。その場所だけを作り直します：$WT"
    fi
    # 同じリポジトリのほかの作業の木が同時に作業フォルダを作っていると、その作りかけの記録（.git/worktrees/<名前>/ の中身がまだ空の
    # commondir）を読んで add が落ちる（fatal: failed to read ...commondir。2026-12-27 18:43 の検査の test_two_worktrees_...）。
    # 自分の作業フォルダがまだできていない時だけ、少し待って作り直す。できかけで残っていたら、自分が作ったと確かめられないので止まる
    local try
    for try in 1 2 3 4 5; do
      run git worktree add -q $force --detach "$WT" HEAD && break
      [ ! -e "$WT" ] && [ "$try" -lt 5 ] || die "push 用の作業フォルダを作れません：$WT"
      say "push 用の作業フォルダを作れませんでした（${try} 回目。同じリポジトリのほかの作業の木が、同時に作業フォルダを作っているところかもしれません）。1 秒後にもう一度作ります"
      sleep 1
    done
    say "push 用の作業フォルダを作りました：$WT（次からも使います）"
  fi
}

# push 用の作業フォルダの target を、CLEAN_EPOCH ごとに 1 回だけ空にする（組み立ての設定が変わると、古い成果物は cargo が消さずに残り、
# 1 つあたり約 4 GB 増える。DEV_SETUP §6.2.8 の O1）。印は $WT.clean（push.sh が作る）。取り出した中身がまだ O1 の前なら空にしない
clean_once() {
  local mark="$WT.clean"
  [ "$(cat "$mark" 2>/dev/null)" != "$CLEAN_EPOCH" ] || return 0
  grep -q '^\[profile\.test\]' "$WT/Cargo.toml" 2>/dev/null || return 0
  if [ -d "$WT/target" ]; then
    say "組み立ての設定が変わったので、push 用の作業フォルダの target を 1 回だけ空にします（$CLEAN_EPOCH。この回の組み立ては全部やり直しになります）"
    rm -rf "${WT:?}/target" || die "push 用の作業フォルダの target を消せません：$WT/target"
  fi
  echo "$CLEAN_EPOCH" >"$mark"
}

# 検査した中身の印（pre-push フックが見る）。検査の前と後で push 用の作業フォルダに git に入っていない変更がないときだけ書く
stamp_file() { echo "$(git -C "$WT" rev-parse --absolute-git-dir)/mj-checked-tree"; }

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
  local t0 last="" token pid since age who state ta
  ta=$(date +%s)
  if [ -n "$PLACE" ] && [ -e "$PLACE" ]; then
    TICKET="$PLACE" # 検査し直しの間も持っていた場所で待つ（keep_place）
    PLACE=""
  else
    PLACE=""
    take_ticket "$QUEUE"
  fi
  PLACE_ID="${PLACE_ID:-${TICKET##*/}}" # 最初の鍵の札の名前（着いた時刻）
  wait_turn "鍵の"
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
  if [ -n "$LOCK_LOG" ] && [ -d "$LOCK_LOG" ]; then
    echo "lock_wait=$(($(date +%s) - ta))" >>"$LOCK_LOG/$LOG_MARK"
  else
    LOCK_WAIT_BEFORE=$(($(date +%s) - ta))
  fi
  LOCK_LOG=""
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

# 最新の main を取り込み、差分を確かめる（push 用の作業フォルダで。セッションの作業フォルダには触らない）。$head を受け取り、$base を決める。
# push するコミットがなければ 1 を返す
prepare() {
  local mine both
  base="$(git rev-parse origin/main)"
  git -C "$WT" reset -q --hard && git -C "$WT" clean -fdq && git -C "$WT" checkout -q --detach "$head" ||
    die "push 用の作業フォルダに取り出せません：$WT"
  mine="$(git log --format= --name-only --no-renames "$(git merge-base "$head" "$base")..$head" | sort -u)"
  both="$(comm -12 <(echo "$mine") <(git diff --name-only --no-renames "$(git merge-base "$head" "$base")" "$base" | sort -u))"
  [ -z "$both" ] || say "注意：main でも変わったファイルです。取り込んだ後の中身を見てください：$(xargs <<<"$both")"
  if ! run git -C "$WT" rebase -q "$base"; then
    git -C "$WT" rebase --abort
    die "最新の取り込みで、ぶつかりました（作業フォルダはそのままです。手元で取り込んでから push し直してください）"
  fi
  [ -n "$(git -C "$WT" rev-list "$base..HEAD")" ] || return 1
  cd "$WT" && check_files "$mine" && cd "$SRC" || exit 1
}

main() {
  trap on_exit EXIT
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
  SRC="$PWD"
  NAME="${NAME:-$(basename "$PWD")}"
  local head i base stamp log checked stops=0
  head="$(git rev-parse HEAD)" || die "HEAD がありません"
  # push するのは起動したときの HEAD のコミットだけ。作業フォルダの変更・この後のコミットは入らない（検査の間も作業を続けてよい）
  git diff --quiet HEAD -- || say "注意：コミットしていない変更があります（push には入りません）"
  [ -z "$(git ls-files --others --exclude-standard)" ] || say "注意：git に入っていないファイルがあります（push には入りません）"

  trap 'stop 130' INT
  trap 'stop 143' TERM
  trap 'stop 129' HUP
  wt_prepare
  log="$WT_ROOT/$(basename "$WT").push.log"

  for ((i = 1; i <= TRIES; i++)); do
    # ---- 取り込み・差分の確かめ・検査。最後の回だけは鍵を持ったまま、ほかは鍵の外で
    if [ "$i" = "$TRIES" ] && [ -z "$DRY" ]; then
      say "$TRIES 回目なので、鍵を取ってから、持ったまま検査します（その間、ほかの push は待ちます）"
      acquire
    fi
    fetch_main || die "fetch に失敗しました"
    prepare || { say "push するコミットはありません"; return 0; }
    [ -z "$DRY" ] || { say "--dry-run なので、検査と push はしません"; return 0; }
    stamp="$(stamp_file)"
    rm -f "$stamp"
    take_slot
    # 枠・メモリを待つ間に main が進んでいたら、検査の前に取り込み直す（古い main の上の検査は、通っても push できない）
    fetch_main || die "fetch に失敗しました"
    if [ "$(git rev-parse origin/main)" != "$base" ]; then
      say "待っている間に main が進んだので、検査の前に取り込み直します"
      prepare || { say "push するコミットはありません"; return 0; }
    fi
    clean_once
    say "検査を始めます（$(git -C "$WT" rev-parse --short HEAD)、鍵$([ -n "$TOKEN" ] && echo を持ったまま || echo の外)。$WT）"
    checked="$(git -C "$WT" rev-parse "HEAD^{tree}")"
    [ -z "$(git -C "$WT" status --porcelain)" ] || checked=""
    if ! run_check; then
      [ -n "$LOW" ] || { load_report; die "検査が通りませんでした（記録：$LOGS）"; }
      stops=$((stops + 1))
      [ "$stops" -le "$MEM_STOPS_MAX" ] || die "空きメモリが足りず、検査を $stops 回止めました（空き ${LOW} MB）"
      say "空きメモリが ${LOW} MB に減ったので、検査を止めました（$stops 回目）。枠と鍵を返し、空くのを待って検査し直します"
      [ -z "$TOKEN" ] || keep_place
      release
      i=$((i - 1)) # main が進んだ回数には数えない
      continue
    fi
    [ -n "$(git -C "$WT" status --porcelain)" ] && checked=""
    drop_slot
    [ -n "$checked" ] && echo "$checked" >"$stamp"

    # ---- 鍵の中：main が検査の時のままなら push するだけ
    [ -n "$TOKEN" ] || acquire
    fetch_main || die "fetch に失敗しました"
    if [ "$(git rev-parse origin/main)" != "$base" ]; then
      keep_place # 札を置いてから言う（言葉が出た時には札がある）
      say "検査の間に main が進みました。鍵を返して、取り込み直して検査し直します（$i/$TRIES）。鍵の順番の場所は残してあります"
      release
      continue
    fi
    say "push します（$(git -C "$WT" rev-parse --short HEAD)）"
    if run bash -c 'cd "$1" && set -o pipefail && git push origin HEAD:main 2>&1 | tee "$2"' _ "$WT" "$log"; then
      say "push しました（$(git -C "$WT" rev-parse --short HEAD)）"
      say "作業フォルダのコミットを main に合わせるには：bash tools/realign.sh（書きかけがあれば --wip。push したコミットは同じ中身なので消え、この後に足したコミットは残ります。git stash は使いません）"
      return 0
    fi
    grep -qE '^ ! \[(remote )?rejected\]' "$log" || die "検査か push が通りませんでした"
    keep_place # 札を置いてから言う（言葉が出た時には札がある）
    say "ほかの push に先を越されました。鍵を返して、取り込み直します（$i/$TRIES）。鍵の順番の場所は残してあります"
    release
  done
  die "$TRIES 回とも main が進みました（または先を越されました）"
}

# 取り込み・検査の間の書き替えでこのファイル自身が変わっても動くように、全部読み込んでから動かす。
# exit は同じ行に置く（bash は main が終わってから次の行を読むので、別の行だと、書き替えた後のずれた位置を読む。2026-12-16）
# テストが関数だけを読み込む時（MJ_PUSH_LIB=1 で source する）は、main を回さずに戻る
[ -z "${MJ_PUSH_LIB:-}" ] || return 0
main "$@"; exit
