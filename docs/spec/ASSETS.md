# ASSETS — 素材とプログラムの一覧（配信画面・牌譜再生画面・対戦の画面）

画面で使っている、自分たちで作っていない素材（絵・録音・字体）と、配る画面に入るプログラムの一覧。2026-12-11 オーナー：配信の規約違反を防ぐため、出どころを画面にも出す（STREAM_UI §3.12）。2026-12-15 オーナー：プログラムの使用許諾の一覧と全文、対戦の画面での使い道を足す（下の「プログラム」）。

**決まり**
- 素材を足す・替えるときは、**この一覧と画面の表記（`web/packages/credits/src/index.ts` の `CREDITS`）を同じコミットで直す**。`web/packages/credits/tests/credits.test.ts` が両方を突き合わせる（見出しの id・何に使っているか・名前・作者・使用許諾・配布元・表記の文・取得日）
- 使用許諾は配布元の文書（LICENSE など）を直接読んで確かめる。確かめられない素材は入れない。同じ配布元でも別の作者の注記があるもの（VCSL の Pipe Organ の Info.txt など）は、それぞれ確かめる
- 録音のフォルダには、配布元の LICENSE の写し（`LICENSE.txt`）と出典の表（`SOURCES.md`：元のファイルと手の加え方）を置く
- 他のゲームの絵・音・見た目は使わない・真似しない

2026-12-11 の時点で、使用許諾を確かめられない素材は **ない**。

## 使っている素材（画面の右下に出す）

### tiles-fluffy
- 何に使っているか：牌の絵（配信画面・牌譜再生画面・対戦の画面〔ブラウザと PC のアプリ〕の既定の絵）
- 名前：riichi-mahjong-tiles
- 作者：FluffyStuff
- 使用許諾：CC0 1.0（リポジトリの LICENSE.md：「This work is in the public domain. For more information, visit https://creativecommons.org/publicdomain/zero/1.0/.」）
- 配布元：https://github.com/FluffyStuff/riichi-mahjong-tiles
- 取得日：2026-12-05（コミット 26e127ba2117f45cdce5ea0225748cc0cfad3169。`Regular/` の SVG 38 ファイル。裏の絵 `Back.svg` は 2026-12-13 に外した）
- 置き場：`web/packages/render-2d/assets/tiles/fluffy/`（`LICENSE.md`・`SOURCE.md`）。REPLAY_UI §7
- 表記の文：牌の絵：riichi-mahjong-tiles（FluffyStuff、CC0 1.0）

