// 対戦モードの相手に学習したモデル（ONNX、段 G3、docs/spec/ONNX_EXPORT.md・GAME_PROTOCOL §6）。
// 1. 観測が同じ：書き出しの fixture（500 判断）の局面を WASM の中で作り直し、全部の入力が fixture と同じ（整数はぴったり、小数は 1e-6 以下）。
//    局面は rows.json（行ごとの対局の種・席・局・イベント）で作り、引いた行の中身が同じことも確かめる。rows.json のない古い書き出しは選べない
// 2. 推論が同じ：fixture の入力を onnxruntime-web に入れ、PyTorch の logits との差が 1e-3 以下、最大確率の行動が 500 件とも同じ（3 つのモデル）
// 3. 対局：Worker の中でモデル同士（と RuleBot を混ぜた卓）50 局。止まらない・例外が出ない。1 回の判断の時間（平均・95% 点）
// 4. 画面：相手を選んで始める、モデルの名前が出る、人の手番に画面が固まらない、合わないモデルは選べない
// 1〜3 と 4 の一部は、モデルの写し（pnpm models → public/models/、git に入れない）がある PC でだけ回す（CI にはモデルがない）。
// 合わないモデルを選べないことは、写しがなくても、一覧と manifest を作って確かめる（CI でも回る）
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test, hang } from "./guard";
import { onFailure, perform } from "./game-actions";

test.use(onFailure);

const here = dirname(fileURLToPath(import.meta.url));
const indexFile = join(here, "..", "public", "models", "index.json");
const MODELS = existsSync(indexFile) ? (JSON.parse(readFileSync(indexFile, "utf8")) as { models: { id: string; name: string; update: number; fixture: boolean }[] }).models : [];
/** その実験の一番新しい更新のモデル（pnpm models -- --all で古い更新も写しているとき） */
const has = (prefix: string) => MODELS.filter((m) => m.id.startsWith(prefix)).sort((a, b) => b.update - a.update)[0];

/** 写したモデルの manifest（対局の形・書き出した時刻） */
const manifestOf = (id: string) => JSON.parse(readFileSync(join(here, "..", "public", "models", id, "manifest.json"), "utf8")) as { rules: { preset?: string; length?: string }; exported_at: string };
/** そのモデルの画面の URL のルール（フィーバー三麻のモデルはフィーバー三麻の卓。2026-12-31） */
const rulesQuery = (id: string) => (manifestOf(id).rules.preset === "fever-sanma" ? "rules=fever-sanma&" : "");
/** 写したモデルの manifest のルールの対局の形（③ から後のモデルは hanchan） */
const lengthOf = (id: string): "single" | "hanchan" => (manifestOf(id).rules.length === "hanchan" ? "hanchan" : "single");
/**
 * 半荘で使えるモデルを、新しく書き出した順に（GAME_UI §7.3「使える一番新しいモデル」）。実験の名前では選ばない。更新の番号は実験ごとに
 * 数え直すので、実験をまたいだ新しさは書き出した時刻（exported_at）で比べる。rows.json のない古い書き出しは選べないので除く
 */
const hanchanModels = () =>
  MODELS.filter((m) => lengthOf(m.id) === "hanchan" && existsSync(join(here, "..", "public", "models", m.id, "fixture", "rows.json"))).sort((a, b) =>
    manifestOf(b.id).exported_at.localeCompare(manifestOf(a.id).exported_at),
  );

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
});

async function open(page: Page, query: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(`/game.html?${query}`);
  await page.evaluate(() => window.__game.ready);
  return errors;
}

/** 画面に出る名前（GAME_UI §9.14：「AI（s3c u150）」の形）。学習の名前は s3c@u150 の形 */
const shown = (name: string, tail = "") => `AI（${name.replace("@", " ")}${tail}）`;

test("the hanchan opponents default to the newest usable model among the copied ones", async ({ page }) => {
  const usable = hanchanModels();
  test.skip(usable.length === 0, "半荘のモデルの写しがない（pnpm models）");
  await open(page, "botdelay=0&length=hanchan");
  // 新しいページ（前回選んだものがない）では「使える一番新しいモデル」
  for (const sel of ["#opp1", "#opp2"]) await expect(page.locator(sel)).toHaveValue(usable[0]!.id);
  console.log(`hanchan default opponent: ${usable[0]!.id}`);
});

