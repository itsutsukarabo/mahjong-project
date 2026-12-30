// 牌の絵の色を替える関数（scripts/tile-colors/recolor.mjs、オーナー 2026-12-27）の、ブラウザの要らない所の確かめ：
// 色の数え方（svgPaints）・替える前の確かめ（problems：設定にない色を黙って残さずに止める）・白の二重の枠の寸法・絵の組の設定（sets.json）・色の一覧（survey.mjs）・作る入口が止まること。
// 色を替えた絵を描いて画素で比べる確かめは、牌譜再生の Playwright（apps/replay/tests/tile-colors.spec.ts）
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { KINDS, doubleFramePath, normColor, problems, svgPaints } from "../scripts/tile-colors/recolor.mjs";
import { survey } from "../scripts/tile-colors/survey.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const scripts = join(here, "..", "scripts");
const tiles = join(here, "..", "assets", "tiles");
// 絵を 34 枚読むテストと、node で作り手のスクリプトを起こすテストの上限。止まった時の打ち切りだけ。速さは確かめない（オーナー 2026-12-30。GAME_UI の「経過時間で良し悪しを決めない。長さの上限は、止まったときの打ち切りだけに使う」と同じ）
const STOP_MS = 60_000;
const sets = JSON.parse(readFileSync(join(scripts, "tile-colors", "sets.json"), "utf8")) as Record<string, { body: string[]; keep: string[]; frame: string[]; file: string }>;
const fluffy = sets.fluffy!;
const SET = { body: fluffy.body, keep: fluffy.keep };
const svg = (inner: string, defs = "") => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 300 400"><defs>${defs}</defs>${inner}</svg>`;
/** 色が何色も入る牌（紺の丸・赤の四角・緑の線、紺の丸の上に地の白の小さな丸） */
const MULTI = svg(`<circle id="a" cx="150" cy="120" r="70" style="fill:#000037;stroke:none"/><rect x="60" y="230" width="80" height="120" style="fill:#b93c3c"/><path d="M180,240 L250,350" style="fill:none;stroke:#004900;stroke-width:16"/><circle cx="150" cy="120" r="20" style="fill:#ffffff"/>`, `<linearGradient id="t"><stop offset="0" style="stop-color:#822600"/></linearGradient>`);
/** use の写しがある牌 */
const USE = svg(`<circle id="dot" cx="80" cy="100" r="40" style="fill:#000037"/><use xlink:href="#dot" x="140" y="0"/><use xlink:href="#dot" x="70" y="200"/>`);
/** 色の部分がない牌（白） */
const NONE = svg("");

describe("the tile recolour function: what it reads and when it refuses", () => {
  it("normalises the ways a colour is written, and marks the ways it cannot handle", () => {
    expect(normColor("#ABCDEF")).toBe("#abcdef");
    expect(normColor(" #fff ")).toBe("#ffffff");
    expect(normColor("none")).toBe("none");
    for (const v of ["red", "rgb(1,2,3)", "url(#g)", "currentColor"]) expect(normColor(v), v).toBeNull();
  });

  it("lists every colour of a picture with where it is (style or attribute, inside defs or not)", () => {
    const ps = svgPaints(svg(`<rect id="r" fill="#004900" style="stroke:#000"/><!-- <rect style="fill:#123456"/> -->`, `<stop style="stop-color:#822600"/>`));
    expect(ps.map((p) => [p.tag, p.id, p.inDefs, p.where, p.prop, p.color])).toEqual([
      ["stop", null, true, "style", "stop-color", "#822600"],
      ["rect", "r", false, "style", "stroke", "#000000"],
      ["rect", "r", false, "attr", "fill", "#004900"],
    ]);
  });

  it("finds nothing to stop on for a good picture, and stops on each colour or form the set does not cover, without leaving it silently", () => {
    expect(problems(MULTI, SET)).toEqual([]);
    expect(problems(USE, SET)).toEqual([]);
    expect(problems(NONE, SET, { frame: true })).toEqual([]);
    // 設定にない色（新しい絵の組で、色の部分の色の一覧に漏れがあった時）
    const extra = problems(MULTI.replace("fill:#b93c3c", "fill:#123456"), SET);
    expect(extra).toHaveLength(1);
    expect(extra[0]).toContain("#123456");
    expect(extra[0]).toContain("<rect");
    expect(problems(MULTI.replace('style="fill:#b93c3c"', 'fill="#2468ac"'), SET).join("\n")).toContain("#2468ac");
    // 扱えない書き方・CSS・defs の中を指す use・色の部分がない・枠を足す牌に色がある・設定の誤り
    expect(problems(MULTI.replace("fill:#b93c3c", "fill:rgb(185,60,60)"), SET).join("\n")).toContain("扱えない書き方");
    expect(problems(MULTI.replace("<defs>", "<defs><style>.a{fill:#000}</style>"), SET).join("\n")).toContain("<style>"); // CSS は defs の中でも本体に効く
    expect(problems(MULTI.replace("</defs>", "</defs><style>.a{fill:#000}</style>"), SET).join("\n")).toContain("<style>");
    expect(problems(svg(`<use xlink:href="#t"/><rect style="fill:#000000"/>`, `<circle id="t" r="9" style="fill:#000037"/>`), SET).join("\n")).toContain("defs の中（#t）");
    expect(problems(NONE, SET).join("\n")).toContain("色の部分がない");
    expect(problems(MULTI, SET, { frame: true }).join("\n")).toContain("二重の枠");
    expect(problems(MULTI, { body: SET.body, keep: ["#ffffff", "#004900"] }).join("\n")).toContain("両方にある");
    // stop-color などの、塗りでも線でもない所に色の部分の色
    expect(problems(MULTI.replace('<circle cx="150"', '<stop style="stop-color:#004900"/><circle cx="150"'), SET).join("\n")).toContain("塗りと線だけ");
  });

  it("draws the white's double frame from the size of the tile (the owner's choice C on a 300 × 400 tile, scaled for others)", () => {
    const c = doubleFramePath({ x: 0, y: 0, width: 300, height: 400 });
    // 2026-12-27 に一覧で見せた案 C と同じ形（外の輪は幅 14、間 14、内の輪は幅 8）
    expect(c).toBe(
      "M66,48H234A28,28 0 0 1 262,76V324A28,28 0 0 1 234,352H66A28,28 0 0 1 38,324V76A28,28 0 0 1 66,48Z" +
        "M70,62H230A18,18 0 0 1 248,80V320A18,18 0 0 1 230,338H70A18,18 0 0 1 52,320V80A18,18 0 0 1 70,62Z" +
        "M78,76H222A12,12 0 0 1 234,88V312A12,12 0 0 1 222,324H78A12,12 0 0 1 66,312V88A12,12 0 0 1 78,76Z" +
        "M82,84H218A8,8 0 0 1 226,92V308A8,8 0 0 1 218,316H82A8,8 0 0 1 74,308V92A8,8 0 0 1 82,84Z",
    );
    // 倍の大きさの牌なら、寸法も全部倍（弧の印の 0 0 1 は除いて比べる）
    const nums = (s: string) => s.replaceAll(" 0 0 1 ", " ").match(/-?\d+(\.\d+)?/g)!.map(Number);
    expect(nums(doubleFramePath({ x: 0, y: 0, width: 600, height: 800 }))).toEqual(nums(c).map((v) => v * 2));
    // 半端な大きさでも小数 2 桁まで
    expect(doubleFramePath({ x: 0, y: 0, width: 64, height: 86 })).toMatch(/^M14\.08,10\.24H49\.92A5\.97,5\.97 0 0 1 /);
    // viewBox が 0 から始まらない絵では、その分ずれる
    expect(doubleFramePath({ x: 10, y: 20, width: 300, height: 400 })).toContain("M76,68H244");
  });
});

