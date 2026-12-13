# 同梱の字体の出どころ

| ファイル | 元 | 直したこと |
|---|---|---|
| `NotoSansJP-wght400-900.woff2`（4,366,036 バイト、sha256 `f16309d0ce3cde86fc101801006d247da5d67c39b50960765af266268e547157`） | google/fonts の `ofl/notosansjp/NotoSansJP[wght].ttf`（9,589,900 バイト、sha256 `c2f3b4d463500a2ddcd3849cded1fceeb9fd6d1c32e6cbecd568453ba50fc68f`。リポジトリの最後のコミット `66a36c8`、2026-03-25） | 太さの軸を画面で使う 400〜900 に絞り（fontTools 4.69.1 の `varLib.instancer`）、woff2 に（字は全部残す） |
| `OFL-NotoSansJP.txt` | google/fonts の `ofl/notosansjp/OFL.txt` | そのまま |

- 取得日：2026-12-14
- 使用許諾：SIL Open Font License 1.1（Copyright 2014-2021 Adobe, with Reserved Font Name 'Source'）。太さを絞ったので OFL の「Modified Version」。予約された名前「Source」は使わない（字体の名前は Noto Sans JP のまま）。売らない・単独で配らない（画面と一緒に配る）
- 太さを絞っても大きさはほとんど変わらない（100〜900 のまま woff2 にすると 4,350,128 バイト。決まった太さ 5 つ〔400・600・700・800・900〕に分けると 1 つ約 2.35 MB、合わせて約 11.8 MB）
