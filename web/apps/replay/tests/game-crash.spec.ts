// 落ちたときの記録と、そこから全情報版の牌譜を作り直す道具（GAME_UI §9.23 の案 A、GAME_PROTOCOL §5 の rebuild）
// 1. 最後まで打った対局の記録から作り直した牌譜が、その対局の牌譜と同じ。validate_full・replay_strict を通る
// 2. 途中で落ちた記録：落ちた所までの牌譜が、同じ種・同じ行動で最後まで打ったときの牌譜と同じ。その後は代わりの打ち手で最後まで、検査を通る
// 3. 時間切れの判断も同じに作り直す。4. 学習したモデル（抽選）が相手でも同じ（モデルの写しがあるときだけ）
// 5. 落ちたときの窓：記録を保存・作り直す道具を開く。道具の画面で、この PC に覚えている記録から作り直せる
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test, hang } from "./guard";
import type { CrashRecord, RebuildResult } from "@mj/engine/game-protocol";
import { onFailure } from "./game-actions";

test.use(onFailure);

const here = dirname(fileURLToPath(import.meta.url));
const index = join(here, "..", "public", "models", "index.json");
const MODELS = existsSync(index) ? (JSON.parse(readFileSync(index, "utf8")) as { models: { id: string }[] }).models : [];

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
});

async function open(page: Page, query: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().startsWith("game stopped")) errors.push(m.text());
  });
  await page.addInitScript(() => {
    for (const k of ["autoWin", "noCalls", "autoNuki"]) localStorage.setItem(`game.${k}`, "1");
  });
  await page.goto(`/game.html?${query}`);
  await page.evaluate(() => window.__game.ready);
  return errors;
}

/**
 * 人の番に打つ（k 番目の判断は、打牌の選択肢の (5k+3) 番目。ツモ切りだけにならないように）。打牌のない判断は選択肢の先頭。
 * upTo：その数だけ答えたら止まる。skip(k)：その判断は答えない（時間切れにする）
 */
async function play(page: Page, upTo = Infinity, skip: (k: number) => boolean = () => false): Promise<number> {
  let k = 0;
  for (let i = 0; i < 20_000 && k < upTo; i++) {
    if (await page.evaluate(() => window.__game.over())) break;
    const n0 = await page.evaluate(() => (window.__game.choices() ? window.__game.lines().length : null));
    if (n0 === null) {
      await page.waitForTimeout(20);
      continue;
    }
    if (skip(k)) {
      k++;
      // 時間切れを待つ（局を進める側が時間切れの行動で進めると、次の行が届く）
      await page.waitForFunction((n) => window.__game.over() || window.__game.lines().length !== n, n0, { timeout: hang(30_000) });
      continue;
    }
    // 選ぶ手は選択肢（エンジンが決める並び）から決める：k 番目の判断は打牌の (5k+3) 番目、打牌がなければ選択肢の先頭。
    // 送るのは画面の送り方（send。牌を押したときと同じに、人の答えの列に入る）
    const ch = (await page.evaluate(() => window.__game.choices())) ?? [];
    const discards = ch.filter((c) => c.startsWith("dahai:"));
    const want = discards.length ? discards[(5 * k + 3) % discards.length]! : ch[0]!;
    // 読んだ後に自動の設定が先に答えて次の判断になっていたら、送られない：読み直す
    if (!(await page.evaluate((a) => window.__game.act(a), want))) continue;
    k++;
  }
  return k;
}

const rebuild = async (page: Page, record: CrashRecord): Promise<RebuildResult> => {
  await page.goto("/rebuild.html");
  return page.evaluate((t) => window.__rebuild.run(t), JSON.stringify(record));
};

/** 対局ごとに変わる塩・コミット・対局の番号を伏せ、代わりの打ち手の印（game_start.standins、最後の欄）を除く */
const norm = (text: string) => text.replace(/"(wall_salt|wall_commit|game_id)":"[^"]*"/g, '"$1":""').replace(/,"standins":\[\{[^}]*\}\]/, "");
const gameStart = (text: string) => JSON.parse(text.split("\n")[0]!) as { standins?: { seat: number; from_decision: number; after: [number, number]; until: null; by: string; reason: string }[] };
/** 牌譜の行のうち、(局, イベント) が at 以前のもの（対局の始めの行を含み、終わりの game_end は除く） */
const upTo = (text: string, at: [number, number]) =>
  norm(text)
    .trim()
    .split("\n")
    .filter((l) => {
      const e = JSON.parse(l) as { type: string; kyoku_idx?: number; event_idx?: number };
      if (e.type === "game_end") return false;
      return e.kyoku_idx === undefined || e.kyoku_idx < 0 || e.kyoku_idx < at[0] || (e.kyoku_idx === at[0] && (e.event_idx ?? 0) <= at[1]);
    });

