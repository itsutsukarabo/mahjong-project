# 対戦モードのやり取り（GAME_PROTOCOL）

状態：第12版（2026-12-15、オンライン対戦：人の席が 2〜3 つの対局のやり取りと、待ちの例外。§5.6・§7。1 人の対局〔Worker〕のやり取りは第11版のまま変わらない）。第11版（2026-12-14、S1-6 の続き：落ちたときの記録 `CrashRecord` と、そこから全情報版を作り直す `rebuild`・`rebuilt`。§3・§5・§5.5・§7）。第10版（2026-12-14、S1-6：`error` に `fatal`・`cause`・`model`。§5・§7）。第9版（2026-12-14、S1-5：一時停止の依頼 `pause`・`resume`、考えた時間の記録の `pause_ms`：§3・§5.3・§5.4・§7）。第8版（2026-12-13、S1-1f：持ち時間 `start.config.time`・`update` の `decision`・`act` に付ける番号と時間・`shown`・`clock`・考えた時間の記録 `timing_log`：§3・§5・§5.3・§7）。第7版（2026-12-13、S1-1d：全抜きの依頼 `nuki` と `update` の `nuki_all`・`nuki_stopped`：§1・§3・§5・§5.2・§7）。第6版（2026-12-13、人の抜き・暗槓・加槓の後に決まった間 `replacement` 0.25 秒：§3・§5.1・§7。`model_check` は打ち方に効く項目だけを比べる：§6.2）。第5版（2026-12-13、S1-1a：打牌ごとに `update` を切る・`waiting` をなくす・ランダムな待ち `pacing`・抽選の相手の乱数を対局の種から。§1・§2・§3・§5・§5.1・§6・§7）。第4版（2026-12-10：③ のモデルの入力 opp_facts_ext〔§6〕。第3版：半荘〔§2・§3・§5〕、rows.json のない書き出しは使わない〔§6.2・§7〕）。第2版（2026-12-07、段 G3：相手に学習したモデル〔ONNX〕を選べる。§3・§6）。第1版（2026-12-06、段 G1）。人が AI と打つ対戦モードで、**局を進める側**と**画面**の間でやり取りする中身を決める。

- G1 では局を進める側は**ブラウザの Worker**（`web/packages/engine/src/game-worker.ts`、エンジンは WASM の `GameSession`、`crates/mj-wasm/src/game.rs`）。画面はメインのスレッド（`web/apps/replay/game.html`）
- Phase 3 で対戦サーバーに置き換えるときは、同じ中身を WebSocket で送る。**画面はこの文書の中身だけを使う**ので、そのまま使える
- 画面の見せ方は `docs/spec/GAME_UI.md`。行動の表記は `docs/spec/DECISION_POINTS.md` §5（人の表記、D-148）

## 1. 決まり
- **局を進める側が権威**（CLAUDE.md の原則 4）。牌山・他家の手牌・他家のツモは局を進める側から出さない。画面に渡すのは、人の席から見てよいもの（席視点版の牌譜 LOG_FORMAT §5 と、それだけから作った卓の状態）と、人の選択肢だけ
- **ルールは画面で書かない**（原則 1）。合法手・和了・点数・シャンテン数・待ちは局を進める側（mj-core）が決め、画面は受け取った選択肢から人に選ばせて送り返すだけ
- 全情報版の牌譜は**対局が終わってから**だけ渡す（保存と、牌譜再生画面で開くため）
- **相手の判断について、画面に何も渡さない**：相手に選択肢があったか・何を選べたか・何を考えたかは、欄にも、`update` の分かれ方にも、届く時刻にも出さない（§5.1）。例外は全抜きが途中で止まったことだけ（`nuki_stopped`、§5）
- 同じ種（`seed`）・同じ塩（`salt`）・同じ人の行動の列・同じ相手からは同じ牌譜になる（決定論）。確率で選ぶ相手（`sample`）も、乱数を対局の種から作るので同じ（§6）。牌譜の `seed.game_seed` に種が残る
- 待ちの長さ（§5.1）は種と無関係の乱数で、送る時刻だけを変える。牌譜には待ちも時刻も書かない

## 2. 対局の形（G1）
- ルールは天鳳三麻のプリセット。対局の形は `start.config.length` で選ぶ（`crates/mj-wasm/src/game.rs` の `game_rules_for`）：
  - `single`（既定）：**1 局戦**（`rules/tenhou-sanma.toml` に `table.length = "single"`。今の学習のモデルが学んだ形）
  - `hanchan`：**半荘（東南戦）**。プリセットのまま（`table.length = "hanchan"`、西入あり〔延長戦〕・飛びあり）。2026-12-10、③ のモデルへの準備。局の進み（連荘・流局・延長戦・終局）と点数・順位・精算はエンジン（mj-core の `Game`）が決め、画面は牌譜の値を出すだけ
- 半荘の局の間：局が終わった `update`（`kyoku_end` を含む）を送った後、局を進める側は画面から `next_kyoku` が来るまで次の局の相手を打たせない（画面はその局の結果の窓を見せ、「次の局へ」で送る）。人の最初の判断がその `update` に入っていても、画面は「次の局へ」までは選ばせない
- 人は 1 人。席は対局ごとにでたらめ（画面では人の席を手前に置く）。相手 2 席は「相手の打ち手」（§6）
- 時間制限なし。相手の行動は、打牌の後と相手の手番に待ちを入れて送る（§5.1）

