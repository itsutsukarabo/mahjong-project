# 赤・銀・金・虹の牌の絵（出典と手の加え方）

オーナー 2026-12-27：全部の種類の牌（34 種）の赤・銀・金・虹を、前もって用意する。**今はどのルールでも使わない**（`src/tile-faces.ts` の `tileFace`・`table-model` の `FEVER_NOTATION`・牌の一枚絵 `loadTileSet` にはつないでいない。新しい牌の表記は LOG_FORMAT で決める）。
作るのは `scripts/gen-color-tiles.mjs`（手で直さない）。色を替える関数は `scripts/tile-colors/recolor.mjs`、絵の組ごとの設定は `scripts/tile-colors/sets.json` の `fluffy`（色の部分の色・残す地の色・白の扱い・ファイルの名前の付け方）。一覧 `index.json`（元の絵 → 色 → `assets/tiles` からの道。135 枚）もそのスクリプトが書く。新しい牌の絵が来た時の作り直しの手順は同じフォルダの `README.md`。使用許諾の全文は同じフォルダの `LICENSE.md`。

- 元の絵：FluffyStuff の riichi-mahjong-tiles（CC0 1.0、パブリックドメイン）の `Regular/` の SVG。`../fluffy/` に置いているもの（コミット 26e127ba2117f45cdce5ea0225748cc0cfad3169、2026-12-05 取得）。ほかの素材・字体は使っていない
- 大きさ・座標は元の絵のまま（300 × 400。表の地 `../fluffy/Front.svg` の上に重ねて使う）。defs の中（元の絵の型など）は変えていない
- **色の部分**：絵の本体（defs の外）の塗り・線の色のうち、`#000000`・`#000037`・`#004900`・`#b93c3c`（今の赤 7・虹 7 と同じ 4 色）と、風牌の字の紺 `#19328c`・`#142896`。本体にあるほかの色は地の白 `#ffffff` だけで、白はどの色でもそのまま残す。色が何色も入っている牌（1 筒・1 索・9 筒・發など）も、色の部分は全部同じ 1 色（または同じ流れ）にする。形（丸・線・鳥・字）は変えない
- 数：34 種 × 4 色 − 1（中の赤は作らない：中はもともと赤で見分けがつかない。オーナーの決め）＝ 135 枚。そのうち 9 枚は**今のファイルをそのまま使い、作らない**（1 バイトも変えない）：赤 5（`../fluffy/Man5-Dora.svg`・`Pin5-Dora.svg`・`Sou5-Dora.svg`、FluffyStuff の元の赤 5）、赤 7・虹 7（`../fever/Man7-Red.svg` など 6 枚、`scripts/gen-fever-tiles.mjs` が作ったもの）。このフォルダに置くのは残りの 126 枚

## 塗り方
- **赤**（`*-Red.svg`）：色の部分を `#d71e1e` に置き換える。今の赤 5（FluffyStuff の `*5-Dora`）・赤 7 と同じ置き換え
- **虹**（`*-Rainbow.svg`）：今の虹 7 と同じ。色の部分を消し、同じ形を型（mask）にして、虹の流れの四角を重ねる。流れは左上（幅の 10%・高さの 8%）→ 右下（幅の 90%・高さの 92%）、色は `#e0262b`・`#f28a17`・`#e6c11c`・`#2f9e44`・`#1c7ed6`・`#7048e8`（流れの 12% 〜 88% に等しい間で）
- **銀**（`*-Silver.svg`）・**金**（`*-Gold.svg`）：虹と同じ型に、金属の明るさの流れの四角を重ねる（配信が決めた。ほかのゲームの見た目は見ていない。**オーナー 2026-12-27：一覧を見て、この塗り方のままと決めた**）。流れの向きと長さは虹と同じ（左上 → 右下）で、暗い・明るいを 2 回くり返して光の当たり方を出す
  - 銀：0% `#363d48`・24% `#5e6875`・42% `#76808d`・58% `#444c58`・78% `#6a7481`・100% `#363d48`（少し青みのある灰）
  - 金：0% `#5a3e05`・24% `#946b08`・42% `#b0841a`・58% `#704f06`・78% `#a37810`・100% `#5a3e05`
  - どちらも一番明るい所で、表の地 `#f5f0eb` との明るさの比が 3 以上（銀 3.54・金 3.01。WCAG の相対輝度で数えた）。最初の案（銀の一番明るい所 `#959fab`、比 2.37）は、1280×720 の小さい牌で萬子の数字の細い線が地に溶けかけたので、暗い側に寄せた
