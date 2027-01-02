// 牌の設定の卓（tiles.set、版 1.0）の牌譜の再生（REPLAY_TILES_UI §6.2、区切り R-5）。見本の牌譜 tests/tile-set/tenhou-yonma-set.mjlog.jsonl を ?log= で開く
// ・牌の効果の一覧：横画面は右の欄、どの画面も上の帯のメニューの「牌の効果」から小さな窓（R5 の答え）。効果のある 7 行。今の牌譜では出さない
// ・卓の色の牌は裏の絵にならない、結果の窓の役「牌のドラ」と祝儀の内訳（tile・tile_mul・score_digit）の言葉
// ・抜いた牌：北抜きの卓（天鳳四麻 ＋ kita.mode nukidora）の見本 tests/tile-set/tenhou-yonma-kita-set.mjlog.jsonl で、抜いた北の置き場の牌が裏にならず、銀の北（Nv）は黒の北と違う絵で出る
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const SAMPLE = readFileSync(join(here, "tile-set", "tenhou-yonma-set.mjlog.jsonl"), "utf8");
const KITA = readFileSync(join(here, "tile-set", "tenhou-yonma-kita-set.mjlog.jsonl"), "utf8");
// 牌譜の表記 → 絵のファイルの名前（REPLAY_TILES_UI §2.1 の表）。色の牌は render-2d の index.json の tiles[種類][色] を読むだけ（手で写さない）。
// 黒の牌は種類の名前のまま（FluffyStuff の名前）
const INDEX = JSON.parse(readFileSync(join(here, "..", "..", "..", "packages", "render-2d", "assets", "tiles", "colors", "index.json"), "utf8")) as { tiles: Record<string, Record<string, string>> };
const KIND: Record<string, string> = { E: "Ton", S: "Nan", W: "Shaa", N: "Pei", P: "Haku", F: "Hatsu", C: "Chun" };
const COLOR: Record<string, string> = { r: "red", v: "silver", g: "gold", n: "rainbow" };
function faceOf(tile: string): string | undefined {
  const m = /^(?:([1-9])([mps])|([ESWNPFC]))([rvgn]?)$/.exec(tile);
  if (!m) return undefined;
  const kind = m[3] ? KIND[m[3]]! : `${{ m: "Man", p: "Pin", s: "Sou" }[m[2] as "m" | "p" | "s"]}${m[1]}`;
  if (!m[4]) return kind;
  const f = INDEX.tiles[kind]?.[COLOR[m[4]]!];
  return f?.replace(/^.*\//, "").replace(/\.svg$/, "");
}
const NAMES = ["赤5萬", "金5筒", "赤5索", "金1筒", "虹7索", "銀北", "金東"];

async function open(page: Page, query = "", body = SAMPLE): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.route("**/tile-set-sample.mjlog.jsonl", (r) => r.fulfill({ body, contentType: "application/json" }));
  await page.goto(`/?log=tile-set-sample.mjlog.jsonl${query}`);
  await page.evaluate(() => window.__replay.ready);
  await expect(page.locator("#error")).toHaveText("");
  return errors;
}

test("the effect list of a tiles.set log: the side column (pc) and the small window from the top menu", async ({ page }, info) => {
  const errors = await open(page);
  if (info.project.name === "pc") {
    await expect(page.locator("#side .tile-effects-row")).toHaveCount(7);
    await expect(page.locator("#side .tile-effects-name")).toHaveText(NAMES);
    await expect(page.locator("#side .tile-effects-list").nth(1)).toHaveText("ドラ ＋1・祝儀 2 枚");
  }
  await page.locator("#menu summary").click();
  await page.locator("#tileEffectsBtn").click();
  const win = page.locator("#tileEffectsWin");
  await expect(win).toBeVisible();
  await expect(win.locator(".tile-effects-name")).toHaveText(NAMES);
  for (const e of await win.locator(".tile-effects-pic .tile").all()) await expect(e).not.toHaveClass(/tile-back/);
  // 窓は画面の中に収まる
  const box = (await win.boundingBox())!;
  const vp = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
  await page.locator("#tileEffectsClose").click();
  await expect(win).toBeHidden();
  expect(errors).toEqual([]);
});