## 3. 画面 → 局を進める側
| 種類 | 中身 | 意味 |
|---|---|---|
| `start` | `config`：`{ seed: "0x…"（u64 の 16 進）, human_seat: 席, salt: 16 バイトの 16 進 32 文字, game_id, players: [名前 × 3], engine_git, reward_preset?（§6.1） }`、`opponents`：相手の席 → 打ち手（`{kind: "rulebot"}`／`{kind: "onnx", model: <モデルの id>, selection: "greedy" \| "sample"}`）、`pacing`：`{ afterDiscard: [最短, 最長], turn: [最短, 最長], replacement: [最短, 最長] }`（待ちの範囲、ms。既定 [400, 1000]・[300, 700]・[250, 250]、0 なら待ちなし。§5.1）、`modelBase`（モデルの写しの置き場所の URL） | 対局を始める。種・塩・人の席は画面が `crypto.getRandomValues` で作る（塩は LOG_FORMAT §4.6 のとおり種から作らない）。サーバーに置き換えたときは、サーバーが作る |
| `act` | `action`：人の表記の 1 つ（今の `choices` のどれか）。第8版から `decision`（答えた判断の番号、`update` の `decision`）・`screen_ms`（描いてから押すまで）・`mode_ms`（選ぶモードにいた時間）・`by`（`human`／自動の設定なら `auto`）を付けられる（`nuki` も同じ） | 人の行動。選択肢にない・人の判断がない・番号が今の判断と違う（遅れて届いた）ときは `rejected` が返り、何も変わらない |
| `shown` | `decision`：描いた判断の番号 | 画面が選択肢を描いた。持ち時間はこの時から数える（§5.3） |
| `pause` | なし | 一時停止（§5.4）。止めている間は時計・待ち・相手の手番を進めず、`update`・`clock` を送らない |
| `resume` | なし | 一時停止を解く。止めた所から続ける |
| `timing_log` | なし | 考えた時間の記録をもらう（終わってからだけ。途中なら `error`。§5.3） |
| `nuki` | `tiles`：`"all"`（全抜き）か、人の表記の並び（`["kita:tsumogiri", "kita"]`。GAME_UI §9.1 B の選んだ牌） | まとめて抜く（§5.2）。今抜ける牌が 2 枚以上ない・選んだ牌が今抜けないときは `rejected`（`action` は `"nuki"`）で、何も変わらない。行動の表記・番号表・牌譜は 1 回 1 枚のまま（`act` の表記に全抜きはない） |
| `log` | なし | 全情報版の牌譜をもらう（終わってからだけ。途中なら `error`） |
| `check_models` | `manifests`：モデルの id → manifest.json の本文、`length`（対局の形） | モデルがその形の対局で使えるか（§6.2）。`models` が返る |
| `next_kyoku` | なし | 半荘で、局の結果を見終えて次の局へ（§2） |
| `rebuild` | `record`：落ちたときの記録（§5.5 の `CrashRecord`）、`modelBase` | 第11版。記録から全情報版の牌譜を作り直す（§5.5）。**作り直す道具（`web/apps/replay/rebuild.html`）だけが送り、対戦の画面は送らない**。今の対局には触らない（別の `GameSession` で進める）。`rebuilt` が返る |

## 4. 人の選択肢（`update.choices`）
- 人の席に判断ポイントがあるときだけ配列（2 つ以上。エンジンの `Kyoku::human_choices` そのまま、DECISION_POINTS §5 の並び）。ないときは `null`
- 選択肢が 1 つしかない場面はエンジンが自動で進めるので、画面には来ない（DECISION_POINTS §1）
- 表記（人の表記、D-148）：打牌 `dahai:<牌>`／`dahai:<牌>:tsumogiri`、立直 `reach:<牌>`（`:tsumogiri`）、ツモ和了 `tsumo`、ロン `ron`（槍槓・北抜きへのロンを含む）、ポン `pon:<牌>,<牌>`（手から出す 2 枚。赤の有無で別の選択肢）、大明槓 `daiminkan`、暗槓 `ankan:<牌の種類>`、加槓 `kakan:<加える牌>`、北抜き `kita`（手牌の北）／`kita:tsumogiri`（ツモった北）、九種九牌 `kyushu`、見送り `pass`
- **槓で晒す牌は今は選ばせない**：`ankan:<種類>` はその種類の 4 枚全部、`kakan:<牌>` は加える 1 枚で、晒す牌の組み合わせはエンジンが決める（今は同じ牌が 4 枚までなので、違いが出るのは赤 5 だけ。GAME_UI §5）
  - **広げ方（同じ牌が 5 枚以上ある拡張ルールのとき、GAME_UI §5 の TODO）**：今の表記はそのまま「エンジンの既定の組み合わせ」の意味で残し、組み合わせを選べる場面だけ、晒す牌を後ろに足した表記を選択肢に**加える**（例 `ankan:5s/5sr,5s,5s,5s`、`kakan:5s/5s,5s,5sr`。区切りの `/` から後ろが晒す牌の並び）。画面は `ankan:<種類>`・`kakan:<牌>` で始まる選択肢をまとめて 1 つのボタンにし、2 つ以上あれば押したときに組み合わせを選ばせる。表記を足すだけなので、今の画面・牌譜・行動の番号表（ACTION_SPACE は末尾に足す、D-038）を壊さない

## 5. 局を進める側 → 画面
| 種類 | 中身 | いつ |
|---|---|---|
| `update` | 下の表 | 対局の初めと、局が進むたび（人の行動・相手の行動の後） |
| `rejected` | `action`, `message` | 人の行動を拒んだとき（選択肢は前の `update` のまま） |
| `log` | `text`：全情報版の牌譜（JSONL） | `log` を頼まれ、対局が終わっているとき |
| `error` | `message`。第10版から `fatal`（その対局はもう続けられない）・`cause`（`wasm`：エンジンの WASM を読めない／`model`：相手のモデルを読めない、`model` にその id／`game`：対局の途中の例外／`worker`：局を進める側そのものが止まった）・`model` | 局を進められないとき・頼まれたことができないとき。`fatal` のとき画面は何が起きたかと「タイトルへ」を出す（GAME_UI §9.23）。`worker` は局を進める側からは送れないので、画面の側の受け口（`GameClient`）が Worker の `error`・`messageerror` を同じ形にして渡し、その後の頼みはすぐ断る。`fatal` でないもの（終わる前の記録の頼みなど）は今までどおり |
| `loading` | `done` | 初めてモデルと打つとき、読み込み始めと読み終え（見せ方用。読むモデルの id は画面が自分で出す） |
| `clock` | `decision`・`move`・`reserve`（0.1 秒の整数）・`timed_out` | 持ち時間があるときだけ。人の判断の間は 0.1 秒ごと、答えた後と対局の始めは `decision: null`・`move: null`（予備だけ）（§5.3） |
| `timing_log` | `text`：考えた時間の記録（JSONL） | `timing_log` を頼まれ、対局が終わっているとき |
| `rebuilt` | `result`：`{ log, complete, standin_from, used, skipped, lines_match, lines_mismatch_at, check }`（§5.5） | 第11版。`rebuild` を頼まれたとき |