### tiles-fever
- 何に使っているか：フィーバーの牌の絵（赤 7〔`7mr`・`7pr`・`7sr`〕・虹 7〔`7mn`・`7pn`・`7sn`〕・白ポッチ〔`Pp`〕・フィ萬・バ萬。GAME_UI §10.1.7、オーナーの決定 2026-12-15：描き方は全部 案 A）。フィーバーの牌を描く画面だけ（`prepareTiles(…, { fever: true })`）で読み、画面の表記も `activeCredits({ …, fever: true })` のときだけ出す（`FEVER_TILES_CREDIT`。いつも出す `CREDITS` には入れない）。天鳳三麻・雀魂三麻の画面は、読むファイル・一枚絵・表記とも変わらない。対戦の画面へつなぐのは対戦のセッション（2026-12-15 オーナー）
- 名前：riichi-mahjong-tiles に手を加えたもの（フィ・バの字：Noto Serif JP）
- 作者：FluffyStuff・Adobe
- 使用許諾：CC0 1.0・SIL Open Font License 1.1（絵は tiles-fluffy と同じ CC0。フィ萬・バ萬の字の形は Noto Serif JP Bold〔© 2017-2024 Adobe〕を SVG のパスにしたもので OFL 1.1。両方の全文を置き場の `LICENSE.md` に写した）
- 配布元：https://github.com/FluffyStuff/riichi-mahjong-tiles（字の形：https://github.com/notofonts/noto-cjk の `Serif/SubsetOTF/JP/NotoSerifJP-Bold.otf`）
- 取得日：2026-12-15（作った日。元の絵は tiles-fluffy の 2026-12-05 取得のもの、字体は 2026-12-15 取得）
- 手の加え方：元の `Man7`・`Pin7`・`Sou7`・`Haku` の SVG から `web/packages/render-2d/scripts/gen-fever-tiles.mjs` が作る（手で直さない）。赤 7 は元の赤 5 と同じ色の置き換え（色の部分を `#d71e1e`）、虹 7 は色の部分を型にして虹の流れ（左上 → 右下）で塗る、白ポッチは白の真ん中に金の小さな丸、フィ萬・バ萬は 7 萬の数字「七」を字「フィ」「バ」（黒）に替える。ファイルごとの表は置き場の `SOURCE.md`
- 牌の表記 → 絵：`web/packages/render-2d/src/tile-faces.ts` の `tileFace`（1 か所。2D の一枚絵と 3D の面が同じ表を引く）。フィーバーの牌の表記は `web/packages/table-model/src/tile-notation.ts` の `FEVER_NOTATION`（LOG_FORMAT §3 の v0.7：フィ萬 `Fm`・バ萬 `Bm`・虹 7 `7mn`）
- 置き場：`web/packages/render-2d/assets/tiles/fever/`（`LICENSE.md`・`SOURCE.md`）。REPLAY_UI §7
- **前もって用意した赤・銀・金・虹の牌（2026-12-27 オーナー。まだどの画面でも使わない：`tileFace`・`FEVER_NOTATION`・一枚絵につないでいないので、画面の表記にも出ない）**：全部の種類の牌（萬・筒・索 1〜9、東南西北白發中の 34 種）× 赤・銀・金・虹 − 中の赤 ＝ 135 枚。元は tiles-fluffy の SVG だけ（CC0 1.0。字体などほかの素材は使っていない）。`web/packages/render-2d/scripts/gen-color-tiles.mjs` が作る（手で直さない）。赤は色の部分を `#d71e1e`（今の赤 5・赤 7 と同じ置き換え）、虹は今の虹 7 と同じ流れ（左上 → 右下）、銀・金は同じ型に金属の明るさの流れ（配信が決めた色の値は置き場の `SOURCE.md`。オーナー 2026-12-27：この塗り方のままと決めた）、白は色の部分がないので二重の枠を足してから同じ塗り方（オーナー 2026-12-27：3 つの案から案 C の二重の枠に決めた。案 A・B は作りから外した）。今の赤 5（tiles-fluffy の `*5-Dora`）・赤 7・虹 7 の 9 枚は作らずにそのまま使い（1 バイトも変えない）、残りの 126 枚を `web/packages/render-2d/assets/tiles/colors/` に置く（`LICENSE.md`・`SOURCE.md`〔ファイルごとの表〕・`index.json`〔元の絵 → 色 → ファイル〕）。色を替える関数は `scripts/tile-colors/recolor.mjs`、絵の組ごとの設定は `scripts/tile-colors/sets.json`（1 つ目が FluffyStuff）。新しい牌の絵に替えた時の作り直しの手順（色の一覧・設定・作る・一覧の画像・見分けやすさ・テスト・使用許諾の確かめ）は置き場の `README.md`。画面で使うときは、この節の表記の文と使い道を直す
- 表記の文：フィーバーの牌の絵：riichi-mahjong-tiles に手を加えたもの（フィ・バの字：Noto Serif JP）（FluffyStuff・Adobe、CC0 1.0・SIL Open Font License 1.1）
- 分けた表記の文（配信の画面。1 つでは欄に入らず切れるので、2 つに分けて出す。`parts`、STREAM_UI §3.12）：「フィーバーの牌の絵：riichi-mahjong-tiles に手を加えたもの（FluffyStuff、CC0 1.0）」「フィーバーの牌のフィ・バの字：Noto Serif JP（Adobe、SIL Open Font License 1.1）」