test("a tiles.set log: coloured tiles on the table are drawn with their pictures, and the result window counts tile_dora with dora and names the tile chips", async ({ page }, info) => {
  test.skip(info.project.name !== "pc", "pc の窓だけ");
  const errors = await open(page, "&kyoku=2&event=124");
  // 局 2 の終わり：役 dora 1・tile_dora 1 は、ドラの類の合計の欄で「ドラ 2」（result.ts、labels.ts の DORA_KINDS、オーナー 2026-12-31）。
  // 祝儀の内訳 tile（金5筒 2）・tile_mul（掛け ×2 ＋2）
  const result = page.locator('#table [data-part="result"]').first();
  await expect(result).toBeVisible();
  await expect(result).toContainText("ドラ 2");
  await expect(result.locator(".chips-items")).toContainText("金5筒 2・掛け ×2 ＋2");
  for (const e of await page.locator("#table .tile").all()) await expect(e).not.toHaveClass(/tile-back/);
  // 局 5 の終わり：score_digit（点の数字 9 → 9）
  await page.evaluate(() => window.__replay.goto(5, 127));
  await expect(page.locator('#table [data-part="result"] .chips-items').first()).toContainText("点の数字 9 → 9");
  expect(errors).toEqual([]);
});

test("a current log (no tiles.set) shows no effect list and no menu button", async ({ page }) => {
  await page.goto("/?log=fixtures/sample.mjlog.jsonl");
  await page.evaluate(() => window.__replay.ready);
  await expect(page.locator("#tileEffectsBtn")).toBeHidden();
  await expect(page.locator(".tile-effects")).toHaveCount(0);
});

test("a tiles.set log: through every event, no tile in a hand, river or meld is drawn as a back (pc)", async ({ page }, info) => {
  test.skip(info.project.name !== "pc", "pc の窓だけ（全部の行を進めるので重い）");
  test.setTimeout(240_000);
  const errors = await open(page, "&kyoku=0&event=0");
  const bad = await page.evaluate(async () => {
    const out: string[] = [];
    const sel = '#table [data-part="hand"] .tile, #table [data-part="river"] .tile, #table [data-part="melds"] .tile';
    for (let k = 0; k < 9; k++) {
      await window.__replay.goto(k, 0);
      do {
        const n = document.querySelectorAll(`${sel.split(", ").map((s) => `${s}.tile-back`).join(", ")}`).length;
        if (n > 0) { const p = window.__replay.position()!; out.push(`${p.kyoku}:${p.event} ${n}`); }
        if (window.__replay.position()!.kyoku !== k) break;
      } while (await window.__replay.next());
    }
    return out;
  });
  expect(bad.slice(0, 5)).toEqual([]);
  expect(errors).toEqual([]);
});

