// 結果の窓の DOM の写し（GAME_FRIEND_FLOW §7.3 の 1）：結果の窓の部品を直す前と後で、配信・牌譜再生が描く窓の outerHTML が
// 1 字も変わらないことを確かめるための道具。MJ_RESULT_DUMP=<書き出すファイル> のときだけ回る（ふだんは飛ばす）。
// 写す場面：(1) 見本の牌譜を牌譜再生で 1 手ずつ進めた、和了・流局・対局の終わりの時点すべて（天鳳三麻・四麻・フィーバー、伏せた手）、
// (2) 固定レイアウトの見本（fixed.html）に手で作った窓：ダブロン・三家和・流局の理由の全部・伏せた手・包・役満・アリスの枚数・
// めくりの途中・ボタンの有無。比べは、作る前の commit と後で 2 回書き出し、ファイルを比べる（取った物は git に入れない）
import { readFileSync, writeFileSync } from "node:fs";
import { type Page, test } from "@playwright/test";

const OUT = process.env.MJ_RESULT_DUMP;
test.skip(!OUT, "MJ_RESULT_DUMP のときだけ");
test.describe.configure({ mode: "serial" });

const root = new URL("../../../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8").trim();
const dump: Record<string, string> = {};

const LOGS: [string, string, string][] = [
  ["rulebot", "web/apps/replay/public/fixtures/rulebot.mjlog.jsonl", ""],
  ["rulebot-public-hide", "web/apps/replay/public/fixtures/rulebot.public.mjlog.jsonl", "&hide=1"],
  ["game-hanchan", "web/apps/replay/public/fixtures/game-hanchan.mjlog.jsonl", ""],
  ["yonma", "web/apps/replay/public/fixtures/yonma.mjlog.jsonl", ""],
  ["rl-s3-pt", "web/apps/replay/public/fixtures/rl-s3-pt.mjlog.jsonl", ""],
  ["kiriage", "web/apps/replay/public/fixtures/kiriage-mangan.mjlog.jsonl", ""],
  ["fever-full", "docs/spec/samples/fever_full.jsonl", ""],
  ["fever-public-hide", "docs/spec/samples/fever_public.jsonl", "&hide=1"],
  ["fever-double", "web/apps/replay/tests/logs/fever-double.mjlog.jsonl", ""],
  ["fever-declared-ron", "web/apps/replay/tests/logs/fever-declared-ron.mjlog.jsonl", ""],
  ["fever-kita", "web/apps/stream/tests/logs/fever-kita.mjlog.jsonl", ""],
  ["fever-kita-double", "web/apps/stream/tests/logs/fever-kita-double.mjlog.jsonl", ""],
  ["fever-kita-ron", "web/apps/stream/tests/logs/fever-kita-ron.mjlog.jsonl", ""],
];

const grab = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll("[data-part=result], [data-part=game-end]")].map((e) => e.outerHTML).join("\n"));

for (const [name, path, query] of LOGS) {
  test(`replay: ${name}`, async ({ page }) => {
    const body = read(path);
    await page.route("**/fixtures/dump.mjlog.jsonl", (r) => r.fulfill({ body, contentType: "text/plain" }));
    await page.goto(`/?log=fixtures/dump.mjlog.jsonl&anim=0${query}`);
    await page.evaluate(() => window.__replay.ready);
    for (let i = 0; i < 5000; i++) {
      const v = await page.evaluate(() => window.__replay.view());
      const html = await grab(page);
      if (html) dump[`replay/${name}/${v?.kyoku_idx}:${v?.event_idx}`] = html;
      if (!(await page.evaluate(() => window.__replay.next()))) break;
    }
  });
}

// ---- 手で作った窓（fixed.html） ----
type Obj = Record<string, unknown>;
const hora = (actor: number, target: number, more: Obj = {}): Obj => ({
  actor, target, pai: "5p", hand: { tehai: ["2p", "3p", "4p", "6s", "7s", "8s", "E", "E", "9p", "9p"], melds: [] },
  yaku: [{ id: "riichi", han: 1 }, { id: "dora", han: 1 }, { id: "ura_dora", han: 1 }], han: 3, fu: 40, yakuman: 0, points: 5200, ura_indicators: ["3s"],
  deltas: [0, 0, 0].map((_, i) => (i === actor ? 5200 : i === target ? -5200 : 0)), scores: [35000, 35000, 35000], ...more,
});
const ryu = (reason: string, more: Obj = {}): Obj => ({
  reason, tenpai: [true, false, true], hands: [["1p", "1p", "2p"], ["3s", "4s"], ["E", "E", "S"]], deltas: [1000, -2000, 1000], scores: [36000, 33000, 36000], ...more,
});
const flips = (n: number): Obj => ({
  alice_flipped: Array.from({ length: n }, (_, i) => ["7pr", "9p", "Fm", "E", "7sn", "1m", "P"][i % 7]),
  alice_steps: Array.from({ length: n }, (_, i) => ({ hits: i % 3, fall: i % 4 === 3 })),
  alice_hits: Array.from({ length: n }, (_, i) => i % 3).reduce((a, b) => a + b, 0),
  alice_mode: "tulip_alice",
});

