// ルールの詳細設定（1 人の対局。GAME_RULES_EDIT §8 の S1-d、CUSTOM_RULES_PLAN §2、GAME_PROTOCOL §2 第29版）：
// - 窓：まとまりごとに項目、変えられない項目・効かない項目は薄く理由を添える。フィーバー三麻には入口がない
// - 1 つ変えると、つられて変わる項目はエンジンが直し、知らせの窓に全部出す
// - 座っている AI が使えなくなる変更をしたら、その席を RuleBot にして知らせる。元の値に戻すと、また選べる
// - 基本設定の窓の「対局」と詳細設定の table.length は同じ 1 つの値（Q12）。対局には {base, edits} を渡す
// PC の横画面だけ
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "./guard";
import { onFailure } from "./game-actions";

test.use(onFailure);
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
});

const here = dirname(fileURLToPath(import.meta.url));

async function open(page: Page, query = ""): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(`/game.html?botdelay=0&anim=0${query}`);
  await page.evaluate(() => window.__game.ready);
  await page.locator("#titleStart").click();
  await expect(page.locator("#setup")).toBeVisible();
  return errors;
}

const row = (page: Page, key: string) => page.locator(`#rulesGroups .row[data-key="${key}"]`);

test("the detailed settings window: groups of items, fixed and unused items are dim with the reason; fever-sanma has no entrance", async ({ page }) => {
  const errors = await open(page);
  await expect(page.locator("#rules option")).toHaveText(["天鳳三麻", "フィーバー三麻", "天鳳四麻"]);
  await page.locator("#rulesOpen").click();
  await expect(page.locator("#rulesEdit")).toBeVisible();
  await expect(page.locator("#rulesEditBase")).toHaveText("天鳳三麻");
  expect(await page.locator("#rulesGroups h3").count()).toBeGreaterThan(5);
  // 変えられない項目（人数）：薄く、押せない
  await expect(row(page, "table.num_players")).toHaveAttribute("data-state", "fixed");
  await expect(row(page, "table.num_players").locator(".why")).toHaveText("この基本では変えられません");
  // 効かない項目（祝儀なしの時の祝儀の値。Q5）：祝儀を入れると押せる
  await expect(row(page, "chips.values.ippatsu")).toHaveAttribute("data-inactive", "1");
  await expect(row(page, "chips.values.ippatsu").locator(".why")).toHaveText("祝儀なしでは使いません");
  await expect(row(page, "chips.values.ippatsu").locator("input")).toBeDisabled();
  await row(page, "chips.enabled").locator("button").click();
  await expect(row(page, "chips.values.ippatsu")).not.toHaveAttribute("data-inactive", "1");
  await expect(row(page, "chips.values.ippatsu").locator("input")).toBeEnabled();
  await expect(page.locator("#rulesNow")).toHaveText("詳細設定で 1 個の項目を基本の値から変えています");
  // 基本の値に戻す
  await page.locator("#rulesReset").click();
  await expect(row(page, "chips.values.ippatsu")).toHaveAttribute("data-inactive", "1");
  await expect(page.locator("#rulesNow")).toHaveText("");
  await page.keyboard.press("Escape");
  await expect(page.locator("#rulesEdit")).toBeHidden();
  // フィーバー三麻は何も変えられない：入口を出さない（CUSTOM_RULES_PLAN §2.1）
  await page.locator("#rules").selectOption("fever-sanma");
  await expect(page.locator("#rulesOpen")).toBeHidden();
  await expect(page.locator("#length")).toBeDisabled();
  await page.locator("#rules").selectOption("tenhou-yonma");
  await expect(page.locator("#rulesOpen")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a change that moves another item: the engine repairs it and the notice window lists it", async ({ page }) => {
  // モデルの写しがあっても同じ：相手は RuleBot だけ（AI を外す知らせは次のテスト）
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: [] } }));
  const errors = await open(page);
  await page.locator("#rulesOpen").click();
  // 山の形を嶺上牌の列を持つ形にすると、嶺上牌の枚数（0 のまま使えない）を直す（R19）
  await expect(row(page, "wall.rinshan_tiles")).toHaveAttribute("data-inactive", "1");
  await row(page, "wall.layout").locator("select").selectOption("fixed_rinshan");
  await expect(page.locator("#rulesNotice")).toBeVisible();
  await expect(page.locator("#rulesNoticeList li")).toHaveCount(1);
  await expect(page.locator("#rulesNoticeList li")).toContainText("「0」から「8」に直しました");
  await page.keyboard.press("Escape");
  await expect(page.locator("#rulesNotice")).toBeHidden();
  await expect(page.locator("#rulesEdit")).toBeVisible();
  await expect(row(page, "wall.rinshan_tiles").locator("input")).toHaveValue("8");
  await expect(row(page, "wall.rinshan_tiles")).not.toHaveAttribute("data-inactive", "1");
  expect(errors).toEqual([]);
});

