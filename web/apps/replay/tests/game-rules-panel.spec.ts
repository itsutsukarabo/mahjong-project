// 対局中のルールのパネル（GAME_UI §9.27、GAME_RULES_EDIT §8 の S1-g、オーナー 2026-12-30）：
// - 右上の「ルール」で開き、基本から変えた項目を上に、その下に全部の項目をまとまりごとに（名前と値を 1 行ずつ）。押せる部品はない。書き出せる。
//   フィーバー三麻は「フィーバー三麻（詳細設定はありません）」の 1 行だけ
// - 卓の横の空き（下限 200px）に出し、手牌・選択肢のボタン・持ち時間・右上の並び・席の札・他家の帯に重ならない（8 つの大きさ × 2D・3D × 三麻・四麻・フィーバー三麻、
//   選択肢のボタンが一番多い形。3D は写しの画素で、開く前と後の違いがパネルの中だけ・パネルの下は卓の外の色だけ）
// - 下限より狭い大きさでは卓に重ねる：1 人の対局は一時停止（閉じると続く）、友人戦は自分の番の選択肢が届くと閉じる（テストがサーバーの役をする）
// - 一時停止のメニューの「ルール」：メニューを閉じてパネルを出す（横なら続ける、重ねる形なら止めたまま）
// PC の横画面だけ。3D の画素を読むため、WebGL を CPU で描く（手元の設定は --disable-gpu で描けない）
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Page } from "@playwright/test";
import { initSync, TableSession } from "@mj/engine/wasm";
import { expect, hang, test } from "./guard";
import { onFailure } from "./game-actions";
import { fakeServer, roomRules } from "./fake-room";

test.use(onFailure);
test.use({ launchOptions: { args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } });
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる（窓の大きさはテストの中で決める）");
});

type R = { x: number; y: number; w: number; h: number };
const hit = (a: R, b: R) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** 確かめる大きさ（オーナー 2026-12-30：測った 7 つと、横に長い 2560×1080）と、横に出せるか（下限 200px。rules-panel.test.ts の式と同じ数） */
const SIZES: [w: number, h: number, side2d: boolean, side3d: boolean][] = [
  [1280, 720, true, false],
  [1366, 768, true, false],
  [1920, 1080, true, true],
  [2560, 1440, true, true],
  [1920, 1200, true, true],
  [1280, 960, true, false],
  [1024, 768, false, false],
  [2560, 1080, true, true],
];

/** 選択肢のボタンが一番多い形（7 つ）の、ルールごとの選択肢（打牌は本物の選択肢のまま） */
const MOST: Record<string, { add: string[]; marks?: Record<string, { double: boolean }>; nukiAll?: number }> = {
  "tenhou-yonma": { add: ["tsumo", "reach:9s", "kyushu", "ankan:1m", "pon:5p,5p", "chi:3s,4s", "pass"] },
  "tenhou-sanma": { add: ["tsumo", "reach:9s", "kyushu", "ankan:1m", "pon:5p,5p", "kita", "pass"] },
  "fever-sanma": { add: ["tsumo", "reach:9s", "reach:1p", "reach:2p", "ankan:1m", "kita"], marks: { "reach:1p": { double: false }, "reach:2p": { double: true } }, nukiAll: 2 },
};

