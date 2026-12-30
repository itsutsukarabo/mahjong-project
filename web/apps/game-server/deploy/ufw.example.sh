# 貸しサーバーのファイアウォールの例（docs/spec/GAME_SERVER_GUIDE.md §2.4・§2.5 の 3）。台本としては動かさず、読んでから 1 行ずつ手で打つ。
# 開けるのは 22（SSH）・80・443（Caddy）だけ。Node の 8800 は 127.0.0.1 だけで待ち受けるので開けない
# 先に SSH を許してから有効にする（逆にすると、今の SSH が切れて入れなくなる）
sudo ufw default deny incoming
sudo ufw default allow outgoing
# SSH を自分の家の IP だけにするなら、下の行の代わりに：sudo ufw allow from <家の IP> to any port 22 proto tcp
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status verbose