### bgm-vcsl
- 何に使っているか：BGM の楽器の録音（ピアノ・グロッケンシュピール・バスドラム・スネア・ハイハット。`?bgm=synth` の合成音では使わない）。鳴らす画面：配信、対戦の画面（S1-4、GAME_UI §9.21。読み込めなかったときは合成の音）
- 名前：Versilian Community Sample Library
- 作者：Versilian Studios
- 使用許諾：CC0 1.0（README：「This collection is under a Creative Commons 0 license. … no royalties, no credit, no special terms.」、LICENSE は CC0 1.0 Universal の全文）
- 配布元：https://github.com/sgossner/VCSL
- 取得日：2026-12-11（master）
- 置き場：`web/packages/audio/sounds/bgm/vcsl/`（`LICENSE.txt`・`SOURCES.md`）。STREAM_UI §3.9
- 表記の文：BGM の楽器の録音：Versilian Community Sample Library（Versilian Studios、CC0 1.0）
- 入れていないもの：Pipe Organ（`Info.txt` に別の許諾「Organ sampled by Simon Dalzell of Ivy Audio … Credit to both original author and Versilian Studios is encouraged.」。オーナーが聞いてから決める。使うときは、この一覧に別の項目として足し、表記に作者を入れる）

### se-vcsl
- 何に使っているか：効果音（打牌：ウッドブロック、鳴き：スリットドラム、立直・北抜き・和了・流局：ハンドチャイム。`?se=synth` の合成音では使わない）。鳴らす画面：配信、対戦の画面（S1-4、GAME_UI §9.21。読み込めなかったときは合成の音）
- 名前：Versilian Community Sample Library
- 作者：Versilian Studios
- 使用許諾：CC0 1.0（BGM と同じ配布元・同じ文書）
- 配布元：https://github.com/sgossner/VCSL
- 取得日：2026-12-11（master）
- 置き場：`web/packages/audio/sounds/se/vcsl/`（`LICENSE.txt`・`SOURCES.md`）。STREAM_UI §3.11
- 表記の文：効果音：Versilian Community Sample Library（Versilian Studios、CC0 1.0）

### bgm-piece-chopin-28-4
- 何に使っているか：BGM の曲（オーナー 2027-01-01、STREAM_UI §3.9「ピアノ曲」）。BGM の曲に `chopin-28-4` を選んで鳴らしているときだけ、画面の表記に出す（`activeCredits({ …, piece })`。自動〔auto〕のとき・BGM を消しているときは出さない）。鳴らす音は bgm-vcsl のピアノの録音だけ（新しい音のファイルはない）
- 名前：F. Chopin 24 の前奏曲 作品 28 第 4 番 ホ短調
- 作者：作曲はパブリックドメイン（F. Chopin、1838〜1839 年の作曲）
- 使用許諾：打ち込みは自前（音の高さと長さを、下の元の版の写しから自前で写した表。強さ・テンポは自前。16 小節のターンは鳴らさない。強弱・ペダルなどの記号・録音・ネットの MIDI・他人の打ち込みは使っていない）
- 配布元：https://imslp.org/wiki/Preludes,_Op.28_(Chopin,_Fr%C3%A9d%C3%A9ric)
- 元の版：初版（ドイツ。IMSLP の印「First edition (German)」）、Leipzig: Breitkopf & Härtel, n.d.（ca.1839）、版番号 6088、7 頁。IMSLP #85374。IMSLP の頁の Copyright の欄：Public Domain（2027-01-01 に作品の頁で確かめた。表紙「Vingt-quatre Préludes … Oeuvre 28 … Leipsic chez Breitkopf & Härtel」と頁の下の版番号 6088 を写しで確かめた）。弱起 ＋ 25 小節
- 取得日：2027-01-01（写しの PDF はオーナーが落としてこの PC に置いた物。リポジトリには入れない）
- 置き場：`web/packages/audio/src/pieces/chopin-28-4.ts`（音の表。音ごとに元の版の小節の番号 `bar`、弱起は 0）、`web/packages/audio/sounds/bgm/pieces/SOURCES.md`
- 表記の文：BGM の曲：F. Chopin 24 の前奏曲 作品 28 第 4 番 ホ短調（作曲はパブリックドメイン、打ち込みは自前）