/** エンジンで打って、席 0 に選択肢が来るたびの update（n 回分。2 つ目からは前の続き）。席 0 が人、ほかは RuleBot の手 */
function untilChoices(rules: string, n = 1): Record<string, unknown>[] {
  initSync({ module: readFileSync(createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
  const players = rules === "tenhou-yonma" ? ["あなた", "AI", "AI", "AI"] : ["あなた", "AI", "AI"];
  const s = new TableSession(JSON.stringify({ rules, seed: "0x7", salt: "0".repeat(32), game_id: "rules-panel", players, engine_git: "test", length: "single", time: null }), new Uint8Array([0]));
  try {
    const out: Record<string, unknown>[] = [];
    let from = 0;
    for (let i = 0; i < 5000 && !s.is_over() && out.length < n; i++) {
      const people = JSON.parse(s.humans()) as [number, string[]][];
      if (people.some(([x]) => x === 0)) {
        const u = JSON.parse(s.update(0, from)) as Record<string, unknown>;
        out.push(u);
        from += (u.events as unknown[]).length;
        if (out.length >= n) break;
      }
      // 人の席の抜きは、ツモった牌なら選択肢の字が「:tsumogiri」付き（game-totals.spec の feverUntil と同じ）
      const mine = people.map(([x, c]): [number, string] => {
        const a = s.rulebot(x);
        return [x, c.includes(`${a}:tsumogiri`) && a.startsWith("kita") ? `${a}:tsumogiri` : a];
      });
      const bots = (JSON.parse(s.opponents()) as [number, string[]][]).map(([x]): [number, string] => [x, s.rulebot(x)]);
      s.act(JSON.stringify([...mine, ...bots]));
    }
    expect(out.length, "choices for seat 0").toBe(n);
    return out;
  } finally {
    s.free();
  }
}

/** 友人戦の卓（テストがサーバーの役）。更新は呼ぶ側が送る */
async function onlineTable(page: Page, rules: string, w: number, h: number, view3d: boolean) {
  await page.setViewportSize({ width: w, height: h });
  const time = rules === "fever-sanma" ? { enabled: true, per_action: 3, reserve: 20 } : { enabled: true, per_action: 5, reserve: 10 };
  const seats = (rules === "tenhou-yonma" ? [0, 1, 2, 3] : [0, 1, 2]).map((seat) => (seat === 0 ? { seat, kind: "human", member: 0, name: "あなた", connected: true, standin: false } : { seat, kind: "ai", member: null, name: null, connected: true, standin: false }));
  const s = await fakeServer(page, { room: { members: [{ member: 0, name: "あなた", connected: true }], seats, ...roomRules(rules, "single", time), games: [] }, tabs: [] });
  await page.goto(`/game.html?hideseed=1&anim=0&online=1${view3d ? "&view=3d" : ""}`);
  await page.evaluate(() => window.__game.ready);
  await page.locator("#titleOnline").click();
  await page.locator("#onName").fill("あなた");
  await page.locator("#onCreate").click();
  await expect(page.locator("#lobby")).toBeVisible();
  s.ws().send(JSON.stringify({ type: "started", seat: 0, rules: roomRules(rules, "single", time).rules }));
  return s;
}

/**
 * 開く前と後の写し（画面の px）を、ページの中で比べる（大きな配列をページの外へ出さない：出すと頁が止まり、友人戦の線の確かめが切れる）。
 * lit：開く前、パネルの下にある明るい画素（明るさ 55 以上。測りと同じ物差し）。moved：パネルの外で、開く前と後で違う画素。
 * at：違った画素の初めの 5 つ（場所・前と後の色・その場所の一番上の要素。落ちた時に元を探すため：CI の 1280×720 で 1 画素だけ違った）
 */
function comparePixels(page: Page, before: Buffer, after: Buffer, r: R): Promise<{ lit: number; moved: number; size: [number, number]; at: string[] }> {
  return page.evaluate(async ({ a, b, r }) => {
    const read = async (b64: string) => {
      const img = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" }));
      const c = new OffscreenCanvas(img.width, img.height);
      const g = c.getContext("2d")!;
      g.drawImage(img, 0, 0);
      return { w: img.width, h: img.height, d: g.getImageData(0, 0, img.width, img.height).data };
    };
    const [p, q] = [await read(a), await read(b)];
    const [x0, y0, x1, y1] = [Math.floor(r.x), Math.floor(r.y), Math.ceil(r.x + r.w), Math.ceil(r.y + r.h)];
    let lit = 0;
    let moved = 0;
    const at: string[] = [];
    for (let y = 0; y < p.h; y++) {
      for (let x = 0; x < p.w; x++) {
        const i = (y * p.w + x) * 4;
        if (x >= x0 && x < x1 && y >= y0 && y < y1) {
          if (0.2126 * p.d[i]! + 0.7152 * p.d[i + 1]! + 0.0722 * p.d[i + 2]! >= 55) lit++;
        } else if (p.d[i] !== q.d[i] || p.d[i + 1] !== q.d[i + 1] || p.d[i + 2] !== q.d[i + 2]) {
          moved++;
          if (at.length < 5) {
            const e = document.elementFromPoint(x + 0.5, y + 0.5);
            const name = e ? `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ""}${typeof e.className === "string" && e.className ? `.${e.className.split(" ").join(".")}` : ""}` : "-";
            at.push(`(${x},${y}) ${p.d[i]},${p.d[i + 1]},${p.d[i + 2]}→${q.d[i]},${q.d[i + 1]},${q.d[i + 2]} ${name}`);
          }
        }
      }
    }
    return { lit, moved, size: [q.w, q.h] as [number, number], at };
  }, { a: before.toString("base64"), b: after.toString("base64"), r });
}

/** 落ち着いた写し：続けて撮った 2 枚が同じになるまで撮り直す（上限 20 回）。CI の遅い時、大きさを変えた後の描き直しが 200 ms の後にも
 * 続いていると、開く前と後の写しの間に来てパネルの外が 1 画素変わった（CI 53091822758・53100460319・53128787773、どれも fever-sanma の 2D・1280×720）［推測］ */
async function stableShot(page: Page): Promise<Buffer> {
  let a = await page.screenshot();
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(100);
    const b = await page.screenshot();
    if (a.equals(b)) return b;
    a = b;
  }
  return a;
}

/** 画面の部品の矩形（画面の px）：手牌・選択肢のボタン・持ち時間・右上の並び・自動の設定・対局の形・卓の DOM の葉（席の札・他家の帯の牌・河・中央の板。3D の canvas を除く） */
const partsOf = (page: Page) =>
  page.evaluate(() => {
    const out: { id: string; x: number; y: number; w: number; h: number }[] = [];
    const add = (id: string, e: Element) => {
      const r = e.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden") out.push({ id, x: r.x, y: r.y, w: r.width, h: r.height });
    };
    for (const e of document.querySelectorAll("#table .slot")) add("slot", e);
    // 席の札は枠ごと（葉の字だけでは、枠の右の端を見落とす）
    for (const e of document.querySelectorAll("#table .plate")) add(`plate:${(e as HTMLElement).textContent}`, e);
    for (const e of document.querySelectorAll("#controls > button")) add(`button:${(e as HTMLElement).dataset.kind}`, e);
    for (const id of ["clock", "rulesBtn", "settings", "exit", "formTag", "autoWin", "noCalls", "autoDiscard", "autoNuki"]) {
      const e = document.getElementById(id)!;
      if (!e.hidden) add(id, e);
    }
    // 葉の要素（重ねる表示の層〔フィーバーの fv-layer〕は中身のない入れ物なので除く）
    for (const e of document.querySelectorAll("#table *")) if (e.childElementCount === 0 && e.tagName !== "CANVAS" && !e.classList.contains("fv-layer")) add(`table:${e.className || e.tagName}`, e);
    return out;
  });

for (const rules of ["tenhou-sanma", "tenhou-yonma", "fever-sanma"]) {
  for (const view3d of [false, true]) {
    test(`the panel does not cover the hand, the buttons, the clock or the table (${rules}, ${view3d ? "3D" : "2D"}, 8 sizes, the most buttons)`, async ({ page }) => {
      test.setTimeout(hang(240_000));
      const [first] = untilChoices(rules) as [Record<string, unknown>];
      const most = MOST[rules]!;
      const choices = [...(first.choices as string[]).filter((c) => c.startsWith("dahai:")), ...most.add];
      const u = { ...first, choices, fever_reaches: most.marks ?? first.fever_reaches ?? null, nuki_all: most.nukiAll ?? 0 };
      const s = await onlineTable(page, rules, 1920, 1080, view3d);
      s.ws().send(JSON.stringify({ type: "update", ...u }));
      await expect.poll(() => page.evaluate(() => window.__game.choices() !== null), { timeout: hang(30_000) }).toBe(true);
      await expect(page.locator("#controls > button")).toHaveCount(7);
      // 3D の四麻は、今は 2D の卓で描く（3D の卓は 3 席だけ）
      // 牌の絵の用意（フィーバーの牌の一枚絵）が済んで卓を描き直すのを待つ。待たないと、開く前と後の写しの間に描き直しが来て、
      // パネルの外の画素が変わる（CI 53091822758 の 1280×720。o109 で、作り直しの後に描き直すようにした）
      await page.evaluate(() => window.__game.tableTiles());
      const mode = (await page.evaluate(() => window.__game.view3d())).mode;
      const drawn3d = view3d && rules !== "tenhou-yonma";
      expect(mode).toBe(drawn3d ? "3d" : "2d");
      for (const [w, h, side2d, side3d] of SIZES) {
        const at = `${w}×${h}`;
        await page.setViewportSize({ width: w, height: h });
        // 置き直し（resize の 60 ms の後）を待つ
        await expect.poll(() => page.evaluate(() => Math.round(window.__game.scale() * 1e4))).toBe(Math.round(Math.min(w / 1920, h / 1080) * 1e4));
        await page.waitForTimeout(200);
        const before = await stableShot(page);
        await page.evaluate(() => document.getElementById("rulesBtn")!.click());
        await expect(page.locator("#rulesPanel")).toBeVisible();
        const p = (await page.evaluate(() => window.__game.rulesPanel()))!;
        const side = drawn3d ? side3d : side2d;
        expect(p.over, `${at}: over the table (left edge set by ${p.by}, x ${p.x})`).toBe(!side);
        if (side) {
          expect(p.w, at).toBeGreaterThanOrEqual(200);
          expect(p.w, at).toBeLessThanOrEqual(360);
          expect(p.x + p.w, at).toBeLessThanOrEqual(w);
          const panel = { x: p.x, y: p.y, w: p.w, h: p.h };
          const parts = await partsOf(page);
          expect(parts.some((q) => q.id.startsWith("button:")), at).toBe(true);
          expect(parts.filter((q) => hit(panel, q)).map((q) => q.id), `${at}: parts under the panel`).toEqual([]);
          // 画素：開く前、パネルの下は卓の外の暗い色だけ。開く前と後の違いはパネルの中だけ
          const { lit, moved, size, at: where } = await comparePixels(page, before, await stableShot(page), panel);
          expect(size).toEqual([w, h]);
          expect(lit, `${at}: lit pixels of the table under the panel`).toBe(0);
          expect(moved, `${at}: pixels changed outside the panel: ${where.join(" / ")}`).toBe(0);
        }
        await page.evaluate(() => document.getElementById("rulesBtn")!.click());
        await expect(page.locator("#rulesPanel")).toBeHidden();
      }
    });
  }
}

/** 1 人の対局（四麻・天鳳の基本。詳細設定で 1 つ変えてから始める） */
async function solo(page: Page, w: number, h: number, query = "&rules=tenhou-yonma") {
  await page.setViewportSize({ width: w, height: h });
  await page.addInitScript(() => localStorage.setItem("game.ruleEdits", JSON.stringify({ base: "tenhou-yonma", edits: { "points.starting": 30000 } })));
  await page.goto(`/game.html?seed=0x7&seat=0&botdelay=0&anim=0&winanim=0&hideseed=1&time=none&autostart=1${query}`);
  await expect.poll(() => page.evaluate(() => window.__game.choices() !== null), { timeout: hang(30_000) }).toBe(true);
}

test("the panel lists the changed items first, then every item by group, as name and value lines; nothing to press; it exports", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await solo(page, 1920, 1080);
  await page.locator("#rulesBtn").click();
  const panel = page.locator("#rulesPanel");
  await expect(panel).toBeVisible();
  await expect(page.locator("#rulesBtn")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#rulesPanelBase")).toHaveText("天鳳四麻");
  const changed = panel.locator("section[data-group=changed]");
  await expect(changed.locator("h3")).toHaveText(/^基本から変えた項目（\d+）$/);
  // 変えた項目は 1 つ目のまとまり（持ち時間なし〔time=none〕も基本から変えた項目）
  await expect(changed.locator('.rp-item[data-key="points.starting"] .rp-value')).toHaveText("30000 点");
  const groups = await panel.locator("section:not([data-group=changed]) > h3").allTextContents();
  expect(groups.length).toBeGreaterThan(3);
  // どの項目も名前と値の 2 行（効かない項目は理由の 3 行目）
  const items = await panel.locator("section:not([data-group=changed]) .rp-item").evaluateAll((es) => es.map((e) => [...e.children].map((c) => c.className)));
  expect(items.length).toBeGreaterThan(50);
  for (const c of items) expect(c.slice(0, 2)).toEqual(["rp-name", "rp-value"]);
  expect(await panel.locator("#rulesPanelBody input, #rulesPanelBody select, #rulesPanelBody button").count()).toBe(0);
  // 横に出した時は止めない（対局は進む）
  expect(await page.evaluate(() => window.__game.paused())).toBe(false);
  await page.locator("#rulesPanelExport").click();
  await expect(page.locator("#rulesPanelNote")).toHaveText(/^写しました（\d+ 字）$/);
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toMatch(/^mjr1\./);
  // 閉じる
  await page.locator("#rulesPanelClose").click();
  await expect(panel).toBeHidden();
  await expect(page.locator("#rulesBtn")).toHaveAttribute("aria-expanded", "false");
});

test("the values are the short words of the table (12 characters or fewer); the long text of the catalog is on hover and shows under the value when pressed", async ({ page }) => {
  await solo(page, 1920, 1080);
  await page.locator("#rulesBtn").click();
  const body = page.locator("#rulesPanelBody");
  // 決まった短い言葉（rules/edit/table.toml の [short]、オーナー 2026-12-30）：天鳳四麻の半荘
  const length = body.locator('section:not([data-group=changed]) .rp-item[data-key="table.length"] .rp-value');
  await expect(length).toHaveText("東南戦（半荘）");
  const long = await length.getAttribute("title");
  expect(long).toBeTruthy();
  expect(long).not.toBe("東南戦（半荘）");
  // 長い文は詳細設定の窓と同じ文（エンジンの view の値の text）
  const text = await page.evaluate(async () => {
    const v = await window.__game.rulesViewOf("tenhou-yonma", { "points.starting": 30000 });
    const it = v!.groups.flatMap((g) => g.items).find((x) => x.key === "table.length")!;
    return it.kind.type === "enum" ? it.kind.values.find((x) => x.value === it.value)!.text : null;
  });
  expect(long).toBe(text);
  // 短い言葉はどれも 12 字以下で、長い文があるものは点の下線と title
  const words = await body.locator(".rp-value[data-long]").evaluateAll((es) => es.map((e): [string, string] => [e.textContent ?? "", e.getAttribute("title") ?? ""]));
  expect(words.length).toBeGreaterThan(20);
  for (const [w, t] of words) {
    expect([...w].length, w).toBeLessThanOrEqual(12);
    expect(t.length, w).toBeGreaterThan(0);
  }
  // 押すと値の下に長い文、もう 1 度押すと隠す（スマホ）
  await length.click();
  const shown = body.locator('section:not([data-group=changed]) .rp-item[data-key="table.length"] .rp-long');
  await expect(shown).toHaveText(long!);
  await length.click();
  await expect(shown).toHaveCount(0);
  // 短い言葉のない値（数）は今の文のまま
  await expect(body.locator('.rp-item[data-key="points.starting"] .rp-value').first()).not.toHaveAttribute("data-long");
});

test("fever-sanma: one line for the rules, and the tiles of this game (G3)", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/game.html?seed=0x7&seat=0&botdelay=0&anim=0&winanim=0&hideseed=1&rules=fever-sanma&autostart=1");
  await expect.poll(() => page.evaluate(() => window.__game.lines().length > 0), { timeout: hang(30_000) }).toBe(true);
  await page.locator("#rulesBtn").click();
  await expect(page.locator("#rulesPanelBase")).toHaveText("フィーバー三麻（詳細設定はありません）");
  // 項目の一覧はなく、この対局の牌のまとまりだけ（詳細設定のない基本でも、今の牌のキーからエンジンが作った行：GAME_TILES_UI §4）
  await expect(page.locator("#rulesPanelBody > section")).toHaveCount(1);
  await expect(page.locator("#rulesPanelBody > section[data-group=tiles] > h3")).toHaveText("この対局の牌");
  expect(await page.locator("#rulesPanelBody .tile-effects-row").count()).toBeGreaterThan(0);
  await expect(page.locator("#rulesPanelBody .rp-item")).toHaveCount(0);
  await expect(page.locator("#rulesPanelExport")).toBeHidden();
});

test("the tiles of this game (GAME_TILES_UI §4, G3): under the changed items, only the tiles with effects, from the engine; a game with tile settings shows its rows", async ({ page }) => {
  await solo(page, 1920, 1080);
  await page.locator("#rulesBtn").click();
  const sec = page.locator("#rulesPanelBody > section[data-group=tiles]");
  await expect(sec.locator("h3")).toHaveText("この対局の牌");
  // 「基本から変えた項目」のすぐ下
  expect(await sec.evaluate((e) => e.previousElementSibling?.getAttribute("data-group"))).toBe("changed");
  // 天鳳四麻の今の牌のキーから：赤 5 の 3 種類（効果のない黒の牌は出さない）
  await expect.poll(() => sec.locator(".tile-effects-row").evaluateAll((rs) => rs.map((r) => [...r.querySelectorAll(".tile-effects-name, .tile-effects-count, .tile-effects-list")].map((e) => e.textContent)))).toEqual([
    ["赤5萬", "1 枚", "ドラ ＋1"],
    ["赤5筒", "1 枚", "ドラ ＋1"],
    ["赤5索", "1 枚", "ドラ ＋1"],
  ]);
  // 牌の絵（共通の部品に渡した今の牌の描き方）
  await expect(sec.locator(".tile-effects-pic").first().locator(":scope > *")).toHaveCount(1);
  expect(await page.locator("#rulesPanelBody input, #rulesPanelBody select, #rulesPanelBody button").count()).toBe(0);
});

test("the tiles of this game with tile settings (tiles.set): the gold 5p with dora 2 is its own row", async ({ page }) => {
  const kinds = [..."mps"].flatMap((x) => [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}${x}`)).concat(["E", "S", "W", "N", "P", "F", "C"]);
  const set = kinds.map((t) => ({ tile: t, color: "plain", count: t === "5p" ? 3 : 4, effects: [] as number[][] }));
  set.splice(kinds.indexOf("5p") + 1, 0, { tile: "5p", color: "gold", count: 1, effects: [[1, 2]] });
  const edits = { "tiles.red_fives.m": 0, "tiles.red_fives.p": 0, "tiles.red_fives.s": 0, "tiles.set": set };
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript((e) => localStorage.setItem("game.ruleEdits", JSON.stringify({ base: "tenhou-yonma", edits: e })), edits);
  await page.goto("/game.html?seed=0x7&seat=0&botdelay=0&anim=0&winanim=0&hideseed=1&time=none&autostart=1&rules=tenhou-yonma");
  await expect.poll(() => page.evaluate(() => window.__game.choices() !== null), { timeout: hang(30_000) }).toBe(true);
  await page.locator("#rulesBtn").click();
  const sec = page.locator("#rulesPanelBody > section[data-group=tiles]");
  await expect.poll(() => sec.locator(".tile-effects-row").evaluateAll((rs) => rs.map((r) => [...r.querySelectorAll(".tile-effects-name, .tile-effects-count, .tile-effects-list")].map((e) => e.textContent)))).toEqual([["金5筒", "1 枚", "ドラ ＋2"]]);
});

test("a window under 200 px of room: the panel goes over the table and the game pauses until it closes (by the button or Esc)", async ({ page }) => {
  await solo(page, 1024, 768);
  await page.locator("#rulesBtn").click();
  await expect(page.locator("#rulesPanel")).toBeVisible();
  const p = (await page.evaluate(() => window.__game.rulesPanel()))!;
  expect(p.over).toBe(true);
  expect(await page.evaluate(() => window.__game.paused())).toBe(true);
  // 卓を隠す幕は出す。メニューは出さない
  await expect(page.locator("#pauseCover")).toBeVisible();
  await expect(page.locator("#menu")).toBeHidden();
  await page.locator("#rulesPanelClose").click();
  await expect(page.locator("#rulesPanel")).toBeHidden();
  expect(await page.evaluate(() => window.__game.paused())).toBe(false);
  await expect(page.locator("#pauseCover")).toBeHidden();
  await page.locator("#rulesBtn").click();
  await expect(page.locator("#rulesPanel")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#rulesPanel")).toBeHidden();
  expect(await page.evaluate(() => window.__game.paused())).toBe(false);
});

test("the pause menu's ルール: on a wide window it closes the menu and the game goes on; on a small one it stays paused", async ({ page }) => {
  await solo(page, 1920, 1080);
  await page.keyboard.press("Escape");
  await expect(page.locator("#menu")).toBeVisible();
  await page.locator("#menuRules").click();
  await expect(page.locator("#menu")).toBeHidden();
  await expect(page.locator("#rulesPanel")).toBeVisible();
  expect(await page.evaluate(() => window.__game.paused())).toBe(false);
  await page.locator("#rulesPanelClose").click();
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect.poll(() => page.evaluate(() => window.__game.scale())).toBeLessThan(0.6);
  await page.keyboard.press("Escape");
  await expect(page.locator("#menu")).toBeVisible();
  await page.locator("#menuRules").click();
  await expect(page.locator("#menu")).toBeHidden();
  await expect(page.locator("#rulesPanel")).toBeVisible();
  expect(await page.evaluate(() => window.__game.paused())).toBe(true);
  await page.locator("#rulesPanelClose").click();
  expect(await page.evaluate(() => window.__game.paused())).toBe(false);
});

// オンラインで、サーバーの AI の推論が上限に間に合わず、その対局だけを止めた（error の late、Q-対戦-1 の答え b'、GAME_PROTOCOL §5.6 第31版）：
// 止まった理由を画面に出す（late のない error は、今までどおり「動かなくなった」）。onlineTable（偽のサーバーの卓）を使うのでここに置く
for (const late of [true, false])
  test(`online: the server stops the game because its AI ${late ? "was too late" : "stopped working"}, and the screen says which`, async ({ page }) => {
    const [first] = untilChoices("tenhou-sanma", 1) as [Record<string, unknown>];
    const s = await onlineTable(page, "tenhou-sanma", 1920, 1080, false);
    s.ws().send(JSON.stringify({ type: "update", ...first }));
    await expect.poll(() => page.evaluate(() => window.__game.choices() !== null), { timeout: hang(30_000) }).toBe(true);
    s.ws().send(JSON.stringify({ type: "error", message: "the game cannot go on", fatal: true, cause: "model", ...(late ? { late: true } : {}) }));
    await expect(page.locator("#crash")).toBeVisible();
    expect(await page.locator("#crash").getAttribute("data-cause")).toBe("model");
    await expect(page.locator("#crashHead")).toHaveText("対局を続けられません");
    if (late) await expect(page.locator("#crashWhat")).toContainText("サーバーの AI の考えが間に合わなかった");
    else await expect(page.locator("#crashWhat")).toContainText("サーバーの AI が動かなくなった");
  });

test("online, over the table: the panel closes when the choices of your turn come; on the side it stays", async ({ page }) => {
  const [first, next, third] = untilChoices("tenhou-sanma", 3) as [Record<string, unknown>, Record<string, unknown>, Record<string, unknown>];
  const s = await onlineTable(page, "tenhou-sanma", 1024, 768, false);
  s.ws().send(JSON.stringify({ type: "update", ...first }));
  await expect.poll(() => page.evaluate(() => window.__game.choices() !== null), { timeout: hang(30_000) }).toBe(true);
  await page.locator("#rulesBtn").click();
  await expect(page.locator("#rulesPanel")).toBeVisible();
  expect((await page.evaluate(() => window.__game.rulesPanel()))!.over).toBe(true);
  // 友人戦は止めない
  expect(await page.evaluate(() => window.__game.paused())).toBe(false);
  s.ws().send(JSON.stringify({ type: "update", ...next }));
  await expect(page.locator("#rulesPanel")).toBeHidden();
  // 横に出せる大きさでは、選択肢が届いても閉じない
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect.poll(() => page.evaluate(() => window.__game.scale())).toBe(1);
  await page.locator("#rulesBtn").click();
  await expect(page.locator("#rulesPanel")).toBeVisible();
  expect((await page.evaluate(() => window.__game.rulesPanel()))!.over).toBe(false);
  s.ws().send(JSON.stringify({ type: "update", ...third }));
  await expect.poll(() => page.evaluate(() => window.__game.lines().length)).toBe((first.events as unknown[]).length + (next.events as unknown[]).length + (third.events as unknown[]).length);
  await page.waitForTimeout(300);
  await expect(page.locator("#rulesPanel")).toBeVisible();
});

// 右上の 3 つ（ルール・設定・退出、84px ずつ。オーナー 2026-12-30 16:40）：いちばん小さい大きさでも字が切れず、押せる大きさがある。
// 押せる大きさの線は画面の px で 24×24（WCAG 2.5.8 の最小）。MJ_SHOT_DIR があれば右上の写しを置く（報告のため）
for (const [w, h] of [[1024, 768], [1280, 720]] as const)
  for (const view3d of [false, true])
    test(`the three top buttons fit their words and are big enough to press at ${w}x${h} ${view3d ? "3D" : "2D"}`, async ({ page }) => {
      await solo(page, w, h, `&rules=tenhou-sanma${view3d ? "&view=3d" : ""}`);
      const got = await page.evaluate(() =>
        ["rulesBtn", "settings", "exit"].map((id) => {
          const b = document.getElementById(id)!;
          const r = b.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(b);
          const t = range.getBoundingClientRect();
          return { id, text: b.textContent!.trim(), r: { x: r.x, y: r.y, w: r.width, h: r.height }, t: { x: t.x, y: t.y, w: t.width, h: t.height }, clipX: b.scrollWidth > b.clientWidth, clipY: b.scrollHeight > b.clientHeight, font: getComputedStyle(b).fontSize };
        }),
      );
      console.log(`top buttons ${w}x${h} ${view3d ? "3D" : "2D"}: ${got.map((g) => `${g.text} ${g.r.w.toFixed(1)}×${g.r.h.toFixed(1)} 字 ${g.t.w.toFixed(1)}×${g.t.h.toFixed(1)} (${g.font})`).join("・")}`);
      expect(got.map((g) => g.text)).toEqual(["ルール", "設定", "退出"]);
      for (const g of got) {
        expect(g.clipX || g.clipY, `${g.id} の字があふれる`).toBe(false);
        expect(g.t.x >= g.r.x && g.t.x + g.t.w <= g.r.x + g.r.w && g.t.y >= g.r.y && g.t.y + g.t.h <= g.r.y + g.r.h, `${g.id} の字がボタンの外に出る`).toBe(true);
        expect(g.r.w >= 24 && g.r.h >= 24, `${g.id} が小さい`).toBe(true);
        expect(g.r.x + g.r.w <= w && g.r.y >= 0).toBe(true);
      }
      for (let i = 0; i + 1 < got.length; i++) expect(hit(got[i]!.r, got[i + 1]!.r)).toBe(false);
      await page.locator("#rulesBtn").click();
      await expect(page.locator("#rulesPanel")).toBeVisible();
      await page.locator("#rulesPanelClose").click();
      const dir = process.env.MJ_SHOT_DIR;
      if (dir) {
        const x = got[0]!.r.x - 8;
        await page.screenshot({ path: `${dir}/top-${w}x${h}-${view3d ? "3d" : "2d"}.png`, clip: { x, y: 0, width: w - x, height: got[0]!.r.y + got[0]!.r.h + 8 } });
        await page.screenshot({ path: `${dir}/full-${w}x${h}-${view3d ? "3d" : "2d"}.png` });
      }
    });

// スマホの大きさ（横向き、devicePixelRatio 1）でも、右上の 3 つの字は下限（描かれる大きさ 12px）より小さくならず、ボタンは字に合わせて
// 右の端から左へ伸びる。字はボタンからはみ出さず、ほかの部品（席の札・ドラ・自動の設定・持ち時間・行動のボタン・牌）と重ならない
// （Q-対戦-6 の答え a、オーナー 2026-12-31。前は 844×390 で 7.22px。重なりは GAME_UI §9.10 の四角の確かめと同じ形）
for (const [w, h] of [[844, 390], [667, 375]] as const)
  for (const rules of ["tenhou-yonma", "tenhou-sanma"])
    for (const view3d of [false, true])
      test(`the three top buttons keep the text floor and grow to the left without touching anything at ${w}x${h} ${rules} ${view3d ? "3D" : "2D"}`, async ({ page }) => {
        await solo(page, w, h, `&rules=${rules}${view3d ? "&view=3d" : ""}`);
        const got = await page.evaluate(() => {
          const k = window.__game.scale() * window.devicePixelRatio;
          const box = (e: Element | Range) => {
            const r = e.getBoundingClientRect();
            return { x: r.x, y: r.y, w: r.width, h: r.height };
          };
          const tops = ["rulesBtn", "settings", "exit"].map((id) => {
            const b = document.getElementById(id)!;
            const range = document.createRange();
            range.selectNodeContents(b);
            return { id, r: box(b), t: box(range), real: parseFloat(getComputedStyle(b).fontSize) * k, clip: b.scrollWidth > b.clientWidth || b.scrollHeight > b.clientHeight, sizes: [b.scrollWidth, b.clientWidth, b.scrollHeight, b.clientHeight] };
          });
          const seen = (e: HTMLElement) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && e.getBoundingClientRect().width > 0;
          const others = [
            ...[...document.querySelectorAll<HTMLElement>("#own > *:not(#rulesBtn):not(#settings):not(#exit):not(#controls), #controls > button")].filter((e) => seen(e) && (e.id !== "hint" || e.textContent!.trim() !== "")),
            ...document.querySelectorAll<HTMLElement>("#table .fx-overlay > *, #table .tile"),
          ]
            .filter(seen)
            .map((e) => ({ id: e.id || e.dataset.part || e.className || e.tagName, r: box(e) }));
          return { tops, others, win: [window.innerWidth, window.innerHeight] };
        });
        const near = (a: R, b: R) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5;
        console.log(`top buttons ${w}x${h} ${rules} ${view3d ? "3D" : "2D"}: ${got.tops.map((g) => `${g.id} ${g.r.w.toFixed(1)}×${g.r.h.toFixed(1)} at ${g.r.x.toFixed(1)} 字 ${g.real.toFixed(2)}px`).join("・")}`);
        expect(got.others.length).toBeGreaterThan(5);
        for (const g of got.tops) {
          expect(g.real, `${g.id} の字`).toBeGreaterThanOrEqual(12 - 0.01);
          expect(g.clip, `${g.id} の字があふれる ${g.sizes.join(",")}`).toBe(false);
          expect(g.t.x >= g.r.x - 0.5 && g.t.x + g.t.w <= g.r.x + g.r.w + 0.5 && g.t.y >= g.r.y - 0.5 && g.t.y + g.t.h <= g.r.y + g.r.h + 0.5, `${g.id} の字がボタンの外に出る ${JSON.stringify(g)}`).toBe(true);
          expect(g.r.x >= 0 && g.r.y >= 0 && g.r.x + g.r.w <= got.win[0]! + 0.5 && g.r.y + g.r.h <= got.win[1]!, `${g.id} が窓の外`).toBe(true);
          const touching = got.others.filter((o) => near(g.r, o.r)).map((o) => `${o.id} ${JSON.stringify(o.r)}`);
          expect(touching, `${g.id} と重なる部品`).toEqual([]);
        }
        for (let i = 0; i + 1 < got.tops.length; i++) expect(near(got.tops[i]!.r, got.tops[i + 1]!.r)).toBe(false);
        // 高さはそろい、幅は字の数に合わせる（ルールは 3 字、設定・退出は 2 字で同じ幅）
        expect(new Set(got.tops.map((g) => g.r.h.toFixed(2))).size).toBe(1);
        expect(got.tops[1]!.r.w).toBeCloseTo(got.tops[2]!.r.w, 1);
        expect(got.tops[0]!.r.w).toBeGreaterThanOrEqual(got.tops[1]!.r.w);
        await page.locator("#rulesBtn").click();
        await expect(page.locator("#rulesPanel")).toBeVisible();
        const panel = await page.locator("#rulesPanel").boundingBox();
        for (const g of got.tops) expect(near(g.r, { x: panel!.x, y: panel!.y, w: panel!.width, h: panel!.height }), `${g.id} とルールのパネル`).toBe(false);
      });