- 型を作るとき、写した本体の中の id を付け替え、写しの中の `use` は写しの中を指すようにする（元の id のままだと、`use` が色を消した本体を指して型が欠ける：1 筒・2 筒・1 索）
- **白**（`Haku-*.svg`）：元の白は絵の本体が空（色の部分がない）。**二重の枠**を足し、その枠を色の部分として、上と同じ塗り方にかける（赤は `#d71e1e`、銀・金・虹は型にして流れで塗る）。元の白（何もない）とも、白ポッチ（真ん中に金の丸）とも重ならない
  - **オーナー 2026-12-27：一覧で見せた 3 つの案（A 太い枠・B 四隅のかぎ・C 二重の枠）から案 C に決めた**。案 A・B は作りから外した（スクリプトの `--haku` もなくした）
  - 寸法（幅 300 × 高さ 400 の絵で）：外の枠は左右の余白 38・上下の余白 48・角の丸み 28。外の輪は幅 14、間 14、内の輪は幅 8（角の丸み 18・12・8）。牌の幅に比べて伸び縮みする（`recolor.mjs` の `FRAME`・`doubleFramePath`。幅 ÷ 300 を掛ける）
  - 枠の色は、設定の色の部分の先頭の色（`#000000`）で描いてから塗る（偶奇の塗りで穴をあけたパス 1 本、`id="mj-haku-mark"`）
  - 見分けやすさ（`scripts/tile-colors/check.mjs`、2026-12-27）：23×31 に縮めた時の銀と金の差が 6.9 で、ほかの牌（一番近い組でも 8.0）より小さい。枠の線が細く、縮めると地と混ざるため［推測］。28×38 では目で見分けられる**オーナー 2026-12-27：今のままにする。白の銀・金は今はどのルールでも使わないので、使う時に考え直す**