test("the default opponent is the newest model that fits the game length, whatever the experiment is called", async ({ page }) => {
  // 写しがなくても回る（CI）：1 局戦のモデル 1 つと、名前の違う実験の半荘のモデル 2 つ。更新の番号は新しい実験の方が小さい
  const single = JSON.parse(readFileSync(join(here, "model-manifest-ok.json"), "utf8")) as Record<string, unknown> & { rules: Record<string, string> };
  const hanchan = { ...single, rules: { ...single.rules, overrides: "[table]\nlength = 'hanchan'", length: "hanchan" } };
  const list = [
    { id: "old@u560", name: "old@u560", role: "前の実験（半荘）", manifest: { ...hanchan, exported_at: "2026-12-11 00:00:00" } },
    { id: "one@u9", name: "one@u9", role: "1 局戦", manifest: { ...single, exported_at: "2026-12-10 00:00:00" } },
    { id: "zed@u150", name: "zed@u150", role: "新しい実験（半荘）", manifest: { ...hanchan, exported_at: "2026-12-12 00:00:00" } },
  ];
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: list.map(({ id, name, role }) => ({ id, name, role })) } }));
  for (const m of list) await page.route(`**/models/${m.id}/manifest.json`, (r) => r.fulfill({ json: m.manifest }));
  await open(page, "botdelay=0&length=hanchan");
  for (const sel of ["#opp1", "#opp2"]) await expect(page.locator(sel)).toHaveValue("zed@u150");
  await open(page, "botdelay=0&length=single");
  for (const sel of ["#opp1", "#opp2"]) await expect(page.locator(sel)).toHaveValue("one@u9");
});

for (const m of MODELS.filter((x) => x.fixture)) {
  test(`${m.name}: the observation (WASM) and the inference (onnxruntime-web) match the export's fixture`, async ({ page }) => {
    // 500 判断の推論をやり切るまで（速さの判定ではない。長さは、止まったときの打ち切りだけ）
    test.setTimeout(hang(900_000));
    // そのモデルの対局の形の画面で（半荘のモデルは半荘でだけ選べる）
    await open(page, `botdelay=0&${rulesQuery(m.id)}length=${lengthOf(m.id)}`);
    // rows.json（行ごとの対局の種・席・局・イベント）のない古い書き出しは選べない（理由を出す）
    if (!existsSync(join(here, "..", "public", "models", m.id, "fixture", "rows.json"))) {
      const info = await page.evaluate((id) => window.__game.models().find((x) => x.id === id), m.id);
      expect(info?.ok).toBe(false);
      expect(info?.problems.join(" ")).toContain("rows.json");
      await expect(page.locator(`#opp1 option[value="${m.id}"]`)).toBeDisabled();
      return;
    }
    expect(await page.evaluate((id) => window.__game.models().find((x) => x.id === id)?.ok, m.id)).toBe(true);
    const r = await page.evaluate((id) => window.__game.verifyModel(id), m.id);
    console.log(`${m.name}: ${JSON.stringify(r)}`);
    const o = r.observation as { rows: number; matched: number; content_mismatches: number; int_mismatches: Record<string, number>; float_max_abs_diff: Record<string, number>; reward_presets: Record<string, number> };
    // 種・席で引いた行の中身が、作った局面と同じ
    expect(o.content_mismatches).toBe(0);
    // 観測：500 判断を全部作り直し、整数の入力はぴったり、小数の入力は 1e-6 以下
    expect(o.matched).toBe(o.rows);
    for (const [k, v] of Object.entries(o.int_mismatches)) expect(v, k).toBe(0);
    for (const [k, v] of Object.entries(o.float_max_abs_diff)) expect(v, k).toBeLessThanOrEqual(1e-6);
    expect(o.reward_presets["(none)"]).toBeUndefined();
    // 推論（2026-12-11、ONNX_EXPORT の判定に合わせる）：使える行動の確率（softmax の後）の差が prob_tolerance（manifest、なければ 1e-4）以下で、
    // 最大確率の行動が全部同じ。logits の差は記録だけ（PyTorch 自身でも CPU と GPU で 2e-3 ほど違う）
    expect(r.inference.rows).toBe(500);
    expect(r.inference.prob_tolerance).toBeLessThanOrEqual(1e-4);
    expect(r.inference.max_prob_diff_legal).toBeLessThanOrEqual(r.inference.prob_tolerance);
    expect(r.inference.argmax_agree).toBe(500);
  });
}