`update` の中身（`GameSession.update(from, to)`、`crates/mj-wasm/src/game.rs`）：
| 欄 | 内容 |
|---|---|
| `from` | `events` の先頭が、席視点版の牌譜の何行目か（0 始まり。前の `update` の続き） |
| `events` | 席視点版の牌譜（LOG_FORMAT §5、`visibility: "seat:<人の席>"`）の新しい行。`game_start` から `game_end` まで、つなぐと席視点版の牌譜の全部になる |
| `states` | `events` のうち局のイベントの、それぞれを当てた直後の卓（半荘は局をまたぐ。(局, イベント) が 1 つずつ続き、局が替わったら次の局の 0 から。画面は ID で確かめる）（`TableView`、mj_log::view。席視点版の牌譜だけから作るので、他家の手牌は `?`） |
| `uses` | `events` の中の北抜き・暗槓・加槓で、ツモった牌を使ったか（`DrawnUse`、REPLAY_UI §5.4・GAME_UI §3。暗槓はツモった牌そのもの〔赤 5 か〕も。槓で表に出る牌なので、他家の手牌は分からない） |
| `choices` | 人の選択肢（§4）。なければ `null`。全抜きを続けている途中も `null`（§5.2） |
| `nuki_all` | 今「全抜き」で抜ける枚数（人の選択肢があるときだけ数える。2 以上のときだけその数、ほかは 0）。立直中はツモった北だけが抜けるので 0。画面は手牌の北を数えて決めない |
| `nuki_stopped` | 全抜きが、抜く予定の牌を残して止まった `update` だけ `true`。理由・席・何ができたかは入れない（§5.2） |
| `decision` | 人の判断の番号（人が答えた判断の数、0 から）。選択肢があるときだけ、ほかは `null`。**相手だけの判断は数えない**（数えると番号の飛びから相手に判断があったことが分かる。`crates/mj-wasm/src/game.rs` の `the_decision_number_counts_only_the_human`） |
| `over` | 対局が終わったか（`game_end` が `events` に入った） |

- 対局の結果（和了・流局・点数・順位）は、`events` の `hora`・`ryukyoku`・`kyoku_end`・`game_end` と `states` の `result` にある（牌譜と同じ）
- 打牌のツモ切りは `events` の `dahai.tsumogiri`（と `states` の河の `tsumogiri`）。見せ方は GAME_UI §4（対戦モードは 2 秒・0.2 秒）

- 欄はこれだけ（`waiting`〔判断を待っている相手の席〕は第5版でなくした：打牌の直後なら「この席がロン・ポンできる」という意味になるため）
- 相手の判断に関わる欄は `nuki_stopped` の 1 つだけ（§1）

### 5.1 送り方と待ち（第5版、2026-12-13。GAME_UI §9.1 D・§9.6・§9.7）
エンジンは選択肢が 1 つの場面を自動で進めるので、進んだ分をそのまま送ると、誰も反応できない打牌だけが次のツモと一緒に届き、相手に選択肢があったかが分かってしまう。そこで：
- **切る所**（`GameSession.send_plan(from)` が決める。Worker の中だけで使い、画面には送らない）
  - **打牌で必ず切る**：打牌は `update` の最後の行になる。反応できる席があってもなくても同じ
  - **相手のツモ・ポンの後も必ず切る**：立直中のツモ切りのように、選ぶことなく進んだときも同じ
  - 途中までの `update` は `choices` が `null`、`over` が `false`。後ろに行があることは分からない
  - **人の抜き・暗槓・加槓の後も必ず切る**（2026-12-13 オーナーの決定）：人が選んだらすぐ送り、`replacement` の間を置いてから、嶺上のツモ（または相手のロン）を送る。ロンできる相手がいてもいなくても同じ
  - **相手の抜き・暗槓・加槓**は、ほかの席の返事が決まってから、嶺上のツモ（またはロン）と同じ `update` で送る。間の待ちはない。人がロンできるときだけ、先に送って聞く
- **待ち**（送った時刻から測る。Worker の `Pacer`、`web/packages/engine/src/pacing.ts`）

  | 待ち | いつ | 長さ（一様） |
  |---|---|---|
  | `afterDiscard` | 打牌を送った後、次（ツモ・ポン・槓・ロン・流局）を送るまで | 0.4〜1.0 秒 |
  | `turn` | 相手のツモ・ポンを送った後、その相手の行動を送るまで | 0.3〜0.7 秒 |
  | `replacement` | 人の抜き・暗槓・加槓を送った後、嶺上のツモ（またはロン）を送るまで | 0.25 秒（いつも同じ。乱数なし） |

  - 相手の判断（推論）は待ちの間に済ませ、待ちに足さない。人が選ぶのが待ちより遅ければ、すぐ進む
  - 乱数は `crypto.getRandomValues`（テストでは外から渡す）。牌山の種とも §6 の抽選の乱数とも別
- **`replacement` の長さの決め方**：相手がロンできるかを考える時間（推論）より長く、「抜きのときはラグなし」の体感を損なわない長さ。0.3 秒を超えない（オーナー）
  - 実測（2026-12-13、この PC。学習が動いていて CPU が 100% のとき。ブラウザの onnxruntime-web、観測を作る時間を含む 1 判断）：③ の 2 モデル（s3@u560・s3c@u150、半荘 8 回）1848 判断で平均 60・95% 点 76・最長 164 ms、1 局戦の 2 モデル（s2d@u1087・s2c@u1150、40 局）1000 判断で平均 60・95% 点 76・最長 116 ms
  - 0.25 秒は、実測の最長の 1.5 倍、平均の 4 倍。［推測］3 倍遅い PC の 1 判断（180 ms ほど）と、この PC で 2 人ともロンできるときの 2 判断（続けて 120 ms ほど）が入る
