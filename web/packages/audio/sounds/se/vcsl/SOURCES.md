# 効果音の録音の出典（STREAM_UI §3.11）

すべて **Versilian Community Sample Library（VCSL）** の録音を、効果音用に縮めたもの（左右を 1 つにまとめ、頭の無音を切り、最大を -3 dBFS にそろえ、長さを切って終わりをなだらかに消し、Ogg Vorbis にした。音の高さ・音色は変えていない。高さは鳴らすときに Tone.Sampler が変える）。

- 配布元：https://github.com/sgossner/VCSL （取得日 2026-12-11、master）
- 使用許諾：**CC0 1.0 Universal**（同じフォルダの `LICENSE.txt` は配布元の LICENSE のまま）。README：「This collection is under a Creative Commons 0 license. Essentially it's Public Domain- you can do whatever you want with these sounds (even make commercial software), no royalties, no credit, no special terms.」
- 使ったフォルダ（Woodblock・Slit Drum・Hand Chimes）には、ほかの作者の注記（Pipe Organ の Info.txt のようなもの）はない。VCSL の中の注記の文書は Pipe Organ・Bell Tree などだけで、それらの録音は入れていない
- 表記は要らない（CC0）が、画面の右下と docs/spec/ASSETS.md に出す（2026-12-11 オーナー）

| このフォルダのファイル | 元のファイル（VCSL の中の場所） | 使う場面 |
|---|---|---|
| `wood.ogg` | `Idiophones/Struck Idiophones/Woodblock/wood_click_pp_rr1.wav`（0.35 秒） | 打牌 |
| `logdrum_lo.ogg` | `Idiophones/Struck Idiophones/Slit Drum/LogDrumLo_MedM_v2_rr1_Sum.wav`（0.8 秒） | 鳴き（チー・ポン・槓） |
| `chime_<音>.ogg`（C3・C4・E4・C5・E5・G#5・C6。ファイル名の `#` は `s`） | `Idiophones/Struck Idiophones/Hand Chimes/sus_<音>_r01_main.wav`（3 秒） | 立直・北抜き・和了・流局 |