## ファイルごとの表
| ファイル | 牌 | 色 | 元の絵 | 手の加え方 |
|---|---|---|---|---|
| `Man1-Red.svg` | 萬子 1 | 赤 | `../fluffy/Man1.svg` | 色の部分を `#d71e1e` に置き換え |
| `Man1-Silver.svg` | 萬子 1 | 銀 | `../fluffy/Man1.svg` | 色の部分を型にして銀の流れで塗る |
| `Man1-Gold.svg` | 萬子 1 | 金 | `../fluffy/Man1.svg` | 色の部分を型にして金の流れで塗る |
| `Man1-Rainbow.svg` | 萬子 1 | 虹 | `../fluffy/Man1.svg` | 色の部分を型にして虹の流れで塗る |
| `Man2-Red.svg` | 萬子 2 | 赤 | `../fluffy/Man2.svg` | 色の部分を `#d71e1e` に置き換え |
| `Man2-Silver.svg` | 萬子 2 | 銀 | `../fluffy/Man2.svg` | 色の部分を型にして銀の流れで塗る |
| `Man2-Gold.svg` | 萬子 2 | 金 | `../fluffy/Man2.svg` | 色の部分を型にして金の流れで塗る |
| `Man2-Rainbow.svg` | 萬子 2 | 虹 | `../fluffy/Man2.svg` | 色の部分を型にして虹の流れで塗る |
| `Man3-Red.svg` | 萬子 3 | 赤 | `../fluffy/Man3.svg` | 色の部分を `#d71e1e` に置き換え |
| `Man3-Silver.svg` | 萬子 3 | 銀 | `../fluffy/Man3.svg` | 色の部分を型にして銀の流れで塗る |
| `Man3-Gold.svg` | 萬子 3 | 金 | `../fluffy/Man3.svg` | 色の部分を型にして金の流れで塗る |
| `Man3-Rainbow.svg` | 萬子 3 | 虹 | `../fluffy/Man3.svg` | 色の部分を型にして虹の流れで塗る |
| `Man4-Red.svg` | 萬子 4 | 赤 | `../fluffy/Man4.svg` | 色の部分を `#d71e1e` に置き換え |
| `Man4-Silver.svg` | 萬子 4 | 銀 | `../fluffy/Man4.svg` | 色の部分を型にして銀の流れで塗る |
| `Man4-Gold.svg` | 萬子 4 | 金 | `../fluffy/Man4.svg` | 色の部分を型にして金の流れで塗る |
| `Man4-Rainbow.svg` | 萬子 4 | 虹 | `../fluffy/Man4.svg` | 色の部分を型にして虹の流れで塗る |
| `../fluffy/Man5-Dora.svg` | 萬子 5 | 赤 | — | **今のファイルをそのまま使う**（作らない。1 バイトも変えない） |
| `Man5-Silver.svg` | 萬子 5 | 銀 | `../fluffy/Man5.svg` | 色の部分を型にして銀の流れで塗る |
| `Man5-Gold.svg` | 萬子 5 | 金 | `../fluffy/Man5.svg` | 色の部分を型にして金の流れで塗る |
| `Man5-Rainbow.svg` | 萬子 5 | 虹 | `../fluffy/Man5.svg` | 色の部分を型にして虹の流れで塗る |
| `Man6-Red.svg` | 萬子 6 | 赤 | `../fluffy/Man6.svg` | 色の部分を `#d71e1e` に置き換え |
| `Man6-Silver.svg` | 萬子 6 | 銀 | `../fluffy/Man6.svg` | 色の部分を型にして銀の流れで塗る |
| `Man6-Gold.svg` | 萬子 6 | 金 | `../fluffy/Man6.svg` | 色の部分を型にして金の流れで塗る |
| `Man6-Rainbow.svg` | 萬子 6 | 虹 | `../fluffy/Man6.svg` | 色の部分を型にして虹の流れで塗る |
| `../fever/Man7-Red.svg` | 萬子 7 | 赤 | — | **今のファイルをそのまま使う**（作らない。1 バイトも変えない） |
| `Man7-Silver.svg` | 萬子 7 | 銀 | `../fluffy/Man7.svg` | 色の部分を型にして銀の流れで塗る |
| `Man7-Gold.svg` | 萬子 7 | 金 | `../fluffy/Man7.svg` | 色の部分を型にして金の流れで塗る |
| `../fever/Man7-Rainbow.svg` | 萬子 7 | 虹 | — | **今のファイルをそのまま使う**（作らない。1 バイトも変えない） |
| `Man8-Red.svg` | 萬子 8 | 赤 | `../fluffy/Man8.svg` | 色の部分を `#d71e1e` に置き換え |
| `Man8-Silver.svg` | 萬子 8 | 銀 | `../fluffy/Man8.svg` | 色の部分を型にして銀の流れで塗る |
| `Man8-Gold.svg` | 萬子 8 | 金 | `../fluffy/Man8.svg` | 色の部分を型にして金の流れで塗る |
| `Man8-Rainbow.svg` | 萬子 8 | 虹 | `../fluffy/Man8.svg` | 色の部分を型にして虹の流れで塗る |
| `Man9-Red.svg` | 萬子 9 | 赤 | `../fluffy/Man9.svg` | 色の部分を `#d71e1e` に置き換え |
| `Man9-Silver.svg` | 萬子 9 | 銀 | `../fluffy/Man9.svg` | 色の部分を型にして銀の流れで塗る |
| `Man9-Gold.svg` | 萬子 9 | 金 | `../fluffy/Man9.svg` | 色の部分を型にして金の流れで塗る |
| `Man9-Rainbow.svg` | 萬子 9 | 虹 | `../fluffy/Man9.svg` | 色の部分を型にして虹の流れで塗る |
| `Pin1-Red.svg` | 筒子 1 | 赤 | `../fluffy/Pin1.svg` | 色の部分を `#d71e1e` に置き換え |
| `Pin1-Silver.svg` | 筒子 1 | 銀 | `../fluffy/Pin1.svg` | 色の部分を型にして銀の流れで塗る |
| `Pin1-Gold.svg` | 筒子 1 | 金 | `../fluffy/Pin1.svg` | 色の部分を型にして金の流れで塗る |
| `Pin1-Rainbow.svg` | 筒子 1 | 虹 | `../fluffy/Pin1.svg` | 色の部分を型にして虹の流れで塗る |
| `Pin2-Red.svg` | 筒子 2 | 赤 | `../fluffy/Pin2.svg` | 色の部分を `#d71e1e` に置き換え |
| `Pin2-Silver.svg` | 筒子 2 | 銀 | `../fluffy/Pin2.svg` | 色の部分を型にして銀の流れで塗る |
| `Pin2-Gold.svg` | 筒子 2 | 金 | `../fluffy/Pin2.svg` | 色の部分を型にして金の流れで塗る |
| `Pin2-Rainbow.svg` | 筒子 2 | 虹 | `../fluffy/Pin2.svg` | 色の部分を型にして虹の流れで塗る |
| `Pin3-Red.svg` | 筒子 3 | 赤 | `../fluffy/Pin3.svg` | 色の部分を `#d71e1e` に置き換え |
| `Pin3-Silver.svg` | 筒子 3 | 銀 | `../fluffy/Pin3.svg` | 色の部分を型にして銀の流れで塗る |
| `Pin3-Gold.svg` | 筒子 3 | 金 | `../fluffy/Pin3.svg` | 色の部分を型にして金の流れで塗る |
| `Pin3-Rainbow.svg` | 筒子 3 | 虹 | `../fluffy/Pin3.svg` | 色の部分を型にして虹の流れで塗る |
| `Pin4-Red.svg` | 筒子 4 | 赤 | `../fluffy/Pin4.svg` | 色の部分を `#d71e1e` に置き換え |
| `Pin4-Silver.svg` | 筒子 4 | 銀 | `../fluffy/Pin4.svg` | 色の部分を型にして銀の流れで塗る |
| `Pin4-Gold.svg` | 筒子 4 | 金 | `../fluffy/Pin4.svg` | 色の部分を型にして金の流れで塗る |
| `Pin4-Rainbow.svg` | 筒子 4 | 虹 | `../fluffy/Pin4.svg` | 色の部分を型にして虹の流れで塗る |
| `../fluffy/Pin5-Dora.svg` | 筒子 5 | 赤 | — | **今のファイルをそのまま使う**（作らない。1 バイトも変えない） |
| `Pin5-Silver.svg` | 筒子 5 | 銀 | `../fluffy/Pin5.svg` | 色の部分を型にして銀の流れで塗る |
| `Pin5-Gold.svg` | 筒子 5 | 金 | `../fluffy/Pin5.svg` | 色の部分を型にして金の流れで塗る |
| `Pin5-Rainbow.svg` | 筒子 5 | 虹 | `../fluffy/Pin5.svg` | 色の部分を型にして虹の流れで塗る |
| `Pin6-Red.svg` | 筒子 6 | 赤 | `../fluffy/Pin6.svg` | 色の部分を `#d71e1e` に置き換え |
| `Pin6-Silver.svg` | 筒子 6 | 銀 | `../fluffy/Pin6.svg` | 色の部分を型にして銀の流れで塗る |
| `Pin6-Gold.svg` | 筒子 6 | 金 | `../fluffy/Pin6.svg` | 色の部分を型にして金の流れで塗る |
| `Pin6-Rainbow.svg` | 筒子 6 | 虹 | `../fluffy/Pin6.svg` | 色の部分を型にして虹の流れで塗る |
| `../fever/Pin7-Red.svg` | 筒子 7 | 赤 | — | **今のファイルをそのまま使う**（作らない。1 バイトも変えない） |
| `Pin7-Silver.svg` | 筒子 7 | 銀 | `../fluffy/Pin7.svg` | 色の部分を型にして銀の流れで塗る |
| `Pin7-Gold.svg` | 筒子 7 | 金 | `../fluffy/Pin7.svg` | 色の部分を型にして金の流れで塗る |
| `../fever/Pin7-Rainbow.svg` | 筒子 7 | 虹 | — | **今のファイルをそのまま使う**（作らない。1 バイトも変えない） |
| `Pin8-Red.svg` | 筒子 8 | 赤 | `../fluffy/Pin8.svg` | 色の部分を `#d71e1e` に置き換え |
| `Pin8-Silver.svg` | 筒子 8 | 銀 | `../fluffy/Pin8.svg` | 色の部分を型にして銀の流れで塗る |
| `Pin8-Gold.svg` | 筒子 8 | 金 | `../fluffy/Pin8.svg` | 色の部分を型にして金の流れで塗る |
| `Pin8-Rainbow.svg` | 筒子 8 | 虹 | `../fluffy/Pin8.svg` | 色の部分を型にして虹の流れで塗る |
| `Pin9-Red.svg` | 筒子 9 | 赤 | `../fluffy/Pin9.svg` | 色の部分を `#d71e1e` に置き換え |
| `Pin9-Silver.svg` | 筒子 9 | 銀 | `../fluffy/Pin9.svg` | 色の部分を型にして銀の流れで塗る |
| `Pin9-Gold.svg` | 筒子 9 | 金 | `../fluffy/Pin9.svg` | 色の部分を型にして金の流れで塗る |
| `Pin9-Rainbow.svg` | 筒子 9 | 虹 | `../fluffy/Pin9.svg` | 色の部分を型にして虹の流れで塗る |
| `Sou1-Red.svg` | 索子 1 | 赤 | `../fluffy/Sou1.svg` | 色の部分を `#d71e1e` に置き換え |
| `Sou1-Silver.svg` | 索子 1 | 銀 | `../fluffy/Sou1.svg` | 色の部分を型にして銀の流れで塗る |
| `Sou1-Gold.svg` | 索子 1 | 金 | `../fluffy/Sou1.svg` | 色の部分を型にして金の流れで塗る |
| `Sou1-Rainbow.svg` | 索子 1 | 虹 | `../fluffy/Sou1.svg` | 色の部分を型にして虹の流れで塗る |
| `Sou2-Red.svg` | 索子 2 | 赤 | `../fluffy/Sou2.svg` | 色の部分を `#d71e1e` に置き換え |
| `Sou2-Silver.svg` | 索子 2 | 銀 | `../fluffy/Sou2.svg` | 色の部分を型にして銀の流れで塗る |
| `Sou2-Gold.svg` | 索子 2 | 金 | `../fluffy/Sou2.svg` | 色の部分を型にして金の流れで塗る |
| `Sou2-Rainbow.svg` | 索子 2 | 虹 | `../fluffy/Sou2.svg` | 色の部分を型にして虹の流れで塗る |
| `Sou3-Red.svg` | 索子 3 | 赤 | `../fluffy/Sou3.svg` | 色の部分を `#d71e1e` に置き換え |
| `Sou3-Silver.svg` | 索子 3 | 銀 | `../fluffy/Sou3.svg` | 色の部分を型にして銀の流れで塗る |
| `Sou3-Gold.svg` | 索子 3 | 金 | `../fluffy/Sou3.svg` | 色の部分を型にして金の流れで塗る |
| `Sou3-Rainbow.svg` | 索子 3 | 虹 | `../fluffy/Sou3.svg` | 色の部分を型にして虹の流れで塗る |
| `Sou4-Red.svg` | 索子 4 | 赤 | `../fluffy/Sou4.svg` | 色の部分を `#d71e1e` に置き換え |
| `Sou4-Silver.svg` | 索子 4 | 銀 | `../fluffy/Sou4.svg` | 色の部分を型にして銀の流れで塗る |
| `Sou4-Gold.svg` | 索子 4 | 金 | `../fluffy/Sou4.svg` | 色の部分を型にして金の流れで塗る |
| `Sou4-Rainbow.svg` | 索子 4 | 虹 | `../fluffy/Sou4.svg` | 色の部分を型にして虹の流れで塗る |
| `../fluffy/Sou5-Dora.svg` | 索子 5 | 赤 | — | **今のファイルをそのまま使う**（作らない。1 バイトも変えない） |
| `Sou5-Silver.svg` | 索子 5 | 銀 | `../fluffy/Sou5.svg` | 色の部分を型にして銀の流れで塗る |
| `Sou5-Gold.svg` | 索子 5 | 金 | `../fluffy/Sou5.svg` | 色の部分を型にして金の流れで塗る |
| `Sou5-Rainbow.svg` | 索子 5 | 虹 | `../fluffy/Sou5.svg` | 色の部分を型にして虹の流れで塗る |
| `Sou6-Red.svg` | 索子 6 | 赤 | `../fluffy/Sou6.svg` | 色の部分を `#d71e1e` に置き換え |
| `Sou6-Silver.svg` | 索子 6 | 銀 | `../fluffy/Sou6.svg` | 色の部分を型にして銀の流れで塗る |
| `Sou6-Gold.svg` | 索子 6 | 金 | `../fluffy/Sou6.svg` | 色の部分を型にして金の流れで塗る |
| `Sou6-Rainbow.svg` | 索子 6 | 虹 | `../fluffy/Sou6.svg` | 色の部分を型にして虹の流れで塗る |
| `../fever/Sou7-Red.svg` | 索子 7 | 赤 | — | **今のファイルをそのまま使う**（作らない。1 バイトも変えない） |
| `Sou7-Silver.svg` | 索子 7 | 銀 | `../fluffy/Sou7.svg` | 色の部分を型にして銀の流れで塗る |
| `Sou7-Gold.svg` | 索子 7 | 金 | `../fluffy/Sou7.svg` | 色の部分を型にして金の流れで塗る |
| `../fever/Sou7-Rainbow.svg` | 索子 7 | 虹 | — | **今のファイルをそのまま使う**（作らない。1 バイトも変えない） |
| `Sou8-Red.svg` | 索子 8 | 赤 | `../fluffy/Sou8.svg` | 色の部分を `#d71e1e` に置き換え |
| `Sou8-Silver.svg` | 索子 8 | 銀 | `../fluffy/Sou8.svg` | 色の部分を型にして銀の流れで塗る |
| `Sou8-Gold.svg` | 索子 8 | 金 | `../fluffy/Sou8.svg` | 色の部分を型にして金の流れで塗る |
| `Sou8-Rainbow.svg` | 索子 8 | 虹 | `../fluffy/Sou8.svg` | 色の部分を型にして虹の流れで塗る |
| `Sou9-Red.svg` | 索子 9 | 赤 | `../fluffy/Sou9.svg` | 色の部分を `#d71e1e` に置き換え |
| `Sou9-Silver.svg` | 索子 9 | 銀 | `../fluffy/Sou9.svg` | 色の部分を型にして銀の流れで塗る |
| `Sou9-Gold.svg` | 索子 9 | 金 | `../fluffy/Sou9.svg` | 色の部分を型にして金の流れで塗る |
| `Sou9-Rainbow.svg` | 索子 9 | 虹 | `../fluffy/Sou9.svg` | 色の部分を型にして虹の流れで塗る |
| `Ton-Red.svg` | 東 | 赤 | `../fluffy/Ton.svg` | 色の部分を `#d71e1e` に置き換え |
| `Ton-Silver.svg` | 東 | 銀 | `../fluffy/Ton.svg` | 色の部分を型にして銀の流れで塗る |
| `Ton-Gold.svg` | 東 | 金 | `../fluffy/Ton.svg` | 色の部分を型にして金の流れで塗る |
| `Ton-Rainbow.svg` | 東 | 虹 | `../fluffy/Ton.svg` | 色の部分を型にして虹の流れで塗る |
| `Nan-Red.svg` | 南 | 赤 | `../fluffy/Nan.svg` | 色の部分を `#d71e1e` に置き換え |
| `Nan-Silver.svg` | 南 | 銀 | `../fluffy/Nan.svg` | 色の部分を型にして銀の流れで塗る |
| `Nan-Gold.svg` | 南 | 金 | `../fluffy/Nan.svg` | 色の部分を型にして金の流れで塗る |
| `Nan-Rainbow.svg` | 南 | 虹 | `../fluffy/Nan.svg` | 色の部分を型にして虹の流れで塗る |
| `Shaa-Red.svg` | 西 | 赤 | `../fluffy/Shaa.svg` | 色の部分を `#d71e1e` に置き換え |
| `Shaa-Silver.svg` | 西 | 銀 | `../fluffy/Shaa.svg` | 色の部分を型にして銀の流れで塗る |
| `Shaa-Gold.svg` | 西 | 金 | `../fluffy/Shaa.svg` | 色の部分を型にして金の流れで塗る |
| `Shaa-Rainbow.svg` | 西 | 虹 | `../fluffy/Shaa.svg` | 色の部分を型にして虹の流れで塗る |
| `Pei-Red.svg` | 北 | 赤 | `../fluffy/Pei.svg` | 色の部分を `#d71e1e` に置き換え |
| `Pei-Silver.svg` | 北 | 銀 | `../fluffy/Pei.svg` | 色の部分を型にして銀の流れで塗る |
| `Pei-Gold.svg` | 北 | 金 | `../fluffy/Pei.svg` | 色の部分を型にして金の流れで塗る |
| `Pei-Rainbow.svg` | 北 | 虹 | `../fluffy/Pei.svg` | 色の部分を型にして虹の流れで塗る |
| `Haku-Red.svg` | 白 | 赤 | `../fluffy/Haku.svg` | 色の部分を `#d71e1e` に置き換え（白の二重の枠を足して、その枠を色の部分にする） |
| `Haku-Silver.svg` | 白 | 銀 | `../fluffy/Haku.svg` | 色の部分を型にして銀の流れで塗る（白の二重の枠を足して、その枠を色の部分にする） |
| `Haku-Gold.svg` | 白 | 金 | `../fluffy/Haku.svg` | 色の部分を型にして金の流れで塗る（白の二重の枠を足して、その枠を色の部分にする） |
| `Haku-Rainbow.svg` | 白 | 虹 | `../fluffy/Haku.svg` | 色の部分を型にして虹の流れで塗る（白の二重の枠を足して、その枠を色の部分にする） |
| `Hatsu-Red.svg` | 發 | 赤 | `../fluffy/Hatsu.svg` | 色の部分を `#d71e1e` に置き換え |
| `Hatsu-Silver.svg` | 發 | 銀 | `../fluffy/Hatsu.svg` | 色の部分を型にして銀の流れで塗る |
| `Hatsu-Gold.svg` | 發 | 金 | `../fluffy/Hatsu.svg` | 色の部分を型にして金の流れで塗る |
| `Hatsu-Rainbow.svg` | 發 | 虹 | `../fluffy/Hatsu.svg` | 色の部分を型にして虹の流れで塗る |
| （なし） | 中 | 赤 | — | 作らない（中はもともと赤。オーナーの決め） |
| `Chun-Silver.svg` | 中 | 銀 | `../fluffy/Chun.svg` | 色の部分を型にして銀の流れで塗る |
| `Chun-Gold.svg` | 中 | 金 | `../fluffy/Chun.svg` | 色の部分を型にして金の流れで塗る |
| `Chun-Rainbow.svg` | 中 | 虹 | `../fluffy/Chun.svg` | 色の部分を型にして虹の流れで塗る |