test("tenhou-yonma: kita and the manzu can be changed; kita on/off moves the rinshan limit 4 <-> 8 and terminals-only manzu sets red 5m to 0, each with a notice (owner 2026-12-28, 12-30)", async ({ page }) => {
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: [] } }));
  const errors = await open(page, "&rules=tenhou-yonma");
  await page.locator("#rulesOpen").click();
  await expect(row(page, "kita.mode").locator("select")).toBeEnabled();
  await expect(row(page, "tiles.manzu").locator("select")).toBeEnabled();
  // 萬子は全部か 1m・9m だけ（フィーバーの形は出さない）
  expect(await row(page, "tiles.manzu").locator("option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))).toEqual(["all", "terminals_only"]);
  await expect(row(page, "kita.mandatory")).toHaveAttribute("data-inactive", "1");
  await row(page, "kita.mode").locator("select").selectOption("nukidora");
  await expect(page.locator("#rulesNotice")).toBeVisible();
  await expect(page.locator("#rulesNoticeList li")).toHaveCount(1);
  await expect(page.locator("#rulesNoticeList li")).toContainText("「4」から「8」に直しました（北抜きを入れたので、嶺上ツモの上限を 4 ＋ 抜ける牌の枚数にしました）");
  await page.keyboard.press("Escape");
  await expect(row(page, "wall.rinshan_max").locator("input")).toHaveValue("8");
  await expect(row(page, "kita.mandatory")).not.toHaveAttribute("data-inactive", "1");
  // 外すと 8 から 4 に戻して知らせる（オーナー 2026-12-30：入れて外せば基本と同じ）
  await row(page, "kita.mode").locator("select").selectOption("none");
  await expect(page.locator("#rulesNoticeList li")).toHaveCount(1);
  await expect(page.locator("#rulesNoticeList li")).toContainText("「8」から「4」に直しました（北抜きを外したので、嶺上ツモの上限を 4 に戻しました）");
  await page.keyboard.press("Escape");
  await expect(row(page, "wall.rinshan_max").locator("input")).toHaveValue("4");
  // 萬子を 1m・9m だけにすると、赤 5m を 1 から 0 にして知らせる。全部に戻すと 1 に戻す（オーナー 2026-12-30）
  await row(page, "tiles.manzu").locator("select").selectOption("terminals_only");
  await expect(page.locator("#rulesNoticeList li")).toHaveCount(1);
  await expect(page.locator("#rulesNoticeList li")).toContainText("「1」から「0」に直しました（5m のない萬子なので、赤 5m を 0 枚にしました）");
  await page.keyboard.press("Escape");
  await expect(row(page, "tiles.red_fives.m").locator("input")).toHaveValue("0");
  await row(page, "tiles.manzu").locator("select").selectOption("all");
  await expect(page.locator("#rulesNoticeList li")).toContainText("「0」から「1」に直しました（萬子を全部に戻したので、赤 5m を基本の枚数（1 枚）に戻しました）");
  await page.keyboard.press("Escape");
  await expect(row(page, "tiles.red_fives.m").locator("input")).toHaveValue("1");
  expect(errors).toEqual([]);
});

