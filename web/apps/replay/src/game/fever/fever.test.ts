// フィーバーの部品の読み取りと字（GAME_UI §10.1.8、段 A1）：欄のない卓は何も変えない、欄の名前は対応表だけで追いかけられる、
// 点は牌譜の hora.points のまま（画面で計算しない）
import type { Hora, SeatView, TableView } from "@mj/log-types";
import { FEVER_FIELDS, type FeverFields, aliceStepText, aliceTitle, hanLinearText, readHora, readScoring } from "@mj/render-2d";
import { describe, expect, it } from "vitest";
import { feverReachesOf, readFever } from "./fields";
import { bandText, horaHead, noticeLines, plateMark, summaryRows, yakuText } from "./text";

const NAMES = ["あなた", "AI（s3c u150）", "RuleBot"];
const FEVER_RULES = { points: { scoring: "han_linear", ron_per_han: 2, tsumo_each_per_han: 1, ron_per_hit: 2, tsumo_each_per_hit: 2 }, alice: { enabled: true } };

const seat = (s: number): SeatView => ({ seat: s, name: NAMES[s]!, wind: "ESW"[s]!, score: 0, hand: [], drawn: null, river: [], melds: [], kita: [], riichi: false });
const table = (): TableView => ({
  kyoku_idx: 0, event_idx: 10, event_type: "tsumo", actor: 1, bakaze: "E", kyoku: 1, honba: 0, kyotaku: 0, oya: 0,
  dora_indicators: ["9p"], live_remaining: 20, junme: 5, seats: [0, 1, 2].map(seat), result: null,
});
const hora = (actor: number, target: number, han: number, points: number, deltas: number[], more: Record<string, unknown> = {}): Hora =>
  ({ actor, target, pai: "7mr", hand: { tehai: [], melds: [] }, yaku: [{ id: "riichi", han: 1 }, { id: "red_seven", han: 2 }], han, fu: 0, yakuman: 0, points, ura_indicators: [], deltas, scores: [], ...more }) as Hora;

/** 対応表 f の名前で、フィーバーの欄を卓に入れる */
function withFever(f: FeverFields): TableView {
  const v = table();
  const put = (o: object, k: string, x: unknown) => ((o as Record<string, unknown>)[k] = x);
  put(v.seats[1]!, f.seatFever, { [f.double]: true, [f.wins]: 2, [f.points]: 18 });
  put(v.seats[0]!, f.tsumogiriOnly, true);
  put(v.seats[2]!, f.tsumogiriOnly, true);
  // v0.9 の欄（局が続く和了の後の手・ツモ和了の後のツモ切りの牌）
  put(v.seats[1]!, f.handOpen, true);
  v.seats[1]!.river = ["1p", "7p", "9s"].map((pai, i) => ({ pai, tsumogiri: true, riichi: false, called: false, ron: false, ...(i === 1 && { [f.tsumoHora]: true }) }));
  put(v, f.horasInKyoku, [
    hora(1, 1, 3, 14, [-7, 14, -7], { [f.aliceFlipped]: ["1p", "7p", "Pp"], [f.aliceHits]: 2, [f.aliceMode]: "tulip_tulip", [f.aliceSteps]: [{ [f.stepHits]: 1, [f.stepFall]: false }, { [f.stepHits]: 1, [f.stepFall]: false }, { [f.stepHits]: 0, [f.stepFall]: true }] }),
    hora(1, 0, 2, 4, [-4, 4, 0]),
  ]);
  put(v, f.rake, [0, 5, 0]);
  return v;
}

