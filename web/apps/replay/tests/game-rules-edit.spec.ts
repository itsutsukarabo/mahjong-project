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
import { expect, hang, test } from "./guard";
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

test("the new alice (alice.on_riichi・on_closed・on_open) is chosen in the detailed settings of tenhou-sanma: a seated model becomes RuleBot (rules differ), and a win with hits shows アリス in the chips (Q-対戦-16 の答えの 3)", async ({ page }) => {
  test.setTimeout(hang(300_000));
  const ok = JSON.parse(readFileSync(join(here, "model-manifest-ok.json"), "utf8"));
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: [{ id: "fit@u1", name: "fit@u1", role: "合う" }] } }));
  await page.route("**/models/fit@u1/manifest.json", (r) => r.fulfill({ json: ok }));
  const errors = await open(page, "&seed=0x7&seat=0&hideseed=1&time=none&winwait=2000&winanim=0&length=single");
  await page.locator("#opp1").selectOption("fit@u1");
  await page.locator("#opp2").selectOption("rulebot");
  await page.locator("#rulesOpen").click();
  // 「アリス」のまとまりに 3 つ、1 ヒットの祝儀は「祝儀」のまとまり
  const groupOf = (key: string) => row(page, key).evaluate((e) => e.closest(".ruleGroup")?.querySelector("h3")?.textContent ?? null);
  for (const k of ["alice.on_riichi", "alice.on_closed", "alice.on_open"]) expect(await groupOf(k)).toBe("アリス");
  expect(await groupOf("alice.hit_chips")).toBe("祝儀");
  // 打ち方に効く項目なので、座っていたモデルは RuleBot にして知らせる（今の rules differ の形）
  await row(page, "alice.on_riichi").locator("select").selectOption("tulip");
  await expect(page.locator("#rulesNoticeList li")).toHaveText(["下家（fit@u1）は、このルールでは使えません。RuleBot にしました（rules differ from the game: alice.on_riichi）"]);
  await page.locator("#rulesNoticeOk").click();
  await expect(page.locator("#opp1")).toHaveValue("rulebot");
  await expect(page.locator('#opp1 option[value="fit@u1"]')).toBeDisabled();
  for (const k of ["alice.on_closed", "alice.on_open"]) {
    await row(page, k).locator("select").selectOption("tulip");
    await expect(row(page, k).locator("select")).toHaveValue("tulip");
  }
  await row(page, "chips.enabled").locator("button").click();
  await expect(row(page, "chips.enabled").locator("button")).toHaveAttribute("aria-checked", "true");
  await row(page, "table.length").locator("select").selectOption("hanchan");
  await expect(row(page, "table.length").locator("select")).toHaveValue("hanchan");
  await page.locator("#rulesClose").click();
  await page.locator("#startBtn").click();
  await expect(page.locator("#setup")).toBeHidden();
  await page.waitForFunction(() => window.__game.lines().length > 0);
  const start = (await page.evaluate(() => window.__game.lines()))[0] as { rules: { alice: Record<string, unknown> } };
  expect([start.rules.alice.on_riichi, start.rules.alice.on_closed, start.rules.alice.on_open]).toEqual(["tulip", "tulip", "tulip"]);
  // 打ち切るまで、和了の窓ごとに：ヒットのある和了の局なら、祝儀に「アリス」の行（人の席は和了できれば和了）
  let hit = 0;
  let counted = 0;
  for (let n = 0; n < 600 && hit === 0; n++) {
    const x = await page
      .waitForFunction(() => {
        const g = window.__game;
        const w = g.resultWindow();
        if (w) return w.open && document.querySelector("#winOk:not([disabled])") ? "win" : null;
        if (g.over()) return "over";
        return g.choices() ? "choose" : null;
      }, null, { timeout: hang(60_000) })
      .then((h) => h.jsonValue());
    if (x === "over") break;
    if (x === "win") {
      // start_kyoku の行には kyoku_idx の欄がないので、牌譜の全部の和了のヒットの合計から、前の局の終わりの窓までの分を引く
      const w = await page.evaluate(() => {
        const g = window.__game;
        const k = g.resultWindow()!.kyoku_idx;
        const lines = g.lines() as { type: string; kyoku_idx?: number; alice_hits?: number }[];
        const total = lines.filter((l) => l.type === "hora").reduce((a, l) => a + (l.alice_hits ?? 0), 0);
        const ended = lines.some((l) => l.type === "kyoku_end" && l.kyoku_idx === k);
        return { total, ended, chips: [...document.querySelectorAll("#table .result-chips")].map((e) => e.textContent ?? "").join("|") };
      });
      if (w.ended) {
        if (w.total > counted) {
          expect(w.chips).toContain("アリス");
          hit = w.total - counted;
        }
        counted = w.total;
      }
      await page.locator("#winOk").click();
      continue;
    }
    await page.evaluate(() => {
      const ch = window.__game.choices()!;
      window.__game.act(ch.find((c) => /^(tsumo|ron|hora)/.test(c)) ?? ch.at(-1)!);
    });
  }
  expect(hit).toBeGreaterThan(0);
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
  // 前の変更の後の描き直しが遅れて来ると、入れた欄ごと替わって変更が届かない（CI 53091822758）ので、届いた印が出るまで入れ直す
  await expect(async () => {
    await input("points.returning").fill("31000");
    await input("points.returning").dispatchEvent("change");
    await expect(page.locator("#rulesNow")).toHaveText("詳細設定で 2 個の項目を基本の値から変えています", { timeout: 2_000 });
  }).toPass();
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