test("a change that a seated model cannot play: the seat becomes RuleBot with a notice; back to the value, the model can be chosen again; the length is one value in both windows", async ({ page }) => {
  // 写しがなくても回る：天鳳三麻・1 局戦に合うモデル 1 つ
  const ok = JSON.parse(readFileSync(join(here, "model-manifest-ok.json"), "utf8"));
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: [{ id: "fit@u1", name: "fit@u1", role: "合う" }] } }));
  await page.route("**/models/fit@u1/manifest.json", (r) => r.fulfill({ json: ok }));
  const errors = await open(page, "&length=single");
  await page.locator("#opp1").selectOption("fit@u1");
  await page.locator("#opp2").selectOption("rulebot");
  await page.locator("#rulesOpen").click();
  // 打ち方に効かない項目（祝儀）は AI を止めない
  await row(page, "chips.enabled").locator("button").click();
  await expect(row(page, "chips.enabled").locator("button")).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("#rulesNotice")).toBeHidden();
  await expect(page.locator("#opp1")).toHaveValue("fit@u1");
  // 長さ（打ち方に効く）を東風戦に：下家を RuleBot にして知らせる
  await row(page, "table.length").locator("select").selectOption("tonpuu");
  await expect(page.locator("#rulesNotice")).toBeVisible();
  await expect(page.locator("#rulesNoticeList li")).toHaveText(["下家（fit@u1）は、このルールでは使えません。RuleBot にしました（rules differ from the game: table.length）"]);
  await page.locator("#rulesNoticeOk").click();
  await expect(page.locator("#opp1")).toHaveValue("rulebot");
  await expect(page.locator('#opp1 option[value="fit@u1"]')).toBeDisabled();
  // 基本設定の窓の「対局」も同じ値（基本設定にない東風戦も、選んだ形で見せる）
  await page.locator("#rulesClose").click();
  await expect(page.locator("#length option:checked")).toHaveText("東風戦");
  // 基本設定の窓で 1 局戦に戻すと、詳細設定も 1 局戦で、モデルをまた選べる（自動では座らせない）
  await page.locator("#length").selectOption("single");
  await expect(page.locator('#opp1 option[value="fit@u1"]')).toBeEnabled();
  await expect(page.locator("#opp1")).toHaveValue("rulebot");
  await page.locator("#rulesOpen").click();
  await expect(row(page, "table.length").locator("select")).toHaveValue("single");
  await expect(row(page, "chips.enabled").locator("button")).toHaveAttribute("aria-checked", "true");
  expect(errors).toEqual([]);
});

test("a game with detailed settings: the worker gets {base, edits} and the log has the rules of the engine (tonpuu)", async ({ page }) => {
  const errors = await open(page, "&seed=0x7&seat=0&hideseed=1&time=none");
  for (const o of ["#opp1", "#opp2"]) await page.locator(o).selectOption("rulebot");
  await page.locator("#rulesOpen").click();
  await row(page, "table.length").locator("select").selectOption("tonpuu");
  // 長さがエンジンに届いて窓を描き直すまで待つ（描き直しの前に打った欄は捨てられ、change が基本の値のまま届いた：CI run 52951567168、2026-12-31）
  await expect(page.locator("#length option:checked")).toHaveText("東風戦");
  await row(page, "points.starting").locator("input").fill("40000");
  await row(page, "points.starting").locator("input").dispatchEvent("change");
  // 値がエンジンに届いた印（長さは数えない）を待ってから、描き直した欄の値を見る（fill の直後の欄は、届く前から 40000）
  await expect(page.locator("#rulesNow")).toHaveText("詳細設定で 1 個の項目を基本の値から変えています");
  await expect(row(page, "points.starting").locator("input")).toHaveValue("40000");
  // 選択肢の欄の字はパネルの短い言葉、選んだ値の全文は欄の下の行と title（Q-対戦-4 の答え b。変えた後の描き直しでも今の値）
  const ext = row(page, "table.extension").locator("select");
  const full = await ext.getAttribute("title");
  expect(full!.length).toBeGreaterThan(40);
  expect((await ext.evaluate((s: HTMLSelectElement) => s.selectedOptions[0]!.text)).length).toBeLessThanOrEqual(12);
  await expect(row(page, "table.extension").locator(".why.full")).toHaveText(full!);
  await expect(row(page, "table.length").locator("select")).toHaveAttribute("title", /^東風戦/);
  // 短い言葉がない値（東風戦）は今の文のまま、下の行も出さない。ほかの値の字は短い言葉（1局戦）。数の欄の項目にも出さない
  await expect(row(page, "table.length").locator("select option:checked")).toHaveText("東風戦（東場だけ）");
  await expect(row(page, "table.length").locator("select option[value=single]")).toHaveText("1局戦");
  await expect(row(page, "table.length").locator(".why.full")).toHaveCount(0);
  await expect(row(page, "points.starting").locator(".why.full")).toHaveCount(0);
  await page.locator("#rulesClose").click();
  await page.locator("#startBtn").click();
  await expect(page.locator("#setup")).toBeHidden();
  await page.waitForFunction(() => window.__game.lines().length > 0);
  const c = await page.evaluate(() => window.__game.config()!);
  expect(c.rules).toEqual({ base: "tenhou-sanma", edits: { "table.length": "tonpuu", "points.starting": 40000, "time.enabled": false, "time.per_action": 0, "time.reserve": 0 } });
  expect(c.length).toBe("tonpuu");
  const start = (await page.evaluate(() => window.__game.lines()))[0] as { rules: { table: { length: string }; points: { starting: number } } };
  expect(start.rules.table.length).toBe("tonpuu");
  expect(start.rules.points.starting).toBe(40000);
  await expect(page.locator("#formTag")).toHaveText("天鳳三麻・東風戦");
  expect(errors).toEqual([]);
});