- **残る差**：推論が待ちより長い PC では、待ちが延びて分かりうる（打牌の後は 0.4 秒、人の抜き・槓の後は 0.25 秒より長いとき）。起きた回数と一番長い遅れを `late` に記録する
- `timing`（テスト用：判断の時間と `late` の記録）は、対局の途中では `error` を返す（数が増えると、相手が判断したことが分かるため）

### 5.2 全抜き（第7版、2026-12-13。GAME_UI §9.1 C・§9.6）
人の操作だけの機能。エンジン（mj-core）と AI の打ち手は 1 回 1 枚の北抜きのまま。予定は `GameSession`（`crates/mj-wasm/src/game.rs` の `NukiPlan`）が持ち、Worker は 1 枚ずつ `act` に渡す（`GameSession.nuki_all`・`nuki_tiles` が最初の 1 枚、`nuki_next` が続き）。
1. 押した時点で抜ける牌を数える（人の選択肢の抜きと手牌の枚数から）。ツモった牌が抜けるならそれを先に（`kita:tsumogiri`）、残りは手牌から（`kita`）。枚数で決めるので、途中の嶺上牌で引いた北は予定に入らない（残して人に聞く）
2. 1 枚抜くごとに、送り方は 1 枚ずつ抜いたときと同じ（§5.1：抜きを送り、`replacement` の間の後に嶺上のツモ）。他の席がその抜きに行動できたら、その返事を解決してから止める
3. 嶺上のツモの後：他の席が行動できた・人の選択肢に `tsumo` がある・次の抜きが選択肢にない（海底など）なら止める（`nuki_stopped: true` と選択肢を出す）。ほかは `choices: null` で送り、次の 1 枚を抜く
4. 予定を全部抜いたら、止まらずに終わったのと同じ（`nuki_stopped` は付けない。最後の 1 枚に相手が行動できたことは渡さない）
5. 相手がロンしたら、予定は捨てる（局が終わる）
- 牌譜は 1 枚ずつ `kita` を送ったときと同じ。自動和了は画面の側（止まった `update` の選択肢に `tsumo` がある）

### 5.3 持ち時間と考えた時間の記録（第8版、2026-12-13。GAME_UI §9.16・§9.18）
- `start.config.time`：`{ enabled, per_action, reserve }`（秒、0.1 刻み。D-168 のキーと同じ形）。省くとルールのまま（天鳳三麻はなし）。両方 0・範囲の外・0.1 の倍数でない値は始めない。値は対局の `Rules` を上書きし、牌譜の `game_start.rules.time` に残る
- **数える側**：時計を読むのは Worker（`web/packages/engine/src/game-loop.ts` の `runGame`）、残り・時間切れ・時間切れの行動はエンジン（`GameSession.clock`・`spend`・`timeout_action`）。使った時間は 0.1 秒に切り捨て（99 ms は 0）、1 手を先に使い、超えた分を予備から引く。予備は対局の始めに満タン、局をまたいで持ち越す
- **数え始め**：`shown` が届いた時。来なければ `update` を送ってから「状態の数 × 0.24 秒 ＋ 0.5 秒」。局の間は「次の局へ」の後から。打牌の後の待ち・相手の手番・全抜きの途中は数えない（人の判断がない）
- **時計は相手の推論と並べて動かす**：推論の後から数え始めると、時計の出だしの遅れで、相手が同じ打牌に判断したことが分かる。残る差：推論が Worker のスレッドを止めている間は 0.1 秒の刻みが遅れうる［推測。未実測］。数える長さは届いた時刻の差なので変わらない
- **時間切れ**：`clock` に `timed_out: true` を送り、待っていた人の行動を捨て（後から届いた `act` は `rejected`）、`timeout_action` の行動で進める：見送りがあれば `pass`、ツモ切りがあればツモ切り（ツモ和了・立直・槓・抜き・九種九牌が選べても）、ツモ切りがなくツモった牌を抜けるなら抜く（切れない抜きドラ）、ほか（ポン・チーの直後）は選択肢の打牌の一番右。牌譜はふつうの行動と同じ
- **考えた時間の記録**（`<game_id>.timing.jsonl`。牌譜とは別。対局が終わってから `timing_log` で渡す：AI の行があるだけで、相手に判断があったことが分かるため）：1 行目 `timing_start`（`format: "mj-timing/1"`・`game_id`・`started_at`〔壁時計、時差つき〕・`human_seat`・`time`）、2 行目から判断ごとに `decision`（全部の席を通した判断ポイントの番号。画面の `decision` とは別）・`kyoku_idx`・`event_idx`（判断の直前のイベント）・`seat`・`by`（`human`・`auto`・`nuki`〔全抜きの続き、時間なし〕・`ai`）・`action`、人は `screen_ms`（時間切れなら `null`）・`side_ms`（選択肢を送ってから届くまで）・`used`・`reserve_after`（秒、持ち時間なしなら `null`）・`timed_out`・`mode_ms`、AI は `infer_ms`

### 5.4 一時停止（第9版、2026-12-14。GAME_UI §9.16-8・§9.21 P-1）
- 局を進める側は、対局ごとに**一時停止できる時計**（`web/packages/engine/src/pacing.ts` の `PausableClock`）を作り、輪（`runGame`）・待ち（`Pacer`）・人の答えの時刻・`shown` の時刻をこれで測る。止めている間はこの時計の `now()` が進まず、`sleep` も止まり、戻すと残りから続く
- そのため、止めると打牌の後の待ち・相手の手番の待ち・持ち時間・数え始めの上限（`shown` が来ないとき）が全部止まる。`update` と `clock` は、止めている間は送らない（止める前に始まった相手の推論は終わるまで動くが、結果は戻すまで送らない）。時間切れにもならない
- 止めていないときは待たずに続ける（`await` を挟まない）。挟むと、人の行動を待ち始める順が変わり、早い返事を落としうる
- 考えた時間の記録の人の行に `pause_ms`（選択肢を送ってから答えが届くまでに止めていた長さ）。`side_ms`・持ち時間の `used` からは引いてある。画面が送る `screen_ms`・`mode_ms` も、画面の側で止めた分を引く
- 窓から外れただけでは止めない（GAME_UI §9.16-7）。止めるのは画面の操作（Esc・「設定」・「退出」）だけ