describe("readFever (GAME_UI 10.1.6 / 10.1.8)", () => {
  it("returns null for a table without any fever field (tenhou sanma stays as it is)", () => {
    expect(readFever(table())).toBeNull();
    const v = table();
    v.result = { horas: [hora(0, 1, 3, 3900, [3900, -3900, 0])], ryukyoku: null };
    expect(readFever(v)).toBeNull();
  });

  it("reads the fields named in FEVER_FIELDS", () => {
    const t = readFever(withFever(FEVER_FIELDS))!;
    expect(t.seats).toEqual([
      { fever: null, tsumogiriOnly: true, handOpen: false, tsumoHora: [] },
      { fever: { double: true, wins: 2, points: 18 }, tsumogiriOnly: false, handOpen: true, tsumoHora: [1] },
      { fever: null, tsumogiriOnly: true, handOpen: false, tsumoHora: [] },
    ]);
    expect(t.rake).toEqual([0, 5, 0]);
    expect(t.horas.map((h) => [h.actor, h.target, h.points])).toEqual([[1, 1, 14], [1, 0, 4]]);
    expect(t.horas[0]!.alice).toEqual({
      steps: [{ tile: "1p", hits: 1, fall: false }, { tile: "7p", hits: 1, fall: false }, { tile: "Pp", hits: 0, fall: true }],
      hits: 2,
      mode: "tulip_tulip",
    });
    expect(t.horas[1]!.alice).toBeNull();
  });

  it("follows renamed fields by changing only the name table", () => {
    const renamed = Object.fromEntries(Object.entries(FEVER_FIELDS).map(([k, v]) => [k, `x_${v}`])) as unknown as FeverFields;
    expect(readFever(withFever(renamed), renamed)).toEqual(readFever(withFever(FEVER_FIELDS)));
    // 名前が合わなければ、読み違えずに「欄なし」になる
    expect(readFever(withFever(renamed))).toBeNull();
  });

  it("falls back to result.horas, and shows tiles without marks when per-flip results are missing", () => {
    const v = table();
    (v.seats[1] as unknown as Record<string, unknown>)[FEVER_FIELDS.seatFever] = { [FEVER_FIELDS.double]: false };
    v.result = { horas: [hora(1, 2, 3, 6, [0, 6, -6], { alice_flipped: ["E", "S"] })], ryukyoku: null };
    const t = readFever(v)!;
    expect(t.seats[1]!.fever).toEqual({ double: false, wins: 0, points: 0 });
    expect(t.horas[0]!.alice).toEqual({ steps: [{ tile: "E", hits: null, fall: null }, { tile: "S", hits: null, fall: null }], hits: null, mode: null });
    expect(t.rake).toBeNull();
  });

  it("reads the scoring keys from game_start.rules, with mj-core's defaults", () => {
    expect(readScoring(FEVER_RULES)).toEqual({ hanLinear: true, ronPerHan: 2, tsumoEachPerHan: 1, ronPerHit: 2, tsumoEachPerHit: 2, alice: true });
    expect(readScoring({ points: { scoring: "fu_han" } })).toEqual({ hanLinear: false, ronPerHan: 2, tsumoEachPerHan: 1, ronPerHit: 2, tsumoEachPerHit: 2, alice: false });
    expect(readScoring(undefined).hanLinear).toBe(false);
  });
});

describe("fever text (GAME_UI 10.1.2)", () => {
  const t = readFever(withFever(FEVER_FIELDS))!;
  const sc = readScoring(FEVER_RULES);

  it("band and plate marks say it in words, not only in colour", () => {
    expect(bandText(t, NAMES)).toEqual({ text: "ダブルフィーバー", title: "AI（s3c u150）（ダブル）" });
    const two = { ...t, seats: t.seats.map((s, i) => (i === 0 ? { ...s, fever: { double: false, wins: 0, points: 0 }, tsumogiriOnly: false } : s)) };
    expect(bandText(two, NAMES)?.text).toBe("フィーバー（2 人）");
    expect(bandText({ ...t, seats: t.seats.map((s) => ({ ...s, fever: null, tsumogiriOnly: false })) }, NAMES)).toBeNull();
    expect(t.seats.map((s) => plateMark(s)?.text ?? null)).toEqual(["ツモ切りだけ", "ダブル", "ツモ切りだけ"]);
    expect(plateMark(t.seats[1]!)!.title).toBe("ダブルのフィーバー中。このフィーバーで 2 回和了・18 点");
    expect(plateMark({ fever: { double: false, wins: 0, points: 0 }, tsumogiriOnly: false, handOpen: false, tsumoHora: [] })).toEqual({ kind: "fever", text: "フィーバー", title: "フィーバー中" });
  });

  it("notices name the winner and the points from the log", () => {
    expect(noticeLines(t.horas[0]!, NAMES)).toEqual({ who: "AI（s3c u150）", what: "ツモ 14 点", title: "AI（s3c u150） ツモ 14 点" });
    expect(noticeLines(t.horas[1]!, NAMES)).toEqual({ who: "AI（s3c u150）", what: "ロン 4 点", title: "AI（s3c u150） ロン 4 点（← あなた）" });
    expect(horaHead(t.horas[1]!, NAMES)).toBe("AI（s3c u150） ロン（← あなた）");
  });

  it("han_linear text lines up han, hits and the per-unit points, and ends with the log's points", () => {
    expect(hanLinearText(t.horas[0]!, sc)).toBe("3 翻 × 1 点 ＋ ヒット 2 × 2 点、2 人から ＝ 14 点");
    expect(hanLinearText(t.horas[1]!, sc)).toBe("2 翻 × 2 点 ＝ 4 点");
    // 点は計算しない：牌譜の points がそのまま出る（式と合わない値でも書き換えない）
    expect(hanLinearText({ ...t.horas[1]!, points: 999 }, sc)).toBe("2 翻 × 2 点 ＝ 999 点");
    const noHits = { ...t.horas[0]!, alice: { ...t.horas[0]!.alice!, hits: null } };
    expect(hanLinearText(noHits, sc)).toBe("3 翻 × 1 点 ＋ ヒット —、2 人から ＝ 14 点");
    expect(hanLinearText(t.horas[0]!, readScoring({}))).toBeNull();
    expect(yakuText(t.horas[0]!)).toBe("立直（1 翻）・赤 7（2 翻）");
  });

  it("alice title and per-flip text", () => {
    expect(aliceTitle(t.horas[0]!)).toBe("チューリップ：ヒット 2");
    expect(aliceTitle({ ...t.horas[0]!, alice: { steps: [], hits: 0, mode: "alice_alice" } })).toBe("アリス：めくれる牌なし");
    expect(aliceTitle(t.horas[1]!)).toBeNull();
    expect([aliceStepText(1, false), aliceStepText(0, true), aliceStepText(null, null)]).toEqual(["+1", "+0 転落", ""]);
  });

  it("summary lists the wins in order, the rake and each seat's score change", () => {
    expect(summaryRows(t, NAMES, sc, [0, 0, 0], [-11, 13, -7])).toEqual([
      { kind: "hora", seat: 1, text: "1. AI（s3c u150） ツモ　立直（1 翻）・赤 7（2 翻）　3 翻 × 1 点 ＋ ヒット 2 × 2 点、2 人から ＝ 14 点" },
      { kind: "hora", seat: 1, text: "2. AI（s3c u150） ロン（← あなた）　立直（1 翻）・赤 7（2 翻）　2 翻 × 2 点 ＝ 4 点" },
      { kind: "rake", seat: 1, text: "レーキ AI（s3c u150） −5 点" },
      { kind: "score", seat: 0, text: "あなた 0 → −11（−11）" },
      { kind: "score", seat: 1, text: "AI（s3c u150） 0 → 13（+13）" },
      { kind: "score", seat: 2, text: "RuleBot 0 → −7（−7）" },
    ]);
  });
});