test("models against models (and RuleBot) for 50 games inside the worker; decision time", async ({ page }) => {
  const a = has("s2d@");
  const b = has("s2c@");
  const c = has("s2b-B@");
  test.skip(!a || !b || !c, "モデルの写しがない（pnpm models）");
  test.setTimeout(hang(600_000));
  await open(page, "botdelay=0");
  const onnx = (id: string, selection: "greedy" | "sample" = "greedy") => ({ kind: "onnx" as const, model: id, selection });
  // 人の席（g % 3）は RuleBot が打つ。残りの 2 席がモデル（モデル同士）か、モデルと RuleBot
  const r1 = await page.evaluate((seats) => window.__game.selfplay(25, 7000, seats), [onnx(a!.id), onnx(b!.id), onnx(c!.id)]);
  const r2 = await page.evaluate((seats) => window.__game.selfplay(25, 8000, seats), [onnx(a!.id, "sample"), { kind: "rulebot" as const }, onnx(c!.id)]);
  console.log(`selfplay: ${JSON.stringify(r1)} ${JSON.stringify(r2)}`);
  for (const r of [r1, r2]) {
    expect(r.errors).toEqual([]);
    expect(r.games).toBe(25);
  }
  // ③ の出発点（opp_facts_ext を読むモデル）があれば、それも相手に（足した入力を渡して打てる）
  const s3 = has("s3_init@");
  if (s3) {
    const r3 = await page.evaluate((seats) => window.__game.selfplay(10, 9000, seats), [onnx(s3.id), onnx(a!.id), { kind: "rulebot" as const }]);
    console.log(`selfplay with s3_init: ${JSON.stringify(r3)}`);
    expect(r3.errors).toEqual([]);
    expect(r3.games).toBe(10);
  }
  const t = await page.evaluate(() => window.__game.timing());
  console.log(`decision time: ${JSON.stringify(t)}`);
  expect(t.count).toBeGreaterThan(500);
});

