// 読み込み中の表示と、落ちたときの扱い（GAME_UI §9.23、段 S1-6）、タイトルの版・出どころの窓
// 1. 読み込み中：字体・牌の絵・エンジンの WASM・モデルの一覧・録音の行。遅いときは出たまま待ち、読み終えたら消える
// 2. 相手のモデルを読み込み中：名前を出す。読めなければ、何が起きたか（モデルの id）と「タイトルへ」。戻ったら RuleBot と打てる
// 3. WASM が読めない・局を進める側（Worker）が止まった：何が起きたかと「タイトルへ」。直ったら戻って打てる
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test, hang } from "./guard";
import { onFailure } from "./game-actions";

test.use(onFailure);

const here = dirname(fileURLToPath(import.meta.url));

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
});

const rows = (page: Page) =>
  page.locator("#bootItems li").evaluateAll((ls) => ls.map((l) => [(l as HTMLElement).dataset.item, (l as HTMLElement).dataset.state, l.querySelector(".state")!.textContent]));

/** タイトルから RuleBot 2 人と 1 局を始めて、人の番が来る */
async function playRuleBot(page: Page): Promise<void> {
  await page.locator("#titleStart").click();
  await page.locator("#opp1").selectOption("rulebot");
  await page.locator("#opp2").selectOption("rulebot");
  await page.locator("#startBtn").click();
  await page.waitForFunction(() => window.__game.over() || window.__game.choices() !== null, null, { timeout: hang(30_000) });
  await expect(page.locator("#crash")).toBeHidden();
}

test("loading: one row each for the font, tiles, WASM, model list and recordings; it stays while the WASM is slow, then the title", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // エンジンの WASM を 1.5 秒遅らせる（局を進める側の Worker が読む。context の route でないと届かないことがある）
  let release!: () => void;
  const slow = new Promise<void>((r) => (release = r));
  await page.context().route("**/mj_wasm_bg-*.wasm", async (r) => {
    await slow;
    await r.continue();
  });
  await page.goto("/game.html?botdelay=0");
  await expect(page.locator("#boot")).toBeVisible();
  await expect.poll(async () => (await rows(page)).find((r) => r[0] === "wasm")).toEqual(["wasm", "wait", "読み込み中…"]);
  // 窓は字体・牌の絵が済んでも、WASM を待つ間は出たまま
  await page.waitForTimeout(1500);
  await expect(page.locator("#boot")).toBeVisible();
  release();
  await page.evaluate(() => window.__game.ready);
  await expect(page.locator("#boot")).toBeHidden();
  await expect(page.locator("#title")).toBeVisible();
  const got = await rows(page);
  expect(got.map((r) => r[0])).toEqual(["font", "tiles", "wasm", "models", "se", "bgm"]);
  expect(got.slice(0, 4).map((r) => r[1])).toEqual(["ok", "ok", "ok", "ok"]);
  // テストでは音を消している（game.html の fixedSound）
  expect(got.slice(4)).toEqual([
    ["se", "off", "消している"],
    ["bgm", "off", "消している"],
  ]);
  expect(await page.evaluate(() => document.body.dataset.font)).toBe("true");
  expect(errors).toEqual([]);
});

test("a model that cannot be read: its name while loading, then what happened and 'to the title'; RuleBot still plays", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // 写しがなくても回る：使える manifest（game-models.spec.ts と同じ）の一覧を作り、model.onnx だけ 1 秒後に 404
  const ok = JSON.parse(readFileSync(join(here, "model-manifest-ok.json"), "utf8"));
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: [{ id: "fit@u1", name: "fit@u1", role: "合う" }] } }));
  await page.context().route("**/models/fit@u1/manifest.json", (r) => r.fulfill({ json: ok }));
  await page.context().route("**/models/fit@u1/model.onnx", async (r) => {
    await new Promise((x) => setTimeout(x, 1000));
    await r.fulfill({ status: 404, body: "not here" });
  });
  await page.goto("/game.html?botdelay=0");
  await page.evaluate(() => window.__game.ready);
  expect((await rows(page)).find((r) => r[0] === "models")).toEqual(["models", "ok", "1 個（使えるもの 1 個）"]);
  await page.locator("#titleStart").click();
  await page.locator("#opp1").selectOption("fit@u1");
  await page.locator("#opp2").selectOption("rulebot");
  await page.locator("#startBtn").click();
  await expect(page.locator("#loading")).toBeVisible();
  await expect(page.locator("#loadingWhat")).toHaveText("fit@u1");
  await expect(page.locator("#crash")).toBeVisible();
  await expect(page.locator("#loading")).toBeHidden();
  expect(await page.locator("#crash").getAttribute("data-cause")).toBe("model");
  await expect(page.locator("#crashHead")).toHaveText("対局を続けられません");
  await expect(page.locator("#crashWhat")).toContainText("相手のモデル（fit@u1）を読み込めませんでした");
  await expect(page.locator("#crashDetail")).toContainText("fit@u1");
  await expect(page.locator("#crashTitle")).toBeFocused();
  // Esc では閉じない（「タイトルへ」だけ）
  await page.keyboard.press("Escape");
  await expect(page.locator("#crash")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.locator("#crash")).toBeHidden();
  await expect(page.locator("#title")).toBeVisible();
  // 読めなかったモデルは、この画面を開いている間は選べない（理由つき）
  await expect(page.locator('#opp1 option[value="fit@u1"]')).toBeDisabled();
  expect(await page.locator('#opp1 option[value="fit@u1"]').getAttribute("title")).toContain("読み込めませんでした");
  await playRuleBot(page);
  expect(errors).toEqual([]);
});