/** ページの中で、中身の JSON を文字列に包む（rules-string.ts と同じ包み：deflate-raw と base64url と mjr1.） */
const pack = (page: Page, json: unknown) =>
  page.evaluate(async (j) => {
    const out = new Blob([new TextEncoder().encode(JSON.stringify(j))]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    const b = new Uint8Array(await new Response(out).arrayBuffer());
    return "mjr1." + btoa(String.fromCharCode(...b)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  }, json);

test("the rules string (S1-e): export and import give the same rules; a string of another base switches the base", async ({ page }) => {
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: [] } }));
  const errors = await open(page, "&length=single");
  await page.locator("#rulesOpen").click();
  await row(page, "points.starting").locator("input").fill("40000");
  await row(page, "points.starting").locator("input").dispatchEvent("change");
  await expect(page.locator("#rulesNow")).toHaveText("詳細設定で 1 個の項目を基本の値から変えています");
  await page.locator("#rulesExport").click();
  await expect(page.locator("#rulesString")).toHaveValue(/^mjr1\.[A-Za-z0-9_-]+$/);
  await expect(page.locator("#rulesEditNote")).toContainText("文字列に");
  const text = await page.locator("#rulesString").inputValue();
  // 基本の値に戻してから取り込む：同じルール（長さも 1 局戦のまま）
  await page.locator("#rulesReset").click();
  await expect(page.locator("#rulesNow")).toHaveText("");
  await page.locator("#rulesString").fill(text);
  await page.locator("#rulesImport").click();
  await expect(page.locator("#rulesEditNote")).toHaveText("文字列を取り込みました（天鳳三麻）");
  await expect(row(page, "points.starting").locator("input")).toHaveValue("40000");
  await expect(row(page, "table.length").locator("select")).toHaveValue("single");
  await expect(page.locator("#rulesNotice")).toBeHidden();
  // 天鳳四麻の文字列：ルールの欄も天鳳四麻に替わり、対面の行が出る
  const yonma = await pack(page, { v: 1, base: "tenhou-yonma-v1", edits: { "table.length": "tonpuu" } });
  await page.locator("#rulesString").fill(yonma);
  await page.locator("#rulesString").press("Enter");
  await expect(page.locator("#rulesEditBase")).toHaveText("天鳳四麻");
  await expect(page.locator("#rules")).toHaveValue("tenhou-yonma");
  await expect(row(page, "table.length").locator("select")).toHaveValue("tonpuu");
  await page.locator("#rulesClose").click();
  await expect(page.locator("#oppRow3")).toBeVisible();
  await expect(page.locator("#length option:checked")).toHaveText("東風戦");
  expect(errors).toEqual([]);
});