test("choose the opponents, start, see the model names; the screen does not freeze on your turn", async ({ page }) => {
  const a = has("s2d@");
  const b = has("s2c@");
  test.skip(!a || !b, "モデルの写しがない（pnpm models）");
  test.setTimeout(hang(180_000));
  const errors = await open(page, "seed=0x5&seat=0&botdelay=0&anim=0&hideseed=1");
  // タイトル（§9.21）から「対局を始める」で相手を選ぶ窓
  await expect(page.locator("#title")).toBeVisible();
  await page.locator("#titleStart").click();
  await expect(page.locator("#setup")).toBeVisible();
  await page.locator("#opp1").selectOption(a!.id);
  await page.locator("#opp2").selectOption(b!.id);
  await page.locator("#sel2").selectOption("sample");
  // 画面のスレッドが使った CPU 時間を数える（経過時間は、PC が忙しいと待たされた分も入るので使わない）
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable", { timeDomain: "threadTicks" });
  const cpu = async () => (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "TaskDuration")!.value * 1000;
  // 画面のコマの間隔（記録だけ）
  await page.evaluate(() => {
    const w = window as unknown as { __gaps: number[] };
    w.__gaps = [];
    let last = performance.now();
    const f = (t: number) => {
      w.__gaps.push(t - last);
      last = t;
      requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
  await page.locator("#startBtn").click();
  await expect(page.locator("#setup")).toBeHidden();
  // 席の名前にモデルの名前（席 1 = 下家、席 2 = 上家）
  await expect(page.locator("#opponents")).toHaveText(`下家 ${shown(a!.name)}・上家 ${shown(b!.name, "・抽選")}`);
  // 卓は、モデル 2 つと ONNX Runtime を読み終えてから出る。読む長さは PC しだいなので、最初の卓が届くのを待つ（expect の既定の 5 秒に頼らない）
  await page.waitForFunction(() => window.__game.view() !== null, null, { timeout: hang(120_000) });
  await expect(page.locator("#table")).toContainText(shown(a!.name));
  // 人はツモ切りで打ち続け、終わるまで（相手の判断はモデル）
  const cpu0 = await cpu();
  for (let i = 0; i < 40; i++) {
    await expect.poll(async () => (await page.evaluate(() => window.__game.over())) || (await page.evaluate(() => window.__game.choices())) !== null, { timeout: hang(30_000) }).toBe(true);
    if (await page.evaluate(() => window.__game.over())) break;
    const ch = (await page.evaluate(() => window.__game.choices()))!;
    const pick = ch.find((c) => c === "tsumo" || c === "ron") ?? ch.find((c) => c === "pass") ?? ch.find((c) => c.endsWith(":tsumogiri")) ?? ch.find((c) => c.startsWith("dahai:")) ?? ch[0]!;
    await perform(page, pick);
  }
  await expect.poll(() => page.evaluate(() => window.__game.over()), { timeout: hang(30_000) }).toBe(true);
  const gaps = await page.evaluate(() => (window as unknown as { __gaps: number[] }).__gaps.slice(5));
  const worst = Math.max(...gaps);
  const t = await page.evaluate(() => window.__game.timing());
  const perDecision = ((await cpu()) - cpu0) / t.count;
  console.log(`main-thread cpu ${perDecision.toFixed(1)}ms per opponents' decision; worst frame gap ${worst.toFixed(1)}ms over ${gaps.length} frames; decision time ${JSON.stringify(t)}`);
  expect(t.count).toBeGreaterThan(5);
  // 推論は Worker の中：モデルも ONNX Runtime も、画面のスレッドは読んでいない（Worker が読んだものは、ここには出ない）
  const read = await page.evaluate(() => performance.getEntriesByType("resource").map((e) => e.name));
  expect(read.some((u) => u.includes("/assets/"))).toBe(true);
  expect(read.filter((u) => /\.onnx|ort-wasm/.test(u))).toEqual([]);
  // 画面のスレッドの仕事（描き直しの全部）は、相手の判断 1 回あたり 200ms の CPU 時間に収まる
  expect(perDecision).toBeGreaterThan(0);
  expect(perDecision).toBeLessThan(200);
  expect(errors).toEqual([]);
});

test("sampling opponents (real models): the same seed and the same human actions give the same log, with and without the waits", async ({ page }) => {
  const a = has("s2d@");
  const b = has("s2c@");
  test.skip(!a || !b, "モデルの写しがない（pnpm models）");
  test.setTimeout(hang(300_000));
  await page.addInitScript(() => {
    for (const k of ["autoWin", "noCalls", "autoDiscard"]) localStorage.setItem(`game.${k}`, "1");
  });
  const logs: string[] = [];
  for (const wait of ["&botdelay=0", "&botdelay=0", ""]) {
    await open(page, `seed=0x5&seat=0&anim=0&hideseed=1&opp1=${a!.id}&opp2=${b!.id}&sel1=sample&sel2=sample&autostart=1${wait}`);
    // 自動の切り替えで決まらない判断は、選択肢の先頭のツモ切り・打牌・見送り
    for (let i = 0; i < 2000 && !(await page.evaluate(() => window.__game.over())); i++) {
      const ch = await page.evaluate(() => window.__game.choices());
      if (ch) await page.evaluate((x) => window.__game.rawAct(x), ch.find((c) => c.endsWith(":tsumogiri")) ?? ch.find((c) => c.startsWith("dahai:")) ?? ch.find((c) => c === "pass") ?? ch[0]!);
      await page.waitForTimeout(100);
    }
    const text = await page.evaluate(() => window.__game.fullLog());
    // 塩・対局の番号は対局ごとに変わる
    logs.push(text.replace(/"(wall_salt|wall_commit|game_id)":"[^"]*"/g, '"$1":""'));
    const t = await page.evaluate(() => window.__game.timing());
    console.log(`sampling${wait || " with the waits"}: ${text.split("\n").length} lines, ${JSON.stringify(t)}`);
    if (wait === "") {
      expect(t.pacing.waits).toBeGreaterThan(20);
      expect(t.pacing.late).toBe(0);
    }
  }
  expect(logs[1]).toBe(logs[0]);
  expect(logs[2]).toBe(logs[0]);
});

test("a model whose rules or action table do not fit the game cannot be chosen", async ({ page }) => {
  // 写しがなくても回る：一覧と manifest を作る（ルールが半荘・行動の番号表が違う・ちょうど合う の 3 つ）
  const ok = JSON.parse(readFileSync(join(here, "model-manifest-ok.json"), "utf8")) as Record<string, unknown> & { rules: Record<string, string>; actions: Record<string, unknown> };
  const hanchan = { ...ok, rules: { ...ok.rules, overrides: "[table]\nlength = 'hanchan'", length: "hanchan" } };
  const actions = { ...ok, actions: { ...ok.actions, names_sha256: "0".repeat(64) } };
  const list = [
    { id: "fit@u1", name: "fit@u1", role: "合う" },
    { id: "hanchan@u1", name: "hanchan@u1", role: "半荘" },
    { id: "actions@u1", name: "actions@u1", role: "番号表" },
  ];
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: list } }));
  await page.route("**/models/fit@u1/manifest.json", (r) => r.fulfill({ json: ok }));
  await page.route("**/models/hanchan@u1/manifest.json", (r) => r.fulfill({ json: hanchan }));
  await page.route("**/models/actions@u1/manifest.json", (r) => r.fulfill({ json: actions }));
  await open(page, "botdelay=0");
  // タイトル（§9.21）から「対局を始める」で相手を選ぶ窓
  await expect(page.locator("#title")).toBeVisible();
  await page.locator("#titleStart").click();
  await expect(page.locator("#setup")).toBeVisible();
  const options = await page.locator("#opp1 option").evaluateAll((os) => os.map((o) => ({ value: (o as HTMLOptionElement).value, disabled: (o as HTMLOptionElement).disabled, title: (o as HTMLOptionElement).title })));
  expect(options.map((o) => [o.value, o.disabled])).toEqual([
    ["rulebot", false],
    ["fit@u1", false],
    ["hanchan@u1", true],
    ["actions@u1", true],
  ]);
  expect(options[2]!.title).toContain("rules differ");
  expect(options[3]!.title).toContain("action table");
  // 半荘にすると、1 局戦で学んだモデル（fit@u1）も選べない（ルールが半荘と違う）
  await page.locator("#length").selectOption("hanchan");
  await expect.poll(() => page.locator('#opp1 option[value="fit@u1"]').evaluate((o) => (o as HTMLOptionElement).disabled)).toBe(true);
  expect(await page.locator('#opp1 option[value="fit@u1"]').getAttribute("title")).toContain("rules differ from the game: table.length");
  await page.locator("#length").selectOption("single");
  await expect.poll(() => page.locator('#opp1 option[value="fit@u1"]').evaluate((o) => (o as HTMLOptionElement).disabled)).toBe(false);
  // 選べないモデルは、URL で指定しても RuleBot になる
  await page.goto("/game.html?opp1=hanchan@u1&autostart=1&botdelay=0");
  await page.evaluate(() => window.__game.ready);
  await expect(page.locator("#opponents")).toHaveText("下家 RuleBot・上家 RuleBot");
});