/** 最後まで打って、牌譜と、落ちたことにした記録を取る */
async function playOut(page: Page, query: string, skip?: (k: number) => boolean): Promise<{ log: string; record: CrashRecord; errors: string[] }> {
  const errors = await open(page, query);
  await page.waitForFunction(() => window.__game.choices() !== null, null, { timeout: hang(30_000) });
  await play(page, Infinity, skip);
  await page.waitForFunction(() => window.__game.over(), null, { timeout: hang(60_000) });
  const log = await page.evaluate(() => window.__game.fullLog());
  await page.evaluate(() => window.__game.crashNow("the test says it broke after the end"));
  const record = (await page.evaluate(() => window.__game.crashRecord()))!;
  return { log, record, errors };
}

test("a record of a game played to the end rebuilds the same full log, and it passes validate_full and replay_strict", async ({ page }) => {
  test.setTimeout(hang(120_000));
  const { log, record, errors } = await playOut(page, "seed=0x5&seat=0&botdelay=0&anim=0&hideseed=1&opp1=rulebot&opp2=rulebot&autostart=1");
  expect(record.format).toBe("mj-crash/1");
  expect(record.config.seed).toBe("0x5");
  expect(record.replies.length).toBeGreaterThan(5);
  expect(record.replies.some((r) => "a" in r && !r.a.endsWith(":tsumogiri"))).toBe(true);
  const r = await rebuild(page, record);
  expect(r.check).toMatchObject({ ok: true });
  expect([r.complete, r.standin_from, r.skipped, r.lines_match]).toEqual([true, null, 0, true]);
  expect(r.used).toBe(record.replies.length);
  expect(r.log).toBe(log);
  // 最後まで記録の答えで作った牌譜には、代わりの打ち手の印がない
  expect(gameStart(r.log)).not.toHaveProperty("standins");
  console.log(`rebuilt ${log.trim().split("\n").length} lines from ${r.used} replies; ${JSON.stringify(r.check)}`);
  expect(errors).toEqual([]);
});

test("a record cut in the middle: up to the crash the log is the same as the game played to the end, then a stand-in plays on and it passes the checks", async ({ page }) => {
  test.setTimeout(hang(180_000));
  const q = "seed=0x5&seat=0&botdelay=0&anim=0&hideseed=1&opp1=rulebot&opp2=rulebot&autostart=1";
  const full = await playOut(page, q);
  // 同じ種・同じ答えで 4 回答えたところで落ちる
  const errors = await open(page, q);
  await page.waitForFunction(() => window.__game.choices() !== null, null, { timeout: hang(30_000) });
  expect(await play(page, 4)).toBe(4);
  await page.waitForFunction(() => window.__game.choices() !== null, null, { timeout: hang(30_000) });
  await page.evaluate(() => window.__game.crashNow("the test says it broke here"));
  await expect(page.locator("#crash")).toBeVisible();
  const record = (await page.evaluate(() => window.__game.crashRecord()))!;
  expect(record.replies.length).toBe(4);
  expect(record.replies).toEqual(full.record.replies.slice(0, 4));
  const r = await rebuild(page, record);
  expect(r.check).toMatchObject({ ok: true });
  expect([r.complete, r.used, r.skipped, r.lines_match]).toEqual([false, 4, 0, true]);
  expect(r.standin_from).not.toBeNull();
  const at = r.standin_from!;
  // 牌譜の中の印：代わりに打ち始めた人の判断の番号（記録の 5 つ目の答えを待っていた判断）と所、代わりの打ち手
  expect(gameStart(r.log).standins).toEqual([{ seat: 0, from_decision: record.replies[3]!.d + 1, after: at, until: null, by: "RuleBot", reason: "record_end" }]);
  expect(gameStart(full.log)).not.toHaveProperty("standins");
  const a = upTo(r.log, at);
  expect(a.length).toBeGreaterThan(10);
  expect(a).toEqual(upTo(full.log, at));
  // 代わりの打ち手が打った後は、最後まで打った対局と違ってよい（全部が同じなら、それも書き出す）
  console.log(`cut at ${JSON.stringify(at)}: ${a.length} lines the same; the whole log is ${norm(r.log) === norm(full.log) ? "the same" : "different after the cut"}`);
  expect(errors).toEqual([]);
});