// 「フィーバーリーチ」の宣言（牌譜の行 reach の印。GAME_PROTOCOL §5.7）
it("the declarations come from the log's reach lines up to the moment shown, and stand among the wins in order", () => {
  const line = (event_idx: number, type: string, more: object = {}) => ({ kyoku_idx: 0, event_idx, type, ...more });
  const lines = [line(3, "reach", { actor: 2 }), line(5, "reach", { actor: 1, fever: { double: true } }), line(8, "hora"), line(9, "reach", { actor: 0, fever: { double: false } }), line(11, "hora"), { ...line(4, "reach", { actor: 1, fever: { double: false } }), kyoku_idx: 1 }];
  const at = (e: number) => feverReachesOf(lines, 0, e);
  expect(at(4)).toEqual([]);
  expect(at(5)).toEqual([{ seat: 1, double: true, after: 0, by: "reach" }]);
  expect(at(11)).toEqual([{ seat: 1, double: true, after: 0, by: "reach" }, { seat: 0, double: false, after: 1, by: "reach" }]);
  const t = readFever(withFever(FEVER_FIELDS))!;
  expect(t.horas).toHaveLength(2);
  expect(summaryRows(t, NAMES, readScoring(FEVER_RULES), [], [], null, at(11)).map((r) => [r.kind, r.seat, r.kind === "reach" ? r.text : ""])).toEqual([
    ["reach", 1, "AI（s3c u150） ダブルフィーバーリーチ"],
    ["hora", 1, ""],
    ["reach", 0, "あなた フィーバーリーチ"],
    ["hora", 1, ""],
    ["rake", 1, ""],
  ]);
});

// 立直の後の抜きでの昇格（v0.9 の kita.fever、LOG_FORMAT §4.7）：印の付いた抜きの行だけ。抜いた牌がロンされても宣言は残る（宣言牌と同じ）
it("a pull that starts the fever (kita.fever) is a declaration too, said as one by a pull; a pull without the mark is not", () => {
  const line = (event_idx: number, type: string, more: object = {}) => ({ kyoku_idx: 0, event_idx, type, ...more });
  const lines = [
    line(3, "reach", { actor: 2 }),
    line(6, "kita", { actor: 2, pai: "Fm", tsumogiri: true }),
    line(9, "kita", { actor: 2, pai: "1m", tsumogiri: true, fever: { double: false } }),
    line(10, "hora", { actor: 0, target: 2 }),
    line(14, "kita", { actor: 1, pai: "Bm", tsumogiri: true, fever: { double: true } }),
  ];
  const at = (e: number) => feverReachesOf(lines, 0, e);
  expect(at(8)).toEqual([]);
  expect(at(10)).toEqual([{ seat: 2, double: false, after: 0, by: "kita" }]);
  expect(at(14).at(-1)).toEqual({ seat: 1, double: true, after: 1, by: "kita" });
  const t = readFever(withFever(FEVER_FIELDS))!;
  expect(summaryRows(t, NAMES, readScoring(FEVER_RULES), [], [], null, at(14)).filter((r) => r.kind === "reach").map((r) => r.text)).toEqual(["RuleBot 抜きでフィーバーリーチ", "AI（s3c u150） 抜きでダブルフィーバーリーチ"]);
});

it("readHora keeps the log's fields as they are", () => {
  const h = readHora(hora(2, 0, 40, 80, [-80, 0, 80]));
  expect([h.actor, h.target, h.han, h.points, h.deltas, h.alice]).toEqual([2, 0, 40, 80, [-80, 0, 80], null]);
});
