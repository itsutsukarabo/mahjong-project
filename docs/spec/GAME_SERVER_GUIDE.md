# GAME_SERVER_GUIDE — 友人に渡す前の手順書（家の LAN の試しと、貸しサーバーに置く）

状態：案（2026-12-30、対戦のセッション。オーナーの頼み 2026-12-30 21:40 の項目 6）。**文書と例のファイルだけ**。契約・登録・外とのつなぎはしていない。
値段は書かない（「調べて確かめる」）。会社は比べの表にだけ出し、どれかを選ばない（選ぶのはオーナー）。

まとめた元：GAME_UI §10.2.2（置く所の案）・§10.2.2b（オーナーがすること）・§10.2.2c（大きさの見積もり、手元で測った値）・§10.2.11・§10.2.15（外に置く準備・置く手順）・§10.2.16（家の中の 2 台）・§10.2.19（学習した AI）・§10.2.20（対局の記録）、
`docs/spec/GAME_LAN_TRIAL.md`（家の中で試す手順書）、`web/apps/game-server/.env.example`・`deploy/Caddyfile.example`・`deploy/mj-game.service`・`deploy/pack.mjs`・`deploy/release.mjs`・`deploy/lan.mjs`、`src/config.ts`（47〜66 行の環境の変数）。

## 1. 家の LAN で 2 台の試し（契約の前）

**手順書は今の `docs/spec/GAME_LAN_TRIAL.md` のまま使う**（PC 2 台 ＋ iPhone、3 人で 1 卓。lan.mjs の check・start・status・stop、窓・切れて戻る・AI・記録・結果の表まで）。この文書では新しく書かない。
2 台だけ（PC 1 台 ＋ スマホ 1 台など）で試す時の違い：

- 卓の 3 つ目の席は AI（RuleBot か学習した AI）にする。人の席は 2 つ（GAME_LAN_TRIAL §3 の 3 人目の手順を飛ばす）
- 1 台目の PC で 2 つのブラウザ（ふつうの窓とシークレットの窓）を開けば、1 台で 2 人も試せる（同じブラウザの 2 つのタブは、席の鍵を覚える所が同じなので使わない［推測。席の鍵は localStorage］）
- lan.mjs の守り（待ち受けるのは家の LAN の住所 1 つだけ・ネットワークがプライベートの時だけ・起動のたびに 16 字以上の合言葉・終わったら記録した PID で止める・配信のサーバーは 127.0.0.1 のまま）は変わらない（GAME_UI §10.2.16）
- 終わったら `node web/apps/game-server/deploy/lan.mjs stop`。合言葉はどこにも残らない

## 2. 貸しサーバーに置く

### 2.1 形

- 外からは Caddy（80・443 番、TLS）だけが受け、同じ機械の中の Node（`127.0.0.1:8800`）に渡す。画面と `/ws` は同じ名前の所から出る（GAME_UI §10.2.15）
- 友人に渡すのは `https://<名前>/` と、部屋の招待の URL
- サーバーには学習のフォルダ・`runs/`・exports を写さない。モデルは配る写しだけ（GAME_UI §10.2.2b の最後、§10.2.19）

### 2.2 大きさの見積もり

手元で測った値（GAME_UI §10.2.2c の表。Windows 11・Ryzen 9 9900X・Node v24.18.0、`bench/bench.mjs`）からの見積もり：

| 形 | メモリ（Node の中、測った値） | 見積もり |
|---|---|---|
| RuleBot だけ・10 卓 | 一番高い所 81 MB | 卓の数ではほとんど増えない（1 卓 0.1 MB ほど） |
| 学習した AI 2 席・10 卓 | 一番高い所 192 MB（242 MB） | 1 つ目のモデルで ＋140〜190 MB、違うモデル 2 つ目で ＋30〜40 MB |
| OS（Ubuntu の最小の形）＋ Caddy | 未実測 | 200〜300 MB［推測］ |

- **1 GB で足りる見込み**（モデル 1〜2 つ・同時に数卓）。2 GB が要るのは、モデルを 3 つ以上同時に読む・サーバーの上でビルドする時（GAME_UI §10.2.2c の推奨）［推測。Linux の上ではまだ測っていない］
- CPU：学習した AI の 1 判断 40〜47 ms（1 スレッド）。人が打つ卓は 1 卓で 1 コアの 0.5〜1 % ほど［推測］。1〜2 コアで足りる見込み
- 包んだファイル 11.4 MB、起動した直後の RSS 68〜69 MB（WSL の Ubuntu 24.04、2026-12-16 に測った値）
- `mj-game.service` はメモリを 600 MB までに絞る（`MemoryMax=600M`）