const TENHOU: [string, Obj, Obj?][] = [
  ["ron", { horas: [hora(1, 0)], ryukyoku: null }],
  ["tsumo-honba", { horas: [hora(0, 0, { deltas: [6000, -3000, -3000] })], ryukyoku: null }],
  ["yakuman-pao", { horas: [hora(2, 1, { yaku: [{ id: "daisangen", yakuman: 1 }], han: 0, yakuman: 1, points: 48000, limit: "yakuman", pao: 0, ura_indicators: [] })], ryukyoku: null }],
  ["double-ron", { horas: [hora(1, 0), hora(2, 0, { points: 2000 })], ryukyoku: null }],
  ["double-ron-0", { horas: [hora(1, 0), hora(2, 0, { points: 2000 })], ryukyoku: null }, { resultHora: 0 }],
  ["double-ron-1", { horas: [hora(1, 0), hora(2, 0, { points: 2000 })], ryukyoku: null }, { resultHora: 1 }],
  ["no-buttons", { horas: [hora(1, 0)], ryukyoku: null }, { resultButtons: [] }],
  ["two-buttons", { horas: [hora(1, 0)], ryukyoku: null }, { resultButtons: [{ label: "OK（5）", id: "ok" }, { label: "次へ" }] }],
  ...["exhaustive", "kyushu_kyuhai", "suukaikan", "all_riichi", "same_wind_discards", "all_ron", "nagashi_mangan"].map(
    (r): [string, Obj] => [`ryukyoku-${r}`, { horas: [], ryukyoku: ryu(r, r === "kyushu_kyuhai" ? { actor: 1, tenpai: [false, false, false] } : {}) }],
  ),
  ["ryukyoku-hidden", { horas: [], ryukyoku: ryu("exhaustive") }, { devMode: false }],
  ["ryukyoku-hidden-dev", { horas: [], ryukyoku: ryu("exhaustive") }, { devMode: true }],
];
const FEVER: [string, Obj, Obj?][] = [
  ...[0, 1, 4, 7, 8, 15].map((n): [string, Obj] => [`alice-${n}`, { horas: [hora(1, 0, { han: 3, points: 6 + n, ...flips(n) })], ryukyoku: null }]),
  ["alice-8-shown-0", { horas: [hora(1, 0, { points: 14, ...flips(8) })], ryukyoku: null }, { aliceShown: 0 }],
  ["alice-8-shown-3", { horas: [hora(1, 0, { points: 14, ...flips(8) })], ryukyoku: null }, { aliceShown: 3 }],
  ["no-ura", { horas: [hora(1, 0, { points: 6, ura_indicators: [], yaku: [{ id: "riichi", han: 1 }] })], ryukyoku: null }],
  ["ura-2", { horas: [hora(1, 0, { points: 6, ura_indicators: ["3s", "Fm"] })], ryukyoku: null }],
  ["tsumo", { horas: [hora(0, 0, { points: 12, deltas: [12, -6, -6], ...flips(3) })], ryukyoku: null }],
  ["double-ron", { horas: [hora(1, 0, { points: 6 }), hora(2, 0, { points: 8, ...flips(2) })], ryukyoku: null }],
  ["ryukyoku-nagashi-yakuman", { horas: [], ryukyoku: ryu("nagashi_yakuman") }],
  ["ryukyoku-exhaustive", { horas: [], ryukyoku: ryu("exhaustive") }],
];

test("fixed: hand-made windows (tenhou rules, then fever rules)", async ({ page }) => {
  await page.goto("/fixed.html");
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  const run = async (set: string, cases: [string, Obj, Obj?][]) => {
    for (const [name, result, more] of cases) {
      dump[`fixed/${set}/${name}`] = await page.evaluate(
        ([result, more]) => {
          const v = { ...window.__fixed.view(), result } as never;
          window.__fixed.set(v);
          const m = { ...(more as Record<string, unknown>) };
          if (Array.isArray(m.resultButtons)) m.resultButtons = (m.resultButtons as Record<string, unknown>[]).map((b) => ({ ...b, onClick: () => {} }));
          window.__fixed.draw({ showResult: true, ...m });
          return [...document.querySelectorAll("[data-part=result]")].map((e) => e.outerHTML).join("\n");
        },
        [result, more ?? {}] as const,
      );
    }
  };
  await run("tenhou", TENHOU);
  const rules = (JSON.parse(read("docs/spec/samples/fever_full.jsonl").split("\n")[0]!) as { rules: unknown }).rules;
  await page.evaluate((r) => window.__fixed.rules(r), rules);
  await run("fever", FEVER);
});

test.afterAll(() => {
  const keys = Object.keys(dump).sort();
  writeFileSync(OUT!, JSON.stringify(Object.fromEntries(keys.map((k) => [k, dump[k]])), null, 1));
  console.log(`result windows: ${keys.length}`);
});
