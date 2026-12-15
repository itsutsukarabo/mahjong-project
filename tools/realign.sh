#!/usr/bin/env bash
# push の後に、作業フォルダのコミットを最新の main に合わせる（docs/research/DEV_SETUP.md §6.1、オーナー 2026-12-15）。
#   bash tools/realign.sh          # 作業の木がきれいなときだけ。きれいでなければ止まる
#   bash tools/realign.sh --wip    # 書きかけを仮のコミットにしてから合わせ、後で仮のコミットを外す（書きかけは「まだ add していない変更」に戻る）
# push したコミットは、main の上で同じ中身なので rebase が落とし、push の後に足したコミットは残る。
# git stash・rebase --autostash は使わない（stash はリポジトリに 1 つで、同じリポジトリの作業の木どうしで共有されるため）
set -uo pipefail
say() { echo "[realign $(date +%T)] $*"; }
die() { say "止まります：$*"; exit 1; }
WIP=""
case "${1:-}" in
  --wip) WIP=1 ;;
  "") ;;
  *) die "知らない指定：$1" ;;
esac
cd "$(git rev-parse --show-toplevel)" || exit 1
git rev-parse -q --verify HEAD >/dev/null || die "HEAD がありません"
[ -z "$(git rev-parse -q --verify REBASE_HEAD 2>/dev/null)" ] && [ ! -d "$(git rev-parse --git-path rebase-merge)" ] ||
  die "rebase の途中です"
for i in 1 2 3; do
  git fetch -q origin main && break
  [ "$i" = 3 ] && die "fetch に失敗しました"
  sleep 2
done
dirty="$(git status --porcelain)"
if [ -n "$dirty" ] && [ -z "$WIP" ]; then
  die "コミットしていない変更があります（コミットするか、--wip で仮のコミットにしてから合わせてください）"
fi
if [ -n "$dirty" ]; then
  git add -A && git commit -q -m "realign: 書きかけ（仮のコミット。合わせた後に外す）" || die "仮のコミットを作れません"
  say "書きかけを仮のコミットにしました"
fi
if ! git rebase -q origin/main; then
  git rebase --abort
  [ -n "$dirty" ] && git reset -q --mixed HEAD~1
  die "ぶつかりました（元に戻しました）"
fi
[ -n "$dirty" ] && git reset -q --mixed HEAD~1 && say "仮のコミットを外しました（書きかけは add していない変更に戻りました）"
say "合わせました：main の上に $(git rev-list --count origin/main..HEAD) 個のコミット"
