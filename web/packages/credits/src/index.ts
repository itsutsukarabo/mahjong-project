/// <reference path="./assets.d.ts" />
// 画面に出す素材の出どころ（STREAM_UI §3.12。2026-12-11 オーナー：配信の規約違反を防ぐため）。
// 同じ内容を docs/spec/ASSETS.md（素材の一覧）にまとめる。素材を足したら、ここと docs の一覧を一緒に直す（tests/credits.test.ts が突き合わせる）
import licTiles from "../../render-2d/assets/tiles/fluffy/LICENSE.md?url&no-inline";
import licBgm from "../../audio/sounds/bgm/vcsl/LICENSE.txt?url&no-inline";
import licSe from "../../audio/sounds/se/vcsl/LICENSE.txt?url&no-inline";
import licFont from "../../fonts/files/OFL-NotoSansJP.txt?url&no-inline";
import licFever from "../../render-2d/assets/tiles/fever/LICENSE.md?url&no-inline";
import srcPieces from "../../audio/sounds/bgm/pieces/SOURCES.md?url&no-inline";

export interface Credit {
  /** 一覧の id（docs の一覧の見出しと同じ。突き合わせに使う） */
  id: string;
  /** 何に使っているか */
  use: string;
  name: string;
  author: string;
  license: string;
  url: string;
  /** 使用許諾の全文（リポジトリに置いた写し。Vite が dist/assets に写す） */
  licenseUrl: string;
  /** 配信の欄（renderCredits）では 1 行に入らず切れる長い表記の分け方。全部を合わせると、作者・使用許諾がそろう */
  parts?: Pick<Credit, "use" | "name" | "author" | "license" | "url">[];
}

export { CHROMIUM_LICENSES_FILE, SOFTWARE, type Software, type Where, softwareFor, softwareText } from "./software";

export const CREDITS: Credit[] = [
  { id: "tiles-fluffy", use: "牌の絵", name: "riichi-mahjong-tiles", author: "FluffyStuff", license: "CC0 1.0", url: "https://github.com/FluffyStuff/riichi-mahjong-tiles", licenseUrl: licTiles },
  { id: "bgm-vcsl", use: "BGM の楽器の録音", name: "Versilian Community Sample Library", author: "Versilian Studios", license: "CC0 1.0", url: "https://github.com/sgossner/VCSL", licenseUrl: licBgm },
  { id: "se-vcsl", use: "効果音", name: "Versilian Community Sample Library", author: "Versilian Studios", license: "CC0 1.0", url: "https://github.com/sgossner/VCSL", licenseUrl: licSe },
  { id: "font-noto-sans-jp", use: "字体", name: "Noto Sans JP", author: "Google", license: "SIL Open Font License 1.1", url: "https://fonts.google.com/noto/specimen/Noto+Sans+JP", licenseUrl: licFont },
];

/**
 * フィーバーの牌の絵（GAME_UI §10.1.7）：FluffyStuff の絵に手を加えたもの＋フィ・バの字の形（Noto Serif JP）。
 * フィーバーの牌を描く画面だけで出す（activeCredits の fever）。CREDITS には入れない（天鳳三麻・雀魂三麻の画面の表記を変えないため）
 */
export const FEVER_TILES_CREDIT: Credit = {
  id: "tiles-fever",
  use: "フィーバーの牌の絵",
  name: "riichi-mahjong-tiles に手を加えたもの（フィ・バの字：Noto Serif JP）",
  author: "FluffyStuff・Adobe",
  license: "CC0 1.0・SIL Open Font License 1.1",
  url: "https://github.com/FluffyStuff/riichi-mahjong-tiles",
  licenseUrl: licFever,
  parts: [
    { use: "フィーバーの牌の絵", name: "riichi-mahjong-tiles に手を加えたもの", author: "FluffyStuff", license: "CC0 1.0", url: "https://github.com/FluffyStuff/riichi-mahjong-tiles" },
    { use: "フィーバーの牌のフィ・バの字", name: "Noto Serif JP", author: "Adobe", license: "SIL Open Font License 1.1", url: "https://github.com/notofonts/noto-cjk" },
  ],
};

/**
 * BGM のピアノ曲（オーナー 2027-01-01、STREAM_UI §3.9）：曲を鳴らしているときだけ出す（自動〔auto〕のときは出さない）。
 * 鍵は @mj/audio の BgmTrack と同じ。表記の文は「BGM の曲：<作曲者> <曲名>（作曲はパブリックドメイン、打ち込みは自前）」。
 * 「使用許諾」の全文の代わりに、版と IMSLP の頁の表（sounds/bgm/pieces/SOURCES.md）を置く
 */