### 5.5 落ちたときの記録と作り直し（第11版、2026-12-14。GAME_UI §9.23 の案 A、オーナーの決定 2026-12-14）
- **記録（`CrashRecord`、`format: "mj-crash/1"`、`web/packages/engine/src/game-protocol.ts`）**：画面が持っているものだけ。`written_at`・`screen`・`engine`（版）・`cause`・`message`・`model?`（§5 の `error`）・`config`（`start` の `config`。**種・塩が入る**）・`opponents`・`replies`（人の答えの列）・`lines`（受け取った席視点版の行。`update` の `events` をつないだもの）
  - `replies` の 1 つ：`{d, a}`（`act` で送った行動）／`{d, nuki}`（`nuki` で送った `"all"` か牌の並び）／`{d, timeout: true}`（`clock` の `timed_out`）。`d` は `update` の `decision`。拒まれた答えも入れる（作り直すときに同じ確かめで飛ばす）
  - 画面は、落ちたときの窓を出すときにだけ作る（その対局はもう続かない）。受け取った行がない（対局の前に落ちた）ときは作らない
- **作り直し（`rebuild`、`web/packages/engine/src/rebuild.ts`）**：記録の `config` で新しい `GameSession` を作り、`runGame` と同じ順で進める（待ちと時計はなし）。相手は記録の `opponents`（RuleBot・同じモデル。抽選の乱数は種・席・判断の番号から決まる：§6）、人の席は `replies` のうち同じ判断の番号の答え：
  - 時間切れの印があれば、エンジンの時間切れの行動（`timeout_action`）。その判断に送った答えは飛ばす（局を進める側が待つのをやめた後に届き、拒まれている）
  - なければ順に試し、選択肢にない・エンジンが拒んだ答えは飛ばす（局を進める側と同じ確かめ）。`nuki` は `nuki_all`・`nuki_tiles` で予定を立てる
  - 使った時間（`spend`）は牌譜に入らないので数えない
  - 記録の答えが尽きたら（そこで落ちた）、その後は**代わりの打ち手（RuleBot）**が人の席を打って最後まで進める（全情報版は終わった対局からしか作れない：`finished_log`）。代わりに打ち始めた所の直前の `[kyoku_idx, event_idx]` を `standin_from` に返す。そこから後は実際には打っていない手
  - **牌譜の中の印**（2026-12-15、オーナーの指示）：代わりの打ち手が打った牌譜は、`game_start` に任意の欄 `standin`（`{seat, from_decision, after, by}`。LOG_FORMAT §4.1 の注）が入る（mj-wasm の `finished_log_with_standin`）。最後まで記録の答えで作れた牌譜には入らない（元の対局の牌譜と 1 バイトも同じ）。学習・分析で本物の対局として混ざらないため。前からある `game_start` の欄には任意に書ける所（meta など）がないので、欄を足した。`game_start` は知らない欄を拒まない（`validate_full`・`replay_strict`・牌譜再生とも通る。2026-12-15 に確かめた）
- 結果：`log`（全情報版の JSONL）・`complete`（記録の答えで最後まで進んだ）・`used`・`skipped`・`lines_match`（作り直した席視点版の行の初めが記録の `lines` と同じか。違えば `lines_mismatch_at` に行の番号。版の違うエンジン・モデルで作り直すと違いうる）・`check`（`mj_log::validate_full`・`replay::replay_strict`。mj-wasm の `check_full_log`）

### 5.6 人の席が複数ある対局（オンライン対戦、第12版、2026-12-15。GAME_UI §10.2）
局を進める側は**サーバー**（`web/apps/game-server`、Node）。エンジンは mj-wasm の `TableSession`（1 人の対局の `GameSession` と同じ `Session` に、人の席を 2〜3 つ渡したもの）、輪は `web/packages/engine/src/table-loop.ts` の `runTable`（1 人の対局の `runGame` とは別の関数）。1 人の対局（Worker）は何も変えていない。
- **各席に送るもの**：`update`（§5 と同じ欄。その席の席視点版の行・その席の選択肢・その席の判断の番号）と、自分の `clock`・`rejected` だけ。ほかの人の席に判断があることは、どの欄にも入れない。全情報版（`log`）は対局が終わってからだけ
- **サーバーの側の確かめ**（`web/apps/game-server/src/guard.ts`）：送る前に、redact とは別に、行が途切れず続くか・`visibility` がその席か・ほかの席の手牌とツモが伏せてあるか・牌山と塩と種がないか・選択肢がエンジンの言うその席のものかを見る。違えば**送らずに対局を止め**、全員に `error`（`fatal`、理由は書かない）を送る
- **切る所**（`TableSession.send_plan`）：打牌・ツモ・ポン・チー・抜き・暗槓・加槓の後は、**だれの行動でも**必ず切り、どの席にも同じ所で、同じ時に送る。§5.1 との違いは 2 つ：AI の抜き・槓も、嶺上のツモと一緒ではなく先に送って `replacement` の間を置く（人のだれかがロンできる時だけ先に送ると、ほかの人にそれが分かるため）。人のツモ・ポンの後にも `turn` の待ちがある（ほかの人から見れば相手の手番なので）
- **待ち**（`Pacer`、§5.1 と同じ TS・同じ範囲・同じでたらめな乱数）：卓に 1 つで、**サーバーが持つ**。範囲はサーバーが決めて全員に同じものを使い、画面からは受けない（`pacing` の欄のある中身は、どの種類でも拒む）。送った時刻から測り、人が考える時間に重ねる（足さない）
  - 手番の行動（打牌・抜き・暗槓・加槓）は、**打った本人にだけ**すぐ送る（中身は自分の行動だけ）。ほかの人には待ちの後に同時に送る。全抜きの続きは、自分のツモの後の待ちを置かない