### 2.3 会社の比べ（選ばない。値段は「調べて確かめる」）

| 見ること | 国内の VPS（例：さくらの VPS・ConoHa VPS など） | 海外のクラウドの小さな機械（例：AWS Lightsail・Vultr など） | 家の PC ＋ トンネル（例：Cloudflare Tunnel など） |
|---|---|---|---|
| 月の値段 | 調べて確かめる | 調べて確かめる | 調べて確かめる |
| 定額か（使った分だけ払う形か） | 調べて確かめる | 調べて確かめる（使った分の形なら上限の設定が要る：GAME_UI §10.2.2b の 4） | — |
| 転送量の追加の料金 | 調べて確かめる | 調べて確かめる | 調べて確かめる |
| 置き場所（日本の中か） | 調べて確かめる | 調べて確かめる | 家 |
| 1 GB・1〜2 コアの形があるか・後から大きくできるか | 調べて確かめる | 調べて確かめる | — |
| Ubuntu 24.04 を選べるか | 調べて確かめる | 調べて確かめる | — |
| 家の IP を出さないか | 出さない | 出さない | 出さない（トンネルの会社の名前で受ける） |
| 学習の PC と切り離せるか | 切り離せる | 切り離せる | 同じ PC（D-167 の空き 8 GB に響く。GAME_UI §10.2.2 の案 T） |

名前（ドメイン）：登録の会社・値段・WHOIS の代理（家の住所・本名を公開の情報に出さない設定）があるかは「調べて確かめる」（GAME_UI §10.2.2b の 2）。

### 2.4 開ける番号

| 番号 | 何 | 受ける所 |
|---|---|---|
| 22 | SSH（鍵だけ。パスワードでのログインは切る） | できれば自分の家の IP だけ［案］ |
| 80 | Caddy（証明書を取る・https へ送る） | どこからでも |
| 443 | Caddy（https・wss） | どこからでも |
| 8800 | Node | **外に開けない**（`127.0.0.1` だけで待ち受ける。`src/config.ts` が 127.0.0.1 のほかでは起動しない） |

例：`web/apps/game-server/deploy/ufw.example.sh`（この文書と一緒に置いた。読んでから手で打つ）。

### 2.5 初めの 1 回（Ubuntu 24.04。GAME_UI §10.2.15 の手順の 1 を細かくしたもの。まだ試していない）

1. SSH の鍵：オーナーの PC で作る（`ssh-keygen -t ed25519`）。秘密鍵はユーザーのホームの `.ssh` だけに置き、git・作業フォルダに入れない（GAME_UI §10.2.2b の 5）。公開鍵を貸しサーバーの管理の画面で登録する
2. 入って、パスワードでのログインと root のログインを切る：`deploy/sshd-mj-game.conf.example` を `/etc/ssh/sshd_config.d/` に写し、`sudo sshd -t` で確かめてから `sudo systemctl reload ssh`。**切る前に、別の窓で鍵で入れることを確かめる**（締め出されないため）
3. ファイアウォール：`deploy/ufw.example.sh` の中身を 1 行ずつ打つ（22・80・443 だけ）
4. Node 24 を `/usr/local/bin/node` に、Caddy を入れる（入れ方はそれぞれの公式の頁で確かめる）
5. 専用の利用者：`sudo useradd --system --shell /usr/sbin/nologin mj-game`
6. 設定：`sudo mkdir /etc/mj-game`、`.env.example` を見ながら `/etc/mj-game/env` を書く（`MJ_GS_ORIGIN=https://<名前>`・`MJ_GS_HOST_PASSWORD=<16 字以上>`、学習した AI を使うなら `MJ_GS_MODELS`）。`sudo chmod 600 /etc/mj-game/env`。合言葉はこのファイルだけに書く（git・チャット・メモに残さない）
7. `deploy/mj-game.service` を `/etc/systemd/system/` に置いて `sudo systemctl enable mj-game`
8. `deploy/Caddyfile.example` の `example.com` を自分の名前に替えて `/etc/caddy/Caddyfile` に置き、`sudo systemctl reload caddy`。名前の DNS（A レコード）を貸しサーバーの IP に向けておく（証明書は Caddy が自分で取り、自分で取り直す）

