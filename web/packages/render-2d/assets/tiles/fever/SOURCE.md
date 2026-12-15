# フィーバーの牌の絵（出典と手の加え方）

GAME_UI §10.1.7、オーナーの決定 2026-12-15（描き方は全部 案 A）。作るのは `scripts/gen-fever-tiles.mjs`（手で直さない）。
牌の表記 → ファイルの名前は `src/tile-faces.ts` の `tileFace`（1 か所）。使用許諾の全文は同じフォルダの `LICENSE.md`。

- 元の絵：FluffyStuff の riichi-mahjong-tiles（CC0 1.0、パブリックドメイン）の `Regular/` の SVG。`../fluffy/` に置いているもの（コミット 26e127ba2117f45cdce5ea0225748cc0cfad3169、2026-12-05 取得）
- 字の形（フィ・バだけ）：Noto Serif JP Bold（© 2017-2024 Adobe、SIL Open Font License 1.1）。
  入手：https://github.com/notofonts/noto-cjk/raw/main/Serif/SubsetOTF/JP/NotoSerifJP-Bold.otf（2026-12-15 取得）。
  字をパスにして SVG に入れた（フォントのファイルは置いていない。自前の牌の字 `src/tile-glyphs.ts` と同じ出どころ）
- 大きさ・座標は元の絵のまま（表の地 `../fluffy/Front.svg` の上に重ねて使う）。defs の中（元の絵の型など）は変えていない

| ファイル | 牌（表記） | 元の絵 | 手の加え方 |
|---|---|---|---|
| `Man7-Red.svg` | 赤 7 萬（`7mr`） | `Man7.svg` | 色の部分（`#000000`・`#000037`・`#004900`・`#b93c3c`。塗りと線）を `#d71e1e` に置き換えた。元の赤 5（`Man5-Dora.svg` など）と `Man5.svg` の違いと同じ置き換え |
| `Pin7-Red.svg` | 赤 7 筒（`7pr`） | `Pin7.svg` | 同上 |
| `Sou7-Red.svg` | 赤 7 索（`7sr`） | `Sou7.svg` | 同上 |
| `Man7-Rainbow.svg` | 虹 7 萬（`7mR`） | `Man7.svg` | 色の部分を消し、同じ形を型（mask）にして、虹の流れ（左上 → 右下：`#e0262b`・`#f28a17`・`#e6c11c`・`#2f9e44`・`#1c7ed6`・`#7048e8`）の四角を重ねた |
| `Pin7-Rainbow.svg` | 虹 7 筒（`7pR`） | `Pin7.svg` | 同上 |
| `Sou7-Rainbow.svg` | 虹 7 索（`7sR`） | `Sou7.svg` | 同上 |
| `Haku-Pocchi.svg` | 白ポッチ（`Pp`） | `Haku.svg` | 真ん中に金の小さな丸（`#c9a227`、半径は絵の幅の 8.5%）を足した |
| `Man-Fi.svg` | フィ萬（仮の表記 `Fm`。段 F1-5 で決まる） | `Man7.svg` | 数字「七」（黒い形）を消し、同じ外枠に収まる大きさで字「フィ」（黒）を置いた。萬の字はそのまま |
| `Man-Ba.svg` | バ萬（仮の表記 `Bm`。段 F1-5 で決まる） | `Man7.svg` | 数字「七」を消し、字「バ」（黒）を置いた |