### bgm-piece-schumann-traumerei
- 何に使っているか：BGM の曲（オーナー 2027-01-01、STREAM_UI §3.9「ピアノ曲」）。BGM の曲に `schumann-traumerei` を選んで鳴らしているときだけ、画面の表記に出す（`activeCredits({ …, piece })`。自動〔auto〕のとき・BGM を消しているときは出さない）。鳴らす音は bgm-vcsl のピアノの録音だけ（新しい音のファイルはない）
- 名前：R. Schumann 子供の情景 作品 15 第 7 曲 トロイメライ
- 作者：作曲はパブリックドメイン（R. Schumann、1838 年の作曲）
- 使用許諾：打ち込みは自前（音の高さと長さを、下の元の版の写しから自前で写した表。強さ・テンポは自前〔版の M.M. は使わない〕。強弱・ペダルなどの記号・録音・ネットの MIDI・他人の打ち込みは使っていない）
- 配布元：https://imslp.org/wiki/Kinderszenen,_Op.15_(Schumann,_Robert)
- 元の版：初版、Leipzig: Breitkopf & Härtel [1838]、版番号 6016、11 頁。IMSLP #971706。IMSLP の頁の Copyright の欄：Public Domain（2027-01-01 に作品の頁で確かめた。表紙「Kinderscenen. Leichte Stücke für das Pianoforte … Op. 15 … Leipzig bei Breitkopf & Härtel」と版番号 6016 を写しで確かめた）。弱起 ＋ 24 小節、1〜8 小節は繰り返しの記号で 2 回
- 取得日：2027-01-01（写しの PDF はオーナーが落としてこの PC に置いた物。リポジトリには入れない）
- 置き場：`web/packages/audio/src/pieces/schumann-traumerei.ts`（音の表。音ごとに元の版の小節の番号 `bar`、繰り返しの 2 回目は `pass: 2`、鳴らす順は `form`）、`web/packages/audio/sounds/bgm/pieces/SOURCES.md`
- 表記の文：BGM の曲：R. Schumann 子供の情景 作品 15 第 7 曲 トロイメライ（作曲はパブリックドメイン、打ち込みは自前）

### bgm-piece-bach-846
- 何に使っているか：BGM の曲（オーナー 2027-01-01、STREAM_UI §3.9「ピアノ曲」）。BGM の曲に `bach-846` を選んで鳴らしているときだけ、画面の表記に出す（`activeCredits({ …, piece })`。自動〔auto〕のとき・BGM を消しているときは出さない）。鳴らす音は bgm-vcsl のピアノの録音だけ（新しい音のファイルはない）
- 名前：J. S. Bach 平均律クラヴィーア曲集 第1巻 前奏曲 第1番 ハ長調 BWV 846
- 作者：作曲はパブリックドメイン（J. S. Bach、1722 年の作曲）
- 使用許諾：打ち込みは自前（音の高さと長さを、下の元の版の写しから自前で写した表。強さ・テンポは自前。校訂者の書き込み〔運指・強弱など〕・録音・ネットの MIDI・他人の打ち込みは使っていない）
- 配布元：https://imslp.org/wiki/Prelude_and_Fugue_in_C_major,_BWV_846_(Bach,_Johann_Sebastian)
- 元の版：Bach-Gesellschaft Ausgabe 第 14 巻（Franz Kroll 校訂）、Leipzig: Breitkopf und Härtel, 1866、版番号 B.W. XIV、3〜4 頁。IMSLP #02206（ファイル `BWV0846.pdf`）。IMSLP の頁の Copyright の欄：Public Domain（2027-01-01 に作品の頁で確かめた。表紙「Das Wohltemperirte Clavier. Erster Theil. 1722.」と頁の下の版番号 B.W. XIV を写しで確かめた）。35 小節（後の版の「Schwencke の小節」はない）
- 取得日：2027-01-01（写しの PDF はオーナーが落としてこの PC に置いた物。リポジトリには入れない）
- 置き場：`web/packages/audio/src/pieces/bach-846.ts`（音の表。音ごとに元の版の小節の番号 `bar`）、`web/packages/audio/sounds/bgm/pieces/SOURCES.md`（版と IMSLP の頁の表）
- 表記の文：BGM の曲：J. S. Bach 平均律クラヴィーア曲集 第1巻 前奏曲 第1番 ハ長調 BWV 846（作曲はパブリックドメイン、打ち込みは自前）