- **例外：人の判断の待ちは隠さない**（オーナーの決定 2026-12-15。完全に隠すには、毎回の打牌の後に決まった長さを待つ必要があり、対局が遅くなる）

  | | 分かること・分からないこと |
  |---|---|
  | 分かる | ある人がポン・ロンなどを**待ちの長さ（打牌の後 0.4〜1.0 秒）より長く**考えると、ほかの人の画面で次が遅れる。「だれか人が判断している」ことが分かる |
  | 推し量れる | 人 2 ＋ AI 1 で自分が聞かれていなければ、遅れの主はもう 1 人の人だと分かる（AI は待ちの間に答えるため）。人 3 で、打った人と自分が聞かれていなければ、残りの 1 人だと分かる |
  | 分からない | 何を選べたか（ポンかロンか）、何を見送ったか。待ちの中で答えたときは、判断があったこと自体。中身（行・切る所・欄）は、考えた時も考えない時も 1 つも変わらない |
  | 今までどおり | AI の席の判断と選択肢の有無は渡さない（推論は待ちの間に済ませる。待ちより長くかかったときの残る差は §5.1 と同じ） |
- **持ち時間**：席ごとに数える（1 手・予備とも。数え方は §5.3 と同じ）。`clock` はその席にだけ送る。`shown` は今の判断の 1 回目だけ
- **画面 → サーバー**（どれも、ここにない欄があれば拒む。席の番号を言う欄はない）：`hello {protocol, screen}`・`create {length, seats, name, password?, time?}`・`join {room, name}`・`start`（主だけ、人の席が埋まってから）・`act {action, decision}`・`nuki {tiles, decision}`・`shown {decision}`・`next_kyoku`・`log`。座った後のものには `seat_key`。`act`・`nuki` の `screen_ms`・`mode_ms`・`by` は §3 と同じで、記録にだけ使う
- **サーバー → 画面**：`hello`・`created`・`joined`（自分の席と鍵）・`seats`（名前・人か AI か・つながっているか）・`started {seat, length, time}`・`update`・`clock`・`rejected`・`log`・`error`。型は `web/packages/engine/src/online.ts`
- **席のくじ**：`start` を受けたとき、サーバーが乱数で席を並べ替える（席の鍵は人と一緒に動く）。対局の席は `started` の `seat` で、待つ部屋の席とは違うことがある。直後に、並べ替えた後の `seats` を送る
- **対局の前に出た人**：その席は空き、鍵は使えなくなる（同じ招待で入り直す）。主が出たら部屋は消え、待っている人には `error`（`the host left the room`、`fatal`）を送って閉じる
- **局の間**：人の席が全員 `next_kyoku` を送るか、30 秒たったら次の局（対戦の画面は 25 秒で自分から `next_kyoku` を送る：画面だけが結果の窓で止まって、ほかの人を待たせないため）
- **切れた席**：RuleBot が代わりに最後まで打つ（戻るのは O2 の `resume`）。牌譜の `game_start.standin`（§5.5）には、**初めに切れた 1 席だけ**を書く（今の欄は 1 席分の形。2 席分を書くには LOG_FORMAT の変更が要る）。人が全員いなくなったら対局を止める

## 6. 相手の打ち手
- 受け口は**「席の観測を受け取り、行動を返す」**（`web/packages/engine/src/opponent.ts` の `Opponent`）：
  ```ts
  interface OpponentInput { seat: number; choices: string[]; observation(): Observation; random(): number }
  interface Opponent { readonly name: string; choose(input: OpponentInput): Promise<string> }
  ```
  - `choices` は AI・ボットの表記（DECISION_POINTS §5。北抜きは `kita` 1 つ、D-147）。返すのはそのどれか
  - `random()` は `GameSession.sample_unit(seat)`：抽選に使う 0 以上 1 未満の乱数。**対局の種・席・判断の番号**（受け付けた `act` の数）と用途の名前の sha256 から作る（牌山の乱数とは別）。打ち手は `Math.random` を使わない。推論の小数の差で、PC が違えば抽選の結果が変わりうる［推測。違う PC での確かめは未実測］
  - `observation()` は `GameSession.observation(seat)`：選択肢と、モデルの入力の全部（ONNX_EXPORT §2.1 の `policy`・`events`・`events_len`・`mask`・`cand_x`・`cand_waits`・`opp_facts`・`table_facts`、2026-12-10 から `opp_facts_ext`〔相手ごとの足した事実 3 × 40、③ のモデルが読む。D-161〕）。モデルには manifest の `inputs` にある入力だけを渡す（今までのモデルには `opp_facts_ext` を渡さない）。作るのは mj-features の `Observer::observe` だけ（D-043）。mj-wasm がするのは学習の側（mj-py の `pack`）と同じ並べ方だけ（`events` を 192 行にして足りない行を −1、`events_len`、`cand_waits` を i64 に。`crates/mj-wasm/src/model.rs`）
- **RuleBot**（`RuleBotOpponent`）：観測を使わず、Worker の中のエンジンの `GameSession.rulebot(seat)`
- **学習したモデル**（`OnnxOpponent`、段 G3）：Worker の中で onnxruntime-web（1.31.1 に固定、WASM・1 スレッド）。manifest の `inputs` の順・型・形でテンソルを作り（batch 1）、出力の logits の、使える行動の中から選ぶ。`selection`：`greedy`（logits の一番大きい行動、既定）／`sample`（softmax の確率で、`random()` を使って抽選）。番号 → 表記はエンジン（mj-wasm の `action_name`、ACTION_SPACE）。選んだ表記が選択肢になければ例外。同じモデルは席どうしで 1 つの InferenceSession を使い回す
- 待ち（§5.1）は打ち手ではなく局を進める側が決める（打ち手が速くても遅くても、見え方は同じ）