describe("the tile colour sets (sets.json) and the colour survey", () => {
  it("covers every colour of the FluffyStuff pictures: each of the 34 tiles can be recoloured without stopping", { timeout: STOP_MS }, () => {
    for (const k of KINDS) expect(problems(readFileSync(join(tiles, "fluffy", fluffy.file.replace("{kind}", k)), "utf8"), SET, { frame: fluffy.frame.includes(k) }), k).toEqual([]);
    expect(fluffy.frame).toEqual(["Haku"]);
  });

  it("surveys a folder: the colours in the bodies of the 34 FluffyStuff tiles are just the set's colour parts and ground", { timeout: STOP_MS }, () => {
    const r = survey(join(tiles, "fluffy"));
    const names = new Set(KINDS.map((k) => `${k}.svg`));
    const inBody = new Set(r.colors.filter((c) => c.tiles.some((t) => names.has(t))).map((c) => c.color));
    expect([...inBody].sort()).toEqual([...fluffy.body, ...fluffy.keep].sort());
    // 色ごとに、出る牌と書き方の数：紺 #000037 は筒子 9 枚、風牌の紺は 2 枚ずつ。defs の中だけの色（型の残り）は別に分かる
    expect(r.colors.find((c) => c.color === "#000037")!.tiles.filter((t) => names.has(t)).sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `Pin${n}.svg`));
    expect(r.colors.find((c) => c.color === "#19328c")!.tiles.sort()).toEqual(["Nan.svg", "Shaa.svg"]);
    expect(r.colors.find((c) => c.color === "#ff5c00")!.defsOnly).toBe(true);
    expect(r.odd).toEqual([]);
  });

  it("stops the maker without writing anything when a new set has a colour missing from its list, naming the file and the colour", { timeout: STOP_MS }, () => {
    const d = mkdtempSync(join(tmpdir(), "mj-tile-set-"));
    try {
      mkdirSync(join(d, "src"));
      for (const k of KINDS) writeFileSync(join(d, "src", `${k}.svg`), k === "Haku" ? NONE : k === "Man3" ? MULTI.replace("fill:#b93c3c", "fill:#123456") : MULTI);
      writeFileSync(join(d, "sets.json"), JSON.stringify({ t: { credit: "試し", root: ".", src: "src", out: "out", file: "{kind}.svg", name: "{kind}-{Color}.svg", body: fluffy.body, keep: fluffy.keep, frame: ["Haku"] } }));
      const r = spawnSync(process.execPath, [join(scripts, "gen-color-tiles.mjs"), "--set=t", `--sets=${join(d, "sets.json")}`], { encoding: "utf8" });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("Man3.svg");
      expect(r.stderr).toContain("#123456");
      expect(r.stderr.match(/^ {2}- /gm)).toHaveLength(1);
      expect(existsSync(join(d, "out"))).toBe(false);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});