test("the rules string (S1-e): a broken string, an unknown key and a newer version change nothing and give one reason", async ({ page }) => {
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: [] } }));
  const errors = await open(page, "&length=single");
  await page.locator("#rulesOpen").click();
  await row(page, "chips.enabled").locator("button").click();
  await expect(page.locator("#rulesNow")).toHaveText("詳細設定で 1 個の項目を基本の値から変えています");
  await page.locator("#rulesExport").click();
  await expect(page.locator("#rulesString")).toHaveValue(/^mjr1\./);
  const good = await page.locator("#rulesString").inputValue();
  for (const [text, why] of [
    ["abc", "取り込めませんでした：文字列の頭が違います（mjr1. で始まる文字列を貼ってください）"],
    [good.slice(0, good.length - 5), "取り込めませんでした：読めません（途中で切れているかもしれません）"],
    [await pack(page, { v: 1, base: "tenhou-sanma-v1", edits: { "calls.no_such_key": true } }), "取り込めませんでした：知らない項目です：calls.no_such_key"],
    [await pack(page, { v: 2, base: "tenhou-sanma-v1", edits: {} }), "取り込めませんでした：この形の文字列（版 2）は読めません。画面を新しくしてください"],
    [await pack(page, { v: 1, base: "tenhou-sanma-v9", edits: {} }), "取り込めませんでした：この版のルール（tenhou-sanma-v9）はありません"],
    [await pack(page, { v: 1, base: "tenhou-sanma-v1", edits: { "calls.max_ron": 3 } }), "取り込めませんでした：次の項目の値が正しくありません：invalid rules: calls.max_ron must be < num_players"],
  ] as const) {
    await page.locator("#rulesString").fill(text);
    await page.locator("#rulesImport").click();
    await expect(page.locator("#rulesNoticeList li")).toHaveText([why]);
    await page.locator("#rulesNoticeOk").click();
    // 何も変えない
    await expect(row(page, "chips.enabled").locator("button")).toHaveAttribute("aria-checked", "true");
    await expect(page.locator("#rulesNow")).toHaveText("詳細設定で 1 個の項目を基本の値から変えています");
  }
  expect(errors).toEqual([]);
});

test("a late change event from a row that was drawn again, or with the value the row was drawn with, is not an edit (CI 52728246824)", async ({ page }) => {
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: [] } }));
  const errors = await open(page);
  await page.locator("#rulesOpen").click();
  const input = (k: string) => row(page, k).locator("input");
  // 描き直す前の欄を持っておく（ブラウザは欄から出た時にも change を出す。描き直しで外れた欄から、古い値が後から届く形を作る）
  const old = await input("points.starting").elementHandle();
  await input("points.starting").fill("30000");
  await input("points.starting").dispatchEvent("change");
  await expect(page.locator("#rulesNow")).toHaveText("詳細設定で 1 個の項目を基本の値から変えています");
  expect(await old!.evaluate((e) => e.isConnected)).toBe(false);
  await input("points.returning").fill("31000");
  await input("points.returning").dispatchEvent("change");
  await expect(page.locator("#rulesNow")).toHaveText("詳細設定で 2 個の項目を基本の値から変えています");
  // CI の形：最後の変更の後に、外れた欄から基本の値（35000）の change と、今の欄から描いた時と同じ値の change が遅れて届く。どちらも変更にしない
  // （直す前は、外れた欄の change で持ち点が基本の値に戻り、1 個になった）
  await old!.evaluate((e) => {
    (e as HTMLInputElement).value = "35000";
    e.dispatchEvent(new Event("change"));
  });
  await input("points.starting").dispatchEvent("change");
  // 区切り：次の変更の答えが窓に出た時、上の 2 つは並びの前にあるので、もう答えが出ている
  await row(page, "chips.enabled").locator("button").click();
  await expect(page.locator("#rulesNow")).toHaveText("詳細設定で 3 個の項目を基本の値から変えています");
  await expect(input("points.starting")).toHaveValue("30000");
  expect(errors).toEqual([]);
});
