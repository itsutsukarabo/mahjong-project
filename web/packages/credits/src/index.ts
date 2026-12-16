/// <reference path="./assets.d.ts" />
// 画面に出す素材の出どころ（STREAM_UI §3.12。2026-12-11 オーナー：配信の規約違反を防ぐため）。
// 同じ内容を docs/spec/ASSETS.md（素材の一覧）にまとめる。素材を足したら、ここと docs の一覧を一緒に直す（tests/credits.test.ts が突き合わせる）
import licTiles from "../../render-2d/assets/tiles/fluffy/LICENSE.md?url&no-inline";
import licBgm from "../../audio/sounds/bgm/vcsl/LICENSE.txt?url&no-inline";
import licSe from "../../audio/sounds/se/vcsl/LICENSE.txt?url&no-inline";
import licFont from "../../fonts/files/OFL-NotoSansJP.txt?url&no-inline";
import licFever from "../../render-2d/assets/tiles/fever/LICENSE.md?url&no-inline";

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
  /** 長い表記を、狭い欄で 1 つずつ入れ替えるときの分け方（renderCredits の split）。全部を合わせると、作者・使用許諾がそろう */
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

/** docs の素材の一覧（ASSETS.md）にあるもの全部（いつも出す CREDITS と、フィーバーのときだけ出すもの） */
export const ALL_CREDITS: Credit[] = [...CREDITS, FEVER_TILES_CREDIT];

/** 1 つの素材の表記の文（「牌の絵：riichi-mahjong-tiles（FluffyStuff、CC0 1.0）」） */
export const creditText = (c: Pick<Credit, "use" | "name" | "author" | "license">): string => `${c.use}：${c.name}（${c.author}、${c.license}）`;

/**
 * 今の画面で使っている素材だけ（BGM・効果音を消していれば出さない。効果音を合成音にしていれば効果音は自前なので出さない。
 * BGM の合成音〔?bgm=synth〕は録音を使わないので出さない）
 */
export function activeCredits(o: { bgm: "off" | "synth" | "sampled"; se: "off" | "synth" | "sampled"; fever?: boolean }): Credit[] {
  const list = CREDITS.filter((c) => (c.id === "bgm-vcsl" ? o.bgm === "sampled" : c.id === "se-vcsl" ? o.se === "sampled" : true));
  // フィーバーの牌を描く画面（prepareTiles の fever）では、牌の絵の次に出す
  if (o.fever) list.splice(1, 0, FEVER_TILES_CREDIT);
  return list;
}

/**
 * 表記を画面に置く（?credits=line|rotate|0）。line：右の欄の下に小さく常に全部（同じ配布元はまとめる）、
 * rotate：1 つずつ、決まった秒数ごとに入れ替える。
 * split（rotate だけ）：分け方（parts）のある長い表記は、分けて順に出す（狭い欄で切れないように。配信の固定レイアウト、2026-12-17）
 */
export function renderCredits(host: HTMLElement, list: Credit[], mode: "line" | "rotate", everyMs = 12_000, split = false): () => void {
  host.hidden = list.length === 0;
  host.dataset.mode = mode;
  const each = list.flatMap((c) => (split && c.parts ? c.parts : [c]).map((x) => ({ id: c.id, url: x.url, text: creditText(x) })));
  host.title = each.map((x) => `${x.text} ${x.url}`).join("\n");
  if (mode === "line") {
    // 同じ素材（名前・作者・使用許諾が同じ）は使い道をまとめる：「BGM・効果音：VCSL（…）」
    const groups = new Map<string, { uses: string[]; c: Credit }>();
    for (const c of list) {
      const k = `${c.name}|${c.author}|${c.license}`;
      const g = groups.get(k);
      if (g) g.uses.push(c.use);
      else groups.set(k, { uses: [c.use], c });
    }
    host.replaceChildren(
      ...[...groups.values()].map(({ uses, c }) => {
        const x = document.createElement("span");
        x.className = "cr-item";
        x.dataset.ids = list.filter((y) => y.name === c.name && y.author === c.author && y.license === c.license).map((y) => y.id).join(" ");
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
