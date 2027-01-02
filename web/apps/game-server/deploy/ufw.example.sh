# 貸しサーバーのファイアウォールの例（docs/spec/GAME_SERVER_GUIDE.md §2.4・§2.5 の 3）。台本としては動かさず、読んでから 1 行ずつ手で打つ。
# 開けるのは 22（SSH、家の IP だけ：D2、オーナー 2026-12-31）・80・443（Caddy）だけ。Node の 8800 は 127.0.0.1 だけで待ち受けるので開けない
#
# 打つ前に（GUIDE §2.5 の 0。絞った後で家の IP が変わると、SSH では入れなくなる）：
#   1. 貸しサーバーの会社の管理の画面の「コンソール」（ブラウザの中の窓）を開き、利用者の名前とコンソール用のパスワードで入れることを確かめる
#   2. そのコンソールを開いたまま、下を打つ（SSH の窓が切れても、コンソールから直せる）
#   3. 打った後、**別の窓で** SSH で入れることを確かめてから、コンソールを閉じる
# 家の IP が変わった時：コンソールから入り、新しい IP の allow を足してから、古い IP の行を `sudo ufw delete allow from <古い家の IP> to any port 22 proto tcp` で消す
#
# 先に SSH を許してから有効にする（逆にすると、今の SSH が切れて入れなくなる）
sudo ufw default deny incoming
sudo ufw default allow outgoing
# <家の IP> は自分の家の今の IP に替える（この台本の写しにも git にも、本物の IP を書かない）
sudo ufw allow from <家の IP> to any port 22 proto tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status verbose