### 2.6 置く・入れ替える・戻す・起動・止める

| すること | コマンド | どこで |
|---|---|---|
| 包む | `pnpm --filter @mj/game-server run pack`（`out/mj-game-<版>.tar.gz` と sha256 が出る。コミットしていない変更・古い WASM・テスト用の入口があれば止まる） | 手元 |
| 送る | `scp out/mj-game-<版>.tar.gz deploy/release.mjs <利用者>@<名前>:` | 手元 |
| 入れる | `sudo node release.mjs install mj-game-<版>.tar.gz --sha256 <包んだ時の値>`（対局の途中なら断る。新しい版が動いたことを確かめ、だめなら前の版に戻す。残すのは 3 つ） | サーバー |
| 戻す | `sudo node release.mjs rollback` | サーバー |
| 今の版 | `sudo node release.mjs status` | サーバー |
| 起動・止める | `sudo systemctl start mj-game`・`sudo systemctl stop mj-game`（止める時は画面に知らせてから終わる、長くて 2 秒ほど） | サーバー |
| OS の更新 | `sudo apt update && sudo apt upgrade`。再起動が要る時は、対局がないこと（`release.mjs status`）を見てから | サーバー |

### 2.7 記録（ログ）

- サーバーの記録：`journalctl -u mj-game`（起動・止める・断ったつなぎ）。Caddy は `journalctl -u caddy`
- 対局の記録（全情報版の牌譜と考えた時間）：`/var/lib/mj-game/games`。30 日・合わせて 300 MB まで（GAME_UI §10.2.20）。読めるのは mj-game と root だけ。**外に出さない**
- 待機中の部屋と通算成績：`/var/lib/mj-game/rooms`（鍵はハッシュだけ。部屋と一緒に 24 時間で消える）

### 2.8 招待の符号・鍵・秘密

- 招待の符号・席の鍵・入室の鍵は、部屋ごとにサーバーが乱数で作る（決まった鍵はない。`.env.example` の 2 行目）。設定に書くものはない
- 部屋を作れる合言葉（`MJ_GS_HOST_PASSWORD`）：外に出す（`MJ_GS_ORIGIN` を入れる）なら 16 字以上が要る（ないと起動しない：`src/config.ts`）。作り方の例は `.env.example` の中。友人に渡すのは部屋を作る人だけ
- TLS の秘密鍵は Caddy がサーバーの上で持つ（`/var/lib/caddy`）。git に入れない
- git に入れてよいのは `*.example` だけ。本物の名前（`.env`・`*.pem`・`*.key`・`*.crt`・`secrets/`・`data/`）は `web/apps/game-server/.gitignore` に入っている

## 3. 例のファイル（秘密の値は入れない）

| ファイル | 中身 | 新しいか |
|---|---|---|
| `web/apps/game-server/.env.example` | 環境の変数の全部（値は空か例） | 前から |
| `web/apps/game-server/deploy/Caddyfile.example` | TLS と Node への受け渡し | 前から |
| `web/apps/game-server/deploy/mj-game.service` | systemd（専用の利用者・書ける所・メモリの上限・できることを絞る） | 前から |
| `web/apps/game-server/deploy/ufw.example.sh` | ファイアウォール（22・80・443 だけ） | 新しい（2026-12-30） |
| `web/apps/game-server/deploy/sshd-mj-game.conf.example` | SSH は鍵だけ・root で入らない | 新しい（2026-12-30） |

## 4. オーナーに決めてもらうこと

| 番号 | 問い | 案 |
|---|---|---|
| D1 | 2.3 の 3 つの形（国内の VPS・海外のクラウド・家の PC ＋ トンネル）のどれにするか | 前の推奨は国内か海外の VPS（GAME_UI §10.2.2 の案 C）。会社と値段はオーナーが調べて確かめる |
| D2 | SSH（22 番）を自分の家の IP だけに絞るか | 絞る（家の IP が変わると入れなくなるので、管理の画面の窓から入れることを先に確かめる） |
| D3 | 友人に渡す前に、オーナーが 1 人で外から 1 度打つか（スマホの回線で） | 打つ。GAME_LAN_TRIAL §8 の結果の表と同じ形で残す |
| D4 | 学習した AI をサーバーに置くか（置くならどのモデルを 1〜2 つ） | 2 GB にしないなら 1〜2 つ（GAME_UI §10.2.2c） |