### font-noto-sans-jp
- 何に使っているか：字体（画面の文字）。配信・牌譜再生・対戦の画面は、今は PC に入っている字体を使う（配信の PC の Windows の `NotoSansJP-VF.ttf`。入っていない PC では Yu Gothic UI・メイリオ）。
  ネットにつながらない画面（Electron のアプリ）のために、同梱の字体も置く（2026-12-14、GAME_UI §8.4-6）：`web/packages/fonts/files/NotoSansJP-wght400-900.woff2`（**4.37 MB**。google/fonts の `NotoSansJP[wght].ttf` の太さの軸を 400〜900 に絞った woff2。字は全部残す）、使用許諾の文 `OFL-NotoSansJP.txt`、出どころ `SOURCE.md`。
  読み込むのは `@mj/fonts` の `useBundledFont()` を呼んだ画面だけ（字体の名前 "Noto Sans JP" で足し、`Noto Sans CJK JP` のない PC では同梱の字で描く）。呼ばない画面の見た目は変わらない。Google Fonts からは読み込んでいない（今も前も）。**使っている画面**：配信（今の形・固定の形とも。2026-12-14、STREAM_UI §3.14。卓の字も配信の字体の並びにそろえ、どの PC でも同梱の字で描く）、対戦の画面（ブラウザと PC のアプリ。S1-6、GAME_UI §9.23）
- 名前：Noto Sans JP
- 作者：Google
- 使用許諾：SIL Open Font License 1.1（notofonts/noto-cjk の `Sans/LICENSE`、google/fonts の `ofl/notosansjp/METADATA.pb` の `license: "OFL"`）
- 配布元：https://fonts.google.com/noto/specimen/Noto+Sans+JP
- 取得日：2026-12-14（同梱のファイルを google/fonts の `ofl/notosansjp` から取得。最後のコミット `66a36c8`、2026-03-25。使用許諾は 2026-12-11 に確かめた）
- 表記の文：字体：Noto Sans JP（Google、SIL Open Font License 1.1）

どの素材も、使用許諾の全文の写し（置き場の `LICENSE.md`・`LICENSE.txt`・`OFL-NotoSansJP.txt`）を `CREDITS` の `licenseUrl` で画面から開ける（Vite が dist に写す。ネットにつながらない PC のアプリでも開ける）

## 入れる準備中の素材（まだファイルがなく、画面の表記にも出さない。入れた時に上の「使っている素材」へ ### の節として移し、credits に足す）

**voice-voicevox**（オーナー 2027-01-02 20:10 の Q-配信-18 の答えで入れてよい）
- 何に使うか：掛け声の声（ポン・チー・カン・リーチ・ロン・ツモ・キタ・フィーバーリーチ・ダブルフィーバーリーチの 9 種類 × 2 つの声。第三段階の S0v）。選べる声は「声なし・ずんだもん・四国めたん」で、既定は声なし（仮）
- 名前：VOICEVOX:ずんだもん、VOICEVOX:四国めたん（声だけを使う。キャラクターの絵・名前はクレジットのほかに使わない）
- 作り方：配信が作業の場の外に置いた VOICEVOX（公式の配布 https://voicevox.hiroshiba.jp/ ）で作り、ogg に直す。VOICEVOX のソフトそのものはリポジトリに入れない・配らない（ソフトウェア利用規約の禁止：再配布）
- 読んだ規約（2027-01-02 に読んだ）：
  - VOICEVOX ソフトウェア利用規約 https://voicevox.hiroshiba.jp/term/ ：商用・非商用を問わず使える。作った音声は各音声ライブラリの規約に従う。VOICEVOX を使ったと分かるクレジットが要る。禁止：ソフトの再配布・リバースエンジニアリング・製作者や第三者に不利益をもたらす行為・公序良俗に反する行為
  - ずんだもん https://voicevox.hiroshiba.jp/product/zundamon/ ・四国めたん https://voicevox.hiroshiba.jp/product/shikoku_metan/ ：商用・非商用を問わず無料。利用規約の行き先はどちらも下の音源利用規約
  - 音源利用規約 https://zunko.jp/con_ongen_kiyaku.html ：商用・非商用とも使える。クレジットが要る（例「VOICEVOX:ずんだもん、VOICEVOX:四国めたん」）。アプリは紹介の画面か「少し探せばわかる場所」に出す。禁止：公序良俗に反する利用、政治・宗教の活動、特定の人・団体の批判・応援、情報商材、嘘やフェイク、風俗営業、反社会的勢力。クレジットなしの商用は別の契約
  - 書いていないこと：ゲームの中の効果音として使うこと・作った音声をアプリに入れて配ること（禁止にもない）。入れる判断はオーナー（2027-01-02 20:10、入れてよい）