### 6.1 観測の報酬の区画（policy の 435〜440）
- 学習では席ごとに報酬のプリセットを抽選して入れていた（`tenhou-sanma-7dan+`：7 段 1098・8 段 287・9 段 55・10 段 18 の重み）。全部 0（`RewardInput::default()`）は学習で見ていない値なので使わない
- 対戦では **`tenhou-sanma-7dan-tonnan`**（学習の抽選で重みが一番大きいもの、75%）の値 `[1, 0, −1, 0, 0, 0]` を入れる（mj-features の `reward::preset(..).input(3)`、`model.rs` の `default_reward_preset`）。3 つのモデルの manifest の `reward.section.observed` にもこの値があり、fixture の 500 判断でも一番多い（355〜362 件）。`start.config.reward_preset` で 8〜10 段のプリセットにも替えられる（画面ではまだ選ばせない）

### 6.2 使えるモデルの確かめ（mj-wasm の `model_check`）
次の全部が合うモデルだけ選べる（画面では選べない項目にし、理由を出す）：
- `format` が `mj-onnx-policy/1`
- ルール：manifest の `rules.preset`・`rules.overrides` から作ったルールと、対局のルール（選んだ形：天鳳三麻の 1 局戦か半荘）で、**打ち方に効く項目**（カタログの `Item::play`）が全部同じ（mj-core の `rules_diff::diff`、MODEL_CHECK_PLAN §2、2026-12-13）。違えば理由にキーの名前を出す（`rules differ from the game: table.length`）。持ち時間など効かない項目の違いは使えるままで、返り値の `notes` にだけ出す。今のモデルは 1 局戦で学んだので、半荘では選べない
- ③ の半荘のモデル（manifest のルールが天鳳三麻の半荘）は半荘の対局でだけ選べる（1 局戦のモデルは半荘で、半荘のモデルは 1 局戦で選べない）
- 確かめの資料の行ごとの局面の場所（`fixture.rows_file`、rows.json）がある（2026-12-10。ない古い書き出しは局面を作り直して確かめられないので使わない）
- 行動の番号表の版：`actions.names_sha256`（325 個の表記を改行でつないだものの sha256）が、エンジン（mj-features の番号表）から作った値と同じ。違えば読み込まない
- 観測の形：`policy_dim`（441）、`rule_feature_keys_sha256`、`max_events`（192）がエンジンと同じ。入力の名前が §6 の 9 つのどれか。`reward.spec` が `tenhou-sanma-7dan+`

