// フィーバーリーチの掛け声と候補の名前（オーナー 2026-12-16、REPLAY_UI §5.2・§6）：宣言の印（牌譜 0.8 の reach.fever ＝ 卓の fever_reach）だけで
// 「フィーバーリーチ」「ダブルフィーバーリーチ」になる。牌譜は見本の 3 つと、本物のエンジンで作った tests/logs（make.mjs）
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";
import { perform } from "./game-actions";
import { outside, watchShouts } from "./shouts";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, p), "utf8");
const SAMPLES = "../../../../docs/spec/samples";
const LOG: Record<string, string> = {
  full: read(`${SAMPLES}/fever_full.jsonl`),
  public: read(`${SAMPLES}/fever_public.jsonl`),
  seat1: read(`${SAMPLES}/fever_seat1.jsonl`),
  declared_ron: read("logs/fever-declared-ron.mjlog.jsonl"),
  double: read("logs/fever-double.mjlog.jsonl"),
};
type Ev = { type: string; game_id: string; kyoku_idx: number; event_idx: number; actor: number; pai?: string; fever?: { double: boolean } };
const reaches = (log: string): Ev[] => log.trim().split("\n").map((l) => JSON.parse(l) as Ev).filter((e) => e.type === "reach");
const word = (e: Ev) => (e.fever ? (e.fever.double ? "ダブルフィーバーリーチ" : "フィーバーリーチ") : "リーチ");

async function open(page: Page, log: string, query = "", annot?: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("**/fixtures/fr.mjlog.jsonl", (r) => r.fulfill({ body: log, contentType: "text/plain" }));
  if (annot) await page.route("**/fixtures/fr.annot.jsonl", (r) => r.fulfill({ body: annot, contentType: "text/plain" }));
  await page.goto(`/?log=fixtures/fr.mjlog.jsonl${annot ? "&annot=fixtures/fr.annot.jsonl" : ""}${query}`);
  await page.evaluate(() => window.__replay.ready);
  await expect(page.locator("#error")).toHaveText("");
  return errors;
}
/** 最後まで 1 手ずつ。手の数と、各時点の席ごとの「宣言の印・フィーバー中」 */
const walk = (page: Page) =>
  page.evaluate(async () => {
    const out: { type: string; reach: (boolean | null)[]; on: boolean[] }[] = [];
    while (await window.__replay.next()) {
      const v = window.__replay.view()!;
      out.push({ type: v.event_type, reach: v.seats.map((s) => s.fever_reach?.double ?? null), on: v.seats.map((s) => !!s.fever) });
    }
    return out;
  });

for (const [name, log] of Object.entries(LOG)) {
  test(`the log plays to its end and every reach is called as its mark says: ${name}`, async ({ page }) => {
    const shouts = await watchShouts(page);
    const errors = await open(page, log, "&anim=1");
    const steps = await walk(page);
    expect(steps.length).toBeGreaterThan(50);
    expect(steps.at(-1)!.type).toMatch(/kyoku_end|game_end/);
    const called = (await shouts()).filter((s) => s.text.includes("リーチ"));
    expect(called.map((s) => [s.seat, s.text])).toEqual(reaches(log).map((e) => [e.actor, word(e)]));
    expect(errors).toEqual([]);
  });
}