- 表記の文：VOICEVOX:ずんだもん、VOICEVOX:四国めたん（credits・アプリの紹介の画面・配信の右下の素材の表記の、いつも見える所）
- 置き場（予定）：`web/packages/audio/sounds/voice/`

## 既定では使わない素材（画面の表記には出さない）

| 素材 | 使う所 | 使用許諾 | 置き場 |
|---|---|---|---|
| Noto Serif JP Bold（© 2017-2024 Adobe）の字の形（使う字だけをパスにしたもの） | 自前の牌の絵（`?tiles=own`・`?tiles=svg` のときだけ）。フィーバーの牌の絵のフィ・バの字にも使う（そちらは上の tiles-fever として表記に出す） | SIL Open Font License 1.1 | `web/packages/render-2d/assets/fonts/OFL-NotoSerifJP.txt`、REPLAY_UI §7.1 |

## 素材ではないもの（参考）
- 伏せた牌の裏の絵：自作（光沢のある無地の黒。コードで描く SVG：`web/packages/render-2d/src/tile-art.ts` の `?`、色と光沢の強さは `TILE_STYLE` の `back`・`backGloss`・`backSide`・`backEdge`）。配信画面・牌譜再生画面・対戦の画面で同じ。素材を使わないので、ほかの人の権利はない
- 自前の音：BGM の合成音（`?bgm=synth`）・効果音の合成音（`?se=synth`）はブラウザの中で作る音で、録音を使わない
- ライブラリ：下の「プログラム」

## プログラム（配る画面に入るものの使用許諾。2026-12-15 オーナー）

一覧は `web/packages/credits/src/software.ts` の `SOFTWARE`（`softwareFor("stream"|"replay"|"game"|"desktop")` で画面ごと、`softwareText` で 1 行）。全文の写しは `web/packages/credits/licenses/`（字体の `OFL-NotoSansJP.txt` と同じ形。各項目の `files[].url` で画面から開ける）。写しは `node web/packages/credits/scripts/licenses.mjs` が作る（依存の版を上げたら回し直す）。
`web/packages/credits/tests/software.test.ts` が確かめる：一覧の版が入っている版（`package.json`・`rust-toolchain.toml`）と写しの版と同じ、全文の写しがある、画面の依存（`@mj/replay`・`@mj/stream` から本番の依存をたどったもの）が一覧か「入らない」の表のどちらかにある、WASM の Rust の crate の表が `Cargo.lock` と同じ。

**画面に何が入るかの数え方**（2026-12-15）：`vite build` に、束ねたモジュール（`getModuleIds`）の `node_modules` のパッケージを数える一時のプラグインを足して作った。牌譜再生・対戦（`@mj/replay`）：tone・standardized-audio-context・automation-events・tslib・onnxruntime-web。配信（`@mj/stream`）：onnxruntime-web を除いた 4 つ。依存をたどると出てくるがこの数えで出てこないもの（ws〔配信のサーバーだけ〕・@babel/runtime・型だけのもの・onnxruntime-web の npm の依存〔protobufjs・flatbuffers・long・guid-typescript・platform。onnxruntime-common は onnxruntime-web の dist に入る〕）は、テストの `NOT_BUNDLED` に理由と一緒に置く。
Rust の crate は `cargo metadata --filter-platform wasm32-unknown-unknown` で mj-wasm の通常の依存だけをたどった 33 個（作るときだけ動く proc-macro・build-dependencies とその先、ほかの OS の crate、試験用・切っている機能の crate の 24 個は入らない：`licenses/rust-crates.json` の `notShipped`）。