test("after a rule change, start waits for the models to be checked again; a model that does not fit is refused at the start by the screen and by the worker (2026-12-27)", async ({ page }) => {
  // 写しがなくても回る：天鳳三麻・1 局戦に合うモデル 1 つ（フィーバー三麻には合わない）。manifest の返事を止められる
  const ok = JSON.parse(readFileSync(join(here, "model-manifest-ok.json"), "utf8"));
  let hold: Promise<void> | null = null;
  let release = () => {};
  await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: [{ id: "fit@u1", name: "fit@u1", role: "合う" }] } }));
  await page.route("**/models/fit@u1/manifest.json", async (r) => {
    if (hold) await hold;
    await r.fulfill({ json: ok });
  });
  await open(page, "botdelay=0&anim=0&seed=0x5&seat=0");
  await page.locator("#titleStart").click();
  await page.locator("#opp1").selectOption("fit@u1");
  await expect(page.locator("#startBtn")).toBeEnabled();
  // 天鳳三麻 → フィーバー三麻。ルールの形の返事（持ち時間）は届いたが、モデルの一覧の確かめ直しはまだ（manifest を止めている）
  hold = new Promise<void>((r) => (release = r));
  await page.locator("#rules").selectOption("fever-sanma");
  await expect(page.locator("#timeNow")).toContainText("予備");
  // 直す前は押せて、前のルール（天鳳三麻）で「使える」と決めた fit@u1 のまま始まった
  await expect(page.locator("#startBtn")).toBeDisabled();
  await page.evaluate(() => document.querySelector<HTMLButtonElement>("#startBtn")!.click());
  await expect(page.locator("#setup")).toBeVisible();
  release();
  hold = null;
  await expect(page.locator("#startBtn")).toBeEnabled();
  await expect.poll(() => page.locator('#opp1 option[value="fit@u1"]').evaluate((o) => (o as HTMLOptionElement).disabled)).toBe(true);
  await expect(page.locator("#opp1")).toHaveValue("rulebot");
  // 画面の確かめ：欄に合わないモデルが残っていても（ここでは選べる形に戻して選ぶ）、始めずに知らせる。直す前は黙って RuleBot で始まった
  await page.evaluate(() => {
    const o = document.querySelector<HTMLOptionElement>('#opp1 option[value="fit@u1"]')!;
    o.disabled = false;
    document.querySelector<HTMLSelectElement>("#opp1")!.value = "fit@u1";
  });
  await page.locator("#startBtn").click();
  await expect(page.locator("#setupNote")).toHaveText("下家（fit@u1）の相手はフィーバー三麻・1 局戦では使えません。選び直してください");
  await expect(page.locator("#setup")).toBeVisible();
  expect(await page.evaluate(() => window.__game.lines().length)).toBe(0);
  // 局を進める側（Worker）の確かめ：読む前に manifest で確かめ、合わなければ始めない（直す前は、合わないまま ONNX を読みにいった）
  const r = await page.evaluate(() => window.__game.selfplay(1, 1, [{ kind: "onnx", model: "fit@u1", selection: "greedy" }, { kind: "rulebot" }, { kind: "rulebot" }], "single", "fever-sanma"));
  expect(r.games).toBe(0);
  expect(r.errors).toHaveLength(1);
  expect(r.errors[0]).toContain("fit@u1: この対局のルールに合いません：");
});