/** 牌の設定の CSV（黒 4 枚ずつの 34 行、見出し付き） */
const KINDS = [..."mps"].flatMap((s) => [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}${s}`)).concat(["E", "S", "W", "N", "P", "F", "C"]);
const plainCsv = (): string => ["牌,色,枚数,効果,数", ...KINDS.map((k) => `${k},なし,4`)].join("\r\n");
const tileRow = (page: Page, tile: string, color: string) => page.locator(`#tilesGroup .tileRow[data-tile="${tile}"][data-color="${color}"]`);

async function setCount(page: Page, tile: string, color: string, n: number): Promise<void> {
  const i = tileRow(page, tile, color).locator("input.tileCount");
  await i.fill(String(n));
  await i.dispatchEvent("change");
}

test("the tile settings group (GAME_TILES_UI §1, 段 3): folded under 牌と王牌; a CSV is refused with the engine's reason until red fives are 0, then rows change one at a time, a refusal keeps the table, export and import give the same table, and stopping goes back to the base tiles", async ({ page }) => {
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: [] } }));
  const errors = await open(page, "&rules=tenhou-yonma");
  await page.locator("#rulesOpen").click();
  const group = page.locator("#tilesGroup");
  // 「牌と王牌」のまとまりのすぐ下に、畳んで置く
  expect(await group.evaluate((g) => g.previousElementSibling?.querySelector("h3")?.textContent)).toBe("牌と王牌");
  await expect(group.locator(".fold")).toHaveAttribute("aria-expanded", "false");
  await expect(group.locator(".tilesBody")).toHaveCount(0);
  await group.locator(".fold").click();
  await expect(group.locator(".tilesNow")).toContainText("今の牌の形（基本のまま）");
  await expect(group.locator(".tilesTotal")).toHaveText("牌山の合計 136 枚");
  const note = page.locator("#rulesEditNote");
  // 使えるかはエンジンの答え（Q-対戦-10 の答えの (1)）：赤 5 が今の牌の項目に残っていれば、validate の理由で断り、何も変えない
  await page.locator("#tilesFile").setInputFiles({ name: "t.csv", mimeType: "text/csv", buffer: Buffer.from(`\ufeff${plainCsv()}`) });
  await expect(note).toContainText("変えられませんでした：");
  await expect(note).toContainText("tiles.red_fives must be its plain value with tiles.set");
  await expect(group.locator(".tilesNow")).toContainText("今の牌の形");
  // 1 つ変えるたびに窓を描き直すので、変えた数がエンジンに届いたのを見てから次へ（描き直しで外れた欄の change は変更にしない：CI 52728246824）。
  // 届く前に欄が替わった時は、新しい欄でもう一度（同じ値の change は変更にしない）
  for (const [i, s] of ["m", "p", "s"].entries()) {
    await expect(async () => {
      const input = row(page, `tiles.red_fives.${s}`).locator("input");
      await input.fill("0");
      await input.dispatchEvent("change");
      await expect(page.locator("#rulesNow")).toHaveText(`詳細設定で ${i + 1} 個の項目を基本の値から変えています`, { timeout: 3000 });
    }).toPass();
  }
  await page.locator("#tilesFile").setInputFiles({ name: "t.csv", mimeType: "text/csv", buffer: Buffer.from(`\ufeff${plainCsv()}`) });
  await expect(note).toHaveText("CSV を取り込みました（34 行）");
  await expect(group.locator(".tilesNow")).toContainText("牌の設定を使っています");
  await expect(group.locator(".tileRow")).toHaveCount(34);
  await expect(group.locator(".tilesTotal")).toHaveText("牌山の合計 136 枚");
  // 1 つずつ変える：黒の 5p を 3 枚に、赤の 5p を足して、ドラ ＋1 を付ける
  await setCount(page, "5p", "plain", 3);
  await expect(group.locator(".tilesTotal")).toHaveText("牌山の合計 135 枚");
  await page.locator("#tilesAddTile").selectOption("5p");
  await page.locator("#tilesAddColor").selectOption("red");
  // 選んだ後に窓を描き直しても、選んだ牌と色のまま（前は 1m に戻り、1m の赤が足された。ここでは畳んで開き直して描き直す）
  await group.locator(".fold").click();
  await group.locator(".fold").click();
  await expect(page.locator("#tilesAddTile")).toHaveValue("5p");
  await expect(page.locator("#tilesAddColor")).toHaveValue("red");
  await page.locator("#tilesAdd").click();
  await expect(group.locator(".tileRow")).toHaveCount(35);
  await expect(group.locator(".tilesTotal")).toHaveText("牌山の合計 136 枚");
  await expect(tileRow(page, "5p", "plain")).toContainText("枚（計 4）");
  await tileRow(page, "5p", "red").locator("select.addEffect").selectOption("1");
  await expect(tileRow(page, "5p", "red").locator(".chip")).toHaveAttribute("title", "ドラ ＋1");
  // 断る時は validate の言葉のまま、表は変えない（黒 8 ＋ 赤 1 で 9 枚）
  await setCount(page, "5p", "plain", 8);
  await expect(note).toContainText("tiles.set: 5p must be <= 8 in all colors (got 9)");
  await expect(tileRow(page, "5p", "plain").locator("input.tileCount")).toHaveValue("3");
  // 読めない行は全部の行の番号と理由（Shift_JIS の「紫」も読む）。何も変えない
  // 見出しのない Shift_JIS の CSV（「紫」は 8E 87、「なし」は 82 C8 82 B5）
  const sjisBad = Buffer.concat([Buffer.from("5p,"), Buffer.from([0x8e, 0x87]), Buffer.from(",1\r\n9z,"), Buffer.from([0x82, 0xc8, 0x82, 0xb5]), Buffer.from(",1\r\n")]);
  await page.locator("#tilesFile").setInputFiles({ name: "bad.csv", mimeType: "text/csv", buffer: sjisBad });
  await expect(note).toContainText("取り込めませんでした：");
  await expect(note).toContainText("1 行目：色「紫」は分かりません");
  await expect(note).toContainText("2 行目：牌「9z」は分かりません");
  await page.locator("#tilesFile").setInputFiles({ name: "bad2.csv", mimeType: "text/csv", buffer: Buffer.from([0xfd, 0xfe, 0xff]) });
  await expect(note).toHaveText("取り込めませんでした：UTF-8 か Shift_JIS の CSV を選んでください");
  await expect(group.locator(".tileRow")).toHaveCount(35);
  // 書き出し：BOM 付きの UTF-8・CRLF、見出し、効果は「番号:名前」。そのまま取り込むと同じ表
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#tilesExport").click()]);
  expect(download.suggestedFilename()).toMatch(/^tiles-tenhou-yonma-\d{8}\.csv$/);
  const bytes = readFileSync(await download.path());
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const text = bytes.subarray(3).toString("utf8");
  expect(text.startsWith("牌,色,枚数,効果,数\r\n1m,なし,4\r\n")).toBe(true);
  expect(text).toContain("\r\n5p,なし,3\r\n5p,赤,1,1:ドラ,1\r\n");
  // やめる：行を空にし、今の牌の項目（赤 5）を基本の値に戻して知らせる
  await page.locator("#tilesStop").click();
  await expect(page.locator("#rulesNoticeList li")).toHaveCount(3);
  await expect(page.locator("#rulesNoticeList li").first()).toContainText("「0」から「1」に直しました（牌の設定をやめたので、今の牌の項目を基本の値に戻しました）");
  await page.keyboard.press("Escape");
  await expect(group.locator(".tilesNow")).toContainText("今の牌の形");
  await expect(page.locator("#rulesNow")).toHaveText("");
  // 使う（G6）：今の牌をエンジン（tile_set_rows_of）が行に直す。赤 5 の項目は 0 にして知らせる
  await page.locator("#tilesUse").click();
  await expect(page.locator("#rulesNoticeList li")).toHaveCount(3);
  await expect(page.locator("#rulesNoticeList li").first()).toContainText("「1」から「0」に直しました（牌の設定を使うので、今の牌の項目は何もない値にしました。牌は牌の設定の表で決めます）");
  await page.keyboard.press("Escape");
  await expect(group.locator(".tilesNow")).toContainText("牌の設定を使っています");
  await expect(group.locator(".tilesTotal")).toHaveText("牌山の合計 136 枚");
  await expect(tileRow(page, "5p", "red").locator(".chip")).toHaveAttribute("title", "ドラ ＋1");
  await expect(tileRow(page, "5p", "plain").locator("input.tileCount")).toHaveValue("3");
  await page.locator("#tilesFile").setInputFiles({ name: "back.csv", mimeType: "text/csv", buffer: bytes });
  await expect(note).toHaveText("CSV を取り込みました（35 行）");
  await expect(group.locator(".tileRow")).toHaveCount(35);
  await expect(tileRow(page, "5p", "red").locator(".chip")).toHaveAttribute("title", "ドラ ＋1");
  // 畳んでも、描き直しても畳んだまま
  await group.locator(".fold").click();
  await expect(group.locator(".tilesBody")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("the tile settings group on tenhou-sanma: 牌の設定を使う goes through without changing the fixed manzu (Q-フィーバー-27 の答え b)", async ({ page }) => {
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: [] } }));
  const errors = await open(page, "&rules=tenhou-sanma");
  await page.locator("#rulesOpen").click();
  await page.locator("#tilesGroup .fold").click();
  await expect(page.locator("#tilesGroup .tilesTotal")).toHaveText("牌山の合計 108 枚");
  await page.locator("#tilesUse").click();
  // 牌の設定の卓は萬子の値を読まず、tile_set_rows_of も萬子の値を替えない（フィーバーの Q-フィーバー-27 の答え b）ので、萬子の欄が固定でも通る。
  // 知らせるのは赤 5 の 2 つ（5p・5s の 1 → 0）だけで、萬子の欄は出ない
  await expect(page.locator("#rulesNoticeList li")).toHaveCount(2);
  await expect(page.locator("#rulesNoticeList")).not.toContainText("萬子");
  await page.keyboard.press("Escape");
  await expect(page.locator("#rulesEditNote")).not.toContainText("変えられませんでした");
  await expect(page.locator("#tilesGroup .tilesNow")).toContainText("牌の設定を使っています");
  await expect(page.locator("#tilesGroup .tilesTotal")).toHaveText("牌山の合計 108 枚");
  expect(errors).toEqual([]);
});