test("the declaration is ronned: it is still called フィーバーリーチ, the mark stays to the end, and the fever never starts", async ({ page }) => {
  const shouts = await watchShouts(page);
  const errors = await open(page, LOG.declared_ron!, "&anim=1");
  const steps = await walk(page);
  const at = steps.findIndex((s) => s.reach.includes(false));
  expect(steps.slice(at, at + 3).map((s) => s.type)).toEqual(["reach", "dahai", "hora"]);
  expect(steps.slice(at).every((s) => s.reach.includes(false))).toBe(true);
  expect(steps.some((s) => s.on.includes(true))).toBe(false);
  expect((await shouts()).map((s) => s.text).slice(-2)).toEqual(["フィーバーリーチ", "ロン"]);
  // 帯・席の印（発動の印で出すもの）も、札の「立直」も、宣言した席に出ない
  const who = reaches(LOG.declared_ron!).at(-1)!.actor;
  await expect(page.locator(".fv-band, .fv-mark")).toHaveCount(0);
  await expect(page.locator(`.plate[data-seat="${who}"] .plate-riichi`)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("the call fits on the table from any seat, and リーチ keeps its size", async ({ page }, info) => {
  const shouts = await watchShouts(page);
  const plain = new Set<number>();
  for (const name of ["declared_ron", "double"] as const) {
    for (const seat of [0, 1, 2]) {
      await open(page, LOG[name]!, `&anim=1&seat=${seat}`);
      for (const e of reaches(LOG[name]!)) {
        await page.evaluate(([k, n]) => window.__replay.goto(k!, n! - 1), [e.kyoku_idx, e.event_idx]);
        await shouts(true);
        await page.evaluate(() => window.__replay.next());
        const got = await shouts(true);
        expect(got.map((s) => s.text)).toEqual([word(e)]);
        // 今までの「リーチ」は位置も大きさも変えない（スマホの右の席では、一番大きい瞬間に画面の端を少し越える）
        if (e.fever) expect(outside(got), `${name} seat ${seat}`).toEqual([]);
        else plain.add(Math.round(got[0]!.font * 10) / 10);
        if (process.env.MJ_SHOTS && e.fever) {
          await page.evaluate(() => document.getAnimations().forEach((a) => (a.pause(), (a.currentTime = 250))));
          await page.screenshot({ path: join(process.env.MJ_SHOTS, `shout-${name}-${info.project.name}-${seat}.png`) });
        }
      }
    }
  }
  expect([...plain]).toEqual([await page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector(".stage")!).getPropertyValue("--shout")))]);
});

test("AI choices: only the reach with the annotation's mark is named フィーバー立直・ダブルフィーバー立直, with its tile drawn as before", async ({ page }) => {
  // 宣言の行の 1 つ前の判断に、手で作った注釈を付ける：印なし・フィーバー・ダブル
  const log = LOG.declared_ron!;
  const e = reaches(log).at(-1)!;
  const tile = (JSON.parse(log.trim().split("\n").find((l) => (JSON.parse(l) as Ev).event_idx === e.event_idx + 1 && (JSON.parse(l) as Ev).kyoku_idx === e.kyoku_idx)!) as Ev).pai!;
  const acts = [`reach:${tile}`, "reach:1p", "reach:9s"];
  const row = (marks?: object) =>
    `${JSON.stringify({ game_id: e.game_id, kyoku_idx: e.kyoku_idx, event_idx: e.event_idx - 1, seat: e.actor, decision: acts[0], choices: acts, policy: acts.map((a, i) => [a, [0.6, 0.3, 0.1][i]]), model: "s3@u10", ...(marks && { fever_reaches: marks }) })}\n`;
  for (const [marks, want] of [
    [undefined, ["立直", "立直", "立直"]],
    [{ [acts[0]!]: { double: false }, [acts[2]!]: { double: true } }, ["フィーバー立直", "立直", "ダブルフィーバー立直"]],
  ] as const) {
    const errors = await open(page, log, `&anim=0&seat=${e.actor}`, row(marks));
    await page.evaluate(([k, n]) => window.__replay.goto(k!, n!), [e.kyoku_idx, e.event_idx - 1]);
    const chips = page.locator("[data-part=ai-list] .chip");
    await expect(chips.locator(".chip-verb")).toHaveText([...want]);
    expect(await chips.locator(".tile").evaluateAll((es) => es.map((x) => (x as HTMLElement).dataset.tile))).toEqual([tile, "1p", "9s"]);
    // 一覧は横に送れる（§4）。1 つの候補の中で字・牌の絵が切れない
    expect(await chips.evaluateAll((es) => es.filter((x) => x.scrollWidth > x.clientWidth + 1).length)).toBe(0);
    expect(errors).toEqual([]);
    await page.unrouteAll();
  }
});