for (const list of ["none", "one"] as const) {
  test(`the list of models is ${list === "none" ? "not there (404): only RuleBot is offered, with a note" : "there: the model is offered next to RuleBot, no note"}; a game against RuleBot runs to the end`, async ({ page }) => {
    // PC に写しがあってもなくても（CI にはない）同じ形になるように、一覧はここで決める
    const ok = JSON.parse(readFileSync(join(here, "model-manifest-ok.json"), "utf8"));
    let asked = 0;
    await page.route("**/models/**", (r) => {
      const url = new URL(r.request().url()).pathname;
      if (url === "/models/index.json") asked++;
      if (list === "one" && url === "/models/index.json") return r.fulfill({ json: { models: [{ id: "fit@u1", name: "fit@u1", role: "合う" }] } });
      if (list === "one" && url === "/models/fit@u1/manifest.json") return r.fulfill({ json: ok });
      return r.fulfill({ status: 404, body: "not here" });
    });
    const errors = await open(page, "botdelay=0&anim=0&seed=0x5&seat=0");
    expect(asked).toBeGreaterThan(0);
    await page.locator("#titleStart").click();
    for (const sel of ["#opp1", "#opp2"]) {
      const options = page.locator(`${sel} option`);
      expect(await options.evaluateAll((os) => os.map((o) => [(o as HTMLOptionElement).value, (o as HTMLOptionElement).disabled]))).toEqual(
        list === "none" ? [["rulebot", false]] : [["rulebot", false], ["fit@u1", false]],
      );
      await page.locator(sel).selectOption("rulebot");
    }
    await expect(page.locator("#modelsNote")).toHaveText(list === "none" ? "学習したモデルがありません（pnpm models で写すと選べます）。今は RuleBot だけ" : "");
    await page.locator("#startBtn").click();
    await expect(page.locator("#opponents")).toHaveText("下家 RuleBot・上家 RuleBot");
    for (let i = 0; i < 200; i++) {
      await page.waitForFunction(() => window.__game.over() || window.__game.choices() !== null);
      const ch = await page.evaluate(() => (window.__game.over() ? null : window.__game.choices()));
      if (!ch) break;
      await perform(page, ch.find((c) => c === "tsumo" || c === "ron") ?? ch.find((c) => c === "pass") ?? ch.find((c) => c.startsWith("dahai:") && c.endsWith(":tsumogiri")) ?? ch.find((c) => c.startsWith("dahai:"))!);
    }
    expect(await page.evaluate(() => window.__game.over())).toBe(true);
    expect(await page.evaluate(() => window.__game.lines().at(-1)!.type)).toBe("game_end");
    // 一覧の 404 のほかに、エラーはない
    expect(errors.filter((e) => !(list === "none" && e.includes("404")))).toEqual([]);
  });
}