| id | 名前・版 | 作者 | 使用許諾 | 入る画面 | 全文 |
|---|---|---|---|---|---|
| tone | Tone.js 15.1.22 | Yotam Mann | MIT | 配信・牌譜再生・対戦・PC のアプリ | `LICENSE-tone.txt` |
| standardized-audio-context | standardized-audio-context 25.3.77（Tone.js の中） | Christoph Guttandin | MIT | 同上 | `LICENSE-standardized-audio-context.txt` |
| automation-events | automation-events 7.1.19（Tone.js の中） | Christoph Guttandin | MIT | 同上 | `LICENSE-automation-events.txt` |
| tslib | tslib 2.9.1（Tone.js の中） | Microsoft Corporation | 0BSD | 同上 | `LICENSE-tslib.txt` |
| onnxruntime-web | ONNX Runtime Web 1.31.1（対戦の相手の推論。WASM の中の C++ 版に protobuf・flatbuffers などが入る） | Microsoft Corporation | MIT ＋ ThirdPartyNotices | 牌譜再生・対戦・PC のアプリ | `LICENSE-onnxruntime.txt`・`ThirdPartyNotices-onnxruntime.txt`（npm のパッケージに入っていないので、同じ版のタグ v1.31.1 から取得、2026-12-15） |
| three | three.js 0.187.0（対戦の 3D の卓を描く。`@mj/render-3d` の依存） | three.js authors | MIT | 対戦・PC のアプリ（牌譜再生・配信には入らない） | `LICENSE-three.txt`（同じ版のタグ r187 から取得、2026-12-19。対戦の依頼、2026-12-19） |
| rust-crates | Rust のライブラリ 33 個（serde・serde_json・toml・sha2・wasm-bindgen など。ルールのエンジンの WASM） | 各 crate の作者 | MIT・Apache-2.0・Zlib・Unlicense・BSD-2-Clause・Unicode-3.0（crate ごと） | 配信・牌譜再生・対戦・PC のアプリ | `LICENSES-rust-crates.txt`（crate ごとの配布物のファイルの写し） |
| rust-std | Rust の標準ライブラリ 1.100.0 | The Rust Project Developers | MIT OR Apache-2.0（一部は COPYRIGHT のとおり） | 同上 | `COPYRIGHT-rust-library.html`（ツールチェーンの `share/doc/rust` の写し、1.5 MB） |
| electron | Electron 45.7.0（Chromium・Node.js を含む） | Electron contributors・GitHub Inc. | MIT（Chromium などは LICENSES.chromium.html） | PC のアプリ | `LICENSE-electron.txt`。Chromium などの全文 `LICENSES.chromium.html`（5.7 MB）は、Electron の配布物に入っていて、`web/apps/desktop/scripts/pack.mjs` が Electron の一式を写すので実行ファイルの横に置かれる（リポジトリには写さない） |

- 画面に出すのは対戦の画面の「出どころ・使用許諾」の窓（対戦のセッションの持ち物。今は素材の `CREDITS` だけ）。`SOFTWARE` と全文へのリンクをそこに足すのは対戦のセッションに頼む。配信の画面の右下の表記は素材だけのまま（配信の規約のための表記で、プログラムの使用許諾の表示の場所ではない）
- 配信のサーバー（`web/apps/stream/server`、Node.js と ws〔MIT〕）は配信する PC の中だけで動き、配らない
- three.js（2026-12-19）：対戦が `@mj/replay` を `@mj/render-3d` に依存させる前に一覧に足した（足す前だと、上の「画面の依存が一覧か入らないの表にある」のテストが落ちるため）。テストは、一覧にあるものが画面の依存に入ったら、入っている版と一覧の版が同じことも確かめる。three の型（`@types/three`）とその依存（`@types/webxr`・`@types/stats.js`・fflate・meshoptimizer・@tweenjs/tween.js・@dimforge/rapier3d-compat）は、`devDependencies` に置けばテストのたどり方（`dependencies`・`optionalDependencies` だけ）には出てこない。three の `examples/jsm`（addons）の中には、ほかの作者のプログラムの写し（`examples/jsm/libs` の fflate など）があり、それを使う addon を読み込むと画面に入る［推測］。使うときは束ねたモジュールを数え直して、一覧に足す