// 対戦の画面も同じ部品（固定レイアウト）：台本の局で、人とほかの人のフィーバーリーチ・宣言牌にロンされたとき
interface Scenario { name: string; seed: string; seat: number; actions: string[] }
for (const [name, want] of [["own_fever", true], ["other_fever", true], ["declared_ron", false]] as const) {
  test(`the game screen calls it the same way, inside the table: ${name}`, async ({ page }, info) => {
    test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
    test.setTimeout(120_000);
    const s = (JSON.parse(read("game-fever-scenarios.json")) as Scenario[]).find((x) => x.name === name)!;
    const shouts = await watchShouts(page);
    await page.goto(`/game.html?rules=fever-sanma&seed=${s.seed}&seat=${s.seat}&botdelay=0&hideseed=1&time=none&autostart=1&anim=1`);
    await page.evaluate(() => window.__game.ready);
    let band = false;
    for (const a of s.actions) {
      await page.waitForFunction(() => window.__game.choices() !== null, null, { timeout: 30_000 });
      await perform(page, a);
    }
    await page.waitForFunction(() => window.__game.over(), null, { timeout: 60_000 });
    band = (await page.evaluate(() => window.__game.view()!.seats.some((x) => x.fever))) as boolean;
    const marks = (await page.evaluate(() => window.__game.lines().filter((e) => e.type === "reach"))) as unknown as Ev[];
    const called = (await shouts()).filter((x) => x.text.includes("リーチ"));
    expect(called.map((x) => [x.seat, x.text])).toEqual(marks.map((e) => [e.actor, word(e)]));
    expect(called.some((x) => x.text === "フィーバーリーチ")).toBe(true);
    expect(outside(called)).toEqual([]);
    expect(band).toBe(want);
    if (!want) await expect(page.locator("#table .fv-band, #table .fv-mark")).toHaveCount(0);
  });
}

// 牌譜 0.9（オーナー 2026-12-18・19）：局が続く和了の後は、伏せている席の手も表で見せる（卓の状態の hand_open。印も枠も付けない）。
// 手の部品は対戦の画面と同じ（render-2d の handGroup）。牌譜は本物のエンジンで作った配信のテストのもの（web/apps/stream/tests/logs/make.mjs）
test("after a win that goes on, the winner's hidden hand is shown face up to the end of the kyoku", async ({ page }) => {
  const log = read("../../stream/tests/logs/fever-kita.mjlog.jsonl");
  const evs = log.trim().split("\n").map((l) => JSON.parse(l) as Ev & { target?: number; continues?: boolean });
  const h = evs.find((e) => e.type === "hora" && e.continues && e.actor === e.target)!;
  const errors = await open(page, log, `&hide=1&seat=${(h.actor + 1) % 3}`);
  const backs = () => page.locator(`[data-key^="h:${h.actor}:"]`).evaluateAll((ts) => ts.map((t) => t.classList.contains("tile-back")));
  await page.evaluate(([k, n]) => window.__replay.goto(k!, n!), [h.kyoku_idx, h.event_idx - 1]);
  expect(await page.evaluate((a) => window.__replay.view()!.seats[a]!.hand_open, h.actor)).toBe(false);
  expect(new Set(await backs())).toEqual(new Set([true]));
  await page.evaluate(([k, n]) => window.__replay.goto(k!, n!), [h.kyoku_idx, h.event_idx]);
  expect(await page.evaluate((a) => window.__replay.view()!.seats[a]!.hand_open, h.actor)).toBe(true);
  expect(new Set(await backs())).toEqual(new Set([false]));
  // 局の終わりの 1 つ前まで表のまま。札・枠は足さない
  const end = evs.find((e) => e.event_idx > h.event_idx && (e.type === "ryukyoku" || (e.type === "hora" && !e.continues)))!;
  await page.evaluate(([k, n]) => window.__replay.goto(k!, n!), [h.kyoku_idx, end.event_idx - 1]);
  expect(new Set(await backs())).toEqual(new Set([false]));
  await expect(page.locator(".hand-open, [data-part=hand].open")).toHaveCount(0);
  expect(errors).toEqual([]);
});