test("③ models (hanchan) can be chosen only for a hanchan, and play whole hanchan games inside the worker", async ({ page }) => {
  const s3 = hanchanModels();
  test.skip(s3.length < 2, "半荘のモデルの写しが 2 つない（pnpm models）");
  test.setTimeout(hang(900_000));
  await open(page, "botdelay=0&length=hanchan");
  const list = await page.evaluate(() => window.__game.models());
  for (const m of list) expect(m.ok, `${m.id}: ${m.problems.join(" ")}`).toBe(lengthOf(m.id) === "hanchan");
  await page.locator("#titleStart").click();
  await page.locator("#length").selectOption("single");
  await expect.poll(async () => (await page.evaluate(() => window.__game.models().filter((x) => x.ok).map((x) => x.id))).map(lengthOf)).not.toContain("hanchan");
  // 半荘を Worker の中で 3 局：③ の最新・その前・RuleBot（人の席は RuleBot）
  const onnx = (id: string) => ({ kind: "onnx" as const, model: id, selection: "greedy" as const });
  const r = await page.evaluate((seats) => window.__game.selfplay(3, 4100, seats, "hanchan"), [onnx(s3[0]!.id), onnx(s3[1]!.id), { kind: "rulebot" as const }]);
  console.log(`hanchan with ③ models: ${JSON.stringify(r)}`);
  expect(r.errors).toEqual([]);
  expect(r.games).toBe(3);
  const t = await page.evaluate(() => window.__game.timing());
  console.log(`decision time: ${JSON.stringify(t)}`);
});

test("a whole hanchan against two ③ models on the game screen", async ({ page }) => {
  const s3 = hanchanModels();
  test.skip(s3.length < 2, "半荘のモデルの写しが 2 つない（pnpm models）");
  test.setTimeout(hang(900_000));
  // 人の手は自動の切り替え（自動和了・鳴きなし・ツモ切り）で打ち、結果の窓が出れば OK を押す（botdelay を決めると窓は出ない）
  await page.addInitScript(() => {
    for (const k of ["autoWin", "noCalls", "autoDiscard"]) localStorage.setItem(`game.${k}`, "1");
  });
  const errors = await open(page, `seed=0x33&seat=0&botdelay=0&anim=0&winwait=2000&winanim=0&length=hanchan&opp1=${s3[0]!.id}&opp2=${s3[1]!.id}&autostart=1`);
  await expect(page.locator("#opponents")).toHaveText(`下家 ${shown(s3[0]!.name)}・上家 ${shown(s3[1]!.name)}`);
  const betweens = new Set<number>();
  for (let i = 0; i < 2000; i++) {
    const st = await page.evaluate(() => (!!window.__game.resultWindow()?.open ? "between" : window.__game.over() ? "over" : window.__game.choices() ? "choices" : "wait"));
    if (st === "over") break;
    if (st === "between") {
      betweens.add((await page.evaluate(() => window.__game.resultWindow()?.kyoku_idx ?? -1)));
      await page.locator("#winOk:not([disabled])").click();
    } else if (st === "choices") {
      // 自動の切り替えで決まらない判断（まれ）は、選択肢の先頭のツモ切り・打牌・見送りを送る
      // 状態を読んだ後に、局を進める側の自動の切り替えが答えて選択肢が消えることがある（2026-12-31 から切り替えは局を進める側）
      const ch = await page.evaluate(() => window.__game.choices());
      if (!ch) continue;
      const a = ch.find((c) => c.endsWith(":tsumogiri")) ?? ch.find((c) => c.startsWith("dahai:")) ?? ch.find((c) => c === "pass") ?? ch[0]!;
      await page.evaluate((x) => window.__game.rawAct(x), a);
    }
    await page.waitForTimeout(150);
  }
  await expect.poll(() => page.evaluate(() => window.__game.over()), { timeout: hang(60_000) }).toBe(true);
  const lines = (await page.evaluate(() => window.__game.lines())) as { type: string }[];
  // 結果の窓は局ごとに（最後の局も）
  expect(lines.filter((l) => l.type === "kyoku_start").length).toBe(betweens.size);
  expect(lines.at(-1)?.type).toBe("game_end");
  console.log(`hanchan vs ③ on the screen: ${betweens.size} kyoku`);
  expect(errors).toEqual([]);
});