test("timed-out decisions are rebuilt with the engine's timeout action", async ({ page }) => {
  test.setTimeout(hang(180_000));
  // 1 手 0.5 秒、予備なし。初めの 2 回は答えずに時間切れにする
  const { log, record, errors } = await playOut(page, "seed=0x9&seat=1&botdelay=0&anim=0&hideseed=1&opp1=rulebot&opp2=rulebot&autostart=1&time=0.5,0.0", (k) => k < 2);
  expect(record.replies.filter((x) => "timeout" in x).length).toBeGreaterThanOrEqual(2);
  const r = await rebuild(page, record);
  expect(r.check).toMatchObject({ ok: true });
  expect([r.complete, r.lines_match]).toEqual([true, true]);
  expect(r.log).toBe(log);
  console.log(`timeouts ${record.replies.filter((x) => "timeout" in x).length}, replies ${record.replies.length}, used ${r.used}, skipped ${r.skipped}`);
  expect(errors).toEqual([]);
});

test("learned opponents (sampling) are rebuilt the same", async ({ page }) => {
  const m = MODELS.find((x) => x.id.startsWith("s2d@"));
  test.skip(!m, "モデルの写しがない（pnpm models）");
  test.setTimeout(hang(300_000));
  const { log, record, errors } = await playOut(page, `seed=0x5&seat=0&botdelay=0&anim=0&hideseed=1&opp1=${m!.id}&opp2=rulebot&sel1=sample&autostart=1`);
  expect(Object.values(record.opponents)).toContainEqual({ kind: "onnx", model: m!.id, selection: "sample" });
  const r = await rebuild(page, record);
  expect(r.check).toMatchObject({ ok: true });
  expect([r.complete, r.lines_match]).toEqual([true, true]);
  expect(r.log).toBe(log);
  expect(errors).toEqual([]);
});

test("the crash window keeps the record: save it, open the rebuild tool, and rebuild from the one this PC remembers", async ({ page, context }) => {
  test.setTimeout(hang(120_000));
  const errors = await open(page, "seed=0x5&seat=0&botdelay=0&anim=0&hideseed=1&opp1=rulebot&opp2=rulebot&autostart=1");
  await page.waitForFunction(() => window.__game.choices() !== null, null, { timeout: hang(30_000) });
  await play(page, 2);
  await page.waitForFunction(() => window.__game.choices() !== null, null, { timeout: hang(30_000) });
  await page.evaluate(() => window.__game.crashNow("the test says it broke here"));
  await expect(page.locator("#crashSaved")).toContainText("記録を保存");
  await expect(page.locator("#crashTitle")).toBeFocused();
  const id = (await page.evaluate(() => window.__game.config()!.game_id))!;
  const dl = page.waitForEvent("download");
  await page.locator("#crashSave").click();
  const file = await dl;
  expect(file.suggestedFilename()).toBe(`mj-crash-${id}.json`);
  const saved = JSON.parse(readFileSync((await file.path())!, "utf8")) as CrashRecord;
  expect(saved).toEqual(await page.evaluate(() => window.__game.crashRecord()));
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem("game.crash")))!)).toEqual(saved);
  // 道具を開く（別のタブ）。覚えている記録から作り直す
  const tab = context.waitForEvent("page");
  await page.locator("#crashRebuild").click();
  const tool = await tab;
  await tool.waitForLoadState();
  expect(new URL(tool.url()).pathname).toMatch(/\/rebuild\.html$/);
  await tool.locator("#stored").click();
  await expect(tool.locator("#result")).toBeVisible({ timeout: hang(60_000) });
  await expect(tool.locator("#result")).toHaveAttribute("data-ok", "true");
  await expect(tool.locator("#check")).toContainText("通った");
  await expect(tool.locator("#used")).toHaveText("2（飛ばした答え 0）");
  const out = tool.waitForEvent("download");
  await tool.locator("#save").click();
  expect((await out).suggestedFilename()).toBe(`${id}.rebuilt.mjlog.jsonl`);
  // 「タイトルへ」で戻れる
  await page.bringToFront();
  await page.locator("#crashTitle").click();
  await expect(page.locator("#title")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a record that does not match the screen's lines says so", async ({ page }) => {
  const { record } = await playOut(page, "seed=0x5&seat=0&botdelay=0&anim=0&hideseed=1&opp1=rulebot&opp2=rulebot&autostart=1");
  const bad: CrashRecord = { ...record, lines: record.lines.map((l, i) => (i === 3 ? { ...l, extra: 1 } : l)) };
  const r = await rebuild(page, bad);
  expect([r.lines_match, r.lines_mismatch_at]).toEqual([false, 3]);
  await page.evaluate((t) => window.__rebuild.show(t), JSON.stringify(bad));
  await expect(page.locator("#result")).toHaveAttribute("data-ok", "false");
  await expect(page.locator("#lines")).toHaveText("3 行目から違う");
  await page.evaluate(() => window.__rebuild.show('{"format":"mj-timing/1"}'));
  await expect(page.locator("#error")).toContainText("mj-crash/1");
});
