# 対戦の画面がモデルを選べるかの判定を「打ち方に効く項目だけ」にする案（D-168 の 8、2026-12-12）

状態：**§2 に決まった（オーナー 2026-12-13、D-170）。mj-core の口は作った**：`mj_core::rules_diff`（`diff`・`same_play`・`RuleDiff { key, play }`、
`crates/mj-core/src/rules_diff.rs`）。**mj-wasm の直しは対戦のセッションの仕事で、まだ**（§6）

## 1. 今の作りと問題
- `crates/mj-wasm/src/model.rs` の `check_manifest_for` は、manifest のプリセットと上書きから作った `Rules` と対局の `Rules` を `r == game` で比べる（全部のキーの完全一致）
- 持ち時間（`time.*`）は打ち方に効かない項目（`Item::play = false`）で、観測の `rules`・`rules_ext` にも入らない。それでも、持ち時間を変えると全部のモデルが「ルールが違う」で選べなくなる
- `Item::play = false` の項目は今 17：`time.*` 3、`chips.*` 9、`log_visibility.*` 2、`table.tobi_single_kyoku`、`draws.suukaikan_ron_only`、`yakuman.tenhou_win_tile`（`catalog.rs`）

## 2. 案：mj-core に比べる口を 1 つ足す（おすすめ）
```rust
/// 2 つのルールで値が違うキー（カタログの順）。play はそのキーが打ち方に効くか（Item::play）
pub struct RuleDiff { pub key: &'static str, pub play: bool }
pub fn diff(a: &Rules, b: &Rules) -> Vec<RuleDiff>
/// 打ち方に効く項目が全部同じか（diff に play のものがない）
pub fn same_play(a: &Rules, b: &Rules) -> bool
```
- 印はカタログの `Item::play` をそのまま読む。比べる側にキーの名前の一覧を書かない。文書（RULES_CATALOG の「打ち方」の欄）も同じ印から書き出しているので、印は 1 か所だけになる
- 中身は `rules_to_table` と `lookup`（観測の `rule_features` と同じ読み方）。`game_start.rules` に書かない既定の値のキーも、`Rules` にしてから比べるので抜けない
- mj-wasm の直し：`Ok(r) if r == game` を「`diff` に `play` のものがなければ可」に替える。違うキーの名前を理由に出す（今の「rules differ」だけより分かる）。効かない項目の違いは理由にせず、記録にだけ出す

意味：モデルがルールについて読むのは観測の `rules`（固定の表）と `rules_ext`（表にない効く項目）だけで、どちらも `play` の項目から作る（OBSERVATION §5.5）。
つまり「`same_play` が真」は「モデルに渡るルールの入力が同じ」と同じことになる。

**気をつけること**：`draws.suukaikan_ron_only`・`yakuman.tenhou_win_tile`・`chips.*` は「効かない」印だが、点数の受け渡しや流局の扱いは変わりうる。
今の完全一致ではこれらが違うモデルも選べないが、この案では選べるようになる（モデルから見たルールは同じなので、動きが壊れることはない）。

## 3. ほかの案
- (b) 持ち時間だけを外して比べる（`r.time = game.time` にそろえてから `==`）。1 行で済み、ほかの項目の扱いは今のまま。効かない項目が増えるたびに、そろえる行を足す必要がある（忘れると、また全部のモデルが選べなくなる）
- (c) 観測の `rule_features` と `rule_ext` の値の一致で比べる。意味は §2 と同じだが、どのキーが違うかを言えない

## 4. テストの案（項目が増えても崩れないこと）
カタログの項目を 1 つずつ全部回すので、項目を足すと自動で対象になる：
1. **全部の項目で 1 つだけ値を変える**：天鳳三麻から、その項目だけ違う値（真偽値は反対、数値は範囲の中の別の値、列挙は次の値、集合は 1 つ増減）にした表を作る。
   `diff` がそのキー 1 つだけを返し、`play` がカタログの印と同じ。`same_play` は印が「効く」なら偽、「効かない」なら真
2. **観測と合っていること**：同じ 1 つずつの変更で、`rule_features`・`rule_ext` が変わる ⇔ `same_play` が偽（mj-features のテスト）。印と観測の作り方がずれたら落ちる。
   組み合わせの確かめ（`Rules::validate`）を通らない値も比べられるよう、比べる口は確かめの前の `Rules` も受ける
3. 変えられる値が 1 つもない項目があれば落ちる（新しい種類 `Kind` を足したときの付け忘れを止める）
4. mj-wasm：持ち時間を 3.0 ＋ 20.0 にした対局で、天鳳三麻の manifest が選べる。`points`・`table.length` など効く項目が違えば今までどおり選べず、理由にキーの名前が出る

## 5. 決定
§2（効く項目だけを比べる）。テストは §4 の 1〜3 が `rules_diff.rs`（カタログの全項目を 1 つずつ）、2 の観測との一致が `crates/mj-features/tests/rules_diff_matches_features.rs`

## 6. 対戦のセッションへ：mj-wasm の直し方
`crates/mj-wasm/src/model.rs` の `check_manifest_for`（今は `Ok(r) if r == game`）を、次の形にする：
```rust
Ok(r) => {
    let keys: Vec<&str> = mj_core::rules_diff::diff(&r, &game).iter().filter(|d| d.play).map(|d| d.key).collect();
    if !keys.is_empty() { problems.push(format!("rules differ from the game: {}", keys.join(", "))); }
}
```
- 可否だけなら `mj_core::rules_diff::same_play(&r, &game)`
- `play` が偽の違い（持ち時間など）は可。出すなら記録にだけ
- テスト（§4 の 4）：持ち時間 3.0 ＋ 20.0 の対局で天鳳三麻の manifest が選べる。`points`・`table.length` などが違えば選べず、理由にキーの名前が出る
