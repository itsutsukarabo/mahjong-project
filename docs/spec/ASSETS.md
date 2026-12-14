# ASSETS — 素材の一覧（配信画面・牌譜再生画面）

画面で使っている、自分たちで作っていない素材（絵・録音・字体）の一覧。2026-12-11 オーナー：配信の規約違反を防ぐため、出どころを画面にも出す（STREAM_UI §3.12）。

**決まり**
- 素材を足す・替えるときは、**この一覧と画面の表記（`web/packages/credits/src/index.ts` の `CREDITS`）を同じコミットで直す**。`web/packages/credits/tests/credits.test.ts` が両方を突き合わせる（見出しの id・何に使っているか・名前・作者・使用許諾・配布元・表記の文・取得日）
- 使用許諾は配布元の文書（LICENSE など）を直接読んで確かめる。確かめられない素材は入れない。同じ配布元でも別の作者の注記があるもの（VCSL の Pipe Organ の Info.txt など）は、それぞれ確かめる
- 録音のフォルダには、配布元の LICENSE の写し（`LICENSE.txt`）と出典の表（`SOURCES.md`：元のファイルと手の加え方）を置く
- 他のゲームの絵・音・見た目は使わない・真似しない

2026-12-11 の時点で、使用許諾を確かめられない素材は **ない**。

## 使っている素材（画面の右下に出す）

### tiles-fluffy
- 何に使っているか：牌の絵（配信画面・牌譜再生画面の既定の絵）
- 名前：riichi-mahjong-tiles
- 作者：FluffyStuff
- 使用許諾：CC0 1.0（リポジトリの LICENSE.md：「This work is in the public domain. For more information, visit https://creativecommons.org/publicdomain/zero/1.0/.」）
- 配布元：https://github.com/FluffyStuff/riichi-mahjong-tiles
- 取得日：2026-12-05（コミット 26e127ba2117f45cdce5ea0225748cc0cfad3169。`Regular/` の SVG 38 ファイル。裏の絵 `Back.svg` は 2026-12-13 に外した）
- 置き場：`web/packages/render-2d/assets/tiles/fluffy/`（`LICENSE.md`・`SOURCE.md`）。REPLAY_UI §7
- 表記の文：牌の絵：riichi-mahjong-tiles（FluffyStuff、CC0 1.0）

### bgm-vcsl
- 何に使っているか：BGM の楽器の録音（ピアノ・グロッケンシュピール・バスドラム・スネア・ハイハット。`?bgm=synth` の合成音では使わない）
- 名前：Versilian Community Sample Library
- 作者：Versilian Studios
- 使用許諾：CC0 1.0（README：「This collection is under a Creative Commons 0 license. … no royalties, no credit, no special terms.」、LICENSE は CC0 1.0 Universal の全文）
- 配布元：https://github.com/sgossner/VCSL
- 取得日：2026-12-11（master）
- 置き場：`web/packages/audio/sounds/bgm/vcsl/`（`LICENSE.txt`・`SOURCES.md`）。STREAM_UI §3.9
- 表記の文：BGM の楽器の録音：Versilian Community Sample Library（Versilian Studios、CC0 1.0）
- 入れていないもの：Pipe Organ（`Info.txt` に別の許諾「Organ sampled by Simon Dalzell of Ivy Audio … Credit to both original author and Versilian Studios is encouraged.」。オーナーが聞いてから決める。使うときは、この一覧に別の項目として足し、表記に作者を入れる）

### se-vcsl
- 何に使っているか：効果音（打牌：ウッドブロック、鳴き：スリットドラム、立直・北抜き・和了・流局：ハンドチャイム。`?se=synth` の合成音では使わない）
- 名前：Versilian Community Sample Library
- 作者：Versilian Studios
- 使用許諾：CC0 1.0（BGM と同じ配布元・同じ文書）
- 配布元：https://github.com/sgossner/VCSL
- 取得日：2026-12-11（master）
- 置き場：`web/packages/audio/sounds/se/vcsl/`（`LICENSE.txt`・`SOURCES.md`）。STREAM_UI §3.11
- 表記の文：効果音：Versilian Community Sample Library（Versilian Studios、CC0 1.0）

### font-noto-sans-jp
- 何に使っているか：字体（画面の文字）。配信・牌譜再生・対戦の画面は、今は PC に入っている字体を使う（配信の PC の Windows の `NotoSansJP-VF.ttf`。入っていない PC では Yu Gothic UI・メイリオ）。
  ネットにつながらない画面（Electron のアプリ）のために、同梱の字体も置く（2026-12-14、GAME_UI §8.4-6）：`web/packages/fonts/files/NotoSansJP-wght400-900.woff2`（**4.37 MB**。google/fonts の `NotoSansJP[wght].ttf` の太さの軸を 400〜900 に絞った woff2。字は全部残す）、使用許諾の文 `OFL-NotoSansJP.txt`、出どころ `SOURCE.md`。
  読み込むのは `@mj/fonts` の `useBundledFont()` を呼んだ画面だけ（字体の名前 "Noto Sans JP" で足し、`Noto Sans CJK JP` のない PC では同梱の字で描く）。呼ばない画面の見た目は変わらない。Google Fonts からは読み込んでいない（今も前も）。**使っている画面**：配信（今の形・固定の形とも。2026-12-14、STREAM_UI §3.14。卓の字も配信の字体の並びにそろえ、どの PC でも同梱の字で描く）
- 名前：Noto Sans JP
- 作者：Google
- 使用許諾：SIL Open Font License 1.1（notofonts/noto-cjk の `Sans/LICENSE`、google/fonts の `ofl/notosansjp/METADATA.pb` の `license: "OFL"`）
- 配布元：https://fonts.google.com/noto/specimen/Noto+Sans+JP
- 取得日：2026-12-14（同梱のファイルを google/fonts の `ofl/notosansjp` から取得。最後のコミット `66a36c8`、2026-03-25。使用許諾は 2026-12-11 に確かめた）
- 表記の文：字体：Noto Sans JP（Google、SIL Open Font License 1.1）

## 既定では使わない素材（画面の表記には出さない）

| 素材 | 使う所 | 使用許諾 | 置き場 |
|---|---|---|---|
| Noto Serif JP Bold（© 2017-2024 Adobe）の字の形（使う字だけをパスにしたもの） | 自前の牌の絵（`?tiles=own`・`?tiles=svg` のときだけ） | SIL Open Font License 1.1 | `web/packages/render-2d/assets/fonts/OFL-NotoSerifJP.txt`、REPLAY_UI §7.1 |

## 素材ではないもの（参考）
- 伏せた牌の裏の絵：自作（光沢のある無地の黒。コードで描く SVG：`web/packages/render-2d/src/tile-art.ts` の `?`、色と光沢の強さは `TILE_STYLE` の `back`・`backGloss`・`backSide`・`backEdge`）。配信画面・牌譜再生画面・対戦の画面で同じ。素材を使わないので、ほかの人の権利はない
- 自前の音：BGM の合成音（`?bgm=synth`）・効果音の合成音（`?se=synth`）はブラウザの中で作る音で、録音を使わない
- ライブラリ：Tone.js（MIT。BGM と効果音を鳴らす）。ライブラリの使用許諾は `pnpm-lock.yaml` の依存と同じ扱い（画面の表記には出さない）