test("a tiles.set log with kita: the pulled norths are never drawn as a back, and the silver north has its own picture (pc)", async ({ page }, info) => {
  test.skip(info.project.name !== "pc", "pc の窓だけ（全部の行を進めるので重い）");
  test.setTimeout(240_000);
  const kyoku = KITA.split("\n").filter((l) => l.includes('"type":"kyoku_start"')).length;
  const pulls = KITA.split("\n").filter((l) => l.includes('"type":"kita"'));
  expect(pulls.filter((l) => l.includes('"pai":"Nv"')).length).toBeGreaterThan(0);
  const errors = await open(page, "&kyoku=0&event=0", KITA);
  const got = await page.evaluate(async (kyoku) => {
    const bad: string[] = [];
    const pos: Record<string, Set<string>> = { N: new Set(), Nv: new Set() };
    let shown = 0;
    for (let k = 0; k < kyoku; k++) {
      await window.__replay.goto(k, 0);
      do {
        for (const t of document.querySelectorAll<HTMLElement>('#table [data-part="kita"] .tile')) {
          shown++;
          const p = window.__replay.position()!;
          if (t.classList.contains("tile-back") || !(t.dataset.tile! in pos)) bad.push(`${p.kyoku}:${p.event} ${t.dataset.tile} ${t.className}`);
          else pos[t.dataset.tile!]!.add(t.style.backgroundPosition);
        }
        if (window.__replay.position()!.kyoku !== k) break;
      } while (await window.__replay.next());
    }
    return { bad, shown, N: [...pos.N!], Nv: [...pos.Nv!] };
  }, kyoku);
  expect(got.bad.slice(0, 5)).toEqual([]);
  expect(got.shown).toBeGreaterThan(0);
  // 銀の北が抜いた所に 1 度は出て、黒の北とは一枚絵の違うマス（1 つずつ）
  expect(got.Nv.length).toBe(1);
  expect(got.N.length).toBe(1);
  expect(got.Nv[0]).not.toBe(got.N[0]);
  expect(errors).toEqual([]);
});

// 自動ツモ（効果 6、フィーバーの T6 44f704f7）の和了：hora.pai は選んだ黒の牌、hora.drawn に色の付いた牌が入る（LOG_FORMAT §4.7）。
// 結果の窓の和了牌の所は 2 枚を重ねて入れ替える（result.ts の winEl）ので、引いた色の牌も色の絵で出ること（オーナー 2027-01-02 07:40 の列の 2）。
// 見本の局 5 のツモ和了（event_idx 126、pai 5m）に drawn を足した牌譜で確かめる（金東 Eg は見本の牌の設定の色の行）
test("a tiles.set log: when hora.drawn is a coloured tile (auto tsumo, effect 6), the result window draws it with its coloured picture (pc)", async ({ page }, info) => {
  test.skip(info.project.name !== "pc", "pc の窓だけ");
  const lines = SAMPLE.split("\n");
  const at = lines.findIndex((l) => l.includes('"kyoku_idx":5,"event_idx":126,"type":"hora"'));
  expect(at).toBeGreaterThan(0);
  const hora = JSON.parse(lines[at]!) as { pai: string; drawn?: string };
  expect(hora.pai).toBe("5m");
  lines[at] = JSON.stringify({ ...hora, drawn: "Eg" });
  const errors = await open(page, "&kyoku=5&event=127", lines.join("\n"));
  const win = page.locator('#table [data-part="result"] .result-win').first();
  await expect(win).toHaveClass(/win-swap/);
  const got = await win.locator(".tile").evaluateAll((ts) => ts.map((t) => ({ tile: (t as HTMLElement).dataset.tile, face: (t as HTMLElement).dataset.face ?? null, back: t.classList.contains("tile-back") })));
  expect(got).toEqual([
    { tile: "5m", face: faceOf("5m"), back: false },
    { tile: "Eg", face: faceOf("Eg"), back: false },
  ]);
  expect(faceOf("Eg")).not.toBe(faceOf("E"));
  expect(errors).toEqual([]);
});