// フィーバー ② のモデル（fever2b、2026-12-31 の書き出し）：フィーバー三麻でだけ選べ、Worker の中で止まらずに合法手を打ち、判断の時間を測る
const fever = () => MODELS.filter((m) => existsSync(join(here, "..", "public", "models", m.id, "manifest.json")) && manifestOf(m.id).rules.preset === "fever-sanma");

test("the fever model can be chosen only for fever, and plays fever games inside the worker without stopping", async ({ page }) => {
  const fm = fever()[0];
  test.skip(!fm, "フィーバー三麻のモデルの写しがない（public/models/fever2b@u800）");
  test.setTimeout(hang(900_000));
  await open(page, "botdelay=0&rules=fever-sanma");
  const list = await page.evaluate(() => window.__game.models());
  for (const m of list) expect(m.ok, `${m.id}: ${m.problems.join(" ")}`).toBe(fever().some((x) => x.id === m.id));
  await expect(page.locator("#modelsNote")).toHaveText("");
  // 天鳳三麻では選べない
  await open(page, "botdelay=0&rules=tenhou-sanma");
  expect((await page.evaluate(() => window.__game.models())).find((x) => x.id === fm!.id)?.ok).toBe(false);
  // フィーバー三麻を Worker の中で 20 局：fever2b・fever2b・RuleBot（人の席は RuleBot）。エンジンが合法手でない手を断れば errors に出る
  const onnx = { kind: "onnx" as const, model: fm!.id, selection: "greedy" as const };
  const r = await page.evaluate((seats) => window.__game.selfplay(20, 5100, seats, "single", "fever-sanma"), [onnx, onnx, { kind: "rulebot" as const }]);
  console.log(`fever with ${fm!.id}: ${JSON.stringify(r)}`);
  expect(r.errors).toEqual([]);
  expect(r.games).toBe(20);
  const t = await page.evaluate(() => window.__game.timing());
  console.log(`fever decision time: ${JSON.stringify(t)}`);
});

test("a whole fever game against two fever models on the game screen", async ({ page }) => {
  const fm = fever()[0];
  test.skip(!fm, "フィーバー三麻のモデルの写しがない（public/models/fever2b@u800）");
  test.setTimeout(hang(900_000));
  await page.addInitScript(() => {
    for (const k of ["autoWin", "noCalls", "autoDiscard"]) localStorage.setItem(`game.${k}`, "1");
  });
  const errors = await open(page, `rules=fever-sanma&seed=0x51&seat=0&botdelay=0&anim=0&winwait=2000&winanim=0&time=none&opp1=${fm!.id}&opp2=${fm!.id}&autostart=1`);
  await expect(page.locator("#opponents")).toHaveText(`下家 ${shown(fm!.name)}・上家 ${shown(fm!.name)}`);
  for (let i = 0; i < 2000; i++) {
    const st = await page.evaluate(() => (!!window.__game.resultWindow()?.open ? "between" : window.__game.over() ? "over" : window.__game.choices() ? "choices" : "wait"));
    if (st === "over") break;
    if (st === "between") await page.locator("#winOk:not([disabled])").click();
    else if (st === "choices") {
      // 状態を読んだ後に、局を進める側の自動の切り替えが答えて選択肢が消えることがある（2026-12-31 から切り替えは局を進める側）
      const ch = await page.evaluate(() => window.__game.choices());
      if (!ch) continue;
      const a = ch.find((c) => c.endsWith(":tsumogiri")) ?? ch.find((c) => c.startsWith("dahai:")) ?? ch.find((c) => c === "pass") ?? ch[0]!;
      await page.evaluate((x) => window.__game.rawAct(x), a);
    }
    await page.waitForTimeout(150);
  }
  await expect.poll(() => page.evaluate(() => window.__game.over()), { timeout: hang(60_000) }).toBe(true);
  const lines = (await page.evaluate(() => window.__game.lines())) as { type: string }[];
  expect(lines.at(-1)?.type).toBe("game_end");
  console.log(`fever vs ${fm!.id} on the screen: ${lines.length} lines, ${JSON.stringify(await page.evaluate(() => window.__game.timing()))}`);
  expect(errors).toEqual([]);
});
