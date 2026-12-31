# BGM のピアノ曲の出どころ（web/packages/audio/src/pieces/）

音のファイルはない。曲は音の高さ・始まり・長さ・強さの表（TypeScript）で、鳴らすのは VCSL のピアノの録音（`../vcsl/`、CC0 1.0）だけ。

- 作曲はパブリックドメイン。打ち込みは自前で、IMSLP の Public Domain の古い版の写しから音（高さと長さ）だけを写した。校訂者の書き込み（運指・強弱・ペダルの記号など）は写していない。強さ・テンポは自前（p〜mp）
- 録音・ネットの MIDI・他人の打ち込みは使っていない
- 写しの PDF はリポジトリに入れていない（オーナーが落としてこの PC に置いた物を読んだだけ）
- 打ち込んだ音には元の版の小節の番号（`bar`）が付いていて、1 小節ずつ写しと突き合わせた（2027-01-01）

| 鍵 | 曲 | 元の版 | IMSLP | Copyright の欄 |
|---|---|---|---|---|
| `bach-846` | J. S. Bach：平均律クラヴィーア曲集 第1巻 前奏曲 第1番 ハ長調 BWV 846（1722） | Bach-Gesellschaft Ausgabe 第 14 巻（Franz Kroll 校訂、Leipzig: Breitkopf und Härtel, 1866、版番号 B.W. XIV）3〜4 頁。表紙「Das Wohltemperirte Clavier. Erster Theil. 1722.」 | #02206（ファイル `BWV0846.pdf`）https://imslp.org/wiki/Prelude_and_Fugue_in_C_major,_BWV_846_(Bach,_Johann_Sebastian) | Public Domain |
| `chopin-28-4` | F. Chopin：24 の前奏曲 作品 28 第 4 番 ホ短調（1838〜1839） | 初版（ドイツ。IMSLP の印「First edition (German)」）Leipzig: Breitkopf & Härtel, n.d.（ca.1839）、版番号 6088、7 頁。表紙「Vingt-quatre Préludes … Oeuvre 28 … Leipsic chez Breitkopf & Härtel」と頁の下の 6088 を写しで確かめた。弱起 ＋ 25 小節 | #85374 https://imslp.org/wiki/Preludes,_Op.28_(Chopin,_Fr%C3%A9d%C3%A9ric) | Public Domain |
| `schumann-traumerei` | R. Schumann：子供の情景 作品 15 第 7 曲 トロイメライ ヘ長調（1838） | 初版 Leipzig: Breitkopf & Härtel [1838]、版番号 6016、11 頁。表紙「Kinderscenen. Leichte Stücke für das Pianoforte … Op. 15 … Leipzig bei Breitkopf & Härtel」と表紙・頁の下の 6016 を写しで確かめた。弱起 ＋ 24 小節（1〜8 小節は繰り返し） | #971706 https://imslp.org/wiki/Kinderszenen,_Op.15_(Schumann,_Robert) | Public Domain |