// 色の牌を抜いた卓の置き場は、抜いた順に 1 枚ずつ（Q-配信-11 の b、オーナー 2027-01-02 07:40）。見本の 9 局目（kyoku_idx 8）で、
// 席 2 が銀の北 → 黒の北 → 黒の北の順に抜く（event_idx 6・8・10 の kita）。前の形（最後の 1 枚と「×枚数」）では銀の北が見えなかった
test("a tiles.set log with kita: after a silver north and then black norths are pulled, every pulled north is shown in order (pc)", async ({ page }, info) => {
  test.skip(info.project.name !== "pc", "pc の窓だけ");
  const rows = KITA.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { type: string; kyoku_idx?: number; event_idx?: number; actor?: number; pai?: string });
  const pulls = rows.filter((e) => e.type === "kita" && e.kyoku_idx === 8 && e.actor === 2);
  expect(pulls.map((e) => e.pai)).toEqual(["Nv", "N", "N"]);
  const errors = await open(page, "&kyoku=0&event=0", KITA);
  const shown = await page.evaluate(async (at) => {
    const out: string[][] = [];
    for (const e of at) {
      await window.__replay.goto(8, e);
      out.push([...document.querySelectorAll<HTMLElement>('#table .strip[data-seat="2"] [data-part="kita"] .tile, #table .strip[data-seat="2"] [data-part="nuki"] .tile')].map((t) => t.dataset.tile ?? "?"));
    }
    return out;
  }, pulls.map((e) => e.event_idx!));
  expect(shown).toEqual([["Nv"], ["Nv", "N"], ["Nv", "N", "N"]]);
  expect(errors).toEqual([]);
});

// 全部の局の全部の行で、卓に描いた牌の絵のファイル（data-face）が、牌譜の表記から index.json で引いたものと同じ（REPLAY_TILES_UI §6.2）
for (const [name, body] of [["tile-set", SAMPLE], ["tile-set with kita", KITA]] as const)
  test(`a ${name} log: through every event, every tile on the table is drawn from the picture file its notation names (pc)`, async ({ page }, info) => {
    test.skip(info.project.name !== "pc", "pc の窓だけ（全部の行を進めるので重い）");
    test.setTimeout(240_000);
    const kyoku = body.split("\n").filter((l) => l.includes('"type":"kyoku_start"')).length;
    const errors = await open(page, "&kyoku=0&event=0", body);
    const seen = await page.evaluate(async (kyoku) => {
      const out: Record<string, string[]> = {};
      for (let k = 0; k < kyoku; k++) {
        await window.__replay.goto(k, 0);
        do {
          for (const t of document.querySelectorAll<HTMLElement>("#table .tile[data-tile]")) {
            const faces = (out[t.dataset.tile!] ??= []);
            const f = t.dataset.face ?? "";
            if (!faces.includes(f)) faces.push(f);
          }
          if (window.__replay.position()!.kyoku !== k) break;
        } while (await window.__replay.next());
      }
      return out;
    }, kyoku);
    const bad = Object.entries(seen)
      .filter(([tile]) => tile !== "?")
      .filter(([tile, faces]) => faces.length !== 1 || faces[0] !== faceOf(tile))
      .map(([tile, faces]) => `${tile}: ${faces.join(",")} (want ${faceOf(tile)})`);
    expect(bad).toEqual([]);
    // 色の牌が出ている（5 種より多く）。裏（?）には印がない
    expect(Object.keys(seen).filter((t) => /[rvgn]$/.test(t)).length).toBeGreaterThan(4);
    expect(seen["?"] ?? [""]).toEqual([""]);
    expect(errors).toEqual([]);
  });

// 写し（REPLAY_TILES_UI §6.3）：色の牌が河（金1筒・赤5索）と手牌（金5筒など）に出た局面と、結果の窓（ドラ 2・祝儀の内訳）。CI（ubuntu）で撮ったものだけを正とする
for (const [name, kyoku, event] of [["tile-set-table", 2, 122], ["tile-set-result", 2, 124]] as const)
  test(`screenshot ${name}`, async ({ page }, info) => {
    test.skip(process.platform !== "linux", "snapshots are taken on the ubuntu CI");
    const file = fileURLToPath(new URL(`./__screenshots__/${name}-${info.project.name}.png`, import.meta.url));
    test.skip(!existsSync(file) && !process.env.UPDATE_SNAPSHOTS, `no committed snapshot ${name}-${info.project.name}.png yet`);
    await open(page, `&kyoku=${kyoku}&event=${event}&anim=0`);
    await expect(page).toHaveScreenshot(`${name}.png`);
  });
