# 対戦モードのやり取り（GAME_PROTOCOL）

状態：第1版（2026-12-06、段 G1）。人が AI と打つ対戦モードで、**局を進める側**と**画面**の間でやり取りする中身を決める。

- G1 では局を進める側は**ブラウザの Worker**（`web/packages/engine/src/game-worker.ts`、エンジンは WASM の `GameSession`、`crates/mj-wasm/src/game.rs`）。画面はメインのスレッド（`web/apps/replay/game.html`）
- Phase 3 で対戦サーバーに置き換えるときは、同じ中身を WebSocket で送る。**画面はこの文書の中身だけを使う**ので、そのまま使える
- 画面の見せ方は `docs/spec/GAME_UI.md`。行動の表記は `docs/spec/DECISION_POINTS.md` §5（人の表記、D-148）

## 1. 決まり
- **局を進める側が権威**（CLAUDE.md の原則 4）。牌山・他家の手牌・他家のツモは局を進める側から出さない。画面に渡すのは、人の席から見てよいもの（席視点版の牌譜 LOG_FORMAT §5 と、それだけから作った卓の状態）と、人の選択肢だけ
- **ルールは画面で書かない**（原則 1）。合法手・和了・点数・シャンテン数・待ちは局を進める側（mj-core）が決め、画面は受け取った選択肢から人に選ばせて送り返すだけ
- 全情報版の牌譜は**対局が終わってから**だけ渡す（保存と、牌譜再生画面で開くため）
- 同じ種（`seed`）・同じ塩（`salt`）・同じ人の行動の列からは同じ牌譜になる（決定論）。牌譜の `seed.game_seed` に種が残る

## 2. 対局の形（G1）
- ルールは**天鳳三麻の 1 局戦だけ**（`rules/tenhou-sanma.toml` に `table.length = "single"`。学習のモデルが学んだ形。`crates/mj-wasm/src/game.rs` の `game_rules`）
- 人は 1 人。席は対局ごとにでたらめ（画面では人の席を手前に置く）。相手 2 席は「相手の打ち手」（§6）
- 時間制限なし。相手の手番は最短 `botDelayMs`（既定 600 ms、画面の設定）の間を置いて進める。相手が全員見送るだけのとき（人の打牌への応答）は間を置かない

## 3. 画面 → 局を進める側
| 種類 | 中身 | 意味 |
|---|---|---|
| `start` | `config`：`{ seed: "0x…"（u64 の 16 進）, human_seat: 席, salt: 16 バイトの 16 進 32 文字, game_id, players: [名前 × 3], engine_git }`、`opponent: "rulebot"`、`botDelayMs` | 対局を始める。種・塩・人の席は画面が `crypto.getRandomValues` で作る（塩は LOG_FORMAT §4.6 のとおり種から作らない）。サーバーに置き換えたときは、サーバーが作る |
| `act` | `action`：人の表記の 1 つ（今の `choices` のどれか） | 人の行動。選択肢にない・人の判断がないときは `rejected` が返り、何も変わらない |
| `log` | なし | 全情報版の牌譜をもらう（終わってからだけ。途中なら `error`） |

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
| `error` | `message` | 局を進められないとき（エンジンの例外など） |

`update` の中身（`GameSession.update(from)`、`crates/mj-wasm/src/game.rs`）：
| 欄 | 内容 |
|---|---|
| `from` | `events` の先頭が、席視点版の牌譜の何行目か（0 始まり。前の `update` の続き） |
| `events` | 席視点版の牌譜（LOG_FORMAT §5、`visibility: "seat:<人の席>"`）の新しい行。`game_start` から `game_end` まで、つなぐと席視点版の牌譜の全部になる |
| `states` | `events` のうち局のイベント（`kyoku_idx` 0）の、それぞれを当てた直後の卓（`TableView`、mj_log::view。席視点版の牌譜だけから作るので、他家の手牌は `?`） |
| `uses` | `events` の中の北抜き・暗槓・加槓で、ツモった牌を使ったか（`DrawnUse`、REPLAY_UI §5.4・GAME_UI §3。暗槓はツモった牌そのもの〔赤 5 か〕も。槓で表に出る牌なので、他家の手牌は分からない） |
| `choices` | 人の選択肢（§4）。なければ `null` |
| `waiting` | 判断を待っている相手の席（見せ方用。中身は送らない） |
| `over` | 対局が終わったか（`game_end` が `events` に入った） |

- 対局の結果（和了・流局・点数・順位）は、`events` の `hora`・`ryukyoku`・`kyoku_end`・`game_end` と `states` の `result` にある（牌譜と同じ）
- 打牌のツモ切りは `events` の `dahai.tsumogiri`（と `states` の河の `tsumogiri`）。見せ方は GAME_UI §4（対戦モードは 2 秒・0.2 秒）

## 6. 相手の打ち手（G3 でモデルを入れる場所）
- 受け口は**「席の観測を受け取り、行動を返す」**（`web/packages/engine/src/opponent.ts` の `Opponent`）：
  ```ts
  interface OpponentInput { seat: number; choices: string[]; observation(): Observation }
  interface Opponent { readonly name: string; choose(input: OpponentInput): Promise<string> }
  ```
  - `choices` は AI・ボットの表記（DECISION_POINTS §5。北抜きは `kita` 1 つ、D-147）。返すのはそのどれか
  - `observation()` は mj-features の `Observer::observe` が作る観測（`GameSession.observation(seat)`：方策の入力 `policy`、325 個の合法手のマスク `mask`、ACTION_SPACE）。観測を作る実装は mj-features の 1 つだけ（D-043）。報酬設定の特徴は既定値（G3 で学習の設定に合わせる）
- G1 の相手は **RuleBot**（mj-bots）。`RuleBotOpponent` は観測を使わず、Worker の中のエンジンの `GameSession.rulebot(seat)` を呼ぶ
- **G3**：`OnnxOpponent`（Worker の中で ONNX Runtime Web を動かす）を足し、`observation()` の `policy`・`mask` からモデルの出力を出し、マスクした中で選んだ番号を ACTION_SPACE の表記に直して返す。`start.opponent` に `"onnx"` を足して選ぶ。推論はメインのスレッドでは行わない（01_ARCHITECTURE）
- 時間（`botDelayMs`）は打ち手ではなく局を進める側が決める（打ち手が速くても遅くても、見え方は同じ）

## 7. テスト
- Rust（`crates/mj-wasm/src/game.rs`）：同じ種と同じ人の行動の列から同じ牌譜、牌譜の検査（`mj_log::validate_full`・`replay_strict`）、人の選択肢がエンジンの `human_choices` と同じ、北の選び分け（`kita`・`kita:tsumogiri` で牌譜の `tsumogiri` が変わる）、間違った行動を拒んで何も変えない、全情報版の牌譜は終わってからだけ、**画面へ渡す中身に牌山・他家の手牌・他家のツモが入らない**（200 対局の全部の `update`）、相手の観測のマスクの数が選択肢の数と同じ
- 画面（Playwright、`web/apps/replay/tests/game.spec.ts`）：GAME_UI の §7