test("the engine's WASM cannot be read: what happened and 'to the title'; once it can be read, the game plays", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.context().route("**/mj_wasm_bg-*.wasm", (r) => r.abort());
  await page.goto("/game.html?botdelay=0");
  await page.evaluate(() => window.__game.ready);
  await expect(page.locator("#crash")).toBeVisible();
  expect(await page.locator("#crash").getAttribute("data-cause")).toBe("wasm");
  await expect(page.locator("#crashHead")).toHaveText("読み込めませんでした");
  await expect(page.locator("#crashWhat")).toContainText("エンジンの WASM");
  expect((await rows(page)).find((r) => r[0] === "wasm")).toEqual(["wasm", "ng", "読めませんでした"]);
  await expect(page.locator("#boot")).toBeHidden();
  await page.context().unroute("**/mj_wasm_bg-*.wasm");
  await page.locator("#crashTitle").click();
  await expect(page.locator("#crash")).toBeHidden();
  await playRuleBot(page);
  expect(errors).toEqual([]);
});

test("the game worker itself stops: what happened and 'to the title'", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // 局を進める側の Worker の中身を、読み込むとすぐ例外を投げるものに替える（1 回だけ）
  let broken = true;
  await page.context().route("**/assets/game-worker-*.js", async (r) => {
    if (!broken) return r.continue();
    broken = false;
    await r.fulfill({ contentType: "text/javascript", body: 'throw new Error("the test broke the worker");' });
  });
  await page.goto("/game.html?botdelay=0");
  await page.evaluate(() => window.__game.ready);
  await expect(page.locator("#crash")).toBeVisible();
  expect(await page.locator("#crash").getAttribute("data-cause")).toBe("worker");
  await expect(page.locator("#crashWhat")).toContainText("局を進める側が止まりました");
  await expect(page.locator("#crashDetail")).toContainText("the test broke the worker");
  await page.locator("#crashTitle").click();
  await expect(page.locator("#crash")).toBeHidden();
  await playRuleBot(page);
  expect(errors).toEqual([]);
});

test("the title corner: the version, and the window with the sources and licences from @mj/credits", async ({ page }) => {
  await page.goto("/game.html?botdelay=0");
  await page.evaluate(() => window.__game.ready);
  await expect(page.locator("#titleCredits")).toBeVisible();
  await page.locator("#titleCredits").click();
  await expect(page.locator("#credits")).toBeVisible();
  const ids = await page.locator("#creditList li").evaluateAll((ls) => ls.map((l) => (l as HTMLElement).dataset.id));
  expect(ids).toEqual(["tiles-fluffy", "bgm-vcsl", "se-vcsl", "font-noto-sans-jp"]);
  await expect(page.locator("#creditList li").first()).toContainText("牌の絵：riichi-mahjong-tiles（FluffyStuff、CC0 1.0）");
  await expect(page.locator("#creditList li").last()).toContainText("SIL Open Font License 1.1");
  // 字の下限・切れない（§9.22）は game-text.spec.ts と同じ式で
  const small = await page.evaluate(() => {
    const scale = window.__game.scale();
    return [...document.querySelectorAll<HTMLElement>("#credits, #credits *")].filter((e) => e.childNodes.length && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())).filter((e) => parseFloat(getComputedStyle(e).fontSize) * scale * devicePixelRatio < 11.99).map((e) => e.textContent);
  });
  expect(small).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.locator("#credits")).toBeHidden();
  await expect(page.locator("#titleCredits")).toBeFocused();
});