### 6.3 モデルの写し
- 学習のセッションの書き出し（`C:\Users\tetsu\mahjong-dev\exports\<実験>\u<更新>\`、ONNX_EXPORT）は読むだけ。`pnpm models`（`web/scripts/copy-models.mjs`）が `web/apps/replay/public/models/<実験>@u<更新>/` に写す（git に入れない）。実験ごとに一番新しい更新だけ（`--all` で全部）。manifest の `verification.ok` が true で、model.onnx の sha256 が manifest と同じものだけ写す。一覧は `public/models/index.json`
- 画面は一覧の各モデルの manifest をエンジンに確かめさせ（§6.2）、相手を選ぶ窓に出す

## 7. テスト
- 人の席が複数ある対局（§5.6、第12版）：Rust `crates/mj-wasm/tests/table_session.rs`（人の席の置き方で牌譜が変わらない／どの席の行も全情報版を redact したものと同じで、選択肢は自分の分だけ。2 人に同時に聞く場面も／切る所は行の種類だけで決まる／時計と判断の番号は席ごと）、vitest `web/packages/engine/tests/table-loop.test.ts`（本物の WASM と仮の時計：待ちの中で答えれば 0.4〜1.0 秒のまま・3 秒考えても中身は 1 つも変わらず時刻だけ・全席に同時・拒むのは本人にだけ・時間切れ・代わりの打ち手・全抜き）、`web/apps/game-server/tests/match.test.ts`（受け口から最後まで・拒む行動・**画面から `pacing` を送っても待ちが変わらない**・送る前の確かめが 6 種類の違反で送らずに止める・公平な半荘は止めない・切れた席）、Playwright `web/apps/replay/tests/game-online.spec.ts`（2〜3 の画面で同時に。受けた WebSocket の中身そのものを見る）。1 人の対局が変わらないことは `tenhou_fingerprint.rs` と今までのテスト
- Rust（`crates/mj-wasm/src/game.rs`）：同じ種と同じ人の行動の列から同じ牌譜、牌譜の検査（`mj_log::validate_full`・`replay_strict`）、人の選択肢がエンジンの `human_choices` と同じ、北の選び分け（`kita`・`kita:tsumogiri` で牌譜の `tsumogiri` が変わる）、間違った行動を拒んで何も変えない、全情報版の牌譜は終わってからだけ、**画面へ渡す中身に牌山・他家の手牌・他家のツモが入らない**（200 対局の全部の `update`）、相手の観測のマスクの数が選択肢の数と同じ
- Rust（同じファイル、§5.1・§6）：打牌を含む `update` は、相手が反応できてもできなくても打牌で終わり、次の `update` の形も同じ（60 局）／欄が §5 の表と同じ／抜きは嶺上のツモかロンと同じ `update`（相手がロンする・見送るの両方。人がロンできるときだけ先に送る）／途中までの `update` は後ろの行について何も言わない／抽選の相手でも同じ種・同じ人の行動から同じ牌譜
- Rust（同じファイル、§5.2 全抜き）：手で組んだ牌山（`WallSource::Manual`）で、嶺上牌でツモ和了できる形で止まる／相手が抜きにロンできるときは返事の後に止まる（見送り）・局が終わる（ロン）／最後の 1 枚では `nuki_stopped` を付けない／途中で引いた北は残す（`nuki_tiles` も）／抜けない牌・1 枚だけは拒む／立直中は `nuki_all` が 0。自然な 81 局（人は北をためて全抜き）で、全部の `update` の欄・見えるもの・止まり方、AI の選択肢に全抜きがないこと、牌譜が 1 枚ずつ送ったときと同じ
- vitest（game-loop.test.ts、一時停止できる時計を予定表つきの偽の時計の上に置く。§5.4）：考えている間に 5 秒止める（止めている間は何も来ない・残りの値の列は止めないときと同じ・0.6 秒目がちょうど 5 秒遅れる・その判断だけ `pause_ms` 5000・`side_ms`・`used` は止めないときと同じ・牌譜は同じ）／打牌の後の待ちの途中で止める（その後の `update` がちょうど止めた長さだけ遅れる・牌譜は同じ）／1 手 1.0 ＋ 予備 0 で 10 秒止めても時間切れにならない
- Rust（同じファイル、§5.3）：0.1 秒の数え（99 ms・100 ms・5.67 秒 → 予備 17.4）・1 手の中なら予備は減らない・出すたびに 1 手が戻る・半荘で局をまたいで持ち越す／持ち時間なしなら時計がない・両方 0 と範囲の外を断る／時間切れの行動（200 局の全部の人の判断で、表のとおりで選択肢の中）・切れない抜きドラは抜く／時間切れで決まった対局と同じ行動を送った対局で、牌譜の出来事が同じ（違うのは `rules.time` だけ）／`update` の `decision` は 0 から 1 ずつで飛ばない（30 局、相手だけの判断ポイントは 100 を超える）
- vitest（同じ game-loop.test.ts、予定表つきの偽の時計）：描いた時から 0.1 秒ごと・待ちと相手の番は数えない・相手が同じ打牌で考えていても時計は遅れない（人と相手が同じ判断ポイントで考えた 5 回を含む）／予備から引いて持ち越す・時間切れでエンジンが選ぶ・前の番号の行動は拒む／`shown` がなければ上限から／持ち時間なしなら `clock` が来ない、記録は残る（AI の推論の時間つき）
- vitest（`web/packages/engine/tests/game-loop.test.ts`。本物の WASM を偽の時計で進める）：全抜きは抜きごとに `replacement` の間があり、続ける間は選択肢なしで次の抜きがすぐ来る（150 局）／打牌の後の待ちが、相手に判断があったかどうかで同じ分布（90 局・打牌 3293 回、コルモゴロフ・スミルノフ検定）・範囲と平均／推論が待ちより長ければ `late` に出て、上の検定でも差が見つかる／人が遅ければ待ちを足さない／人の抜き・暗槓・加槓はすぐ届き、その後の間は、相手がロンできる局面（抜き 2・加槓 3。種を決めておく）でもできない局面でも同じ 0.25 秒、推論がそれより長ければ延びて `late` に残る／相手の抜きの後は待ちがない／待ちの乱数を変えても牌譜と受け取る中身が同じ（抽選の相手、1 局戦と半荘）
- Rust（`crates/mj-wasm/src/model.rs`）：既定の報酬のプリセット（7 段、`[1, 0, −1, 0]`）、入力の形（ONNX_EXPORT §2.1）、合わない manifest を拒む（ルール・番号表・入力の名前・読めない）。**観測が同じ**：exports の全部のモデルの fixture の 500 判断を、`fixture/rows.json`（行ごとの対局の番号と牌山の種・席・局・イベント、ONNX_EXPORT §2）の種で対局を作り、行を (対局・席・局・イベント) で引いて作り直す（各判断で行の PyTorch の logits の最大の行動で進める）。引いた行と作った局面の中身が同じことも確かめる。局面は manifest のルールの形（1 局戦・半荘）で作る。exports の全部のモデルが「使える」か「理由つきで選べない」かのどちらかであること。8 つの入力が全部同じ（整数ぴったり・小数 1e-6 以下）、報酬の区画がどれも学習のプリセット、既定の値が manifest の observed のどれか。rows.json のない書き出しは使えないことを確かめる（2026-12-10 に中身での突き合わせと、mj-py の game_seed と同じ式は消した）。書き出し（exports）がある PC でだけ回る。試験用の fixture（Rust の中で作る）で、種・席で作り直せること・rows.json がなければ作り直さないことと、rows.json の誤り（席の入れ替え・行の数・重なり・1 局に 2 つの種）が見つかることは CI でも回る。手元の exports の確かめ（`fixture_observations_are_rebuilt_exactly`）は、局面の作り直しを、観測にかかわる manifest の欄（ルール・observation・inputs・actions・報酬の抽選と区画の場所・fixture）が同じ組ごとに、いちばん新しい書き出し 1 つだけで行う（2026-12-15。manifest と報酬の値の確かめは全部のモデル）。全部のモデルで作り直すのは `MJ_EXPORTS_ALL=1`：観測（`crates/mj-features`）か作り直しのコードを変えたときに回す
- 画面（Playwright、`web/apps/replay/tests/game.spec.ts`）：GAME_UI の §7
- 画面（Playwright、`web/apps/replay/tests/game-models.spec.ts`）：GAME_UI §7.1
- vitest（`web/packages/engine/tests/rebuild.test.ts`、第11版。本物の WASM と RuleBot、人の席は種から決まるでたらめ）：1 局戦 3・半荘 2 対局の答えの列から作り直した牌譜が同じで検査を通る／選択肢にない答えを混ぜても同じ（飛ばした数 ＝ 混ぜた数）／時間切れ（3 判断に 1 つ）と、その後に届いた答えも同じ／半荘を半分で切った記録：切れた所までの行が同じ、代わりの打ち手で最後まで、検査を通る／行が違う・検査が通らない・記録でないものを言う。1 行欠けた牌譜は `check_full_log` を通らない
- 画面（Playwright、`web/apps/replay/tests/game-crash.spec.ts`、第11版）：GAME_UI §9.23 の「落ちたときの記録」
- 画面（Playwright、`web/apps/replay/tests/game-boot.spec.ts`、第10版）：WASM を断る → `cause` wasm、モデルの `model.onnx` を 404 → `cause` model と id、Worker の中身を例外にする → `cause` worker。どれも「タイトルへ」で Worker を作り直すと打てる（GAME_UI §9.23）