export const PIECE_CREDITS: Record<string, Credit> = {
  "schumann-traumerei": {
    id: "bgm-piece-schumann-traumerei",
    use: "BGM の曲",
    name: "R. Schumann 子供の情景 作品 15 第 7 曲 トロイメライ",
    author: "作曲はパブリックドメイン",
    license: "打ち込みは自前",
    url: "https://imslp.org/wiki/Kinderszenen,_Op.15_(Schumann,_Robert)",
    licenseUrl: srcPieces,
  },
  "chopin-28-4": {
    id: "bgm-piece-chopin-28-4",
    use: "BGM の曲",
    name: "F. Chopin 24 の前奏曲 作品 28 第 4 番 ホ短調",
    author: "作曲はパブリックドメイン",
    license: "打ち込みは自前",
    url: "https://imslp.org/wiki/Preludes,_Op.28_(Chopin,_Fr%C3%A9d%C3%A9ric)",
    licenseUrl: srcPieces,
  },
  "bach-846": {
    id: "bgm-piece-bach-846",
    use: "BGM の曲",
    name: "J. S. Bach 平均律クラヴィーア曲集 第1巻 前奏曲 第1番 ハ長調 BWV 846",
    author: "作曲はパブリックドメイン",
    license: "打ち込みは自前",
    url: "https://imslp.org/wiki/Prelude_and_Fugue_in_C_major,_BWV_846_(Bach,_Johann_Sebastian)",
    licenseUrl: srcPieces,
  },
};

/** docs の素材の一覧（ASSETS.md）にあるもの全部（いつも出す CREDITS と、フィーバー・曲のときだけ出すもの） */
export const ALL_CREDITS: Credit[] = [...CREDITS, FEVER_TILES_CREDIT, ...Object.values(PIECE_CREDITS)];

/** 1 つの素材の表記の文（「牌の絵：riichi-mahjong-tiles（FluffyStuff、CC0 1.0）」） */
export const creditText = (c: Pick<Credit, "use" | "name" | "author" | "license">): string => `${c.use}：${c.name}（${c.author}、${c.license}）`;

/**
 * 今の画面で使っている素材だけ（BGM・効果音を消していれば出さない。効果音を合成音にしていれば効果音は自前なので出さない。
 * BGM の合成音〔?bgm=synth〕は録音を使わないので出さない）
 */
export function activeCredits(o: { bgm: "off" | "synth" | "sampled"; se: "off" | "synth" | "sampled"; fever?: boolean; piece?: string | null }): Credit[] {
  const list = CREDITS.filter((c) => (c.id === "bgm-vcsl" ? o.bgm === "sampled" : c.id === "se-vcsl" ? o.se === "sampled" : true));
  // フィーバーの牌を描く画面（prepareTiles の fever）では、牌の絵の次に出す
  if (o.fever) list.splice(1, 0, FEVER_TILES_CREDIT);
  // BGM の曲（鳴らしている曲の鍵。BGM を消していれば出さない）：BGM の録音の前に出す
  const pc = o.bgm !== "off" && o.piece ? PIECE_CREDITS[o.piece] : undefined;
  if (pc) list.splice(list.findIndex((c) => c.id === "bgm-vcsl" || c.id === "se-vcsl" || c.id === "font-noto-sans-jp"), 0, pc);
  return list;
}

/**
 * 表記を画面に置く（?credits=line|rotate|0）。line：右の欄の下に小さく常に全部（同じ配布元はまとめる）、
 * rotate：1 つずつ、決まった秒数ごとに入れ替える。
 * 分け方（parts）のある長い表記は、分けて出す（欄の幅で切れないように。2026-12-17 オーナー）
 */
export function renderCredits(host: HTMLElement, list: Credit[], mode: "line" | "rotate", everyMs = 12_000): () => void {
  host.hidden = list.length === 0;
  host.dataset.mode = mode;
  const each = list.flatMap((c) => (c.parts ?? [c]).map((x) => ({ ...x, id: c.id, text: creditText(x) })));
  host.title = each.map((x) => `${x.text} ${x.url}`).join("\n");
  if (mode === "line") {
    // 同じ素材（名前・作者・使用許諾が同じ）は使い道をまとめる：「BGM・効果音：VCSL（…）」
    const groups = new Map<string, { uses: string[]; c: (typeof each)[number] }>();
    for (const c of each) {
      const k = `${c.name}|${c.author}|${c.license}`;
      const g = groups.get(k);
      if (g) g.uses.push(c.use);
      else groups.set(k, { uses: [c.use], c });
    }
    host.replaceChildren(
      ...[...groups.values()].map(({ uses, c }) => {
        const x = document.createElement("span");
        x.className = "cr-item";
        x.dataset.ids = each.filter((y) => y.name === c.name && y.author === c.author && y.license === c.license).map((y) => y.id).join(" ");
        x.textContent = `${uses.join("・")}：${c.name}（${c.author}、${c.license}）`;
        return x;
      }),
    );
    return () => {};
  }
  let i = 0;
  const show = () => {
    const c = each[i++ % each.length]!;
    const x = document.createElement("span");
    x.className = "cr-item";
    x.dataset.ids = c.id;
    x.textContent = c.text;
    host.replaceChildren(x);
  };
  show();
  const t = window.setInterval(show, everyMs);
  return () => window.clearInterval(t);
}
